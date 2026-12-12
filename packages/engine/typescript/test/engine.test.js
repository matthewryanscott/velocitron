import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConflictError,
  Engine,
  EngineConfigurationError,
  FailedAttemptError,
  HandlerRegistry,
  PRIORITY_FIRING_POLICY,
  symbolicOutputs,
} from "../dist/index.js";

const adapter = {
  compile(source) {
    throw new Error(`compile ${source}`);
  },
  evaluate() {
    throw new Error("evaluate");
  },
};

function moveNet() {
  return {
    name: "move",
    places: [
      {name: "src", accepts: ["job"]},
      {name: "dst", accepts: ["job"]},
    ],
    transitions: [{name: "move", handler: "move"}],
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
  };
}

function splitNet(priorities = {}) {
  const net = moveNet();
  return {
    ...net,
    name: "split",
    transitions: ["a", "b"].map((name) => ({name, handler: name, priority: priorities[name]})),
    arcs: ["a", "b"].flatMap((name) => [
      {from: {place: "src"}, to: {transition: name}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: name}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
    ]),
  };
}

function splitRegistry(a = "completed") {
  const registry = new HandlerRegistry();
  for (const name of ["a", "b"]) {
    registry.registerTransition(name, (input) => {
      const failed = name === "a" && a === "failed";
      return {
        status: failed ? "failed" : "completed",
        outputTokens: failed ? {} : {dst: input.inputTokens.src},
        error: failed ? {type: "Boom", message: "no"} : null,
        metadata: {},
      };
    });
  }
  return registry;
}

