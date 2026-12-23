import { _marker } from "./labels.js";
import { _extent, _extras, _ir_boxes, _overlap } from "./measure.js";
import { _rounded, _segment, flatten, type Command, type Point } from "./routing.js";

type Item = Record<string, any>;

export function* protected_boxes(graph: Item): IterableIterator<number[]> {
  for (const [, , node, label] of _ir_boxes(graph)) {
    yield node;
    if (label) yield label;
  }
  for (const [, box] of _extras(graph)) yield box;
  for (const edge of graph.edges) {
    yield _marker(edge);
    if (edge.label_box) yield edge.label_box;
  }
}

function _vertices(commands: Command[]): Point[] {
  const path: Point[] = [[commands[0][1], commands[0][2]]];
  for (let j = 1; j < commands.length; j++) {
    const turn = commands[j];
    if (turn[0] === "C") {
      const [, x, y] = commands[j - 1];
      path.push(turn[2] === y ? [turn[5], y] : [x, turn[6]]);
    }
  }
  const [, x, y] = commands[commands.length - 1];
  path.push([x, y]);
  return path;
}

export function crossing_turns(graph: Item): Item {
  let edges: Item[] = graph.edges;
  const boxes = [...protected_boxes(graph)];
  // Two rounded turns can hide the same crossing. Intersect the full lanes.
  const paths = edges.map((edge) => _vertices(edge.commands));
  const lanes: number[][][] = [[], []];
  for (const [i, path] of paths.entries()) {
    for (let j = 1; j < path.length; j++) {
      const [axis, fixed, low, high] = _segment(path[j - 1], path[j]);
      lanes[axis].push([i, fixed, low, high]);
    }
  }
  for (const [i, edge] of edges.entries()) {
    let commands = edge.commands;
    const vertices = paths[i];
    for (let k = 1; k < vertices.length - 1; k++) {
      const j = 2 * k;
      const start = commands[j - 1].slice(-2), end = commands[j].slice(-2);
      const radius = Math.abs(start[0] - end[0]);
      let limit = radius;
      const corner = vertices[k];
      for (const neighbor of [vertices[k - 1], vertices[k + 1]]) {
        const [axis, fixed, low, high] = _segment(corner, neighbor);
        for (const [other, at, lo, hi] of lanes[1 - axis]) {
          if (other !== i && low < at && at < high && lo < fixed && fixed < hi) {
            limit = Math.min(limit, Math.max(0.5, Math.abs(at - corner[axis]) - 4));
          }
        }
      }
      if (limit === radius) continue;
      const swept = _extent([], [start, end]);
      if (boxes.some((box) => _overlap(swept, box))) continue;
      if (commands === edge.commands) commands = commands.slice();
      commands.splice(j - 1, 2, ..._rounded(vertices.slice(k - 1, k + 2), limit).slice(1, 3));
    }
    if (commands !== edge.commands) {
      if (edges === graph.edges) edges = edges.slice();
      edges[i] = { ...edge, commands, points: flatten(commands) };
    }
  }
  return edges === graph.edges ? graph : { ...graph, edges };
}
