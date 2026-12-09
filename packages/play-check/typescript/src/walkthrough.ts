import type {FiringRecord, InjectionRecord, Marking, Token} from "@velocitron/engine";

import type {CheckResult, PlayTrace, StepFailure, StepResult} from "./model.js";

export type WalkScope = "step" | "neighbors" | "subnet";

export interface MarkingJson {
  readonly [place: string]: readonly {readonly type: string; readonly data: Token["data"]}[];
}

export interface WalkthroughStep {
  readonly number: number | null;
  readonly heading: string;
  readonly statement: string;
  readonly line: number;
  readonly status: string;
  readonly prose: string;
  readonly checks: readonly CheckResult[];
  readonly before: MarkingJson | null;
  readonly after: MarkingJson | null;
}

export interface WalkthroughDocument {
  readonly play: string;
  readonly title: string;
  readonly path: string;
  readonly pathTitle: string | null;
  readonly net: string;
  readonly status: "passed" | "failed";
  readonly scope: string;
  readonly prose: string;
  readonly steps: readonly WalkthroughStep[];
  readonly failure: {
    readonly code: string;
    readonly message: string;
    readonly line: number;
    readonly column: number;
    readonly details: readonly string[];
  } | null;
}

/** One marking as JSON. Places with no tokens are omitted. */
export function markingJson(marking: Marking): MarkingJson {
  const document: Record<string, {type: string; data: Token["data"]}[]> = {};
  for (const [place, tokens] of Object.entries(marking)) {
    if (tokens.length === 0) continue;
    document[place] = tokens.map((token) => ({type: token.type, data: token.data}));
  }
  return document;
}

function heading(number: number, statement: string): string {
  return `${number}. ${statement}`;
}

function stepDocument(
  number: number | null,
  result: StepResult,
  status: string,
): WalkthroughStep {
  const changes = result.step.kind !== "expect" && result.step.kind !== "assume";
  return {
    number,
    heading: number === null ? result.step.statement : heading(number, result.step.statement),
    statement: result.step.statement,
    line: result.step.position.line,
    status,
    prose: result.step.prose,
    checks: result.checks,
    before: changes ? markingJson(result.before) : null,
    after: changes ? markingJson(result.after) : null,
  };
}

function failureDocument(number: number, failure: StepFailure): WalkthroughStep {
  return {
    number,
    heading: heading(number, failure.step.statement),
    statement: failure.step.statement,
    line: failure.step.position.line,
    status: "failed",
    prose: failure.step.prose,
    checks: failure.checks,
    before: markingJson(failure.before),
    after: null,
  };
}

/**
 * Step a checked path as a walkthrough document.
 *
 * Each marking-changing step carries the marking before and after it.
 * Paired Graphviz graphs and PlantUML stay in the Python package: this
 * runtime has no `netTwinDots` and does not draw a sequence diagram.
 */
export function walkthroughDocument(
  trace: PlayTrace,
  options: {readonly scope?: WalkScope} = {},
): WalkthroughDocument {
  const scope = options.scope ?? trace.play.scope ?? "step";
  const steps: WalkthroughStep[] = [];
  let number = 0;
  for (const result of trace.steps) {
    if (result.step.kind === "expect") {
      const previous = steps[steps.length - 1];
      if (previous !== undefined) {
        steps[steps.length - 1] = {
          ...previous,
          checks: [...previous.checks, ...result.checks],
          prose: [previous.prose, result.step.prose].filter((part) => part.length > 0).join("\n\n"),
        };
      }
      continue;
    }
    number += 1;
    steps.push(stepDocument(number, result, "completed"));
  }
  if (trace.failure !== null && trace.failure.step.kind !== "expect") {
    number += 1;
    steps.push(failureDocument(number, trace.failure));
  } else if (trace.failure?.step.kind === "expect") {
    const previous = steps[steps.length - 1];
    if (previous !== undefined) {
      steps[steps.length - 1] = {
        ...previous,
        status: "failed",
        checks: [...previous.checks, ...trace.failure.checks],
      };
    }
  }
  return {
    play: trace.play.name,
    title: trace.play.title ?? trace.play.name,
    path: trace.path.name,
    pathTitle: trace.path.title,
    net: trace.subject.label,
    status: trace.passed ? "passed" : "failed",
    scope,
    prose: [trace.play.prose, trace.path.prose].filter((part) => part.length > 0).join("\n\n"),
    steps,
    failure: trace.failure === null
      ? null
      : {
          code: trace.failure.diagnostic.code,
          message: trace.failure.diagnostic.message,
          line: trace.failure.diagnostic.line,
          column: trace.failure.diagnostic.column,
          details: trace.failure.diagnostic.details,
        },
  };
}

/** One token in a play trace: its type and JSON data. */
export interface TraceTokenJson {
  readonly type: string;
  readonly data: Token["data"];
}

/** One marking in a play trace: each place name and the tokens that sit there. */
export interface TraceMarkingJson {
  readonly [place: string]: readonly TraceTokenJson[];
}

/** An injection record in a play trace. Ids and timestamps are left out. */
export interface TraceInjectionJson {
  readonly kind: "injection";
  readonly place: string;
  readonly injectionKind: InjectionRecord["kind"];
  readonly tokens: readonly TraceTokenJson[];
  readonly replaced: readonly TraceTokenJson[];
}

/** A firing record in a play trace. Ids and timestamps are left out. */
export interface TraceFiringJson {
  readonly kind: "firing";
  readonly transition: string;
  readonly status: FiringRecord["status"];
  readonly inputTokens: TraceMarkingJson;
  readonly outputTokens: TraceMarkingJson;
}

