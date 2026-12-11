/**
 * A restarted Runtime continues firing and injection attempt counters.
 *
 * The id text stays `<net>/<transition>/<attempt>` and
 * `<net>/@inject/<place>/<attempt>`. The continued ids below match the
 * Python restart test. A new JsonlJournal cannot continue: flush writes a
 * fresh file and does not read it back.
 */

import assert from "node:assert/strict";
import {mkdtempSync, readdirSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {indexedDB} from "fake-indexeddb";

import {HandlerRegistry} from "@velocitron/engine";
import {
  DurableJournal,
  InMemoryJournal,
  IndexedDbJournal,
  JsonlJournal,
  openDatabase,
  openIndexedDbJournal,
  replayRecords,
} from "../../../journal/typescript/dist/node.js";
import {Runtime, TokenArrival} from "../dist/index.js";

const FIRING_IDS = ["runtime/work/0", "runtime/work/1", "runtime/work/6"];
const INJECTION_IDS = [
  "runtime/@inject/inbox/0",
  "runtime/@inject/inbox/1",
  "runtime/@inject/inbox/2",
];
const HANDLER_ATTEMPTS = [0, 1, 6];
const CRASHED_FIRING = "runtime/work/5";

const celAdapter = {
  compile(source) {
    return source;
  },
  evaluate() {
    return false;
  },
};

const futureCel = {
  compile(source) {
    return source;
  },
  evaluate(compiled, data) {
    if (compiled === "later") return Number(data.clock.now) + 1000;
    return false;
  },
};

const clock = {
  now() {
    return 10;
  },
  sleepUntil() {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 60_000);
      timer.unref();
    });
  },
};

let databases = 0;

function idbOptions() {
  databases += 1;
  return {databaseName: `runtime-restart-${databases}`, instance: "runtime", indexedDB};
}

function net() {
  return {
    name: "runtime",
    places: [
      {name: "inbox", accepts: ["job"]},
      {name: "outbox", accepts: ["job"]},
    ],
    transitions: [{name: "work", handler: "work", guard: "once"}],
    arcs: [
      {from: {place: "inbox"}, to: {transition: "work"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "work"}, to: {place: "outbox"}, produce: {type: "job", destination: "outbox"}},
    ],
    initialMarking: {},
  };
}

function workHandler(seen) {
  return async (input) => {
    seen.push(input.firingContext.attempt);
    const token = input.inputTokens.inbox[0];
    return {
      status: "completed",
      outputTokens: {outbox: [{type: "job", data: {...token.data, done: true}}]},
      error: null,
      metadata: {},
    };
  };
}

function guard(seen) {
  return (input) => {
    seen.push(input.firingContext.attempt);
    return true;
  };
}

function runtimeFor(journal, handlerAttempts, guardAttempts, options = {}) {
  const registry = new HandlerRegistry();
  registry.registerGuard("once", guard(guardAttempts));
  return new Runtime({
    net: options.net ?? net(),
    handlers: options.handlers ?? {work: {handler: workHandler(handlerAttempts), lane: "main"}},
    lanes: {main: 1},
    journal,
    registry,
    marking: options.marking,
    celAdapter: options.celAdapter ?? celAdapter,
    clock: options.clock,
  });
}

function trace(firingId) {
  return {
    event: "tokens_reserved",
    netId: "runtime",
    firingId,
    transition: "work",
    handler: "work",
    method: null,
    at: "2026-01-01T00:00:00.000Z",
    status: null,
    result: null,
    error: null,
  };
}

function runtimeRow(firingId) {
  return {
    event: firingId === null ? "source_failed" : "suppressed",
    netId: "runtime",
    firingId,
    source: firingId === null ? "feed" : null,
    detail: "late",
  };
}

function listed(journal) {
  const reader = journal.records;
  return typeof reader === "function" ? reader.call(journal) : reader;
}

function firingRecordIds(records) {
  const found = [];
  for (const record of records) {
    if ("event" in record || "injectionId" in record) continue;
    if (typeof record.firingId === "string") found.push(record.firingId);
  }
  return found;
}

