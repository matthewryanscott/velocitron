/**
 * Python `repr` for key grouping and violation messages.
 *
 * Token data may be unhashable, so a key value is grouped by this text, and
 * the same text is what the message carries. A missing field is `<absent>`,
 * which is distinct from a present null (`None`).
 */

import type {Token} from "@velocitron/engine";

const ABSENT: unique symbol = Symbol("absent");

export function pyRepr(value: unknown): string {
  if (value === ABSENT) return "<absent>";
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return pyReprNumber(value);
  if (typeof value === "string") return pyReprString(value);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return `[${value.map((item) => pyRepr(item)).join(", ")}]`;
  if (typeof value === "object") return pyReprObject(value);
  return String(value);
}

export function pyTuple(items: readonly unknown[]): string {
  if (items.length === 1) return `(${pyRepr(items[0])},)`;
  return `(${items.map((item) => pyRepr(item)).join(", ")})`;
}

export function pyList(items: readonly unknown[]): string {
  return `[${items.map((item) => pyRepr(item)).join(", ")}]`;
}

function pyReprNumber(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (value === Infinity) return "inf";
  if (value === -Infinity) return "-inf";
  if (Object.is(value, -0)) return "-0.0";
  // JSON integers arrive as numbers. A whole safe integer matches Python's int repr.
  return String(value);
}

function pyReprString(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === quote) out += `\\${quote}`;
    else if (code < 32 || code === 127) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return `${out}${quote}`;
}

function pyReprObject(value: object): string {
  const record = value as Record<string, unknown>;
  const parts = Object.keys(record).map((key) => `${pyRepr(key)}: ${pyRepr(record[key])}`);
  return `{${parts.join(", ")}}`;
}

export function keyFields(key: string | readonly string[]): readonly string[] {
  return typeof key === "string" ? [key] : [...key];
}

export function keyValue(token: Token, fields: readonly string[]): readonly unknown[] {
  const data = token.data ?? {};
  return fields.map((field) => (Object.hasOwn(data, field) ? data[field] : ABSENT));
}

/** One field renders as that value. Several fields render as a tuple. */
export function keyRepr(value: readonly unknown[]): string {
  if (value.length === 1) return pyRepr(value[0]);
  return pyTuple(value);
}
