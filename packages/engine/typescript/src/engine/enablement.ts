/**
 * Text for one enablement explanation. The wording matches the Python engine
 * so a diagnostic can be compared across the two implementations.
 */

import type {TokenBinding} from "../registry/types.js";
import type {ConsumeArc, Token} from "../schema/types.js";
import type {EnablementGate, EnablementReason} from "./types.js";

export function reason(input: {
  readonly gate: EnablementGate;
  readonly message: string;
  readonly place?: string | null;
  readonly arc?: number | null;
  readonly tokens?: readonly Token[];
  readonly binding?: TokenBinding | null;
  readonly details?: readonly string[];
}): EnablementReason {
  return {
    gate: input.gate,
    message: input.message,
    place: input.place ?? null,
    arc: input.arc ?? null,
    tokens: input.tokens ?? [],
    binding: input.binding ?? null,
    details: input.details ?? [],
  };
}

export function jsonText(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortKeys(item));
  if (typeof value === "object" && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function celValueText(value: unknown): string {
  if (value === true || value === false || value === null) return JSON.stringify(value);
  try {
    const text = jsonText(value);
    if (typeof text === "string") return text;
  } catch {
    // A non-JSON diagnostic value is shown with String, as Python uses repr.
  }
  return String(value);
}

/** Python `repr` for the few results a guard returns. */
export function pythonRepr(value: unknown): string {
  if (value === true) return "True";
  if (value === false) return "False";
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return JSON.stringify(value);
  return celValueText(value);
}

export function tokenText(token: Token): string {
  return `${token.type} ${jsonText(token.data)}`;
}

export function bindingText(binding: TokenBinding): string {
  return Object.entries(binding)
    .map(([place, tokens]) => `(${place}) ${tokens.map((token) => tokenText(token)).join(", ")}`)
    .join("; ");
}

/** An input arc in `.petrinet` chain notation: `(p) -color-> [t]`. */
export function arcText(arc: ConsumeArc): string {
  const head = arc.consume.mode === "read" ? "->?" : arc.consume.mode === "inhibit" ? "->0" : "->";
  return `(${arc.from.place}) -${arc.consume.type}${head} [${arc.to.transition}]`;
}

/**
 * `name.field = value` for each selection `expr` makes from `env`.
 *
 * A diagnostic aid: the same regular expression the Python engine uses, so a
 * selection inside a string literal may be listed too.
 */
export function selectedValues(expr: string, env: Readonly<Record<string, unknown>>): string {
  const selection = /\b([A-Za-z_][A-Za-z0-9_]*)((?:\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]+\])+)/g;
  const stepPattern = /\.([A-Za-z_][A-Za-z0-9_]*)|\[([0-9]+)\]/g;
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const match of expr.matchAll(selection)) {
    const root = match[1] ?? "";
    const path = match[2] ?? "";
    const whole = match[0];
    if (!Object.hasOwn(env, root) || seen.has(whole)) continue;
    seen.add(whole);
    let value: unknown = env[root];
    let missing = false;
    for (const step of path.matchAll(stepPattern)) {
      const field = step[1];
      const index = step[2];
      if (field !== undefined && isRecord(value)) {
        if (!Object.hasOwn(value, field)) {
          missing = true;
          break;
        }
        value = value[field];
      } else if (index !== undefined && Array.isArray(value)) {
        const at = Number(index);
        if (at >= value.length) {
          missing = true;
          break;
        }
        value = value[at];
      } else {
        missing = true;
        break;
      }
    }
    parts.push(`${whole} = ${missing ? "missing" : celValueText(value)}`);
  }
  return parts.join(", ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function bindingEqual(left: TokenBinding, right: TokenBinding): boolean {
  const leftPlaces = Object.keys(left);
  if (leftPlaces.length !== Object.keys(right).length) return false;
  for (const place of leftPlaces) {
    const leftTokens = left[place] ?? [];
    const rightTokens = right[place];
    if (rightTokens === undefined || leftTokens.length !== rightTokens.length) return false;
    for (let index = 0; index < leftTokens.length; index += 1) {
      const a = leftTokens[index];
      const b = rightTokens[index];
      if (a === undefined || b === undefined || a.type !== b.type || !sameJson(a.data, b.data)) {
        return false;
      }
    }
  }
  return true;
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJson(left[index], right[index])) return false;
    }
    return true;
  }
  if (typeof left !== "object" || Array.isArray(right)) return false;
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const keys = Object.keys(leftRecord);
  if (keys.length !== Object.keys(rightRecord).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(rightRecord, key) || !sameJson(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

export function callableName(fn: unknown): string | null {
  if (typeof fn !== "function") return null;
  const name = (fn as {name?: unknown}).name;
  return typeof name === "string" && name !== "" ? name : null;
}
