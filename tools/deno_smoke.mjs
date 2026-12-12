/**
 * Run the built TypeScript packages under Deno.
 *
 * `deno.json` maps `@velocitron/*` to the built files. Deno does not follow
 * pnpm's `packageExtensions` links. Invoke from the repository root:
 *
 *   deno run --no-lock -A tools/deno_smoke.mjs
 */

import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

import {createDefaultCelAdapter} from "@velocitron/cel";
import {AtMostN, MarkingInvariant, capacityProperties, checkMarking, checkReplay} from "@velocitron/properties";
import {canonicalNetJson, netSha256} from "@velocitron/codegen";
import {HandlerRegistry as EngineRegistry} from "@velocitron/engine";
import {bindEngine, netSha256 as netbaseSha256} from "@velocitron/netbase";
import {IndexedDbJournal, InMemoryJournal, replayRecords} from "@velocitron/journal";
import {DurableJournal, openDatabase, readEvents} from "../packages/journal/typescript/dist/node.js";
import {compilePetrinetText, parseNet} from "@velocitron/petrinet";
import {ReplayBase, ReplayCursor, replayRun} from "@velocitron/replay";
import {HandlerRegistry, Runtime, TokenArrival} from "@velocitron/runtime";

const adapter = createDefaultCelAdapter();
if (adapter.evaluate(adapter.compile("1 + n"), {n: 2}) !== 3) {
  throw new Error("cel");
}
if (typeof EngineRegistry !== "function") throw new Error("engine");

const compiled = compilePetrinetText(
  'net move "Move"\n\n(src) -job-> [move] -job-> (dst)\n',
  "move.petrinet",
);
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
  writeFileSync(join(codegenDirectory, "move.petrinet"),
    'net move "Move"\n\n(src) -job-> [move] -job-> (dst)\n');
  const cli = new URL("../packages/cli/typescript/dist/bin.js", import.meta.url);
  const config = fileURLToPath(new URL("../deno.json", import.meta.url));
  for (const flags of [[], ["--check"]]) {
    const result = new Deno.Command(Deno.execPath(), {
      args: ["run", "--config", config, "--no-lock", "-A",
        cli.href, "codegen", "move.petrinet", ...flags],
      cwd: codegenDirectory,
    }).outputSync();
    if (!result.success) throw new Error(new TextDecoder().decode(result.stderr));
  }
  const {contract, SOURCE_SHA256} = await import(
    pathToFileURL(join(codegenDirectory, "move.net.ts")).href
  );
  const binding = bindEngine(contract, net, {engineOptions: {celAdapter: adapter}});
  const initial = {src: [{type: "job", data: {id: 1}}]};
  const fired = binding.fire(initial, "move", {attempt: 0});
  if (SOURCE_SHA256 !== digest || fired.record.status !== "completed" ||
      fired.marking.dst?.[0]?.data.id !== 1) {
    throw new Error("codegen binding");
  }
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

const runtime = new Runtime({
  net: {
    name: "move",
    places: [{name: "src", accepts: ["job"]}, {name: "dst", accepts: ["job"]}],
    transitions: [{name: "move", handler: "move"}],
    arcs: [
      {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "move"}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
    ],
    initialMarking: {},
  },
  handlers: {
    move: {
      handler: async () => ({
        status: "completed",
        outputTokens: {dst: [{type: "job", data: {done: true}}]},
        error: null,
        metadata: {},
      }),
      lane: "main",
    },
  },
  lanes: {main: 1},
  registry: new HandlerRegistry(),
  celAdapter: {compile: (source) => source, evaluate: () => false},
});
await runtime.start();
await runtime.inject(new TokenArrival("src", {type: "job", data: {id: 1}}));
await runtime.waitIdle();
await runtime.stop();
if (runtime.marking.dst[0].data.done !== true) throw new Error("runtime");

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
