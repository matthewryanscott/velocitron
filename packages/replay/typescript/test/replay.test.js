import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {indexedDB} from "fake-indexeddb";

import {Engine, HandlerRegistry} from "@velocitron/engine";
import {netDocument, SYNTH_HANDLER} from "@velocitron/netbase";
import {IndexedDbJournal} from "../../../journal/typescript/dist/index.js";
import {
  Divergence,
  ReplayBase,
  ReplayCursor,
  ReplayNetMismatch,
  ReplayOrderError,
  ReplayResult,
  replayRun,
} from "../dist/index.js";

const adapter = {
  compile(source) {
    return source;
  },
  evaluate() {
    return false;
  },
};

function moveNet(handler = "move") {
  return {
    name: "move",
    places: [
      {name: "src", accepts: ["job"]},
      {name: "dst", accepts: ["job"]},
    ],
    transitions: [{name: "move", ...(handler === undefined ? {} : {handler})}],
    arcs: [
      {
        from: {place: "src"},
        to: {transition: "move"},
        consume: {type: "job", mode: "consume", weight: 1},
      },
      {
        from: {transition: "move"},
        to: {place: "dst"},
        produce: {type: "job", destination: "dst"},
      },
    ],
    initialMarking: {src: [{type: "job", data: {n: 1}}]},
  };
}

function abNet() {
  return {
    name: "ab_net",
    places: [
      {name: "src", accepts: ["task"]},
      {name: "a_out", accepts: ["task"]},
      {name: "b_out", accepts: ["task"]},
    ],
    transitions: [
      {name: "a", handler: "a"},
      {name: "b", handler: "b"},
    ],
    arcs: ["a", "b"].flatMap((name) => [
      {
        from: {place: "src"},
        to: {transition: name},
        consume: {type: "task", mode: "consume", weight: 1},
      },
      {
        from: {transition: name},
        to: {place: `${name}_out`},
        produce: {type: "task", destination: `${name}_out`},
      },
    ]),
    initialMarking: {src: [{type: "task", data: {n: 1}}]},
  };
}

function injectNet() {
  return {
    name: "inject_net",
    places: [
      {name: "gate", accepts: ["task"]},
      {name: "out_a", accepts: ["task"]},
      {name: "arrivals", accepts: ["signal"]},
      {name: "out_b", accepts: ["signal"]},
    ],
    transitions: [
      {name: "a", handler: "a"},
      {name: "b", handler: "b"},
    ],
    arcs: [
      {
        from: {place: "gate"},
        to: {transition: "a"},
        consume: {type: "task", mode: "consume", weight: 1},
      },
      {
        from: {transition: "a"},
        to: {place: "out_a"},
        produce: {type: "task", destination: "out_a"},
      },
      {
        from: {place: "arrivals"},
        to: {transition: "b"},
        consume: {type: "signal", mode: "consume", weight: 1},
      },
      {
        from: {transition: "b"},
        to: {place: "out_b"},
        produce: {type: "signal", destination: "out_b"},
      },
    ],
    initialMarking: {gate: [{type: "task", data: {n: 1}}]},
  };
}

function guardedNet() {
  return {
    name: "guarded_net",
    places: [
      {name: "src", accepts: ["task"]},
      {name: "dst", accepts: ["task"]},
    ],
    transitions: [{name: "t", handler: "t", guard: "the_guard"}],
    arcs: [
      {
        from: {place: "src"},
        to: {transition: "t"},
        consume: {type: "task", mode: "consume", weight: 1},
      },
      {
        from: {transition: "t"},
        to: {place: "dst"},
        produce: {type: "task", destination: "dst"},
      },
    ],
    initialMarking: {src: [{type: "task", data: {n: 0}}]},
  };
}

function predicateNet() {
  return {
    name: "predicate_net",
    places: [
      {name: "src", accepts: ["job"]},
      {name: "dst", accepts: ["job"]},
    ],
    transitions: [{name: "move", handler: "move"}],
    arcs: [
      {
        from: {place: "src"},
        to: {transition: "move"},
        consume: {
          type: "job",
          mode: "consume",
          weight: 1,
          predicate: {handler: "keep"},
        },
      },
      {
        from: {transition: "move"},
        to: {place: "dst"},
        produce: {type: "job", destination: "dst"},
      },
    ],
    initialMarking: {src: [{type: "job", data: {n: 1}}]},
  };
}

