import assert from "node:assert/strict";
import test from "node:test";

import {bindEngine, HashMismatch, netSha256} from "../dist/index.js";

function job(id) {
  return {type: "job", data: {id}};
}

function consume(place, mode, predicate) {
  return {from: {place}, to: {transition: "go"}, consume: {type: "job", mode, weight: 1, predicate}};
}

function produce(place, template = {}) {
  return {from: {transition: "go"}, to: {place}, produce: {type: "job", destination: place, ...template}};
}

function net(transition, arcs) {
  return {
    name: "move",
    places: ["input", "read", "block", "output"].map((name) => ({name, accepts: ["job"]})),
    transitions: [{name: "go", ...transition}],
    arcs,
  };
}

function contract(source, refs = {}) {
  return {
    sourceSha256: netSha256(source), fireRefs: {}, guardRefs: {}, predicateRefs: {},
    handlerlessTransitions: [], ...refs,
  };
}

test("binding rejects a changed net before checking the handlers", () => {
  // given: a contract for an earlier version of a transition
  const source = net({handler: "move.job"}, [produce("output")]);
  const generated = contract(source, {fireRefs: {go: "move.job"}});
  source.transitions[0].handler = "move.changed";

  // when / then: binding fails at the hash gate even though handlers are missing
  assert.throws(() => bindEngine(generated, source), HashMismatch);
});

test("binding checks own callable keys in every handler section", () => {
  // given: separate refs for a firing, a guard, and a predicate
  const source = net({handler: "move.job", guard: "move.allowed"}, [
    consume("input", "consume", {handler: "move.ready"}), produce("output"),
  ]);
  const generated = contract(source, {
    fireRefs: {go: "move.job"}, guardRefs: {go: "move.allowed"},
    predicateRefs: {"move.ready": "move.ready"},
  });
  const handlers = {fire: {go: () => ({output: []})}, guard: {go: () => true}, predicate: {"move.ready": () => true}};

  // when / then: a missing, unexpected, or non-callable key prevents binding
  assert.throws(() => bindEngine(generated, source, {handlers: {...handlers, fire: {}}}), /fire.*go/);
  assert.throws(() => bindEngine(generated, source, {handlers: {...handlers, guard: {go: true}}}), /guard.*go/);
  assert.throws(() => bindEngine(generated, source, {handlers: {...handlers, predicate: {...handlers.predicate, extra: () => true}}}), /predicate.*extra/);
  assert.throws(() => bindEngine(generated, source, {handlers: {...handlers, predicate: Object.create(handlers.predicate)}}), /predicate.*move\.ready/);
  assert.throws(() => bindEngine(generated, source, {handlers: {...handlers, guards: {}}}), /guards/);
});

test("binding rejects declared async fire, guard, and predicate handlers", () => {
  // given: a contract with one handler in each section
  const source = net({handler: "move.job", guard: "move.allowed"}, [
    consume("input", "consume", {handler: "move.ready"}),
  ]);
  const generated = contract(source, {
    fireRefs: {go: "move.job"}, guardRefs: {go: "move.allowed"},
    predicateRefs: {"move.ready": "move.ready"},
  });
  const handlers = {fire: {go: () => ({})}, guard: {go: () => true}, predicate: {"move.ready": () => true}};

  // when / then: the async function is rejected at bind time
  for (const [section, key] of [["fire", "go"], ["guard", "go"], ["predicate", "move.ready"]]) {
    const invalid = {...handlers, [section]: {[key]: async () => { throw new Error("not called"); }}};
    assert.throws(() => bindEngine(generated, source, {handlers: invalid}), /must be synchronous/);
  }
});

