import { dist, flatten, type Command, type Point } from "./routing.js";

type Row = Record<string, any>;
type Bounds = [number, number, number, number];
type Path = [Bounds, Point[]];
type Obstacle = [string | null, Bounds, boolean];

function _mix(a: Point, b: Point, fraction: number): Point {
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}

// Keep the bar normal and aim the other tangent at the place center.
function* _direct(start: Point, exit_point: Point, end: Point, place: Row): Generator<Command[]> {
  const center: Point = [place.x, place.y];
  const axis = start[0] === exit_point[0] ? 1 : 0;
  const rise = center[axis] - start[axis];
  if (rise * (exit_point[axis] - start[axis]) <= 0) return;
  const radius = place.w / 2;
  const clearance = Math.abs(rise) - radius;
  if (clearance > 0) {
    const reach = Math.min(0.8 * clearance, Math.max(0.5 * clearance, 0.32 * dist(start, end)));
    const handle = _mix(start, exit_point, reach / dist(start, exit_point));
    const contact = _mix(center, handle, radius / dist(center, handle));
    yield [["M", ...start], ["C", ...handle, ..._mix(contact, handle, 0.4), ...contact]];
  }
  // Adjacent arcs may need the original spacing on the circle.
  const depth = end[axis] - start[axis];
  if (rise * depth > 0 && (center[axis] - end[axis]) * rise > 0) {
    const handle = _mix(start, exit_point, 0.48 * Math.abs(depth) / dist(start, exit_point));
    const other: Point = [end[0] + start[0] - handle[0], end[1] + start[1] - handle[1]];
    yield [["M", ...start], ["C", ...handle, ...other, ...end]];
  }
}

function endpoint(cmd: Command): Point {
  return cmd[0] === "C" ? [cmd[5], cmd[6]] : [cmd[1], cmd[2]];
}

function equal(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

// Recover each turn from the intersection of its two tangent lines.
function _corners(commands: Command[]): Point[] {
  const points = [endpoint(commands[0])];
  for (let i = 1; i < commands.length; i++) {
    const prev = commands[i - 1], cmd = commands[i];
    if (cmd[0] === "C") {
      const [, x, y, u, v] = cmd;
      points.push(endpoint(prev)[0] === x ? [x, v] : [u, y]);
    } else if (prev[0] === "L") points.push(endpoint(prev));
  }
  points.push(endpoint(commands[commands.length - 1]));
  return points;
}

function _sweep(points: Point[], reach: number): Command[] {
  const commands: Command[] = [["M", ...points[0]]];
  const last = points.length - 2;
  let end = points[0];
  for (let i = 1; i <= last; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const before = Math.min(i === 1 ? 1 : 0.5, reach / dist(a, b));
    const after = Math.min(i === last ? 1 : 0.5, reach / dist(b, c));
    const p = before === 1 ? a : _mix(a, b, 1 - before);
    const q = after === 1 ? c : _mix(b, c, after);
    if (!equal(p, end)) commands.push(["L", ...p]);
    commands.push(["C", ..._mix(p, b, 0.48), ..._mix(q, b, 0.48), ...q]);
    end = q;
  }
  if (!equal(end, points[last + 1])) commands.push(["L", ...points[last + 1]]);
  return commands;
}

function _bounds(points: Point[]): Bounds {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    bottom = Math.min(bottom, y);
    right = Math.max(right, x);
    top = Math.max(top, y);
  }
  return [left, bottom, right, top];
}

function _near(box: Bounds, other: Bounds, pad: number): boolean {
  return box[0] <= other[2] + pad && box[2] >= other[0] - pad &&
    box[1] <= other[3] + pad && box[3] >= other[1] - pad;
}

function _blocked(points: Point[], bounds: Bounds, boxes: Obstacle[], edge: Row): boolean {
  for (const [name, box, circle] of boxes) {
    const pad = name === edge.source || name === edge.target ? -1e-6 : 3;
    if (!_near(bounds, box, pad)) continue;
    const [left, b, r, t] = box;
    const x = (left + r) / 2, y = (b + t) / 2;
    const rx = (r - left) / 2 + pad, ry = (t - b) / 2 + pad;
    for (let i = 1; i < points.length; i++) {
      const [u, v] = points[i - 1], [s, w] = points[i];
      if ((u < left - pad && s < left - pad) || (u > r + pad && s > r + pad) ||
          (v < b - pad && w < b - pad) || (v > t + pad && w > t + pad)) continue;
      const dx = s - u, dy = w - v;
      if (circle) {
        const f = Math.min(1, Math.max(0, ((x - u) * dx + (y - v) * dy) / (dx * dx + dy * dy)));
        if ((x - u - f * dx) ** 2 + (y - v - f * dy) ** 2 < rx * rx) return true;
      } else if (Math.abs(dx * (y - v) - dy * (x - u)) <= Math.abs(dx) * ry + Math.abs(dy) * rx) {
        return true;
      }
    }
  }
  return false;
}

