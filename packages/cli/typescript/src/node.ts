import {Buffer} from "node:buffer";
import {readFileSync, readlinkSync, realpathSync, writeFileSync} from "node:fs";
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from "node:path";
import {parseArgs} from "node:util";

import {
  generateComposition,
  generateModule,
  type GeneratedSourceModule,
  type LoadedComposition,
  type LoadedLeaf,
} from "@velocitron/codegen";
import {
  compilePetrinetText,
  parseComposition,
  parseCompositionShape,
  parseNet,
  type CompiledCompositionDocument,
  type CompiledPetrinetDocument,
} from "@velocitron/petrinet";
import {
  DEFAULT_VIEW,
  DETAIL_LEVELS,
  applyView,
  hasView,
  layout,
  netRenderModel,
  readDecorations,
  readFusionModes,
  renderSvg,
  sceneJson,
  viewSetting,
} from "@velocitron/viz";

const vizUsage = `Usage: velocitron-ts viz <file.petrinet|file.json> [--format dot|svg|scene]
  [--view <name> | --no-view] [--no-marking] [-o <path> | --output <path>]
  SVG and scene only: [--routing rounded-ortho|bezier|auto] [--crossings gap|plain|hop]
                      [--style minimal|inscriptions|callout] [--legend] [--font <family>]
Auto uses bezier for up to three consecutive ranks if every arc advances one rank.
Otherwise it uses rounded-ortho.
Defaults: dot, rounded-ortho, gap, minimal. Output goes to stdout unless you give a path.`;
const usage = `Usage: velocitron-ts codegen <file.petrinet> [--actor <name>] [--out <path>] [--check]
${vizUsage}`;

interface Output {
  readonly output: string;
  readonly path: string;
  readonly text: string;
}

function outputMismatch({output, path, text}: Output): string | undefined {
  let existing: Buffer;
  try {
    existing = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return `Generated file is missing: ${output}`;
  }
  if (!existing.equals(Buffer.from(text))) return `Generated file is out of date: ${output}`;
}

type Input = LoadedLeaf | LoadedComposition;

function loadInput(input: string): {root: Input; documents: ReadonlyMap<string, CompiledPetrinetDocument>} {
  const cwd = process.cwd();
  const rootPath = resolve(cwd, input);
  const sourceFor = (path: string) =>
    path === rootPath ? input : isAbsolute(input) ? path : relative(cwd, path);
  const documents = new Map<string, CompiledPetrinetDocument>();
  const compositions = new Map<string, LoadedComposition>();
  const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});

  function compile(path: string): CompiledPetrinetDocument {
    let compiled = documents.get(path);
    if (compiled === undefined) {
      compiled = compilePetrinetText(decoder.decode(readFileSync(path)), sourceFor(path));
      documents.set(path, compiled);
    }
    return compiled;
  }

  function loadComposition(path: string, compiled: CompiledCompositionDocument): LoadedComposition {
    const existing = compositions.get(path);
    if (existing !== undefined) return existing;
    const base = dirname(path);
    // Validate the whole tree through the loader before walking its immediate members.
    const composition = parseComposition(compiled.document, {
      loadRef: (ref) => compile(resolve(base, ref)).document,
    });
    const members = new Map<string, Input>();
    for (const {ref, alias} of parseCompositionShape(compiled.document).nets) {
      const memberPath = resolve(base, ref);
      const member = compile(memberPath);
      if (member.documentKind === "composition") {
        members.set(alias!, loadComposition(memberPath, member));
      } else {
        const name = alias ?? (member.document.name as string);
        members.set(name, {source: sourceFor(memberPath), net: composition.parsedNets.get(name)!});
      }
    }
    const loaded = {source: sourceFor(path), composition, members};
    compositions.set(path, loaded);
    return loaded;
  }

  const compiled = compile(rootPath);
  const root = compiled.documentKind === "net"
    ? {source: input, net: parseNet(compiled.document)}
    : loadComposition(rootPath, compiled);
  return {root, documents};
}

type ModuleLocation = Pick<GeneratedSourceModule, "source" | "fileName">;

function outputTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const parent = dirname(path);
  if (parent === path) return path;
  const directory = outputTarget(parent);
  const candidate = join(directory, basename(path));
  let link: string;
  try {
    link = readlinkSync(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return candidate;
  }
  return outputTarget(resolve(directory, link));
}

function generateOutputs(
  input: string,
  out: string | undefined,
  actor: string | undefined,
): readonly Output[] {
  const {root, documents} = loadInput(input);
  const destination = ({source, fileName}: ModuleLocation) =>
    source === root.source && out !== undefined ? out : join(dirname(source), fileName);
  const options = actor === undefined ? {} : {actor};
  const modules = "net" in root
    ? [{...generateModule(root.net, {source: root.source, ...options}), source: root.source}]
    : generateComposition(root, {
      ...options,
      moduleSpecifier(from, to) {
        const path = relative(dirname(resolve(destination(from))), resolve(destination(to))).split(sep).join("/");
        return path.startsWith("../") || isAbsolute(path) ? path : `./${path}`;
      },
    }).modules;

  const occupied = new Set<string>();
  for (const path of documents.keys()) occupied.add(realpathSync(path));
  const outputs: Output[] = [];
  for (const module of modules) {
    const output = destination(module);
    const path = resolve(output);
    const target = outputTarget(path);
    if (occupied.has(target)) throw new Error(`Conflicting output path: ${output}`);
    occupied.add(target);
    outputs.push({output, path, text: module.text});
  }
  return outputs;
}