test("rejected promises from ordinary functions do not escape the binding", async () => {
  // given: an ordinary function that returns a rejected promise
  const source = net({handler: "move.job", guard: "move.allowed"}, [
    consume("input", "consume", {handler: "move.ready"}),
  ]);
  const generated = contract(source, {
    fireRefs: {go: "move.job"}, guardRefs: {go: "move.allowed"},
    predicateRefs: {"move.ready": "move.ready"},
  });
  const marking = {input: [job(1)]};
  const reject = () => Promise.reject(new Error("not synchronous"));
  const handlers = {fire: {go: () => ({})}, guard: {go: () => true}, predicate: {"move.ready": () => true}};

  // when / then: the invalid return fails at each handler boundary
  const fire = bindEngine(generated, source, {handlers: {...handlers, fire: {go: reject}}});
  assert.throws(() => fire.fire(marking, "go", {attempt: 0}), /must return synchronously/);
  const guard = bindEngine(generated, source, {handlers: {...handlers, guard: {go: reject}}});
  const predicate = bindEngine(generated, source, {handlers: {...handlers, predicate: {"move.ready": reject}}});
  assert.deepEqual(guard.enabledTransitions(marking), []);
  assert.deepEqual(predicate.enabledTransitions(marking), []);
  await new Promise(setImmediate);
});

test("fire results must be record objects", () => {
  // given: a bound fire handler that returns its result unchanged
  const source = net({handler: "move.job"}, [
    consume("input", "consume"), produce("output", {data: {id: 2}}),
  ]);
  const generated = contract(source, {fireRefs: {go: "move.job"}});
  const marking = {input: [job(1)]};
  let output;
  const bound = bindEngine(generated, source, {handlers: {fire: {go: () => output}}});

  // when / then: Date and Map are not output maps, but a null-prototype record is
  for (output of [new Date(0), new Map()]) {
    assert.throws(() => bound.fire(marking, "go", {attempt: 0}), /map of output places/);
  }
  output = Object.assign(Object.create(null), {output: [job(3)]});
  assert.deepEqual(bound.fire(marking, "go", {attempt: 0}).marking.output, [job(3)]);
});

test("bound fire and guard receive read and consume tokens but no inhibit keys", () => {
  // given: independently configured handlers and a matching marking
  const source = net({handler: "move.job", guard: "move.allowed"}, [
    consume("input", "consume", {handler: "move.ready"}), consume("read", "read"),
    consume("block", "inhibit"), produce("output"),
  ]);
  const generated = contract(source, {
    fireRefs: {go: "move.job"}, guardRefs: {go: "move.allowed"},
    predicateRefs: {"move.ready": "move.ready"},
  });
  const handlers = {
    fire: {go: (input) => {
      assert.deepEqual(Object.keys(input).sort(), ["input", "read"]);
      return {output: [job(input.input[0].data.id + input.read[0].data.id)]};
    }},
    guard: {go: (input) => input.read[0].data.id === 10},
    predicate: {"move.ready": (token) => token.data.id !== 0},
  };
  const marking = {input: [job(0), job(1)], read: [job(10)]};
  const bound = bindEngine(generated, source, {handlers});
  source.arcs.length = 0;
  handlers.guard.go = () => false;

  // when / then: the bound copy retains its original arcs and handlers
  assert.deepEqual(bound.enabledTransitions(marking), ["go"]);
  assert.deepEqual(bound.enabledTransitions({...marking, block: [job(9)]}), []);
  const result = bound.fire(marking, "go", {attempt: 4});
  assert.equal(result.record.status, "completed");
  assert.equal(result.record.attempt, 4);
  assert.deepEqual(result.marking.input, [job(0)]);
  assert.deepEqual(result.marking.read, [job(10)]);
  assert.deepEqual(result.marking.output, [job(11)]);
});

test("transitions that share a guard ref still use their own guard handlers", () => {
  // given: two source transitions that declare the same guard ref
  const source = net({guard: "move.allowed"}, []);
  source.transitions.push({name: "stay", guard: "move.allowed"});
  const generated = contract(source, {
    guardRefs: {go: "move.allowed", stay: "move.allowed"},
    handlerlessTransitions: ["go", "stay"],
  });
  const bound = bindEngine(generated, source, {handlers: {guard: {go: () => true, stay: () => false}}});

  // when / then: only the transition whose guard passed can fire
  assert.deepEqual(bound.enabledTransitions({}), ["go"]);
  assert.equal(bound.fire({}, "go", {attempt: 0}).record.status, "completed");
  assert.equal(bound.fire({}, "stay", {attempt: 0}).record.error.type, "NotEnabled");
});

