"""Route arcs on horizontal and vertical lanes, then round each corner."""

from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Sequence
from heapq import heappop, heappush
from itertools import pairwise
from math import inf, sqrt
from typing import Any

from ..metrics import _flatten_cubic

__all__ = ["NoRoute", "_rounded", "_segment", "dist", "flatten", "route"]

type Point = tuple[float, float]
type Command = tuple[Any, ...]
type Record = dict[str, Any]
type Nodes = dict[str, Record]
type Arc = tuple[float, str, str, Point, Point, Point, int]
type Box = tuple[str | int, Point, Point]
type Segment = tuple[int, float, float, float]
type State = tuple[int, int, int]
type Track = tuple[
    list[tuple[float, float, str | int]], list[tuple[float, float, float]], list[float]
]


def dist(a: Point, b: Point) -> float:
    dx, dy = b[0] - a[0], b[1] - a[1]
    return sqrt(dx * dx + dy * dy)


_BEND = 24
_CROSS = 220


class NoRoute(ValueError):
    """The available lanes cannot connect the two ports."""


def _ports(nodes: Nodes, edges: list[Record]) -> Iterator[Arc]:
    """Order each face by approach angle, regardless of arc direction."""
    faces: defaultdict[
        tuple[str, bool, int], list[tuple[float, str, str, str, int, int]]
    ] = defaultdict(list)
    for i, edge in enumerate(edges):
        bar, place = edge["source"], edge["target"]
        if nodes[bar]["kind"] == "place":
            bar, place = place, bar
        n, p = nodes[bar], nodes[place]
        dx, dy = p["x"] - n["x"], p["y"] - n["y"]
        if not dx and not dy:
            raise ValueError(
                f"Cannot route an arc between coincident centers: {bar} and {place}"
            )
        # A copy beside a horizontal bar faces its short end.
        vertical = n["w"] < n["h"]
        along, across = (dy, dx) if vertical else (dx, dy)
        if abs(across) <= min(n["w"], n["h"]) / 2 and abs(along) > abs(across):
            vertical = not vertical
            along, across = across, along
        side = 1 if across > 0 else -1
        faces[bar, vertical, side].append(
            (
                along / abs(across),
                place,
                edge["source"],
                edge["kind"],
                edge["weight"],
                i,
            )
        )

    approaches: defaultdict[tuple[str, Point], list[tuple[float, str, Point, int]]] = (
        defaultdict(list)
    )
    for (bar, vertical, side), arcs in sorted(faces.items()):
        n = nodes[bar]
        length, thickness = (n["h"], n["w"]) if vertical else (n["w"], n["h"])
        normal = (side, 0) if vertical else (0, side)
        step = (length - min(10, length / 3)) / max(1, len(arcs) - 1)
        for j, (_, place, _, _, _, i) in enumerate(sorted(arcs)):
            offset = (j - (len(arcs) - 1) / 2) * step
            across = side * thickness / 2
            dx, dy = (across, offset) if vertical else (offset, across)
            start = n["x"] + dx, n["y"] + dy
            p = nodes[place]
            dx, dy = start[0] - p["x"], start[1] - p["y"]
            along, across = (dy, dx) if vertical else (dx, dy)
            angle = along / abs(across) if across else (inf if along > 0 else -inf)
            approaches[place, normal].append((angle, bar, start, i))

    for (place, normal), ports in approaches.items():
        p = nodes[place]
        spacing = min(10, 0.65 * p["w"] / max(1, len(ports) - 1))
        for j, (_, bar, start, i) in enumerate(sorted(ports)):
            offset = (j - (len(ports) - 1) / 2) * spacing
            end = p["x"] + offset * abs(normal[1]), p["y"] + offset * abs(normal[0])
            yield dist(start, end), bar, place, start, end, normal, i


def _clip(place: Record, anchor: Point, toward: Point) -> Point:
    """Intersect a ray from an interior anchor with the circle."""
    x, y = anchor[0] - place["x"], anchor[1] - place["y"]
    dx, dy = toward[0] - anchor[0], toward[1] - anchor[1]
    a = dx * dx + dy * dy
    b = x * dx + y * dy
    t = (sqrt(b * b + a * ((place["w"] / 2) ** 2 - x * x - y * y)) - b) / a
    return anchor[0] + dx * t, anchor[1] + dy * t


