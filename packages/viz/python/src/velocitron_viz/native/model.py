from collections import defaultdict
from typing import Any

from ..render import (
    RenderModel,
    RenderStyle,
    flow_ranks,
    fusion_layout,
    is_fusion_place,
    member_label,
    net_render_model,
)
from ..schema import (
    Arc,
    ConsumePattern,
    Marking,
    Net,
    Place,
    Port,
    Predicate,
    ProduceTemplate,
    Token,
    Transition,
)
from ..view import (
    DEFAULT_VIEW,
    apply_view,
    has_view,
    read_decorations,
    read_fusion_modes,
    resolve_positions,
)
from .util import canonical


def _render_arc(doc: dict[str, Any]) -> Arc:
    source, target = doc["from"], doc["to"]
    if "consume" in doc:
        pattern = doc["consume"]
        predicate = pattern.get("predicate")
        return Arc(
            from_place=source["place"],
            to_transition=target["transition"],
            consume=ConsumePattern(
                type=pattern["type"],
                predicate=Predicate(predicate.get("cel"), predicate.get("handler"))
                if predicate
                else None,
                mode=pattern.get("mode", "consume"),
                weight=pattern.get("weight", 1),
                correlate=pattern.get("correlate", {}).get("cel"),
            ),
        )
    return Arc(
        from_transition=source["transition"],
        to_place=target["place"],
        produce=ProduceTemplate(**doc["produce"]),
    )


def _render_net(raw: dict[str, Any]) -> Net:
    return Net(
        name=raw["name"],
        places=[
            Place(
                name=p["name"],
                accepts=sorted(p["accepts"]),
                port=Port(**p["port"]) if "port" in p else None,
                annotations=p.get("annotations"),
            )
            for p in raw["places"]
        ],
        transitions=[
            Transition(
                name=t["name"],
                guard=t.get("guard"),
                binding_names=dict(sorted(t["bindingNames"].items()))
                if "bindingNames" in t
                else None,
            )
            for t in raw["transitions"]
        ],
        arcs=[_render_arc(a) for a in raw["arcs"]],
        initial_marking=Marking(
            {
                name: [Token(**token) for token in tokens]
                for name, tokens in raw.get("initialMarking", {}).items()
            }
        ),
    )


def _pins(
    model: RenderModel, view: str, facts: dict[str, Any]
) -> dict[int, tuple[float, float]]:
    resolved = resolve_positions(view, facts["positions"])
    pins: dict[int, tuple[float, float]] = {
        line: resolved[key]
        for key, lines in model.node_lines.items()
        if key in resolved
        for line in lines
    }
    for (place, transition), line in model.copy_lines.items():
        key = f"place:{place}@transition:{transition}"
        if key in resolved:
            pins[line] = resolved[key]
    for p in model.beside_placements:
        if p.line in pins:
            continue
        a = resolved.get(p.anchor)
        b = resolved.get(p.also) if p.also is not None else None
        if a and b:
            f = (p.between_index + 1) / (p.between_count + 1)
            pins[p.line] = (a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]))
        elif a:
            pins[p.line] = (a[0] + p.slots * p.gap, a[1])
        elif b and p.also_slots is not None and p.also_gap is not None:
            pins[p.line] = (b[0] + p.also_slots * p.also_gap, b[1])
    return pins


def _inscription(arc: Arc, aliases: list[str]) -> str:
    if arc.consume is not None:
        pattern = arc.consume
        text = pattern.type
        if pattern.weight != 1:
            text = f"×{canonical(pattern.weight)} {text}"
        if aliases:
            text = f"{', '.join(aliases)}: {text}"
        if pattern.predicate:
            predicate = pattern.predicate
            text += f" [{predicate.cel or predicate.handler}]"
        if pattern.correlate:
            text += f" [{pattern.correlate}]"
    else:
        template = arc.produce
        assert template is not None
        text = template.type
        if template.cel:
            text += f" ← {template.cel}"
        elif template.data:
            text += " " + canonical(template.data)
    return text


