from collections import defaultdict
from collections.abc import Sequence
from itertools import pairwise
from math import sqrt
from typing import Any

from .measure import _extent, _overlap
from .routing import Command, Point, _segment, flatten
from .turns import crossing_turns, protected_boxes

type Box = tuple[float, float, float, float]
type Key = tuple[int, int]
type Run = tuple[Key, float, float, float]
type Obstacles = list[tuple[Key | None, Sequence[float]]]
type Cuts = dict[int, list[Box]]
type Hops = dict[Key, list[tuple[float, float]]]


def _geometry(graph: dict[str, Any]) -> tuple[list[Run], list[Run], Obstacles]:
    runs: list[list[Run]] = [[], []]
    obstacles: Obstacles = [(None, box) for box in protected_boxes(graph)]
    for i, edge in enumerate(graph["edges"]):
        commands: list[Command] = edge["commands"]
        for j, (prev, cmd) in enumerate(pairwise(commands), 1):
            a, b = _end(prev), _end(cmd)
            key = i, j
            obstacles.append((key, _extent((), (a, b))))
            if cmd[0] == "L":
                axis, fixed, low, high = _segment(a, b)
                runs[axis].append((key, fixed, low, high))
    return runs[0], runs[1], obstacles


def _cut(
    x: float,
    center: float,
    bottom: float,
    top: float,
    sizes: tuple[float, ...],
    obstacles: Obstacles,
    h: Key,
    v: Key,
) -> Box | None:
    for half in sizes:
        if min(center - bottom, top - center) < half + 1:
            continue
        cut = (x - 1, center - half, x + 1, center + half)
        if not any(k not in (h, v) and _overlap(cut, box) for k, box in obstacles):
            return cut
    return None


def decorations(graph: dict[str, Any], style: str) -> tuple[Cuts, Hops]:
    """Return cuts by vertical edge and hops by horizontal line command."""
    if style == "plain":
        return {}, {}
    if style not in ("gap", "hop"):
        raise ValueError(f"Unknown crossing style: {style}")
    horizontal, vertical, obstacles = _geometry(graph)
    rises = (4, -4, 3, -3, 2, -2, 0) if style == "hop" else (0,)
    cuts: Cuts = defaultdict(list)
    hops: Hops = defaultdict(list)
    for h, y, left, right in horizontal:
        hits = sorted(
            (x, v, bottom, top)
            for v, x, bottom, top in vertical
            if h[0] != v[0] and left < x < right and bottom < y < top
        )
        for i, (x, v, bottom, top) in enumerate(hits):
            room = min(x - left, right - x) - 1
            if i:
                room = min(room, (x - hits[i - 1][0] - 1) / 2)
            if i + 1 < len(hits):
                room = min(room, (hits[i + 1][0] - x - 1) / 2)
            for rise in rises:
                r = abs(rise)
                if r and r > room:
                    continue
                center = y + rise
                bridge = (x - r, min(y, center), x + r, max(y, center))
                if r:
                    pad = 1.6 - 1e-6
                    clearance = (
                        x - r - pad,
                        bridge[1] - pad,
                        x + r + pad,
                        bridge[3] + pad,
                    )
                    if any(
                        k not in (h, v) and _overlap(clearance, box)
                        for k, box in obstacles
                    ):
                        continue
                sizes = (2.5, 2) if r else (3.5, 2.5, 2)
                cut = _cut(x, center, bottom, top, sizes, obstacles, h, v)
                if not cut:
                    continue
                if r:
                    hops[h].append((x, rise))
                    obstacles.append((h, bridge))
                cuts[v[0]].append(cut)
                obstacles.append((v, cut))
                break
    return cuts, hops


def _end(cmd: Command) -> Point:
    return cmd[-2], cmd[-1]


def _bridge(edge: dict[str, Any], start: Point, end: Point, side: int) -> None:
    # Two quarter circles keep the crest on the semicircle.
    k = 4 * (sqrt(2) - 1) / 3
    x, y = start
    u, v = end
    dx, dy = (u - x) / 2, (v - y) / 2
    nx, ny = -side * dy, side * dx
    a, b = x + dx + nx, y + dy + ny
    first = ("C", x + k * nx, y + k * ny, a - k * dx, b - k * dy, a, b)
    last = ("C", a + k * dx, b + k * dy, u + k * nx, v + k * ny, u, v)
    edge["commands"].extend((first, last))
    edge["bridges"].extend((("M", x, y), first, last))


def _mix(a: Point, b: Point, t: float) -> Point:
    return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t


def _split(a: Point, cmd: Command, t: float) -> tuple[Command, Command]:
    d = _end(cmd)
    if cmd[0] == "L":
        return ("L", *_mix(a, d, t)), cmd
    b, c = (cmd[1], cmd[2]), (cmd[3], cmd[4])
    p, q, r = _mix(a, b, t), _mix(b, c, t), _mix(c, d, t)
    s, u = _mix(p, q, t), _mix(q, r, t)
    return ("C", *p, *s, *_mix(s, u, t)), ("C", *u, *r, *d)


