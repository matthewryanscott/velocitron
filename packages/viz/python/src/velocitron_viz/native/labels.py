"""Fit names, satellites and inscriptions into gaps in the rendered paths."""

from collections.abc import Iterable, Iterator
from itertools import pairwise
from math import inf, sqrt
from typing import Any

__all__ = ["_marker", "detached", "detached_nodes", "place_labels"]

type Record = dict[str, Any]
type Pair = tuple[float, float]
type Box = list[float]
type Anchor = tuple[float, float, float, float]
type Segment = tuple[list[float], list[float]]
type Score = tuple[bool, float]
type Placement = tuple[Box, Box | None]

_GAP = 3
_LINE = 16
_LOCAL = 12


def _length(dx: float, dy: float) -> float:
    return sqrt(dx * dx + dy * dy)


def _box(x: float, y: float, rx: float, ry: float) -> Box:
    return [x - rx, y - ry, x + rx, y + ry]


def _center(box: Box) -> Pair:
    left, b, r, t = box
    return (left + r) / 2, (b + t) / 2


def _size(text: str, advance: float = 6) -> Pair:
    lines = text.split("\n")
    return advance * max(map(len, lines)) / 2 + 2, _LINE * len(lines) / 2


def _segments(graph: Record) -> Iterator[Segment]:
    edges: list[Record] = graph["edges"]
    for edge in edges:
        points: list[list[float]] = edge["points"]
        for a, b in pairwise(points):
            yield (a, b) if a[1] <= b[1] else (b, a)


def _blocked(
    low: float, high: float, boxes: list[Box], segments: list[Segment]
) -> Iterator[Pair]:
    """Project only the parts of obstacles that enter this horizontal strip."""
    for left, bottom, right, top in boxes:
        if bottom < high and top > low:
            yield left, right
    for (x, bottom), (u, top) in segments:
        if bottom >= high or top <= low:
            continue
        if bottom != top:
            slope = (u - x) / (top - bottom)
            if bottom < low:
                x += slope * (low - bottom)
            if top > high:
                u -= slope * (top - high)
        yield min(x, u), max(x, u)


def _centers(x: float, rx: float, blocked: Iterable[Pair]) -> Iterator[float]:
    """Try both sides of a blocked interval. One side may hide behind an arc."""
    left = right = -inf
    for start, end in sorted(blocked):
        if start - rx >= right:
            if right >= x:
                break
            left = start - rx
            if left >= x:
                yield x
                return
        right = max(right, end + rx)
    if right <= x:
        yield x
    elif x - left < right - x:
        yield left
        yield right
    else:
        yield right
        yield left


def _crosses(x: float, y: float, u: float, v: float, segments: list[Segment]) -> bool:
    """Test the open sightline, including intersections at route vertices."""
    low, high = sorted((y, v))
    left, right = sorted((x, u))
    dx, dy = u - x, v - y
    for (a, b), (c, d) in segments:
        if b > high or d < low or (a < left and c < left) or (a > right and c > right):
            continue
        sa = dx * (b - y) - dy * (a - x)
        sb = dx * (d - y) - dy * (c - x)
        if sa * sb > 0:
            continue
        if sa == sb:
            if (a - x) * dx + (b - y) * dy > 0 or (c - x) * dx + (d - y) * dy > 0:
                return True
        else:
            t = ((a - x) * (d - b) - (b - y) * (c - a)) / (sb - sa)
            if 1e-6 < t < 1:
                return True
    return False


def _gap(x: float, y: float, a: float, b: float, box: Box) -> float:
    left, bottom, r, top = box
    return _length(max(left - x - a, x - r - a, 0), max(bottom - y - b, y - top - b, 0))


def _anchor(node: Record) -> Anchor:
    return node["x"], node["y"], node["w"] / 2, node["h"] / 2


def detached_nodes(graph: Record) -> list[str]:
    """Return keys of names more than 12 pt away or behind an arc."""
    segments = list(_segments(graph))
    nodes: dict[str, Record] = graph["nodes"]
    return [
        key
        for key, n in nodes.items()
        if _gap(*_anchor(n), n["label_box"]) > _LOCAL
        or _crosses(n["x"], n["y"], *_center(n["label_box"]), segments)
    ]


def detached(graph: Record) -> int:
    return len(detached_nodes(graph))


