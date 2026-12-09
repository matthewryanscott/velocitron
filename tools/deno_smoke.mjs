/**
 * Run the built TypeScript packages under Deno.
 *
 * `deno.json` maps `@velocitron/*` to the built files. Deno does not follow
 * pnpm's `packageExtensions` links. Invoke from the repository root:
 *
 *   deno run --no-lock -A tools/deno_smoke.mjs
 */

import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import {createDefaultCelAdapter} from "@velocitron/cel";
import {canonicalNetJson, netSha256} from "@velocitron/codegen";
import {HandlerRegistry as EngineRegistry} from "@velocitron/engine";
import {netSha256 as netbaseSha256} from "@velocitron/netbase";
import {InMemoryJournal, replayRecords} from "@velocitron/journal";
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
console.log("deno-ok");
