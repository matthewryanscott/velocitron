import { compare } from "./util.js";

type Item = Record<string, any>;
type Nodes = Record<string, Item>;
type Pair = [number, number];
type Box = [number, number, number, number];
type Anchor = [number, number, number, number];
type Segment = [Pair, Pair];
type Score = [boolean, number];
type Placement = [Box, Box | null];

const _GAP = 3;
const _LINE = 16;
const _LOCAL = 12;

function _length(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

function _box(x: number, y: number, rx: number, ry: number): Box {
  return [x - rx, y - ry, x + rx, y + ry];
}

function _center([left, bottom, right, top]: Box): Pair {
  return [(left + right) / 2, (bottom + top) / 2];
}

function len(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

function _size(text: string, advance = 6): Pair {
  const lines = text.split("\n");
  let width = 0;
  for (const line of lines) width = Math.max(width, len(line));
  return [(advance * width) / 2 + 2, (_LINE * lines.length) / 2];
}

function* _segments(graph: Item): Generator<Segment> {
  for (const edge of graph.edges) {
    const points: Pair[] = edge.points;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      yield a[1] <= b[1] ? [a, b] : [b, a];
    }
  }
}

// Project only the parts of obstacles that enter this horizontal strip.
function* _blocked(low: number, high: number, boxes: Box[], segments: Segment[]): Generator<Pair> {
  for (const [left, bottom, right, top] of boxes) {
    if (bottom < high && top > low) yield [left, right];
  }
  for (let [[x, bottom], [u, top]] of segments) {
    if (bottom >= high || top <= low) continue;
    if (bottom !== top) {
      const slope = (u - x) / (top - bottom);
      if (bottom < low) x += slope * (low - bottom);
      if (top > high) u -= slope * (top - high);
    }
    yield [Math.min(x, u), Math.max(x, u)];
  }
}

function* _centers(x: number, rx: number, blocked: Iterable<Pair>): Generator<number> {
  let left = -Infinity, right = -Infinity;
  for (const [start, end] of [...blocked].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (start - rx >= right) {
      if (right >= x) break;
      left = start - rx;
      if (left >= x) {
        yield x;
        return;
      }
    }
    right = Math.max(right, end + rx);
  }
  if (right <= x) yield x;
  else if (x - left < right - x) {
    yield left;
    yield right;
  } else {
    yield right;
    yield left;
  }
}

function _crosses(x: number, y: number, u: number, v: number, segments: Segment[]): boolean {
  const low = Math.min(y, v), high = Math.max(y, v);
  const left = Math.min(x, u), right = Math.max(x, u);
  const dx = u - x, dy = v - y;
  for (const [[a, b], [c, d]] of segments) {
    if (b > high || d < low || (a < left && c < left) || (a > right && c > right)) continue;
    const sa = dx * (b - y) - dy * (a - x);
    const sb = dx * (d - y) - dy * (c - x);
    if (sa * sb > 0) continue;
    if (sa === sb) {
      if ((a - x) * dx + (b - y) * dy > 0 || (c - x) * dx + (d - y) * dy > 0) return true;
    } else {
      const t = ((a - x) * (d - b) - (b - y) * (c - a)) / (sb - sa);
      if (1e-6 < t && t < 1) return true;
    }
  }
  return false;
}

function _gap(x: number, y: number, a: number, b: number, box: Box): number {
  const [left, bottom, right, top] = box;
  return _length(Math.max(left - x - a, x - right - a, 0), Math.max(bottom - y - b, y - top - b, 0));
}

function _anchor(node: Item): Anchor {
  return [node.x, node.y, node.w / 2, node.h / 2];
}

export function detached_nodes(graph: Item): string[] {
  const segments = [..._segments(graph)];
  return Object.keys(graph.nodes).filter((key) => {
    const n = graph.nodes[key];
    return _gap(..._anchor(n), n.label_box) > _LOCAL || _crosses(n.x, n.y, ..._center(n.label_box), segments);
  });
}

export function detached(graph: Item): number {
  return detached_nodes(graph).length;
}

function* _pockets(
  anchor: Anchor, rx: number, ry: number, boxes: Box[], segments: Segment[],
): Generator<[Box, number, Segment[]]> {
  const [x, y, a, b] = anchor;
  const above = b + _GAP + ry;
  const rows = b > a ? [above, -above, 0] : [0, above, -above];
  for (let dy = 4; dy < Math.trunc(above) + _LOCAL; dy += 4) rows.push(dy, -dy);
  rows.push(above + _LOCAL - _GAP, -above - _LOCAL + _GAP);
  const reach = above + _LOCAL + ry + _GAP;
  const nearby = segments.filter((s) => s[0][1] < y + reach && s[1][1] > y - reach);
  const obstacles = boxes.filter((box) => box[1] < y + reach && box[3] > y - reach);
  for (const dy of rows) {
    const cy = y + dy;
    const blocked = _blocked(cy - ry - _GAP, cy + ry + _GAP, obstacles, nearby);
    for (const cx of _centers(x, rx + _GAP, blocked)) {
      const box = _box(cx, cy, rx, ry);
      yield [box, _gap(x, y, a, b, box), nearby];
    }
  }
}

function better([hidden, cost]: Score, best: Score): boolean {
  return hidden === best[0] ? cost < best[1] : !hidden;
}

function _fit(
  anchors: Iterable<Anchor>, size: Pair, boxes: Box[], segments: Segment[], subtitle: Pair | null = null,
): [Score, Placement] {
  const [rx, ry] = size;
  const [sx, sy] = subtitle ?? [0, 0];
  let best: Score = [true, Infinity];
  let result!: Placement;
  for (const anchor of anchors) {
    const [x, y] = anchor;
    for (const [box, gap, nearby] of _pockets(anchor, Math.max(rx, sx), ry + sy, boxes, segments)) {
      const [cx, cy] = _center(box);
      // Align a short name with the near end of a wide type tag.
      const nx = subtitle ? Math.min(Math.max(x, box[0] + rx), box[2] - rx) : cx;
      const name = subtitle ? _box(nx, cy + sy, rx, ry) : box;
      const offset = Math.min(Math.abs(nx - x), Math.abs(cy + sy - y));
      const score = (subtitle ? _gap(...anchor, name) : gap) + 0.18 * offset;
      if (!best[0] && score >= best[1]) continue;
      const hidden = _crosses(x, y, nx, cy + sy, nearby);
      if (better([hidden, score], best)) {
        best = [hidden, score];
        result = [name, subtitle ? _box(cx, cy - ry, sx, sy) : null];
        if (!hidden && score <= _GAP + 1e-6) return [best, result];
      }
    }
  }
  return [best, result];
}

function _name(node: Item, style: string, boxes: Box[], segments: Segment[]): void {
  const anchor = _anchor(node);
  const label: string = node.label;
  let kind = "", text = "";
  if (node.guard) {
    kind = "guard";
    text = `[${node.guard}]`;
  } else if (style === "inscriptions" && node.type) {
    kind = "type";
    text = `⟨${node.type}⟩`;
  }
  const subtitle = text ? _size(text) : null;
  let [score, [name, extra]] = _fit([anchor], _size(label, 6.6), boxes, segments, subtitle);
  if (score[0] || score[1] > _LOCAL) {
    const variants: [string, number][] = subtitle ? [[label, 6.6]] : [];
    variants.push([label, 5.3]);
    if (len(label) > 4 && label.includes(" ") && !label.includes("\n")) {
      // Keep identifiers intact. Only replace a space between words.
      const chars = [...label];
      let cut = -1;
      for (let i = 1; i < chars.length - 1; i++) {
        if (chars[i] !== " " || chars[i - 1] === " " || chars[i + 1] === " ") continue;
        if (Math.abs(2 * i + 1 - chars.length) < Math.abs(2 * cut + 1 - chars.length)) cut = i;
      }
      if (cut !== -1) {
        chars[cut] = "\n";
        variants.push([chars.join(""), 6]);
      }
    }
    for (const [variant, advance] of variants) {
      const [cost, pair] = _fit([anchor], _size(variant, advance), boxes, segments);
      if (better(cost, score)) {
        score = cost;
        [name, extra] = pair;
        node.label = variant;
      }
      if (!score[0] && score[1] <= _LOCAL) break;
    }
  }
  node.label_box = name;
  boxes.push(name);
  if (subtitle) {
    if (!extra) {
      const [left, bottom, right, top] = name;
      const satellite: Anchor = [..._center(name), (right - left) / 2, (top - bottom) / 2];
      extra = _fit([satellite], subtitle, boxes, segments)[1][0];
    }
    node.extras = [{ kind, text, box: extra }];
    boxes.push(extra);
  }
}

function* _arc_anchors(edge: Item, nodes: Nodes): Generator<Anchor> {
  const points: Pair[] = edge.points;
  const reverse = nodes[edge.target].kind === "transition";
  const point = (i: number) => points[reverse ? points.length - 1 - i : i];
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = point(i - 1), b = point(i);
    const length = _length(b[0] - a[0], b[1] - a[1]);
    lengths.push(length);
    total += length;
  }
  for (let distance of [Math.min(22, total / 3), total / 2, total * 0.75, total * 0.25, total * 0.9]) {
    for (let i = 0; i < lengths.length; i++) {
      const length = lengths[i];
      if (length && distance <= length) {
        const [x, y] = point(i), [u, v] = point(i + 1);
        const t = distance / length;
        yield [x + t * (u - x), y + t * (v - y), 0, 0];
        break;
      }
      distance -= length;
    }
  }
}