function injectionIds(records) {
  const found = [];
  for (const record of records) {
    if (typeof record.injectionId === "string") found.push(record.injectionId);
  }
  return found;
}

async function fireJobs(runtime, jobs) {
  await runtime.start();
  for (const job of jobs) {
    await runtime.inject(new TokenArrival("inbox", {type: "job", data: {n: job}}));
    await runtime.waitIdle();
  }
  await runtime.stop();
}

function assertContinued(records, handlerAttempts, guardAttempts, guardBefore) {
  assert.deepEqual(firingRecordIds(records), FIRING_IDS);
  assert.deepEqual(injectionIds(records), INJECTION_IDS);
  assert.deepEqual(handlerAttempts, HANDLER_ATTEMPTS);
  assert.ok(guardBefore > 0);
  assert.equal(Math.max(...guardAttempts.slice(0, guardBefore)), 1);
  const after = guardAttempts.slice(guardBefore);
  assert.ok(after.length > 0);
  assert.deepEqual([...new Set(after)], [6]);
  const crashed = records.find((record) => (
    record.event === "tokens_reserved" && record.firingId === CRASHED_FIRING
  ));
  const continued = records.find((record) => (
    record.firingId === "runtime/work/6" && !("event" in record)
  ));
  assert.ok(crashed !== undefined && continued !== undefined);
  assert.ok(continued.sequence > crashed.sequence);
  assert.deepEqual(records.map((record) => record.sequence), [...records.keys()].map((_, index) => index));
}

function mixedRows() {
  return [
    {firingId: "custom", attempt: 4, status: "completed", transition: "work", kind: "firing"},
    {firingId: "runtime/work/1", attempt: 1, status: "failed", transition: "work", kind: "deposit_violation"},
    {event: "tokens_reserved", firingId: "runtime/work/2", kind: "trace"},
    {event: "suppressed", firingId: "runtime/work/3", kind: "runtime", detail: "late"},
    {event: "source_failed", firingId: null, kind: "runtime", detail: "down"},
    {injectionId: "runtime/@inject/inbox/2", kind: "inject", place: "inbox"},
    {injectionId: "runtime/@inject/clock/0", attempt: 0, kind: "injection", place: "clock"},
    {name: "runtime", places: [], kind: "net_revision"},
  ];
}

class MethodListing {
  constructor(rows) {
    this.rows = rows.map((row) => ({...row}));
  }

  records() {
    return this.rows.map((row) => ({...row}));
  }

  recordFiring(record) {
    this.rows.push({...record});
  }

  recordDepositViolation(record) {
    this.rows.push({...record});
  }

  recordInjection(record) {
    this.rows.push({...record});
  }

  recordTrace(record) {
    this.rows.push({...record});
  }

  recordRuntime(record) {
    this.rows.push({...record});
  }
}

class GetterListing {
  constructor(rows) {
    this.rows = rows.map((row) => ({...row}));
  }

  get records() {
    return this.rows.map((row) => ({...row}));
  }

  recordFiring(record) {
    this.rows.push({...record});
  }

  recordDepositViolation(record) {
    this.rows.push({...record});
  }

  recordInjection(record) {
    this.rows.push({...record});
  }

  recordTrace(record) {
    this.rows.push({...record});
  }

  recordRuntime(record) {
    this.rows.push({...record});
  }
}

class BareJournal {
  recordFiring() {}

  recordDepositViolation() {}

  recordInjection() {}
}

test("sqlite restart continues firing and injection ids", async () => {
  // given: a committed session, then a reserved firing that never settled
  const directory = mkdtempSync(join(tmpdir(), "velocitron-runtime-"));
  const path = join(directory, "events.db");
  const handlerAttempts = [];
  const guardAttempts = [];
  const firstJournal = new DurableJournal(openDatabase(path), "runtime");
  await fireJobs(runtimeFor(firstJournal, handlerAttempts, guardAttempts), [1, 2]);
  firstJournal.recordTrace(trace(CRASHED_FIRING));
  const guardBefore = guardAttempts.length;

  // when: a new Runtime is built on the reopened journal
  const secondJournal = new DurableJournal(openDatabase(path), "runtime");
  const marking = replayRecords(net(), secondJournal.records());
  await fireJobs(
    runtimeFor(secondJournal, handlerAttempts, guardAttempts, {marking}),
    [3],
  );

  // then: ids continue after the crashed attempt, and the guard sees that number
  assertContinued(secondJournal.records(), handlerAttempts, guardAttempts, guardBefore);
});

