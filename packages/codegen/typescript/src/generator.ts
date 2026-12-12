import type {Net, ProduceTemplate} from "@velocitron/engine";

import {netSha256, SYNTH_HANDLER} from "./hash.js";

export interface GeneratedModule {
  readonly text: string;
  readonly fileName: string;
  readonly sha256: string;
}

export class CodegenError extends Error {
  constructor(source: string, errors: readonly string[]) {
    super(errors.map((error) => `${source}: ${error}`).join("\n"));
    this.name = "CodegenError";
  }
}

type PlaceColors = Map<string, Set<string>>;

interface TransitionLayout {
  readonly input: PlaceColors;
  readonly output: PlaceColors;
  readonly consumed: Map<string, number>;
  readonly openOutputs: ProduceTemplate[];
  readonly requiredDestinations: Set<string>;
}

function addColor(groups: Map<string, Set<string>>, key: string, color: string): void {
  const colors = groups.get(key);
  if (colors === undefined) groups.set(key, new Set([color]));
  else colors.add(color);
}

function union(values: Iterable<string | number | boolean>): string {
  return Array.from(values, (value) => JSON.stringify(value)).join(" | ") || "never";
}

function placeMap(places: PlaceColors, required?: Set<string>): string {
  if (places.size === 0) return "Readonly<Record<string, never>>";
  return [
    "{",
    ...Array.from(places, ([place, colors]) => {
      const optional = required !== undefined && !required.has(place) ? "?" : "";
      return `  readonly ${JSON.stringify(place)}${optional}: readonly Token<${union(colors)}>[];`;
    }),
    "}",
  ].join("\n");
}

function typeStem(name: string): string {
  const stem = name.replace(/[^a-zA-Z0-9]+/g, " ").replace(/(?:^| )([a-zA-Z0-9])/g,
    (_, first: string) => first.toUpperCase()).trim();
  if (stem === "") return "Transition";
  return /^\d/.test(stem) ? `_${stem}` : stem;
}

