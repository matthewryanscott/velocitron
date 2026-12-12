import assert from "node:assert/strict";
import test from "node:test";
import {setImmediate} from "node:timers/promises";

import {HandlerRegistry} from "@velocitron/engine";
import {InMemoryJournal} from "../../../journal/typescript/dist/index.js";
import {Runtime, TokenArrival} from "../dist/index.js";

const celAdapter = {
  compile(source) {
    return source;
  },
  evaluate() {
    return false;
  },
};

function moveNet(marking) {
  return {
    name: "runtime",
    places: [
      {name: "inbox", accepts: ["job"]},
      {name: "outbox", accepts: ["job"]},
    ],
    transitions: [{name: "work", handler: "work"}],
    arcs: [
      {from: {place: "inbox"}, to: {transition: "work"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "work"}, to: {place: "outbox"}, produce: {type: "job", destination: "outbox"}},
    ],
    initialMarking: marking,
  };
}

function completed(place, data) {
  return async () => ({
    status: "completed",
    outputTokens: {[place]: [{type: "job", data}]},
    error: null,
    metadata: {},
  });
}

function cooperativeWork(place) {
  const started = Promise.withResolvers();
  const work = {
    started: started.promise,
    abortStates: [],
    cleaned: false,
    async handler(_input, {signal}) {
      started.resolve();
      work.initiallyAborted = signal.aborted;
      try {
        await new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            work.abortStates.push(signal.aborted);
            resolve();
          }, {once: true});
        });
      } finally {
        work.cleaned = true;
      }
      return completed(place, {done: true})();
    },
  };
  return work;
}

function assertCancelled(journal, transition, scope) {
  const settlements = journal.records.filter((record) =>
    record.transition === transition && "outputTokens" in record);
  assert.equal(settlements.length, 1);
  const [settlement] = settlements;
  assert.equal(settlement.status, "failed");
  assert.equal(settlement.error.type, "Cancelled");
  assert.deepEqual(settlement.metadata.runtime, {scope});
  assert.deepEqual(settlement.outputTokens, {});
}

test("runtime rejects a handlerless transition", () => {
  // given: a transition with no handler reference
  const net = {
    name: "runtime",
    places: [],
    transitions: [{name: "traditional"}],
    arcs: [],
  };
  // when: constructing a Runtime
  // then: the missing handler is reported before the spec map is compared
  assert.throws(
    () => new Runtime({
      net,
      handlers: {other: {handler: completed("outbox", {}), lane: "main"}},
      lanes: {main: 1},
      celAdapter,
    }),
    /transitions without handlers: \["traditional"\]/,
  );
});

test("runtime deposits one async firing", async () => {
  // given: one token and a handler that deposits a finished token
  const runtime = new Runtime({
    net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
    handlers: {work: {handler: completed("outbox", {id: 1, done: true}), lane: "main"}},
    lanes: {main: 1},
    celAdapter,
  });
  // when: the run loop admits the enabled transition
  await runtime.start();
  await runtime.waitIdle();
  await runtime.stop();
  // then: the consumed token is deposited as the handler's output
  assert.deepEqual(runtime.marking.inbox ?? [], []);
  assert.deepEqual(runtime.marking.outbox[0].data, {id: 1, done: true});
});

