import {execFileSync} from "node:child_process";
import {describe, expect, it} from "vitest";

import {DurableJournal, JsonlJournal, openDatabase} from "@velocitron/journal/node";
import {bindCompositionEngine, bindCompositionRuntime, netDocument, netSha256} from "@velocitron/netbase";
import {mergeComposition, parseComposition, parseNet} from "@velocitron/petrinet";
import {bindCompositionReplay, ReplayCursor, ReplayNetMismatch, ReplayOrderError} from "@velocitron/replay";

import {PYTHON} from "../engine/python.mjs";

const START = "branch.intake.start";
const MOVE = "relay.move";
const FINISH = "branch.intake.finish";
const SEQUENCE = [START, MOVE, FINISH];
const REORDERED = [MOVE, START, FINISH];
const FINISHED = {"branch.intake.seed": [], "relay.queue": [], "relay.out": [], "branch.intake.done": [job(30)]};

function job(id) {
  return {type: "job", data: {id}};
}

function place(name, direction) {
  return {name, accepts: ["job"], ...(direction === undefined ? {} : {port: {direction, type: "job"}})};
}

function consume(place, transition, predicate) {
  return {
    from: {place}, to: {transition},
    consume: {type: "job", mode: "consume", weight: 1, ...(predicate === undefined ? {} : {predicate: {handler: predicate}})},
  };
}

function produce(transition, place) {
  return {from: {transition}, to: {place}, produce: {type: "job", destination: place}};
}

function fixture() {
  const sources = {
    "branch.json": {nets: [{ref: "intake.json", alias: "intake"}], wires: []},
    "intake.json": {
      name: "intake",
      places: [place("seed"), place("inbox", "input"), place("done")],
      transitions: [{name: "start", guard: "allow"}, {name: "finish", handler: "intake.finish", guard: "allow"}],
      arcs: [consume("seed", "start"), consume("inbox", "finish", "ready"), produce("finish", "done")],
      initialMarking: {seed: [job(1)]},
    },
    "relay.json": {
      name: "relay",
      places: [place("queue"), place("out", "output")],
      transitions: [{name: "move", handler: "relay.move", guard: "allow"}],
      arcs: [consume("queue", "move", "ready"), produce("move", "out")],
      initialMarking: {queue: [job(2)]},
    },
  };
  const parsed = parseComposition({
    name: "pipeline",
    nets: [{ref: "branch.json", alias: "branch"}, {ref: "relay.json", alias: "relay"}],
    wires: [{from: {net: "relay", port: "out"}, to: {net: "branch", port: "intake.inbox"}}],
  }, {loadRef: (ref) => sources[ref]});
  const net = mergeComposition(parsed.document, parsed.parsedNets);
  const contract = {
    sourceSha256: netSha256(net),
    members: {
      "branch.intake": {
        places: {seed: "branch.intake.seed", inbox: "relay.out", done: "branch.intake.done"},
        fireRefs: {finish: "intake.finish"}, guardRefs: {start: "allow", finish: "allow"},
        predicateRefs: {ready: "ready"}, handlerlessTransitions: ["start"],
      },
      relay: {
        places: {queue: "relay.queue", out: "relay.out"},
        fireRefs: {move: "relay.move"}, guardRefs: {move: "allow"},
        predicateRefs: {ready: "ready"}, handlerlessTransitions: [],
      },
    },
  };
  const handlers = {
    "branch.intake": {
      fire: {finish: ({inbox}) => ({done: [job(inbox[0].data.id * 10)]})},
      guard: {start: ({seed}) => seed[0].data.id === 1, finish: ({inbox}) => inbox[0].data.id === 3},
      predicate: {ready: (token) => token.data.id === 3},
    },
    relay: {
      fire: {move: ({queue}) => ({out: [job(queue[0].data.id + 1)]})},
      guard: {move: ({queue}) => queue[0].data.id === 2},
      predicate: {ready: (token) => token.data.id === 2},
    },
  };
  return {net, contract, handlers};
}

