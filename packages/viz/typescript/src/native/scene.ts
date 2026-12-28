import type {JsonValue, Marking, ReadonlyJsonObject} from "../schema/types.js";
import type {NetDocument} from "./model.js";
import {decorated_edges} from "./crossings.js";
import {bounds} from "./measure.js";
import {build_model} from "./model.js";
import {layout as place} from "./placement.js";
import {canonical, compare} from "./util.js";

type ResolvedRouting = "rounded-ortho" | "bezier";

export interface LayoutOptions {
  view?: string;
  routing?: ResolvedRouting | "auto";
  crossings?: "gap" | "plain" | "hop";
  style?: "minimal" | "inscriptions" | "callout";
  legend?: boolean;
  fontFamily?: string;
}

type Point = [number, number];
type Box = [number, number, number, number];
export type Command = ["M" | "L", ...Point] | ["C", ...Point, ...Point, ...Point];
export interface Label {
  kind: "name" | "type" | "guard" | "callout" | "inscription";
  box: Box;
  lines: {text: string; x: number; y: number; width: number}[];
  leader?: [Point, Point];
}
interface Node {
  id: string;
  detail: ReadonlyJsonObject;
  label: Label;
  tags: (Label & {kind: "type" | "guard" | "callout"})[];
}
interface Place extends Node {
  center: Point;
  radius: number;
  tokens: number;
  copy: boolean;
  fusion: boolean;
}
interface Transition extends Node {
  box: Box;
  orientation: "horizontal" | "vertical";
  ports: {arc: number; point: Point}[];
}
interface Arc {
  source: string;
  target: string;
  kind: "consume" | "produce" | "read" | "inhibit";
  weight: number;
  inscription: string;
  detail: ReadonlyJsonObject;
  commands: Command[];
  bridges: Command[];
  gaps: Box[];
  label?: Label;
  arrow: {kind: "circle"; center: Point; radius: number} | {kind: "polygon"; points: Point[]};
}
export interface LegendItem {
  kind: Arc["kind"] | "place" | "transition" | "copy" | "fusion" | "token" | "count";
  glyph: Box;
  label: Label["lines"][number];
}
export interface LayoutScene {
  version: 1;
  name: string;
  viewBox: Box;
  options: Required<Pick<LayoutOptions, "crossings" | "style">> & Pick<LayoutOptions, "fontFamily"> & {
    routing: ResolvedRouting;
  };
  places: Place[];
  transitions: Transition[];
  arcs: Arc[];
  legend?: {box: Box; items: LegendItem[]};
}

export function sceneJson(scene: LayoutScene): string {
  return canonical(scene as unknown as JsonValue);
}

function markedPlace(place: Place, marking: Marking): Place {
  const name = place.detail.name as string;
  const tokens = Object.hasOwn(marking, name) ? marking[name]! : [];
  const detail = {...place.detail, initialMarking: tokens.map(({type, data}) => ({type, data}))};
  const tags = place.tags.map(tag => {
    if (tag.kind !== "callout" || !tag.lines.length) return tag;
    const types = [...new Set(tokens.map(token => token.type))].sort(compare);
    const line = tag.lines[0]!;
    const count = `• ×${tokens.length}`;
    const full = types.length ? `${count} ${types.join(" | ")}` : count;
    // Keep the count if the type list would need less than six-point text.
    const text = 3.6 * [...full].length <= line.width ? full : count;
    return {...tag, lines: tag.lines.map((slot, i) => ({...slot, text: i === 0 ? text : ""}))};
  });
  return {...place, detail, tokens: tokens.length, tags};
}

/** Return a new frame with a complete marking. Unchanged geometry is shared. */
export function withMarking(scene: LayoutScene, marking: Marking): LayoutScene {
  return {...scene, places: scene.places.map(p => markedPlace(p, marking))};
}

const q = (value: number): number => Math.floor(value * 1000 + 0.5) / 1000;
const point = (p: number[]): Point => [q(p[0]), q(-p[1])];
const box = (b: number[]): Box => [q(b[0]), q(-b[3]), q(b[2] - b[0]), q(b[3] - b[1])];

function label(text: string, b: number[], kind: Label["kind"]): Label {
  const [left, bottom, right, top] = b;
  const lines = text.split("\n");
  const x = q((left + right) / 2), y = -(bottom + top) / 2 - 8 * (lines.length - 1);
  const advance = kind === "name" ? 6.6 : 6;
  const width = right - left - (kind === "callout" ? 16 : 4);
  return {kind, box: box(b), lines: lines.flatMap((line, i) => line ? [{
    text: line, x, y: q(y + 16 * i + 3.7), width: q(Math.min(advance * [...line].length, width)),
  }] : [])};
}

function commands(path: Command[]): Command[] {
  return path.map(([op, ...coords]) => [op, ...coords.map((v, i) => q(i % 2 ? -v : v))] as Command);
}

function arrow(path: Command[], kind: string): Arc["arrow"] {
  const last = path.at(-1)!;
  const [x,y] = last.slice(-2) as Point;
  const [u,v] = (last[0] === "C" ? last.slice(-4, -2) : path.at(-2)!.slice(-2)) as Point;
  const length = Math.hypot(u - x, v - y), dx = (u - x) / length, dy = (v - y) / length;
  const offset = (a: number, b: number) => point([x + a * dx - b * dy, y + a * dy + b * dx]);
  if (kind === "inhibit") return {kind: "circle", center: offset(4, 0), radius: 3.5};
  return {kind: "polygon", points: [offset(0, 0), offset(9, 4), offset(7, 0), offset(9, -4)]};
}

