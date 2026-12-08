import {execFileSync} from "node:child_process";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {HandlerRegistry} from "@velocitron/engine";
import {DurableJournal, openDatabase, readEvents, replayEvents} from "@velocitron/journal/node";
import {parseNet} from "@velocitron/petrinet";
import {Engine} from "@velocitron/runtime";
import {PYTHON} from "./python.mjs";

// One net, written by each engine into sqlite and replayed by the other.
// Trace records share the sequence stream and are counted apart from the
// causal events. Ids and timestamps are not compared.

const NET = {
  name: "round_trip",
  places: [
    {name: "inbox", accepts: ["job"]},
    {name: "done", accepts: ["job"]},
  ],
  transitions: [{name: "finish", handler: "finish"}],
  arcs: [
    {from: {place: "inbox"}, to: {transition: "finish"}, consume: {type: "job"}},
    {
      from: {transition: "finish"},
      to: {place: "done"},
      produce: {destination: "done", type: "job"},
    },
  ],
  initialMarking: {inbox: [{type: "job", data: {n: 1}}]},
};

const INSTANCE = "round-trip";
const STRIP = new Set([
  "firingId", "injectionId", "timestamps", "at", "method", "recorded_at", "sequence",
]);

const PYTHON_SIDE = String.raw`
import json
import sys
from pathlib import Path

from velocitron_engine import HandlerRegistry, Token
from velocitron_journal import DurableJournal, open_database, read_events, replay_events
from velocitron_petrinet import parse_net
from velocitron_runtime import Engine

NET = json.loads(Path(sys.argv[2]).read_text())
INSTANCE = "round-trip"
STRIP = {"firingId", "injectionId", "timestamps", "at", "method", "recorded_at", "sequence"}

def project_marking(marking):
    projected = {}
    for place, tokens in marking.items():
        plain = [{"type": token.type, "data": dict(token.data)} for token in tokens]
        if plain:
            projected[place] = plain
    return projected

def project_value(value):
    if isinstance(value, Token):
        return {"type": value.type, "data": project_value(value.data)}
    if isinstance(value, dict):
        return {key: project_value(item) for key, item in value.items() if key not in STRIP}
    if isinstance(value, (list, tuple)):
        return [project_value(item) for item in value]
    return value

def project_events(events):
    causal = []
    traces = 0
    for event in events:
        if event.kind == "trace":
            traces += 1
            continue
        causal.append({"kind": event.kind, "payload": project_value(dict(event.payload))})
    return causal, traces

def run(database_path):
    net = parse_net(NET)
    connection = open_database(Path(database_path))
    journal = DurableJournal(connection, INSTANCE)
    registry = HandlerRegistry()
    def finish(handler_input):
        token = next(iter(handler_input["inputTokens"].values()))[0]
        return {
            "status": "completed",
            "outputTokens": {"done": [Token("job", dict(token.data))]},
            "error": None,
            "metadata": {},
        }
    registry.register_transition("finish", finish)
    engine = Engine(registry, journal=journal, deposit_violation="raise")
    marking = engine.advance(net, net.initial_marking, max_steps=5)
    marking, _record = engine.inject_token(
        net, marking, "inbox", Token("job", {"n": 2}), attempt=0, replace=False,
    )
    marking, _record = engine.inject_token(
        net, marking, "inbox", Token("job", {"n": 3}), attempt=1, replace=True,
    )
    connection.close()
    return project_marking(marking)

def read(database_path):
    net = parse_net(NET)
    connection = open_database(Path(database_path))
    events = read_events(connection, INSTANCE)
    connection.close()
    causal, traces = project_events(events)
    return {
        "causal": causal,
        "marking": project_marking(replay_events(net, events)),
        "traceCount": traces,
    }

command, database_path = sys.argv[3], sys.argv[4]
if command == "write":
    live = run(database_path)
    readback = read(database_path)
    print(json.dumps({"live": live, "readback": readback}))
elif command == "read":
    print(json.dumps(read(database_path)))
else:
    raise SystemExit(f"unknown command {command}")
`;