class TapeJournal {
  constructor(name = "TapeJournal") {
    this.rows = [];
    Object.defineProperty(this, "constructor", {value: {name}});
  }

  #append(record) {
    this.rows.push({...record, sequence: this.rows.length});
  }

  recordFiring(record) {
    this.#append(record);
  }

  recordDepositViolation(record) {
    this.#append(record);
  }

  recordInjection(record) {
    this.#append(record);
  }

  recordTrace(record) {
    this.#append(record);
  }

  recordNetRevision(document) {
    this.#append(document);
  }

  records() {
    return this.rows.map((row) => ({...row}));
  }
}

function passthrough(source, destination) {
  return (input) => ({
    status: "completed",
    outputTokens: {[destination]: input.inputTokens[source]},
    error: null,
    metadata: {},
  });
}

function runReplay(net, records, options = {}) {
  const cursor = options.cursor ?? new ReplayCursor(records, options.cursorOptions);
  const replay = new ReplayBase(cursor, {mode: options.mode, live: options.live});
  const registry = options.registry ?? new HandlerRegistry();
  return replayRun(net, replay, registry, cursor, {
    mode: options.mode,
    marking: options.marking,
    journal: options.journal,
    policy: options.policy,
    maxConsecutiveFailures: options.maxConsecutiveFailures,
    allowSameJournal: options.allowSameJournal,
    celAdapter: adapter,
  });
}