describe("engine", () => {
  it("fires a bound transition without calling CEL", () => {
    // given: a handler that moves the bound token
    const registry = new HandlerRegistry();
    registry.registerTransition("move", (input) => {
      const token = input.inputTokens.src[0];
      return {
        status: "completed",
        outputTokens: {dst: [{type: "job", data: {id: token.data.id, done: true}}]},
        error: null,
        metadata: {},
      };
    });
    const engine = new Engine(registry, {celAdapter: adapter});
    const net = moveNet();
    const marking = {src: [{type: "job", data: {id: 1}}]};
    // when: the engine fires the enabled transition
    const enabled = engine.enabledTransitions(net, marking);
    const fired = engine.fire(net, marking, "move", {attempt: 0});
    const ran = engine.advance(net, marking, {maxSteps: 4});
    // then: the token is deposited once
    assert.deepEqual(enabled, ["move"]);
    assert.equal(fired.record.status, "completed");
    assert.deepEqual(fired.marking.dst, [{type: "job", data: {id: 1, done: true}}]);
    assert.deepEqual(ran.dst, [{type: "job", data: {id: 1, done: true}}]);
    assert.deepEqual(ran.src, []);
  });

  it("reports structural produce CEL failure before the deposit phase", () => {
    // given: a produce expression that fails in the injected CEL adapter
    const net = moveNet();
    net.arcs[1].produce.cel = '{"id": binding.src[0].id + binding.src[0].fraction}';
    const cause = new Error("CEL type mismatch");
    const celAdapter = {compile: (source) => source, evaluate: () => { throw cause; }};
    const registry = new HandlerRegistry();
    const engine = new Engine(registry, {celAdapter});
    const marking = {src: [{type: "job", data: {id: 1, fraction: 1.5}}]};
    registry.registerTransition("move", () => ({
      status: "completed", outputTokens: {}, error: null, metadata: {},
    }));

    // when / then: the ordinary CEL fallback fails during deposit
    assert.throws(() => engine.fire(net, marking, "move", {attempt: 0}), {name: "DepositViolationError"});

    // when / then: a structural handler fails the attempt instead
    const structuralRegistry = new HandlerRegistry();
    const structuralEngine = new Engine(structuralRegistry, {celAdapter});
    structuralRegistry.registerTransition("move", structuralEngine.structuralHandler(net, "move"));
    const result = structuralEngine.fire(net, marking, "move", {attempt: 0});
    assert.equal(result.marking, marking);
    assert.equal(result.record.error.type, "Error");
    assert.match(result.record.error.message, /CEL type mismatch/);
    assert.match(result.record.error.message, /binding\.src\[0\]\.id is int 1, binding\.src\[0\]\.fraction is double 1\.5/);
    assert.throws(
      () => structuralEngine.fire(net, marking, "move", {attempt: 0, strict: true}),
      (error) => error instanceof FailedAttemptError && error.cause === cause,
    );
  });

  it("rejects non-record structural CEL output without consuming the input", () => {
    // given: an adapter whose evaluation result is not a record object
    const net = moveNet();
    net.arcs[1].produce.cel = "bad_cel";
    const registry = new HandlerRegistry();
    let output;
    const engine = new Engine(registry, {celAdapter: {compile: (source) => source, evaluate: () => output}});
    registry.registerTransition("move", engine.structuralHandler(net, "move"));
    const marking = {src: [{type: "job", data: {id: 1}}]};

    // when / then: Date and Map fail the attempt, but a null-prototype record deposits
    for (output of [new Date(0), new Map()]) {
      const result = engine.fire(net, marking, "move", {attempt: 0});
      assert.equal(result.marking, marking);
      assert.equal(result.record.error.type, "TypeError");
      assert.match(result.record.error.message, /must yield a JSON object/);
    }
    output = Object.assign(Object.create(null), {id: 2});
    assert.equal(engine.fire(net, marking, "move", {attempt: 0}).marking.dst[0].data.id, 2);
  });

  it("requires an injected adapter", () => {
    // given: a registry and no adapter
    const registry = new HandlerRegistry();
    // when: the engine is constructed without one
    // then: construction fails before any firing
    assert.throws(
      () => new Engine(registry, {}),
      (error) => error instanceof EngineConfigurationError
        && String(error.message).includes("celAdapter is required"),
    );
  });

  it("raises on a conflict in a strict run, and picks first-found by default", () => {
    // given: one job that both [a] and [b] can take
    const engine = new Engine(splitRegistry(), {celAdapter: adapter});
    const marking = {src: [{type: "job", data: {id: 1}}]};
    // when/then: strict raises before any firing, at the marking it started from
    assert.throws(
      () => engine.advance(splitNet(), marking, {strict: true}),
      (error) => error instanceof ConflictError
        && error.message === "split: [a], [b] are enabled at once"
        && error.transitions.join() === "a,b"
        && error.marking === marking,
    );
    // and: the default run still fires one of them
    assert.deepEqual(engine.advance(splitNet(), marking).dst, [{type: "job", data: {id: 1}}]);
  });

  it("raises on a failed attempt in a strict run", () => {
    // given: [a] outranks [b] under the priority policy, and [a] fails
    const engine = new Engine(splitRegistry("failed"), {
      celAdapter: adapter,
      policy: PRIORITY_FIRING_POLICY,
    });
    const marking = {src: [{type: "job", data: {id: 1}}]};
    // when/then: the resolved conflict passes, the failure raises at the
    // marking the run reached, unchanged by the failed attempt
    assert.throws(
      () => engine.advance(splitNet({a: 1}), marking, {strict: true}),
      (error) => error instanceof FailedAttemptError
        && error.message === "split: [a] failed: Boom: no"
        && error.record.status === "failed"
        && error.marking === marking,
    );
    // and: a tie at the top priority is still a conflict
    assert.throws(
      () => engine.advance(splitNet({a: 1, b: 1}), marking, {strict: true}),
      (error) => error instanceof ConflictError,
    );
  });

  it("raises a failed attempt from the exception its handler output carries", () => {
    // given: a handler whose failed output carries the exception that failed it
    const gone = new Error("the VM is gone");
    const registry = new HandlerRegistry();
    registry.registerTransition("move", () => ({
      status: "failed",
      outputTokens: {},
      error: {type: "Error", message: "the VM is gone"},
      metadata: {},
      exception: gone,
    }));
    const engine = new Engine(registry, {celAdapter: adapter});
    const marking = {src: [{type: "job", data: {id: 1}}]};
    // when/then: the strict run's error has that exception as its cause, and
    // the record does not hold it
    assert.throws(
      () => engine.advance(moveNet(), marking, {strict: true}),
      (error) => error instanceof FailedAttemptError
        && error.cause === gone
        && !("exception" in error.record),
    );
  });

  it("raises a failed attempt from a strict fire, and returns it from a plain one", () => {
    // given: a handler whose failed output carries the exception that failed it
    const gone = new Error("the VM is gone");
    const registry = new HandlerRegistry();
    registry.registerTransition("move", () => ({
      status: "failed",
      outputTokens: {},
      error: {type: "Error", message: "the VM is gone"},
      metadata: {},
      exception: gone,
    }));
    const engine = new Engine(registry, {celAdapter: adapter});
    const marking = {src: [{type: "job", data: {id: 1}}]};
    // when/then: the strict fire throws with that cause, at the unchanged marking
    assert.throws(
      () => engine.fire(moveNet(), marking, "move", {attempt: 0, strict: true}),
      (error) => error instanceof FailedAttemptError
        && error.cause === gone
        && error.marking === marking,
    );
    // and: the plain fire returns the failed record
    assert.equal(engine.fire(moveNet(), marking, "move", {attempt: 0}).record.status, "failed");
  });
});