def _offset(
    a: Point, cmd: Command, hit: Point, direction: Point, distance: float
) -> float:
    # Project onto the crossing tangent, not the length of a single flatten chord.
    def project(x: float, y: float) -> float:
        return (x - hit[0]) * direction[0] + (y - hit[1]) * direction[1]

    p, s = project(*a), project(cmd[-2], cmd[-1])
    if distance <= p:
        return 0.0
    if distance >= s:
        return 1.0
    if cmd[0] == "L":
        return (distance - p) / (s - p)
    q, r = project(cmd[1], cmd[2]), project(cmd[3], cmd[4])
    lo, hi = 0.0, 1.0
    for _ in range(32):
        mid = (lo + hi) / 2
        t = 1 - mid
        value = t * t * (p * t + 3 * q * mid) + mid * mid * (3 * r * t + s * mid)
        if value < distance:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


type Chord = tuple[Key, Point, Point, float]
type Spans = dict[Key, list[tuple[float, float, int]]]


def _chords(edge: dict[str, Any], i: int) -> list[Chord]:
    path: list[Point] = edge["points"]
    commands: list[Command] = edge["commands"]
    chords: list[Chord] = []
    j = 1
    end = _end(commands[j])
    for a, b in pairwise(path):
        while a == end:
            j += 1
            end = _end(commands[j])
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = sqrt(dx * dx + dy * dy)
        chords.append(((i, j), a, (dx / length, dy / length), length))
    return chords


def _curve_marks(graph: dict[str, Any], style: str) -> tuple[Cuts, Spans]:
    edges: list[dict[str, Any]] = graph["edges"]
    paths = [_chords(edge, i) for i, edge in enumerate(edges)]
    bounds = [_extent((), edge["points"]) for edge in edges]
    boxes = list(protected_boxes(graph))
    cuts: Cuts = defaultdict(list)
    spans: Spans = defaultdict(list)
    for i, path in enumerate(paths):
        left, bottom, right, top = bounds[i]
        for j in range(i):
            x0, y0, x1, y1 = bounds[j]
            if right < x0 or x1 < left or top < y0 or y1 < bottom:
                continue
            for key, a, u, length in path:
                for other, c, v, size in paths[j]:
                    cross = u[0] * v[1] - u[1] * v[0]
                    if abs(cross) < 1e-9:
                        continue
                    dx, dy = c[0] - a[0], c[1] - a[1]
                    t = (dx * v[1] - dy * v[0]) / cross
                    s = (dx * u[1] - dy * u[0]) / cross
                    if not (0 <= t < length and 0 <= s < size):
                        continue
                    hit = a[0] + t * u[0], a[1] + t * u[1]
                    if abs(u[0]) >= abs(v[0]):
                        over, under, along, across = key, j, u, v
                    else:
                        over, under, along, across = other, i, v, u
                    commands = edges[over[0]]["commands"]
                    start, cmd = _end(commands[over[1] - 1]), commands[over[1]]
                    x, y = hit
                    side = 1 if along[0] >= 0 else -1
                    sign = (
                        side if along[0] * across[1] > along[1] * across[0] else -side
                    )
                    for r in (4, 3, 2, 0) if style == "hop" else (0,):
                        half = 2.5 if r else 3.5
                        cx, cy = x + sign * r * across[0], y + sign * r * across[1]
                        cut = (cx - half, cy - half, cx + half, cy + half)
                        pad = r + 1.6
                        room = (x - pad, y - pad, x + pad, y + pad) if r else cut
                        if any(
                            _overlap(room, box) or _overlap(cut, box) for box in boxes
                        ):
                            continue
                        if r:
                            lo = _offset(start, cmd, hit, along, -r)
                            hi = _offset(start, cmd, hit, along, r)
                            if lo < 1e-7 or hi > 1 - 1e-7:
                                continue
                            spans[over].append((lo, hi, side))
                            boxes.append(room)
                        cuts[under].append(cut)
                        boxes.append(cut)
                        break
    return cuts, spans


def decorated_edges(graph: dict[str, Any], crossings: str) -> list[dict[str, Any]]:
    spans: Spans = {}
    hops: Hops = {}
    if graph["routing"] == "bezier" and crossings in ("gap", "hop"):
        cuts, spans = _curve_marks(graph, crossings)
    else:
        if crossings != "plain":
            graph = crossing_turns(graph)
        cuts, hops = decorations(graph, crossings)
    edges: list[dict[str, Any]] = [
        {**edge, "gaps": cuts.get(i, []), "bridges": []}
        for i, edge in enumerate(graph["edges"])
    ]
    for i in sorted({i for i, _ in hops} | {i for i, _ in spans}):
        edge = edges[i]
        commands: list[Command] = edge["commands"]
        edge["commands"] = [commands[0]]
        for j, (prev, cmd) in enumerate(pairwise(commands), 1):
            start = _end(prev)
            if marks := hops.get((i, j)):
                x, y = _end(cmd)
                forward = x > start[0]
                for at, rise in marks if forward else reversed(marks):
                    step = abs(rise) if forward else -abs(rise)
                    edge["commands"].append(("L", at - step, y))
                    _bridge(
                        edge,
                        (at - step, y),
                        (at + step, y),
                        1 if step * rise > 0 else -1,
                    )
            elif intervals := spans.get((i, j)):
                last = 0.0
                for lo, hi, side in sorted(intervals):
                    before, rest = _split(start, cmd, (lo - last) / (1 - last))
                    middle, cmd = _split(_end(before), rest, (hi - lo) / (1 - lo))
                    edge["commands"].append(before)
                    start = _end(middle)
                    _bridge(edge, _end(before), start, side)
                    last = hi
            edge["commands"].append(cmd)
        edge["points"] = flatten(edge["commands"])
    return edges