describe("strict and compare replay", () => {
  it("answers a recorded run from the tape", () => {
    // given: a recorded move whose handler produced a different token
    const net = moveNet();
    const registry = new HandlerRegistry();
    let called = 0;
    registry.registerTransition("move", () => {
      called += 1;
      return {
        status: "completed",
        outputTokens: {dst: [{type: "job", data: {done: true}}]},
        error: null,
        metadata: {},
      };
    });
    const recording = new TapeJournal();
    const engine = new Engine(registry, {journal: recording, celAdapter: adapter});
    const start = {src: [{type: "job", data: {n: 1}}]};
    const recorded = engine.advance(net, start);

    // when: the same tape is replayed without that handler
    const result = runReplay(net, recording.records(), {marking: start});

    // then: the marking matches and the user handler was not called again
    assert.equal(called, 1);
    assert.equal(result.netMatches, null);
    assert.equal(result.divergence, null);
    assert.equal(result.steps, 1);
    assert.deepEqual(result.finalMarking.dst, recorded.dst);
    assert.deepEqual(result.finalMarking.dst, [{type: "job", data: {done: true}}]);
    assert.ok(result instanceof ReplayResult);
  });

  it("raises ReplayOrderError out of fire and writes no failed record", () => {
    // given: a recording where a fired, and a policy that picks b
    const net = abNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("a", passthrough("src", "a_out"));
    registry.registerTransition("b", passthrough("src", "b_out"));
    const recording = new TapeJournal();
    const engine = new Engine(registry, {journal: recording, celAdapter: adapter});
    engine.fire(net, net.initialMarking, "a", {attempt: 0});
    const replayJournal = new TapeJournal();
    const replayRegistry = new HandlerRegistry();
    replayRegistry.registerFiringPolicy("b-first", (input) => (
      input.enabledTransitions.includes("b") ? "b" : input.enabledTransitions[0] ?? null
    ));

    // when: strict replay lets the policy choose b
    assert.throws(
      () => runReplay(net, recording.records(), {
        registry: replayRegistry,
        journal: replayJournal,
        policy: "b-first",
      }),
      (error) => {
        assert.ok(error instanceof ReplayOrderError);
        assert.equal(error.expected, "ab_net/a/0");
        assert.equal(error.got, "ab_net/b/0");
        assert.equal(typeof error.sequence, "number");
        return true;
      },
    );

    // then: the sink has no firing whose error is ReplayOrderError
    const firings = replayJournal.records().filter((record) => (
      "firingId" in record && !("event" in record)
    ));
    assert.equal(firings.length, 0);
  });

  it("stops at the first firing-order divergence in compare mode", () => {
    // given: the same a-then-b opportunity, recorded as a
    const net = abNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("a", passthrough("src", "a_out"));
    registry.registerTransition("b", passthrough("src", "b_out"));
    const recording = new TapeJournal();
    new Engine(registry, {journal: recording, celAdapter: adapter})
      .fire(net, net.initialMarking, "a", {attempt: 0});
    const replayRegistry = new HandlerRegistry();
    replayRegistry.registerFiringPolicy("b-first", (input) => (
      input.enabledTransitions.includes("b") ? "b" : input.enabledTransitions[0] ?? null
    ));

    // when: compare mode picks b
    const result = runReplay(net, recording.records(), {
      mode: "compare",
      registry: replayRegistry,
      policy: "b-first",
    });

    // then: the first divergence is the order break and the marking is unchanged
    assert.ok(result.divergence instanceof Divergence);
    assert.equal(result.divergence.kind, "firing_order");
    assert.equal(result.divergence.expected, "ab_net/a/0");
    assert.equal(result.divergence.got, "ab_net/b/0");
    assert.equal(result.steps, 1);
    assert.deepEqual(result.finalMarking.src, net.initialMarking.src);
    assert.equal(result.finalMarking.b_out, undefined);
  });

  it("re-injects a recorded arrival between firings", () => {
    // given: fire a, inject a signal, fire b
    const net = injectNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("a", passthrough("gate", "out_a"));
    registry.registerTransition("b", passthrough("arrivals", "out_b"));
    const recording = new TapeJournal();
    const engine = new Engine(registry, {journal: recording, celAdapter: adapter});
    let current = net.initialMarking;
    current = engine.fire(net, current, "a", {attempt: 0}).marking;
    current = engine.inject(net, current, "arrivals", {type: "signal", data: {n: 1}}, {attempt: 1}).marking;
    const recorded = engine.fire(net, current, "b", {attempt: 2}).marking;

    // when: the tape is replayed
    const replayJournal = new TapeJournal();
    const result = runReplay(net, recording.records(), {journal: replayJournal});

    // then: the injection sits between the two firings and the marking matches
    const rows = replayJournal.records();
    const firingIndex = (id) => rows.findIndex((row) => row.firingId === id && !("event" in row));
    const injectionIndex = rows.findIndex((row) => "injectionId" in row);
    assert.ok(injectionIndex > firingIndex("inject_net/a/0"));
    assert.ok(injectionIndex < firingIndex("inject_net/b/2"));
    assert.equal(rows[injectionIndex].place, "arrivals");
    assert.equal(rows[injectionIndex].attempt, 1);
    assert.equal(rows[injectionIndex].kind, "inject");
    assert.deepEqual(result.finalMarking.out_b, recorded.out_b);
    assert.equal(result.steps, 2);
  });

  it("replays a recorded failure and then the transition the budget allows", () => {
    // given: a fails once and b completes under a budget of one
    const net = abNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("a", () => ({
      status: "failed",
      outputTokens: {},
      error: {type: "SpeakerMuted", message: "no sound card"},
      metadata: {},
    }));
    registry.registerTransition("b", passthrough("src", "b_out"));
    const recording = new TapeJournal();
    const engine = new Engine(registry, {
      journal: recording,
      celAdapter: adapter,
      maxConsecutiveFailures: 1,
    });
    engine.advance(net, net.initialMarking);

    // when: the tape is replayed with the same budget
    const result = runReplay(net, recording.records(), {maxConsecutiveFailures: 1});

    // then: only b deposited, and the recorded error was the failure
    assert.deepEqual(result.finalMarking.b_out, [{type: "task", data: {n: 1}}]);
    assert.equal(result.finalMarking.a_out, undefined);
    assert.equal(result.steps, 2);
  });
});