function projectValue(value) {
  if (Array.isArray(value)) return value.map(projectValue);
  if (value !== null && typeof value === "object") {
    const projected = {};
    for (const [key, item] of Object.entries(value)) {
      if (!STRIP.has(key)) projected[key] = projectValue(item);
    }
    return projected;
  }
  return value;
}

function projectMarking(marking) {
  const projected = {};
  for (const [place, tokens] of Object.entries(marking ?? {})) {
    if (tokens.length > 0) {
      projected[place] = tokens.map((token) => ({type: token.type, data: token.data}));
    }
  }
  return projected;
}

function writeTypescript(databasePath) {
  const net = parseNet(NET);
  const database = openDatabase(databasePath);
  const journal = new DurableJournal(database, INSTANCE);
  const registry = new HandlerRegistry();
  registry.registerTransition("finish", ({inputTokens}) => {
    const token = Object.values(inputTokens)[0][0];
    return {
      status: "completed",
      outputTokens: {done: [{type: "job", data: {...token.data}}]},
      error: null,
      metadata: {},
    };
  });
  const engine = new Engine(registry, {journal, depositViolation: "raise"});
  let marking = engine.advance(net, net.initialMarking, {maxSteps: 5});
  marking = engine.inject(net, marking, "inbox", {type: "job", data: {n: 2}}, {
    attempt: 0,
    replace: false,
  }).marking;
  marking = engine.inject(net, marking, "inbox", {type: "job", data: {n: 3}}, {
    attempt: 1,
    replace: true,
  }).marking;
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  database.close();
  return projectMarking(marking);
}

function readTypescript(databasePath) {
  const net = parseNet(NET);
  const database = openDatabase(databasePath);
  const events = readEvents(database, INSTANCE);
  const replayed = replayEvents(net, events);
  database.close();
  const causal = [];
  let traceCount = 0;
  for (const event of events) {
    if (event.kind === "trace") {
      traceCount += 1;
      continue;
    }
    causal.push({kind: event.kind, payload: projectValue(event.payload)});
  }
  return {causal, marking: projectMarking(replayed), traceCount};
}

function python(command, databasePath, netPath) {
  return JSON.parse(execFileSync(PYTHON, [
    "-c", PYTHON_SIDE, "journal-roundtrip", netPath, command, databasePath,
  ], {encoding: "utf8"}));
}

describe("cross-language sqlite journal", () => {
  it("replays a TypeScript log in Python and a Python log in TypeScript", () => {
    // given: the same net and handler, each written to its own sqlite file
    const directory = mkdtempSync(join(tmpdir(), "velocitron-journal-"));
    const netPath = join(directory, "net.json");
    const typescriptPath = join(directory, "typescript.sqlite");
    const pythonPath = join(directory, "python.sqlite");
    writeFileSync(netPath, JSON.stringify(NET));
    const typescriptLive = writeTypescript(typescriptPath);

    // when: each language replays the other's log, and replays its own
    const pythonRead = python("read", typescriptPath, netPath);
    const pythonWrote = python("write", pythonPath, netPath);
    const typescriptRead = readTypescript(pythonPath);
    const typescriptOwn = readTypescript(typescriptPath);

    // then: causal events, markings, and trace counts match
    expect(pythonRead.marking).toEqual(typescriptLive);
    expect(typescriptOwn.marking).toEqual(typescriptLive);
    expect(typescriptRead.marking).toEqual(pythonWrote.live);
    expect(pythonWrote.readback.marking).toEqual(pythonWrote.live);
    expect(typescriptOwn.causal).toEqual(pythonRead.causal);
    expect(typescriptRead.causal).toEqual(pythonWrote.readback.causal);
    expect(typescriptOwn.causal).toEqual(pythonWrote.readback.causal);
    expect(pythonWrote.readback.traceCount).toBeGreaterThan(0);
    expect(typescriptOwn.traceCount).toBe(pythonWrote.readback.traceCount);
    expect(pythonRead.traceCount).toBe(typescriptOwn.traceCount);
  });
});
