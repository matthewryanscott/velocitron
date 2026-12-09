import {execFileSync} from "node:child_process";
import {describe, expect, it} from "vitest";

import {HandlerRegistry} from "@velocitron/engine";
import {parseNet} from "@velocitron/petrinet";
import {ReplayBase, ReplayCursor, replayRun} from "@velocitron/replay";

import {PYTHON} from "../engine/python.mjs";

const DOCUMENT = {
  name: "carry",
  places: [
    {name: "src", accepts: ["job"]},
    {name: "dst", accepts: ["job"]},
  ],
  transitions: [{name: "move"}],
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

const PYTHON_TAPE = String.raw`
import json
import sys

from velocitron_engine import Engine, HandlerRegistry, Token
from velocitron_journal import JsonlJournal, serialize_record_value
from velocitron_netbase import VelocitronNet, net_sha256
from velocitron_petrinet import parse_net

document = json.loads(sys.argv[1])
net = parse_net(document)

class Live(VelocitronNet):
    NET_NAME = net.name
    SOURCE = "carry.petrinet"
    SOURCE_SHA256 = net_sha256(net)
    GENERATED_METHODS = {"move": "fire_move"}
    INPUT_PLACES = {"move": ("src",)}
    OUTPUT_PLACES = {"move": ("dst",)}

    def fire_move(self, *, src):
        del src
        return {"dst": [Token("job", {"done": True})]}

class Cel:
    def compile(self, expr):
        return expr

    def eval(self, compiled, data):
        del compiled, data
        return False

journal = JsonlJournal()
registration = Live().register_into(HandlerRegistry(), net, journal=journal)
engine = Engine(registration.registry, journal=journal, cel_adapter=Cel())
final = engine.advance(registration.net, registration.net.initial_marking)
records = json.loads(json.dumps(list(journal.records()), default=serialize_record_value))
marking = {
    place: [{"type": token.type, "data": dict(token.data)} for token in tokens]
    for place, tokens in final.items()
}
print(json.dumps({
    "records": records,
    "marking": marking,
    "handler": next(transition.handler for transition in registration.net.transitions if transition.name == "move"),
}))
`;

describe("a Python tape of a handlerless transition", () => {
  it("matches the stamped digest and replays the recorded marking", () => {
    // given: Python registration stamped the handlerless transition and recorded the run
    const python = JSON.parse(execFileSync(PYTHON, ["-c", PYTHON_TAPE, JSON.stringify(DOCUMENT)], {
      encoding: "utf8",
    }));
    const net = parseNet(DOCUMENT);
    const cursor = new ReplayCursor(python.records);

    // when: TypeScript replays that tape against the unstamped net
    const result = replayRun(net, new ReplayBase(cursor), new HandlerRegistry(), cursor, {
      celAdapter: {compile: (source) => source, evaluate: () => false},
    });

    // then: the digest agrees with the stamped Python copy, and the token landed
    expect(python.handler).toBe("velocitron:synth:move");
    expect(result.netMatches).toBe(true);
    expect(result.divergence).toBeNull();
    expect(result.steps).toBe(1);
    expect(result.finalMarking.dst).toEqual(python.marking.dst);
  });
});
