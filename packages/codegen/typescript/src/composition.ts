import type {Net} from "@velocitron/engine";
import {mergeComposition, portFusionMap, type CompositionDocument} from "@velocitron/merge";

import {
  actorExcludes,
  CodegenError,
  generateModule,
  literalKey,
  portableFileStem,
  refSection,
  type GeneratedModule,
} from "./generator.js";
import {netSha256} from "./hash.js";

export interface LoadedLeaf {
  readonly source: string;
  readonly net: Net;
}

export interface LoadedComposition {
  readonly source: string;
  readonly composition: {
    readonly document: CompositionDocument;
    readonly parsedNets: ReadonlyMap<string, Net>;
  };
  readonly members: ReadonlyMap<string, LoadedLeaf | LoadedComposition>;
}

export interface GeneratedSourceModule extends GeneratedModule {
  readonly source: string;
}

export interface GeneratedComposition {
  readonly root: GeneratedSourceModule;
  readonly modules: readonly GeneratedSourceModule[];
}

type ModuleLocation = Pick<GeneratedSourceModule, "source" | "fileName">;

export interface GenerateCompositionOptions {
  readonly actor?: string;
  readonly moduleSpecifier?: (from: ModuleLocation, to: ModuleLocation) => string;
}

interface MemberSurface {
  readonly fireRefs: Map<string, string>;
  readonly guardRefs: Map<string, string>;
  readonly predicateRefs: Map<string, string>;
  readonly handlerlessTransitions: string[];
  readonly excludedTransitions: string[];
  readonly inputArcs: Map<string, (readonly [place: string, weight: number])[]>;
  readonly outputRoutes: Map<string, Map<string, Set<string>>>;
}

function memberSurface(
  net: Net,
  alias: string,
  refined: ReadonlySet<string>,
  hasLocalFusion: boolean,
  actor?: string,
): MemberSurface {
  const fireRefs = new Map<string, string>();
  const guardRefs = new Map<string, string>();
  const predicateRefs = new Map<string, string>();
  const handlerlessTransitions: string[] = [];
  const excludedTransitions: string[] = [];
  const inputArcs = new Map<string, (readonly [string, number])[]>();
  const outputRoutes = new Map<string, Map<string, Set<string>>>();
  const active = new Set<string>();
  for (const transition of net.transitions) {
    const {name, handler, guard} = transition;
    if (refined.has(`${alias}.${name}`)) continue;
    if (actorExcludes(net, transition, actor)) {
      excludedTransitions.push(name);
      continue;
    }
    active.add(name);
    if (handler === undefined) handlerlessTransitions.push(name);
    else {
      fireRefs.set(name, handler);
      if (hasLocalFusion) outputRoutes.set(name, new Map());
    }
    if (guard !== undefined) guardRefs.set(name, guard);
    if (handler !== undefined || guard !== undefined) inputArcs.set(name, []);
  }
  for (const arc of net.arcs) {
    if (arc.consume !== undefined) {
      if (!active.has(arc.to.transition)) continue;
      const {predicate, mode, weight} = arc.consume;
      if (predicate?.handler !== undefined) predicateRefs.set(predicate.handler, predicate.handler);
      if (mode !== "inhibit") inputArcs.get(arc.to.transition)?.push([arc.from.place, weight]);
    } else {
      const routes = outputRoutes.get(arc.from.transition);
      if (routes === undefined) continue;
      const {destination, type} = arc.produce;
      const colors = routes.get(destination);
      if (colors === undefined) routes.set(destination, new Set([type]));
      else colors.add(type);
    }
  }
  return {fireRefs, guardRefs, predicateRefs, handlerlessTransitions, excludedTransitions, inputArcs, outputRoutes};
}

function handlerSection(section: string, refs: ReadonlyMap<string, string>, memberType: string | undefined): string {
  if (refs.size === 0) return `    readonly ${section}?: never;`;
  const keys = Array.from(refs.keys(), (key) => JSON.stringify(key)).join(" | ");
  return `    readonly ${section}: Pick<NonNullable<${memberType}["${section}"]>, ${keys}>;`;
}

