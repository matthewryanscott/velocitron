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

const usage = "Usage: velocitron-ts codegen <file.petrinet> [--actor <name>] [--out <path>] [--check]";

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

/** Run `velocitron-ts` with the arguments after the executable name. */
export function main(args: string[]): number {
  try {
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