function addLegend(scene: LayoutScene): void {
  const present = new Set<LegendItem["kind"]>();
  for (const arc of scene.arcs) present.add(arc.kind);
  if (scene.transitions.length) present.add("transition");
  let fusionLabel = "Fusion copy";
  for (const place of scene.places) {
    if (place.fusion) {
      present.add("fusion");
      if (!place.copy) fusionLabel = "Fusion place";
    } else {
      present.add(place.copy ? "copy" : "place");
    }
    if (place.tokens > 0) present.add(place.tokens > 3 ? "count" : "token");
  }
  if (!present.size) return;

  const labels: [LegendItem["kind"], string][] = [
    ["place", "Place"], ["transition", "Transition"], ["consume", "Consume"],
    ["produce", "Produce"], ["read", "Read"], ["inhibit", "Inhibitor"],
    ["copy", "Plain copy"], ["fusion", fusionLabel], ["token", "Token"],
    ["count", "Token count"],
  ];
  const entries = labels.filter(([kind]) => present.has(kind))
    .map(([kind, text]) => ({kind, text, width: 6 * text.length}));
  const [left, top, width, height] = scene.viewBox;
  const center = left + width / 2, y = q(top + height + 8);
  const glyphWidth = 24, labelGap = 4, itemGap = 16;
  const stride = glyphWidth + labelGap + itemGap;
  const widest = stride + entries.reduce((max, entry) => Math.max(max, entry.width), 0);
  const columns = Math.max(3, Math.floor((width - 16) / widest));
  const rowCount = Math.ceil(entries.length / columns);
  const items: LegendItem[] = [];
  let legendWidth = 0;
  for (let row = 0; row < rowCount; row++) {
    const start = items.length;
    const count = Math.ceil((entries.length - start) / (rowCount - row));
    const group = entries.slice(start, start + count);
    const rowWidth = group.reduce((sum, entry) => sum + entry.width, count * stride);
    legendWidth = Math.max(legendWidth, rowWidth);
    let x = q(center - rowWidth / 2 + itemGap / 2);
    const rowY = q(y + 8 + row * 24);
    for (const {kind, text, width: w} of group) {
      items.push({
        kind, glyph: [x, rowY, glyphWidth, 16],
        label: {text, x: q(x + glyphWidth + labelGap + w / 2), y: q(rowY + 8 + 3.7), width: w},
      });
      x = q(x + stride + w);
    }
  }
  const legendHeight = rowCount * 24 + 8;
  scene.legend = {box: [q(center - legendWidth / 2), y, legendWidth, legendHeight], items};
  const newWidth = Math.max(width, legendWidth + 16);
  scene.viewBox = [q(left - (newWidth - width) / 2), top, newWidth, q(height + legendHeight + 16)];
}

/** Lay out a validated net document in points, with positive y down. */
export function layout(raw: NetDocument, options: LayoutOptions = {}): LayoutScene {
  const {view, routing = "auto", crossings = "gap", style = "minimal"} = options;
  if (!["rounded-ortho", "bezier", "auto"].includes(routing)) throw new Error(`Unknown routing: ${routing}`);
  if (!["gap", "plain", "hop"].includes(crossings)) throw new Error(`Unknown crossings: ${crossings}`);
  if (!["minimal", "inscriptions", "callout"].includes(style)) throw new Error(`Unknown style: ${style}`);
  const graph = place(build_model(raw, view), "causal", routing === "rounded-ortho" ? "ortho" : routing, style);
  const [left, bottom, right, top] = bounds(graph);
  const scene: LayoutScene = {
    version: 1, name: graph.name, viewBox: box([left - 8, bottom - 8, right + 8, top + 8]),
    options: {routing: graph.routing === "ortho" ? "rounded-ortho" : "bezier", crossings, style},
    places: [], transitions: [], arcs: [],
  };
  const ports = new Map<string, Transition["ports"]>();
  for (const id of Object.keys(graph.nodes).sort(compare)) {
    const n = graph.nodes[id], {x,y,w,h} = n;
    const tags: Node["tags"] = [];
    for (const item of n.extras ?? []) {
      const tag = label(item.text, item.box, item.kind);
      if (item.leader) tag.leader = [point(item.leader[0]), point(item.leader[1])];
      tags.push({...tag, kind: item.kind});
    }
    const node = {id, detail: n.detail, label: label(n.label, n.label_box, "name"), tags};
    if (n.kind === "place") {
      scene.places.push({...node, center: point([x,y]), radius: q(w/2), tokens: n.tokens, copy: n.copy, fusion: n.fusion});
    } else {
      const attached: Transition["ports"] = [];
      ports.set(id, attached);
      scene.transitions.push({...node, box: box([x-w/2, y-h/2, x+w/2, y+h/2]), orientation: w < h ? "vertical" : "horizontal", ports: attached});
    }
  }
  for (const [i,e] of decorated_edges(graph, crossings).entries()) {
    const {commands: path, source, target, kind, weight, inscription, detail} = e;
    const [bar, endpoint] = ports.has(source) ? [source, path[0]] : [target, path.at(-1)];
    ports.get(bar)!.push({arc: i, point: point(endpoint.slice(-2))});
    const arc: Arc = {source, target, kind, weight, inscription, detail, commands: commands(path),
      bridges: commands(e.bridges), gaps: e.gaps.map(box), arrow: arrow(path, kind)};
    if (e.label_box) arc.label = label(e.label, e.label_box, "inscription");
    scene.arcs.push(arc);
  }
  if (options.fontFamily !== undefined) scene.options.fontFamily = options.fontFamily;
  if (options.legend) addLegend(scene);
  return scene;
}