test("same in-memory journal continues ids", async () => {
  // given: one journal object that still holds its buffer, plus an unsettled firing
  const journal = new InMemoryJournal();
  const handlerAttempts = [];
  const guardAttempts = [];
  await fireJobs(runtimeFor(journal, handlerAttempts, guardAttempts), [1, 2]);
  journal.recordTrace(trace(CRASHED_FIRING));
  journal.recordRuntime(runtimeRow("runtime/work/4"));
  const guardBefore = guardAttempts.length;

  // when: a new Runtime reads that same object
  await fireJobs(
    runtimeFor(journal, handlerAttempts, guardAttempts, {
      marking: replayRecords(net(), listed(journal)),
    }),
    [3],
  );

  // then: the continued ids match the sqlite restart
  assertContinued(listed(journal), handlerAttempts, guardAttempts, guardBefore);
});

test("an unready indexeddb journal throws instead of restarting at zero", async () => {
  // given: committed firing and injection attempts, then a journal that has not opened
  const options = idbOptions();
  const planted = await openIndexedDbJournal(options);
  planted.recordTrace(trace("runtime/work/3"));
  planted.recordInjection({
    injectionId: "runtime/@inject/inbox/2",
    netId: "runtime",
    place: "inbox",
    attempt: 2,
    kind: "inject",
    tokens: [{type: "job", data: {n: 1}}],
    replaced: [],
    timestamps: {firedAt: "2026-01-01T00:00:00.000Z"},
  });
  await planted.close();
  const journal = new IndexedDbJournal(options);
  assert.equal(journal.isReady, false);

  // then: construction throws and does not treat the unloaded journal as empty
  assert.throws(() => runtimeFor(journal, [], []), /not ready/);

  // when: the same journal is ready and a Runtime fires
  await journal.ready();
  const seen = [];
  await fireJobs(runtimeFor(journal, seen, []), [1]);

  // then: both counters continue, so attempt 0 is not issued again
  assert.equal(journal.isReady, true);
  assert.deepEqual(seen, [4]);
  assert.deepEqual(firingRecordIds(journal.records()), ["runtime/work/4"]);
  assert.deepEqual(injectionIds(journal.records()), [
    "runtime/@inject/inbox/2",
    "runtime/@inject/inbox/3",
  ]);
  await journal.close();

  // and: openIndexedDbJournal is ready before the next Runtime reads it
  const reopened = await openIndexedDbJournal(options);
  const continued = [];
  await fireJobs(runtimeFor(reopened, continued, []), [1]);
  assert.equal(reopened.isReady, true);
  assert.deepEqual(continued, [5]);
  assert.deepEqual(firingRecordIds(reopened.records()), ["runtime/work/4", "runtime/work/5"]);
  assert.deepEqual(injectionIds(reopened.records()), [
    "runtime/@inject/inbox/2",
    "runtime/@inject/inbox/3",
    "runtime/@inject/inbox/4",
  ]);
  await reopened.close();
});

test("indexeddb restart continues firing and injection ids", async () => {
  // given: a flushed database, then a reserved firing that never settled
  const options = idbOptions();
  const handlerAttempts = [];
  const guardAttempts = [];
  const firstJournal = await openIndexedDbJournal(options);
  await fireJobs(runtimeFor(firstJournal, handlerAttempts, guardAttempts), [1, 2]);
  firstJournal.recordTrace(trace(CRASHED_FIRING));
  const guardBefore = guardAttempts.length;
  await firstJournal.close();

  // when: a new Runtime is built after ready() on the reopened database
  const secondJournal = await openIndexedDbJournal(options);
  const marking = replayRecords(net(), secondJournal.records());
  await fireJobs(
    runtimeFor(secondJournal, handlerAttempts, guardAttempts, {marking}),
    [3],
  );

  // then: ids and the journal sequence both continue
  assertContinued(secondJournal.records(), handlerAttempts, guardAttempts, guardBefore);
  await secondJournal.close();
});

