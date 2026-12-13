import assert from "node:assert/strict";
import test from "node:test";

import {Runtime} from "@velocitron/runtime";
import {bindCompositionEngine, bindCompositionRuntime, HashMismatch, netSha256} from "../dist/index.js";

function job(id) {
  return {type: "job", data: {id}};
}

function consume(place, transition, fields = {}) {
  return {from: {place}, to: {transition}, consume: {type: "job", mode: "consume", weight: 1, ...fields}};
}

function produce(transition, place, fields = {}) {
  return {from: {transition}, to: {place}, produce: {type: "job", destination: place, ...fields}};
}

const outputWire = "branch.west.forward__peer.out";

function fixture() {
  const west = "branch.west";
  const source = {
    name: "pipeline",
    places: ["feed.seed", "feed.out", `${west}.permit`, `${west}.done`, `${west}.remote`, outputWire, "east.held", "east.done"].map((name) => ({name, accepts: ["job"]})),
    transitions: [
      {name: "feed.fill", bindingNames: {seed: "feed.seed"}},
      {name: `${west}.go`, handler: "moves.west", guard: "allow", bindingNames: {item: "feed.out", inbox: `${west}.permit`}},
      {name: `${west}.remote`, handler: "moves.remote", guard: "remote.allow"},
      {name: "east.go", handler: "moves.east", guard: "allow", bindingNames: {input: outputWire}},
      {name: "east.hold", guard: "allow", bindingNames: {held: "east.held"}},
    ],
    arcs: [
      consume("feed.seed", "feed.fill"), produce("feed.fill", "feed.out", {cel: '{"id": binding.seed[0].id + 1}'}),
      consume("feed.out", `${west}.go`, {predicate: {handler: "accept"}}),
      consume(`${west}.permit`, `${west}.go`, {mode: "read"}), produce(`${west}.go`, `${west}.done`),
      produce(`${west}.go`, outputWire),
      consume(`${west}.remote`, `${west}.remote`, {predicate: {handler: "accept"}}),
      consume(outputWire, "east.go", {predicate: {handler: "accept"}}), produce("east.go", "east.done"),
      consume("east.held", "east.hold", {predicate: {handler: "accept"}}),
    ],
    initialMarking: {"feed.seed": [job(1)], [`${west}.permit`]: [job(3)], [`${west}.remote`]: [job(-3)], [outputWire]: [job(-1)], "east.held": [job(-2)]},
  };
  const contract = {
    sourceSha256: netSha256(source), actor: "local",
    members: {
      feed: {places: {seed: "feed.seed", out: "feed.out"}, fireRefs: {}, guardRefs: {}, predicateRefs: {}, handlerlessTransitions: ["fill"]},
      [west]: {
        places: {inbox: "feed.out", unused: "feed.out", permit: `${west}.permit`, done: `${west}.done`, forward: outputWire, remote: `${west}.remote`},
        inputArcs: {go: [["inbox", 1], ["permit", 1]]},
        outputRoutes: {go: {done: ["job"], forward: ["job"]}},
        fireRefs: {go: "moves.west"}, guardRefs: {go: "allow"}, predicateRefs: {accept: "accept"},
        handlerlessTransitions: [], excludedTransitions: ["remote"],
      },
      east: {
        places: {input: outputWire, held: "east.held", done: "east.done"},
        fireRefs: {go: "moves.east"}, guardRefs: {go: "allow", hold: "allow"}, predicateRefs: {accept: "accept"},
        handlerlessTransitions: ["hold"],
      },
    },
  };
  const handlers = {
    [west]: {
      fire: {go: ({inbox}) => ({done: [job(inbox[0].data.id * 10)], forward: [job(40)]})},
      guard: {go: (input) => Object.keys(input).sort().join(",") === "inbox,permit" && input.inbox[0].data.id < input.permit[0].data.id},
      predicate: {accept: ({data}) => data.id > 0},
    },
    east: {
      fire: {go: ({input}) => ({done: [job(-input[0].data.id)]})},
      guard: {go: ({input}) => input[0].data.id === -1, hold: () => false},
      predicate: {accept: ({data}) => data.id < 0},
    },
  };
  return {west, source, contract, handlers};
}

const expectedActorFailure = {type: "NotThisActor", message: "branch.west.remote belongs to another actor"};

