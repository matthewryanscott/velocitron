import assert from "node:assert/strict";
import test from "node:test";
import {indexedDB} from "fake-indexeddb";

import {replayEvents} from "../dist/index.js";
import {
  knownIndexedDbInstances,
  openIndexedDbJournal,
  readIndexedDbEvents,
} from "../dist/index.js";

function firing(transition = "move") {
  return {
    firingId: `lane/${transition}/0`,
    netId: "lane",
    transition,
    attempt: 0,
    status: "completed",
    inputTokens: {src: [{type: "job", data: {id: 1}}]},
    outputTokens: {dst: [{type: "job", data: {id: 1}}]},
    error: null,
    metadata: {},
    timestamps: {firedAt: "2026-01-01T00:00:00Z"},
  };
}

const net = {
  name: "lane",
  places: [
    {name: "src", accepts: ["job"]},
    {name: "dst", accepts: ["job"]},
  ],
  transitions: [{name: "move"}],
  arcs: [],
};

let databases = 0;

function options(instance = "lane-1") {
  databases += 1;
  return {databaseName: `journal-${databases}`, instance, indexedDB};
}

test("indexeddb journal buffers synchronously and commits on flush", async () => {
  // given: a ready journal
  const opened = options();
  const journal = await openIndexedDbJournal(opened);
  const record = firing();

  // when: one firing is accepted and not yet flushed
  journal.recordFiring(record);
  const visible = journal.records();
  const durable = await readIndexedDbEvents(opened);

  // then: the caller can read it, and the database cannot
  assert.equal(visible.length, 1);
  assert.equal(visible[0].kind, "firing");
  assert.equal(visible[0].sequence, 0);
  assert.equal(visible[0].transition, "move");
  assert.deepEqual(durable, []);

  // when: flush commits
  await journal.flush();
  const stored = await readIndexedDbEvents(opened);

  // then: the committed row is the replay input
  assert.equal(stored.length, 1);
  assert.equal(stored[0].kind, "firing");
  assert.equal(stored[0].payload.transition, "move");
  assert.equal(stored[0].seq, 0);
  const marking = replayEvents(net, stored, {});
  assert.deepEqual(marking.dst, [{type: "job", data: {id: 1}}]);
});

test("indexeddb journal reopens from committed rows and continues the sequence", async () => {
  // given: a flushed firing plus an unflushed injection
  const opened = options();
  const first = await openIndexedDbJournal(opened);
  first.recordNetRevision({name: "lane"});
  first.recordFiring(firing());
  first.recordTrace({event: "handler_started", firingId: "lane/move/0"});
  first.recordRuntime({event: "suppressed", detail: "late"});
  await first.flush();
  first.recordInjection({
    injectionId: "lane/@inject/dst/1",
    netId: "lane",
    place: "dst",
    attempt: 1,
    kind: "inject",
    tokens: [{type: "job", data: {id: 2}}],
    replaced: [],
    timestamps: {firedAt: "2026-01-01T00:00:01Z"},
  });

  // when: another opener reads before the injection is flushed, then close flushes it
  const early = await openIndexedDbJournal(opened);
  const earlyKinds = early.records().map((record) => record.kind);
  await first.close();
  const reopened = await openIndexedDbJournal(opened);
  reopened.recordDepositViolation(firing("drop"));
  await reopened.flush();
  await reopened.close();

  // then: the early opener missed the unflushed injection, and the next sequence is 5
  assert.deepEqual(earlyKinds, ["net_revision", "firing", "trace", "runtime"]);
  const records = reopened.records();
  assert.deepEqual(records.map((record) => record.kind), [
    "net_revision",
    "firing",
    "trace",
    "runtime",
    "injection",
    "deposit_violation",
  ]);
  assert.deepEqual(records.map((record) => record.sequence), [0, 1, 2, 3, 4, 5]);
  assert.equal(typeof records[0].recorded_at, "string");
  const events = await readIndexedDbEvents(opened);
  assert.equal(events[4].kind, "injection");
  assert.equal(events[4].payload.kind, "inject");
  const marking = replayEvents(net, events, {});
  assert.deepEqual(marking.dst, [
    {type: "job", data: {id: 1}},
    {type: "job", data: {id: 2}},
  ]);
  assert.deepEqual(await knownIndexedDbInstances(opened), ["lane-1"]);
});