function rejectSharedFireRefs(source: string, nets: ReadonlyMap<string, Net>): void {
  const owners = new Map<string, string>();
  const errors: string[] = [];
  for (const [alias, net] of nets) {
    for (const {name, handler} of net.transitions) {
      if (handler === undefined) continue;
      const qualified = `${alias}.${name}`;
      const owner = owners.get(handler);
      if (owner === undefined) owners.set(handler, qualified);
      else errors.push(`Handler ref ${JSON.stringify(handler)} is shared by [${owner}] and [${qualified}].`);
    }
  }
  if (errors.length > 0) throw new CodegenError(source, errors);
}

function emitComposition(
  {source, composition: {document, parsedNets}}: LoadedComposition,
  leaves: ReadonlyMap<string, GeneratedSourceModule>,
  {actor, moduleSpecifier}: GenerateCompositionOptions,
): GeneratedSourceModule {
  const merged = mergeComposition(document, parsedNets);
  // The merge takes normalized nets, so parseNet's closing check does not change the digest.
  const sha256 = netSha256(merged);
  const fileName = `${portableFileStem(merged.name)}.net.ts`;
  const location = {source, fileName};
  const fused = portFusionMap(parsedNets, document.wires, document.shares);
  const refined = new Set(document.refinements?.map(({net, transition}) => `${net}.${transition}`));
  const imports = new Map<GeneratedSourceModule, string>();
  const handlerTypes: string[] = [];
  const members: string[] = [];
  for (const [alias, net] of parsedNets) {
    const places = new Map<string, string>();
    const fusedNames = new Set<string>();
    let hasLocalFusion = false;
    for (const {name} of net.places) {
      const qualified = `${alias}.${name}`;
      const mergedName = fused.get(qualified);
      places.set(name, mergedName ?? qualified);
      if (mergedName === undefined || hasLocalFusion) continue;
      hasLocalFusion = fusedNames.has(mergedName);
      fusedNames.add(mergedName);
    }
    const {fireRefs, guardRefs, predicateRefs, handlerlessTransitions, excludedTransitions, inputArcs, outputRoutes} =
      memberSurface(net, alias, refined, hasLocalFusion, actor);
    const needsHandlers = fireRefs.size + guardRefs.size + predicateRefs.size !== 0;
    let memberType: string | undefined;
    if (needsHandlers) {
      const leaf = leaves.get(alias)!;
      memberType = imports.get(leaf);
      if (memberType === undefined) {
        memberType = `Member${imports.size + 1}`;
        imports.set(leaf, memberType);
      }
    }
    handlerTypes.push(
      `  readonly ${JSON.stringify(alias)}${needsHandlers ? "" : "?"}: {`,
      handlerSection("fire", fireRefs, memberType),
      handlerSection("guard", guardRefs, memberType),
      handlerSection("predicate", predicateRefs, memberType),
      "  };",
    );
    members.push(
      `    ${literalKey(alias)}: {`,
      ...refSection("fireRefs", fireRefs, "      "),
      ...refSection("guardRefs", guardRefs, "      "),
      ...refSection("predicateRefs", predicateRefs, "      "),
      `      handlerlessTransitions: ${JSON.stringify(handlerlessTransitions)},`,
      ...(actor === undefined ? [] : [`      excludedTransitions: ${JSON.stringify(excludedTransitions)},`]),
      ...refSection("places", places, "      "),
      ...(inputArcs.size === 0 ? [] : [
        "      inputArcs: {",
        ...Array.from(inputArcs, ([name, arcs]) => `        ${literalKey(name)}: ${JSON.stringify(arcs)},`),
        "      },",
      ]),
      ...(outputRoutes.size === 0 ? [] : [
        "      outputRoutes: {",
        ...Array.from(outputRoutes, ([name, routes]) => [
          `        ${literalKey(name)}: {`,
          ...Array.from(routes, ([destination, colors]) =>
            `          ${literalKey(destination)}: ${JSON.stringify([...colors])},`),
          "        },",
        ]).flat(),
      ]),
      "    },",
    );
  }

  const text = [
    "// Velocitron composition contract.",
    'import type {CompositionContract, ExactCompositionHandlers} from "@velocitron/netbase";',
    ...Array.from(imports, ([leaf, name]) => {
      const specifier = moduleSpecifier === undefined ? `./${leaf.fileName}` : moduleSpecifier(location, leaf);
      const statement = `import type {Handlers as ${name}} from ${JSON.stringify(specifier)};`;
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) return statement;
      const encoded = specifier.split("/").map(encodeURIComponent).join("/");
      if (encoded === specifier) return statement;
      // Deno resolves file URLs. TypeScript resolves the literal path.
      return `// @ts-types=${JSON.stringify(encoded)}\n${statement}`;
    }),
    "",
    `export const NET_NAME = ${JSON.stringify(merged.name)};`,
    `export const SOURCE = ${JSON.stringify(source.replace(/\\/g, "/"))};`,
    `export const SOURCE_SHA256 = ${JSON.stringify(sha256)};`,
    ...(actor === undefined ? [] : [`export const ACTOR = ${JSON.stringify(actor)};`]),
    "",
    "export interface Handlers {",
    ...handlerTypes,
    "}",
    "",
    "export const contract: CompositionContract<Handlers> = {",
    "  sourceSha256: SOURCE_SHA256,",
    ...(actor === undefined ? [] : ["  actor: ACTOR,"]),
    "  members: {",
    ...members,
    "  },",
    "};",
    "",
    "export function defineHandlers<const H extends Handlers>(handlers: H & ExactCompositionHandlers<Handlers, H>): H {",
    "  return handlers;",
    "}",
    "",
  ].join("\n");
  return {...location, text, sha256};
}