test("runtime uses the injected firing policy", async () => {
  // given: two transitions that consume the same token, with priorities
  const seen = [];
  const handler = (name) => async (input) => {
    seen.push(input.transitionId);
    return {
      status: "completed",
      outputTokens: {out: [{type: "job", data: {by: name}}]},
      error: null,
      metadata: {},
    };
  };
  const net = {
    name: "runtime",
    places: [
      {name: "inbox", accepts: ["job"]},
      {name: "out", accepts: ["job"]},
    ],
    transitions: [
      {name: "low", handler: "low", priority: 1},
      {name: "high", handler: "high", priority: 5},
    ],
    arcs: [
      {from: {place: "inbox"}, to: {transition: "low"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {place: "inbox"}, to: {transition: "high"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "low"}, to: {place: "out"}, produce: {type: "job", destination: "out"}},
      {from: {transition: "high"}, to: {place: "out"}, produce: {type: "job", destination: "out"}},
    ],
    initialMarking: {inbox: [{type: "job", data: {id: 1}}]},
  };
  const runtime = new Runtime({
    net,
    handlers: {
      low: {handler: handler("low"), lane: "main"},
      high: {handler: handler("high"), lane: "main"},
    },
    lanes: {main: 1},
    registry: new HandlerRegistry(),
    policy: "priority",
    celAdapter,
  });
  // when: the run loop admits one of the conflicting transitions
  await runtime.start();
  await runtime.waitIdle();
  await runtime.stop();
  // then: the priority policy selects the higher-priority transition
  assert.deepEqual(seen, ["high"]);
  assert.deepEqual(runtime.marking.out[0].data, {by: "high"});
});

test("cancel signals the other firing in the scope and restores its token", async () => {
  // given: two independent firings that share a scope
  const work = cooperativeWork("slowOut");
  const journal = new InMemoryJournal();
  let stopperSignal;
  let cancellation;
  const stopper = async (_input, ctx) => {
    await work.started;
    stopperSignal = ctx.signal;
    cancellation = ctx.cancel("job");
    return {
      status: "completed",
      outputTokens: {stopOut: [{type: "job", data: {done: true}}]},
      error: null,
      metadata: {},
    };
  };
  const net = {
    name: "runtime",
    places: [
      {name: "slowIn", accepts: ["job"]},
      {name: "stopIn", accepts: ["job"]},
      {name: "slowOut", accepts: ["job"]},
      {name: "stopOut", accepts: ["job"]},
    ],
    transitions: [
      {name: "slow", handler: "slow"},
      {name: "stop", handler: "stop"},
    ],
    arcs: [
      {from: {place: "slowIn"}, to: {transition: "slow"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {place: "stopIn"}, to: {transition: "stop"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "slow"}, to: {place: "slowOut"}, produce: {type: "job", destination: "slowOut"}},
      {from: {transition: "stop"}, to: {place: "stopOut"}, produce: {type: "job", destination: "stopOut"}},
    ],
    initialMarking: {
      slowIn: [{type: "job", data: {id: "slow"}}],
      stopIn: [{type: "job", data: {id: "stop"}}],
    },
  };
  const runtime = new Runtime({
    net,
    handlers: {
      slow: {handler: work.handler, lane: "main", scope: () => "job"},
      stop: {handler: stopper, lane: "main", scope: () => "job"},
    },
    lanes: {main: 2},
    celAdapter,
    journal,
  });
  // when: the stopper cancels the other firing in the scope
  await runtime.start();
  await runtime.waitIdle();
  await runtime.stop();
  // then: only the other firing observes an abort and cleans up
  assert.deepEqual(cancellation, {scope: "job", cancelled: 1});
  assert.equal(stopperSignal.aborted, false);
  assert.equal(work.initiallyAborted, false);
  assert.deepEqual(work.abortStates, [true]);
  assert.equal(work.cleaned, true);
  // and: it settles as Cancelled, restores its token, and deposits nothing
  assertCancelled(journal, "slow", "job");
  assert.deepEqual(runtime.marking.slowOut ?? [], []);
  assert.deepEqual(runtime.marking.slowIn[0].data, {id: "slow"});
  assert.deepEqual(runtime.marking.stopOut[0].data, {done: true});
});

test("stop signals active work and settles it as Cancelled", async () => {
  // given: one firing waiting for its signal to abort
  const work = cooperativeWork("outbox");
  const journal = new InMemoryJournal();
  const runtime = new Runtime({
    net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
    handlers: {work: {handler: work.handler, lane: "main"}},
    lanes: {main: 1},
    celAdapter,
    journal,
  });
  await runtime.start();
  await work.started;
  // when: the runtime stops
  await runtime.stop();
  // then: the handler observes the abort and cleans up
  assert.equal(work.initiallyAborted, false);
  assert.deepEqual(work.abortStates, [true]);
  assert.equal(work.cleaned, true);
  // and: the firing settles as Cancelled, restores its token, and deposits nothing
  assertCancelled(journal, "work", null);
  assert.deepEqual(runtime.marking.inbox[0].data, {id: 1});
  assert.deepEqual(runtime.marking.outbox ?? [], []);
});

test("stop settles a firing even when its handler blocks the public abort event", async () => {
  // given: active work that stops other listeners on its abort signal
  const work = Promise.withResolvers();
  const journal = new InMemoryJournal();
  const runtime = new Runtime({
    net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
    handlers: {
      work: {
        handler(_input, {signal}) {
          signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
          return work.promise;
        },
        lane: "main",
      },
    },
    lanes: {main: 1},
    celAdapter,
    journal,
  });
  await runtime.start();
  // when: the runtime stops while the work is still pending
  const stopping = runtime.stop();
  const stopped = await Promise.race([stopping.then(() => true), setImmediate(false)]);
  work.resolve(await completed("outbox", {id: 1})());
  await stopping;
  // then: cancellation does not need the work to finish
  assert.equal(stopped, true);
  assertCancelled(journal, "work", null);
});

test("a synthetic abort event on the public signal does not cancel a firing", async () => {
  // given: a handler with pending work and access to its signal
  const work = Promise.withResolvers();
  let signal;
  const runtime = new Runtime({
    net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
    handlers: {
      work: {
        handler(_input, ctx) {
          signal = ctx.signal;
          return work.promise;
        },
        lane: "main",
      },
    },
    lanes: {main: 1},
    celAdapter,
  });
  await runtime.start();
  // when: the handler dispatches an abort event without aborting the signal
  signal.dispatchEvent(new Event("abort"));
  work.resolve(await completed("outbox", {id: 1})());
  await runtime.waitIdle();
  await runtime.stop();
  // then: the runtime deposits the result
  assert.deepEqual(runtime.marking.outbox?.[0].data, {id: 1});
});

test("a handler that stops the runtime before returning can reject without an unhandled rejection", async () => {
  // given: a handler that stops the runtime before it returns its promise
  const journal = new InMemoryJournal();
  const runtime = new Runtime({
    net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
    handlers: {
      work: {
        handler() {
          void runtime.stop();
          return Promise.reject(new Error("work rejected during stop"));
        },
        lane: "main",
      },
    },
    lanes: {main: 1},
    celAdapter,
    journal,
  });
  // when: the handler runs and the event loop can report unhandled rejections
  await runtime.start();
  await setImmediate();
  // then: the runtime observes the rejection and settles the firing as Cancelled
  assertCancelled(journal, "work", null);
});

for (const outcome of ["result", "failure"]) {
  test(`stop records Cancelled even when a handler ${outcome} reached the race first`, async () => {
    // given: a firing with pending work
    const work = Promise.withResolvers();
    const journal = new InMemoryJournal();
    const runtime = new Runtime({
      net: moveNet({inbox: [{type: "job", data: {id: 1}}]}),
      handlers: {work: {handler: () => work.promise, lane: "main"}},
      lanes: {main: 1},
      celAdapter,
      journal,
    });
    await runtime.start();
    const output = await completed("outbox", {id: 1})();
    // when: stop runs after the work's promise reaction, but before settlement
    if (outcome === "result") work.resolve(output);
    else work.reject(new Error("work failed"));
    await Promise.resolve().then(() => runtime.stop());
    // then: cancellation takes precedence over the work's result or failure
    assertCancelled(journal, "work", null);
    assert.deepEqual(runtime.marking.inbox[0].data, {id: 1});
  });
}

test("inject admits a later arrival", async () => {
  // given: an empty inbox and a handler for the arrival
  const runtime = new Runtime({
    net: moveNet({}),
    handlers: {work: {handler: completed("outbox", {id: 7, done: true}), lane: "main"}},
    lanes: {main: 1},
    celAdapter,
  });
  await runtime.start();
  // when: the caller injects the token the transition consumes
  await runtime.inject(new TokenArrival("inbox", {type: "job", data: {id: 7}}));
  await runtime.waitIdle();
  await runtime.stop();
  // then: the injected token was consumed and the output deposited
  assert.deepEqual(runtime.marking.inbox ?? [], []);
  assert.equal(runtime.marking.outbox[0].data.id, 7);
});
