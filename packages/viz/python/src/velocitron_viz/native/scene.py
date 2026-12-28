"""Convert the layout's Cartesian coordinates to a portable, y-down scene."""

from collections.abc import Iterable, Mapping, Sequence
from math import ceil, floor, hypot
from typing import Any, NotRequired, TypedDict

from ..schema import Marking, Token
from . import placement
from .crossings import decorated_edges
from .measure import bounds
from .model import build_model
from .util import canonical

type Record = dict[str, Any]


class LayoutScene(TypedDict):
    version: int
    name: str
    viewBox: list[float]
    options: dict[str, str]
    places: list[Record]
    transitions: list[Record]
    arcs: list[Record]
    legend: NotRequired[Record]


def scene_json(scene: LayoutScene) -> str:
    """Serialize a scene without whitespace or a trailing newline."""
    return canonical(scene)


type MarkingInput = Marking | Mapping[str, Sequence[Record]]


def _marked_place(place: Record, marking: MarkingInput) -> Record:
    name = place["detail"]["name"]
    tokens: list[Record] = [
        {"type": token.type, "data": token.data} if isinstance(token, Token) else token
        for token in marking.get(name, ())
    ]
    detail = {**place["detail"], "initialMarking": tokens}
    tags: list[Record] = []
    for tag in place["tags"]:
        if tag["kind"] == "callout" and tag["lines"]:
            types = sorted({token["type"] for token in tokens})
            line = tag["lines"][0]
            count = f"• ×{len(tokens)}"
            full = f"{count} {' | '.join(types)}" if types else count
            # Keep the count if the type list would need less than six-point text.
            text = full if 3.6 * len(full) <= line["width"] else count
            lines = [
                {**slot, "text": text if i == 0 else ""}
                for i, slot in enumerate(tag["lines"])
            ]
            tag = {**tag, "lines": lines}
        tags.append(tag)
    return {**place, "detail": detail, "tokens": len(tokens), "tags": tags}


def with_marking(scene: LayoutScene, marking: MarkingInput) -> LayoutScene:
    """Return a new frame with a complete marking. Unchanged geometry is shared."""
    places = [_marked_place(place, marking) for place in scene["places"]]
    return {**scene, "places": places}


def _q(value: float) -> float:
    return floor(value * 1000 + 0.5) / 1000


def _point(p: Sequence[float]) -> list[float]:
    return [_q(p[0]), _q(-p[1])]


def _box(b: Sequence[float]) -> list[float]:
    return [_q(b[0]), _q(-b[3]), _q(b[2] - b[0]), _q(b[3] - b[1])]


def _label(text: str, box: Sequence[float], kind: str) -> Record:
    left, bottom, right, top = box
    lines = text.split("\n")
    x = _q((left + right) / 2)
    y = -(bottom + top) / 2 - 8 * (len(lines) - 1)
    advance = 6.6 if kind == "name" else 6
    width = right - left - (16 if kind == "callout" else 4)
    return {
        "kind": kind,
        "box": _box(box),
        "lines": [
            {
                "text": line,
                "x": x,
                "y": _q(y + 16 * i + 3.7),
                "width": _q(min(advance * len(line), width)),
            }
            for i, line in enumerate(lines)
            if line
        ],
    }


def _commands(path: Iterable[Sequence[Any]]) -> list[list[Any]]:
    return [
        [op, *(_q(v if i % 2 == 0 else -v) for i, v in enumerate(coords))]
        for op, *coords in path
    ]


def _arrow(path: Sequence[Sequence[Any]], kind: str) -> Record:
    last = path[-1]
    x, y = last[-2:]
    u, v = last[-4:-2] if last[0] == "C" else path[-2][-2:]
    length = hypot(u - x, v - y)
    dx, dy = (u - x) / length, (v - y) / length

    def offset(a: float, b: float) -> list[float]:
        return _point([x + a * dx - b * dy, y + a * dy + b * dx])

    if kind == "inhibit":
        return {"kind": "circle", "center": offset(4, 0), "radius": 3.5}
    return {
        "kind": "polygon",
        "points": [offset(0, 0), offset(9, 4), offset(7, 0), offset(9, -4)],
    }


