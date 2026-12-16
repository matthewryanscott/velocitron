import assert from "node:assert/strict";
import test from "node:test";

import {FACTS, ProofReportError, proofReportStatus, readProofReport} from "../dist/index.js";

function report(facts, status = "proved") {
  return {
    version: 1,
    tool: "velocitron 0.1.0",
    net: "sound",
    source: "sound.petrinet",
    status,
    facts,
    model: {roles: {}, domains: {}, unsupported: {}},
  };
}

test("FACTS names the facts prove accepts", () => {
  // then: the request names match the Python tuple, including plural invariants
  assert.deepEqual(FACTS, ["choice", "invariants", "soundness", "boundedness", "refinement"]);
});

test("readProofReport accepts a version 1 document", () => {
  // given: one proved invariant fact
  const document = report([
    {
      fact: "invariant",
      subject: "place invariant 1",
      status: "proved",
      statement: "i + o = 1",
      findings: [],
    },
  ]);
  // when: the document is read
  const parsed = readProofReport(document);
  // then: the fact and the net are kept
  assert.equal(parsed.net, "sound");
  assert.equal(parsed.facts[0].fact, "invariant");
  assert.equal(parsed.facts[0].details, undefined);
  assert.equal(parsed.source, "sound.petrinet");
});

for (const method of [undefined, "incidence-matrix", "state-space"]) {
  test(`readProofReport keeps invariant details ${method ? `with ${method}` : "without a method"}`, () => {
    // given: a computed invariant with a suggested declaration
    const document = report([{
      fact: "invariant",
      subject: "place invariant 1",
      status: "proved",
      statement: "i + o = 1",
      details: {
        suggestion: "invariant (i) + (o) = 1",
        ...(method === undefined ? {} : {method}),
      },
      findings: [],
    }]);
    // when: the reader opens the report
    const [proof] = readProofReport(document).facts;
    // then: the reader keeps the suggestion and does not infer a method
    assert.equal(proof.details.suggestion, "invariant (i) + (o) = 1");
    assert.equal(proof.details.method, method);
  });
}

test("readProofReport keeps zero and positive bounds for merged places", () => {
  // given: one place never receives a token
  const document = report([{
    fact: "boundedness",
    subject: "boundedness",
    status: "proved",
    statement: "Every place has a finite bound.",
    details: {bounds: {"desk.done": 0, "desk.waiting": 2}},
    findings: [],
  }]);
  // when: the reader opens the proof
  const [proof] = readProofReport(document).facts;
  // then: the bounds include the empty place
  assert.deepEqual(proof.details.bounds, {"desk.done": 0, "desk.waiting": 2});
});

test("readProofReport keeps a pump that starts at the initial marking", () => {
  // given: the first firing adds a token without consuming one
  const document = report([{
    fact: "boundedness",
    subject: "boundedness",
    status: "refuted",
    statement: "Every place has a finite bound.",
    findings: [{
      kind: "pump",
      summary: "Each firing adds a token to (desk.done).",
      place: "desk.done",
      path: [],
      marking: {},
      cycle: [{kind: "fire", transition: "desk.add"}],
      play: "desk.boundedness-1.play",
    }],
  }], "refuted");
  // when: the reader opens the counterexample
  const [pump] = readProofReport(document).facts[0].findings;
  // then: the empty prefix is distinct from the repeatable firing
  assert.equal(pump.place, "desk.done");
  assert.deepEqual(pump.path, []);
  assert.deepEqual(pump.marking, {});
  assert.deepEqual(pump.cycle, [{kind: "fire", transition: "desk.add"}]);
  assert.equal(pump.play, "desk.boundedness-1.play");
});

test("readProofReport rejects a document that is not a report", () => {
  // when / then: a list is not a report
  assert.throws(() => readProofReport([]), ProofReportError);
  assert.throws(() => readProofReport({...report([]), version: 2}), ProofReportError);
  assert.throws(
    () => readProofReport(report([{fact: "invariants", subject: "x", status: "proved", statement: "x", findings: []}])),
    ProofReportError,
  );
});

test("proofReportStatus prefers refuted, then unknown", () => {
  // then: the rule matches the proof report
  assert.equal(proofReportStatus([{status: "proved"}, {status: "unknown"}]), "unknown");
  assert.equal(proofReportStatus([{status: "unknown"}, {status: "refuted"}]), "refuted");
  assert.equal(proofReportStatus([{status: "proved"}]), "proved");
  assert.equal(proofReportStatus([]), "proved");
});
