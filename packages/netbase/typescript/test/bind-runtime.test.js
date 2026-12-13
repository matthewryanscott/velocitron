import assert from "node:assert/strict";
import test from "node:test";
import {runInNewContext} from "node:vm";

import {Runtime} from "@velocitron/runtime";
import {bindRuntime, HashMismatch, netSha256} from "../dist/index.js";

function job(id) {
  return {type: "job", data: {id}};
}

function consume(place, transition, mode = "consume", predicate) {
  return {from: {place}, to: {transition}, consume: {type: "job", mode, weight: 1, predicate}};
}

function produce(transition, place, template = {}) {
  return {from: {transition}, to: {place}, produce: {type: "job", destination: place, ...template}};
}

function net(places, transitions, arcs, initialMarking) {
  return {
    name: "jobs", places: places.map((name) => ({name, accepts: ["job"]})),
    transitions, arcs, initialMarking,
  };
}

function contract(source, refs = {}) {
  return {
    sourceSha256: netSha256(source), fireRefs: {}, guardRefs: {}, predicateRefs: {},
    handlerlessTransitions: [], ...refs,
  };
}

async function drain(runtime) {
  try {
    await runtime.start();
    await runtime.waitIdle();
  } finally {
    await runtime.stop();
  }
}

for (const [name, wrapSave] of [
  ["async, sync, and blocking handlers deposit outputs in order"],
  ["a promise from a blocking handler rolls back its reservation", (save) => async (input) => save(input)],
  ["a rejected promise from a different realm rolls back its blocking reservation",
    () => () => runInNewContext("Promise.reject(new Error('save failed'))")],
]) {
  test(name, async () => {
    const source = net(["input", "ready", "checked", "output"], [
      {name: "load", handler: "jobs.load"},
      {name: "check", handler: "jobs.check"},
      {name: "save", handler: "jobs.save"},
    ], [
      consume("input", "load"), produce("load", "ready"),
      consume("ready", "check"), produce("check", "checked"),
      consume("checked", "save"), produce("save", "output"),
    ], {input: [job(2)]});
    const generated = contract(source, {fireRefs: {load: "jobs.load", check: "jobs.check", save: "jobs.save"}});
    const save = ({checked}) => ({output: [job(checked[0].data.id + 1)]});
    const bound = bindRuntime(generated, source, {
      defaultLane: "main",
      handlers: {fire: {
        load: async ({input}) => ({ready: [job(input[0].data.id + 1)]}),
        check: ({ready}) => ({checked: [job(ready[0].data.id * 2)]}),
        save: wrapSave === undefined ? save : wrapSave(save),
      }},
      specs: {save: {blocking: true}},
    });
    const runtime = new Runtime({...bound, lanes: {main: 1}});

    await drain(runtime);

    assert.deepEqual(runtime.marking.checked ?? [], wrapSave === undefined ? [] : [job(6)]);
    assert.deepEqual(runtime.marking.output ?? [], wrapSave === undefined ? [job(7)] : []);
  });
}

test("handlerless transitions use the copied net for literal, carry, and CEL outputs", async () => {
  const source = net(["input", "output"], [{name: "move"}], [
    consume("input", "move", "read", {cel: "id == 7"}),
    consume("input", "move", "consume", {cel: "id == 2"}),
    produce("move", "output", {data: {id: 1}}),
    produce("move", "output"),
    produce("move", "output", {cel: '{"id": binding.input[0].id + binding.input[1].id}'}),
  ], {input: [job(7), job(2)]});
  const generated = contract(source, {handlerlessTransitions: ["move"]});
  const bound = bindRuntime(generated, source, {defaultLane: "main"});
  assert.equal(source.transitions[0].handler, undefined);
  source.arcs[2].produce.data.id = 42;
  source.initialMarking.input[0].data.id = 70;
  const runtime = new Runtime({...bound, lanes: {main: 1}});

  await drain(runtime);

  assert.deepEqual(runtime.marking.input, [job(7)]);
  assert.deepEqual(runtime.marking.output?.map(({data}) => data.id), [1, 2, 9]);
});