def _pockets(
    anchor: Anchor, rx: float, ry: float, boxes: list[Box], segments: list[Segment]
) -> Iterator[tuple[Box, float, list[Segment]]]:
    x, y, a, b = anchor
    above = b + _GAP + ry
    # Start at a bar's ends. Then slide along the symbol in small steps.
    first = (above, -above, 0) if b > a else (0, above, -above)
    rows = [*first]
    for dy in range(4, int(above) + _LOCAL, 4):
        rows.extend((dy, -dy))
    rows.extend((above + _LOCAL - _GAP, -above - _LOCAL + _GAP))
    reach = above + _LOCAL + ry + _GAP
    nearby = [s for s in segments if s[0][1] < y + reach and s[1][1] > y - reach]
    obstacles = [box for box in boxes if box[1] < y + reach and box[3] > y - reach]
    for dy in rows:
        cy = y + dy
        blocked = _blocked(cy - ry - _GAP, cy + ry + _GAP, obstacles, nearby)
        for cx in _centers(x, rx + _GAP, blocked):
            box = _box(cx, cy, rx, ry)
            yield box, _gap(x, y, a, b, box), nearby


def _fit(
    anchors: Iterable[Anchor],
    size: Pair,
    boxes: list[Box],
    segments: list[Segment],
    subtitle: Pair | None = None,
) -> tuple[Score, Placement]:
    """Prefer a clear sightline, then a small gap and a centered label."""
    rx, ry = size
    sx, sy = subtitle or (0, 0)
    best: Score = (True, inf)
    result: Placement | None = None
    for anchor in anchors:
        x, y, _, _ = anchor
        for box, gap, nearby in _pockets(anchor, max(rx, sx), ry + sy, boxes, segments):
            cx, cy = _center(box)
            # Keep the name next to its symbol even when the stack is below it.
            # Align a shorter name to the near end of a wide type tag.
            nx = min(max(x, box[0] + rx), box[2] - rx) if subtitle else cx
            name = _box(nx, cy + sy, rx, ry) if subtitle else box
            if subtitle:
                gap = _gap(*anchor, name)
            offset = min(abs(nx - x), abs(cy + sy - y))
            score = gap + 0.18 * offset
            if not best[0] and score >= best[1]:
                continue
            hidden = _crosses(x, y, nx, cy + sy, nearby)
            if (hidden, score) < best:
                best = hidden, score
                result = name, _box(cx, cy - ry, sx, sy) if subtitle else None
                if not hidden and score <= _GAP + 1e-6:
                    return best, result
    assert result is not None
    return best, result


def _name(node: Record, style: str, boxes: list[Box], segments: list[Segment]) -> None:
    anchor = _anchor(node)
    label: str = node["label"]
    kind, text = "", ""
    if node["guard"]:
        kind, text = "guard", f"[{node['guard']}]"
    elif style == "inscriptions" and node["type"]:
        kind, text = "type", f"⟨{node['type']}⟩"
    subtitle = _size(text) if text else None
    score, (name, extra) = _fit([anchor], _size(label, 6.6), boxes, segments, subtitle)
    if score > (False, _LOCAL):
        # A name takes priority over its satellite. Fit that separately if needed.
        variants: list[tuple[str, float]] = [(label, 6.6)] if subtitle else []
        variants.append((label, 5.3))
        if len(label) > 4 and " " in label and "\n" not in label:
            # Keep identifiers intact. Only replace a space between words.
            breaks = (
                i
                for i in range(1, len(label) - 1)
                if label[i] == " " and label[i - 1] != " " and label[i + 1] != " "
            )
            cut = min(breaks, key=lambda i: abs(2 * i + 1 - len(label)), default=None)
            if cut is not None:
                variants.append((label[:cut] + "\n" + label[cut + 1 :], 6))
        for variant, advance in variants:
            cost, pair = _fit([anchor], _size(variant, advance), boxes, segments)
            if cost < score:
                score, (name, extra) = cost, pair
                node["label"] = variant
            if score <= (False, _LOCAL):
                break
    node["label_box"] = name
    boxes.append(name)
    if subtitle:
        if extra is None:
            left, b, r, t = name
            satellite = (*_center(name), (r - left) / 2, (t - b) / 2)
            extra = _fit([satellite], subtitle, boxes, segments)[1][0]
        node["extras"] = [{"kind": kind, "text": text, "box": extra}]
        boxes.append(extra)