def flatten(commands: Iterable[Command]) -> list[Point]:
    """Use the same 0.25-point chord tolerance as the drawing metrics."""
    points: list[Point] = []
    for cmd in commands:
        op, end = cmd[0], (cmd[-2], cmd[-1])
        if op == "C":
            curve = _flatten_cubic(points[-1], (cmd[1], cmd[2]), (cmd[3], cmd[4]), end)
            for point in curve[1:]:
                if point != points[-1]:
                    points.append(point)
        elif not points or end != points[-1]:
            points.append(end)
    return points


def _toward(origin: Point, p: Point, length: float) -> Point:
    x, y = origin
    dx, dy = p[0] - x, p[1] - y
    return (
        x + length * ((dx > 0) - (dx < 0)),
        y + length * ((dy > 0) - (dy < 0)),
    )


def _rounded(path: Sequence[Point], radius: float) -> list[Command]:
    commands: list[Command] = [("M", *path[0])]
    # Cubic approximation of a quarter circle.
    k = 4 * (sqrt(2) - 1) / 3
    for a, b, c in zip(path, path[1:], path[2:]):
        r = min(radius, dist(a, b) * 0.4, dist(b, c) * 0.4)
        commands.append(("L", *_toward(b, a, r)))
        control = (1 - k) * r
        commands.append(
            ("C", *_toward(b, a, control), *_toward(b, c, control), *_toward(b, c, r))
        )
    commands.append(("L", *path[-1]))
    return commands


def _segment(a: Point, b: Point) -> Segment:
    axis = int(a[0] == b[0])
    low, high = sorted((a[axis], b[axis]))
    return axis, a[1 - axis], low, high


def _tracks(
    boxes: list[Box], used: list[Segment], gap: float
) -> Callable[[Point, Point, str | None], float]:
    """Cache obstacles and crossing costs only on lines the search visits."""
    tracks: dict[tuple[int, float], Track] = {}

    def cost(a: Point, b: Point, ignore: str | None = None) -> float:
        axis, fixed, low, high = _segment(a, b)
        key = axis, fixed
        if key not in tracks:
            other = 1 - axis
            solid = [
                (lo[axis] - gap, hi[axis] + gap, name)
                for name, lo, hi in boxes
                if lo[other] - gap < fixed < hi[other] + gap
            ]
            parallel: list[tuple[float, float, float]] = []
            crossings: list[float] = []
            for direction, at, left, right in used:
                if axis == direction:
                    if abs(fixed - at) < 5:
                        parallel.append((left, right, abs(fixed - at)))
                elif left <= fixed <= right:
                    crossings.append(at)
            tracks[key] = solid, parallel, crossings
        solid, parallel, crossings = tracks[key]
        for start, stop, name in solid:
            if low < stop and start < high and name != ignore:
                return inf
        penalty = 0
        for start, stop, delta in parallel:
            overlap = min(stop, high) - max(start, low)
            if overlap > 0:
                if delta < 1:
                    return inf
                penalty += overlap * (5 - delta)
        for at in crossings:
            if low < at <= high:
                penalty += _CROSS
        return penalty

    return cost


def _targets(
    place: Record, start: Point, anchor: Point, occupied: list[Point], gap: float
) -> Iterator[tuple[Point, Point, float]]:
    """Offer four faces. Keep a straight approach when it fits the circle."""
    center = place["x"], place["y"]
    radius = place["w"] / 2
    for axis in (0, 1):
        other = 1 - axis
        offsets = [center[other], anchor[other]]
        if abs(start[other] - center[other]) <= 0.65 * radius:
            offsets.append(start[other])
        offsets.extend(center[other] + sign * 0.56 * radius for sign in (-1, 1))
        for offset in dict.fromkeys(offsets):
            root = (center[0], offset) if axis == 0 else (offset, center[1])
            for side in (-1, 1):
                at = root[axis] + side * (radius + gap)
                stub = (at, offset) if axis == 0 else (offset, at)
                tip = _clip(place, root, stub)
                separation = min((dist(tip, p) for p in occupied), default=inf)
                if separation >= min(gap, 3):
                    penalty = 12 * max(0, 8 - separation)
                    penalty += 1.5 * abs(offset - anchor[other])
                    yield stub, tip, penalty