function record({net, contract, handlers}, journal, sequence = SEQUENCE) {
  const prepared = bindCompositionRuntime(contract, net, {handlers, defaultLane: "default"});
  journal.recordNetRevision(netDocument(prepared.net));
  const bound = bindCompositionEngine(contract, net, {handlers, engineOptions: {journal}});
  let marking = net.initialMarking;
  for (const [attempt, transition] of sequence.entries()) {
    expect(bound.enabledTransitions(marking, {attempt})).toContain(transition);
    const outcome = bound.fire(marking, transition, {attempt});
    expect(outcome.record.status).toBe("completed");
    marking = outcome.marking;
  }
  return journal.records();
}

function firingIds(records) {
  return records.filter((record) => "firingId" in record && !("event" in record)).map((record) => record.firingId);
}

function id(transition, attempt) {
  return `pipeline/${transition}/${attempt}`;
}

const PYTHON_TAPE = String.raw`
import json
import sys

from velocitron_cel import get_default_adapter
from velocitron_engine import Engine, HandlerRegistry, Token
from velocitron_journal import JsonlJournal, serialize_record_value
from velocitron_netbase import VelocitronNet, net_sha256
from velocitron_petrinet import parse_net

net = parse_net(json.loads(sys.argv[1]))

class Live(VelocitronNet):
    NET_NAME = net.name
    SOURCE = "pipeline.json"
    SOURCE_SHA256 = net_sha256(net)
    GENERATED_METHODS = {
        "branch.intake.start": "start",
        "branch.intake.finish": "finish",
        "relay.move": "move",
        "relay.idle": "idle",
    }
    INPUT_PLACES = {
        "branch.intake.start": ("seed",),
        "branch.intake.finish": ("inbox",),
        "relay.move": ("queue",),
        "relay.idle": ("relay.idle_input",),
    }
    OUTPUT_PLACES = {
        "branch.intake.start": (),
        "branch.intake.finish": ("done",),
        "relay.move": ("out",),
        "relay.idle": (),
    }
    GUARD_REFS = {"allow": "allow"}
    PREDICATE_REFS = {"ready": "ready"}

    def start(self, *, seed):
        return {}

    def finish(self, *, inbox):
        return {"done": [Token("job", {"id": 10 * inbox[0].data["id"]})]}

    def move(self, *, queue):
        return {"out": [Token("job", {"id": 1 + queue[0].data["id"]})]}

    def idle(self, **inputs):
        return {}

    def allow(self, **inputs):
        return all(tokens[0].data["id"] > 0 for tokens in inputs.values())

    def ready(self, token):
        return token.data["id"] in (2, 3)

journal = JsonlJournal()
registration = Live().register_into(HandlerRegistry(), net, journal=journal)
engine = Engine(registration.registry, journal=journal, cel_adapter=get_default_adapter())
marking = registration.net.initial_marking
for attempt, transition in enumerate(json.loads(sys.argv[2])):
    assert transition in engine.enabled_transitions(registration.net, marking, attempt=attempt)
    marking, _ = engine.fire(registration.net, marking, transition, attempt=attempt, strict=True)
print(json.dumps({
    "records": list(journal.records()),
    "revisionSha256": net_sha256(registration.net),
}, default=serialize_record_value))
`;