function choice<T extends string>(name: string, value: string | undefined, first: T, ...others: T[]): T {
  if (value === undefined || value === first) return first;
  for (const option of others) if (value === option) return option;
  throw new Error(`--${name} must be one of ${[first, ...others].join(", ")}`);
}

function draw(args: string[]): void {
  const {positionals, values} = parseArgs({
    args,
    allowPositionals: true,
    options: {
      format: {type: "string"},
      routing: {type: "string"},
      crossings: {type: "string"},
      style: {type: "string"},
      legend: {type: "boolean"},
      font: {type: "string"},
      view: {type: "string"},
      "no-view": {type: "boolean"},
      "no-marking": {type: "boolean"},
      output: {type: "string", short: "o"},
      out: {type: "string"},
      help: {type: "boolean", short: "h"},
    },
  });
  if (values.help) {
    console.log(vizUsage);
    return;
  }
  if (positionals.length !== 1) throw new Error(vizUsage);
  if (values["no-view"] && values.view !== undefined) {
    throw new Error("--view and --no-view are mutually exclusive");
  }
  if (values.output !== undefined && values.out !== undefined) {
    throw new Error("Specify only one output path");
  }
  const format = choice("format", values.format, "dot", "svg", "scene");
  if (format === "dot" && (values.legend || values.font !== undefined)) {
    throw new Error("--legend and --font require --format svg or scene");
  }
  if (format === "dot" && [values.routing, values.crossings, values.style].some(v => v !== undefined)) {
    throw new Error("--routing, --crossings and --style require --format svg or scene");
  }
  const input = positionals[0]!;
  const output = values.output ?? values.out;
  if (output !== undefined && outputTarget(resolve(output)) === realpathSync(input)) {
    throw new Error(`Conflicting output path: ${output}`);
  }
  const source = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(readFileSync(input));
  let raw: Record<string, any> = input.toLowerCase().endsWith(".petrinet")
    ? compilePetrinetText(source, input).document
    : JSON.parse(source);
  if (raw?.nets) throw new Error("viz requires a standalone net");
  const net = parseNet(raw);
  let text: string;
  if (format === "dot") {
    const view = values.view ?? (!values["no-view"] && hasView(raw, DEFAULT_VIEW) ? DEFAULT_VIEW : undefined);
    const decorations = readDecorations(raw);
    const detail = view === undefined ? undefined : viewSetting(raw, view, "detail");
    const model = netRenderModel(net, {
      includeMarking: !values["no-marking"],
      decorations,
      style: {
        detail: choice("detail", detail, ...DETAIL_LEVELS),
        quietColors: decorations.quietColors,
        shownFields: decorations.shownFields,
      },
      fusionModes: view === undefined ? undefined : readFusionModes(raw, view),
    });
    text = view === undefined ? model.dot : applyView(model, raw, view);
  } else {
    if (values["no-view"] && hasView(raw, DEFAULT_VIEW)) {
      const annotations = raw.annotations;
      const payload = {...annotations["petrinet.dsl/v1"], views: {}};
      raw = {...raw, annotations: {...annotations, "petrinet.dsl/v1": payload}};
    }
    if (values["no-marking"]) raw = {...raw, initialMarking: {}};
    // Preserve the authored arc fields. parseNet adds defaults for the DOT model.
    const scene = layout(raw as Parameters<typeof layout>[0], {
      view: values.view,
      routing: choice("routing", values.routing, "rounded-ortho", "bezier", "auto"),
      crossings: choice("crossings", values.crossings, "gap", "plain", "hop"),
      style: choice("style", values.style, "minimal", "inscriptions", "callout"),
      legend: values.legend,
      fontFamily: values.font,
    });
    text = format === "svg" ? renderSvg(scene) : sceneJson(scene);
  }
  if (output === undefined) process.stdout.write(text);
  else writeFileSync(output, text);
}

/** Run `velocitron-ts` with the arguments after the executable name. */
export function main(args: string[]): number {
  try {
    if (args[0] === "viz") {
      draw(args.slice(1));
      return 0;
    }
    const {positionals, values} = parseArgs({
      args,
      allowPositionals: true,
      options: {
        actor: {type: "string"},
        out: {type: "string"},
        check: {type: "boolean"},
        help: {type: "boolean"},
      },
    });
    if (values.help) {
      console.log(usage);
      return 0;
    }
    if (positionals.length !== 2 || positionals[0] !== "codegen") throw new Error(usage);

    const outputs = generateOutputs(positionals[1]!, values.out, values.actor);
    if (values.check) {
      const issues: string[] = [];
      for (const output of outputs) {
        const issue = outputMismatch(output);
        if (issue !== undefined) issues.push(issue);
      }
      if (issues.length > 0) throw new Error(issues.join("\n"));
    } else {
      for (const {path, text} of outputs) writeFileSync(path, text);
    }
    return 0;
  } catch (error) {
    console.error(`velocitron-ts: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
