"""Convert the layout's Cartesian coordinates to a portable, y-down scene."""

from collections.abc import Iterable, Sequence
from math import floor, hypot
from typing import Any, TypedDict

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


def scene_json(scene: LayoutScene) -> str:
    """Serialize a scene without whitespace or a trailing newline."""
    return canonical(scene)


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


def layout(
    raw: Record,
    *,
    view: str | None = None,
    routing: str = "rounded-ortho",
    crossings: str = "gap",
    style: str = "minimal",
) -> LayoutScene:
    """Lay out a validated net document in points, with positive y down."""
    if routing not in ("rounded-ortho", "bezier"):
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
        "options": {"routing": routing, "crossings": crossings, "style": style},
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
    return scene
