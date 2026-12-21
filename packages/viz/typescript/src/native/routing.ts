import { compare } from "./util.js";

type Row = Record<string, any>;
type Nodes = Record<string, Row>;
export type Point = [number, number];
export type Command = ["M" | "L", number, number] | ["C", number, number, number, number, number, number];
type Arc = [number, string, string, Point, Point, Point, number];
type Box = [string | number, Point, Point];
type Segment = [number, number, number, number];
type Face = {
  bar: string;
  vertical: boolean;
  side: number;
  arcs: [number, string, string, string, number, number][];
};
type Approach = {
  place: string;
  normal: Point;
  ports: [number, string, Point, number][];
};
type Track = {
  solid: [number, number, string | number][];
  parallel: [number, number, number][];
  crossings: number[];
};

const _BEND = 24;
const _CROSS = 220;

export class NoRoute extends Error {}

export function dist(a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return Math.sqrt(dx * dx + dy * dy);
}

const comparePoint = (a: Point, b: Point) => a[0] - b[0] || a[1] - b[1];

// Order each face by approach angle, regardless of arc direction.
function* _ports(nodes: Nodes, edges: Row[]): Generator<Arc> {
  const faces = new Map<string, Face>();
  for (const [i, edge] of edges.entries()) {
    let { source: bar, target: place } = edge;
    if (nodes[bar].kind === "place") [bar, place] = [place, bar];
    const n = nodes[bar], p = nodes[place];
    const dx = p.x - n.x, dy = p.y - n.y;
    if (!dx && !dy) throw new Error(`Cannot route an arc between coincident centers: ${bar} and ${place}`);
    let vertical = n.w < n.h;
    let [along, across] = vertical ? [dy, dx] : [dx, dy];
    if (Math.abs(across) <= Math.min(n.w, n.h) / 2 && Math.abs(along) > Math.abs(across)) {
      vertical = !vertical;
      [along, across] = [across, along];
    }
    const side = across > 0 ? 1 : -1;
    const key = JSON.stringify([bar, vertical, side]);
    let face = faces.get(key);
    if (!face) {
      face = { bar, vertical, side, arcs: [] };
      faces.set(key, face);
    }
    face.arcs.push([along / Math.abs(across), place, edge.source, edge.kind, edge.weight, i]);
  }

  const approaches = new Map<string, Approach>();
  const ordered = [...faces.values()].sort((a, b) => compare(a.bar, b.bar) ||
    Number(a.vertical) - Number(b.vertical) || a.side - b.side);
  for (const { bar, vertical, side, arcs } of ordered) {
    const n = nodes[bar];
    const [length, thickness] = vertical ? [n.h, n.w] : [n.w, n.h];
    const normal: Point = vertical ? [side, 0] : [0, side];
    const step = (length - Math.min(10, length / 3)) / Math.max(1, arcs.length - 1);
    arcs.sort((a, b) => a[0] - b[0] || compare(a[1], b[1]) || compare(a[2], b[2]) ||
      compare(a[3], b[3]) || a[4] - b[4] || a[5] - b[5]);
    for (const [j, [, place, , , , i]] of arcs.entries()) {
      const offset = (j - (arcs.length - 1) / 2) * step;
      const across = side * thickness / 2;
      const start: Point = [n.x + (vertical ? across : offset), n.y + (vertical ? offset : across)];
      const p = nodes[place];
      const dx = start[0] - p.x, dy = start[1] - p.y;
      const [along, depth] = vertical ? [dy, dx] : [dx, dy];
      const angle = depth ? along / Math.abs(depth) : (along > 0 ? Infinity : -Infinity);
      const key = JSON.stringify([place, normal]);
      let approach = approaches.get(key);
      if (!approach) {
        approach = { place, normal, ports: [] };
        approaches.set(key, approach);
      }
      approach.ports.push([angle, bar, start, i]);
    }
  }
  for (const { place, normal, ports } of approaches.values()) {
    const p = nodes[place];
    const spacing = Math.min(10, 0.65 * p.w / Math.max(1, ports.length - 1));
    ports.sort((a, b) => a[0] - b[0] || compare(a[1], b[1]) || comparePoint(a[2], b[2]) || a[3] - b[3]);
    for (const [j, [, bar, start, i]] of ports.entries()) {
      const offset = (j - (ports.length - 1) / 2) * spacing;
      const end: Point = [p.x + offset * Math.abs(normal[1]), p.y + offset * Math.abs(normal[0])];
      yield [dist(start, end), bar, place, start, end, normal, i];
    }
  }
}