def _add_legend(scene: LayoutScene) -> None:
    present = {arc["kind"] for arc in scene["arcs"]}
    if scene["transitions"]:
        present.add("transition")
    fusion_label = "Fusion copy"
    for place in scene["places"]:
        if place["fusion"]:
            present.add("fusion")
            if not place["copy"]:
                fusion_label = "Fusion place"
        else:
            present.add("copy" if place["copy"] else "place")
        if place["tokens"] > 0:
            present.add("count" if place["tokens"] > 3 else "token")
    if not present:
        return

    labels = {
        "place": "Place",
        "transition": "Transition",
        "consume": "Consume",
        "produce": "Produce",
        "read": "Read",
        "inhibit": "Inhibitor",
        "copy": "Plain copy",
        "fusion": fusion_label,
        "token": "Token",
        "count": "Token count",
    }
    entries = [(k, text, 6 * len(text)) for k, text in labels.items() if k in present]
    left, top, width, height = scene["viewBox"]
    center = left + width / 2
    y = _q(top + height + 8)
    glyph_width, label_gap, item_gap = 24, 4, 16
    stride = glyph_width + label_gap + item_gap
    widest = stride + max(w for _, _, w in entries)
    columns = max(3, floor((width - 16) / widest))
    row_count = ceil(len(entries) / columns)
    items: list[Record] = []
    legend_width = 0
    for row in range(row_count):
        start = len(items)
        count = ceil((len(entries) - start) / (row_count - row))
        group = entries[start : start + count]
        row_width = count * stride + sum(w for _, _, w in group)
        legend_width = max(legend_width, row_width)
        x = _q(center - row_width / 2 + item_gap / 2)
        row_y = _q(y + 8 + row * 24)
        for kind, text, w in group:
            items.append(
                {
                    "kind": kind,
                    "glyph": [x, row_y, glyph_width, 16],
                    "label": {
                        "text": text,
                        "x": _q(x + glyph_width + label_gap + w / 2),
                        "y": _q(row_y + 8 + 3.7),
                        "width": w,
                    },
                }
            )
            x = _q(x + stride + w)

    legend_height = row_count * 24 + 8
    scene["legend"] = {
        "box": [_q(center - legend_width / 2), y, legend_width, legend_height],
        "items": items,
    }
    new_width = max(width, legend_width + 16)
    scene["viewBox"] = [
        _q(left - (new_width - width) / 2),
        top,
        new_width,
        _q(height + legend_height + 16),
    ]


def layout(
    raw: Record,
    *,
    view: str | None = None,
    routing: str = "auto",
    crossings: str = "gap",
    style: str = "minimal",
    legend: bool = False,
    font_family: str | None = None,
) -> LayoutScene:
    """Lay out a validated net document in points, with positive y down."""
    if routing not in ("rounded-ortho", "bezier", "auto"):
        raise ValueError(f"Unknown routing: {routing}")
    if crossings not in ("gap", "plain", "hop"):
        raise ValueError(f"Unknown crossings: {crossings}")
    if style not in ("minimal", "inscriptions", "callout"):
        raise ValueError(f"Unknown style: {style}")
    graph = placement.layout(
        build_model(raw, view),
        "causal",
        "ortho" if routing == "rounded-ortho" else routing,
        style,
    )
    left, bottom, right, top = bounds(graph)
    scene: LayoutScene = {
        "version": 1,
        "name": graph["name"],
        "viewBox": _box([left - 8, bottom - 8, right + 8, top + 8]),
        "options": {
            "routing": "rounded-ortho" if graph["routing"] == "ortho" else "bezier",
            "crossings": crossings,
            "style": style,
        },
        "places": [],
        "transitions": [],
        "arcs": [],
    }
    ports: dict[str, list[Record]] = {}
    for key, n in sorted(graph["nodes"].items()):
        x, y, w, h = n["x"], n["y"], n["w"], n["h"]
        tags: list[Record] = []
        for item in n.get("extras", ()):
            tag = _label(item["text"], item["box"], item["kind"])
            if "leader" in item:
                tag["leader"] = [_point(p) for p in item["leader"]]
            tags.append(tag)
        node: Record = {
            "id": key,
            "detail": n["detail"],
            "label": _label(n["label"], n["label_box"], "name"),
            "tags": tags,
        }
        if n["kind"] == "place":
            node.update(
                center=_point([x, y]),
                radius=_q(w / 2),
                tokens=n["tokens"],
                copy=n["copy"],
                fusion=n["fusion"],
            )
            scene["places"].append(node)
        else:
            ports[key] = []
            node.update(
                box=_box([x - w / 2, y - h / 2, x + w / 2, y + h / 2]),
                orientation="vertical" if w < h else "horizontal",
                ports=ports[key],
            )
            scene["transitions"].append(node)
    for i, e in enumerate(decorated_edges(graph, crossings)):
        path = e["commands"]
        source, target = e["source"], e["target"]
        bar, endpoint = (source, path[0]) if source in ports else (target, path[-1])
        ports[bar].append({"arc": i, "point": _point(endpoint[-2:])})
        arc: Record = {
            k: e[k]
            for k in ("source", "target", "kind", "weight", "inscription", "detail")
        }
        arc.update(
            commands=_commands(path),
            bridges=_commands(e["bridges"]),
            gaps=[_box(b) for b in e["gaps"]],
            arrow=_arrow(path, e["kind"]),
        )
        if "label_box" in e:
            arc["label"] = _label(e["label"], e["label_box"], "inscription")
        scene["arcs"].append(arc)
    if font_family is not None:
        scene["options"]["fontFamily"] = font_family
    if legend:
        _add_legend(scene)
    return scene
