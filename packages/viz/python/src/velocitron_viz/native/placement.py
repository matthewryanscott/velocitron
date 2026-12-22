"""Place a net in points. Each beside row moves as one block."""

from collections import defaultdict
from collections.abc import Iterator
from statistics import median
from typing import Any

from .bezier import smooth
from .labels import detached, detached_nodes, place_labels
from .measure import measure
from .routing import NoRoute, route

GAP = 22
PITCH = 74

type Record = dict[str, Any]
type Block = tuple[str, ...]
type Score = tuple[float, int, float, int, float, float]


def _pack(
    row: list[Block],
    target: dict[Block, float],
    widths: dict[Block, float],
    centers: dict[Block, float],
    anchors: dict[Block, float],
) -> None:
    """Move each run of touching blocks together toward its preferred positions."""
    runs: list[tuple[float, list[tuple[Block, float]]]] = []
    offset = 0.0
    for b in row:
        center = offset + widths[b] / 2
        runs.append((target[b] - center, [(b, center)]))
        offset += widths[b] + GAP
        while len(runs) > 1 and runs[-2][0] > runs[-1][0]:
            right, tail = runs.pop()
            left, head = runs.pop()
            shift = (left * len(head) + right * len(tail)) / (len(head) + len(tail))
            head.extend(tail)
            runs.append((shift, head))
    for shift, run in runs:
        for b, center in run:
            centers[b] = anchors.get(b, center + shift)


def layout(
    model: Record,
    strategy: str = "causal",
    routing: str = "ortho",
    style: str = "minimal",
) -> Record:
    variants = ("down", "outside", "up", "direct", "wide", "wide-outside")

    def score(drawing: Record) -> Score:
        m = measure(drawing)
        return (
            sum(
                m[k]
                for k in (
                    "edge_nodes",
                    "overlaps",
                    "labels",
                    "label_nodes",
                    "label_arcs",
                )
            ),
            detached(drawing),
            m["crossings"],
            sum("\n" in n["label"] for n in drawing["nodes"].values()),
            m["bends"],
            m["total_length"],
        )

    graph: Record | None = None
    best: Score | None = None
    for variant in variants:
        if best and best[:4] == (0, 0, 0, 0):
            break
        if variant.startswith("wide") and best and not (any(best[:2]) or best[3]):
            continue
        try:
            alternative = _candidate(
                model, strategy, graph["routing"] if graph else routing, style, variant
            )
        except NoRoute:
            if variant == variants[-1] and not best:
                raise
            continue
        cost = score(alternative)
        if best is None or cost < best:
            graph, best = alternative, cost

    assert graph is not None and best is not None
    if best[1]:
        # Make a local name pocket solid before the router chooses its lanes.
        for key in detached_nodes(graph):
            nodes: dict[str, Record] = {
                k: {**n, "label": model["nodes"][k]["label"], "extras": []}
                for k, n in graph["nodes"].items()
            }
            incident: list[Record] = [
                dict(e, minimal="")
                for e in graph["edges"]
                if key in (e["source"], e["target"])
            ]
            place_labels({"nodes": nodes, "edges": incident, "style": "minimal"})
            pocket = nodes[key]["label_box"]
            alternative = dict(
                graph,
                nodes=nodes,
                edges=[dict(e) for e in model["edges"]],
                obstacles=[*graph.get("obstacles", ()), pocket],
            )
            try:
                route(alternative)
                if alternative["routing"] == "bezier":
                    smooth(alternative)
            except NoRoute:
                continue
            place_labels(alternative)
            cost = score(alternative)
            if cost < best:
                graph, best = alternative, cost
                if not best[1]:
                    break
        if best[1]:
            names = ", ".join(detached_nodes(graph))
            raise NoRoute(f"No clear local label position for: {names}")
    graph.pop("obstacles", None)
    return graph