function _clip(place: Row, anchor: Point, toward: Point): Point {
  const x = anchor[0] - place.x, y = anchor[1] - place.y;
  const dx = toward[0] - anchor[0], dy = toward[1] - anchor[1];
  const a = dx * dx + dy * dy, b = x * dx + y * dy;
  const t = (Math.sqrt(b * b + a * ((place.w / 2) ** 2 - x * x - y * y)) - b) / a;
  return [anchor[0] + dx * t, anchor[1] + dy * t];
}

function closeToChord(p: Point, a: Point, b: Point): boolean {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 <= 1e-18 ? 0 : Math.min(1, Math.max(0,
    ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) <= 0.25;
}

function mid(a: Point, b: Point): Point {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// Subdivide at one half until both controls lie within 0.25 points of the chord.
function _flatten_cubic(a: Point, b: Point, c: Point, d: Point, points: Point[], depth = 0): void {
  if (depth >= 16 || (closeToChord(b, a, d) && closeToChord(c, a, d))) {
    if (comparePoint(points[points.length - 1], d)) points.push(d);
    return;
  }
  const ab = mid(a, b), bc = mid(b, c), cd = mid(c, d);
  const abc = mid(ab, bc), bcd = mid(bc, cd), center = mid(abc, bcd);
  _flatten_cubic(a, ab, abc, center, points, depth + 1);
  _flatten_cubic(center, bcd, cd, d, points, depth + 1);
}

export function flatten(commands: Command[]): Point[] {
  const points: Point[] = [];
  for (const cmd of commands) {
    const prev = points[points.length - 1];
    if (cmd[0] === "C") {
      _flatten_cubic(prev, [cmd[1], cmd[2]], [cmd[3], cmd[4]], [cmd[5], cmd[6]], points);
    } else if (!prev || cmd[1] !== prev[0] || cmd[2] !== prev[1]) {
      points.push([cmd[1], cmd[2]]);
    }
  }
  return points;
}

export function _rounded(path: Point[], radius: number): Command[] {
  const commands: Command[] = [["M", ...path[0]]];
  const k = 4 * (Math.SQRT2 - 1) / 3;
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1], b = path[i], c = path[i + 1];
    const r = Math.min(radius, dist(a, b) * 0.4, dist(b, c) * 0.4);
    const [x, y] = b;
    const toward = (p: Point, length: number): Point => [
      x + length * Math.sign(p[0] - x), y + length * Math.sign(p[1] - y),
    ];
    commands.push(["L", ...toward(a, r)]);
    const control = (1 - k) * r;
    commands.push(["C", ...toward(a, control), ...toward(c, control), ...toward(c, r)]);
  }
  commands.push(["L", ...path[path.length - 1]]);
  return commands;
}

export function _segment(a: Point, b: Point): Segment {
  const axis = Number(a[0] === b[0]);
  return [axis, a[1 - axis], Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])];
}

// Cache obstacles and crossing costs only on lines the search visits.
function _tracks(boxes: Box[], used: Segment[], gap: number) {
  const tracks = new Map<string, Track>();
  return (a: Point, b: Point, ignore?: string): number => {
    const [axis, fixed, low, high] = _segment(a, b);
    const key = JSON.stringify([axis, fixed]);
    let track = tracks.get(key);
    if (!track) {
      const other = 1 - axis;
      track = { solid: [], parallel: [], crossings: [] };
      for (const [name, lo, hi] of boxes) {
        if (lo[other] - gap < fixed && fixed < hi[other] + gap) {
          track.solid.push([lo[axis] - gap, hi[axis] + gap, name]);
        }
      }
      for (const [direction, at, left, right] of used) {
        if (axis === direction) {
          const delta = Math.abs(fixed - at);
          if (delta < 5) track.parallel.push([left, right, delta]);
        } else if (left <= fixed && fixed <= right) {
          track.crossings.push(at);
        }
      }
      tracks.set(key, track);
    }
    for (const [start, stop, name] of track.solid) {
      if (low < stop && start < high && name !== ignore) return Infinity;
    }
    let penalty = 0;
    for (const [start, stop, delta] of track.parallel) {
      const overlap = Math.min(stop, high) - Math.max(start, low);
      if (overlap > 0) {
        if (delta < 1) return Infinity;
        penalty += overlap * (5 - delta);
      }
    }
    for (const at of track.crossings) if (low < at && at <= high) penalty += _CROSS;
    return penalty;
  };
}