test("composed Engine resolves local bindings, fused outputs, and independent conditions", () => {
  const {west, source, contract, handlers} = fixture();
  const bound = bindCompositionEngine(contract, source, {handlers});
  const marking = source.initialMarking;
  const excluded = bound.fire(marking, `${west}.remote`, {attempt: 0});
  assert.equal(excluded.marking, marking);
  assert.deepEqual(excluded.record.error, expectedActorFailure);
  assert.equal(bound.fire(marking, "east.hold", {attempt: 0}).record.error.type, "NotEnabled");
  assert.equal(bound.fire(marking, `${west}.go`, {attempt: 0}).record.error.type, "NotEnabled");
  assert.equal(bound.fire({...marking, "feed.out": [job(-2)]}, `${west}.go`, {attempt: 0}).record.error.type, "NotEnabled");

  const filled = bound.fire(marking, "feed.fill", {attempt: 0}).marking;
  assert.deepEqual(filled["feed.out"].map(({data}) => data.id), [2]);
  const moved = bound.fire(filled, `${west}.go`, {attempt: 0});
  assert.equal(moved.record.status, "completed");
  assert.deepEqual(moved.marking[`${west}.done`], [job(20)]);
  assert.deepEqual(moved.marking[`${west}.permit`], [job(3)]);
  const other = bound.fire(moved.marking, "east.go", {attempt: 0});
  assert.equal(other.record.status, "completed");
  assert.deepEqual(other.marking["east.done"], [job(1)]);
  assert.deepEqual(other.marking[outputWire], [job(40)]);
  assert.equal(source.transitions[0].handler, undefined);
  assert.equal(source.transitions[2].guard, "remote.allow");
  assert.equal(source.arcs[6].consume.predicate.handler, "accept");
});

test("composed Runtime runs member specs and restores excluded reservations", {timeout: 2000}, async () => {
  const {west, source, contract, handlers} = fixture();
  const scopes = [];
  const runtimeHandlers = {
    ...handlers,
    [west]: {...handlers[west], fire: {go: async (input, ctx) => {
      scopes.push(ctx.scope);
      return handlers[west].fire.go(input);
    }}},
  };
  const bound = bindCompositionRuntime(contract, source, {
    defaultLane: "main", handlers: runtimeHandlers,
    specs: {[west]: {go: {lane: "west", scope: ({inputTokens}) => `job:${inputTokens.inbox[0].data.id}`}}},
  });
  const records = [];
  const journal = {
    recordFiring: (record) => records.push(record),
    recordDepositViolation: (record) => assert.fail(record.error?.message),
    recordInjection: () => {},
  };
  const runtime = new Runtime({...bound, journal, lanes: {main: 1, west: 1}});
  try {
    await runtime.start();
    await runtime.waitIdle();
  } finally {
    await runtime.stop();
  }
  assert.deepEqual(scopes, ["job:2"]);
  assert.deepEqual(runtime.marking[`${west}.remote`], [job(-3)]);
  assert.deepEqual(runtime.marking[`${west}.done`], [job(20)]);
  assert.deepEqual(runtime.marking[outputWire], [job(40)]);
  assert.deepEqual(runtime.marking["east.done"], [job(1)]);
  assert.deepEqual(runtime.marking["east.held"], [job(-2)]);
  assert.deepEqual(records.find(({transition}) => transition === `${west}.remote`)?.error, expectedActorFailure);
});

test("composition binding checks the merged digest before validating local options", () => {
  const {source, contract} = fixture();
  const changed = {...source, name: "changed"};
  assert.throws(() => bindCompositionEngine(contract, changed), HashMismatch);
  assert.throws(() => bindCompositionRuntime(contract, changed, {defaultLane: "main"}), HashMismatch);
});

test("composition binding rejects unexpected aliases and specs for an excluded transition", () => {
  const {west, source, contract, handlers} = fixture();
  assert.throws(() => bindCompositionEngine(contract, source, {handlers: {...handlers, west: handlers[west]}}), /member "west"/);
  assert.throws(() => bindCompositionRuntime(contract, source, {
    defaultLane: "main", handlers, specs: {[west]: {remote: {lane: "main"}}},
  }), /spec for "remote"/);
});

test("composition binding rejects an explicit fire ref shared by different members", () => {
  const {source, contract, handlers} = fixture();
  source.transitions[3].handler = "moves.west";
  contract.sourceSha256 = netSha256(source);
  contract.members.east.fireRefs.go = "moves.west";
  const expected = {name: "HandlerConflictError", handlerName: "moves.west"};
  assert.throws(() => bindCompositionEngine(contract, source, {handlers}), expected);
  assert.throws(() => bindCompositionRuntime(contract, source, {defaultLane: "main", handlers}), expected);
});