def _lanes(
    start: Point, center: Point, boxes: list[Box], gap: float
) -> list[set[float]]:
    """Add tracks between ranks and beyond both sides of the intervening rows."""
    lanes: list[set[float]] = [set(), set()]
    for axis in (0, 1):
        other = 1 - axis
        a, b = start[axis], center[axis]
        tracks = lanes[axis]
        tracks.update((a, (a + b) / 2, a - 18, a + 18, b - 32, b + 32))
        low, high = sorted((start[other], center[other]))
        left, right = sorted((a, b))
        for _, lo, hi in boxes:
            if hi[other] < low - 24 or lo[other] > high + 24:
                continue
            left, right = min(left, lo[axis]), max(right, hi[axis])
            if lo[axis] < max(a, b) + 45 and hi[axis] > min(a, b) - 45:
                # Leave room for a name between the lane and a row of bars.
                clearance = gap + 13
                tracks.update((lo[axis] - clearance, hi[axis] + clearance))
        for extra in (24, 36, 48):
            tracks.update((left - extra, right + extra))
    return lanes


def _path(
    arc: Arc,
    nodes: Nodes,
    boxes: list[Box],
    used: list[Segment],
    occupied: list[Point],
    gap: float,
) -> list[Point] | None:
    _, bar, place, port, anchor, normal, _ = arc
    p = nodes[place]
    center = p["x"], p["y"]
    start = port[0] + gap * normal[0], port[1] + gap * normal[1]
    cost = _tracks(boxes, used, gap)
    if cost(port, start, bar) == inf:
        return None

    targets: dict[Point, tuple[Point, float]] = {}
    for stub, tip, penalty in _targets(p, port, anchor, occupied, gap):
        extra = cost(stub, tip, place)
        if extra != inf:
            targets[stub] = tip, penalty + extra + dist(stub, tip)
    if not targets:
        return None

    lanes = _lanes(start, center, boxes, gap)
    for x, y in targets:
        lanes[0].add(x)
        lanes[1].add(y)
    xs, ys = map(sorted, lanes)
    origin = xs.index(start[0]), ys.index(start[1]), int(normal[0] == 0)
    costs: dict[State, float] = {origin: 0}
    parent: dict[State, State] = {}
    queue: list[tuple[float, float, State]] = [(0, 0, origin)]
    best, limit = None, inf
    while queue:
        bound, spent, state = heappop(queue)
        if bound >= limit:
            break
        if spent != costs[state]:
            continue
        i, j, axis = state
        a = xs[i], ys[j]
        if a in targets:
            tip, extra = targets[a]
            total = spent + extra + (_BEND + 4 if a[axis] == tip[axis] else 0)
            if total < limit:
                best, limit = (state, tip), total
        neighbors = (i - 1, j, 0), (i + 1, j, 0), (i, j - 1, 1), (i, j + 1, 1)
        for u, v, direction in neighbors:
            if not (0 <= u < len(xs) and 0 <= v < len(ys)):
                continue
            b = xs[u], ys[v]
            candidate = spent + abs(b[direction] - a[direction])
            if direction != axis:
                candidate += _BEND + (4 if state == origin else 0)
            nxt = u, v, direction
            if candidate >= costs.get(nxt, inf):
                continue
            candidate += cost(a, b, None)
            if candidate >= costs.get(nxt, inf):
                continue
            remaining = abs(b[0] - center[0]) + abs(b[1] - center[1])
            remaining -= p["w"] / sqrt(2)
            if abs(b[1 - direction] - center[1 - direction]) > p["w"] / 2:
                remaining += _BEND
            if candidate + remaining < limit:
                costs[nxt] = candidate
                parent[nxt] = state
                heappush(queue, (candidate + remaining, candidate, nxt))

    if not best:
        return None
    state, tip = best
    path = [tip]
    while True:
        i, j, axis = state
        point = xs[i], ys[j]
        if point[axis] == path[-1][axis]:
            path.append(point)
        if state == origin:
            break
        state = parent[state]
    path.append(port)
    path.reverse()
    return path


def _crossings(segments: list[Segment], others: list[Segment]) -> Iterator[Point]:
    for axis, at, low, high in segments:
        for direction, fixed, start, stop in others:
            if axis != direction and low < fixed < high and start < at < stop:
                yield fixed, at


