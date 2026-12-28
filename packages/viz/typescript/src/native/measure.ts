import { compare } from "./util.js";

type Graph = Record<string, any>;
type Point = number[];
type Box = number[];
type Shape = { center: Point; radius: Point } | { points: Point[] };
type Node = { name: string; shape: Shape; box: Box };
type Segment = { a: Point; b: Point; length: number; prefix: number };
type Edge = {
  source: string;
  target: string;
  points: Point[];
  segments: Segment[];
  box: Box;
  length: number;
};

function _box(x: number, y: number, width: number, height: number): Box {
  return [x - width / 2, y - height / 2, x + width / 2, y + height / 2];
}

export function _extent(boxes: Iterable<Box>, points: Iterable<Point> = []): Box {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const [x0, y0, x1, y1] of boxes) {
    left = Math.min(left, x0);
    bottom = Math.min(bottom, y0);
    right = Math.max(right, x1);
    top = Math.max(top, y1);
  }
  for (const [x, y] of points) {
    left = Math.min(left, x);
    bottom = Math.min(bottom, y);
    right = Math.max(right, x);
    top = Math.max(top, y);
  }
  return left > right ? [0, 0, 0, 0] : [left, bottom, right, top];
}

export function* _ir_boxes(graph: Graph): IterableIterator<[string, number, Box, Box | null]> {
  for (const name of Object.keys(graph.nodes).sort(compare)) {
    const { x, y, w, h, label_box } = graph.nodes[name];
    yield [name, x, _box(x, y, w, h), label_box];
  }
}

export function* _extras(graph: Graph): IterableIterator<[[string, number], Box]> {
  for (const name of Object.keys(graph.nodes).sort(compare)) {
    const extras = graph.nodes[name].extras;
    if (!extras) continue;
    for (let i = 0; i < extras.length; i++) yield [[name, i], extras[i].box];
  }
}

function* routePoints(graph: Graph): IterableIterator<Point> {
  for (const edge of graph.edges) yield* edge.points;
}

export function bounds(graph: Graph): Box {
  function* boxes(): IterableIterator<Box> {
    for (const [, , box, label] of _ir_boxes(graph)) {
      yield box;
      if (label) yield label;
    }
    for (const edge of graph.edges) if (edge.label_box) yield edge.label_box;
    for (const [, box] of _extras(graph)) yield box;
  }
  return _extent(boxes(), routePoints(graph));
}