function ordersNet() {
  return {
    name: "orders",
    places: [{name: "orders", accepts: ["order"]}],
    transitions: [{name: "go", guard: "count"}],
    arcs: [{
      from: {place: "orders"},
      to: {transition: "go"},
      consume: {type: "order", mode: "consume", weight: 1},
    }],
  };
}

describe("reserve, probe, and enablement", () => {
  it("choose runs before the guard and unreserve restores the marking", () => {
    // given: two orders and a guard that counts the bindings it sees
    const seen = [];
    const registry = new HandlerRegistry();
    registry.registerGuard("count", (input) => {
      seen.push(input.inputTokens.orders[0].data.id);
      return true;
    });
    const engine = new Engine(registry, {celAdapter: adapter});
    const marking = {orders: [{type: "order", data: {id: 1}}, {type: "order", data: {id: 2}}]};
    const net = ordersNet();

    // when: the caller asks for order 2, then puts it back
    const reservation = engine.reserve(net, marking, "go", {
      attempt: 0,
      choose: (binding) => binding.orders[0].data.id === 2,
    });
    // then: the guard saw only the chosen order
    assert.deepEqual(seen, [2]);
    const restored = engine.unreserve(marking, reservation);
    const probe = engine.probeBinding(net, marking, "go", {attempt: 0});
    const listed = engine.reservations(net, marking);

    // and: the probe still sees the first order, and both bindings are listed
    assert.deepEqual(reservation.consumedTokens.orders.map((token) => token.data.id), [2]);
    assert.deepEqual(reservation.reservedMarking.orders.map((token) => token.data.id), [1]);
    assert.deepEqual(restored.orders.map((token) => token.data.id), [1, 2]);
    assert.equal(probe.orders[0].data.id, 1);
    assert.deepEqual(listed.go.map((item) => item.consumedTokens.orders[0].data.id), [1, 2]);
    assert.equal(engine.reserve(net, marking, "go", {attempt: 0, choose: () => false}), null);
  });

  it("explains an enabled binding and a missing guard without calling CEL", () => {
    // given: one order and a guard name with no handler
    const engine = new Engine(new HandlerRegistry(), {celAdapter: adapter});
    const net = {
      ...ordersNet(),
      transitions: [{name: "go", guard: "missing"}],
    };
    const marking = {orders: [{type: "order", data: {id: 1}}]};

    // when: the transition is explained
    const explanation = engine.explainEnablement(net, marking, "go");

    // then: the binding is viable and the guard is the reason it is not enabled
    assert.equal(explanation.enabled, false);
    assert.equal(explanation.reasons[0].gate, "guard-unresolved");
    assert.equal(explanation.viable.length, 1);
    assert.equal(explanation.binding, null);
  });

  it("lets a ReplayOrderError out of a guard and degrades any other guard error", () => {
    // given: one guard that raises the replay ordering error, and one that raises otherwise
    const ordering = new Error("out of order");
    ordering.name = "ReplayOrderError";
    const net = ordersNet();
    const marking = {orders: [{type: "order", data: {id: 1}}]};
    const replayRegistry = new HandlerRegistry();
    replayRegistry.registerGuard("count", () => {
      throw ordering;
    });
    const otherRegistry = new HandlerRegistry();
    otherRegistry.registerGuard("count", () => {
      throw new Error("impure");
    });

    // when: enablement asks each guard
    const replayEngine = new Engine(replayRegistry, {celAdapter: adapter});
    const otherEngine = new Engine(otherRegistry, {celAdapter: adapter});

    // then: the ordering error propagates, and the other error is not enabled
    assert.throws(() => replayEngine.enabledTransitions(net, marking), (error) => error === ordering);
    assert.deepEqual(otherEngine.enabledTransitions(net, marking), []);
  });
});

