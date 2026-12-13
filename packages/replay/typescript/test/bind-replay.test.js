import assert from "node:assert/strict";
import test from "node:test";

import {createDefaultCelAdapter} from "@velocitron/cel";
import {Engine, HandlerRegistry} from "@velocitron/engine";
import {bindEngine, bindRuntime, HashMismatch, netDocument, netSha256, SYNTH_HANDLER} from "@velocitron/netbase";
import {InMemoryJournal} from "../../../journal/typescript/dist/index.js";
import {DurableJournal, JsonlJournal, openDatabase} from "../../../journal/typescript/dist/node.js";
import {bindReplay, ReplayCursor, ReplayNetMismatch, ReplayOrderError} from "../dist/index.js";

function job(id) {
  return {type: "job", data: {id}};
}

function consume(place, transition, predicate) {
  return {
    from: {place}, to: {transition},
    consume: {type: "job", mode: "consume", weight: 1, ...(predicate && {predicate: {handler: predicate}})},
  };
}

function produce(transition, place) {
  return {from: {transition}, to: {place}, produce: {type: "job", destination: place}};
}

function contract(net, refs) {
  return {
    sourceSha256: netSha256(net), fireRefs: {}, guardRefs: {}, predicateRefs: {},
    handlerlessTransitions: [], ...refs,
  };
}

// The leaf binding fixture includes a handled move and a competing structural transition.
function moveFixture() {
  const net = {
    name: "move",
    places: ["input", "output"].map((name) => ({name, accepts: ["job"]})),
    transitions: [{name: "go", handler: "move.job"}, {name: "skip"}],
    arcs: [consume("input", "go"), consume("input", "skip"), produce("go", "output")],
    initialMarking: {input: [job(1)]},
  };
  return {net, generated: contract(net, {fireRefs: {go: "move.job"}, handlerlessTransitions: ["skip"]})};
}

function recordRevision(journal, generated, net, handlers) {
  const binding = bindRuntime(generated, net, {defaultLane: "main", handlers});
  journal.recordNetRevision(netDocument(binding.net));
}

function recordMove(journal, {net, generated}, transition = "go") {
  const handlers = {fire: {go: () => ({output: [job(17)]})}};
  recordRevision(journal, generated, net, handlers);
  bindEngine(generated, net, {handlers, engineOptions: {journal}})
    .fire(net.initialMarking, transition, {attempt: 4});
}

function firings(records) {
  return records.filter((record) => "firingId" in record && !("event" in record));
}

test("bindReplay uses the tape and leaves the source net unstamped", () => {
  const fixture = moveFixture();
  const recording = new InMemoryJournal();
  recordMove(recording, fixture);
  const {net, generated} = fixture;
  const original = structuredClone(net);
  Object.freeze(net.transitions[1]);
  const cursor = new ReplayCursor(recording.records);

  const result = bindReplay(generated, net, cursor);

  assert.equal(result.steps, 1);
  assert.equal(result.netMatches, true);
  assert.equal(result.divergence, null);
  assert.deepEqual(result.finalMarking.output, [job(17)]);
  assert.equal(cursor.peekAttempt(), null);
  assert.deepEqual(net, original);
});

test("bindReplay rejects a changed source before reading the tape revision", () => {
  const {net, generated} = moveFixture();
  const cursor = new ReplayCursor([{name: "unreadable"}]);
  assert.throws(() => bindReplay(generated, {...net, description: "changed"}, cursor), HashMismatch);
  assert.equal(cursor.position, 0);
});

test("bindReplay rejects a firing order break or reports it in compare mode", () => {
  const fixture = moveFixture();
  const {net, generated} = fixture;
  const recording = new InMemoryJournal();
  recordMove(recording, fixture, "skip");
  const [taped] = firings(recording.records);
  const journal = new InMemoryJournal();

  assert.throws(() => bindReplay(generated, net, new ReplayCursor(recording.records), {journal}), {
    name: ReplayOrderError.name, expected: "move/skip/4", got: "move/go/4", sequence: taped.sequence,
  });
  assert.deepEqual(firings(journal.records), []);

  const result = bindReplay(generated, net, new ReplayCursor(recording.records), {mode: "compare"});
  assert.equal(result.netMatches, true);
  assert.equal(result.divergence.kind, "firing_order");
  assert.equal(result.divergence.expected, "move/skip/4");
  assert.equal(result.divergence.got, "move/go/4");
  assert.deepEqual(result.finalMarking, net.initialMarking);
});