function* _targets(place: Row, start: Point, anchor: Point, occupied: Point[], gap: number): Generator<[Point, Point, number]> {
  const center: Point = [place.x, place.y];
  const radius = place.w / 2;
  for (const axis of [0, 1]) {
    const other = 1 - axis;
    const offsets = new Set([center[other], anchor[other]]);
    if (Math.abs(start[other] - center[other]) <= 0.65 * radius) offsets.add(start[other]);
    for (const sign of [-1, 1]) offsets.add(center[other] + sign * 0.56 * radius);
    for (const offset of offsets) {
      const root: Point = axis === 0 ? [center[0], offset] : [offset, center[1]];
      for (const side of [-1, 1]) {
        const at = root[axis] + side * (radius + gap);
        const stub: Point = axis === 0 ? [at, offset] : [offset, at];
        const tip = _clip(place, root, stub);
        let separation = Infinity;
        for (const p of occupied) separation = Math.min(separation, dist(tip, p));
        if (separation >= Math.min(gap, 3)) {
          const penalty = 12 * Math.max(0, 8 - separation) + 1.5 * Math.abs(offset - anchor[other]);
          yield [stub, tip, penalty];
        }
      }
    }
  }
}

function _lanes(start: Point, center: Point, boxes: Box[], gap: number): Set<number>[] {
  const lanes = [new Set<number>(), new Set<number>()];
  for (const axis of [0, 1]) {
    const other = 1 - axis;
    const a = start[axis], b = center[axis];
    const tracks = lanes[axis];
    tracks.add(a).add((a + b) / 2).add(a - 18).add(a + 18).add(b - 32).add(b + 32);
    const low = Math.min(start[other], center[other]), high = Math.max(start[other], center[other]);
    let left = Math.min(a, b), right = Math.max(a, b);
    for (const [, lo, hi] of boxes) {
      if (hi[other] < low - 24 || lo[other] > high + 24) continue;
      left = Math.min(left, lo[axis]);
      right = Math.max(right, hi[axis]);
      if (lo[axis] < Math.max(a, b) + 45 && hi[axis] > Math.min(a, b) - 45) {
        const clearance = gap + 13;
        tracks.add(lo[axis] - clearance).add(hi[axis] + clearance);
      }
    }
    for (const extra of [24, 36, 48]) tracks.add(left - extra).add(right + extra);
  }
  return lanes;
}

// Break equal-cost ties by the lexicographic order of (x index, y index, axis).
type Entry = [number, number, number];
function before(a: Entry, b: Entry): boolean {
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0;
}

function push(queue: Entry[], entry: Entry): void {
  let i = queue.length;
  while (i > 0) {
    const parent = Math.floor((i - 1) / 2);
    if (!before(entry, queue[parent])) break;
    queue[i] = queue[parent];
    i = parent;
  }
  queue[i] = entry;
}

function pop(queue: Entry[]): Entry {
  const first = queue[0], last = queue.pop()!;
  if (!queue.length) return first;
  let i = 0;
  while (i * 2 + 1 < queue.length) {
    let child = i * 2 + 1;
    if (child + 1 < queue.length && before(queue[child + 1], queue[child])) child++;
    if (!before(queue[child], last)) break;
    queue[i] = queue[child];
    i = child;
  }
  queue[i] = last;
  return first;
}

const neighbors = [[-1, 0, 0], [1, 0, 0], [0, -1, 1], [0, 1, 1]];