test("a new jsonl journal does not read flushed files", async () => {
  // given: a flushed file that holds runtime/work/0
  const directory = mkdtempSync(join(tmpdir(), "velocitron-runtime-"));
  const prefix = join(directory, "run");
  const first = new JsonlJournal(prefix);
  const handlerAttempts = [];
  await fireJobs(runtimeFor(first, handlerAttempts, []), [1]);
  first.flush();
  const written = readdirSync(directory).filter((name) => name.startsWith("run-") && name.endsWith(".jsonl"));
  assert.equal(written.length, 1);
  assert.match(readFileSync(join(directory, written[0]), "utf8"), /runtime\/work\/0/);
  assert.deepEqual(handlerAttempts, [0]);

  // when: a new JsonlJournal is built with the same prefix
  const second = new JsonlJournal(prefix);
  assert.deepEqual(second.records(), []);
  const secondAttempts = [];
  await fireJobs(runtimeFor(second, secondAttempts, []), [1]);

  // then: the new journal's own buffer starts at 0 and never loaded the file
  assert.notDeepEqual(second.records(), []);
  assert.deepEqual(firingRecordIds(second.records()), ["runtime/work/0"]);
  assert.deepEqual(injectionIds(second.records()), ["runtime/@inject/inbox/0"]);
  assert.deepEqual(secondAttempts, [0]);
  assert.deepEqual(firingRecordIds(first.records()), ["runtime/work/0"]);
});

test("empty and unreadable journals start at zero", async () => {
  // given: no journal, a journal without records, and two empty stores
  const directory = mkdtempSync(join(tmpdir(), "velocitron-runtime-"));
  const durable = new DurableJournal(openDatabase(join(directory, "events.db")), "runtime");
  const memory = new InMemoryJournal();
  const cases = [
    [undefined, []],
    [new BareJournal(), []],
    [memory, []],
    [durable, []],
  ];

  // when: each Runtime fires once
  for (const [journal, seen] of cases) {
    await fireJobs(runtimeFor(journal, seen, []), [1]);
  }

  // then: the handler saw attempt 0, and stored ids use that attempt
  assert.deepEqual(cases.map(([, seen]) => seen), [[0], [0], [0], [0]]);
  assert.deepEqual(firingRecordIds(listed(memory)), ["runtime/work/0"]);
  assert.deepEqual(injectionIds(listed(memory)), ["runtime/@inject/inbox/0"]);
  assert.deepEqual(firingRecordIds(durable.records()), ["runtime/work/0"]);
  assert.deepEqual(injectionIds(durable.records()), ["runtime/@inject/inbox/0"]);
});

test("reopened sqlite trace without a firing record stays used", async () => {
  // given: a durable trace for attempt 3 and no firing record
  const directory = mkdtempSync(join(tmpdir(), "velocitron-runtime-"));
  const path = join(directory, "events.db");
  new DurableJournal(openDatabase(path), "runtime").recordTrace(trace("runtime/work/3"));
  const journal = new DurableJournal(openDatabase(path), "runtime");
  assert.equal(journal.records()[0].kind, "trace");
  assert.equal(Object.hasOwn(journal.records()[0], "attempt"), false);

  // when: a new Runtime fires on the reopened journal
  const seen = [];
  await fireJobs(runtimeFor(journal, seen, []), [1]);

  // then: the next firing is attempt 4 and the injection counter is still 0
  assert.deepEqual(seen, [4]);
  assert.deepEqual(firingRecordIds(journal.records()), ["runtime/work/4"]);
  assert.deepEqual(injectionIds(journal.records()), ["runtime/@inject/inbox/0"]);
});

