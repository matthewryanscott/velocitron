import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {Engine} from "@velocitron/runtime";
import {InMemoryJournal} from "@velocitron/journal";
import {HandlerRegistry} from "@velocitron/engine";
import {parseNet} from "@velocitron/petrinet";
import {PYTHON} from "./python.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const EXAMPLES = `${ROOT}/examples/contrived`;
const CASES = [
  "on_off",
  "inhibitor_arc",
  "pull",
  "cheese_sandwich",
  "cookie_vending",
  "correlated_join",
];

const PYTHON_TRACE = String.raw`
import dataclasses
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

sys.path.insert(0, sys.argv[1])
from handlers import register_all
from velocitron_engine import HandlerRegistry
from velocitron_petrinet import parse_net
from velocitron_runtime import Engine


class CausalJournal:
    """Firing, deposit-violation, and injection records.

    TypeScript InMemoryJournal also stores traces on that sequence stream.
    This comparison checks the causal records the scenario numbers. Trace
    records are omitted, and so is the journal sequence those traces shift.
    """

    def __init__(self):
        self._records = []
        self._sequence = 0

    def _append(self, record):
        self._records.append({**record, "sequence": self._sequence})
        self._sequence += 1

    def record_firing(self, record):
        self._append(record)

    def record_deposit_violation(self, record):
        self._append(record)

    def record_injection(self, record):
        self._append(record)


def plain(value):
    if dataclasses.is_dataclass(value):
        return plain(dataclasses.asdict(value))
    if isinstance(value, Mapping):
        return {key: plain(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [plain(item) for item in value]
    return value


def without_timestamp(record):
    projected = plain(record)
    projected.pop("timestamps", None)
    return projected

net = parse_net(Path(sys.argv[2]))
case = json.loads(Path(sys.argv[3]).read_text())
registry = HandlerRegistry()
register_all(registry)
journal = CausalJournal()
engine = Engine(registry, journal=journal, deposit_violation="raise")
marking = net.initial_marking
steps = []
for attempt, expected in enumerate(case["expectedFiringSequence"]):
    enabled = engine.enabled_transitions(net, marking, attempt=attempt)
    transition = expected["transition"]
    binding = engine.select_binding(net, transition, marking, attempt=attempt)
    marking, record = engine.fire(net, marking, transition, attempt=attempt)
    steps.append({
        "enabled": enabled,
        "selectedBinding": plain(binding),
        "postMarking": plain(marking),
        "record": without_timestamp(record),
    })

print(json.dumps({
    "steps": steps,
    "finalMarking": plain(marking),
    "journal": [without_timestamp(record) for record in journal._records],
}))
`;

function completed(outputTokens = {}) {
  return {status: "completed", outputTokens, error: null, metadata: {}};
}

function registerContrivedHandlers(registry) {
  const passthrough = (destination, source) => ({inputTokens}) => completed({
    [destination]: inputTokens[source] ?? [],
  });
  registry.registerTransition("turn_on", passthrough("on", "off"));
  registry.registerTransition("unlock", passthrough("unlocked", "locked"));
  registry.registerTransition("run", passthrough("done", "waiting"));
  registry.registerTransition("prep_a", passthrough("preparing_a", "ready_a"));
  registry.registerTransition("work_a", passthrough("working_a", "preparing_a"));
  registry.registerTransition("done_a", ({inputTokens}) => completed({
    product_a: inputTokens.working_a ?? [],
    ready_a: inputTokens.working_a ?? [],
  }));
  registry.registerTransition("prep_b", ({inputTokens}) => completed({
    preparing_b: inputTokens.ready_b ?? [],
    demand_a: inputTokens.demand_b ?? [],
  }));
  registry.registerTransition("work_b", passthrough("working_b", "preparing_b"));
  registry.registerTransition("done_b", ({inputTokens}) => completed({
    product_b: inputTokens.working_b ?? [],
    ready_b: inputTokens.working_b ?? [],
  }));
  registry.registerTransition("prep_c", ({inputTokens}) => completed({
    preparing_c: inputTokens.ready_c ?? [],
    demand_b: inputTokens.demand_c ?? [],
  }));
  registry.registerTransition("work_c", passthrough("working_c", "preparing_c"));
  registry.registerTransition("done_c", ({inputTokens}) => completed({
    product_c: inputTokens.working_c ?? [],
    ready_c: inputTokens.working_c ?? [],
  }));
  registry.registerTransition("receive_c", passthrough("received", "product_c"));
  registry.registerGuard("enough_cheese_left", ({inputTokens}) => (
    inputTokens.cheese_block[0].data.thickness_mm >= 2
  ));
  registry.registerTransition("slice_cheese", ({inputTokens}) => {
    const block = inputTokens.cheese_block[0];
    return completed({cheese_block: [{
      ...block,
      data: {...block.data, thickness_mm: block.data.thickness_mm - 2},
    }]});
  });
  registry.registerTransition("layer", () => completed());
  registry.registerTransition("eat_cheese_sandwich", () => completed());
  registry.registerTransition("see_mold", passthrough("moldy_bread_slices", "bread_slices"));
  registry.registerTransition("see_no_mold", passthrough("edible_bread_slices", "bread_slices"));
  registry.registerTransition("compost", () => completed());
  registry.registerTransition("accept_coin", passthrough("cash_box", "coin_slot"));
  registry.registerTransition("vend_packet", passthrough("compartment", "storage"));
  registry.registerTransition("return_coin", () => completed());
  registry.registerTransition("take_packet", () => completed());
  registry.registerTransition("ship_order", passthrough("couriers", "couriers"));
  registry.registerTransition("lift_pause", () => completed());
}