def _arc_anchors(edge: Record, nodes: dict[str, Record]) -> Iterator[Anchor]:
    """Sample by arc length, from the transition port toward the place."""
    points: list[list[float]] = edge["points"]
    if nodes[edge["target"]]["kind"] == "transition":
        points = points[::-1]
    lengths: list[float] = []
    total = 0.0
    for a, b in pairwise(points):
        length = _length(b[0] - a[0], b[1] - a[1])
        lengths.append(length)
        total += length
    for distance in (
        min(22, total / 3),
        total / 2,
        total * 0.75,
        total * 0.25,
        total * 0.9,
    ):
        for i, length in enumerate(lengths):
            if length and distance <= length:
                x, y = points[i]
                u, v = points[i + 1]
                t = distance / length
                yield x + t * (u - x), y + t * (v - y), 0, 0
                break
            distance -= length


def _callout(
    nodes: dict[str, Record], boxes: list[Box], segments: list[Segment]
) -> None:
    places = [n for n in nodes.values() if n["kind"] == "place"]
    for node in sorted(places, key=lambda n: (-n["tokens"], not n["type"], n["label"])):
        tokens: list[Record] = node["detail"]["initialMarking"]
        types: list[str] = sorted({t["type"] for t in tokens})
        token_type = " | ".join(types) or node["type"]
        text = f"• ×{node['tokens']} {token_type}".rstrip()
        x, y, radius, _ = _anchor(node)
        owner = _box(*_anchor(node))
        obstacles = [box for box in boxes if box != owner]
        # Reserve a short stem before fitting the badge.
        stem = radius + 17
        occupied = [*boxes, _box(x, y, stem, stem)]
        badge = (x, y, stem, stem)
        for box, gap, nearby in _pockets(
            badge, 3 * len(text) + 8, 11, occupied, segments
        ):
            if gap > 38:
                continue
            left, b, r, t = box
            u, v = min(max(left, x), r), min(max(b, y), t)
            length = _length(u - x, v - y)
            start = [x + radius * (u - x) / length, y + radius * (v - y) / length]
            left, right = sorted((start[0], u))
            low, high = sorted((start[1], v))
            strip = _blocked(low - 1, high + 1, obstacles, nearby)
            if any(lo < right + 1 and hi > left - 1 for lo, hi in strip):
                continue
            leader = [start, [u, v]]
            node.setdefault("extras", []).append(
                {"kind": "callout", "box": box, "text": text, "leader": leader}
            )
            boxes.append(box)
            end = leader[1]
            segments.append((start, end) if start[1] <= v else (end, start))
            return


def _marker(edge: Record) -> Box:
    """Reserve the arrow in its final tangent frame, not a disk around the port."""
    commands = edge["commands"]
    last = commands[-1]
    x, y = last[-2:]
    u, v = last[-4:-2] if last[0] == "C" else commands[-2][-2:]
    length = _length(u - x, v - y)
    dx, dy = (u - x) / length, (v - y) / length
    return _box(
        x + 4.5 * dx,
        y + 4.5 * dy,
        4.5 * abs(dx) + 4.5 * abs(dy),
        4.5 * abs(dy) + 4.5 * abs(dx),
    )


def place_labels(graph: Record) -> None:
    """Add measured label boxes after routing, in drawing coordinates."""
    nodes: dict[str, Record] = graph["nodes"]
    edges: list[Record] = graph["edges"]
    style: str = graph["style"]
    boxes = [_box(*_anchor(n)) for n in nodes.values()]
    boxes.extend(_marker(edge) for edge in edges)
    segments = list(_segments(graph))
    for key in sorted(nodes, key=lambda k: (-len(nodes[k]["label"]), k)):
        _name(nodes[key], style, boxes, segments)
    if style == "callout":
        _callout(nodes, boxes, segments)
    field = "inscription" if style == "inscriptions" else "minimal"
    labeled = (edge for edge in edges if edge[field])
    for edge in sorted(
        labeled, key=lambda e: (-len(e[field]), e["source"], e["target"], e[field])
    ):
        text = edge[field]
        anchors = _arc_anchors(edge, nodes)
        box = _fit(anchors, _size(text), boxes, segments)[1][0]
        edge.update(label=text, label_box=box)
        boxes.append(box)