test("bindReplay rejects a different stamped revision in strict mode but continues in compare mode", () => {
  const fixture = moveFixture();
  const {net, generated} = fixture;
  const recording = new InMemoryJournal();
  recordMove(recording, fixture);
  const [revision, ...records] = recording.records;
  const cursor = () => new ReplayCursor([{...revision, description: "changed"}, ...records]);

  assert.throws(() => bindReplay(generated, net, cursor()), ReplayNetMismatch);

  const result = bindReplay(generated, net, cursor(), {mode: "compare"});
  assert.equal(result.netMatches, false);
  assert.equal(result.divergence, null);
  assert.equal(result.steps, 1);
  assert.deepEqual(result.finalMarking.output, [job(17)]);
});

function conditionFixture() {
  const net = {
    name: "move",
    places: ["input", "middle", "output"].map((name) => ({name, accepts: ["job"]})),
    transitions: [
      {name: "go", handler: "move.job", guard: "move.allowed"},
      {name: "finish", handler: "move.finish", guard: "move.allowed"},
    ],
    arcs: [
      consume("input", "go", "move.ready"), produce("go", "middle"),
      consume("middle", "finish", "move.eligible"), produce("finish", "output"),
    ],
    initialMarking: {input: [job(1)]},
  };
  const generated = contract(net, {
    fireRefs: {go: "move.job", finish: "move.finish"},
    guardRefs: {go: "move.allowed", finish: "move.allowed"},
    predicateRefs: {"move.ready": "move.ready", "move.eligible": "move.eligible"},
  });
  const handlers = {
    fire: {go: () => ({middle: [job(2)]}), finish: () => ({output: [job(17)]})},
    guard: {go: () => true, finish: () => true},
    predicate: {"move.ready": () => true, "move.eligible": () => true},
  };
  const recording = new InMemoryJournal();
  recordRevision(recording, generated, net, handlers);
  const bound = bindEngine(generated, net, {handlers, engineOptions: {journal: recording}});
  const {marking} = bound.fire(net.initialMarking, "go", {attempt: 4});
  bound.fire(marking, "finish", {attempt: 5});
  return {net, generated, records: recording.records};
}

test("bindReplay mixes live guard and predicate answers with tape answers per key", () => {
  const {net, generated, records} = conditionFixture();
  const calls = new Set();
  const live = {
    guard: {go: (inputs) => {
      calls.add("guard");
      assert.deepEqual(Object.keys(inputs), ["input"]);
      return inputs.input[0].data.id === 1;
    }},
    predicate: {"move.eligible": (token) => {
      calls.add("predicate");
      return token.type === "job" && token.data.id === 2;
    }},
  };

  const result = bindReplay(generated, net, new ReplayCursor(records), {live});

  assert.deepEqual(calls, new Set(["guard", "predicate"]));
  assert.equal(result.netMatches, true);
  assert.equal(result.divergence, null);
  assert.equal(result.steps, 2);
  assert.deepEqual(result.finalMarking.output, [job(17)]);
});

test("bindReplay uses successive taped answers for tokens checked by the same predicate", () => {
  const {net} = moveFixture();
  net.arcs[0] = consume("input", "go", "move.ready");
  net.initialMarking.input = [job(1), job(2)];
  const generated = contract(net, {
    fireRefs: {go: "move.job"}, predicateRefs: {"move.ready": "move.ready"}, handlerlessTransitions: ["skip"],
  });
  const predicate = (token) => token.data.id === 2;
  const handlers = {
    fire: {go: () => ({output: [job(17)]})}, predicate: {"move.ready": predicate},
  };
  const recording = new InMemoryJournal();
  recordRevision(recording, generated, net, handlers);
  bindEngine(generated, net, {handlers, engineOptions: {journal: recording}})
    .fire(net.initialMarking, "go", {attempt: 4});
  const records = recording.records;
  const answers = records.filter((record) => record.event === "predicate_checked");
  assert.deepEqual(answers.map((record) => record.result), [false, true]);

  const strict = bindReplay(generated, net, new ReplayCursor(records));
  const compared = bindReplay(generated, net, new ReplayCursor(records), {
    mode: "compare", live: {predicate: {"move.ready": predicate}},
  });

  assert.equal(strict.steps, 1);
  assert.equal(strict.divergence, null);
  assert.deepEqual(strict.finalMarking.input, [job(1)]);
  assert.deepEqual(strict.finalMarking.output, [job(17)]);
  assert.equal(compared.steps, 1);
  assert.equal(compared.divergence, null);
  assert.deepEqual(compared.finalMarking, strict.finalMarking);
});