def _straighten(
    path: list[Point],
    arc: Arc,
    nodes: Nodes,
    boxes: list[Box],
    segments: dict[int, list[Segment]],
) -> list[Point]:
    """Slide a bar port to remove a short S-turn if the new lane is clear."""
    if len(path) != 4:
        return path
    _, bar, place, port, _, normal, i = arc
    tip = path[-1]
    axis = int(normal[0] == 0)
    other = 1 - axis
    if (
        abs(port[other] - tip[other]) > 6
        or path[1][axis] != path[2][axis]
        or (tip[axis] - path[2][axis]) * normal[axis] <= 0
    ):
        return path
    n = nodes[bar]
    half = (n["w"] if other == 0 else n["h"]) / 2
    offset = abs(tip[other] - (n["x"] if other == 0 else n["y"]))
    if offset > half - min(3, half / 3):
        return path
    start = (port[0], tip[1]) if axis == 0 else (tip[0], port[1])
    lane = _segment(start, tip)
    _, fixed, low, high = lane
    for name, lo, hi in boxes:
        if name in (bar, place):
            continue
        if (
            lo[other] - 3 < fixed < hi[other] + 3
            and lo[axis] - 3 < high
            and hi[axis] + 3 > low
        ):
            return path
    # Keep the full corner radius clear, even where a lane ends.
    for j, pieces in segments.items():
        if i == j:
            continue
        for direction, at, left, right in pieces:
            if axis == direction:
                if abs(at - fixed) < 7 and left < high + 7 and right > low - 7:
                    return path
            elif low - 7 < at < high + 7 and left - 7 < fixed < right + 7:
                return path
    segments[i] = [lane]
    return [start, tip]


def route(graph: Record) -> None:
    """Route short arcs first. Each later arc can see the lanes already in use."""
    nodes, edges = graph["nodes"], graph["edges"]
    boxes: list[Box] = [
        (
            name,
            (n["x"] - n["w"] / 2, n["y"] - n["h"] / 2),
            (n["x"] + n["w"] / 2, n["y"] + n["h"] / 2),
        )
        for name, n in sorted(nodes.items())
    ]
    obstacles: list[tuple[float, float, float, float]] = graph.get("obstacles", [])
    boxes.extend(
        (i, (left, bottom), (right, top))
        for i, (left, bottom, right, top) in enumerate(obstacles)
    )
    arcs = sorted(_ports(nodes, edges))
    paths: dict[int, tuple[list[Point], int]] = {}
    segments: dict[int, list[Segment]] = {}
    occupied: defaultdict[str, list[Point]] = defaultdict(list)
    used: list[Segment] = []
    revisit: set[int] = set()
    for arc in arcs:
        _, bar, place, _, _, _, i = arc
        for gap in (11, 5, 1):
            path = _path(arc, nodes, boxes, used, occupied[place], gap)
            if path:
                break
        else:
            raise NoRoute(f"No clear route between {bar} and {place}")
        occupied[place].append(path[-1])
        paths[i] = path, gap
        pieces = [_segment(a, b) for a, b in pairwise(path)]
        for j, earlier in segments.items():
            if j not in revisit and any(_crossings(pieces, earlier)):
                revisit.add(j)
        segments[i] = pieces
        used.extend(pieces)

    # An early route could not see longer arcs that now cross it.
    for arc in arcs:
        _, bar, place, _, _, _, i = arc
        path, gap = paths[i]
        if i in revisit:
            others = [s for j, pieces in segments.items() if i != j for s in pieces]
            count = sum(1 for _ in _crossings(segments[i], others))
            if count:
                occupied[place].remove(path[-1])
                alternative = _path(arc, nodes, boxes, others, occupied[place], gap)
                if alternative:
                    pieces = [_segment(a, b) for a, b in pairwise(alternative)]
                    if sum(1 for _ in _crossings(pieces, others)) < count:
                        path, segments[i] = alternative, pieces
                occupied[place].append(path[-1])
        paths[i] = path, gap

    for arc in arcs:
        _, bar, _, _, _, _, i = arc
        path, gap = paths[i]
        path = _straighten(path, arc, nodes, boxes, segments)
        edge = edges[i]
        if edge["source"] != bar:
            path.reverse()
        edge["commands"] = _rounded(path, min(6, gap))
        edge["points"] = flatten(edge["commands"])