def _candidate(
    model: Record, strategy: str, routing: str, style: str, variant: str
) -> Record:
    if strategy != "causal":
        raise ValueError(strategy)
    originals: dict[str, Record] = model["nodes"]
    nodes = {k: dict(v) for k, v in sorted(originals.items())}
    wide = variant.startswith("wide")
    if variant == "wide-outside":
        variant = "outside"
    pitch = (94 if style == "inscriptions" else PITCH) + (26 if wide else 0)
    inputs: defaultdict[str, list[str]] = defaultdict(list)
    outputs: defaultdict[str, list[str]] = defaultdict(list)
    for edge in model["edges"]:
        s, t = edge["source"], edge["target"]
        inputs[t].append(s)
        outputs[s].append(t)
    spans: dict[str, float] = {}
    for k, n in nodes.items():
        if n["kind"] == "place":
            n["w"] = n["h"] = 30
        else:
            n["w"] = max(32, 12 * max(len(inputs[k]), len(outputs[k])))
            n["h"] = 5
        # Reserve room for one side label without stretching the symbol.
        chars = max(len(n["label"]), len(n.get("guard", "")))
        if style == "inscriptions" and n.get("type"):
            chars = max(chars, len(n["type"]) + 2)
        spans[k] = n["w"] + (2 if wide else 1) * (7 * chars + 8)
    graph: Record = dict(
        model,
        nodes=nodes,
        edges=[dict(e) for e in model["edges"]],
        version=3,
        routing=routing,
        style=style,
        strategy=strategy,
    )
    blocks: list[Block] = [tuple(row) for row in model["rows"]]
    grouped = {k for row in blocks for k in row}
    blocks.extend((k,) for k in nodes if k not in grouped)
    owner = {k: b for b in blocks for k in b}

    # A source transition starts one step above a source place.
    def layer(k: str) -> int:
        n = nodes[k]
        r = n["rank"]
        return r - (r % 2 != (n["kind"] == "transition"))

    ranks = {
        b: min(layer(k) for k in b if len(b) == 1 or nodes[k]["kind"] == "transition")
        for b in blocks
    }
    neighbors: defaultdict[Block, list[tuple[Block, float]]] = defaultdict(list)
    forward: defaultdict[Block, set[Block]] = defaultdict(set)
    for e in graph["edges"]:
        s, t = e["source"], e["target"]
        a, b = owner[s], owner[t]
        if a != b and e["kind"] in ("consume", "produce"):
            forward[a].add(b)

    # Drop DFS return arcs only for ranking. Keep every arc in the drawing.
    seen: set[Block] = set()
    active: set[Block] = set()
    order: list[Block] = []
    stack: list[tuple[Block, Iterator[Block]]] = []

    def visit(a: Block) -> None:
        seen.add(a)
        active.add(a)
        stack.append((a, iter(sorted(forward[a], key=lambda b: (ranks[b], b)))))

    for root in sorted(blocks, key=lambda b: (ranks[b], b)):
        if root in seen:
            continue
        visit(root)
        while stack:
            a, children = stack[-1]
            child = next(children, None)
            if child is None:
                stack.pop()
                active.remove(a)
                order.append(a)
            elif child in active:
                forward[a].remove(child)
            elif child not in seen:
                visit(child)
    for a in reversed(order):
        for b in forward[a]:
            ranks[b] = max(ranks[b], ranks[a] + 1)

    # A supply with no producer can wait just above its first consumer.
    for k, n in nodes.items():
        if n["kind"] == "place" and k not in grouped and not inputs[k] and outputs[k]:
            first = min(ranks[owner[t]] for t in outputs[k])
            ranks[owner[k]] = max(ranks[owner[k]], first - 1)
    if routing == "auto":
        depth = max(ranks.values(), default=0) - min(ranks.values(), default=0)
        shallow_forward = depth <= 2 and all(
            ranks[owner[e["target"]]] == ranks[owner[e["source"]]] + 1
            for e in graph["edges"]
        )
        graph["routing"] = "bezier" if shallow_forward else "ortho"

    widths: dict[Block, float] = {}
    offsets: dict[str, float] = {}
    levels: defaultdict[int, list[Block]] = defaultdict(list)
    for b in sorted(blocks):
        levels[ranks[b]].append(b)
        widths[b] = sum(spans[k] + GAP for k in b) - GAP
        x = -widths[b] / 2
        for k in b:
            offsets[k] = x + spans[k] / 2
            x += spans[k] + GAP

    # Give long arcs a vote and a narrow lane in each intervening row.
    # These slots affect placement only. The router can take a straighter path.
    lanes: dict[Block, int] = {}
    returns: set[Block] = set()
    for i, e in enumerate(graph["edges"]):
        s, t = e["source"], e["target"]
        a, b = owner[s], owner[t]
        if a == b:
            continue
        offset = offsets[s]
        if variant != "direct":
            step = 1 if ranks[a] < ranks[b] else -1
            outside = variant == "outside" and abs(ranks[a] - ranks[b]) > 3
            if outside:
                # Put shortcuts opposite retries, including their end blocks.
                lanes[a] = lanes[b] = -step
                if step < 0:
                    returns.add(a)
            for r in range(ranks[a] + step, ranks[b], step):
                slot = ("", str(i), str(r))
                if outside:
                    lanes[slot] = -step
                levels[r].append(slot)
                ranks[slot] = r
                widths[slot] = 8
                neighbors[a].append((slot, -offset))
                neighbors[slot].append((a, offset))
                a, offset = slot, 0
        neighbors[a].append((b, offsets[t] - offset))
        neighbors[b].append((a, offset - offsets[t]))
    fixed = {b: [(k, nodes[k]["pin"]) for k in b if "pin" in nodes[k]] for b in blocks}
    anchors = {
        b: median(p[0] - offsets[k] for k, p in pins)
        for b, pins in fixed.items()
        if pins
    }
    base = median([p[1] + ranks[b] * pitch for b in blocks for _, p in fixed[b]] or [0])
    centers: dict[Block, float] = {}
    for row in levels.values():
        x = -(sum(widths[b] + GAP for b in row) - GAP) / 2
        for b in row:
            centers[b] = anchors.get(b, x + widths[b] / 2)
            x += widths[b] + GAP
    first = -1 if variant == "up" else 1
    for direction in (first, -first, first, -first, first):
        for r in sorted(levels, reverse=direction < 0):
            row = levels[r]
            target: dict[Block, float] = {}
            for b in row:
                votes = [
                    centers[other] + delta
                    for other, delta in neighbors[b]
                    if (r - ranks[other]) * direction > 0
                ]
                target[b] = anchors.get(b, median(votes) if votes else centers[b])
            if variant == "outside":
                row.sort(key=lambda b: (lanes.get(b, 0), target[b]))
            else:
                row.sort(key=target.__getitem__)
            _pack(row, target, widths, centers, anchors)

    # Start nested returns beyond their inputs so they can leave on the right.
    for b in sorted(returns - anchors.keys(), key=lambda b: (ranks[b], b)):
        for k in b:
            for p in inputs[k]:
                if ranks[owner[p]] < ranks[b]:
                    centers[b] = max(
                        centers[b], centers[owner[p]] + offsets[p] + widths[b] / 2
                    )

    occupied: list[tuple[float, float, float]] = []
    for b in sorted(blocks, key=lambda b: (b not in anchors, ranks[b], centers[b], b)):
        y = fixed[b][0][1][1] if fixed[b] else base - ranks[b] * pitch
        x = round(centers[b], 2)
        if b not in anchors:
            # Partial views can put a fixed node in an automatic row.
            forbidden = [
                (low - widths[b] / 2 - GAP, high + widths[b] / 2 + GAP)
                for low, high, cy in occupied
                if abs(cy - y) < 54
            ]
            if any(low < x < high for low, high in forbidden):
                choices = [v for pair in forbidden for v in pair]
                x = min(
                    (
                        v
                        for v in choices
                        if not any(low < v < high for low, high in forbidden)
                    ),
                    key=lambda v: (abs(v - x), v),
                )
        for k in b:
            n = nodes[k]
            n["x"], n["y"] = n.get("pin", (round(x + offsets[k], 2), y))
            left = n["x"] - spans[k] / 2
            occupied.append((left, left + spans[k], n["y"]))

    for k, n in nodes.items():
        if n["kind"] != "transition":
            continue
        adjacent = [nodes[p] for p in inputs[k] + outputs[k]]
        flow = [p for p in adjacent if not p["copy"]] or adjacent
        if flow and all(
            p["y"] == n["y"]
            or (
                "pin" in n
                and "pin" in p
                and abs(p["x"] - n["x"]) > abs(p["y"] - n["y"])
            )
            for p in flow
        ):
            n["w"], n["h"] = n["h"], n["w"]
            # A fixed neighbor can leave less room than the preferred port spacing.
            for other in nodes.values():
                if other is n or abs(other["x"] - n["x"]) > (other["w"] + n["w"]) / 2:
                    continue
                clearance = 2 * abs(other["y"] - n["y"]) - other["h"] - 8
                n["h"] = min(n["h"], max(12, clearance))
    if variant != "direct":
        _cross_axes(nodes, inputs, outputs, grouped)
    route(graph)
    if graph["routing"] == "bezier":
        # Keep room for names that fit beside the unsmoothed lanes.
        probe: Record = dict(
            graph,
            style="minimal",
            nodes={k: dict(n) for k, n in nodes.items()},
            edges=[dict(e, minimal="") for e in graph["edges"]],
        )
        place_labels(probe)
        hidden = set(detached_nodes(probe))
        pockets = [n["label_box"] for k, n in probe["nodes"].items() if k not in hidden]
        smooth(dict(graph, obstacles=pockets))
    place_labels(graph)
    return graph


