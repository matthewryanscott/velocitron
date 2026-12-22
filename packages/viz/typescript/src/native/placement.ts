import {smooth} from "./bezier.js";
import {detached, detached_nodes, place_labels} from "./labels.js";
import {measure} from "./measure.js";
import {NoRoute, route} from "./routing.js";
import {compare, round} from "./util.js";

const GAP = 22;
const PITCH = 74;

type RowData = Record<string, any>;
type Nodes = Record<string, RowData>;
type Links = Record<string, string[]>;
type Score = [number, number, number, number, number, number];

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function hundredths(x: number): number {
  // Only odd eighths are exact binary ties at two decimal places.
  return Math.abs(x * 8 % 2) === 1 ? round(x * 100) / 100 : Number(x.toFixed(2));
}

class Block {
  readonly forward = new Set<Block>();
  readonly neighbors: [Block, number][] = [];
  anchor?: number;
  pinY?: number;
  lane = 0;
  center = 0;
  target = 0;

  constructor(readonly keys: string[], public rank: number, readonly width: number) {}
}

function byKeys(a: Block, b: Block): number {
  for (let i = 0; i < Math.min(a.keys.length, b.keys.length); i++) {
    const order = compare(a.keys[i], b.keys[i]);
    if (order) return order;
  }
  return a.keys.length - b.keys.length;
}

function byRank(a: Block, b: Block): number {
  return a.rank - b.rank || byKeys(a, b);
}

// Each run of touching blocks moves together toward its preferred positions.
function _pack(row: Block[]): void {
  const runs: {start: number; shift: number}[] = [];
  let offset = 0;
  for (const [i, b] of row.entries()) {
    b.center = offset + b.width / 2;
    offset += b.width + GAP;
    let start = i;
    let shift = b.target - b.center;
    while (runs.length && runs[runs.length - 1].shift > shift) {
      const left = runs.pop()!;
      shift = (left.shift * (start - left.start) + shift * (i + 1 - start)) / (i + 1 - left.start);
      start = left.start;
    }
    runs.push({start, shift});
  }
  for (const [i, {start, shift}] of runs.entries()) {
    const end = runs[i + 1]?.start ?? row.length;
    for (let j = start; j < end; j++) {
      const b = row[j];
      b.center = b.anchor ?? b.center + shift;
    }
  }
}

function score(drawing: RowData): Score {
  const m = measure(drawing);
  let wrapped = 0;
  for (const n of Object.values<RowData>(drawing.nodes)) if (n.label.includes("\n")) wrapped++;
  return [
    m.edge_nodes + m.overlaps + m.labels + m.label_nodes + m.label_arcs,
    detached(drawing), m.crossings, wrapped, m.bends, m.total_length,
  ];
}

function better(cost: Score, best: Score): boolean {
  for (let i = 0; i < cost.length; i++) {
    if (cost[i] !== best[i]) return cost[i] < best[i];
  }
  return false;
}

export function layout(model: RowData, strategy = "causal", routing = "ortho", style = "minimal"): RowData {
  const variants = ["down", "outside", "up", "direct", "wide", "wide-outside"];
  let graph!: RowData;
  let best: Score | undefined;
  for (const variant of variants) {
    if (best && !(best[0] || best[1] || best[2] || best[3])) break;
    if (variant.startsWith("wide") && best && !(best[0] || best[1] || best[3])) continue;
    let alternative: RowData;
    try {
      alternative = _candidate(model, strategy, graph?.routing ?? routing, style, variant);
    } catch (error) {
      if (!(error instanceof NoRoute) || (variant === variants.at(-1) && !best)) throw error;
      continue;
    }
    const cost = score(alternative);
    if (!best || better(cost, best)) {
      graph = alternative;
      best = cost;
    }
  }

  if (best![1]) {
    // Reserve space for the detached name before the router chooses its lanes.
    for (const key of detached_nodes(graph)) {
      const nodes: Nodes = Object.create(null);
      for (const k of Object.keys(graph.nodes).sort(compare)) {
        nodes[k] = {...graph.nodes[k], label: model.nodes[k].label, extras: []};
      }
      const incident = graph.edges.filter((e: RowData) => key === e.source || key === e.target)
        .map((e: RowData) => ({...e, minimal: ""}));
      place_labels({nodes, edges: incident, style: "minimal"});
      const alternative: RowData = {
        ...graph, nodes, edges: model.edges.map((e: RowData) => ({...e})),
        obstacles: [...(graph.obstacles ?? []), nodes[key].label_box],
      };
      try {
        route(alternative);
        if (alternative.routing === "bezier") smooth(alternative);
      } catch (error) {
        if (!(error instanceof NoRoute)) throw error;
        continue;
      }
      place_labels(alternative);
      const cost = score(alternative);
      if (better(cost, best!)) {
        graph = alternative;
        best = cost;
        if (!best[1]) break;
      }
    }
    if (best![1]) throw new NoRoute(`No clear local label position for: ${detached_nodes(graph).join(", ")}`);
  }
  delete graph.obstacles;
  return graph;
}