test("fused input arcs keep each local place's selected tokens in both binders", {timeout: 2000}, async () => {
  const source = {
    name: "fused-input", places: [{name: "joint", accepts: ["job"]}, {name: "one.done", accepts: ["job"]}],
    transitions: [{name: "one.go", handler: "go", guard: "ready", bindingNames: {first: "joint", second: "joint"}}],
    arcs: [
      consume("joint", "one.go", {mode: "read", weight: 2, predicate: {cel: "id < 3"}}),
      consume("joint", "one.go", {predicate: {cel: "id == 4"}}),
      consume("joint", "one.go", {predicate: {cel: "id == 3"}}),
      produce("one.go", "one.done"),
    ],
    initialMarking: {joint: [job(1), job(2), job(3), job(4)]},
  };
  const contract = {
    sourceSha256: netSha256(source), members: {
      one: {
        fireRefs: {go: "go"}, guardRefs: {go: "ready"}, predicateRefs: {}, handlerlessTransitions: [],
        places: {first: "joint", second: "joint", done: "one.done"},
        inputArcs: {go: [["first", 2], ["second", 1], ["first", 1]]},
      },
    },
  };
  const handlers = {one: {
    guard: {go: ({first, second}) => first.map(({data}) => data.id).join(",") === "1,2,3" && second.length === 1},
    fire: {go: ({first, second}) => ({done: [job(first[2].data.id * 10 + second[0].data.id)]})},
  }};
  const engine = bindCompositionEngine(contract, source, {handlers});
  const result = engine.fire(source.initialMarking, "one.go", {attempt: 0});
  assert.equal(result.record.status, "completed");
  assert.deepEqual(result.marking["one.done"], [job(34)]);
  assert.deepEqual(result.marking.joint, [job(1), job(2)]);

  const runtime = new Runtime({...bindCompositionRuntime(contract, source, {defaultLane: "main", handlers}), lanes: {main: 1}});
  try {
    await runtime.start();
    await runtime.waitIdle();
  } finally {
    await runtime.stop();
  }
  assert.deepEqual(runtime.marking["one.done"], [job(34)]);
  assert.deepEqual(runtime.marking.joint, [job(1), job(2)]);
});

test("fused outputs cannot hide a wrong local destination or token color", {timeout: 2000}, async () => {
  const tag = {type: "tag", data: {id: 7}};
  const source = {
    name: "fused-output", places: [{name: "one.in", accepts: ["job"]}, {name: "joint", accepts: ["job", "tag"]}],
    transitions: [{name: "one.go", handler: "go", bindingNames: {input: "one.in"}}],
    arcs: [
      consume("one.in", "one.go"),
      produce("one.go", "joint", {data: {id: 1}}),
      produce("one.go", "joint", {type: "tag", data: {id: 2}}),
    ],
    initialMarking: {"one.in": [job(5)]},
  };
  const contract = {
    sourceSha256: netSha256(source), members: {
      one: {
        fireRefs: {go: "go"}, guardRefs: {}, predicateRefs: {}, handlerlessTransitions: [],
        places: {input: "one.in", jobs: "joint", tags: "joint", unused: "joint"},
        inputArcs: {go: [["input", 1]]},
        outputRoutes: {go: {jobs: ["job"], tags: ["tag"]}},
      },
    },
  };
  for (const output of [{jobs: [tag]}, {unused: [tag]}]) {
    const handlers = {one: {fire: {go: () => output}}};
    const engine = bindCompositionEngine(contract, source, {handlers});
    const result = engine.fire(source.initialMarking, "one.go", {attempt: 0});
    assert.equal(result.marking, source.initialMarking);
    assert.equal(result.record.error.type, "DepositViolation");

    const violations = [];
    const journal = {
      recordFiring: (record) => violations.push(record),
      recordDepositViolation: (record) => assert.fail(record.error?.message),
      recordInjection: () => {},
    };
    const bound = bindCompositionRuntime(contract, source, {defaultLane: "main", handlers});
    const runtime = new Runtime({...bound, journal, lanes: {main: 1}});
    try {
      await runtime.start();
      await runtime.waitIdle();
    } finally {
      await runtime.stop();
    }
    assert.deepEqual(runtime.marking["one.in"], [job(5)]);
    assert.deepEqual(runtime.marking.joint ?? [], []);
    assert.deepEqual(violations.map(({error}) => error.type), ["DepositViolation"]);
  }
  const engine = bindCompositionEngine(contract, source, {handlers: {one: {fire: {go: () => ({jobs: [job(5)], tags: [tag]})}}}});
  assert.deepEqual(engine.fire(source.initialMarking, "one.go", {attempt: 0}).marking.joint, [job(5), tag]);
});