/** Emit one module per source, with the outer composition last. */
export function generateComposition(
  input: LoadedComposition,
  options: GenerateCompositionOptions = {},
): GeneratedComposition {
  rejectSharedFireRefs(input.source, input.composition.parsedNets);
  const modules = new Map<string, GeneratedSourceModule>();
  const leavesByLevel = new Map<string, ReadonlyMap<string, GeneratedSourceModule>>();
  const actorOption = options.actor === undefined ? {} : {actor: options.actor};

  const visit = (level: LoadedComposition): ReadonlyMap<string, GeneratedSourceModule> => {
    const cached = leavesByLevel.get(level.source);
    if (cached !== undefined) return cached;
    const leaves = new Map<string, GeneratedSourceModule>();
    for (const [alias, member] of level.members) {
      if ("net" in member) {
        let module = modules.get(member.source);
        if (module === undefined) {
          module = {...generateModule(member.net, {source: member.source, ...actorOption}), source: member.source};
          modules.set(member.source, module);
        }
        leaves.set(alias, module);
      } else {
        for (const [innerAlias, leaf] of visit(member)) leaves.set(`${alias}.${innerAlias}`, leaf);
      }
    }
    modules.set(level.source, emitComposition(level, leaves, options));
    leavesByLevel.set(level.source, leaves);
    return leaves;
  };
  visit(input);
  if (options.moduleSpecifier === undefined) {
    const owners = new Map<string, string>();
    for (const {fileName, source} of modules.values()) {
      const owner = owners.get(fileName);
      if (owner !== undefined) {
        throw new CodegenError(input.source, [
          `${JSON.stringify(owner)} and ${JSON.stringify(source)} both generate ${JSON.stringify(fileName)}.`,
        ]);
      }
      owners.set(fileName, source);
    }
  }
  return {root: modules.get(input.source)!, modules: [...modules.values()]};
}
