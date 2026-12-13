/**
 * Run the built TypeScript packages under Deno.
 *
 * `deno.json` maps `@velocitron/*` to the built files. Deno does not follow
 * pnpm's `packageExtensions` links. Invoke from the repository root:
 *
 *   deno run --no-lock -A tools/deno_smoke.mjs
 */

import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

import {createDefaultCelAdapter} from "@velocitron/cel";
import {AtMostN, MarkingInvariant, capacityProperties, checkMarking, checkReplay} from "@velocitron/properties";
import {canonicalNetJson, netSha256} from "@velocitron/codegen";
import {HandlerRegistry as EngineRegistry} from "@velocitron/engine";
import {bindCompositionEngine, bindEngine, bindRuntime, netSha256 as netbaseSha256} from "@velocitron/netbase";
import {IndexedDbJournal, InMemoryJournal, replayRecords} from "@velocitron/journal";
import {DurableJournal, openDatabase, readEvents} from "../packages/journal/typescript/dist/node.js";
import {compilePetrinetText, mergeComposition, parseComposition, parseNet} from "@velocitron/petrinet";
import {ReplayBase, ReplayCursor, replayRun} from "@velocitron/replay";
import {Runtime, TokenArrival} from "@velocitron/runtime";

const adapter = createDefaultCelAdapter();
if (adapter.evaluate(adapter.compile("1 + n"), {n: 2}) !== 3) {
  throw new Error("cel");
}
if (typeof EngineRegistry !== "function") throw new Error("engine");

const moveSource = [
  'net move "Move"',
  "",
  "(src) -job-> [move] -job-> (dst)",
  '[move] handler "move.job"',
  "",
].join("\n");
const compiled = compilePetrinetText(moveSource, "move.petrinet");
const net = parseNet(compiled.document);
if (net.name !== "move") throw new Error("petrinet");
const digest = netSha256(net);
if (!/^[0-9a-f]{64}$/.test(digest) || digest !== netbaseSha256(net)) throw new Error("digest");
const canonical = canonicalNetJson(net);
if (!canonical.endsWith("\n") || parseNet(JSON.parse(canonical)).name !== "move") {
  throw new Error("canonical");
}