function _corners([x0, y0, x1, y1]: Box): Point[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function _ir_node(name: string, node: Graph, box: Box): Node {
  const shape = node.kind === "place"
    ? { center: [node.x, node.y], radius: [node.w / 2, node.h / 2] }
    : { points: _corners(box) };
  return { name, shape, box };
}

export function _overlap(a: Box, b: Box): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function _distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function _orient(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function _distance_to_segment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  if (length2 <= 1e-18) return _distance(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

// Match the compensated float sums used by Python for arc and drawing lengths.
function sum(values: Iterable<number>): number {
  let total = 0, error = 0;
  for (const x of values) {
    const next = total + x;
    error += Math.abs(total) >= Math.abs(x) ? (total - next) + x : (x - next) + total;
    total = next;
  }
  return total + error;
}

function _ir_edge({ source, target, points }: Graph): Edge {
  const segments: Segment[] = [];
  let prefix = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = _distance(a, b);
    segments.push({ a, b, length, prefix });
    prefix += length;
  }
  const length = sum(segments.map(s => s.length));
  return { source, target, points, segments, box: _extent([], points), length };
}

function _drawing_eps(edges: Edge[], nodes: Node[]): number {
  function* points(): IterableIterator<Point> {
    for (const edge of edges) yield* edge.points;
    for (const { shape } of nodes) {
      if ("center" in shape) yield shape.center;
      else yield* shape.points;
    }
  }
  const [left, bottom, right, top] = _extent([], points());
  return Math.max(0.25, Math.max(right - left, top - bottom, 1) * 1e-4);
}

function _proper_crossing(a0: Point, a1: Point, b0: Point, b1: Point, eps: number): Point | null {
  const rx = a1[0] - a0[0], ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0], sy = b1[1] - b0[1];
  const alen = Math.hypot(rx, ry);
  const denom = rx * sy - ry * sx;
  if (alen <= eps || Math.hypot(sx, sy) <= eps || Math.abs(denom) <= eps * alen) return null;
  const dx = b0[0] - a0[0], dy = b0[1] - a0[1];
  const ta = (dx * sy - dy * sx) / denom;
  const tb = (dx * ry - dy * rx) / denom;
  if (ta <= 1e-9 || ta >= 1 - 1e-9 || tb <= 1e-9 || tb >= 1 - 1e-9) return null;
  return [a0[0] + ta * rx, a0[1] + ta * ry];
}

function _collinear_overlap(left: Segment, right: Segment, eps: number): Point | null {
  const { a, b, length } = left;
  if (length <= eps || right.length <= eps) return null;
  if (Math.abs(_orient(a, b, right.a)) / length > eps ||
      Math.abs(_orient(a, b, right.b)) / length > eps) return null;
  const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
  const p = (right.a[0] - a[0]) * ux + (right.a[1] - a[1]) * uy;
  const q = (right.b[0] - a[0]) * ux + (right.b[1] - a[1]) * uy;
  const start = Math.max(0, Math.min(p, q)), end = Math.min(length, Math.max(p, q));
  return end - start > eps ? [left.prefix + start, left.prefix + end] : null;
}

function _near_shared_endpoint(left: Edge, right: Edge, p: Point, eps: number): boolean {
  function near(edge: Edge, other: Edge): boolean {
    return ((edge.source === other.source || edge.source === other.target) &&
      _distance(p, edge.points[0]) <= eps) ||
      ((edge.target === other.source || edge.target === other.target) &&
      _distance(p, edge.points[edge.points.length - 1]) <= eps);
  }
  return near(left, right) || near(right, left);
}

// An open segment test misses crossings at a joint of a flattened curve.
function _vertices_through(edge: Edge, other: Edge, hits: Point[], eps: number): void {
  const points = edge.points;
  for (let i = 1; i < points.length - 1; i++) {
    const vertex = points[i];
    for (const { a, b } of other.segments) {
      if (_distance_to_segment(vertex, a, b) > 1e-6) continue;
      if (_orient(a, b, points[i - 1]) * _orient(a, b, points[i + 1]) < 0 &&
          !_near_shared_endpoint(edge, other, vertex, eps)) hits.push(vertex);
      break;
    }
  }
}

function _cluster_count(points: Point[], eps: number): number {
  if (points.length < 2) return points.length;
  const parent = points.map((_, i) => i);
  function find(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  let count = points.length;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (_distance(points[i], points[j]) > eps) continue;
      const left = find(i), right = find(j);
      if (left !== right) {
        parent[right] = left;
        count--;
      }
    }
  }
  return count;
}

function _merged_interval_count(intervals: Point[], eps: number): number {
  if (!intervals.length) return 0;
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let [start, end] = intervals[0];
  let count = 0;
  for (let i = 1; i < intervals.length; i++) {
    const [u, v] = intervals[i];
    if (u <= end + eps) end = Math.max(end, v);
    else {
      if (end - start > eps) count++;
      start = u;
      end = v;
    }
  }
  return count + Number(end - start > eps);
}

function _relate_edges(edges: Edge[], eps: number): [number, number] {
  let crossings = 0, overlaps = 0;
  for (let i = 0; i < edges.length; i++) {
    const left = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const right = edges[j];
      const a = left.box, b = right.box;
      if (a[2] + eps < b[0] || b[2] + eps < a[0] || a[3] + eps < b[1] || b[3] + eps < a[1]) continue;
      const hits: Point[] = [], intervals: Point[] = [];
      for (const l of left.segments) {
        for (const r of right.segments) {
          const p = _proper_crossing(l.a, l.b, r.a, r.b, eps);
          if (p && !_near_shared_endpoint(left, right, p, eps)) hits.push(p);
          const interval = _collinear_overlap(l, r, eps);
          if (interval) intervals.push(interval);
        }
      }
      _vertices_through(left, right, hits, eps);
      _vertices_through(right, left, hits, eps);
      crossings += _cluster_count(hits, eps);
      overlaps += _merged_interval_count(intervals, eps);
    }
  }
  return [crossings, overlaps];
}

