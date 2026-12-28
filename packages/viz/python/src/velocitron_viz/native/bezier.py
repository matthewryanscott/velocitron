"""Fit cubic arcs to the clear lanes chosen by the orthogonal router."""

from collections.abc import Iterable, Iterator
from itertools import pairwise
from math import inf

from .routing import Command, Nodes, Point, Record, dist, flatten

type Bounds = tuple[float, float, float, float]
type Path = tuple[Bounds, list[Point]]
type Obstacle = tuple[str | None, Bounds, bool]


def _mix(a: Point, b: Point, fraction: float) -> Point:
    return (a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction)


def _direct(
    start: Point, exit_point: Point, end: Point, place: Record
) -> Iterator[list[Command]]:
    """Keep the bar normal and aim the other tangent at the place center."""
    center = place["x"], place["y"]
    axis = 1 if start[0] == exit_point[0] else 0
    rise = center[axis] - start[axis]
    if rise * (exit_point[axis] - start[axis]) <= 0:
        return
    radius = place["w"] / 2
    clearance = abs(rise) - radius
    if clearance > 0:
        reach = min(0.8 * clearance, max(0.5 * clearance, 0.32 * dist(start, end)))
        handle = _mix(start, exit_point, reach / dist(start, exit_point))
        contact = _mix(center, handle, radius / dist(center, handle))
        yield [("M", *start), ("C", *handle, *_mix(contact, handle, 0.4), *contact)]

    # Adjacent arcs may need the original spacing on the circle.
    depth = end[axis] - start[axis]
    if rise * depth > 0 and (center[axis] - end[axis]) * rise > 0:
        handle = _mix(start, exit_point, 0.48 * abs(depth) / dist(start, exit_point))
        other = (end[0] + start[0] - handle[0], end[1] + start[1] - handle[1])
        yield [("M", *start), ("C", *handle, *other, *end)]


def _corners(commands: list[Command]) -> list[Point]:
    """Recover each turn from the intersection of its two tangent lines."""
    points: list[Point] = [(commands[0][-2], commands[0][-1])]
    for prev, cmd in pairwise(commands):
        if cmd[0] == "C":
            _, x, y, u, v, _, _ = cmd
            points.append((x, v) if prev[-2] == x else (u, y))
        elif prev[0] == "L":
            points.append((prev[-2], prev[-1]))
    points.append((commands[-1][-2], commands[-1][-1]))
    return points


def _sweep(points: list[Point], reach: float) -> list[Command]:
    """Join broad curves at lane midpoints. Shorten them near obstacles."""
    commands: list[Command] = [("M", *points[0])]
    last = len(points) - 2
    for i in range(1, last + 1):
        a, b, c = points[i - 1], points[i], points[i + 1]
        before = min(1 if i == 1 else 0.5, reach / dist(a, b))
        after = min(1 if i == last else 0.5, reach / dist(b, c))
        p = a if before == 1 else _mix(a, b, 1 - before)
        q = c if after == 1 else _mix(b, c, after)
        if p != commands[-1][-2:]:
            commands.append(("L", *p))
        commands.append(("C", *_mix(p, b, 0.48), *_mix(q, b, 0.48), *q))
    if commands[-1][-2:] != points[-1]:
        commands.append(("L", *points[-1]))
    return commands


def _bounds(points: list[Point]) -> Bounds:
    x, y = zip(*points)
    return min(x), min(y), max(x), max(y)


def _near(box: Bounds, other: Bounds, pad: float) -> bool:
    return (
        box[0] <= other[2] + pad
        and box[2] >= other[0] - pad
        and box[1] <= other[3] + pad
        and box[3] >= other[1] - pad
    )


def _blocked(
    points: list[Point], bounds: Bounds, boxes: list[Obstacle], edge: Record
) -> bool:
    for name, box, circle in boxes:
        # Allow contact only at the two attached symbols.
        pad = -1e-6 if name in (edge["source"], edge["target"]) else 3
        if not _near(bounds, box, pad):
            continue
        left, b, r, t = box
        x, y = (left + r) / 2, (b + t) / 2
        rx, ry = (r - left) / 2 + pad, (t - b) / 2 + pad
        for (u, v), (s, w) in pairwise(points):
            if (
                u < left - pad
                and s < left - pad
                or u > r + pad
                and s > r + pad
                or v < b - pad
                and w < b - pad
                or v > t + pad
                and w > t + pad
            ):
                continue
            dx, dy = s - u, w - v
            if circle:
                f = ((x - u) * dx + (y - v) * dy) / (dx * dx + dy * dy)
                f = min(1, max(0, f))
                if (x - u - f * dx) ** 2 + (y - v - f * dy) ** 2 < rx * rx:
                    return True
            elif abs(dx * (y - v) - dy * (x - u)) <= abs(dx) * ry + abs(dy) * rx:
                return True
    return False