function _crossings(points: Point[], bounds: Bounds, others: Iterable<Path>, reject_overlap = true): number {
  let hits = 0;
  for (const [box, path] of others) {
    if (!_near(bounds, box, 0.5)) continue;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const [x, y] = a, dx = b[0] - x, dy = b[1] - y;
      const left = Math.min(x, b[0]) - 0.5, right = Math.max(x, b[0]) + 0.5;
      const low = Math.min(y, b[1]) - 0.5, high = Math.max(y, b[1]) + 0.5;
      for (let j = 1; j < path.length; j++) {
        const c = path[j - 1], d = path[j];
        const [u, v] = c, [s, t] = d;
        if ((u < left && s < left) || (u > right && s > right) ||
            (v < low && t < low) || (v > high && t > high)) continue;
        const p = dx * (v - y) - dy * (u - x);
        const q = dx * (t - y) - dy * (s - x);
        const r = (s - u) * (y - v) - (t - v) * (x - u);
        const h = r + p - q;
        if (reject_overlap && (Math.max(Math.abs(p), Math.abs(q)) <= 0.5 * dist(a, b) ||
            Math.max(Math.abs(r), Math.abs(h)) <= 0.5 * dist(c, d))) return Infinity;
        // Half-open segments count a hit at a flatten joint only once.
        if ((p > 0) !== (q > 0) && (r > 0) !== (h > 0)) hits++;
      }
    }
  }
  return hits;
}

function* _options(edge: Row, nodes: Record<string, Row>): Generator<Command[]> {
  const points = _corners(edge.commands);
  const source = nodes[edge.source], target = nodes[edge.target];
  const reverse = source.kind === "place";
  const last = points.length - 1;
  const [start, corner, end] = reverse ? [points[last], points[last - 1], points[0]] :
    [points[0], points[1], points[last]];
  for (const curve of _direct(start, corner, end, reverse ? source : target)) {
    const cubic = curve[1];
    if (reverse && cubic[0] === "C") {
      const [, x, y, u, v, s, t] = cubic;
      yield [["M", s, t], ["C", u, v, x, y, ...start]];
    } else yield curve;
  }
  yield _sweep(points, Infinity);
  let longest = 0;
  for (let i = 1; i <= last; i++) longest = Math.max(longest, dist(points[i - 1], points[i]));
  for (const reach of [56, 24, 12]) if (reach < longest) yield _sweep(points, reach);
}

function crowded(points: Point[], old: Point[], paths: Iterable<Path>): boolean {
  const first = points[0], last = points[points.length - 1];
  const movedFirst = !equal(first, old[0]), movedLast = !equal(last, old[old.length - 1]);
  if (!movedFirst && !movedLast) return false;
  for (const [, other] of paths) {
    const a = other[0], b = other[other.length - 1];
    if (movedFirst && (dist(first, a) < 5 || dist(first, b) < 5)) return true;
    if (movedLast && (dist(last, a) < 5 || dist(last, b) < 5)) return true;
  }
  return false;
}

export function smooth(graph: Row): void {
  const nodes: Record<string, Row> = graph.nodes, edges: Row[] = graph.edges;
  const boxes: Obstacle[] = [];
  for (const [name, n] of Object.entries(nodes)) {
    const x = n.x, y = n.y, w = n.w / 2, h = n.h / 2;
    boxes.push([name, [x - w, y - h, x + w, y + h], n.kind === "place"]);
  }
  for (const box of graph.obstacles ?? []) boxes.push([null, box, false]);
  const paths = new Map<number, Path>();
  for (const [i, e] of edges.entries()) paths.set(i, [_bounds(e.points), e.points]);
  for (const [i, edge] of edges.entries()) {
    if (edge.points.length === 2) continue;
    let chosen = paths.get(i)!;
    paths.delete(i);
    const [oldBox, old] = chosen;
    // Prefer the first cubic on a tie with the original path.
    let limit = _crossings(old, oldBox, paths.values(), false) + 1;
    for (const commands of _options(edge, nodes)) {
      const points = flatten(commands);
      const bounds = _bounds(points);
      if (_blocked(points, bounds, boxes, edge) || crowded(points, old, paths.values())) continue;
      const hits = _crossings(points, bounds, paths.values());
      if (hits < limit) {
        edge.points = points;
        edge.commands = commands;
        chosen = [bounds, points];
        limit = hits;
        if (hits === 0) break;
      }
    }
    paths.set(i, chosen);
  }
}