test("indexeddb records are fresh copies and recording waits until ready", async () => {
  // given: one stored firing
  const opened = options();
  const journal = await openIndexedDbJournal(opened);
  journal.recordFiring(firing());
  await journal.flush();

  // when: a caller mutates the read-back object
  const records = journal.records();
  records[0].transition = "mutated";

  // then: the next read still has the stored transition
  assert.equal(journal.records()[0].transition, "move");

  // and: a journal that has not opened refuses a record
  const {IndexedDbJournal} = await import("../dist/index.js");
  const closed = new IndexedDbJournal(options("other"));
  assert.throws(() => closed.recordFiring(firing()), /not ready/);
  await closed.close();
  assert.throws(() => closed.recordTrace({event: "handler_started"}), /closed/);
});

test("indexeddb records throw until ready and stay readable after close", async () => {
  // given: a journal that has not opened, and a database that already holds one firing
  const {IndexedDbJournal} = await import("../dist/index.js");
  const empty = new IndexedDbJournal(options("empty-ready"));
  const stored = options("stored-ready");
  const writer = await openIndexedDbJournal(stored);
  writer.recordFiring(firing());
  await writer.close();
  const journal = new IndexedDbJournal(stored);

  // then: records() throws before the load, and isReady is false
  assert.equal(empty.isReady, false);
  assert.throws(
    () => empty.records(),
    /IndexedDbJournal is not ready; await ready\(\) or openIndexedDbJournal\(\) before reading records/,
  );
  assert.equal(journal.isReady, false);
  assert.throws(() => journal.records(), /before reading records/);

  // when: ready() loads the committed firing
  await empty.ready();
  await journal.ready();

  // then: an empty store lists nothing, and the stored firing is visible
  assert.equal(empty.isReady, true);
  assert.deepEqual(empty.records(), []);
  assert.equal(journal.isReady, true);
  assert.equal(journal.records()[0].transition, "move");
  assert.equal(journal.records()[0].sequence, 0);

  // when: close flushes one more firing and drops the connection
  journal.recordFiring(firing("drop"));
  await journal.close();
  await empty.close();

  // then: the loaded rows stay readable, and isReady stays true
  assert.equal(journal.isReady, true);
  assert.deepEqual(journal.records().map((record) => record.transition), ["move", "drop"]);
  assert.equal(empty.isReady, true);
  assert.deepEqual(empty.records(), []);
  assert.throws(() => journal.recordTrace({event: "handler_started"}), /closed/);

  // and: close() itself loads a journal that never called ready()
  const closing = new IndexedDbJournal(stored);
  assert.equal(closing.isReady, false);
  await closing.close();
  assert.equal(closing.isReady, true);
  assert.deepEqual(closing.records().map((record) => record.sequence), [0, 1]);

  // and: openIndexedDbJournal returns a journal that is already ready
  const reopened = await openIndexedDbJournal(stored);
  assert.equal(reopened.isReady, true);
  assert.deepEqual(reopened.records().map((record) => record.sequence), [0, 1]);
  await reopened.close();
  assert.equal(reopened.isReady, true);
  assert.equal(reopened.records()[1].transition, "drop");
});

test("indexeddb instances keep separate sequences in one database", async () => {
  // given: two instances of one database
  const databaseName = `journal-shared-${databases}`;
  databases += 1;
  const shared = {databaseName, indexedDB};
  const left = await openIndexedDbJournal({...shared, instance: "left"});
  const right = await openIndexedDbJournal({...shared, instance: "right"});

  // when: each records once
  left.recordFiring(firing("left"));
  right.recordFiring(firing("right"));
  await left.flush();
  await right.flush();

  // then: each sequence starts at 0
  assert.deepEqual(left.records().map((record) => record.sequence), [0]);
  assert.deepEqual(right.records().map((record) => record.sequence), [0]);
  assert.deepEqual(await knownIndexedDbInstances(shared), ["left", "right"]);
  await left.close();
  await right.close();
});