def _cross_axes(
    nodes: dict[str, Record],
    inputs: dict[str, list[str]],
    outputs: dict[str, list[str]],
    grouped: set[str],
) -> None:
    """Split a dense choice across two axes instead of crossing every pair."""
    choices: defaultdict[tuple[Block, str], list[str]] = defaultdict(list)
    for k, n in nodes.items():
        if (
            n["kind"] == "transition"
            and len(set(inputs[k])) >= 3
            and len(outputs[k]) == 1
        ):
            choices[tuple(sorted(set(inputs[k]))), outputs[k][0]].append(k)
    for (sources, sink), bars in choices.items():
        members = {*sources, *bars, sink}
        if len(bars) < 3 or sink in sources or members & grouped:
            continue
        if any("pin" in nodes[k] for k in members):
            continue
        x = median(nodes[k]["x"] for k in bars)
        y = median(nodes[k]["y"] for k in bars) + PITCH / 4
        places = sorted(sources, key=lambda k: nodes[k]["x"]) + [sink]
        pitch = max(
            0.75 * PITCH, max(max(nodes[k]["w"], nodes[k]["h"]) for k in bars) + 12
        )
        positions: dict[str, tuple[float, float, float, float]] = {}
        for row, horizontal in ((places, True), (bars, False)):
            split = len(row) // 2
            for i, k in enumerate(row):
                slot = i - split + (i >= split)
                n = nodes[k]
                if horizontal:
                    positions[k] = (x + slot * 0.9 * PITCH, y, n["w"], n["h"])
                else:
                    positions[k] = (x, y - slot * pitch, 5, max(n["w"], n["h"]))
        if any(
            abs(cx - n["x"]) < (w + n["w"]) / 2 + 12
            and abs(cy - n["y"]) < (h + n["h"]) / 2 + 12
            for cx, cy, w, h in positions.values()
            for k, n in nodes.items()
            if k not in members
        ):
            continue
        for k, (cx, cy, w, h) in positions.items():
            nodes[k].update(x=cx, y=cy, w=w, h=h)