test("Runtime enablement and synthesized handlers use the chosen CEL adapter", async () => {
  const predicate = "id == 9";
  const output = '{"id": 0}';
  const source = net(["input", "output"], [{name: "move"}], [
    consume("input", "move", "consume", {cel: predicate}),
    produce("move", "output", {cel: output}),
  ], {input: [job(7)]});
  const celAdapter = {
    compile: (source) => source,
    evaluate(compiled, context) {
      if (compiled === predicate) return context.id === 7;
      if (compiled === output) return {id: context.binding.input[0].id + 5};
      throw new Error(`Unexpected CEL expression: ${compiled}`);
    },
  };
  const bound = bindRuntime(contract(source, {handlerlessTransitions: ["move"]}), source, {
    defaultLane: "main", celAdapter,
  });
  const runtime = new Runtime({...bound, lanes: {main: 1}});

  await drain(runtime);

  assert.deepEqual(runtime.marking.input ?? [], []);
  assert.deepEqual(runtime.marking.output, [job(12)]);
});

test("guards that share a ref dispatch by transition and predicates filter individual tokens", async () => {
  const source = net(["input", "held", "permit", "output"], [
    {name: "stay", guard: "jobs.allowed"},
    {name: "go", handler: "jobs.move", guard: "jobs.allowed"},
  ], [
    consume("held", "stay"), consume("permit", "stay", "read"),
    consume("input", "go", "consume", {handler: "jobs.ready"}), produce("go", "output"),
    consume("permit", "go", "read"),
  ], {input: [job(0), job(7)], held: [job(3)], permit: [job(1)]});
  const generated = contract(source, {
    fireRefs: {go: "jobs.move"}, guardRefs: {stay: "jobs.allowed", go: "jobs.allowed"},
    predicateRefs: {"jobs.ready": "jobs.ready"}, handlerlessTransitions: ["stay"],
  });
  const handlers = {
    fire: {go: ({input}) => ({output: input})},
    guard: {stay: () => false, go: ({permit}) => permit[0].data.id === 1},
    predicate: {"jobs.ready": ({data}) => data.id !== 0},
  };
  const bound = bindRuntime(generated, source, {defaultLane: "main", handlers});
  handlers.guard.stay = () => true;
  const runtime = new Runtime({...bound, lanes: {main: 1}});

  await drain(runtime);

  assert.deepEqual(runtime.marking.input, [job(0)]);
  assert.deepEqual(runtime.marking.held, [job(3)]);
  assert.deepEqual(runtime.marking.output, [job(7)]);
});

test("binding rejects missing and unknown handler keys before starting Runtime", () => {
  const source = net(["input"], [{name: "go", handler: "jobs.move", guard: "jobs.allowed"}], [
    consume("input", "go", "consume", {handler: "jobs.ready"}),
  ]);
  const generated = contract(source, {
    fireRefs: {go: "jobs.move"}, guardRefs: {go: "jobs.allowed"}, predicateRefs: {"jobs.ready": "jobs.ready"},
  });
  const handlers = {fire: {go: () => ({})}, guard: {go: () => true}, predicate: {"jobs.ready": () => true}};
  const bind = (handlers) => bindRuntime(generated, source, {defaultLane: "main", handlers});

  for (const [section, key] of [["fire", "go"], ["guard", "go"], ["predicate", "jobs.ready"]]) {
    assert.throws(() => bind({...handlers, [section]: Object.create(handlers[section])}), {
      name: "TypeError", message: new RegExp(`${section}.*${JSON.stringify(key).replaceAll(".", "\\.")}`),
    });
    assert.throws(() => bind({...handlers, [section]: {...handlers[section], other: () => true}}), {
      name: "TypeError", message: new RegExp(`${section}.*other`),
    });
    if (section !== "fire") {
      assert.throws(() => bind({...handlers, [section]: {[key]: async () => true}}), /must be synchronous/);
    }
  }
  assert.throws(() => bind({...handlers, guards: {}}), {name: "TypeError", message: /guards/});
  assert.throws(
    () => bindRuntime(generated, source, {defaultLane: "main", handlers, specs: {"jobs.move": {lane: "main"}}}),
    {name: "TypeError", message: /jobs\.move/},
  );
});