def _crossings(
    points: list[Point],
    bounds: Bounds,
    others: Iterable[Path],
    *,
    reject_overlap: bool = True,
) -> float:
    """Count hits against both fitted and pending paths. Reject shared lanes."""
    hits = 0
    for box, path in others:
        if not _near(bounds, box, 0.5):
            continue
        for a, b in pairwise(points):
            x, y = a
            dx, dy = b[0] - x, b[1] - y
            left, right = min(x, b[0]) - 0.5, max(x, b[0]) + 0.5
            low, high = min(y, b[1]) - 0.5, max(y, b[1]) + 0.5
            for c, d in pairwise(path):
                u, v = c
                s, t = d
                if (
                    u < left
                    and s < left
                    or u > right
                    and s > right
                    or v < low
                    and t < low
                    or v > high
                    and t > high
                ):
                    continue
                p = dx * (v - y) - dy * (u - x)
                q = dx * (t - y) - dy * (s - x)
                r = (s - u) * (y - v) - (t - v) * (x - u)
                h = r + p - q
                if reject_overlap and (
                    max(abs(p), abs(q)) <= 0.5 * dist(a, b)
                    or max(abs(r), abs(h)) <= 0.5 * dist(c, d)
                ):
                    return inf
                # Half-open segments count a hit at a flatten joint only once.
                if (p > 0) != (q > 0) and (r > 0) != (h > 0):
                    hits += 1
    return hits


def _options(edge: Record, nodes: Nodes) -> Iterator[list[Command]]:
    points = _corners(edge["commands"])
    source, target = nodes[edge["source"]], nodes[edge["target"]]
    reverse = source["kind"] == "place"
    if reverse:
        start, corner, end = points[-1], points[-2], points[0]
    else:
        start, corner, end = points[0], points[1], points[-1]
    for curve in _direct(start, corner, end, source if reverse else target):
        if reverse:
            _, x, y, u, v, s, t = curve[1]
            curve = [("M", s, t), ("C", u, v, x, y, *start)]
        yield curve
    yield _sweep(points, inf)
    longest = max(dist(a, b) for a, b in pairwise(points))
    for reach in (56, 24, 12):
        if reach < longest:
            yield _sweep(points, reach)


def smooth(graph: Record) -> None:
    """Replace orthogonal detours in place without adding crossings."""
    nodes, edges = graph["nodes"], graph["edges"]
    boxes: list[Obstacle] = []
    for name, n in nodes.items():
        x, y, w, h = n["x"], n["y"], n["w"] / 2, n["h"] / 2
        boxes.append((name, (x - w, y - h, x + w, y + h), n["kind"] == "place"))
    boxes.extend((None, box, False) for box in graph.get("obstacles", ()))
    paths: dict[int, Path] = {
        i: (_bounds(e["points"]), e["points"]) for i, e in enumerate(edges)
    }
    for i, edge in enumerate(edges):
        if len(edge["points"]) == 2:
            continue
        old_box, old = paths.pop(i)
        # Prefer the first cubic on a tie with the original path.
        limit = _crossings(old, old_box, paths.values(), reject_overlap=False) + 1
        chosen = old_box, old
        for commands in _options(edge, nodes):
            points = flatten(commands)
            bounds = _bounds(points)
            if _blocked(points, bounds, boxes, edge):
                continue
            if any(
                dist(p, q) < 5
                for p, prev in ((points[0], old[0]), (points[-1], old[-1]))
                if p != prev
                for _, other in paths.values()
                for q in (other[0], other[-1])
            ):
                continue
            hits = _crossings(points, bounds, paths.values())
            if hits < limit:
                edge.update(points=points, commands=commands)
                chosen = bounds, points
                limit = hits
                if hits == 0:
                    break
        paths[i] = chosen
