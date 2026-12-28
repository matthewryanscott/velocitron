import {
  flowRanks,
  fusionCopy,
  fusionLayout,
  isFusionPlace,
  memberLabel,
  netRenderModel,
  type RenderModel,
} from "../render.js";
import type {Arc, ConsumeArc, ConsumePattern, Net, ProduceArc, Transition} from "../schema/types.js";
import {
  DEFAULT_VIEW,
  applyView,
  hasView,
  readDecorations,
  readFusionModes,
  resolvePositions,
} from "../view.js";
import {canonical, compare} from "./util.js";

type InputPattern = Omit<ConsumePattern, "mode" | "weight"> & Partial<Pick<ConsumePattern, "mode" | "weight">>;
type InputArc = (Omit<ConsumeArc, "consume"> & {readonly consume: InputPattern}) | ProduceArc;
export type NetDocument = Omit<Net, "arcs"> & {readonly arcs: readonly InputArc[]};
type Item = Record<string, any>;
type Point = readonly [number, number];

function _render_arc(arc: InputArc): Arc {
  if (!arc.consume) return arc;
  const {mode = "consume", weight = 1} = arc.consume;
  if (arc.consume.mode !== undefined && arc.consume.weight !== undefined) return arc as ConsumeArc;
  return {...arc, consume: {...arc.consume, mode, weight}};
}

function _render_net(raw: NetDocument): {net: Net; bindings: Map<string, string[]>} {
  const bindings = new Map<string, string[]>();
  let transitions: Transition[] | undefined;
  for (const [index, t] of raw.transitions.entries()) {
    if (!t.bindingNames) continue;
    const entries = Object.entries(t.bindingNames).sort(([a], [b]) => compare(a, b));
    let labels: Record<string, string> | undefined;
    for (const [key, place] of entries) {
      const pair = JSON.stringify([t.name, place]);
      const aliases = bindings.get(pair);
      if (aliases) {
        aliases.push(key);
        labels ??= {...t.bindingNames};
        delete labels[key];
      } else {
        bindings.set(pair, [key]);
      }
    }
    if (labels) {
      transitions ??= [...raw.transitions];
      transitions[index] = {...t, bindingNames: labels};
    }
  }
  const arcs = raw.arcs.every((arc): arc is Arc =>
    !arc.consume || (arc.consume.mode !== undefined && arc.consume.weight !== undefined)
  ) ? raw.arcs : raw.arcs.map(_render_arc);
  return {net: {...raw, transitions: transitions ?? raw.transitions, arcs}, bindings};
}