test("bindReplay raises on a strict live guard disagreement", () => {
  const {net, generated, records} = conditionFixture();
  assert.throws(
    () => bindReplay(generated, net, new ReplayCursor(records), {live: {guard: {go: () => false}}}),
    (error) => error instanceof ReplayOrderError && /guard/.test(error.message),
  );
});

test("bindReplay skips all remaining bindings for a guard that threw on tape", () => {
  const {net} = moveFixture();
  net.transitions[1].guard = "move.skipAllowed";
  net.initialMarking.input = [job(1), job(2)];
  const generated = contract(net, {
    fireRefs: {go: "move.job"}, guardRefs: {skip: "move.skipAllowed"}, handlerlessTransitions: ["skip"],
  });
  const handlers = {
    fire: {go: () => ({output: [job(17)]})},
    guard: {skip: (inputs) => {
      if (inputs.input[0].data.id === 1) throw new Error("first binding failed");
      return true;
    }},
  };
  const recording = new InMemoryJournal();
  recordRevision(recording, generated, net, handlers);
  const binding = bindEngine(generated, net, {handlers, engineOptions: {journal: recording}});
  assert.deepEqual(binding.enabledTransitions(net.initialMarking, {attempt: 0}), ["go"]);
  const recordedMarking = binding.fire(net.initialMarking, "go", {attempt: 0}).marking;
  const guards = recording.records.filter((record) => record.event === "guard_checked");
  assert.equal(guards.length, 1);
  assert.equal(guards[0].result, null);
  assert.equal(guards[0].error.message, "first binding failed");
  assert.deepEqual(recordedMarking.input, [job(2)]);
  assert.deepEqual(recordedMarking.output, [job(17)]);

  const result = bindReplay(generated, net, new ReplayCursor(recording.records));

  assert.equal(result.steps, 1);
  assert.equal(result.divergence, null);
  assert.deepEqual(result.finalMarking, recordedMarking);
});

test("bindReplay raises or reports a live predicate disagreement", () => {
  const {net, generated, records} = conditionFixture();
  const live = {predicate: {"move.eligible": () => false}};
  const trace = records.find((record) => record.event === "predicate_checked" && record.handler === "move.eligible");

  assert.throws(
    () => bindReplay(generated, net, new ReplayCursor(records), {live}),
    (error) => error instanceof ReplayOrderError && /predicate/.test(error.message),
  );

  const result = bindReplay(generated, net, new ReplayCursor(records), {mode: "compare", live});
  assert.equal(result.divergence.kind, "predicate");
  assert.equal(result.divergence.expected, true);
  assert.equal(result.divergence.got, false);
  assert.equal(result.divergence.firingId, "move/finish/5");
  assert.equal(result.divergence.sequence, trace.sequence);
  assert.equal(result.steps, 1);
  assert.deepEqual(result.finalMarking.middle, [job(2)]);
  assert.equal(result.finalMarking.output, undefined);
});

test("bindReplay raises or reports when a live predicate throws instead of accepting", () => {
  const {net, generated, records} = conditionFixture();
  const live = {predicate: {"move.eligible": () => { throw new Error("predicate failed"); }}};
  const trace = records.find((record) => record.event === "predicate_checked" && record.handler === "move.eligible");

  assert.throws(
    () => bindReplay(generated, net, new ReplayCursor(records), {live}),
    (error) => error instanceof ReplayOrderError && /predicate/.test(error.message),
  );

  const result = bindReplay(generated, net, new ReplayCursor(records), {mode: "compare", live});
  assert.equal(result.divergence.kind, "predicate");
  assert.equal(result.divergence.expected, true);
  assert.equal(result.divergence.firingId, "move/finish/5");
  assert.equal(result.divergence.sequence, trace.sequence);
  assert.equal(result.steps, 1);
  assert.deepEqual(result.finalMarking.middle, [job(2)]);
  assert.equal(result.finalMarking.output, undefined);
});

function actorFixture() {
  const {net} = moveFixture();
  net.transitions[0].guard = "remote.allowed";
  net.arcs[0] = consume("input", "go", "remote.ready");
  const generated = contract(net, {actor: "local", excludedTransitions: ["go"], handlerlessTransitions: ["skip"]});
  return {net, generated};
}

