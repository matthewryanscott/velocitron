/**
 * The six property kinds and the report they produce.
 *
 * Class names match Python. Fields are the TypeScript spellings:
 * `witnessPlace` is Python `witness_place`. A key is one field name or a
 * list of field names. `AtMostN` has no `scope`. `place` and `step` are
 * `null` when the kind has none. `ok` is a getter.
 */

export type Scope = "always" | "quiescence";

/** One token-data field, or several fields read as one composite key. Python `Key`. */
export type PropertyKey = string | readonly string[];

export type ViolationKind =
  | "at-most-n"
  | "place-empty"
  | "eventually-reaches"
  | "marking-invariant"
  | "key-correlation"
  | "firing-binding";

/** A programmer error. A property violation is a finding, not one of these. */
export class PropertyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PropertyError";
  }
}

export class AtMostN {
  readonly place: string;
  readonly max: number;
  readonly key: PropertyKey | null;

  constructor(fields: {readonly place: string; readonly max: number; readonly key?: PropertyKey | null}) {
    this.place = fields.place;
    this.max = fields.max;
    this.key = fields.key ?? null;
  }
}

export class PlaceEmpty {
  readonly place: string;
  readonly cel: string | null;
  readonly scope: Scope;

  constructor(fields: {readonly place: string; readonly cel?: string | null; readonly scope?: Scope}) {
    this.place = fields.place;
    this.cel = fields.cel ?? null;
    this.scope = fields.scope ?? "quiescence";
  }
}

export class EventuallyReaches {
  readonly source: string;
  readonly targets: readonly string[];
  readonly key: PropertyKey;

  constructor(fields: {readonly source: string; readonly targets: readonly string[]; readonly key: PropertyKey}) {
    this.source = fields.source;
    this.targets = [...fields.targets];
    this.key = fields.key;
  }
}

export class MarkingInvariant {
  readonly cel: string;
  readonly scope: Scope;

  constructor(fields: {readonly cel: string; readonly scope?: Scope}) {
    this.cel = fields.cel;
    this.scope = fields.scope ?? "always";
  }
}

export class KeyCorrelation {
  readonly place: string;
  readonly witnessPlace: string;
  readonly key: PropertyKey;
  readonly scope: Scope;

  constructor(fields: {
    readonly place: string;
    readonly witnessPlace: string;
    readonly key: PropertyKey;
    readonly scope?: Scope;
  }) {
    this.place = fields.place;
    this.witnessPlace = fields.witnessPlace;
    this.key = fields.key;
    this.scope = fields.scope ?? "always";
  }
}

export class FiringBinding {
  readonly transition: string;
  readonly key: PropertyKey | null;
  readonly cel: string | null;

  constructor(fields: {readonly transition: string; readonly key?: PropertyKey | null; readonly cel?: string | null}) {
    const key = fields.key ?? null;
    const cel = fields.cel ?? null;
    if ((key === null) === (cel === null)) {
      throw new PropertyError("FiringBinding requires exactly one of 'key' or 'cel'");
    }
    this.transition = fields.transition;
    this.key = key;
    this.cel = cel;
  }
}

export type Property = AtMostN | PlaceEmpty | EventuallyReaches | MarkingInvariant | KeyCorrelation | FiringBinding;

export class PropertyViolation {
  readonly kind: ViolationKind;
  readonly message: string;
  readonly place: string | null;
  readonly step: number | null;

  constructor(fields: {
    readonly kind: ViolationKind;
    readonly message: string;
    readonly place?: string | null;
    readonly step?: number | null;
  }) {
    this.kind = fields.kind;
    this.message = fields.message;
    this.place = fields.place ?? null;
    this.step = fields.step ?? null;
  }
}

export class PropertyReport {
  readonly violations: readonly PropertyViolation[];

  constructor(violations: readonly PropertyViolation[]) {
    this.violations = [...violations];
  }

  /** True when the report has no violations. */
  get ok(): boolean {
    return this.violations.length === 0;
  }
}