function _path(arc: Arc, nodes: Nodes, boxes: Box[], used: Segment[], occupied: Point[], gap: number): Point[] | null {
  const [, bar, place, port, anchor, normal] = arc;
  const p = nodes[place];
  const center: Point = [p.x, p.y];
  const start: Point = [port[0] + gap * normal[0], port[1] + gap * normal[1]];
  const cost = _tracks(boxes, used, gap);
  if (cost(port, start, bar) === Infinity) return null;

  const targets = new Map<string, [Point, Point, number]>();
  for (const [stub, tip, penalty] of _targets(p, port, anchor, occupied, gap)) {
    const extra = cost(stub, tip, place);
    if (extra !== Infinity) targets.set(JSON.stringify(stub), [stub, tip, penalty + extra + dist(stub, tip)]);
  }
  if (!targets.size) return null;
  const lanes = _lanes(start, center, boxes, gap);
  for (const [[x, y]] of targets.values()) {
    lanes[0].add(x);
    lanes[1].add(y);
  }
  const [xs, ys] = lanes.map(lane => [...lane].sort((a, b) => a - b));
  const encode = (i: number, j: number, axis: number) => (i * ys.length + j) * 2 + axis;
  const origin = encode(xs.indexOf(start[0]), ys.indexOf(start[1]), Number(normal[0] === 0));
  const costs = new Map([[origin, 0]]), parent = new Map<number, number>();
  const queue: Entry[] = [[0, 0, origin]];
  let best: [number, Point] | null = null, limit = Infinity;
  while (queue.length) {
    const [bound, spent, state] = pop(queue);
    if (bound >= limit) break;
    if (spent !== costs.get(state)) continue;
    const i = Math.floor(state / (2 * ys.length)), j = Math.floor(state / 2) % ys.length, axis = state % 2;
    const a: Point = [xs[i], ys[j]];
    const target = targets.get(JSON.stringify(a));
    if (target) {
      const [, tip, extra] = target;
      const total = spent + extra + (a[axis] === tip[axis] ? _BEND + 4 : 0);
      if (total < limit) {
        best = [state, tip];
        limit = total;
      }
    }
    for (const [di, dj, direction] of neighbors) {
      const u = i + di, v = j + dj;
      if (u < 0 || u >= xs.length || v < 0 || v >= ys.length) continue;
      const b: Point = [xs[u], ys[v]];
      let candidate = spent + Math.abs(b[direction] - a[direction]);
      if (direction !== axis) candidate += _BEND + (state === origin ? 4 : 0);
      const nxt = encode(u, v, direction);
      const previous = costs.get(nxt) ?? Infinity;
      if (candidate >= previous) continue;
      candidate += cost(a, b);
      if (candidate >= previous) continue;
      let remaining = Math.abs(b[0] - center[0]) + Math.abs(b[1] - center[1]) - p.w / Math.SQRT2;
      if (Math.abs(b[1 - direction] - center[1 - direction]) > p.w / 2) remaining += _BEND;
      if (candidate + remaining < limit) {
        costs.set(nxt, candidate);
        parent.set(nxt, state);
        push(queue, [candidate + remaining, candidate, nxt]);
      }
    }
  }
  if (!best) return null;
  let state = best[0];
  const path: Point[] = [best[1]];
  while (true) {
    const axis = state % 2;
    const point: Point = [xs[Math.floor(state / (2 * ys.length))], ys[Math.floor(state / 2) % ys.length]];
    if (point[axis] === path[path.length - 1][axis]) path.push(point);
    if (state === origin) break;
    state = parent.get(state)!;
  }
  path.push(port);
  return path.reverse();
}

function* _crossings(segments: Segment[], others: Segment[]): Generator<Point> {
  for (const [axis, at, low, high] of segments) {
    for (const [direction, fixed, start, stop] of others) {
      if (axis !== direction && low < fixed && fixed < high && start < at && at < stop) yield [fixed, at];
    }
  }
}

function piecesOf(path: Point[]): Segment[] {
  const pieces: Segment[] = [];
  for (let i = 1; i < path.length; i++) pieces.push(_segment(path[i - 1], path[i]));
  return pieces;
}