test("bindReplay reproduces a taped NotThisActor failure under the exact TypeScript revision", () => {
  const {net, generated} = actorFixture();
  const recording = new InMemoryJournal();
  recordRevision(recording, generated, net);
  const bound = bindEngine(generated, net, {engineOptions: {journal: recording}});
  bound.fire(net.initialMarking, "go", {attempt: 4});
  const journal = new InMemoryJournal();
  const result = bindReplay(generated, net, new ReplayCursor(recording.records), {journal});

  assert.equal(result.netMatches, true);
  assert.equal(result.steps, 1);
  assert.deepEqual(result.finalMarking, net.initialMarking);
  const [replayed] = firings(journal.records);
  assert.equal(replayed.status, "failed");
  assert.deepEqual(replayed.error, {type: "NotThisActor", message: "go belongs to another actor"});
});

test("bindReplay rejects a Python actor revision with different excluded refs in strict mode", () => {
  const {net, generated} = actorFixture();
  const unscoped = contract(net, {
    fireRefs: {go: "move.job"}, guardRefs: {go: "remote.allowed"},
    predicateRefs: {"remote.ready": "remote.ready"}, handlerlessTransitions: ["skip"],
  });
  const handlers = {
    fire: {go: () => ({output: [job(23)]})},
    guard: {go: () => true}, predicate: {"remote.ready": () => true},
  };
  const recording = new InMemoryJournal();
  recording.recordNetRevision(netDocument({
    ...net,
    transitions: net.transitions.map((transition) => transition.handler === undefined
      ? {...transition, handler: `${SYNTH_HANDLER}${transition.name}`}
      : transition),
  }));
  bindEngine(unscoped, net, {handlers, engineOptions: {journal: recording}})
    .fire(net.initialMarking, "go", {attempt: 4});
  assert.throws(() => bindReplay(generated, net, new ReplayCursor(recording.records)), ReplayNetMismatch);
  const result = bindReplay(generated, net, new ReplayCursor(recording.records), {mode: "compare"});

  assert.equal(result.netMatches, false);
});

test("bindReplay guards reuse of the same DurableJournal unless the caller opts in or detaches", (t) => {
  const fixture = moveFixture();
  const {net, generated} = fixture;
  const database = openDatabase(":memory:");
  t.after(() => database.close());
  const journal = new DurableJournal(database, "move");
  recordMove(journal, fixture);
  const cursor = ReplayCursor.fromJournal(journal);
  const before = journal.records();

  assert.throws(() => bindReplay(generated, net, cursor, {journal}), /allowSameJournal/);
  assert.equal(cursor.position, 0);
  assert.deepEqual(journal.records(), before);

  const sink = new DurableJournal(database, "replayed");
  const distinct = bindReplay(generated, net, ReplayCursor.fromJournal(journal), {journal: sink});
  assert.deepEqual(distinct.finalMarking.output, [job(17)]);
  const [replayed] = firings(sink.records());
  assert.equal(replayed.status, "completed");
  assert.deepEqual(journal.records(), before);

  const opted = bindReplay(generated, net, ReplayCursor.fromJournal(journal), {journal, allowSameJournal: true});
  assert.deepEqual(opted.finalMarking.output, [job(17)]);
  assert.equal(firings(journal.records()).length, 2);

  const detached = bindReplay(generated, net, new ReplayCursor(before), {journal});
  assert.deepEqual(detached.finalMarking.output, [job(17)]);
  assert.equal(firings(journal.records()).length, 3);
});

test("bindReplay can write to the same safe journal without reading events added after the snapshot", () => {
  const fixture = moveFixture();
  const {net, generated} = fixture;
  const journal = new JsonlJournal();
  recordMove(journal, fixture);
  const cursor = ReplayCursor.fromJournal(journal);
  const engine = new Engine(new HandlerRegistry(), {celAdapter: createDefaultCelAdapter(), journal});
  engine.inject(net, {}, "input", job(2), {attempt: 5});

  const result = bindReplay(generated, net, cursor, {journal});

  assert.equal(result.steps, 1);
  assert.deepEqual(result.finalMarking.output, [job(17)]);
  assert.deepEqual(result.finalMarking.input ?? [], []);
  assert.equal(firings(journal.records()).length, 2);
});