describe("bound composition replay", () => {
  it("uses one cursor for interleaved firings through a flattened leaf alias", () => {
    const setup = fixture();
    const tape = record(setup, new JsonlJournal());
    const cursor = new ReplayCursor(tape);
    const sink = new JsonlJournal();

    const result = bindCompositionReplay(setup.contract, setup.net, cursor, {journal: sink});

    expect(new Set(tape.filter((event) => event.event === "predicate_checked").map((event) => event.handler)))
      .toEqual(new Set(['["branch.intake","ready"]', '["relay","ready"]']));
    expect(result).toMatchObject({netMatches: true, divergence: null, steps: 3});
    expect(result.finalMarking).toEqual(FINISHED);
    expect(firingIds(sink.records())).toEqual([id(START, 0), id(MOVE, 1), id(FINISH, 2)]);
    expect(cursor.peekAttempt()).toBeNull();
  });

  it("names the qualified firing IDs when strict replay runs out of order", () => {
    const setup = fixture();
    const tape = record(setup, new JsonlJournal(), REORDERED);
    const cursor = new ReplayCursor(tape, {owner: "pipeline"});

    expect(() => bindCompositionReplay(setup.contract, setup.net, cursor)).toThrow(expect.objectContaining({
      name: ReplayOrderError.name,
      expected: id(MOVE, 0),
      got: id(START, 0),
      owner: "pipeline",
    }));
  });

  it("retains the first compare divergence on the shared cursor", () => {
    const setup = fixture();
    const tape = record(setup, new JsonlJournal());
    const cursor = new ReplayCursor(tape);
    const checked = [];
    const reject = (transition) => () => { checked.push(transition); return false; };
    const first = tape.find((event) => event.event === "guard_checked" && event.firingId === id(START, 0));

    const result = bindCompositionReplay(setup.contract, setup.net, cursor, {
      mode: "compare",
      live: {
        "branch.intake": {guard: {start: reject(START)}},
        relay: {guard: {move: reject(MOVE)}},
      },
    });

    expect(checked).toEqual([START]);
    expect(result.divergence).toBe(cursor.divergence);
    expect(result.divergence).toMatchObject({
      kind: "guard", expected: true, got: false, firingId: id(START, 0), sequence: first.sequence,
    });
    expect(result.steps).toBe(0);
    expect(result.finalMarking).toEqual(setup.net.initialMarking);
  });

  it("uses sparse live conditions with local place names and member-specific predicate refs", () => {
    const setup = fixture();
    const cursor = new ReplayCursor(record(setup, new JsonlJournal()));
    const guardInputs = [];
    const intakeTokens = [];
    const relayTokens = [];

    const result = bindCompositionReplay(setup.contract, setup.net, cursor, {live: {
      "branch.intake": {
        guard: {finish: (inputs) => { guardInputs.push(inputs); return inputs.inbox[0].data.id === 3; }},
        predicate: {ready: (token) => { intakeTokens.push(token); return token.data.id === 3; }},
      },
      relay: {predicate: {ready: (token) => { relayTokens.push(token); return token.data.id === 2; }}},
    }});

    expect(result).toMatchObject({divergence: null, steps: 3, finalMarking: FINISHED});
    expect(guardInputs).toContainEqual({inbox: [job(3)]});
    expect(guardInputs.every((inputs) => Object.keys(inputs).join() === "inbox")).toBe(true);
    expect(new Set(intakeTokens.map((token) => token.data.id))).toEqual(new Set([3]));
    expect(new Set(relayTokens.map((token) => token.data.id))).toEqual(new Set([2]));
  });

  it("refuses to append to the same DurableJournal unless opted in", () => {
    const setup = fixture();
    const database = openDatabase(":memory:");
    try {
      const journal = new DurableJournal(database, "pipeline");
      const tape = record(setup, journal);
      const cursor = ReplayCursor.fromJournal(journal);

      expect(() => bindCompositionReplay(setup.contract, setup.net, cursor, {journal})).toThrow(/allowSameJournal/);
      expect(journal.records()).toEqual(tape);
      expect(cursor.peekAttempt()).toBe(0);

      const result = bindCompositionReplay(setup.contract, setup.net, cursor, {journal, allowSameJournal: true});

      expect(result).toMatchObject({netMatches: true, divergence: null, steps: 3, finalMarking: FINISHED});
      expect(firingIds(journal.records().slice(tape.length))).toEqual(firingIds(tape));
      expect(cursor.peekAttempt()).toBeNull();
    } finally {
      database.close();
    }
  });

  it("replays a Python registration's exact stamped revision and raw predicate refs", () => {
    const setup = fixture();
    const idle = "relay.idle";
    const source = "relay.idle_input";
    const inhibit = consume("relay.queue", idle, "ready");
    setup.net = {
      ...setup.net,
      places: [...setup.net.places, place(source)],
      transitions: [...setup.net.transitions, {name: idle}],
      arcs: [
        ...setup.net.arcs,
        consume(source, idle),
        {...inhibit, consume: {...inhibit.consume, mode: "inhibit"}},
      ],
    };
    setup.contract = {
      ...setup.contract,
      sourceSha256: netSha256(setup.net),
      members: {...setup.contract.members, relay: {
        ...setup.contract.members.relay, handlerlessTransitions: ["idle"],
      }},
    };
    const python = JSON.parse(execFileSync(PYTHON, [
      "-c", PYTHON_TAPE, JSON.stringify(netDocument(setup.net)), JSON.stringify(SEQUENCE),
    ], {encoding: "utf8"}));
    const cursor = new ReplayCursor(python.records);
    const {kind, sequence, recorded_at, ...revision} = cursor.netRevision();

    const result = bindCompositionReplay(setup.contract, setup.net, cursor);

    expect(netSha256(parseNet(revision))).toBe(python.revisionSha256);
    expect(revision.transitions).toContainEqual(expect.objectContaining({name: START, handler: `velocitron:synth:${START}`}));
    expect(new Set(python.records.filter((event) => event.event === "predicate_checked").map((event) => event.handler)))
      .toEqual(new Set(["ready"]));
    expect(python.records.some((event) => event.transition === idle)).toBe(false);
    expect(result).toMatchObject({netMatches: true, divergence: null, steps: 3});
    expect(result.finalMarking).toEqual(FINISHED);
    expect(cursor.peekAttempt()).toBeNull();
  });

  it("does not accept a different member's predicate ref for the same firing ID", () => {
    const setup = fixture();
    const tape = record(setup, new JsonlJournal()).map((event) =>
      event.event === "predicate_checked" && event.firingId === id(MOVE, 0)
        ? {...event, handler: '["branch.intake","ready"]'}
        : event,
    );

    expect(() => bindCompositionReplay(setup.contract, setup.net, new ReplayCursor(tape)))
      .toThrow(ReplayOrderError);
  });

  it("uses the revision's predicate namespace when raw and scoped strings collide", () => {
    const setup = fixture();
    const {net, contract, handlers} = setup;
    const ref = '["relay","ready"]';
    const blocker = "relay.blocker";
    const input = consume(blocker, MOVE, ref);
    const inhibit = {...input, consume: {...input.consume, mode: "inhibit"}};
    setup.net = {
      ...net,
      places: [...net.places, place(blocker)],
      arcs: [inhibit, ...net.arcs],
      initialMarking: {...net.initialMarking, [blocker]: [job(4)]},
    };
    setup.contract = {...contract, sourceSha256: netSha256(setup.net), members: {...contract.members, relay: {
      ...contract.members.relay, predicateRefs: {ready: "ready", [ref]: ref},
    }}};
    setup.handlers = {...handlers, relay: {...handlers.relay, predicate: {...handlers.relay.predicate, [ref]: () => false}}};
    const tape = record(setup, new JsonlJournal());

    const result = bindCompositionReplay(setup.contract, setup.net, new ReplayCursor(tape));

    expect(result).toMatchObject({netMatches: true, divergence: null, steps: 3});
    expect(result.finalMarking).toEqual({...FINISHED, [blocker]: [job(4)]});
  });

  it("rejects a partial predicate namespace in strict mode but continues in compare mode", () => {
    const setup = fixture();
    const [revision, ...events] = record(setup, new JsonlJournal());
    const hybrid = {...revision, arcs: revision.arcs.map((arc) =>
      arc.to.transition === FINISH && arc.consume?.predicate?.handler !== undefined
        ? {...arc, consume: {...arc.consume, predicate: {handler: "ready"}}}
        : arc,
    )};
    const tape = [hybrid, ...events];
    const strict = new ReplayCursor(tape);

    expect(() => bindCompositionReplay(setup.contract, setup.net, strict)).toThrow(ReplayNetMismatch);
    expect(strict.peekAttempt()).toBe(0);

    const result = bindCompositionReplay(setup.contract, setup.net, new ReplayCursor(tape), {mode: "compare"});
    expect(result).toMatchObject({netMatches: false, divergence: null, steps: 3, finalMarking: FINISHED});
  });
});