// Slide a bar port to remove a short S-turn if the new lane is clear.
function _straighten(path: Point[], arc: Arc, nodes: Nodes, boxes: Box[], segments: Map<number, Segment[]>): Point[] {
  if (path.length !== 4) return path;
  const [, bar, place, port, , normal, i] = arc;
  const tip = path[path.length - 1];
  const axis = Number(normal[0] === 0), other = 1 - axis;
  if (Math.abs(port[other] - tip[other]) > 6 || path[1][axis] !== path[2][axis] ||
      (tip[axis] - path[2][axis]) * normal[axis] <= 0) return path;
  const n = nodes[bar], half = (other === 0 ? n.w : n.h) / 2;
  const offset = Math.abs(tip[other] - (other === 0 ? n.x : n.y));
  if (offset > half - Math.min(3, half / 3)) return path;
  const start: Point = axis === 0 ? [port[0], tip[1]] : [tip[0], port[1]];
  const lane = _segment(start, tip);
  const [, fixed, low, high] = lane;
  for (const [name, lo, hi] of boxes) {
    if (name === bar || name === place) continue;
    if (lo[other] - 3 < fixed && fixed < hi[other] + 3 && lo[axis] - 3 < high && hi[axis] + 3 > low) return path;
  }
  // Keep the full corner radius clear, even where a lane ends.
  for (const [j, pieces] of segments) {
    if (i === j) continue;
    for (const [direction, at, left, right] of pieces) {
      if (axis === direction) {
        if (Math.abs(at - fixed) < 7 && left < high + 7 && right > low - 7) return path;
      } else if (low - 7 < at && at < high + 7 && left - 7 < fixed && fixed < right + 7) return path;
    }
  }
  segments.set(i, [lane]);
  return [start, tip];
}

export function route(graph: Row): void {
  const nodes: Nodes = graph.nodes, edges: Row[] = graph.edges;
  const boxes: Box[] = Object.keys(nodes).sort(compare).map(name => {
    const n = nodes[name];
    return [name, [n.x - n.w / 2, n.y - n.h / 2], [n.x + n.w / 2, n.y + n.h / 2]];
  });
  for (const [i, [left, bottom, right, top]] of (graph.obstacles ?? []).entries()) {
    boxes.push([i, [left, bottom], [right, top]]);
  }
  const arcs = [..._ports(nodes, edges)].sort((a, b) => a[0] - b[0] || compare(a[1], b[1]) ||
    compare(a[2], b[2]) || comparePoint(a[3], b[3]) || comparePoint(a[4], b[4]) ||
    comparePoint(a[5], b[5]) || a[6] - b[6]);
  const paths = new Map<number, [Point[], number]>(), segments = new Map<number, Segment[]>();
  const occupied = new Map<string, Point[]>(), used: Segment[] = [];
  const revisit = new Set<number>();
  for (const arc of arcs) {
    const [, bar, place, , , , i] = arc;
    const ports = occupied.get(place) ?? [];
    occupied.set(place, ports);
    for (const gap of [11, 5, 1]) {
      const path = _path(arc, nodes, boxes, used, ports, gap);
      if (!path) continue;
      ports.push(path[path.length - 1]);
      paths.set(i, [path, gap]);
      const pieces = piecesOf(path);
      for (const [j, earlier] of segments) {
        if (!revisit.has(j) && !_crossings(pieces, earlier).next().done) revisit.add(j);
      }
      segments.set(i, pieces);
      used.push(...pieces);
      break;
    }
    if (!paths.has(i)) throw new NoRoute(`No clear route between ${bar} and ${place}`);
  }

  // An early route could not see longer arcs that now cross it.
  for (const arc of arcs) {
    const [, , place, , , , i] = arc;
    if (!revisit.has(i)) continue;
    let [path, gap] = paths.get(i)!;
    const others: Segment[] = [];
    for (const [j, pieces] of segments) if (i !== j) others.push(...pieces);
    let count = 0;
    for (const _ of _crossings(segments.get(i)!, others)) count++;
    if (!count) continue;
    const ports = occupied.get(place)!;
    ports.splice(ports.indexOf(path[path.length - 1]), 1);
    const alternative = _path(arc, nodes, boxes, others, ports, gap);
    if (alternative) {
      const pieces = piecesOf(alternative);
      for (const _ of _crossings(pieces, others)) if (--count === 0) break;
      if (count > 0) {
        path = alternative;
        segments.set(i, pieces);
        paths.set(i, [path, gap]);
      }
    }
    ports.push(path[path.length - 1]);
  }
  for (const arc of arcs) {
    const [, bar, , , , , i] = arc;
    const [original, gap] = paths.get(i)!;
    const path = _straighten(original, arc, nodes, boxes, segments);
    const edge = edges[i];
    if (edge.source !== bar) path.reverse();
    edge.commands = _rounded(path, Math.min(6, gap));
    edge.points = flatten(edge.commands);
  }
}
