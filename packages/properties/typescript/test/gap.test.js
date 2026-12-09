import assert from "node:assert/strict";
import test from "node:test";

import {capacityProperties, checkMarking, checkReplay} from "../dist/index.js";

const net = {
  name: "box",
  places: [{name: "shelf", accepts: ["job"], capacityPerColorKey: {key: "id", max: 1}}],
  transitions: [],
  arcs: [],
};

const adapter = {
  compile(source) {
    return source;
  },
  evaluate() {
    return false;
  },
};

test("the property-pass names check a marking", () => {
  // given: a shelf that already holds two tokens of one key
  const marking = {
    shelf: [
      {type: "job", data: {id: "a"}},
      {type: "job", data: {id: "a"}},
    ],
  };

  // when: the three names run
  const caps = capacityProperties(net);
  const report = checkMarking(net, marking, [], {celAdapter: adapter});
  const replay = checkReplay(net, {}, [], [], {celAdapter: adapter});

  // then: capacity is read, the extra token is a finding, and an empty replay is ok
  assert.equal(caps.length, 1);
  assert.equal(caps[0].place, "shelf");
  assert.equal(caps[0].key, "id");
  assert.equal(report.ok, false);
  assert.equal(report.violations[0].kind, "at-most-n");
  assert.equal(report.violations[0].place, "shelf");
  assert.equal(replay.ok, true);
  assert.equal(Object.hasOwn(report, "ok"), false);
});