describe("advance time, symbolic outputs, and handler trace", () => {
  it("stamps maturedBy on firings from a clock move and not on a plain advance", () => {
    // given: a move that does not read the clock, and a journal
    const events = [];
    const journal = {
      recordFiring: (record) => events.push(record),
      recordDepositViolation: () => {},
      recordInjection: (record) => events.push(record),
    };
    const registry = new HandlerRegistry();
    registry.registerTransition("move", (input) => ({
      status: "completed",
      outputTokens: {dst: input.inputTokens.src},
      error: null,
      metadata: {kept: true},
    }));
    const engine = new Engine(registry, {celAdapter: adapter, journal});
    const net = {
      ...moveNet(),
      places: [...moveNet().places, {name: "clock", accepts: ["clock"]}],
    };
    const marking = {src: [{type: "job", data: {id: 1}}]};

    // when: time opens the advance
    const after = engine.advance(net, marking, {
      time: {place: "clock", token: {type: "clock", data: {now: 5}}},
      attempt: 3,
    });

    // then: the firing keeps the handler metadata and names the injection
    const firing = events.find((record) => record.transition === "move");
    assert.equal(firing.metadata.maturedBy, "move/@inject/clock/3");
    assert.equal(firing.metadata.kept, true);
    assert.deepEqual(after.dst, [{type: "job", data: {id: 1}}]);
    events.length = 0;
    engine.advance(net, marking);
    assert.equal(events.find((record) => record.transition === "move").metadata.maturedBy, undefined);
  });

  it("forwards trace, runtime, and net-revision hooks through the advance stamp", () => {
    // given: a journal with the optional hooks, and a handler that uses them while advance is stamping
    const seen = [];
    const journal = {
      recordFiring: (record) => seen.push(["firing", record.metadata.maturedBy]),
      recordDepositViolation: () => {},
      recordInjection: () => {},
      recordTrace: (record) => seen.push(["trace", record.event]),
      recordRuntime: (record) => seen.push(["runtime", record.detail]),
      recordNetRevision: (document) => seen.push(["revision", document.name]),
    };
    let engine;
    const registry = new HandlerRegistry();
    registry.registerTransition("move", (input) => {
      engine.journal.recordRuntime({detail: "late"});
      engine.journal.recordNetRevision({name: "move"});
      return {
        status: "completed",
        outputTokens: {dst: input.inputTokens.src},
        error: null,
        metadata: {},
      };
    });
    engine = new Engine(registry, {celAdapter: adapter, journal});
    const net = {
      ...moveNet(),
      places: [...moveNet().places, {name: "clock", accepts: ["clock"]}],
    };

    // when: timed advance wraps the journal
    engine.advance(net, {src: [{type: "job", data: {id: 1}}]}, {
      time: {place: "clock", token: {type: "clock", data: {now: 1}}},
      attempt: 4,
    });

    // then: the wrapper stamped the firing and the optional hooks still reached the journal
    assert.equal(seen.find((item) => item[0] === "firing")[1], "move/@inject/clock/4");
    assert.equal(seen.some((item) => item[0] === "trace" && item[1] === "handler_started"), true);
    assert.equal(seen.some((item) => item[0] === "runtime" && item[1] === "late"), true);
    assert.equal(seen.some((item) => item[0] === "revision" && item[1] === "move"), true);
    assert.equal(engine.journal, journal);
  });

  it("carries a consumed token through symbolic advance and skips what it cannot determine", () => {
    // given: a handlerless move, and a second net whose two consumed colors cannot carry
    const engine = new Engine(new HandlerRegistry(), {celAdapter: adapter});
    const net = {
      name: "carry",
      places: [
        {name: "src", accepts: ["job"]},
        {name: "dst", accepts: ["job"]},
      ],
      transitions: [{name: "move"}],
      arcs: [
        {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
        {from: {transition: "move"}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
      ],
    };
    const marking = {src: [{type: "job", data: {id: 7}}]};

    // when: symbolic advance settles the move
    const outcome = engine.advance(net, marking, {outputs: symbolicOutputs});

    // then: the token is carried, and a provider that declines excludes the transition
    assert.equal(outcome.firings.length, 1);
    assert.equal(outcome.firings[0].record.status, "completed");
    assert.deepEqual(outcome.firings[0].record.outputTokens.dst, [{type: "job", data: {id: 7}}]);
    assert.deepEqual(outcome.marking.dst, [{type: "job", data: {id: 7}}]);
    assert.deepEqual(outcome.firings[0].marking, outcome.marking);
    const skipped = engine.advance(net, marking, {outputs: () => null, maxSteps: 3});
    assert.deepEqual(skipped.firings, []);
    assert.deepEqual(skipped.marking.src, marking.src);
  });

  it("writes handler_started and handler_returned, and handler_raised when the handler throws", () => {
    // given: a trace journal
    const traces = [];
    const journal = {
      recordFiring: () => {},
      recordDepositViolation: () => {},
      recordInjection: () => {},
      recordTrace: (record) => traces.push(record),
    };
    const registry = new HandlerRegistry();
    registry.registerTransition("move", (input) => ({
      status: "completed",
      outputTokens: {dst: input.inputTokens.src},
      error: null,
      metadata: {},
    }));
    const engine = new Engine(registry, {celAdapter: adapter, journal, clock: {now: () => "fixed"}});
    const marking = {src: [{type: "job", data: {id: 1}}]};

    // when: the transition fires
    const fired = engine.fire(moveNet(), marking, "move", {attempt: 0});

    // then: the traces join the firing record on firingId, with no tokens of their own
    assert.deepEqual(traces.map((record) => record.event), ["handler_started", "handler_returned"]);
    assert.equal(traces[0].firingId, fired.record.firingId);
    assert.equal(traces[1].status, "completed");
    assert.equal(traces[0].at, "fixed");
    assert.equal("inputTokens" in traces[0], false);

    // and: a throwing handler is traced and still propagates
    traces.length = 0;
    const raising = new HandlerRegistry();
    raising.registerTransition("move", () => {
      throw new Error("boom");
    });
    const raisingEngine = new Engine(raising, {celAdapter: adapter, journal, clock: {now: () => "fixed"}});
    assert.throws(() => raisingEngine.fire(moveNet(), marking, "move", {attempt: 1}), /boom/);
    assert.equal(traces.at(-1).event, "handler_raised");
    assert.equal(traces.at(-1).error.type, "Error");
  });
});
