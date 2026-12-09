/**
 * Check one marking, or every marking a record stream reconstructs.
 *
 * The walker splits each place's `inputTokens` into per-arc slices of
 * `weight`, in net arc order across consume-mode and read-mode arcs. Only
 * the consume slices are removed. Read tokens stay. Output tokens are
 * appended. Removal is by equality, counting duplicates. Any firing status
 * other than `completed` leaves the marking unchanged. An injection appends,
 * except kind `update`, which replaces the place. A stream that does not
 * fit the net or the marking throws `PropertyError`.
 */

import {createDefaultCelAdapter, type CelAdapter} from "@velocitron/cel";
import type {Arc, ConsumeArc, Marking, Net, ReadonlyJsonObject, Token} from "@velocitron/engine";

import {
  AtMostN,
  EventuallyReaches,
  FiringBinding,
  KeyCorrelation,
  MarkingInvariant,
  PlaceEmpty,
  PropertyError,
  PropertyReport,
  PropertyViolation,
  type Property,
  type Scope,
  type ViolationKind,
} from "./kinds.js";
import {keyFields, keyRepr, keyValue, pyList, pyRepr, pyTuple} from "./repr.js";

export interface PropertyCheckOptions {
  /** Defaults to `createDefaultCelAdapter()`. Python's keyword is `cel_adapter`. */
  readonly celAdapter?: CelAdapter;
}

type MutableMarking = Record<string, Token[]>;

export function capacityProperties(net: Net): AtMostN[] {
  const properties: AtMostN[] = [];
  for (const place of net.places) {
    const capacity = place.capacityPerColorKey;
    if (capacity === undefined) continue;
    const key = typeof capacity.key === "string" ? capacity.key : [...capacity.key];
    properties.push(new AtMostN({place: place.name, max: capacity.max, key}));
  }
  return properties;
}

export function checkMarking(
  net: Net,
  marking: Marking,
  properties: Iterable<Property> = [],
  options: PropertyCheckOptions = {},
): PropertyReport {
  const props = [...properties];
  for (const prop of props) {
    if (isReplayOnly(prop)) {
      throw new PropertyError(`${prop.constructor.name} is a replay-only property; use checkReplay`);
    }
  }
  const checker = new Checker(net, adapterOf(options));
  const violations: PropertyViolation[] = [];
  for (const prop of [...capacityProperties(net), ...props]) {
    violations.push(...checker.checkStepwise(prop, marking, null));
  }
  return new PropertyReport(violations);
}

export function checkReplay(
  net: Net,
  initialMarking: Marking,
  records: Iterable<object>,
  properties: Iterable<Property> = [],
  options: PropertyCheckOptions = {},
): PropertyReport {
  const props = [...properties];
  const checker = new Checker(net, adapterOf(options));
  const walker = new ReplayWalker(net, initialMarking);
  const always = [...capacityProperties(net), ...props].filter(
    (prop) => !isReplayOnly(prop) && scopeOf(prop) === "always",
  );
  const quiescence = props.filter((prop) => !isReplayOnly(prop) && scopeOf(prop) === "quiescence");
  const bindings = props.filter((prop): prop is FiringBinding => prop instanceof FiringBinding);
  const reaches = props.filter((prop): prop is EventuallyReaches => prop instanceof EventuallyReaches);
  const violations: PropertyViolation[] = [];
  const entered = reaches.map((prop) => walker.enteredKeys(prop));

  const checkAlways = (step: number | null): void => {
    for (const prop of always) violations.push(...checker.checkStepwise(prop, walker.marking, step));
  };

  checkAlways(null);
  let step = 0;
  for (const record of records) {
    const fields = recordFields(record);
    walker.apply(fields);
    checkAlways(step);
    for (const prop of bindings) violations.push(...checker.checkBinding(prop, fields, step));
    for (let index = 0; index < reaches.length; index += 1) {
      const prop = reaches[index];
      const keys = entered[index];
      if (prop === undefined || keys === undefined) continue;
      for (const key of walker.newEntries(prop, fields)) keys.add(key);
    }
    step += 1;
  }

  for (const prop of quiescence) violations.push(...checker.checkStepwise(prop, walker.marking, null));
  for (let index = 0; index < reaches.length; index += 1) {
    const prop = reaches[index];
    const keys = entered[index];
    if (prop === undefined || keys === undefined) continue;
    violations.push(...checker.checkReaches(prop, keys, walker.marking));
  }
  return new PropertyReport(violations);
}

function adapterOf(options: PropertyCheckOptions): CelAdapter {
  return options.celAdapter ?? createDefaultCelAdapter();
}

