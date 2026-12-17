import assert from "node:assert/strict";
import {it} from "node:test";
import {netToDot} from "../dist/index.js";

const decorations = {
  nodes: {"place:P": {copies: true, beside: true}},
  arcs: {},
  quietColors: [],
  shownFields: {},
};

function read(place, transition) {
  return {from: {place}, to: {transition}, consume: {type: "job", mode: "read", weight: 1}};
}

it("avoids authored place and transition names for a local copy", () => {
  // given: a place and a transition already use the first two candidate IDs
  const net = {
    name: "loop",
    places: [{name: "P", accepts: ["job"]}, {name: "P@T", accepts: ["job"]}],
    transitions: [{name: "T"}, {name: "copy_1"}],
    arcs: [
      read("P", "T"),
      {from: {transition: "T"}, to: {place: "P"}, produce: {type: "job", destination: "P"}},
      read("P@T", "copy_1"),
    ],
  };
  // when: T reads and writes the same local copy
  const dot = netToDot(net, {decorations});
  // then: the copy has its own node, arcs and rank beside T
  assert.ok(dot.includes('"copy_2" [shape=ellipse'));
  assert.ok(dot.includes('"copy_2" -> "T"') && dot.includes('"T" -> "copy_2"'));
  assert.ok(dot.includes('rank=same; "copy_2"; "T";'));
  assert.ok(dot.includes('"P@T" -> "copy_1"'));
});

it("keeps a shared copy distinct from a local copy with the same ID", () => {
  // given: A and B share P, but the transition named A+B has its own copy
  const net = {
    name: "choice",
    places: [{name: "P", accepts: ["job"]}, {name: "start", accepts: ["job"]}],
    transitions: ["A", "B", "A+B", "P@A+B"].map((name) => ({name})),
    arcs: [read("start", "A"), read("start", "B"), ...["A", "B", "A+B"].map((t) => read("P", t))],
  };
  // when: a transition already uses the ID both copies would get
  const dot = netToDot(net, {decorations});
  // then: only the two siblings share a node
  assert.ok(dot.includes('rank=same; "A"; "copy_1"; "B";'));
  assert.ok(dot.includes('"copy_1" -> "A"') && dot.includes('"copy_1" -> "B"'));
  assert.ok(dot.includes('rank=same; "copy_2"; "A+B";'));
  assert.ok(dot.includes('"copy_2" -> "A+B"'));
});

it("does not merge local copies when names contain at signs", () => {
  // given: two different place and transition pairs spell P@A@B
  const net = {
    name: "local",
    places: ["P", "P@A"].map((name) => ({name, accepts: ["job"]})),
    transitions: [{name: "A@B"}, {name: "B"}],
    arcs: [read("P@A", "B"), read("P", "A@B")],
  };
  // when: both places use local copies
  const dot = netToDot(net, {fusionModes: {P: "copies", "P@A": "copies"}});
  // then: each transition reads its own place
  assert.ok(dot.includes('"P@A@B" -> "A@B"'));
  assert.ok(dot.includes('"copy_1" -> "B"'));
});