const codegenDirectory = mkdtempSync(join(tmpdir(), "velocitron-deno-codegen-"));
try {
  writeFileSync(join(codegenDirectory, "move.petrinet"), moveSource);
  mkdirSync(join(codegenDirectory, "desk#west"));
  writeFileSync(join(codegenDirectory, "desk#west", "move.petrinet"), moveSource);
  const pairSource = 'composition pair\nuse "desk#west/move.petrinet" as worker\n';
  writeFileSync(join(codegenDirectory, "pair.petrinet"), pairSource);
  const cli = new URL("../packages/cli/typescript/dist/bin.js", import.meta.url);
  const config = fileURLToPath(new URL("../deno.json", import.meta.url));
  for (const args of [
    ["move.petrinet"],
    ["move.petrinet", "--check"],
    ["pair.petrinet", "--actor", "worker"],
    ["pair.petrinet", "--actor", "worker", "--check"],
  ]) {
    const result = new Deno.Command(Deno.execPath(), {
      args: ["run", "--config", config, "--no-lock", "-A", cli.href, "codegen", ...args],
      cwd: codegenDirectory,
    }).outputSync();
    if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
  }

  writeFileSync(join(codegenDirectory, "consumer.ts"), `
import {main} from "@velocitron/cli/node";
import type {Marking, ReadonlyJsonObject} from "@velocitron/engine";
import {bindCompositionRuntime, bindRuntime, type Contract, type ExactHandlers} from "@velocitron/netbase";
import type {RuntimeOptions} from "@velocitron/runtime";
import {contract, type Handlers} from "./move.net.ts";
import {contract as pair, defineHandlers as defineMemberHandlers} from "./pair.net.ts";

const move: Contract<Handlers> = contract;
const handlers = {
  fire: {move: ({src}) => ({dst: src})},
} satisfies Handlers & ExactHandlers<Handlers, Handlers>;

export function runtimeOptions(net: RuntimeOptions["net"], data: ReadonlyJsonObject): RuntimeOptions {
  const marking: Marking = {src: [{type: "job", data}]};
  return {...bindRuntime(move, net, {defaultLane: "main", handlers}), lanes: {main: 1}, marking};
}

export function compositionOptions(net: RuntimeOptions["net"]): RuntimeOptions {
  const handlers = defineMemberHandlers({worker: {fire: {move: ({src}) => ({dst: src})}}});
  return {...bindCompositionRuntime(pair, net, {defaultLane: "main", handlers}), lanes: {main: 1}};
}

export function runCodegen(args: string[]): number {
  return main(args);
}

// @ts-expect-error: main requires an array of strings.
main(42);
`);
  writeFileSync(join(codegenDirectory, "journal-consumer.ts"), `
import type {IndexedDbJournalOptions} from "@velocitron/journal";
import {openDatabase, type SqliteDatabase} from "@velocitron/journal/node";

export const indexedDbOptions: IndexedDbJournalOptions = {databaseName: "events", instance: "consumer"};

export function open(path: string): SqliteDatabase {
  return openDatabase(path);
}
`);
  writeFileSync(join(codegenDirectory, "replay-consumer.ts"), `
import type {Marking, Net} from "@velocitron/engine";
import {bindCompositionReplay, bindReplay, type ReplayCursor, type ReplayResult} from "@velocitron/replay";
import {contract as move} from "./move.net.ts";
import {contract as pair} from "./pair.net.ts";

export function replayMove(net: Net, cursor: ReplayCursor, marking: Marking): ReplayResult {
  return bindReplay(move, net, cursor, {marking});
}

export function replayPair(net: Net, cursor: ReplayCursor, marking: Marking): ReplayResult {
  return bindCompositionReplay(pair, net, cursor, {marking});
}
`);

  const {imports: repoImports} = JSON.parse(readFileSync(config, "utf8"));
  const imports = Object.fromEntries(Object.entries(repoImports).filter(([, target]) => target.startsWith("npm:")));
  const packages = new URL("../packages/", import.meta.url);
  for (const directory of readdirSync(packages, {withFileTypes: true})) {
    if (!directory.isDirectory()) continue;
    const manifest = new URL(`${directory.name}/typescript/package.json`, packages);
    if (!existsSync(manifest)) continue;
    const {name, exports} = JSON.parse(readFileSync(manifest, "utf8"));
    for (const [subpath, target] of Object.entries(exports)) {
      const entry = target.import;
      if (entry?.startsWith("./dist/") && entry.endsWith(".js")) {
        imports[name + subpath.slice(1)] = new URL(entry, manifest).href;
      }
    }
  }
  const standaloneConfig = join(codegenDirectory, "deno.json");
  writeFileSync(standaloneConfig, JSON.stringify({imports, nodeModulesDir: "none"}));

  const checkFailures = [];
  const decoder = new TextDecoder();
  for (const [label, checkConfig, extraFiles] of [
    ["repository", config, []],
    ["standalone", standaloneConfig, ["journal-consumer.ts"]],
  ]) {
    const result = new Deno.Command(Deno.execPath(), {
      args: [
        "check", "--config", checkConfig, "--no-lock",
        "move.net.ts", "consumer.ts", "replay-consumer.ts", ...extraFiles,
      ],
      cwd: codegenDirectory,
    }).outputSync();
    if (!result.success) {
      checkFailures.push(
        `deno check failed with the ${label} config (exit ${result.code}).\n` +
        decoder.decode(result.stdout) + decoder.decode(result.stderr),
      );
    }
  }
  if (checkFailures.length > 0) throw new Error(checkFailures.join("\n"));

  const {contract, SOURCE_SHA256} = await import(
    pathToFileURL(join(codegenDirectory, "move.net.ts")).href
  );
  const binding = bindEngine(contract, net, {
    handlers: {fire: {move: ({src}) => ({dst: src})}},
    engineOptions: {celAdapter: adapter},
  });
  const initial = {src: [{type: "job", data: {id: 1}}]};
  const fired = binding.fire(initial, "move", {attempt: 0});
  if (SOURCE_SHA256 !== digest || fired.record.status !== "completed" ||
      fired.marking.dst?.[0]?.data.id !== 1) {
    throw new Error("codegen binding");
  }

  const parsedPair = parseComposition(compilePetrinetText(pairSource, "pair.petrinet").document, {
    loadRef: () => compiled.document,
  });
  const pairNet = mergeComposition(parsedPair.document, parsedPair.parsedNets);
  const {contract: pairContract, ACTOR} = await import(
    pathToFileURL(join(codegenDirectory, "pair.net.ts")).href
  );
  const pairBinding = bindCompositionEngine(pairContract, pairNet, {
    handlers: {worker: {fire: {move: ({src}) => ({dst: src})}}},
  });
  const pairFiring = pairBinding.fire({"worker.src": initial.src}, "worker.move", {attempt: 0});
  if (ACTOR !== "worker" || pairFiring.record.status !== "completed" ||
      pairFiring.marking["worker.dst"]?.[0]?.data.id !== 1) {
    throw new Error("composition binding");
  }

  const {replayMove, replayPair} = await import(
    pathToFileURL(join(codegenDirectory, "replay-consumer.ts")).href
  );
  const leafReplay = replayMove(net, new ReplayCursor([{...fired.record}]), initial);
  if (leafReplay.steps !== 1 || leafReplay.divergence !== null ||
      leafReplay.finalMarking.dst?.[0]?.data.id !== 1) {
    throw new Error("leaf replay binding");
  }
  const pairReplay = replayPair(pairNet, new ReplayCursor([{...pairFiring.record}]), {"worker.src": initial.src});
  if (pairReplay.steps !== 1 || pairReplay.divergence !== null ||
      pairReplay.finalMarking["worker.dst"]?.[0]?.data.id !== 1) {
    throw new Error("composition replay binding");
  }

  const runtimeBinding = bindRuntime(contract, net, {
    defaultLane: "main",
    handlers: {
      fire: {
        move: async ({src}) => ({
          dst: src.map(({type, data}) => ({type, data: {...data, done: true}})),
        }),
      },
    },
  });
  const runtime = new Runtime({...runtimeBinding, lanes: {main: 1}});
  await runtime.start();
  await runtime.inject(new TokenArrival("src", initial.src[0]));
  await runtime.waitIdle();
  await runtime.stop();
  if (runtime.marking.dst?.[0]?.data.done !== true) throw new Error("runtime binding");
} finally {
  rmSync(codegenDirectory, {recursive: true, force: true});
}