// Drop DFS return arcs only for ranking. Keep every arc in the drawing.
function rankBlocks(blocks: Block[]): void {
  const seen = new Set<Block>();
  const active = new Set<Block>();
  const order: Block[] = [];
  const stack: [Block, Iterator<Block>][] = [];
  function visit(a: Block): void {
    seen.add(a);
    active.add(a);
    stack.push([a, [...a.forward].sort(byRank).values()]);
  }
  for (const root of blocks.sort(byRank)) {
    if (seen.has(root)) continue;
    visit(root);
    while (stack.length) {
      const [a, children] = stack[stack.length - 1];
      const child = children.next();
      if (child.done) {
        stack.pop();
        active.delete(a);
        order.push(a);
      } else if (active.has(child.value)) a.forward.delete(child.value);
      else if (!seen.has(child.value)) visit(child.value);
    }
  }
  for (const a of order.reverse()) {
    for (const b of a.forward) b.rank = Math.max(b.rank, a.rank + 1);
  }
}

function _candidate(model: RowData, strategy: string, routing: string, style: string, variant: string): RowData {
  if (strategy !== "causal") throw new Error(strategy);
  const wide = variant.startsWith("wide");
  if (variant === "wide-outside") variant = "outside";
  const pitch = (style === "inscriptions" ? 94 : PITCH) + (wide ? 26 : 0);
  const keys = Object.keys(model.nodes).sort(compare);
  const nodes: Nodes = Object.create(null);
  const inputs: Links = Object.create(null), outputs: Links = Object.create(null);
  for (const k of keys) {
    inputs[k] = [];
    outputs[k] = [];
  }
  for (const {source, target} of model.edges) {
    inputs[target].push(source);
    outputs[source].push(target);
  }
  const spans: Record<string, number> = Object.create(null);
  for (const k of keys) {
    const n: RowData = nodes[k] = {...model.nodes[k]};
    if (n.kind === "place") n.w = n.h = 30;
    else {
      n.w = Math.max(32, 12 * Math.max(inputs[k].length, outputs[k].length));
      n.h = 5;
    }
    let chars = Math.max([...n.label].length, [...(n.guard ?? "")].length);
    if (style === "inscriptions" && n.type) chars = Math.max(chars, [...n.type].length + 2);
    spans[k] = n.w + (wide ? 2 : 1) * (7 * chars + 8);
  }
  const graph: RowData = {
    ...model, nodes, edges: model.edges.map((e: RowData) => ({...e})), version: 3, routing, style, strategy,
  };
  const grouped = new Set<string>(model.rows.flat());
  const owner: Record<string, Block> = Object.create(null);
  const blocks: Block[] = [];
  function addBlock(row: string[]): void {
    let rank = Infinity, width = -GAP;
    for (const k of row) {
      const n = nodes[k];
      if (row.length === 1 || n.kind === "transition") {
        const layer = n.rank - Number(Math.abs(n.rank % 2) !== Number(n.kind === "transition"));
        rank = Math.min(rank, layer);
      }
      width += spans[k] + GAP;
    }
    const block = new Block(row, rank, width);
    blocks.push(block);
    for (const k of row) owner[k] = block;
  }
  for (const row of model.rows) addBlock(row);
  for (const k of keys) if (!grouped.has(k)) addBlock([k]);
  for (const {source, target, kind} of graph.edges) {
    const a = owner[source], b = owner[target];
    if (a !== b && (kind === "consume" || kind === "produce")) a.forward.add(b);
  }
  rankBlocks(blocks);
  for (const k of keys) {
    if (nodes[k].kind === "place" && !grouped.has(k) && !inputs[k].length && outputs[k].length) {
      const first = Math.min(...outputs[k].map(t => owner[t].rank));
      owner[k].rank = Math.max(owner[k].rank, first - 1);
    }
  }
  if (routing === "auto") {
    let lowest = Infinity, highest = -Infinity;
    for (const {rank} of blocks) {
      lowest = Math.min(lowest, rank);
      highest = Math.max(highest, rank);
    }
    const shallowForward = highest - lowest <= 2 && graph.edges.every(
      ({source, target}: RowData) => owner[target].rank === owner[source].rank + 1,
    );
    graph.routing = shallowForward ? "bezier" : "ortho";
  }

  const offsets: Record<string, number> = Object.create(null);
  const levels = new Map<number, Block[]>();
  function addLevel(b: Block): void {
    const row = levels.get(b.rank);
    if (row) row.push(b);
    else levels.set(b.rank, [b]);
  }
  const bases: number[] = [];
  for (const b of blocks.sort(byKeys)) {
    addLevel(b);
    let x = -b.width / 2;
    const anchors: number[] = [];
    for (const k of b.keys) {
      offsets[k] = x + spans[k] / 2;
      x += spans[k] + GAP;
      const pin = nodes[k].pin;
      if (pin) {
        anchors.push(pin[0] - offsets[k]);
        b.pinY ??= pin[1];
        bases.push(pin[1] + b.rank * pitch);
      }
    }
    if (anchors.length) b.anchor = median(anchors);
  }
  const base = bases.length ? median(bases) : 0;

  // Long arcs get a vote and a narrow lane in each intervening row.
  const returns = new Set<Block>();
  for (const [i, {source, target}] of graph.edges.entries()) {
    let a = owner[source];
    const b = owner[target];
    if (a === b) continue;
    let offset = offsets[source];
    if (variant !== "direct") {
      const step = a.rank < b.rank ? 1 : -1;
      const outside = variant === "outside" && Math.abs(a.rank - b.rank) > 3;
      if (outside) {
        a.lane = b.lane = -step;
        if (step < 0) returns.add(a);
      }
      for (let r = a.rank + step; (b.rank - r) * step > 0; r += step) {
        const slot = new Block(["", String(i), String(r)], r, 8);
        if (outside) slot.lane = -step;
        addLevel(slot);
        a.neighbors.push([slot, -offset]);
        slot.neighbors.push([a, offset]);
        a = slot;
        offset = 0;
      }
    }
    a.neighbors.push([b, offsets[target] - offset]);
    b.neighbors.push([a, offset - offsets[target]]);
  }
  for (const row of levels.values()) {
    let x = -(row.reduce((sum, b) => sum + b.width + GAP, 0) - GAP) / 2;
    for (const b of row) {
      b.center = b.anchor ?? x + b.width / 2;
      x += b.width + GAP;
    }
  }
  const first = variant === "up" ? -1 : 1;
  const ranks = [...levels.keys()].sort((a, b) => first * (a - b));
  for (const direction of [first, -first, first, -first, first]) {
    for (const r of ranks) {
      const row = levels.get(r)!;
      for (const b of row) {
        const votes: number[] = [];
        for (const [other, delta] of b.neighbors) {
          if ((r - other.rank) * direction > 0) votes.push(other.center + delta);
        }
        b.target = b.anchor ?? (votes.length ? median(votes) : b.center);
      }
      row.sort((a, b) => a.lane - b.lane || a.target - b.target);
      _pack(row);
    }
    ranks.reverse();
  }
  for (const b of [...returns].sort(byRank)) {
    if (b.anchor !== undefined) continue;
    for (const k of b.keys) {
      for (const p of inputs[k]) {
        if (owner[p].rank < b.rank) b.center = Math.max(b.center, owner[p].center + offsets[p] + b.width / 2);
      }
    }
  }

  const occupied: [number, number, number][] = [];
  blocks.sort((a, b) => Number(a.anchor === undefined) - Number(b.anchor === undefined)
    || a.rank - b.rank || a.center - b.center || byKeys(a, b));
  for (const b of blocks) {
    const y = b.pinY ?? base - b.rank * pitch;
    let x = hundredths(b.center);
    if (b.anchor === undefined) {
      const forbidden: [number, number][] = [];
      for (const [low, high, cy] of occupied) {
        if (Math.abs(cy - y) < 54) forbidden.push([low - b.width / 2 - GAP, high + b.width / 2 + GAP]);
      }
      const blocked = (v: number) => forbidden.some(([lo, hi]) => lo < v && v < hi);
      if (blocked(x)) {
        let nearest = Infinity;
        for (const pair of forbidden) {
          for (const v of pair) {
            const diff = Math.abs(v - x) - Math.abs(nearest - x);
            if ((diff < 0 || (diff === 0 && v < nearest)) && !blocked(v)) nearest = v;
          }
        }
        x = nearest;
      }
    }
    for (const k of b.keys) {
      const n = nodes[k];
      n.x = n.pin?.[0] ?? hundredths(x + offsets[k]);
      n.y = n.pin?.[1] ?? y;
      const left = n.x - spans[k] / 2;
      occupied.push([left, left + spans[k], n.y]);
    }
  }
  for (const k of keys) {
    const n = nodes[k];
    if (n.kind !== "transition") continue;
    const adjacent = inputs[k].concat(outputs[k]).map(p => nodes[p]);
    const flow = adjacent.filter(p => !p.copy);
    if (adjacent.length && (flow.length ? flow : adjacent).every(p => p.y === n.y ||
      (n.pin && p.pin && Math.abs(p.x - n.x) > Math.abs(p.y - n.y)))) {
      [n.w, n.h] = [n.h, n.w];
      for (const key of keys) {
        const other = nodes[key];
        if (other === n || Math.abs(other.x - n.x) > (other.w + n.w) / 2) continue;
        const clearance = 2 * Math.abs(other.y - n.y) - other.h - 8;
        n.h = Math.min(n.h, Math.max(12, clearance));
      }
    }
  }
  if (variant !== "direct") _cross_axes(nodes, inputs, outputs, grouped);
  route(graph);
  if (graph.routing === "bezier") {
    // Keep room for names that fit beside the unsmoothed lanes.
    const probe: RowData = {
      ...graph, style: "minimal", nodes: Object.fromEntries(keys.map(k => [k, {...nodes[k]}])),
      edges: graph.edges.map((e: RowData) => ({...e, minimal: ""})),
    };
    place_labels(probe);
    const hidden = new Set(detached_nodes(probe));
    const pockets = keys.filter(k => !hidden.has(k)).map(k => probe.nodes[k].label_box);
    smooth({...graph, obstacles: pockets});
  }
  place_labels(graph);
  return graph;
}