function _pins(model: RenderModel, view: string, facts: Item): Map<number, Point> {
  const resolved = resolvePositions(view, facts.positions);
  const pins = new Map<number, Point>();
  for (const [key, lines] of Object.entries(model.nodeLines)) {
    const point = resolved[key];
    if (point) for (const line of lines) pins.set(line, point);
  }
  for (const [pair, line] of model.copyLines) {
    const [place, transition] = pair.split("\0");
    const point = resolved[`place:${place}@transition:${transition}`];
    if (point) pins.set(line, point);
  }
  for (const p of model.besidePlacements) {
    if (pins.has(p.line)) continue;
    const a = resolved[p.anchor];
    const b = p.also === undefined ? undefined : resolved[p.also];
    if (a && b) {
      const f = (p.betweenIndex + 1) / (p.betweenCount + 1);
      pins.set(p.line, [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
    } else if (a) {
      pins.set(p.line, [a[0] + p.slots * p.gap, a[1]]);
    } else if (b && p.alsoSlots !== undefined && p.alsoGap !== undefined) {
      pins.set(p.line, [b[0] + p.alsoSlots * p.alsoGap, b[1]]);
    }
  }
  return pins;
}

function _inscription(arc: Arc, aliases: readonly string[]): string {
  if (arc.consume) {
    const pattern = arc.consume;
    let text = pattern.type;
    if (pattern.weight !== 1) text = `×${pattern.weight} ${text}`;
    if (aliases.length) text = `${aliases.join(", ")}: ${text}`;
    if (pattern.predicate) text += ` [${pattern.predicate.cel || pattern.predicate.handler}]`;
    if (pattern.correlate) text += ` [${pattern.correlate.cel}]`;
    return text;
  }
  const template = arc.produce;
  let text = template.type;
  if (template.cel) text += ` ← ${template.cel}`;
  else if (template.data && Object.keys(template.data).length) text += ` ${canonical(template.data)}`;
  return text;
}

export function build_model(raw: NetDocument, view?: string): Item {
  const {net, bindings} = _render_net(raw);
  const payload = (raw.annotations?.["petrinet.dsl/v1"] ?? {}) as {
    arcHandles?: Record<string, {index: number}>;
    views?: Record<string, Item>;
  };
  if (view === undefined && hasView(raw, DEFAULT_VIEW)) view = DEFAULT_VIEW;
  const decorations = readDecorations(raw);
  const model = netRenderModel(net, {
    includeMarking: false,
    style: {detail: "structure", quietColors: decorations.quietColors, shownFields: decorations.shownFields},
    decorations,
    fusionModes: view === undefined ? {} : readFusionModes(raw, view),
  });
  let pins: Map<number, Point> | undefined;
  if (view !== undefined) {
    applyView(model, raw, view);
    pins = _pins(model, view, payload.views![view]);
  }

  const copied = new Set<string>();
  for (const pair of model.copyLines.keys()) copied.add(pair.split("\0")[0]);
  const layout = fusionLayout(net, copied, decorations);
  const ranks = flowRanks(net);
  const places = new Map(net.places.map((p) => [p.name, p]));
  const transitions = new Map(net.transitions.map((t) => [t.name, t]));
  const placeIds = new Map<string, string>();
  const conflicts = [...places.keys()].filter((name) => transitions.has(name) && !copied.has(name));
  if (conflicts.length) {
    const used = new Set([...places.keys(), ...transitions.keys(), ...layout.copies.values()]);
    for (const name of conflicts.sort(compare)) {
      let candidate = `place:${name}`;
      while (used.has(candidate)) candidate = `place:${candidate}`;
      placeIds.set(name, candidate);
      used.add(candidate);
    }
  }
  const details = new Map<string, Item>();
  for (const t of raw.transitions) details.set(`transition:${t.name}`, t);
  for (const p of raw.places) {
    const initialMarking = raw.initialMarking && Object.hasOwn(raw.initialMarking, p.name)
      ? raw.initialMarking[p.name] : [];
    details.set(`place:${p.name}`, {...p, accepts: [...p.accepts].sort(compare), initialMarking});
  }
  const nodes: Record<string, Item> = Object.create(null);
  function add(id: string, kind: string, name: string, line: number, transition?: Transition): void {
    if (Object.hasOwn(nodes, id)) throw new Error(`Duplicate drawing ID: '${id}'`);
    const place = kind === "place";
    const detail = details.get(`${kind}:${name}`)!;
    const node: Item = {
      kind,
      label: place ? memberLabel(name, transition) : name,
      type: place ? detail.accepts.join(" | ") : "",
      guard: place ? "" : detail.guard || "",
      detail,
      tokens: place ? detail.initialMarking.length : 0,
      copy: transition !== undefined,
      fusion: place && isFusionPlace(places.get(name)!),
      rank: ranks.get(`${kind}\0${name}`),
    };
    const pin = pins?.get(line);
    if (pin) node.pin = pin;
    nodes[id] = node;
  }
  for (const [key, lines] of Object.entries(model.nodeLines)) {
    const split = key.indexOf(":");
    const kind = key.slice(0, split), name = key.slice(split + 1);
    if (kind === "place" && copied.has(name)) continue;
    const id = kind === "place" ? placeIds.get(name) ?? name : name;
    add(id, kind, name, lines[0]);
  }
  const drawn = new Set<number>();
  for (const [pair, line] of model.copyLines) {
    if (drawn.has(line)) continue;
    const [place, transition] = pair.split("\0");
    add(layout.copies.get(pair)!, "place", place, line, transitions.get(transition));
    drawn.add(line);
  }

  const handles = new Map<number, string>();
  for (const [key, value] of Object.entries(payload.arcHandles ?? {})) handles.set(value.index, key);
  const colors = new Map<string, Set<string>>();
  for (const arc of net.arcs) {
    const key = arc.consume ? JSON.stringify([arc.to.transition, "in"]) : JSON.stringify([arc.from.transition, "out"]);
    const color = (arc.consume ?? arc.produce).type;
    const set = colors.get(key);
    if (set) set.add(color);
    else colors.set(key, new Set([color]));
  }

  const edges: Item[] = [];
  for (const [index, arc] of net.arcs.entries()) {
    let detail: Item = raw.arcs[index];
    if (handles.has(index)) detail = {...detail, handle: handles.get(index)};
    let aliases: string[] = [];
    let source: string, target: string, place: string, distinct: boolean;
    const kind = arc.consume?.mode ?? "produce";
    if (arc.consume) {
      place = arc.from.place;
      target = arc.to.transition;
      source = fusionCopy(layout, place, target) ?? placeIds.get(place) ?? place;
      distinct = colors.get(JSON.stringify([target, "in"]))!.size > 1;
      if (kind !== "inhibit") {
        aliases = bindings.get(JSON.stringify([target, place])) ?? [];
        if (aliases.length) detail = {...detail, bindings: aliases};
      }
    } else {
      source = arc.from.transition;
      place = arc.to.place;
      target = fusionCopy(layout, place, source) ?? placeIds.get(place) ?? place;
      distinct = colors.get(JSON.stringify([source, "out"]))!.size > 1;
    }
    const inscription = _inscription(arc, aliases);
    const color = (arc.consume ?? arc.produce).type;
    distinct ||= places.get(place)!.accepts.length > 1 || inscription !== color;
    edges.push({source, target, kind, weight: arc.consume?.weight ?? 1, inscription, minimal: distinct ? inscription : "", detail});
  }
  edges.sort((a, b) => compare(a.source, b.source) || compare(a.target, b.target));
  for (let start = 0; start < edges.length;) {
    let end = start + 1;
    const first = edges[start];
    while (end < edges.length && edges[end].source === first.source && edges[end].target === first.target) end++;
    if (end > start + 1) {
      const group = edges.slice(start, end).map((edge) => ({edge, key: canonical(edge.detail)}));
      group.sort((a, b) => compare(a.key, b.key));
      for (let i = 0; i < group.length; i++) edges[start + i] = group[i].edge;
    }
    start = end;
  }

  const rows = layout.rows;
  const column = new Map<string, number>();
  for (const row of rows) row.forEach((node, i) => column.set(node, i));
  const sides: string[][] = [], inferred: string[][] = [];
  for (const [pair, copy] of [...layout.copies].sort(([a], [b]) => compare(a, b))) {
    if (!column.has(copy)) continue;
    const [place, transition] = pair.split("\0");
    const side = decorations.nodes[`place:${place}`].besideSide;
    if (side != null) sides.push([copy, transition, side]);
    else inferred.push([copy, transition, column.get(copy)! < column.get(transition)! ? "left" : "right"]);
  }
  return {name: net.name, nodes, edges, rows, sides, inferred};
}