test("structural fire emits literal, CEL, and carry outputs in declaration order", () => {
  // given: read and consume arcs from the same place, with read declared first
  const source = net({}, [
    consume("input", "read", {cel: "id == 7"}),
    consume("input", "consume", {cel: "id == 2"}),
    produce("output", {data: {id: 1}}),
    produce("output"),
    produce("output", {cel: '{"id": binding.input[0].id + binding.input[1].id}'}),
  ]);
  const bound = bindEngine(contract(source, {handlerlessTransitions: ["go"]}), source);
  const marking = {input: [job(7), job(2)]};

  // when: the bound engine fires the generated transition
  const result = bound.fire(marking, "go", {attempt: 0});

  // then: CEL sees both bound tokens, but carry takes the consumed token only
  assert.equal(result.record.status, "completed", result.record.error?.message);
  const output = result.marking.output.map(({type, data}) => ({type, data: {...data}}));
  assert.deepEqual(output, [job(1), job(2), job(9)]);
  assert.deepEqual(result.marking.input, [job(7)]);
  assert.equal(source.transitions[0].handler, undefined);
});

test("invalid structural CEL fails the attempt only when the transition fires", () => {
  // given: valid CEL that yields a non-object instead of token data
  const source = net({}, [consume("input", "consume"), produce("output", {cel: "42"})]);
  const bound = bindEngine(contract(source, {handlerlessTransitions: ["go"]}), source);
  const marking = {input: [job(1)]};

  // when / then: enablement succeeds and firing fails without losing tokens
  assert.deepEqual(bound.enabledTransitions(marking), ["go"]);
  const result = bound.fire(marking, "go", {attempt: 0});
  assert.equal(result.marking, marking);
  assert.equal(result.record.status, "failed");
  assert.equal(result.record.error.type, "TypeError");
  assert.throws(
    () => bound.fire(marking, "go", {attempt: 1, strict: true}),
    (error) => error.name === "FailedAttemptError" && error.cause instanceof TypeError,
  );
});

test("a thrown fire handler returns a failed attempt with the original cause", () => {
  // given: the generated contract and a handler that throws
  const source = net({handler: "move.job"}, [consume("input", "consume")]);
  const error = new RangeError("out of range");
  const bound = bindEngine(contract(source, {fireRefs: {go: "move.job"}}), source, {
    handlers: {fire: {go: () => { throw error; }}},
  });
  const marking = {input: [job(1)]};

  // when / then: the attempt fails atomically, and strict mode preserves the cause
  const result = bound.fire(marking, "go", {attempt: 0});
  assert.equal(result.marking, marking);
  assert.deepEqual(result.record.error, {type: "RangeError", message: "out of range"});
  assert.throws(() => bound.fire(marking, "go", {attempt: 1, strict: true}), (failed) => failed.cause === error);
});

test("an excluded leaf transition fails without evaluating user conditions or consuming tokens", () => {
  const source = net({handler: "remote.move", guard: "remote.allow"}, [
    consume("input", "consume", {handler: "remote.ready"}), produce("output"),
  ]);
  const generated = contract(source, {actor: "local", excludedTransitions: ["go"]});
  const marking = {input: [job(1)]};
  const bound = bindEngine(generated, source);

  assert.deepEqual(bound.enabledTransitions(marking), ["go"]);
  const result = bound.fire(marking, "go", {attempt: 0});
  assert.equal(result.marking, marking);
  assert.equal(result.record.status, "failed");
  assert.deepEqual(result.record.error, {type: "NotThisActor", message: "go belongs to another actor"});
  assert.equal(source.transitions[0].handler, "remote.move");
});