def build_model(raw: dict[str, Any], view: str | None = None) -> dict[str, Any]:
    net = _render_net(raw)
    payload = raw.get("annotations", {}).get("petrinet.dsl/v1", {})
    if view is None and has_view(raw, DEFAULT_VIEW):
        view = DEFAULT_VIEW
    decorations = read_decorations(raw)
    model = net_render_model(
        net,
        include_marking=False,
        style=RenderStyle(
            detail="structure",
            quiet_colors=decorations.quiet_colors,
            shown_fields=decorations.shown_fields,
        ),
        decorations=decorations,
        fusion_modes=read_fusion_modes(raw, view) if view is not None else {},
    )
    pins: dict[int, tuple[float, float]] = {}
    if view is not None:
        apply_view(model, raw, view)
        pins = _pins(model, view, payload["views"][view])

    copied = {place for place, _ in model.copy_lines}
    layout = fusion_layout(net, copied, decorations)
    ranks = flow_ranks(net)
    places = {p.name: p for p in net.places}
    transitions = {t.name: t for t in net.transitions}
    place_ids: dict[str, str] = {}
    conflicts = [name for name in places if name in transitions and name not in copied]
    if conflicts:
        used = set(places) | set(transitions) | set(layout.copies.values())
        for name in sorted(conflicts):
            candidate = f"place:{name}"
            while candidate in used:
                candidate = f"place:{candidate}"
            place_ids[name] = candidate
            used.add(candidate)
    details: dict[tuple[str, str], dict[str, Any]] = {
        ("transition", t["name"]): t for t in raw["transitions"]
    }
    for p in raw["places"]:
        name = p["name"]
        details["place", name] = {
            **p,
            "accepts": places[name].accepts,
            "initialMarking": raw.get("initialMarking", {}).get(name, []),
        }
    nodes: dict[str, dict[str, Any]] = {}

    def add(
        node_id: str,
        kind: str,
        name: str,
        line: int,
        transition: Transition | None = None,
    ) -> None:
        if node_id in nodes:
            raise ValueError(f"Duplicate drawing ID: {node_id!r}")
        place = kind == "place"
        detail = details[kind, name]
        node: dict[str, Any] = {
            "kind": kind,
            "label": member_label(name, transition) if place else name,
            "type": " | ".join(detail["accepts"]) if place else "",
            "guard": "" if place else transitions[name].guard or "",
            "detail": detail,
            "tokens": len(detail["initialMarking"]) if place else 0,
            "copy": transition is not None,
            "fusion": place and is_fusion_place(places[name]),
            "rank": ranks[kind, name],
        }
        if line in pins:
            node["pin"] = list(pins[line])
        nodes[node_id] = node

    for key, lines in model.node_lines.items():
        kind, name = key.split(":", 1)
        if kind == "place" and name in copied:
            continue
        node_id = place_ids.get(name, name) if kind == "place" else name
        add(node_id, kind, name, lines[0])
    drawn: set[int] = set()
    for pair, line in model.copy_lines.items():
        if line not in drawn:
            place, transition = pair
            add(layout.copies[pair], "place", place, line, transitions[transition])
            drawn.add(line)

    handles = {v["index"]: k for k, v in payload.get("arcHandles", {}).items()}
    bindings: defaultdict[tuple[str, str], list[str]] = defaultdict(list)
    for t in net.transitions:
        for key, place in (t.binding_names or {}).items():
            bindings[t.name, place].append(key)
    colors: defaultdict[tuple[str, str], set[str]] = defaultdict(set)
    for arc in net.arcs:
        if arc.consume is not None:
            assert arc.to_transition is not None
            colors[arc.to_transition, "in"].add(arc.consume.type)
        else:
            assert arc.from_transition is not None and arc.produce is not None
            colors[arc.from_transition, "out"].add(arc.produce.type)

    edges: list[dict[str, Any]] = []
    for index, arc in enumerate(net.arcs):
        detail: dict[str, Any] = raw["arcs"][index]
        if index in handles:
            detail = {**detail, "handle": handles[index]}
        aliases: list[str] = []
        if arc.consume is not None:
            place, target = arc.from_place, arc.to_transition
            assert place is not None and target is not None
            source = layout.copies.get((place, target), place_ids.get(place, place))
            kind = arc.consume.mode
            color = arc.consume.type
            weight = arc.consume.weight
            distinct = len(colors[target, "in"]) > 1
            if kind != "inhibit" and (target, place) in bindings:
                aliases = bindings[target, place]
                detail = {**detail, "bindings": aliases}
        else:
            source, place = arc.from_transition, arc.to_place
            assert source is not None and place is not None and arc.produce is not None
            target = layout.copies.get((place, source), place_ids.get(place, place))
            kind = "produce"
            color = arc.produce.type
            weight = 1
            distinct = len(colors[source, "out"]) > 1
        inscription = _inscription(arc, aliases)
        distinct = distinct or len(places[place].accepts) > 1 or inscription != color
        edges.append(
            {
                "source": source,
                "target": target,
                "kind": kind,
                "weight": weight,
                "inscription": inscription,
                "minimal": inscription if distinct else "",
                "detail": detail,
            }
        )
    edges.sort(key=lambda e: (e["source"], e["target"]))
    start = 0
    while start < len(edges):
        end = start + 1
        first = edges[start]
        while (
            end < len(edges)
            and edges[end]["source"] == first["source"]
            and edges[end]["target"] == first["target"]
        ):
            end += 1
        if end > start + 1:
            edges[start:end] = sorted(
                edges[start:end], key=lambda e: canonical(e["detail"])
            )
        start = end

    rows = [list(row) for row in layout.rows]
    column = {node: i for row in rows for i, node in enumerate(row)}
    sides: list[list[str]] = []
    inferred: list[list[str]] = []
    for (place, transition), copy in sorted(layout.copies.items()):
        if copy not in column:
            continue
        side = decorations.nodes[f"place:{place}"].beside_side
        if side is not None:
            sides.append([copy, transition, side])
        else:
            inferred.append(
                [
                    copy,
                    transition,
                    "left" if column[copy] < column[transition] else "right",
                ]
            )
    return {
        "name": net.name,
        "nodes": nodes,
        "edges": edges,
        "rows": rows,
        "sides": sides,
        "inferred": inferred,
    }
