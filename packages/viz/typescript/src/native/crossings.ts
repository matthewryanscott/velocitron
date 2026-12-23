import { _extent, _overlap } from "./measure.js";
import { _segment, flatten, type Command, type Point } from "./routing.js";
import { crossing_turns, protected_boxes } from "./turns.js";

type Item = Record<string, any>;
type Key = [number, number];
type Run = [Key, number, number, number];
type Obstacles = [Key | null, number[]][];
type Cuts = Map<number, number[][]>;
type Hops = Map<string, [number, number][]>;
type Spans = Map<string, [number, number, number][]>;

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function _end(cmd: Command): Point {
  return cmd[0] === "C" ? [cmd[5], cmd[6]] : [cmd[1], cmd[2]];
}

function _geometry(graph: Item): [Run[], Run[], Obstacles] {
  const runs: Run[][] = [[], []];
  const obstacles: Obstacles = Array.from(protected_boxes(graph), (box) => [null, box]);
  for (const [i, edge] of graph.edges.entries()) {
    const commands: Command[] = edge.commands;
    for (let j = 1; j < commands.length; j++) {
      const cmd = commands[j], a = _end(commands[j - 1]), b = _end(cmd);
      const key: Key = [i, j];
      obstacles.push([key, _extent([], [a, b])]);
      if (cmd[0] === "L") {
        const [axis, fixed, low, high] = _segment(a, b);
        runs[axis].push([key, fixed, low, high]);
      }
    }
  }
  return [runs[0], runs[1], obstacles];
}

function _cut(
  x: number, center: number, bottom: number, top: number, sizes: number[],
  obstacles: Obstacles, h: Key, v: Key,
): number[] | undefined {
  for (const half of sizes) {
    if (Math.min(center - bottom, top - center) < half + 1) continue;
    const cut = [x - 1, center - half, x + 1, center + half];
    if (!obstacles.some(([k, box]) => k !== h && k !== v && _overlap(cut, box))) return cut;
  }
}

export function decorations(graph: Item, style: string): [Cuts, Hops] {
  const cuts: Cuts = new Map(), hops: Hops = new Map();
  if (style === "plain") return [cuts, hops];
  if (style !== "gap" && style !== "hop") throw new Error(`Unknown crossing style: ${style}`);
  const [horizontal, vertical, obstacles] = _geometry(graph);
  const rises = style === "hop" ? [4, -4, 3, -3, 2, -2, 0] : [0];
  for (const [h, y, left, right] of horizontal) {
    const hits = vertical.filter(([v, x, bottom, top]) =>
      h[0] !== v[0] && left < x && x < right && bottom < y && y < top,
    ).sort(([a, x], [b, u]) => x - u || a[0] - b[0] || a[1] - b[1]);
    for (const [i, [v, x, bottom, top]] of hits.entries()) {
      let room = Math.min(x - left, right - x) - 1;
      if (i) room = Math.min(room, (x - hits[i - 1][1] - 1) / 2);
      if (i + 1 < hits.length) room = Math.min(room, (hits[i + 1][1] - x - 1) / 2);
      for (const rise of rises) {
        const r = Math.abs(rise);
        if (r && r > room) continue;
        const center = y + rise;
        const bridge = [x - r, Math.min(y, center), x + r, Math.max(y, center)];
        if (r) {
          const pad = 1.6 - 1e-6;
          const clearance = [x - r - pad, bridge[1] - pad, x + r + pad, bridge[3] + pad];
          if (obstacles.some(([k, box]) => k !== h && k !== v && _overlap(clearance, box))) continue;
        }
        const sizes = r ? [2.5, 2] : [3.5, 2.5, 2];
        const cut = _cut(x, center, bottom, top, sizes, obstacles, h, v);
        if (!cut) continue;
        if (r) {
          append(hops, JSON.stringify(h), [x, rise]);
          obstacles.push([h, bridge]);
        }
        append(cuts, v[0], cut);
        obstacles.push([v, cut]);
        break;
      }
    }
  }
  return [cuts, hops];
}

function _bridge(edge: Item, [x, y]: Point, [u, v]: Point, side: number): void {
  const k = 4 * (Math.sqrt(2) - 1) / 3;
  const dx = (u - x) / 2, dy = (v - y) / 2, nx = -side * dy, ny = side * dx;
  const a = x + dx + nx, b = y + dy + ny;
  const first: Command = ["C", x + k * nx, y + k * ny, a - k * dx, b - k * dy, a, b];
  const last: Command = ["C", a + k * dx, b + k * dy, u + k * nx, v + k * ny, u, v];
  edge.commands.push(first, last);
  edge.bridges.push(["M", x, y], first, last);
}

function _mix(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function _split(a: Point, cmd: Command, t: number): [Command, Command] {
  const d = _end(cmd);
  if (cmd[0] !== "C") return [["L", ..._mix(a, d, t)], cmd];
  const b: Point = [cmd[1], cmd[2]], c: Point = [cmd[3], cmd[4]];
  const p = _mix(a, b, t), q = _mix(b, c, t), r = _mix(c, d, t);
  const s = _mix(p, q, t), u = _mix(q, r, t);
  return [["C", ...p, ...s, ..._mix(s, u, t)], ["C", ...u, ...r, ...d]];
}

function _offset(a: Point, cmd: Command, hit: Point, direction: Point, distance: number): number {
  // Project onto the crossing tangent, not the length of a single flatten chord.
  const project = (x: number, y: number) => (x - hit[0]) * direction[0] + (y - hit[1]) * direction[1];
  const p = project(...a), s = project(..._end(cmd));
  if (distance <= p) return 0;
  if (distance >= s) return 1;
  if (cmd[0] !== "C") return (distance - p) / (s - p);
  const q = project(cmd[1], cmd[2]), r = project(cmd[3], cmd[4]);
  let lo = 0, hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    const t = 1 - mid;
    const value = t * t * (p * t + 3 * q * mid) + mid * mid * (3 * r * t + s * mid);
    if (value < distance) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

type Chord = [Key, Point, Point, number];

function _chords(edge: Item, i: number): Chord[] {
  const path: Point[] = edge.points, commands: Command[] = edge.commands;
  const chords: Chord[] = [];
  let j = 1;
  let end = _end(commands[j]);
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k];
    while (a[0] === end[0] && a[1] === end[1]) end = _end(commands[++j]);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.sqrt(dx * dx + dy * dy);
    chords.push([[i, j], a, [dx / length, dy / length], length]);
  }
  return chords;
}

