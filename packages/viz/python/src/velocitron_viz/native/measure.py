"""Score routed drawings in points, before crossing marks and SVG padding."""

from collections.abc import Iterable, Iterator, Sequence
from itertools import chain, combinations, pairwise
from math import dist
from typing import Any

from .. import metrics as viz

__all__ = ["_extent", "_extras", "_ir_boxes", "_overlap", "bounds", "measure"]

Box = tuple[float, float, float, float]
Graph = dict[str, Any]


def _box(x: float, y: float, width: float, height: float) -> Box:
    return x - width / 2, y - height / 2, x + width / 2, y + height / 2


def _extent(
    boxes: Iterable[Sequence[float]], points: Iterable[Sequence[float]] = ()
) -> Box:
    left = bottom = float("inf")
    right = top = -left
    for x0, y0, x1, y1 in boxes:
        left, bottom = min(left, x0), min(bottom, y0)
        right, top = max(right, x1), max(top, y1)
    for x, y in points:
        left, bottom = min(left, x), min(bottom, y)
        right, top = max(right, x), max(top, y)
    if left > right:
        return 0.0, 0.0, 0.0, 0.0
    return left, bottom, right, top


def _ir_boxes(graph: Graph) -> Iterator[tuple[str, float, Box, Sequence[float] | None]]:
    for name, node in graph["nodes"].items():
        x, y = node["x"], node["y"]
        yield name, x, _box(x, y, node["w"], node["h"]), node["label_box"]


def _extras(graph: Graph) -> Iterator[tuple[tuple[str, int], Sequence[float]]]:
    for name, node in graph["nodes"].items():
        for index, extra in enumerate(node.get("extras", ())):
            yield (name, index), extra["box"]


def bounds(graph: Graph) -> Box:
    boxes = (
        box for _, _, node, label in _ir_boxes(graph) for box in (node, label) if box
    )
    inscriptions = (e["label_box"] for e in graph["edges"] if "label_box" in e)
    return _extent(
        chain(boxes, inscriptions, (box for _, box in _extras(graph))),
        (p for e in graph["edges"] for p in e["points"]),
    )


def _corners(box: Box) -> tuple[viz.Point, ...]:
    x0, y0, x1, y1 = box
    return (x0, y0), (x1, y0), (x1, y1), (x0, y1)


def _ir_node(name: str, node: dict[str, Any], box: Box) -> viz._Node:
    if node["kind"] == "place":
        shape = viz._Ellipse((node["x"], node["y"]), (node["w"] / 2, node["h"] / 2))
    else:
        shape = viz._Polygon(_corners(box))
    return viz._Node(name, shape)


def _overlap(a: Sequence[float], b: Sequence[float]) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _cuts_box(a: viz.Point, b: viz.Point, box: Sequence[float], eps: float) -> bool:
    """Clip to the open rectangle, including diagonals through two corners."""
    enter, leave = 0.0, 1.0
    for i in (0, 1):
        delta = b[i] - a[i]
        if not delta:
            if not box[i] < a[i] < box[i + 2]:
                return False
            continue
        start = (box[i] - a[i]) / delta
        end = (box[i + 2] - a[i]) / delta
        enter = max(enter, min(start, end))
        leave = min(leave, max(start, end))
    return (leave - enter) * dist(a, b) > eps


def _label_hits_shape(box: Sequence[float], shape: viz._Ellipse | viz._Polygon) -> bool:
    x0, y0, x1, y1 = box
    if isinstance(shape, viz._Ellipse):
        cx, cy = shape.center
        rx, ry = shape.radius
        dx = max(x0 - cx, cx - x1, 0)
        dy = max(y0 - cy, cy - y1, 0)
        return (dx / rx) ** 2 + (dy / ry) ** 2 < 1

    points = shape.points
    return viz._strictly_inside(((x0 + x1) / 2, (y0 + y1) / 2), points) or any(
        _cuts_box(points[i - 1], point, box, 0) for i, point in enumerate(points)
    )


def _label_collisions(
    labels: list[Sequence[float]],
    nodes: list[tuple[Box, viz._Node]],
    visible: list[viz._Edge],
    eps: float,
    first_arc: int,
) -> tuple[int, int, int]:
    arcs = [(_extent((), e.polylines[0]), e.polylines[0]) for e in visible]
    label_nodes = label_arcs = arc_hits = 0
    for index, label in enumerate(labels):
        node_hits = sum(
            _label_hits_shape(label, node.shape)
            for box, node in nodes
            if _overlap(label, box)
        )
        edge_hits = sum(
            any(_cuts_box(a, b, label, eps) for a, b in pairwise(points))
            for box, points in arcs
            if _overlap(label, box)
        )
        label_nodes += node_hits
        label_arcs += edge_hits
        if index >= first_arc:
            arc_hits += node_hits + edge_hits
    return label_nodes, label_arcs, arc_hits


def measure(graph: Graph) -> dict[str, int | float]:
    """Count each label pair, label–node pair and label–arc pair once."""
    boxes = list(_ir_boxes(graph))
    nodes = {
        i: _ir_node(name, graph["nodes"][name], box)
        for i, (name, _, box, _) in enumerate(boxes)
    }
    edges = [
        viz._Edge(
            str(i),
            e["source"],
            e["target"],
            False,
            (tuple((x, y) for x, y in e["points"]),),
        )
        for i, e in enumerate(graph["edges"])
    ]
    eps = viz._drawing_eps(edges, nodes)
    crossings, overlaps = viz._relate_edges(edges, eps)
    lengths = [viz._polyline_length(e) for e in edges]
    total = sum(lengths)
    labels = [label for _, _, _, label in boxes if label and label[0] < label[2]]
    labels.extend(box for _, box in _extras(graph))
    first_arc = len(labels)
    labels.extend(e["label_box"] for e in graph["edges"] if "label_box" in e)
    label_nodes, label_arcs, arc_hits = _label_collisions(
        labels,
        [(box, nodes[i]) for i, (_, _, box, _) in enumerate(boxes)],
        edges,
        eps,
        first_arc,
    )
    pairs = 0
    for i, j in combinations(range(len(labels)), 2):
        if _overlap(labels[i], labels[j]):
            pairs += 1
            arc_hits += j >= first_arc
    left, bottom, right, top = _extent(
        chain((box for _, _, box, _ in boxes), labels),
        (p for edge in edges for p in edge.polylines[0]),
    )
    width, height = right - left, top - bottom
    x = {name: center for name, center, _, _ in boxes}

    def correct(sides: Iterable[Sequence[str]]) -> int:
        return sum(
            x[copy] < x[transition] if side == "left" else x[copy] > x[transition]
            for copy, transition, side in sides
        )

    return {
        "crossings": len(crossings),
        "overlaps": len(overlaps),
        "edge_nodes": len(viz._edges_through_nodes(edges, nodes, eps)),
        "total_length": round(total, 4),
        "mean_length": round(total / len(edges), 4) if edges else 0.0,
        "max_length": round(max(lengths, default=0.0), 4),
        "bends": sum(viz._bend_count(e, eps) for e in edges),
        "area": width * height,
        "aspect": width / height if height else 0.0,
        "labels": pairs,
        "arc_labels": len(labels) - first_arc,
        "arc_label_hits": arc_hits,
        "label_nodes": label_nodes,
        "label_arcs": label_arcs,
        "correct": correct(graph["sides"]),
        "sides": len(graph["sides"]),
        "inferred_correct": correct(graph["inferred"]),
        "inferred_sides": len(graph["inferred"]),
        "edges": len(edges),
    }