const tapeCursor = new ReplayCursor([{
  firingId: "move/move/0",
  status: "completed",
  attempt: 0,
  sequence: 0,
  outputTokens: {dst: [{type: "job", data: {done: true}}]},
}]);
const replayed = replayRun(net, new ReplayBase(tapeCursor), new EngineRegistry(), tapeCursor, {
  marking: {src: [{type: "job", data: {id: 1}}]},
  celAdapter: adapter,
});
if (replayed.netMatches !== null || replayed.steps !== 1 || replayed.finalMarking.dst[0].data.done !== true) {
  throw new Error("tape replay");
}

const shelf = {
  name: "box",
  places: [{name: "flags", accepts: ["flag"], capacityPerColorKey: {key: "account_id", max: 1}}],
  transitions: [],
  arcs: [],
};
const bounds = capacityProperties(shelf);
if (bounds.length !== 1 || bounds[0].key !== "account_id" || bounds[0].max !== 1) throw new Error("capacity");
const over = checkMarking(
  shelf,
  {flags: [{type: "flag", data: {account_id: "A"}}, {type: "flag", data: {account_id: "A"}}]},
  [new AtMostN({place: "flags", max: 1, key: "account_id"})],
  {celAdapter: adapter},
);
if (over.ok || over.violations[0].kind !== "at-most-n" || over.violations[0].step !== null) {
  throw new Error("properties");
}
const held = checkMarking(
  shelf,
  {flags: [{type: "flag", data: {account_id: "A"}}]},
  [new MarkingInvariant({cel: "count.flags == 1"})],
  {celAdapter: adapter},
);
if (!held.ok) throw new Error("properties cel");
const injected = checkReplay(shelf, {}, [{
  injectionId: "in-1",
  place: "flags",
  kind: "inject",
  tokens: [{type: "flag", data: {account_id: "A"}}],
}], [], {celAdapter: adapter});
if (!injected.ok) throw new Error("properties replay");

const directory = mkdtempSync(join(tmpdir(), "velocitron-deno-"));
const database = openDatabase(join(directory, "events.db"));
const durable = new DurableJournal(database, "move");
const record = {
  firingId: "move/move/0",
  netId: "move",
  transition: "move",
  attempt: 0,
  status: "completed",
  inputTokens: {src: [{type: "job", data: {id: 1}}]},
  outputTokens: {dst: [{type: "job", data: {id: 1, done: true}}]},
  error: null,
  metadata: {},
  timestamps: {firedAt: "2026-01-01T00:00:00Z"},
};
durable.recordFiring(record);
const events = readEvents(database, "move");
if (events[0].kind !== "firing" || events[0].payload.transition !== "move") {
  throw new Error("sqlite");
}
const memory = new InMemoryJournal();
memory.recordFiring(record);
const marking = replayRecords(net, memory.records);
if (marking.dst[0].data.done !== true) throw new Error("replay");

const unready = new IndexedDbJournal({databaseName: "lane", instance: "lane-1"});
if (unready.isReady !== false) throw new Error("indexeddb ready");
try {
  unready.records();
  throw new Error("indexeddb records");
} catch (error) {
  if (!(error instanceof Error) || !/not ready/.test(error.message)) throw error;
}
console.log("deno-ok");