describe("guards, predicates, and a live answer", () => {
  it("answers a guard from the tape", () => {
    // given: a guarded transition whose guard accepted
    const net = guardedNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("t", passthrough("src", "dst"));
    registry.registerGuard("the_guard", () => true);
    const recording = new TapeJournal();
    new Engine(registry, {journal: recording, celAdapter: adapter}).advance(net, net.initialMarking);
    assert.ok(recording.records().some((record) => record.event === "guard_checked" && record.result === true));

    // when: replay has no live guard
    const result = runReplay(net, recording.records());

    // then: the token lands where the tape put it
    assert.deepEqual(result.finalMarking.dst, [{type: "task", data: {n: 0}}]);
    assert.equal(result.steps, 1);
  });

  it("raises when a guard probe has no taped answer, including in compare mode", () => {
    // given: a firing record and no guard_checked record
    const net = guardedNet();
    const records = [{
      firingId: "guarded_net/t/0",
      status: "completed",
      attempt: 0,
      sequence: 1,
      outputTokens: {dst: [{type: "task", data: {n: 0}}]},
    }];

    // when / then: both modes raise before a step
    for (const mode of ["strict", "compare"]) {
      assert.throws(
        () => runReplay(net, records, {mode}),
        (error) => error instanceof ReplayOrderError && /guard_checked/.test(error.message),
      );
    }
  });

  it("raises from the predicate seam when the tape has no answer, in both modes", () => {
    // given: a predicate probe and an empty tape
    const input = {
      token: {type: "job", data: {n: 1}},
      firingContext: {firingId: "predicate_net/move/0", attempt: 0, netId: "predicate_net", timestamps: {fired_at: "t"}},
    };

    // when / then: both modes raise when there is no live predicate
    for (const mode of ["strict", "compare"]) {
      const replay = new ReplayBase(new ReplayCursor([]), {mode});
      assert.throws(
        () => replay.servePredicate("keep", input),
        (error) => error instanceof ReplayOrderError && error.got === "none on the tape",
      );
    }
  });

  it("does not surface a missing predicate through replayRun, because the engine counts it false", () => {
    // given: a predicate transition and a firing the tape recorded without a predicate answer
    const net = predicateNet();
    const records = [{
      firingId: "predicate_net/move/0",
      status: "completed",
      attempt: 0,
      sequence: 0,
      outputTokens: {dst: [{type: "job", data: {done: true}}]},
    }];

    // when: compare mode asks the engine, which degrades the raised predicate
    const result = runReplay(net, records, {mode: "compare"});

    // then: the run stops with nothing enabled and does not throw
    assert.equal(result.steps, 0);
    assert.equal(result.divergence, null);
    assert.deepEqual(result.finalMarking.src, net.initialMarking.src);
  });

  it("records a live guard that disagrees and stops", () => {
    // given: the tape's guard accepted
    const net = guardedNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("t", passthrough("src", "dst"));
    registry.registerGuard("the_guard", () => true);
    const recording = new TapeJournal();
    new Engine(registry, {journal: recording, celAdapter: adapter}).advance(net, net.initialMarking);
    const guardSequence = recording.records().find((record) => record.event === "guard_checked").sequence;

    // when: compare mode uses a live guard that refuses
    const result = runReplay(net, recording.records(), {
      mode: "compare",
      live: {guards: {the_guard: () => false}},
    });

    // then: the divergence is the guard, and the token did not move
    assert.equal(result.divergence.kind, "guard");
    assert.equal(result.divergence.expected, true);
    assert.equal(result.divergence.got, false);
    assert.equal(result.divergence.firingId, "guarded_net/t/0");
    assert.equal(result.divergence.sequence, guardSequence);
    assert.equal(result.steps, 0);
    assert.equal(result.finalMarking.dst, undefined);
  });

  it("raises in strict mode when a live guard disagrees", () => {
    // given: the same accepted guard on the tape
    const net = guardedNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("t", passthrough("src", "dst"));
    registry.registerGuard("the_guard", () => true);
    const recording = new TapeJournal();
    new Engine(registry, {journal: recording, celAdapter: adapter}).advance(net, net.initialMarking);

    // when / then: strict mode names the guard in the ordering error
    assert.throws(
      () => runReplay(net, recording.records(), {
        mode: "strict",
        live: {guards: {the_guard: () => false}},
      }),
      (error) => error instanceof ReplayOrderError && /guard/.test(error.message),
    );
  });

  it("keeps going when the live guard agrees with the tape", () => {
    // given: a guard the tape and the live function both accept
    const net = guardedNet();
    const registry = new HandlerRegistry();
    registry.registerTransition("t", passthrough("src", "dst"));
    registry.registerGuard("the_guard", () => true);
    const recording = new TapeJournal();
    new Engine(registry, {journal: recording, celAdapter: adapter}).advance(net, net.initialMarking);

    // when: compare mode replays with the same answer
    const result = runReplay(net, recording.records(), {
      mode: "compare",
      live: {guards: {the_guard: () => true}},
    });

    // then: there is no divergence
    assert.equal(result.divergence, null);
    assert.deepEqual(result.finalMarking.dst, [{type: "task", data: {n: 0}}]);
  });
});