function portableFileStem(name: string): string {
  let stem = name.replace(/[\x00-\x1f\x7f<>:"\/\\|?*%]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(stem)) {
    stem = `%${stem.charCodeAt(0).toString(16).toUpperCase()}${stem.slice(1)}`;
  }
  return stem;
}

function handlerSection(name: string, signatures: Map<string, string>): string[] {
  if (signatures.size === 0) return [`  readonly ${name}?: Readonly<Record<never, never>>;`];
  return [
    `  readonly ${name}: {`,
    ...Array.from(signatures, ([key, signature]) => `    readonly ${JSON.stringify(key)}: ${signature};`),
    "  };",
  ];
}

function refSection(name: string, refs: Iterable<readonly [string, string]>): string[] {
  return [
    `  ${name}: {`,
    ...Array.from(refs, ([key, ref]) => {
      const quoted = JSON.stringify(key);
      return `    ${key === "__proto__" ? `[${quoted}]` : quoted}: ${JSON.stringify(ref)},`;
    }),
    "  },",
  ];
}

/** Emit a synchronous handler contract from a parsed leaf net. */
export function generateModule(net: Net, {source}: {source: string}): GeneratedModule {
  const layouts = new Map(net.transitions.map(({name}): [string, TransitionLayout] => [name, {
    input: new Map(), output: new Map(), consumed: new Map(),
    openOutputs: [], requiredDestinations: new Set(),
  }]));
  const predicateColors = new Map<string, Set<string>>();
  for (const arc of net.arcs) {
    if (arc.consume !== undefined) {
      const {type, mode, weight, predicate} = arc.consume;
      if (predicate?.handler !== undefined) addColor(predicateColors, predicate.handler, type);
      const {input, consumed} = layouts.get(arc.to.transition)!;
      if (mode !== "inhibit") addColor(input, arc.from.place, type);
      if (mode === "consume") consumed.set(type, (consumed.get(type) ?? 0) + weight);
    } else if (arc.produce !== undefined) {
      const {output, openOutputs, requiredDestinations} = layouts.get(arc.from.transition)!;
      const {destination, type, data, cel} = arc.produce;
      addColor(output, destination, type);
      if (data === undefined && cel === undefined) {
        openOutputs.push(arc.produce);
        requiredDestinations.add(destination);
      }
    }
  }

  const fireRefs = new Map<string, string>();
  const guardRefs = new Map<string, string>();
  const handlerless: string[] = [];
  const fire = new Map<string, string>();
  const guard = new Map<string, string>();
  const stems = new Map<string, number>();
  const aliases: string[] = [];
  const typeNames = new Set([
    "Contract", "ExactHandlers", "Handlers", "PlaceName", "Readonly", "ReadonlyJsonObject",
    "Record", "Token", "TokenColor", "TransitionName",
  ]);
  const errors: string[] = [];
  for (const {name, handler, guard: guardRef} of net.transitions) {
    const {input, output, consumed, openOutputs, requiredDestinations} = layouts.get(name)!;
    const stem = typeStem(name);
    const count = (stems.get(stem) ?? 0) + 1;
    stems.set(stem, count);
    const prefix = count === 1 ? stem : `${stem}_${count}`;
    const inType = `${prefix}In`;
    const outType = `${prefix}Out`;
    typeNames.add(inType).add(outType);
    aliases.push(`export type ${inType} = ${placeMap(input)};`,
      `export type ${outType} = ${placeMap(output, requiredDestinations)};`, "");
    if (handler === undefined) {
      handlerless.push(name);
      for (const {type, destination} of openOutputs) {
        const count = consumed.get(type) ?? 0;
        if (count !== 1) {
          errors.push(`SC303: [${name}] -${type}-> (${destination}) needs exactly one consumed ${type} token to carry. Found ${count}. Add output data, a data cel, or a handler.`);
        }
      }
    } else {
      if (handler.startsWith(SYNTH_HANDLER)) {
        errors.push(`Handler ref ${JSON.stringify(handler)} for [${name}] uses the reserved ${JSON.stringify(SYNTH_HANDLER)} prefix.`);
      }
      const owner = fireRefs.get(handler);
      if (owner === undefined) fireRefs.set(handler, name);
      else errors.push(`Handler ref ${JSON.stringify(handler)} is shared by [${owner}] and [${name}].`);
      fire.set(name, `(input: ${inType}) => ${outType}`);
    }
    if (guardRef !== undefined) {
      guardRefs.set(name, guardRef);
      guard.set(name, `(input: ${inType}) => boolean`);
    }
  }
  if (errors.length > 0) throw new CodegenError(source, errors);

  const sha256 = netSha256(net);
  const colors = new Set(net.places.flatMap(({accepts}) => accepts));
  const predicates = new Map(Array.from(predicateColors, ([ref, colors]) =>
    [ref, `(token: Token<${union(colors)}>) => boolean`] as const));
  const domainAliases = Object.entries(net.domains ?? {}).map(([path, values]) => {
    const stem = typeStem(path);
    let name = stem;
    for (let suffix = 2; typeNames.has(name); suffix++) name = `${stem}_${suffix}`;
    typeNames.add(name);
    return `export type ${name} = ${union(values)};`;
  });
  const text = [
    "// Velocitron net contract.",
    `import type {ReadonlyJsonObject} from ${JSON.stringify("@velocitron/engine")};`,
    `import type {Contract, ExactHandlers} from ${JSON.stringify("@velocitron/netbase")};`,
    "",
    `export const NET_NAME = ${JSON.stringify(net.name)};`,
    `export const SOURCE = ${JSON.stringify(source.replace(/\\/g, "/"))};`,
    `export const SOURCE_SHA256 = ${JSON.stringify(sha256)};`,
    "",
    `export type PlaceName = ${union(net.places.map(({name}) => name))};`,
    `export type TransitionName = ${union(net.transitions.map(({name}) => name))};`,
    `export type TokenColor = ${union(colors)};`,
    "export type Token<Color extends TokenColor = TokenColor> = {",
    "  readonly type: Color;",
    "  readonly data: ReadonlyJsonObject;",
    "};",
    "",
    ...domainAliases,
    ...(domainAliases.length === 0 ? [] : [""]),
    ...aliases,
    "export interface Handlers {",
    ...handlerSection("fire", fire),
    ...handlerSection("guard", guard),
    ...handlerSection("predicate", predicates),
    "}",
    "",
    "export const contract: Contract<Handlers> = {",
    "  sourceSha256: SOURCE_SHA256,",
    ...refSection("fireRefs", Array.from(fireRefs, ([ref, transition]) => [transition, ref] as const)),
    ...refSection("guardRefs", guardRefs),
    ...refSection("predicateRefs", Array.from(predicates.keys(), (ref) => [ref, ref] as const)),
    `  handlerlessTransitions: ${JSON.stringify(handlerless)},`,
    "};",
    "",
    "export function defineHandlers<const H extends Handlers>(handlers: H & ExactHandlers<Handlers, H>): H {",
    "  return handlers;",
    "}",
    "",
  ].join("\n");
  return {text, fileName: `${portableFileStem(net.name)}.net.ts`, sha256};
}
