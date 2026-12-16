import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {describe, it} from "node:test";
import {fileURLToPath} from "node:url";
import {
  CelCompileError,
  CelEvaluationError,
  createDefaultCelAdapter,
} from "../dist/index.js";

const TABLE = fileURLToPath(new URL("../../../spec/conformance/cel-numeric.json", import.meta.url));

function asNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return Number.NaN;
}

function observe(adapter, expr, data) {
  let program;
  try {
    program = adapter.compile(expr);
  } catch (error) {
    if (error instanceof CelCompileError || error instanceof CelEvaluationError) {
      return {kind: "error"};
    }
    throw error;
  }
  try {
    const value = adapter.evaluate(program, data);
    if (typeof value === "boolean") return {kind: "bool", value};
    if (typeof value === "string") return {kind: "string", value};
    if (typeof value === "number") return {kind: "number", value};
    return {kind: "other", value: typeof value};
  } catch (error) {
    if (error instanceof CelEvaluationError || error instanceof CelCompileError) {
      return {kind: "error"};
    }
    throw error;
  }
}

function matches(outcome, spec) {
  if (spec.kind === "error") return outcome.kind === "error";
  if (spec.kind === "bool") return outcome.kind === "bool" && outcome.value === spec.value;
  if (spec.kind === "string") return outcome.kind === "string" && outcome.value === spec.value;
  if (spec.kind === "int") {
    return outcome.kind === "number"
      && Number.isSafeInteger(outcome.value)
      && outcome.value === asNumber(spec.value);
  }
  if (spec.kind === "double") {
    if (spec.value === "nan") return outcome.kind === "number" && Number.isNaN(outcome.value);
    if (spec.value === "inf") return outcome.kind === "number" && outcome.value === Infinity;
    if (spec.value === "-inf") return outcome.kind === "number" && outcome.value === -Infinity;
    return outcome.kind === "number" && outcome.value === asNumber(spec.value);
  }
  return false;
}

describe("literal ordering", () => {
  it("rounds only mixed comparisons, in either direction", () => {
    // given: adjacent integers that round to the same double
    const adapter = createDefaultCelAdapter();
    const source = `[
      9007199254740992.0 < (9007199254740993u),
      -(9007199254740993) >= -9007199254740992.0,
      9007199254740993u > 9007199254740992,
      9007199254740993 - 9007199254740992
    ]`;
    // when: the same expression also uses exact integer arithmetic
    const values = adapter.evaluate(adapter.compile(source), {});
    // then: integer comparisons and subtraction retain the low bit
    assert.deepEqual(values, [false, true, true, 1]);
  });
});

describe("shared numeric cases", () => {
  const document = JSON.parse(readFileSync(TABLE, "utf8"));

  it("matches the contract, and a waiver still differs", () => {
    // given: the shared table and the default adapter
    const adapter = createDefaultCelAdapter();
    const problems = [];
    const seen = new Set();
    for (const row of document.rows) {
      if (seen.has(row.id)) problems.push(`duplicate id ${row.id}`);
      seen.add(row.id);
      const waiver = row.waive?.typescript;
      const wanted = waiver === undefined ? row.expect : waiver.result;
      if (waiver !== undefined && matches(waiver.result, row.expect)) {
        problems.push(`${row.id} waiver matches the contract`);
        continue;
      }
      const data = row.data === undefined ? {} : JSON.parse(row.data);
      // when: the expression runs on JSON this engine parsed
      const got = observe(adapter, row.expr, data);
      // then: TypeScript matches its pinned result
      if (!matches(got, wanted)) {
        problems.push(`${row.id}: ${row.expr} got ${JSON.stringify(got)} wanted ${JSON.stringify(wanted)}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});