describe("net revision", () => {
  it("matches a stamped handlerless revision and reports null without one", () => {
    // given: a handlerless net and the revision Python registration would record
    const net = {...moveNet(), transitions: [{name: "move"}]};
    const stamped = {
      ...net,
      transitions: [{...net.transitions[0], handler: `${SYNTH_HANDLER}move`}],
    };
    const recording = new TapeJournal();
    recording.recordNetRevision(netDocument(stamped));
    const registry = new HandlerRegistry();
    registry.registerTransition(`${SYNTH_HANDLER}move`, () => ({
      status: "completed",
      outputTokens: {dst: [{type: "job", data: {done: true}}]},
      error: null,
      metadata: {},
    }));
    new Engine(registry, {journal: recording, celAdapter: adapter}).advance(stamped, net.initialMarking);

    // when: replay is given the unstamped net
    const matched = runReplay(net, recording.records());
    const bare = runReplay(net, recording.records().filter((record) => !("name" in record && !("firingId" in record))));

    // then: the digests agree, and a tape with no revision says so
    assert.equal(matched.netMatches, true);
    assert.equal(matched.steps, 1);
    assert.deepEqual(matched.finalMarking.dst, [{type: "job", data: {done: true}}]);
    assert.equal(bare.netMatches, null);
  });

  it("refuses a different or unreadable revision before the first step", () => {
    // given: two revisions that are not this net
    const net = moveNet();
    const other = netDocument({...net, description: "changed"});
    const unreadable = {name: "not-a-net", sequence: 0};

    // when / then: strict mode raises and does not fire
    for (const revision of [other, unreadable]) {
      assert.throws(
        () => runReplay(net, [revision, firing("move/move/0")]),
        ReplayNetMismatch,
      );
    }
  });

  it("reports a mismatch and continues in compare mode", () => {
    // given: a revision of a different description, and a firing that still lines up
    const net = moveNet();
    const records = [
      netDocument({...net, description: "changed"}),
      firing("move/move/0"),
    ];

    // when: compare mode replays
    const result = runReplay(net, records, {mode: "compare"});

    // then: the nets do not match, and the recorded output is deposited
    assert.equal(result.netMatches, false);
    assert.equal(result.divergence, null);
    assert.equal(result.steps, 1);
    assert.deepEqual(result.finalMarking.dst, [{type: "job", data: {done: true}}]);
  });

  it("treats an unreadable revision as a mismatch without throwing in compare mode", () => {
    // given: a revision that does not parse
    const net = moveNet();
    const records = [{name: "not-a-net", sequence: 0}, firing("move/move/0")];

    // when: compare mode replays
    const result = runReplay(net, records, {mode: "compare"});

    // then: net match is false and the run still takes the step
    assert.equal(result.netMatches, false);
    assert.equal(result.steps, 1);
  });
});