function _curve_marks(graph: Item, style: string): [Cuts, Spans] {
  const edges: Item[] = graph.edges;
  const paths = edges.map(_chords), boxes = [...protected_boxes(graph)];
  const bounds = edges.map((edge) => _extent([], edge.points));
  const cuts: Cuts = new Map(), spans: Spans = new Map();
  for (const [i, path] of paths.entries()) {
    const [left, bottom, right, top] = bounds[i];
    for (let j = 0; j < i; j++) {
      const [x0, y0, x1, y1] = bounds[j];
      if (right < x0 || x1 < left || top < y0 || y1 < bottom) continue;
      for (const [key, a, u, length] of path) {
        for (const [other, c, v, size] of paths[j]) {
          const cross = u[0] * v[1] - u[1] * v[0];
          if (Math.abs(cross) < 1e-9) continue;
          const dx = c[0] - a[0], dy = c[1] - a[1];
          const t = (dx * v[1] - dy * v[0]) / cross, s = (dx * u[1] - dy * u[0]) / cross;
          if (!(0 <= t && t < length && 0 <= s && s < size)) continue;
          const hit: Point = [a[0] + t * u[0], a[1] + t * u[1]];
          const horizontal = Math.abs(u[0]) >= Math.abs(v[0]);
          const over = horizontal ? key : other, under = horizontal ? j : i;
          const along = horizontal ? u : v, across = horizontal ? v : u;
          const commands: Command[] = edges[over[0]].commands;
          const start = _end(commands[over[1] - 1]), cmd = commands[over[1]];
          const [x, y] = hit;
          const side = along[0] >= 0 ? 1 : -1;
          const sign = along[0] * across[1] > along[1] * across[0] ? side : -side;
          for (const r of style === "hop" ? [4, 3, 2, 0] : [0]) {
            const half = r ? 2.5 : 3.5;
            const cx = x + sign * r * across[0], cy = y + sign * r * across[1];
            const cut = [cx - half, cy - half, cx + half, cy + half];
            const pad = r + 1.6;
            const room = r ? [x - pad, y - pad, x + pad, y + pad] : cut;
            if (boxes.some((box) => _overlap(room, box) || _overlap(cut, box))) continue;
            if (r) {
              const lo = _offset(start, cmd, hit, along, -r);
              const hi = _offset(start, cmd, hit, along, r);
              if (lo < 1e-7 || hi > 1 - 1e-7) continue;
              append(spans, JSON.stringify(over), [lo, hi, side]);
              boxes.push(room);
            }
            append(cuts, under, cut);
            boxes.push(cut);
            break;
          }
        }
      }
    }
  }
  return [cuts, spans];
}

export function decorated_edges(graph: Item, crossings: string): Item[] {
  let cuts: Cuts, hops: Hops = new Map(), spans: Spans = new Map();
  if (graph.routing === "bezier" && (crossings === "gap" || crossings === "hop")) {
    [cuts, spans] = _curve_marks(graph, crossings);
  } else {
    if (crossings !== "plain") graph = crossing_turns(graph);
    [cuts, hops] = decorations(graph, crossings);
  }
  const edges: Item[] = graph.edges.map((edge: Item, i: number) => ({
    ...edge, gaps: cuts.get(i) ?? [], bridges: [],
  }));
  const changed = new Set<number>();
  for (const map of [hops, spans]) {
    for (const key of map.keys()) changed.add(JSON.parse(key)[0]);
  }
  for (const i of changed) {
    const edge = edges[i], commands: Command[] = edge.commands;
    edge.commands = [commands[0]];
    for (let j = 1; j < commands.length; j++) {
      let cmd = commands[j], start = _end(commands[j - 1]);
      const key = JSON.stringify([i, j]);
      const marks = hops.get(key), intervals = spans.get(key);
      if (marks) {
        const [x, y] = _end(cmd), forward = x > start[0];
        for (const [at, rise] of forward ? marks : marks.reverse()) {
          const step = forward ? Math.abs(rise) : -Math.abs(rise);
          edge.commands.push(["L", at - step, y]);
          _bridge(edge, [at - step, y], [at + step, y], step * rise > 0 ? 1 : -1);
        }
      } else if (intervals) {
        let last = 0;
        for (const [lo, hi, side] of intervals.sort(([a], [b]) => a - b)) {
          const [before, rest] = _split(start, cmd, (lo - last) / (1 - last));
          const [middle, after] = _split(_end(before), rest, (hi - lo) / (1 - lo));
          edge.commands.push(before);
          start = _end(middle);
          _bridge(edge, _end(before), start, side);
          cmd = after;
          last = hi;
        }
      }
      edge.commands.push(cmd);
    }
    edge.points = flatten(edge.commands);
  }
  return edges;
}
