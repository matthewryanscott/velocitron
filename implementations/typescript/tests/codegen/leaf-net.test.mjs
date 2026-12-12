import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {createDefaultCelAdapter} from "@velocitron/cel";
import {generateModule} from "@velocitron/codegen";
import {bindEngine, HashMismatch} from "@velocitron/netbase";
import {compilePetrinetText, parseNet} from "@velocitron/petrinet";
import {PYTHON} from "../engine/python.mjs";
import {fixtures, loadFixture} from "./fixtures.mjs";
import * as checkout from "./golden/loan_checkout.net.js";
import * as routes from "./golden/leaf_routes.net.js";
import * as small from "./golden/small_guarded.net.js";

const PYTHON_TRACE = String.raw`
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

from velocitron_codegen import generate_module
from velocitron_dsl import lower_petrinet_text
from velocitron_engine import HandlerRegistry, Marking, Token
from velocitron_petrinet import compile_petrinet_text, parse_net
from velocitron_runtime import Engine

path, source, class_name = sys.argv[1:]
text = Path(path).read_text(encoding="utf-8")
net = parse_net(compile_petrinet_text(text, source))
generated = generate_module(
    net, source=source, source_name=source, text=text,
    contributions=lower_petrinet_text(text, source)["contributions"],
)
namespace = {"__name__": "generated_fixture"}
exec(compile(generated.text, "generated_fixture.py", "exec"), namespace)
base = namespace[class_name]

if class_name == "SmallGuardedNet":
    class Net(base):
        def fire_go(self, gate_in):
            return {"out": gate_in[:1]}

        def guard_go(self, gate_in):
            return gate_in[0].data["allowed"] is True

        def predicate_skip_done(self, token):
            return token.data["done"] is False
elif class_name == "LeafRoutesNet":
    class Net(base):
        def guard_stamp(self, carried, flag):
            return flag[0].data["allow"] is True

        def fire_route(self, stamped):
            fast = stamped[0].data["id"] == "fast"
            return {"fast": stamped if fast else [], "slow": [] if fast else stamped}
elif class_name == "LoanCheckoutNet":
    class Net(base):
        def fire_borrow(self, lending):
            return {"loan_ended": []}

        def fire_stamp_due(self, loan_ended):
            return {}

        def fire_notify(self, loan_ended):
            return {"due": [Token("hold", loan_ended[0].data["hold"])]}


def plain(value):
    if isinstance(value, Token):
        return {"type": value.type, "data": plain(value.data)}
    if isinstance(value, Mapping):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [plain(item) for item in value]
    return value


registry = HandlerRegistry()
bound = Net().register_into(registry, net).net
engine = Engine(registry)
traces = []
for scenario in json.load(sys.stdin):
    marking = Marking({
        place: [Token(**token) for token in tokens]
        for place, tokens in scenario["marking"].items()
    })
    trace = []
    for attempt, transition in enumerate(scenario["transitions"]):
        enabled = engine.enabled_transitions(bound, marking, attempt=attempt)
        marking, record = engine.fire(bound, marking, transition, attempt=attempt)
        trace.append({
            "enabled": enabled, "marking": plain(marking),
            "status": record["status"], "inputs": plain(record["inputTokens"]),
            "outputs": plain(record["outputTokens"]),
            "error": record["error"]["type"] if record["error"] is not None else None,
        })
    traces.append(trace)
print(json.dumps({"sha256": generated.sha256, "traces": traces}))
`;

const smallHandlers = small.defineHandlers({
  fire: {go: ({gate_in}) => ({out: gate_in.slice(0, 1)})},
  guard: {go: ({gate_in}) => gate_in[0].data.allowed === true},
  predicate: {skip_done: (token) => token.data.done === false},
});

const routesHandlers = routes.defineHandlers({
  fire: {route: ({stamped}) => stamped[0].data.id === "fast"
    ? {fast: stamped, slow: []}
    : {fast: [], slow: stamped}},
  guard: {stamp: ({flag}) => flag[0].data.allow === true},
});