test("reopened indexeddb trace without a firing record stays used", async () => {
  // given: a committed trace for attempt 3 and no firing record
  const options = idbOptions();
  const planted = await openIndexedDbJournal(options);
  planted.recordTrace(trace("runtime/work/3"));
  await planted.close();
  const journal = await openIndexedDbJournal(options);
  assert.equal(journal.records()[0].kind, "trace");
  assert.equal(Object.hasOwn(journal.records()[0], "attempt"), false);

  // when: a new Runtime fires after ready()
  const seen = [];
  await fireJobs(runtimeFor(journal, seen, []), [1]);

  // then: the next firing is attempt 4 and the injection counter is still 0
  assert.deepEqual(seen, [4]);
  assert.deepEqual(firingRecordIds(journal.records()), ["runtime/work/4"]);
  assert.deepEqual(injectionIds(journal.records()), ["runtime/@inject/inbox/0"]);
  await journal.close();
});

test("runtime record without a firing record counts", async () => {
  // given: a suppressed firing at attempt 3 and an injection id with no attempt field
  const journal = new InMemoryJournal();
  journal.recordRuntime(runtimeRow("runtime/work/3"));
  journal.recordRuntime(runtimeRow(null));
  journal.recordInjection({
    injectionId: "runtime/@inject/clock/2",
    netId: "runtime",
    place: "clock",
    kind: "update",
    tokens: [],
    replaced: [],
    timestamps: {firedAt: "2026-01-01T00:00:00.000Z"},
  });
  const seen = [];

  // when: the Runtime fires once
  await fireJobs(runtimeFor(journal, seen, []), [1]);

  // then: the two counters moved independently
  assert.deepEqual(seen, [4]);
  assert.deepEqual(firingRecordIds(listed(journal)), ["runtime/work/4"]);
  assert.deepEqual(injectionIds(listed(journal)), [
    "runtime/@inject/clock/2",
    "runtime/@inject/inbox/3",
  ]);
});

test("mixed record shapes seed both counters", async () => {
  // given: firing, deposit, trace, runtime, injection, and net-revision rows
  for (const journal of [new MethodListing(mixedRows()), new GetterListing(mixedRows())]) {
    const seen = [];
    const guardSeen = [];

    // when: one firing is admitted
    await fireJobs(runtimeFor(journal, seen, guardSeen), [1]);

    // then: attempt 4 on a suffix-less id wins, and the injection suffix wins
    const records = listed(journal);
    assert.deepEqual(seen, [5]);
    assert.ok(guardSeen.length > 0);
    assert.deepEqual([...new Set(guardSeen)], [5]);
    assert.equal(firingRecordIds(records).at(-1), "runtime/work/5");
    assert.equal(injectionIds(records).at(-1), "runtime/@inject/inbox/3");
  }
});

test("timer clock injection continues after restart", async () => {
  // given: a timer whose maturity is still ahead of the clock
  const timerNet = {
    name: "runtime",
    places: [{name: "clock", accepts: ["tick"]}],
    transitions: [{
      name: "wait",
      handler: "wait",
      timer: {clock: "clock", cel: "hold", maturity: "later"},
    }],
    arcs: [],
    initialMarking: {},
  };
  const handlers = {
    wait: {
      handler: async () => {
        throw new Error("timer transition fired");
      },
      lane: "main",
    },
  };
  const journal = new InMemoryJournal();

  async function once(marking) {
    const runtime = runtimeFor(journal, [], [], {
      net: timerNet,
      handlers,
      marking,
      celAdapter: futureCel,
      clock,
    });
    await runtime.start();
    await runtime.stop();
  }

  // when: two Runtimes each seed an empty clock place on the same journal
  await once(undefined);
  await once({});

  // then: the second bootstrap continues at attempt 1
  assert.deepEqual(injectionIds(listed(journal)), [
    "runtime/@inject/clock/0",
    "runtime/@inject/clock/1",
  ]);
  assert.deepEqual(firingRecordIds(listed(journal)), []);
});