function isReplayOnly(prop: Property): prop is EventuallyReaches | FiringBinding {
  return prop instanceof EventuallyReaches || prop instanceof FiringBinding;
}

function scopeOf(prop: Property): Scope {
  if (prop instanceof PlaceEmpty || prop instanceof MarkingInvariant || prop instanceof KeyCorrelation) {
    return prop.scope;
  }
  return "always";
}

function violation(
  kind: ViolationKind,
  message: string,
  place: string | null,
  step: number | null,
): PropertyViolation {
  return new PropertyViolation({kind, message, place, step});
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recordFields(record: object): Record<string, unknown> {
  if (!isPlainRecord(record)) throw new PropertyError("journal record must be an object");
  return record;
}

function pythonTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return false;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (typeof left === "number" && typeof right === "number" && Number.isNaN(left) && Number.isNaN(right)) {
    return false;
  }
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!deepEqual(left[index], right[index])) return false;
    }
    return true;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  if (keys.length !== Object.keys(rightRecord).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(rightRecord, key) || !deepEqual(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

function sameToken(left: Token, right: Token): boolean {
  return left.type === right.type && deepEqual(left.data, right.data);
}

function coerceToken(token: unknown): Token {
  if (!isPlainRecord(token)) throw new PropertyError("record token must be an object with type and data");
  const type = token.type;
  if (typeof type !== "string") throw new PropertyError("record token is missing type");
  if (token.data === undefined) return {type, data: {}};
  if (!isPlainRecord(token.data)) throw new PropertyError("record token data must be an object");
  const data: Record<string, ReadonlyJsonObject[string]> = {};
  for (const key of Object.keys(token.data)) data[key] = token.data[key] as ReadonlyJsonObject[string];
  return {type, data};
}

function coerceTokens(tokens: unknown): Token[] {
  if (!Array.isArray(tokens)) throw new PropertyError("record tokens must be an array");
  return tokens.map((token) => coerceToken(token));
}

function tokenMap(value: unknown): Map<string, Token[]> {
  const map = new Map<string, Token[]>();
  if (value === undefined) return map;
  if (!isPlainRecord(value)) throw new PropertyError("record token map must be an object");
  for (const [place, tokens] of Object.entries(value)) map.set(place, coerceTokens(tokens));
  return map;
}

function isBindingArc(arc: Arc, transition: string): arc is ConsumeArc {
  if (!("consume" in arc) || arc.consume === undefined) return false;
  const mode = arc.consume.mode;
  if (mode !== "consume" && mode !== "read") return false;
  return arc.to.transition === transition;
}

class Checker {
  readonly #net: Net;
  readonly #adapter: CelAdapter;
  readonly #cache = new Map<string, unknown>();

  constructor(net: Net, adapter: CelAdapter) {
    this.#net = net;
    this.#adapter = adapter;
  }

  checkStepwise(prop: Property, marking: MutableMarking | Marking, step: number | null): PropertyViolation[] {
    if (prop instanceof AtMostN) return this.#atMostN(prop, marking, step);
    if (prop instanceof PlaceEmpty) return this.#placeEmpty(prop, marking, step);
    if (prop instanceof MarkingInvariant) return this.#invariant(prop, marking, step);
    if (prop instanceof KeyCorrelation) return this.#correlation(prop, marking, step);
    throw new PropertyError(`not a stepwise property: ${pyRepr(prop)}`);
  }

  checkBinding(prop: FiringBinding, record: Record<string, unknown>, step: number): PropertyViolation[] {
    if (!Object.hasOwn(record, "firingId") || record.status !== "completed" || record.transition !== prop.transition) {
      return [];
    }
    const bound: Token[] = [];
    const inputs = record.inputTokens;
    if (inputs !== undefined) {
      if (!isPlainRecord(inputs)) throw new PropertyError("record inputTokens must be an object");
      for (const tokens of Object.values(inputs)) bound.push(...coerceTokens(tokens));
    }
    if (prop.key !== null) {
      const fields = keyFields(prop.key);
      const distinct = new Set(bound.map((token) => keyRepr(keyValue(token, fields))));
      if (distinct.size <= 1) return [];
      const listed = [...distinct].sort();
      return [
        violation(
          "firing-binding",
          `firing of ${pyRepr(prop.transition)} bound tokens of ${distinct.size} distinct keys ${pyTuple(fields)}: ${pyList(listed)}`,
          null,
          step,
        ),
      ];
    }
    const failing = bound.filter((token) => !this.#tokenMatches(prop.cel, token));
    if (failing.length === 0) return [];
    return [
      violation(
        "firing-binding",
        `firing of ${pyRepr(prop.transition)} bound ${failing.length} token(s) failing ${pyRepr(prop.cel)}`,
        null,
        step,
      ),
    ];
  }

  checkReaches(prop: EventuallyReaches, entered: ReadonlySet<string>, marking: MutableMarking | Marking): PropertyViolation[] {
    const fields = keyFields(prop.key);
    const reached = new Set<string>();
    for (const target of prop.targets) {
      for (const token of tokensAt(marking, target)) reached.add(keyRepr(keyValue(token, fields)));
    }
    const violations: PropertyViolation[] = [];
    for (const key of [...entered].sort()) {
      if (reached.has(key)) continue;
      violations.push(
        violation(
          "eventually-reaches",
          `key ${pyTuple(fields)} = ${key} entered ${pyRepr(prop.source)} but is in none of ${pyTuple(prop.targets)} at end of replay`,
          prop.source,
          null,
        ),
      );
    }
    return violations;
  }

  #compiled(expr: string): unknown {
    if (this.#cache.has(expr)) return this.#cache.get(expr);
    const compiled = this.#adapter.compile(expr);
    this.#cache.set(expr, compiled);
    return compiled;
  }

  #tokenMatches(cel: string | null, token: Token): boolean {
    if (cel === null) return true;
    try {
      return pythonTruthy(this.#adapter.evaluate(this.#compiled(cel), token.data));
    } catch {
      return false;
    }
  }

  #invariantHolds(cel: string, marking: MutableMarking | Marking): boolean {
    const counts: Record<string, number> = {};
    for (const place of this.#net.places) counts[place.name] = tokensAt(marking, place.name).length;
    try {
      return this.#adapter.evaluate(this.#compiled(cel), {count: counts}) === true;
    } catch {
      return false;
    }
  }

  #atMostN(prop: AtMostN, marking: MutableMarking | Marking, step: number | null): PropertyViolation[] {
    const tokens = tokensAt(marking, prop.place);
    if (prop.key === null) {
      if (tokens.length <= prop.max) return [];
      return [
        violation(
          "at-most-n",
          `place ${pyRepr(prop.place)} holds ${tokens.length} tokens; at most ${prop.max} allowed`,
          prop.place,
          step,
        ),
      ];
    }
    const fields = keyFields(prop.key);
    const groups = new Map<string, number>();
    for (const token of tokens) {
      const key = keyRepr(keyValue(token, fields));
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    const violations: PropertyViolation[] = [];
    for (const [key, count] of groups) {
      if (count <= prop.max) continue;
      violations.push(
        violation(
          "at-most-n",
          `place ${pyRepr(prop.place)} holds ${count} tokens for key ${pyTuple(fields)} = ${key}; at most ${prop.max} allowed`,
          prop.place,
          step,
        ),
      );
    }
    return violations;
  }

  #placeEmpty(prop: PlaceEmpty, marking: MutableMarking | Marking, step: number | null): PropertyViolation[] {
    const matching = tokensAt(marking, prop.place).filter((token) => this.#tokenMatches(prop.cel, token));
    if (matching.length === 0) return [];
    const qualifier = prop.cel === null ? "" : ` matching ${pyRepr(prop.cel)}`;
    return [
      violation(
        "place-empty",
        `place ${pyRepr(prop.place)} expected empty but holds ${matching.length} token(s)${qualifier}`,
        prop.place,
        step,
      ),
    ];
  }

  #invariant(prop: MarkingInvariant, marking: MutableMarking | Marking, step: number | null): PropertyViolation[] {
    if (this.#invariantHolds(prop.cel, marking)) return [];
    return [violation("marking-invariant", `invariant ${pyRepr(prop.cel)} does not hold`, null, step)];
  }

  #correlation(prop: KeyCorrelation, marking: MutableMarking | Marking, step: number | null): PropertyViolation[] {
    const fields = keyFields(prop.key);
    const witnesses = new Set(tokensAt(marking, prop.witnessPlace).map((token) => keyRepr(keyValue(token, fields))));
    const violations: PropertyViolation[] = [];
    for (const token of tokensAt(marking, prop.place)) {
      const key = keyRepr(keyValue(token, fields));
      if (witnesses.has(key)) continue;
      violations.push(
        violation(
          "key-correlation",
          `token in ${pyRepr(prop.place)} with key ${pyTuple(fields)} = ${key} has no same-key witness in ${pyRepr(prop.witnessPlace)}`,
          prop.place,
          step,
        ),
      );
    }
    return violations;
  }
}

function tokensAt(marking: MutableMarking | Marking, place: string): readonly Token[] {
  return marking[place] ?? [];
}

class ReplayWalker {
  readonly #net: Net;
  readonly marking: MutableMarking;

  constructor(net: Net, initialMarking: Marking) {
    this.#net = net;
    const marking: MutableMarking = {};
    for (const [place, tokens] of Object.entries(initialMarking)) {
      if (!Array.isArray(tokens)) throw new PropertyError("marking place must hold an array of tokens");
      marking[place] = tokens.map((token) => coerceToken(token));
    }
    this.marking = marking;
  }

  apply(record: Record<string, unknown>): void {
    if (Object.hasOwn(record, "injectionId")) this.#injection(record);
    else this.#firing(record);
  }

  enteredKeys(prop: EventuallyReaches): Set<string> {
    const fields = keyFields(prop.key);
    return new Set(tokensAt(this.marking, prop.source).map((token) => keyRepr(keyValue(token, fields))));
  }

  newEntries(prop: EventuallyReaches, record: Record<string, unknown>): Set<string> {
    const fields = keyFields(prop.key);
    let arrivals: Token[] = [];
    if (Object.hasOwn(record, "injectionId")) {
      if (record.place === prop.source) arrivals = coerceTokens(record.tokens);
    } else if (record.status === "completed") {
      const outputs = record.outputTokens;
      const raw = isPlainRecord(outputs) ? outputs[prop.source] : undefined;
      arrivals = coerceTokens(raw ?? []);
    }
    return new Set(arrivals.map((token) => keyRepr(keyValue(token, fields))));
  }

  #injection(record: Record<string, unknown>): void {
    const place = record.place;
    if (typeof place !== "string") throw new PropertyError("injection record is missing place");
    const tokens = coerceTokens(record.tokens);
    if (record.kind === "update") {
      this.marking[place] = tokens;
      return;
    }
    const existing = this.marking[place];
    if (existing === undefined) this.marking[place] = tokens;
    else existing.push(...tokens);
  }

  #firing(record: Record<string, unknown>): void {
    if (record.status !== "completed") return;
    const transition = record.transition;
    if (typeof transition !== "string") throw new PropertyError("completed firing record is missing transition");
    const inputTokens = tokenMap(record.inputTokens);
    for (const [place, tokens] of this.#consumed(transition, inputTokens)) this.#removeEach(place, tokens);
    for (const [place, tokens] of tokenMap(record.outputTokens)) this.#append(place, tokens);
  }

  #consumed(transition: string, inputTokens: ReadonlyMap<string, readonly Token[]>): Map<string, Token[]> {
    const offsets = new Map<string, number>();
    const consumed = new Map<string, Token[]>();
    for (const arc of this.#net.arcs) {
      if (!isBindingArc(arc, transition)) continue;
      const place = arc.from.place;
      const weight = arc.consume.weight;
      const start = offsets.get(place) ?? 0;
      const available = inputTokens.get(place) ?? [];
      const slice = available.slice(start, start + weight);
      if (slice.length !== weight) {
        throw new PropertyError(
          `record for transition ${pyRepr(transition)} carries fewer inputTokens for place ${pyRepr(place)} than the net's binding arcs require — the stream does not match this net`,
        );
      }
      offsets.set(place, start + weight);
      if (arc.consume.mode === "consume") {
        const bucket = consumed.get(place);
        if (bucket === undefined) consumed.set(place, [...slice]);
        else bucket.push(...slice);
      }
    }
    for (const [place, tokens] of inputTokens) {
      if ((offsets.get(place) ?? 0) !== tokens.length) {
        throw new PropertyError(
          `record for transition ${pyRepr(transition)} carries more inputTokens for place ${pyRepr(place)} than the net's binding arcs account for — the stream does not match this net`,
        );
      }
    }
    return consumed;
  }

  #removeEach(place: string, tokens: readonly Token[]): void {
    const available = this.marking[place] ?? [];
    this.marking[place] = available;
    for (const token of tokens) {
      const index = available.findIndex((existing) => sameToken(existing, token));
      if (index < 0) {
        throw new PropertyError(
          `record consumed a token absent from place ${pyRepr(place)} — the stream does not match this net/marking`,
        );
      }
      available.splice(index, 1);
    }
  }

  #append(place: string, tokens: readonly Token[]): void {
    const existing = this.marking[place];
    if (existing === undefined) this.marking[place] = [...tokens];
    else existing.push(...tokens);
  }
}