function withoutTimestamp(record) {
  const {timestamps: _excludedOnlyField, ...projected} = record;
  return projected;
}

function nonempty(marking) {
  return Object.fromEntries(Object.entries(marking).filter(([, tokens]) => tokens.length > 0));
}

function causalJournal(records) {
  return records
    .filter((record) => record.event === undefined)
    .map(({sequence, ...rest}) => rest);
}

function pythonTrace(name) {
  return JSON.parse(execFileSync(PYTHON, [
    "-c",
    PYTHON_TRACE,
    EXAMPLES,
    `${EXAMPLES}/${name}.json`,
    `${EXAMPLES}/${name}.test.json`,
  ], {encoding: "utf8"}));
}

function typescriptTrace(netDocument, scenario) {
  const net = parseNet(netDocument);
  const registry = new HandlerRegistry();
  registerContrivedHandlers(registry);
  const journal = new InMemoryJournal();
  const engine = new Engine(registry, {
    journal,
    depositViolation: "raise",
    clock: {now: () => "excluded"},
  });
  let marking = net.initialMarking ?? {};
  const steps = [];
  scenario.expectedFiringSequence.forEach((expected, attempt) => {
    const enabled = engine.enabledTransitions(net, marking, {attempt});
    const selectedBinding = engine.selectBinding(net, expected.transition, marking, {attempt});
    const fired = engine.fire(net, marking, expected.transition, {attempt});
    marking = fired.marking;
    steps.push({
      enabled,
      selectedBinding,
      postMarking: marking,
      record: withoutTimestamp(fired.record),
    });
  });
  return {
    steps,
    finalMarking: marking,
    journal: journal.records.map(withoutTimestamp),
  };
}

describe("shared contrived cross-language parity", () => {
  for (const name of CASES) {
    it(`${name} matches Python for bindings, markings, records, and journal order`, () => {
      // given: the shared canonical net and expected scenario consumed by both ports
      const netDocument = JSON.parse(readFileSync(`${EXAMPLES}/${name}.json`, "utf8"));
      const scenario = JSON.parse(readFileSync(`${EXAMPLES}/${name}.test.json`, "utf8"));

      // when: Python and TypeScript execute the exact expected transition sequence
      const python = pythonTrace(name);
      const typescript = typescriptTrace(netDocument, scenario);

      // then: every observable field matches; timestamps are the one exact exclusion
      // Bite: this compares enabled sets, selected bindings, every post marking,
      // complete FiringRecords, deposited tokens, errors/status, and causal journal order.
      expect({...typescript, journal: causalJournal(typescript.journal)}).toEqual({
        ...python,
        journal: causalJournal(python.journal),
      });
      expect(nonempty(typescript.finalMarking)).toEqual(scenario.expectedFinalMarking);
      expect(causalJournal(typescript.journal).map(({transition, status}) => ({
        transition,
        status,
      }))).toEqual(scenario.expectedFiringSequence);
      expect(typescript.journal.some((record) => record.event === "handler_started")).toBe(true);
    });
  }
});