function _callout(nodes: Nodes, boxes: Box[], segments: Segment[]): void {
  const places = Object.values(nodes).filter((n) => n.kind === "place");
  places.sort((a, b) => b.tokens - a.tokens || Number(!a.type) - Number(!b.type) || compare(a.label, b.label));
  for (const node of places) {
    const tokens: Item[] = node.detail.initialMarking;
    const types = [...new Set<string>(tokens.map((t) => t.type))].sort(compare);
    const token_type = types.join(" | ") || node.type;
    const text = `• ×${node.tokens} ${token_type}`.trimEnd();
    const anchor = _anchor(node);
    const [x, y, radius] = anchor;
    const owner = _box(...anchor);
    const obstacles = boxes.filter((box) => box.some((value, i) => value !== owner[i]));
    const stem = radius + 17;
    const occupied = [...boxes, _box(x, y, stem, stem)];
    const badge: Anchor = [x, y, stem, stem];
    for (const [box, gap, nearby] of _pockets(badge, 3 * len(text) + 8, 11, occupied, segments)) {
      if (gap > 38) continue;
      const u = Math.min(Math.max(box[0], x), box[2]);
      const v = Math.min(Math.max(box[1], y), box[3]);
      const length = _length(u - x, v - y);
      const start: Pair = [x + (radius * (u - x)) / length, y + (radius * (v - y)) / length];
      const left = Math.min(start[0], u), right = Math.max(start[0], u);
      const low = Math.min(start[1], v), high = Math.max(start[1], v);
      let blocked = false;
      for (const [lo, hi] of _blocked(low - 1, high + 1, obstacles, nearby)) {
        if (lo < right + 1 && hi > left - 1) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const end: Pair = [u, v];
      const leader: Segment = [start, end];
      (node.extras ??= []).push({ kind: "callout", box, text, leader });
      boxes.push(box);
      segments.push(start[1] <= v ? leader : [end, start]);
      return;
    }
  }
}

export function _marker(edge: Item): Box {
  const commands = edge.commands;
  const last = commands.at(-1);
  const [x, y] = last.slice(-2);
  const [u, v] = last[0] === "C" ? last.slice(-4, -2) : commands.at(-2).slice(-2);
  const length = _length(u - x, v - y);
  const dx = (u - x) / length, dy = (v - y) / length;
  const radius = 4.5 * Math.abs(dx) + 4.5 * Math.abs(dy);
  return _box(x + 4.5 * dx, y + 4.5 * dy, radius, radius);
}

export function place_labels(graph: Item): void {
  const nodes: Nodes = graph.nodes;
  const edges: Item[] = graph.edges;
  const style: string = graph.style;
  const boxes = Object.values(nodes).map((n) => _box(..._anchor(n)));
  for (const edge of edges) boxes.push(_marker(edge));
  const segments = [..._segments(graph)];
  const keys = Object.keys(nodes).sort((a, b) => len(nodes[b].label) - len(nodes[a].label) || compare(a, b));
  for (const key of keys) _name(nodes[key], style, boxes, segments);
  if (style === "callout") _callout(nodes, boxes, segments);
  const field = style === "inscriptions" ? "inscription" : "minimal";
  const labeled = edges.filter((edge) => edge[field]);
  labeled.sort((a, b) => len(b[field]) - len(a[field]) || compare(a.source, b.source) || compare(a.target, b.target) || compare(a[field], b[field]));
  for (const edge of labeled) {
    const text = edge[field];
    const box = _fit(_arc_anchors(edge, nodes), _size(text), boxes, segments)[1][0];
    edge.label = text;
    edge.label_box = box;
    boxes.push(box);
  }
}