function _strictly_inside(point: Point, polygon: Point[]): boolean {
  let inside = false;
  let previous = polygon[polygon.length - 1];
  for (const corner of polygon) {
    if (_distance_to_segment(point, previous, corner) <= 1e-9) return false;
    if ((corner[1] > point[1]) !== (previous[1] > point[1])) {
      const x = previous[0] + (corner[0] - previous[0]) *
        ((point[1] - previous[1]) / (corner[1] - previous[1]));
      if (point[0] < x) inside = !inside;
    }
    previous = corner;
  }
  return inside;
}

function _segment_cuts_polygon({ a, b, length }: Segment, polygon: Point[], eps: number): boolean {
  if (length <= eps) return false;
  const parameters = [0, 1];
  for (let i = 0; i < polygon.length; i++) {
    const hit = _proper_crossing(a, b, polygon[i], polygon[(i + 1) % polygon.length], 1e-9);
    if (hit) parameters.push(_distance(a, hit) / length);
  }
  parameters.sort((u, v) => u - v);
  let inside = 0;
  for (let i = 1; i < parameters.length; i++) {
    const low = parameters[i - 1], high = parameters[i];
    if (high - low <= 1e-12) continue;
    const t = (low + high) / 2;
    const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (_strictly_inside(p, polygon)) inside += (high - low) * length;
  }
  return inside > eps;
}

function _segment_cuts_ellipse(segment: Segment, center: Point, radius: Point, eps: number): boolean {
  const { a, b, length } = segment;
  const ax = (a[0] - center[0]) / radius[0], ay = (a[1] - center[1]) / radius[1];
  const dx = (b[0] - center[0]) / radius[0] - ax, dy = (b[1] - center[1]) / radius[1] - ay;
  const A = dx * dx + dy * dy, B = 2 * (ax * dx + ay * dy), C = ax * ax + ay * ay - 1;
  if (A <= 1e-18) return C < 0 && length > eps;
  const discriminant = B * B - 4 * A * C;
  if (discriminant < 0) return false;
  const root = Math.sqrt(discriminant);
  const low = Math.max(0, (-B - root) / (2 * A));
  const high = Math.min(1, (-B + root) / (2 * A));
  return (high - low) * length > eps;
}

function _edges_through_nodes(edges: Edge[], nodes: Node[], eps: number): number {
  let hits = 0;
  for (const edge of edges) {
    for (const { name, shape, box } of nodes) {
      if (name === edge.source || name === edge.target || !_overlap(edge.box, box)) continue;
      if (edge.segments.some(s => "center" in shape
        ? _segment_cuts_ellipse(s, shape.center, shape.radius, eps)
        : _segment_cuts_polygon(s, shape.points, eps))) hits++;
    }
  }
  return hits;
}

function _cuts_box(a: Point, b: Point, box: Box, eps: number): boolean {
  let enter = 0, leave = 1;
  for (let i = 0; i < 2; i++) {
    const delta = b[i] - a[i];
    if (!delta) {
      if (a[i] <= box[i] || a[i] >= box[i + 2]) return false;
      continue;
    }
    const start = (box[i] - a[i]) / delta, end = (box[i + 2] - a[i]) / delta;
    enter = Math.max(enter, Math.min(start, end));
    leave = Math.min(leave, Math.max(start, end));
  }
  return (leave - enter) * _distance(a, b) > eps;
}

function _label_hits_shape(box: Box, shape: Shape): boolean {
  const [x0, y0, x1, y1] = box;
  if ("center" in shape) {
    const [cx, cy] = shape.center, [rx, ry] = shape.radius;
    const dx = Math.max(x0 - cx, cx - x1, 0), dy = Math.max(y0 - cy, cy - y1, 0);
    return (dx / rx) ** 2 + (dy / ry) ** 2 < 1;
  }
  const p = shape.points;
  return _strictly_inside([(x0 + x1) / 2, (y0 + y1) / 2], p) ||
    p.some((point, i) => _cuts_box(p[(i + p.length - 1) % p.length], point, box, 0));
}