const checkoutHandlers = checkout.defineHandlers({
  fire: {
    borrow: () => ({loan_ended: []}),
    stamp_due: () => ({}),
    notify: ({loan_ended}) => ({due: [{type: "hold", data: loan_ended[0].data.hold}]}),
  },
});

function task(data) {
  return {type: "task", data};
}

function pythonTrace(fixture, className, scenarios) {
  const result = execFileSync(PYTHON, [
    "-c", PYTHON_TRACE, fileURLToPath(fixture.url), fixture.source, className,
  ], {encoding: "utf8", input: JSON.stringify(scenarios)});
  return JSON.parse(result);
}

function trace(bound, scenarios) {
  return scenarios.map(({marking, transitions}) => transitions.map((transition, attempt) => {
    const enabled = bound.enabledTransitions(marking, {attempt});
    const result = bound.fire(marking, transition, {attempt});
    marking = result.marking;
    return {
      enabled,
      marking,
      status: result.record.status,
      inputs: result.record.inputTokens,
      outputs: result.record.outputTokens,
      error: result.record.error?.type ?? null,
    };
  }));
}

describe("generated leaf net modules", () => {
  it.each([
    [fixtures.smallGuarded, small], [fixtures.checkout, checkout], [fixtures.routes, routes],
  ])("regenerates the committed module for %s", (source, golden) => {
    // given: the authored source and the committed module TypeScript consumers import
    const {net} = loadFixture(source);
    const fileName = `${net.name}.net.ts`;
    const committed = readFileSync(new URL(`./golden/${fileName}`, import.meta.url), "utf8");

    // when: the generator runs on the parsed leaf net
    const generated = generateModule(net, {source});

    // then: file name, bytes, and public identity match the committed module
    expect(generated).toEqual({text: committed, fileName, sha256: golden.SOURCE_SHA256});
    expect(golden.NET_NAME).toBe(net.name);
    expect(golden.SOURCE).toBe(source);
  });

  it("rejects a stale net before looking up its handlers", () => {
    // given: the same net name and handler refs, but a different output place
    const {source, text} = loadFixture(fixtures.smallGuarded);
    const changed = parseNet(compilePetrinetText(text.replace("(out)", "(elsewhere)"), source).document);

    // when: a client supplies the changed net and no valid handlers
    const bindStale = () => bindEngine(small.contract, changed, {handlers: {}});

    // then: the hash gate reports the stale contract, not a handler error
    expect(bindStale).toThrow(HashMismatch);
  });

  it.each([
    ["fire", {guard: smallHandlers.guard, predicate: smallHandlers.predicate}],
    ["guard", {...smallHandlers, guard: {go: true}}],
    ["predicate", {...smallHandlers, predicate: {...smallHandlers.predicate, typo: () => true}}],
  ])("rejects an invalid %s map from JavaScript", (section, handlers) => {
    // given: a valid source and untyped caller data with one invalid section
    const {net} = loadFixture(fixtures.smallGuarded);

    // when: the caller tries to bind the handler maps
    const bindInvalid = () => bindEngine(small.contract, net, {handlers});

    // then: binding fails before enablement can silently skip a transition
    expect(bindInvalid).toThrow(new RegExp(section, "i"));
  });

  it("uses the named predicate and guard before firing small_guarded", () => {
    // given: one predicate refusal, one guard refusal, and one permitted firing
    const fixture = loadFixture(fixtures.smallGuarded);
    const matching = task({done: false, allowed: true, id: "work"});
    const read = task({done: false, allowed: true, id: "read"});
    const rejectedByPredicate = task({done: true, allowed: true});
    const rejectedByGuard = task({done: false, allowed: false});
    const scenarios = [
      {marking: {gate_in: [rejectedByPredicate, rejectedByPredicate]}, transitions: ["go"]},
      {marking: {gate_in: [rejectedByGuard, rejectedByGuard]}, transitions: ["go"]},
      {marking: {gate_in: [matching, read]}, transitions: ["go"]},
    ];

    // when: both bindings fire against each marking
    const actual = trace(bindEngine(small.contract, fixture.net, {handlers: smallHandlers}), scenarios);
    const python = pythonTrace(fixture, "SmallGuardedNet", scenarios);

    // then: only the permitted attempt routes a token and both ports agree
    expect(actual).toEqual(python.traces);
    expect(small.SOURCE_SHA256).toBe(python.sha256);
    expect(actual.map(([step]) => step.enabled)).toEqual([[], [], ["go"]]);
    expect(actual.map(([step]) => step.status)).toEqual(["failed", "failed", "completed"]);
    expect(actual[2][0].marking.out).toEqual([matching]);
    expect(actual[2][0].marking.gate_in).toEqual([read]);
  });

  it("carries only the consumed token, guards a synthesized firing, and takes both routes", () => {
    // given: same-color read tokens, one guard refusal, and one inhibit token
    const fixture = loadFixture(fixtures.routes);
    const scenarios = ["fast", "slow"].map((id) => ({
      marking: {wanted: [task({id})], flag: [task({id: "read-only", allow: true})]},
      transitions: ["carry", "stamp", "route"],
    }));
    scenarios.push(
      {marking: {carried: [task({id: "fast"})], flag: [task({allow: false})]}, transitions: ["stamp"]},
      {marking: {carried: [task({id: "fast"})], flag: [task({allow: true})], paused: [task({})]}, transitions: ["stamp"]},
    );
    const bound = bindEngine(routes.contract, fixture.net, {handlers: routesHandlers});

    // when: both ports attempt the same transitions
    const actual = trace(bound, scenarios);
    const python = pythonTrace(fixture, "LeafRoutesNet", scenarios);

    // then: carry ignores the read token, the flag remains, and only the chosen place receives output
    expect(actual).toEqual(python.traces);
    expect(routes.SOURCE_SHA256).toBe(python.sha256);
    for (const [index, selected, unused] of [[0, "fast", "slow"], [1, "slow", "fast"]]) {
      const [carry, stamp, route] = actual[index];
      expect(carry.outputs).toEqual({carried: [task({id: selected})]});
      expect(carry.marking.flag).toEqual(scenarios[index].marking.flag);
      expect(stamp.inputs).toEqual({carried: [task({id: selected})], flag: scenarios[index].marking.flag});
      expect(stamp.marking.audit).toEqual([{type: "note", data: {stamped: true}}]);
      expect(route.marking[selected]).toEqual([task({id: selected, allowed: true})]);
      expect(route.marking[unused] ?? []).toEqual([]);
    }
    expect(actual.slice(2).map(([step]) => step.error)).toEqual(["NotEnabled", "NotEnabled"]);
    expect(fixture.net.transitions.find(({name}) => name === "carry").handler).toBeUndefined();
  });

  it("uses a checkout handler for the required output and CEL for the omitted output", () => {
    // given: a due loan with no newer edition and the same loan with a newer edition
    const fixture = loadFixture(fixtures.checkout);
    const hold = {isbn: "978", year: 2025, branch: "main"};
    const loan_ended = [{type: "result", data: {outcome: "due_soon", hold}}];
    const scenarios = [
      {marking: {loan_ended}, transitions: ["notify"]},
      {marking: {loan_ended, editions: [{type: "edition", data: {isbn: "978", year: 2026}}]}, transitions: ["cancel_edition"]},
    ];
    const bound = bindEngine(checkout.contract, fixture.net, {
      handlers: checkoutHandlers,
      engineOptions: {celAdapter: createDefaultCelAdapter()},
    });

    // when: checkout takes its applicable branch in each port
    const actual = trace(bound, scenarios);
    const python = pythonTrace(fixture, "LoanCheckoutNet", scenarios);

    // then: notify and cancel_edition are mutually exclusive and both release the shelf slot
    expect(actual).toEqual(python.traces);
    expect(checkout.SOURCE_SHA256).toBe(python.sha256);
    expect(actual.map(([step]) => step.enabled)).toEqual([["notify"], ["cancel_edition"]]);
    expect(actual[0][0].marking.due).toEqual([{type: "hold", data: hold}]);
    expect(actual[1][0].marking.withdrawn).toEqual([{type: "hold", data: hold}]);
    for (const [step] of actual) {
      expect(step.marking.shelf_slot).toEqual([{type: "slot", data: {isbn: "978", free: true}}]);
    }
  });
});