describe("cursor and journal identity", () => {
  it("orders firings and names the tape position", () => {
    // given: two firing records
    const cursor = new ReplayCursor([
      {firingId: "ab/a/0", status: "completed", attempt: 0, sequence: 4},
      {firingId: "ab/b/1", status: "completed", attempt: 1, sequence: 9},
    ], {owner: "move"});

    // when: the first id matches and the second does not
    assert.equal(cursor.nextFiring("ab/a/0").status, "completed");

    // then: the error carries the tape's id, the asked id, and the sequence
    assert.throws(
      () => cursor.nextFiring("ab/b/9"),
      (error) => {
        assert.ok(error instanceof ReplayOrderError);
        assert.equal(error.expected, "ab/b/1");
        assert.equal(error.got, "ab/b/9");
        assert.equal(error.sequence, 9);
        assert.equal(error.owner, "move");
        return true;
      },
    );
  });

  it("sees an injection after a trace and reads a revision without moving", () => {
    // given: a revision, a firing, a trace, and an injection
    const revision = {name: "ab", places: [], transitions: [], arcs: []};
    const cursor = new ReplayCursor([
      revision,
      {firingId: "ab/a/0", status: "completed", attempt: 0, sequence: 1},
      {event: "handler_returned", firingId: "ab/a/0", sequence: 2},
      {injectionId: "ab/@inject/arrivals/1", place: "arrivals", attempt: 1, kind: "inject", tokens: [], sequence: 3},
    ]);

    // when: the revision is read and the firing is consumed
    assert.deepEqual(cursor.netRevision(), revision);
    assert.equal(cursor.position, 0);
    cursor.nextFiring("ab/a/0");

    // then: the injection is pending and can be consumed
    assert.equal(cursor.pendingInjection().injectionId, "ab/@inject/arrivals/1");
    assert.equal(cursor.position, 2);
    cursor.nextInjection();
    assert.equal(cursor.pendingInjection(), null);
    assert.equal(ReplayCursor.fromJournal(new TapeJournal()).netRevision(), null);
  });

  it("refuses the same DurableJournal unless the caller opts in", () => {
    // given: one DurableJournal used as the snapshot source
    const net = moveNet();
    const journal = new TapeJournal("DurableJournal");
    const registry = new HandlerRegistry();
    registry.registerTransition("move", passthrough("src", "dst"));
    new Engine(registry, {journal, celAdapter: adapter}).fire(net, net.initialMarking, "move", {attempt: 0});
    const cursor = ReplayCursor.fromJournal(journal);

    // when / then: the same instance as the sink is refused
    assert.throws(
      () => runReplay(net, journal.records(), {cursor, journal}),
      (error) => error instanceof Error && /allowSameJournal/.test(error.message),
    );

    // and: the same snapshot source is allowed when the caller opts in
    const opted = ReplayCursor.fromJournal(journal);
    const allowed = runReplay(net, journal.records(), {
      cursor: opted,
      journal,
      allowSameJournal: true,
    });
    assert.equal(allowed.steps, 1);
  });

  it("allows the same journal when records are copies", () => {
    // given: a journal whose class is not DurableJournal
    const net = moveNet();
    const journal = new TapeJournal("JsonlJournal");
    const registry = new HandlerRegistry();
    registry.registerTransition("move", passthrough("src", "dst"));
    new Engine(registry, {journal, celAdapter: adapter}).fire(net, net.initialMarking, "move", {attempt: 0});
    const cursor = ReplayCursor.fromJournal(journal);

    // when: the same journal is the sink
    const result = runReplay(net, journal.records(), {cursor, journal});

    // then: the replay finishes
    assert.equal(result.steps, 1);
    assert.equal(result.netMatches, null);
  });

  it("throws when an IndexedDbJournal is not ready", () => {
    // given: a journal whose committed rows have not been loaded
    const journal = new IndexedDbJournal({
      databaseName: "replay-unready",
      instance: "lane",
      indexedDB,
    });

    // then: fromJournal reads records() and fails before snapshotting an empty tape
    assert.equal(journal.isReady, false);
    assert.throws(() => ReplayCursor.fromJournal(journal), /not ready/);
  });
});

function firing(firingId) {
  return {
    firingId,
    status: "completed",
    attempt: 0,
    sequence: 1,
    outputTokens: {dst: [{type: "job", data: {done: true}}]},
  };
}