export type TraceRecordJson = TraceInjectionJson | TraceFiringJson;

/** One expect condition in a play trace: the text, whether it held, and the values. */
export interface TraceCheckJson {
  readonly text: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** One played step in a play trace. The failing step is `failure` on the document. */
export interface TraceStepJson {
  readonly line: number;
  readonly kind: StepResult["step"]["kind"];
  readonly statement: string;
  readonly records: readonly TraceRecordJson[];
  readonly afterEach: readonly TraceMarkingJson[];
  readonly checks: readonly TraceCheckJson[];
  readonly after: TraceMarkingJson;
}

/** The failing step, present on the trace and absent from `steps`. */
export interface TraceFailureJson {
  readonly line: number;
  readonly statement: string;
  readonly code: string;
  readonly message: string;
  readonly details: readonly string[];
}

/**
 * The play trace document Python `trace_json` writes.
 *
 * `status` is `"passed"` or `"failed"`. `inherited` counts the replayed
 * prefix. `failure` is null when the path passed. Each step has its line,
 * kind, statement, projected records, the marking after each record, its
 * checks, and the marking after the step.
 */
export interface TraceJsonDocument {
  readonly play: string;
  readonly path: string;
  readonly status: "passed" | "failed";
  readonly inherited: number;
  readonly initial: TraceMarkingJson;
  readonly steps: readonly TraceStepJson[];
  readonly failure: TraceFailureJson | null;
}

function plainData(data: Token["data"]): Token["data"] {
  // A CEL result can be a null-prototype object. The pinned trace is JSON.
  return JSON.parse(JSON.stringify(data)) as Token["data"];
}

function tokenJson(token: Token): TraceTokenJson {
  return {type: token.type, data: plainData(token.data)};
}

function tokensJson(tokens: readonly Token[]): TraceTokenJson[] {
  return tokens.map((token) => tokenJson(token));
}

/** Places in name order, empty places left out, as Python `marking_json` writes them. */
function traceMarkingJson(marking: Marking): TraceMarkingJson {
  const document: Record<string, TraceTokenJson[]> = {};
  for (const place of Object.keys(marking).sort()) {
    const tokens = marking[place] ?? [];
    if (tokens.length === 0) continue;
    document[place] = tokensJson(tokens);
  }
  return document;
}

function bindingJson(binding: Readonly<Record<string, readonly Token[]>>): TraceMarkingJson {
  const document: Record<string, TraceTokenJson[]> = {};
  for (const [place, tokens] of Object.entries(binding)) {
    document[place] = tokensJson(tokens);
  }
  return document;
}

function recordJson(record: FiringRecord | InjectionRecord): TraceRecordJson {
  if ("injectionId" in record) {
    return {
      kind: "injection",
      place: record.place,
      injectionKind: record.kind,
      tokens: tokensJson(record.tokens),
      replaced: tokensJson(record.replaced),
    };
  }
  return {
    kind: "firing",
    transition: record.transition,
    status: record.status,
    inputTokens: bindingJson(record.inputTokens),
    outputTokens: bindingJson(record.outputTokens),
  };
}

function checkJson(check: CheckResult): TraceCheckJson {
  return {text: check.text, ok: check.ok, detail: check.detail};
}

/**
 * One path as the pinned play trace document.
 *
 * The same document Python `trace_json` writes for fixtures and tools:
 * per step the statement, the projected records, the marking after each
 * record, the checks, and the marking after the step. Timestamps, which
 * the engine takes from the wall clock, are left out. `walkthroughDocument`
 * is a separate document.
 */
export function traceJson(trace: PlayTrace): TraceJsonDocument {
  const failure = trace.failure;
  return {
    play: trace.play.name,
    path: trace.path.name,
    status: failure === null ? "passed" : "failed",
    inherited: trace.inherited,
    initial: traceMarkingJson(trace.initial),
    steps: trace.steps.map((result) => ({
      line: result.step.position.line,
      kind: result.step.kind,
      statement: result.step.statement,
      records: result.records.map((record) => recordJson(record)),
      afterEach: result.markings.map((marking) => traceMarkingJson(marking)),
      checks: result.checks.map((check) => checkJson(check)),
      after: traceMarkingJson(result.after),
    })),
    failure: failure === null
      ? null
      : {
          line: failure.step.position.line,
          statement: failure.step.statement,
          code: failure.diagnostic.code,
          message: failure.diagnostic.message,
          details: [...failure.diagnostic.details],
        },
  };
}

/** Markdown for one checked path. It names each statement and does not embed DOT. */
export function renderWalkthrough(trace: PlayTrace): string {
  const document = walkthroughDocument(trace);
  const lines = [`# ${document.title}`, "", `Path \`${document.path}\` against ${document.net}.`, ""];
  if (document.prose.length > 0) lines.push(document.prose, "");
  for (const step of document.steps) {
    lines.push(`## ${step.heading}`, "");
    if (step.prose.length > 0) lines.push(step.prose, "");
    if (step.before !== null) {
      lines.push("Before:", "", "```json", JSON.stringify(step.before), "```", "");
    }
    if (step.after !== null) {
      lines.push("After:", "", "```json", JSON.stringify(step.after), "```", "");
    }
    for (const check of step.checks) {
      lines.push(`- ${check.ok ? "ok" : "fail"} \`${check.text}\`${check.detail.length > 0 ? ` — ${check.detail}` : ""}`);
    }
    if (step.checks.length > 0) lines.push("");
  }
  if (document.failure !== null) {
    lines.push(
      `Failed ${document.failure.code}: ${document.failure.message}`,
      "",
    );
  }
  return lines.join("\n");
}
