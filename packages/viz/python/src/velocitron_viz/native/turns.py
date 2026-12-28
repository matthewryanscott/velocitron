from collections.abc import Iterator, Sequence
from itertools import pairwise
from typing import Any

from .labels import _marker
from .measure import _extent, _extras, _ir_boxes, _overlap
from .routing import _rounded, _segment, flatten


def protected_boxes(graph: dict[str, Any]) -> Iterator[Sequence[float]]:
    for _, _, node, label in _ir_boxes(graph):
        yield node
        if label:
            yield label
    for _, box in _extras(graph):
        yield box
    for edge in graph["edges"]:
        yield _marker(edge)
        if "label_box" in edge:
            yield edge["label_box"]


def _vertices(commands: list[tuple[Any, ...]]) -> Iterator[tuple[float, float]]:
    yield commands[0][-2], commands[0][-1]
    for line, turn in pairwise(commands):
        if turn[0] == "C":
            # Intersect the incoming and outgoing tangents.
            x, y = line[-2:]
            yield (turn[-2], y) if turn[2] == y else (x, turn[-1])
    yield commands[-1][-2], commands[-1][-1]


def crossing_turns(graph: dict[str, Any]) -> dict[str, Any]:
    """Tighten bends that leave less than four points beside a crossing."""
    edges: list[dict[str, Any]] = graph["edges"]
    protected = list(protected_boxes(graph))
    # Two rounded turns can hide the same crossing. Intersect the full lanes.
    paths = [list(_vertices(edge["commands"])) for edge in edges]
    lanes: list[list[tuple[int, float, float, float]]] = [[], []]
    for i, path in enumerate(paths):
        for a, b in pairwise(path):
            axis, fixed, low, high = _segment(a, b)
            lanes[axis].append((i, fixed, low, high))
    for i, edge in enumerate(edges):
        commands = edge["commands"]
        vertices = paths[i]
        for k in range(1, len(vertices) - 1):
            j = 2 * k
            start, end = commands[j - 1][-2:], commands[j][-2:]
            radius = abs(start[0] - end[0])
            limit = radius
            corner = vertices[k]
            for neighbor in (vertices[k - 1], vertices[k + 1]):
                axis, fixed, low, high = _segment(corner, neighbor)
                for other, at, lo, hi in lanes[1 - axis]:
                    if other != i and low < at < high and lo < fixed < hi:
                        limit = min(limit, max(0.5, abs(at - corner[axis]) - 4))
            if limit == radius:
                continue
            swept = _extent((), (start, end))
            if any(_overlap(swept, box) for box in protected):
                continue
            if commands is edge["commands"]:
                commands = commands.copy()
            commands[j - 1 : j + 1] = _rounded(vertices[k - 1 : k + 2], limit)[1:3]
        if commands is not edge["commands"]:
            if edges is graph["edges"]:
                edges = edges.copy()
            edges[i] = dict(edge, commands=commands, points=flatten(commands))
    return graph if edges is graph["edges"] else dict(graph, edges=edges)