function _label_collisions(labels: Box[], nodes: Node[], visible: Edge[], eps: number, first_arc: number) {
  let label_nodes = 0, label_arcs = 0, arc_hits = 0;
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    for (const { box, shape } of nodes) {
      if (_overlap(label, box) && _label_hits_shape(label, shape)) {
        label_nodes++;
        if (i >= first_arc) arc_hits++;
      }
    }
    for (const edge of visible) {
      if (_overlap(label, edge.box) && edge.segments.some(s => _cuts_box(s.a, s.b, label, eps))) {
        label_arcs++;
        if (i >= first_arc) arc_hits++;
      }
    }
  }
  return { label_nodes, label_arcs, arc_hits };
}

// Keep only the joints outside the tolerance of the chord before counting turns.
function _bend_count(edge: Edge, eps: number): number {
  const points = edge.points;
  if (points.length < 3) return 0;
  const kept = [points[0]];
  function simplify(start: number, end: number): void {
    let farthest = eps, split = start;
    for (let i = start + 1; i < end; i++) {
      const d = _distance_to_segment(points[i], points[start], points[end]);
      if (d > farthest) {
        farthest = d;
        split = i;
      }
    }
    if (split === start) kept.push(points[end]);
    else {
      simplify(start, split);
      simplify(split, end);
    }
  }
  simplify(0, points.length - 1);
  let count = 0;
  for (let i = 1; i < kept.length - 1; i++) {
    const a = kept[i - 1], b = kept[i], c = kept[i + 1];
    if (_distance(a, b) <= 1e-12 || _distance(b, c) <= 1e-12) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], ux = c[0] - b[0], uy = c[1] - b[1];
    if (Math.abs(Math.atan2(dx * uy - dy * ux, dx * ux + dy * uy)) >= Math.PI / 9) count++;
  }
  return count;
}

function roundLength(x: number): number {
  // An exact half at four decimals is a multiple of 1/32 in binary.
  if (Number.isInteger(x * 32) && x * 32 % 2 === 1) {
    const lower = Math.floor(x * 10000);
    return (lower + lower % 2) / 10000;
  }
  return Number(x.toFixed(4));
}

export function measure(graph: Graph): Record<string, number> {
  const nodes: Node[] = [], labels: Box[] = [];
  for (const [name, , box, label] of _ir_boxes(graph)) {
    nodes.push(_ir_node(name, graph.nodes[name], box));
    if (label && label[0] < label[2]) labels.push(label);
  }
  for (const [, box] of _extras(graph)) labels.push(box);
  const first_arc = labels.length;
  const edges: Edge[] = [];
  let longest = 0;
  for (const edge of graph.edges) {
    const arc = _ir_edge(edge);
    edges.push(arc);
    longest = Math.max(longest, arc.length);
    if (edge.label_box) labels.push(edge.label_box);
  }
  const eps = _drawing_eps(edges, nodes);
  const [crossings, overlaps] = _relate_edges(edges, eps);
  const total = sum(edges.map(e => e.length));
  const hits = _label_collisions(labels, nodes, edges, eps, first_arc);
  let pairs = 0;
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      if (_overlap(labels[i], labels[j])) {
        pairs++;
        if (j >= first_arc) hits.arc_hits++;
      }
    }
  }
  function* boxes(): IterableIterator<Box> {
    for (const node of nodes) yield node.box;
    yield* labels;
  }
  const [left, bottom, right, top] = _extent(boxes(), routePoints(graph));
  const width = right - left, height = top - bottom;
  function correct(sides: string[][]): number {
    let count = 0;
    for (const [copy, transition, side] of sides) {
      const a = graph.nodes[copy].x, b = graph.nodes[transition].x;
      if (side === "left" ? a < b : a > b) count++;
    }
    return count;
  }
  return {
    crossings, overlaps,
    edge_nodes: _edges_through_nodes(edges, nodes, eps),
    total_length: roundLength(total),
    mean_length: edges.length ? roundLength(total / edges.length) : 0,
    max_length: roundLength(longest),
    bends: edges.reduce((count, e) => count + _bend_count(e, eps), 0),
    area: width * height,
    aspect: height ? width / height : 0,
    labels: pairs,
    arc_labels: labels.length - first_arc,
    arc_label_hits: hits.arc_hits,
    label_nodes: hits.label_nodes,
    label_arcs: hits.label_arcs,
    correct: correct(graph.sides),
    sides: graph.sides.length,
    inferred_correct: correct(graph.inferred),
    inferred_sides: graph.inferred.length,
    edges: edges.length,
  };
}
