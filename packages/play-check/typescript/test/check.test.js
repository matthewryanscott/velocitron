import {mkdtempSync, readdirSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";

import {parsePlay, PlayError} from "@velocitron/play";
import {PlayCheckError, checkPlay, renderWalkthrough, walkthroughDocument} from "../dist/index.js";

const NET = `net shop "Shop"

(orders) -purchase-> [accept] -purchase-> (accepted)

marking initial (orders) <- $o
$o: purchase {"id": "o-1"}
`;

function playAt(body, net = NET) {
  const root = mkdtempSync(join(tmpdir(), "play-check-"));
  writeFileSync(join(root, "shop.petrinet"), net);
  writeFileSync(join(root, "shop.play"), body);
  return {root, play: parsePlay(body, join(root, "shop.play"))};
}

test("checkPlay carries the consumed token and steps a walkthrough", () => {
  // given: a handlerless net and a play that fires the one transition
  const {play} = playAt(
    'play shop "One purchase"\n'
    + 'net "shop.petrinet"\n'
    + "fire [accept]\n"
    + 'expect (accepted) has purchase {"id": "o-1"}\n'
    + "expect (orders) empty\n",
  );
  // when: the package checks the play and renders the path
  const report = checkPlay(play);
  // then: symbolic firing moved the token, and the walkthrough names the step
  assert.equal(report.passed, true);
  const trace = report.traces[0];
  assert.equal(trace.final.accepted[0].data.id, "o-1");
  assert.equal((trace.final.orders ?? []).length, 0);
  const document = walkthroughDocument(trace);
  assert.equal(document.steps[0].statement, "fire [accept]");
  assert.match(renderWalkthrough(trace), /accept/);
});

test("an unknown place is SC202", () => {
  // given: a play that names a place the net does not have
  const {play} = playAt(
    'play shop "Missing"\nnet "shop.petrinet"\ninject (missing) <- purchase {}\n',
  );
  // when: the check resolves the play
  // then: resolution fails before anything plays
  assert.throws(() => checkPlay(play), (error) => error instanceof PlayCheckError && error.code === "SC202");
});

test("a failed expect stops the path", () => {
  // given: a play whose expect does not match the marking after the firing
  const {play} = playAt(
    'play shop "Wrong"\n'
    + 'net "shop.petrinet"\n'
    + "fire [accept]\n"
    + 'expect (orders) has purchase {"id": "o-1"}\n',
  );
  // when: the path plays until the expect
  const report = checkPlay(play);
  // then: the failure is on the trace, not an exception
  assert.equal(report.passed, false);
  const diagnostic = report.diagnostics()[0];
  assert.equal(diagnostic.code, "SC307");
  assert.equal(report.traces[0].failure.diagnostic.code, "SC307");
});

test("an advance leaves a timed handler transition for the author", () => {
  // given: [remind] has a handler; carrying its token would guess its output
  const net = 'net remind "Remind"\n'
    + "(kept) -teardown-> [remind] -teardown-> (asked)\n"
    + "@remind_clock: (clock) -tick->? [remind]\n"
    + '[remind] timer clock (clock) cel "clock.now >= kept.remindAt"\n'
    + "[remind] timer bind kept (kept)\n"
    + '[remind] handler "remind@task_vms"\n'
    + "marking start (kept) <- $k\n"
    + "marking start (clock) <- $c\n"
    + '$k: teardown {"n": 1, "remindAt": 100}\n'
    + '$c: tick {"now": 0}\n';
  const {play} = playAt(
    'play shop "Remind"\nnet "shop.petrinet"\nmarking start\nadvance 100\n'
    + "expect enabled [remind]\n"
    + 'fire [remind] -> (asked) teardown {"n": 2, "remindAt": 100}\n'
    + 'expect (asked) == teardown {"n": 2, "remindAt": 100}\n',
    net,
  );
  // when: the play is checked
  const report = checkPlay(play);
  // then: the advance matured nothing; the author's fire gave the output
  assert.equal(report.passed, true, report.diagnostics().map((d) => d.message).join("\n"));
});

const KITCHEN = `net kitchen "Kitchen"

(tickets) -ticket-> [cook] -dish-> (pass)
`;

test("with chooses a binding other than the first", () => {
  // given: two tickets, and a fire that names the second one
  const clauses = [
    'with (tickets) {"id": "t-2"}',
    "with (tickets) $t2",
    "with (tickets) #1",
  ];
  for (const clause of clauses) {
    const {play} = playAt(
      'play kitchen "Second ticket"\n'
      + 'net "shop.petrinet"\n'
      + "marking none\n"
      + '$t1: ticket {"id": "t-1"}\n'
      + '$t2: ticket {"id": "t-2"}\n'
      + "inject (tickets) <- $t1, $t2\n"
      + `fire [cook] ${clause} -> (pass) dish {"id": "t-2"}\n`
      + "expect (tickets) == $t1\n",
      KITCHEN,
    );
    // when: the play is checked
    const report = checkPlay(play);
    // then: the named ticket was consumed, not the first enabled binding
    assert.equal(report.passed, true, report.diagnostics().map((item) => `${item.code} ${item.message}`).join("\n"));
    const fired = report.traces[0].steps[1];
    assert.equal(fired.consumed.tickets[0].data.id, "t-2");
    assert.equal(fired.after.tickets[0].data.id, "t-1");
  }
});

test("a with clause that matches nothing lists the viable bindings", () => {
  // given: two enabled bindings, and a with clause that names neither
  const {play} = playAt(
    'play kitchen "Miss"\n'
    + 'net "shop.petrinet"\n'
    + "marking none\n"
    + "inject (tickets) <- ticket {\"id\": \"t-1\"}, ticket {\"id\": \"t-2\"}\n"
    + 'fire [cook] with (tickets) {"id": "nope"} -> (pass) dish {"id": "x"}\n',
    KITCHEN,
  );
  // when: the fire cannot choose a binding
  const report = checkPlay(play);
  // then: SC302 lists each viable binding, then what is enabled now
  const diagnostic = report.diagnostics()[0];
  assert.equal(diagnostic.code, "SC302");
  assert.equal(
    diagnostic.message,
    'no enabled binding of [cook] matches with (tickets) {"id": "nope"}',
  );
  assert.deepEqual(diagnostic.details, [
    'viable binding: (tickets) ticket {"id": "t-1"}',
    'viable binding: (tickets) ticket {"id": "t-2"}',
    "enabled now: [cook]",
  ]);
});

test("an out of range with index is SC302", () => {
  // given: one ticket and an index past it
  const {play} = playAt(
    'play kitchen "Index"\n'
    + 'net "shop.petrinet"\n'
    + "marking none\n"
    + 'inject (tickets) <- ticket {"id": "t-1"}\n'
    + "fire [cook] with (tickets) #4 -> (pass) dish {\"id\": \"t-1\"}\n",
    KITCHEN,
  );
  // when: the index is resolved against the place
  const diagnostic = checkPlay(play).diagnostics()[0];
  // then: the count is reported, counting from 0
  assert.equal(diagnostic.code, "SC302");
  assert.equal(diagnostic.message, "(tickets) holds 1 tokens; #4 counts from 0");
});

const TIMER = `net retry "Retry"

(waiting) -job-> [retry] -job-> (done)
(clock) -tick->? [retry]
[retry] timer clock (clock) cel "clock.now >= job.nextAt"
[retry] timer bind job (waiting)
`;

test("a fire that is not enabled includes each enablement reason", () => {
  // given: the clock is before the job's next time
  const {play} = playAt(
    'play retry "Early"\n'
    + 'net "shop.petrinet"\n'
    + "marking none\n"
    + '$job: job {"nextAt": 600}\n'
    + "inject (waiting) <- $job\n"
    + 'inject (clock) <- tick {"now": 300}\n'
    + 'fire [retry] -> (done) job {"nextAt": 600}\n',
    TIMER,
  );
  // when: the fire is checked
  const diagnostic = checkPlay(play).diagnostics()[0];
  // then: the timer reason comes before the enabled-now line
  assert.equal(diagnostic.code, "SC301");
  assert.equal(diagnostic.message, "[retry] is not enabled");
  assert.deepEqual(diagnostic.details, [
    "timer `clock.now >= job.nextAt` is false (clock.now = 300, job.nextAt = 600)",
    "enabled now: nothing",
  ]);
});

test("a failed expect enabled appends why each missing transition waits", () => {
  // given: retry's timer does not hold
  const {play} = playAt(
    'play retry "Expect"\n'
    + 'net "shop.petrinet"\n'
    + "marking none\n"
    + '$job: job {"nextAt": 600}\n'
    + "inject (waiting) <- $job\n"
    + 'inject (clock) <- tick {"now": 300}\n'
    + "expect enabled [retry]\n",
    TIMER,
  );
  // when: the expectation is checked
  const diagnostic = checkPlay(play).diagnostics()[0];
  // then: the enabled-now line stays, and the timer reason follows it
  assert.equal(diagnostic.code, "SC307");
  assert.equal(
    diagnostic.details[0],
    "enabled [retry]: enabled now: nothing; [retry]: timer `clock.now >= job.nextAt` is false (clock.now = 300, job.nextAt = 600)",
  );
});

test("an empty place explains the arc instead of only the enabled-now line", () => {
  // given: nothing sits in (orders)
  const {play} = playAt(
    'play shop "Empty"\nnet "shop.petrinet"\nmarking none\nfire [accept]\n',
    'net shop "Shop"\n\n(orders) -purchase-> [accept] -purchase-> (accepted)\n',
  );
  // when: accept is fired
  const diagnostic = checkPlay(play).diagnostics()[0];
  // then: SC301 names the short arc, then what is enabled
  assert.equal(diagnostic.code, "SC301");
  assert.equal(diagnostic.details[0], "arc (orders) -purchase-> [accept] needs 1 purchase token; (orders) holds 0 that match, of 0");
  assert.equal(diagnostic.details.at(-1), "enabled now: nothing");
});

function tokenProjection(token) {
  // A CEL result can be a null-prototype object. The pinned trace is JSON.
  return {type: token.type, data: JSON.parse(JSON.stringify(token.data))};
}

function markingProjection(marking) {
  const projected = {};
  for (const place of Object.keys(marking).sort()) {
    const tokens = marking[place] ?? [];
    if (tokens.length === 0) continue;
    projected[place] = tokens.map((token) => tokenProjection(token));
  }
  return projected;
}

function bindingProjection(binding) {
  const projected = {};
  for (const [place, tokens] of Object.entries(binding)) {
    if (tokens.length === 0) continue;
    projected[place] = tokens.map((token) => tokenProjection(token));
  }
  return projected;
}

function recordProjection(record) {
  if ("injectionId" in record) {
    return {
      kind: "injection",
      place: record.place,
      injectionKind: record.kind,
      tokens: record.tokens.map((token) => tokenProjection(token)),
      replaced: record.replaced.map((token) => tokenProjection(token)),
    };
  }
  return {
    kind: "firing",
    transition: record.transition,
    status: record.status,
    inputTokens: bindingProjection(record.inputTokens),
    outputTokens: bindingProjection(record.outputTokens),
  };
}

function projectReport(report) {
  return report.traces.map((trace) => ({
    play: trace.play.name,
    path: trace.path.name,
    status: trace.passed ? "passed" : "failed",
    inherited: trace.inherited,
    initial: markingProjection(trace.initial),
    steps: trace.steps.map((step) => ({
      line: step.step.position.line,
      kind: step.step.kind,
      statement: step.step.statement,
      records: step.records.map((record) => recordProjection(record)),
      afterEach: step.markings.map((marking) => markingProjection(marking)),
      checks: step.checks.map((check) => ({text: check.text, ok: check.ok, detail: check.detail})),
      after: markingProjection(step.after),
    })),
    failure: trace.failure === null ? null : {
      line: trace.failure.step.position.line,
      statement: trace.failure.step.statement,
      code: trace.failure.diagnostic.code,
      message: trace.failure.diagnostic.message,
      details: [...trace.failure.diagnostic.details],
    },
  }));
}

test("the play corpus matches the pinned traces", () => {
  // given: each conformance play and the trace Python pins
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const cases = join(root, "packages/spec/conformance/play");
  const names = readdirSync(cases, {withFileTypes: true})
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  // when: TypeScript checks each play
  for (const name of names) {
    const directory = join(cases, name);
    const source = join(directory, "case.play");
    const report = checkPlay(parsePlay(readFileSync(source, "utf8"), source));
    const expected = JSON.parse(readFileSync(join(directory, "expected.trace.json"), "utf8"));
    // then: the trace matches the pinned one, including failures
    assert.deepEqual(projectReport(report), expected, name);
  }
});

test("a play parse error stays a PlayError from the grammar package", () => {
  // given: source that is not a play
  // when: the grammar package parses it
  // then: the failure is the grammar package's error, not a check
  assert.throws(() => parsePlay("not a play\n"), (error) => error instanceof PlayError);
});