// Split a dense choice across two axes instead of crossing every pair.
function _cross_axes(nodes: Nodes, inputs: Links, outputs: Links, grouped: Set<string>): void {
  const choices = new Map<string, {sources: string[]; sink: string; bars: string[]}>();
  const keys = Object.keys(nodes).sort(compare);
  for (const k of keys) {
    if (nodes[k].kind !== "transition" || outputs[k].length !== 1) continue;
    const sources = [...new Set(inputs[k])].sort(compare);
    if (sources.length < 3) continue;
    const sink = outputs[k][0];
    const key = JSON.stringify([sources, sink]);
    const choice = choices.get(key);
    if (choice) choice.bars.push(k);
    else choices.set(key, {sources, sink, bars: [k]});
  }
  for (const {sources, sink, bars} of choices.values()) {
    if (bars.length < 3 || sources.includes(sink)) continue;
    const members = new Set([...sources, ...bars, sink]);
    if ([...members].some(k => grouped.has(k) || nodes[k].pin)) continue;
    const x = median(bars.map(k => nodes[k].x));
    const y = median(bars.map(k => nodes[k].y)) + PITCH / 4;
    const places = sources.sort((a, b) => nodes[a].x - nodes[b].x);
    places.push(sink);
    const pitch = Math.max(0.75 * PITCH, Math.max(...bars.map(k => Math.max(nodes[k].w, nodes[k].h))) + 12);
    const positions = new Map<string, [number, number, number, number]>();
    for (const row of [places, bars]) {
      const split = Math.floor(row.length / 2);
      for (const [i, k] of row.entries()) {
        const slot = i - split + Number(i >= split);
        const n = nodes[k];
        positions.set(k, row === places ? [x + slot * 0.9 * PITCH, y, n.w, n.h]
          : [x, y - slot * pitch, 5, Math.max(n.w, n.h)]);
      }
    }
    const blocked = keys.some(k => {
      if (members.has(k)) return false;
      const n = nodes[k];
      for (const [cx, cy, w, h] of positions.values()) {
        if (Math.abs(cx - n.x) < (w + n.w) / 2 + 12 && Math.abs(cy - n.y) < (h + n.h) / 2 + 12) return true;
      }
      return false;
    });
    if (!blocked) {
      for (const [k, [cx, cy, w, h]] of positions) Object.assign(nodes[k], {x: cx, y: cy, w, h});
    }
  }
}
