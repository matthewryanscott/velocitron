import {
  Environment,
  EvaluationError as BackendEvaluationError,
  ParseError as BackendParseError,
  TypeError as BackendTypeError,
  type Context,
  type ParseResult,
} from "../vendor/cel-js/lib/index.js";
import {registerMapOperators, UnsignedInt} from "../vendor/cel-js/lib/evaluator.js";
import {CelCompileError, CelEvaluationError, normalizeCelError} from "./errors.js";
import {snapshotJson} from "./json.js";
import {parseNumericExpression} from "./numeric.js";
import type {CelAdapter, ReadonlyJsonObject} from "./types.js";

function promoteJsonIntegers(value: unknown): unknown {
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      value[index] = promoteJsonIntegers(value[index]);
    }
    return value;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = promoteJsonIntegers(record[key]);
  }
  return value;
}

const INT64_MAX = 9223372036854775807n;

function unsignedBits(value: object): bigint | undefined {
  return value instanceof UnsignedInt ? value.valueOf() : undefined;
}

function jsonSafeInteger(bits: bigint): number {
  const number = Number(bits);
  if (Number.isSafeInteger(number) && BigInt(number) === bits) return number;
  throw new CelEvaluationError({
    code: "invalid_result",
    summary: "CEL produced an integer outside the JSON safe-integer range",
  });
}

function unwrapNumber(value: unknown): unknown {
  if (typeof value === "object" && value !== null) {
    const bits = unsignedBits(value);
    if (bits !== undefined) return bits;
  }
  return value;
}

/**
 * Lossy numeric equality, matching the CEL conformance suite and the Python
 * backends: two integers compare exactly, and an integer compared with a
 * double is converted to double first.
 */
function numbersEqual(left: unknown, right: unknown): boolean {
  const a = unwrapNumber(left);
  const b = unwrapNumber(right);
  if (typeof a === "bigint" && typeof b === "bigint") return a === b;
  if (
    (typeof a !== "bigint" && typeof a !== "number") ||
    (typeof b !== "bigint" && typeof b !== "number")
  ) {
    return false;
  }
  return Number(a) === Number(b);
}

/**
 * cel-js rejects statically typed mixed numbers (`1 == 1.0`, `size(x) == 1.0`)
 * even though a free variable already compares at runtime. One direction is
 * enough: cel-js adds the reverse and `!=`.
 */
function registerCrossTypeNumbers(environment: Environment): Environment {
  const pairs = [
    ["int", "double"],
    ["int", "uint"],
    ["uint", "double"],
  ] as const;
  for (const [left, right] of pairs) {
    environment.registerOperator(`${left} == ${right}`, numbersEqual);
  }
  registerMapOperators(environment);
  environment.registerFunction("int(uint): int", (value: unknown) => {
    const bits = typeof value === "object" && value !== null ? unsignedBits(value) : undefined;
    if (bits === undefined || bits > INT64_MAX) {
      throw new Error("int() type error: integer overflow");
    }
    return bits;
  });
  return environment;
}

function jsonResult(value: unknown, active = new WeakSet<object>()): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) {
      return value;
    }
    throw new CelEvaluationError({
      code: "invalid_result",
      summary: "CEL produced a number that cannot cross a JSON boundary safely",
    });
  }
  if (typeof value === "bigint") return jsonSafeInteger(value);
  if (typeof value !== "object") {
    throw new CelEvaluationError({
      code: "invalid_result",
      summary: `CEL produced a non-JSON ${typeof value} result`,
    });
  }
  const bits = unsignedBits(value);
  if (bits !== undefined) return jsonSafeInteger(bits);
  if (active.has(value)) {
    throw new CelEvaluationError({
      code: "invalid_result",
      summary: "CEL produced a cyclic result",
    });
  }
  active.add(value);
  if (Array.isArray(value)) {
    const result = value.map((item) => jsonResult(item, active));
    active.delete(value);
    return result;
  }
  if (value instanceof Map) {
    const result = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of value) {
      const name = String(key);
      if (Object.hasOwn(result, name)) {
        throw new CelEvaluationError({
          code: "invalid_result",
          summary: "CEL map keys overlap after conversion to JSON strings",
        });
      }
      result[name] = jsonResult(item, active);
    }
    active.delete(value);
    return result;
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    active.delete(value);
    throw new CelEvaluationError({
      code: "invalid_result",
      summary: "CEL produced a non-JSON object result",
    });
  }
  const result = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value)) result[key] = jsonResult(item, active);
  active.delete(value);
  return result;
}

/** Default synchronous browser adapter over @marcbachmann/cel-js 8. */
export class DefaultCelAdapter implements CelAdapter {
  readonly #environment = registerCrossTypeNumbers(new Environment({
    // The Python backends accept mixed literals such as {'kind': 'held', 'id': binding.x[0].id}.
    homogeneousAggregateLiterals: false,
    limits: {maxAstNodes: 10_000, maxDepth: 100},
    unlistedVariablesAreDyn: true,
  }));
  readonly #programsBySource = new Map<string, object>();
  readonly #runsByProgram = new WeakMap<object, ParseResult>();

  compile(source: string): unknown {
    const cached = this.#programsBySource.get(source);
    if (cached !== undefined) return cached;

    try {
      const run = parseNumericExpression(this.#environment, source);
      const program = Object.freeze(Object.create(null)) as object;
      this.#programsBySource.set(source, program);
      this.#runsByProgram.set(program, run);
      return program;
    } catch (error) {
      if (error instanceof BackendParseError) throw normalizeCelError(error, "compile");
      throw new CelCompileError({
        code: "backend_error",
        summary: error instanceof Error && error.message.length > 0
          ? error.message
          : "CEL compile failed",
      });
    }
  }

  evaluate(compiled: unknown, context: ReadonlyJsonObject): unknown {
    if (typeof compiled !== "object" || compiled === null) {
      throw new CelEvaluationError({
        code: "invalid_program",
        summary: "CEL program was not compiled by this adapter",
      });
    }
    const run = this.#runsByProgram.get(compiled);
    if (run === undefined) {
      throw new CelEvaluationError({
        code: "invalid_program",
        summary: "CEL program was not compiled by this adapter",
      });
    }

    const snapshot = snapshotJson(context);
    if (snapshot.issues.length > 0 || typeof snapshot.value !== "object" || snapshot.value === null || Array.isArray(snapshot.value)) {
      throw new CelEvaluationError({
        code: "invalid_context",
        summary: "CEL context must be a JSON object",
      });
    }

    try {
      const result: unknown = run(promoteJsonIntegers(snapshot.value) as Context);
      if (
        (typeof result === "object" || typeof result === "function") &&
        result !== null &&
        "then" in result &&
        typeof result.then === "function"
      ) {
        throw new CelEvaluationError({
          code: "async_result",
          summary: "CEL evaluation must be synchronous",
        });
      }
      return jsonResult(result);
    } catch (error) {
      if (error instanceof CelEvaluationError) throw error;
      if (error instanceof BackendEvaluationError || error instanceof BackendTypeError) {
        throw normalizeCelError(error, "eval");
      }
      throw new CelEvaluationError({
        code: "backend_error",
        summary: error instanceof Error && error.message.length > 0
          ? error.message
          : "CEL evaluation failed",
      });
    }
  }
}

export function createDefaultCelAdapter(): CelAdapter {
  return new DefaultCelAdapter();
}