test("binding rejects invalid JavaScript spec values before Runtime can reserve tokens", () => {
  const source = net(["input"], [{name: "go", handler: "jobs.move"}], [
    consume("input", "go"),
  ], {input: [job(7)]});
  const generated = contract(source, {fireRefs: {go: "jobs.move"}});
  const options = {defaultLane: "main", handlers: {fire: {go: () => ({})}}};

  for (const value of [undefined, null, 1]) {
    assert.throws(() => bindRuntime(generated, source, {...options, defaultLane: value}), {
      name: "TypeError", message: /defaultLane/,
    });
  }
  for (const [field, value, type] of [
    ["lane", 1, "string"],
    ["blocking", "false", "boolean"],
    ["scope", "job:7", "function"],
  ]) {
    for (const invalid of [value, null]) {
      assert.throws(() => bindRuntime(generated, source, {...options, specs: {go: {[field]: invalid}}}), {
        name: "TypeError", message: new RegExp(`"go".*${field}.*${type}`),
      });
    }
  }
  assert.throws(() => bindRuntime(generated, source, {...options, specs: {go: {handler: () => ({})}}}), {
    name: "TypeError", message: /"go".*unexpected option "handler"/,
  });
});

test("binding checks the digest before the handler map", () => {
  const source = net(["input"], [{name: "go", handler: "jobs.move"}], [consume("input", "go")]);
  const generated = contract(source, {fireRefs: {go: "jobs.move"}});
  source.transitions[0].handler = "jobs.changed";

  assert.throws(() => bindRuntime(generated, source, {defaultLane: "main"}), HashMismatch);
});

test("scoped cancellation aborts the firing signal and restores the reserved token", {timeout: 2000}, async (t) => {
  const source = net(["input", "cancel", "output"], [
    {name: "work", handler: "jobs.work"}, {name: "stop", handler: "jobs.stop"},
  ], [
    consume("input", "work"), produce("work", "output"), consume("cancel", "stop"),
  ], {input: [job(7)], cancel: [job(7)]});
  const generated = contract(source, {fireRefs: {work: "jobs.work", stop: "jobs.stop"}});
  let observed;
  let cancelled;
  const bound = bindRuntime(generated, source, {
    defaultLane: "main",
    handlers: {fire: {
      work: async ({input}, {signal}) => {
        observed = signal;
        await new Promise((resolve) => signal.addEventListener("abort", resolve, {once: true}));
        return {output: input};
      },
      stop: ({cancel}, ctx) => {
        cancelled = ctx.cancel(`job:${cancel[0].data.id}`).cancelled;
        return {};
      },
    }},
    specs: {
      work: {scope: ({inputTokens}) => `job:${inputTokens.input[0].data.id}`},
      stop: {lane: "control"},
    },
  });
  const runtime = new Runtime({...bound, lanes: {main: 1, control: 1}});
  t.signal.addEventListener("abort", () => void runtime.stop(), {once: true});

  await drain(runtime);

  assert.equal(cancelled, 1);
  assert.ok(observed instanceof AbortSignal);
  assert.equal(observed.aborted, true);
  assert.deepEqual(runtime.marking.input, [job(7)]);
  assert.deepEqual(runtime.marking.cancel ?? [], []);
  assert.deepEqual(runtime.marking.output ?? [], []);
});

test("an excluded leaf transition records an actor failure and restores reserved tokens", {timeout: 2000}, async () => {
  const source = net(["input", "output"], [{name: "move", guard: "remote.allow"}], [
    consume("input", "move", "consume", {handler: "remote.ready"}), produce("move", "output"),
  ], {input: [job(7)]});
  const generated = contract(source, {actor: "local", excludedTransitions: ["move"]});
  const bound = bindRuntime(generated, source, {defaultLane: "main"});
  const records = [];
  const journal = {
    recordFiring: (record) => records.push(record),
    recordDepositViolation: (record) => assert.fail(record.error?.message),
    recordInjection: () => {},
  };
  const runtime = new Runtime({...bound, lanes: {main: 1}, journal});

  await drain(runtime);

  assert.deepEqual(runtime.marking.input, [job(7)]);
  assert.deepEqual(runtime.marking.output ?? [], []);
  assert.equal(records.length, 1);
  assert.equal(records[0].status, "failed");
  assert.deepEqual(records[0].error, {type: "NotThisActor", message: "move belongs to another actor"});
});
