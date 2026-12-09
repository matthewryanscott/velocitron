/**
 * The values a tape replay reports, and the errors strict mode raises.
 *
 * Field names are the TypeScript spellings of the Python dataclass fields.
 * `firingId` is Python `firing_id`. `finalMarking` and `netMatches` are
 * `final_marking` and `net_matches`.
 */

import type {Marking} from "@velocitron/engine";

export type ReplayMode = "strict" | "compare";

/**
 * Where a compare-mode run first parted from the tape.
 *
 * `net` is part of the Python literal and is never set here. A net
 * difference is `ReplayResult.netMatches`. `not_on_tape` is part of that
 * same literal; this driver does not produce it.
 */
export type DivergenceKind = "firing_order" | "guard" | "predicate" | "not_on_tape" | "net";

export class ReplayOrderError extends Error {
  readonly expected: string;
  readonly got: string;
  readonly sequence: number;
  readonly owner: string | undefined;

  constructor(expected: string, got: string, sequence: number, owner?: string) {
    let message =
      `replay asked for ${quoted(got)} but the tape's next firing is ` +
      `${quoted(expected)} (sequence ${sequence})`;
    if (owner !== undefined) message += ` [tape owned by ${quoted(owner)}]`;
    super(message);
    this.name = "ReplayOrderError";
    this.expected = expected;
    this.got = got;
    this.sequence = sequence;
    this.owner = owner;
  }
}

export class ReplayNetMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayNetMismatch";
  }
}

export class Divergence {
  readonly kind: DivergenceKind;
  readonly sequence: number | null;
  readonly expected: unknown;
  readonly got: unknown;
  readonly firingId: string | null;

  constructor(fields: {
    readonly kind: DivergenceKind;
    readonly sequence: number | null;
    readonly expected: unknown;
    readonly got: unknown;
    readonly firingId?: string | null;
  }) {
    this.kind = fields.kind;
    this.sequence = fields.sequence;
    this.expected = fields.expected;
    this.got = fields.got;
    this.firingId = fields.firingId ?? null;
  }
}

export class ReplayResult {
  readonly finalMarking: Marking;
  readonly netMatches: boolean | null;
  readonly divergence: Divergence | null;
  readonly steps: number;

  constructor(fields: {
    readonly finalMarking: Marking;
    readonly netMatches: boolean | null;
    readonly divergence: Divergence | null;
    readonly steps: number;
  }) {
    this.finalMarking = fields.finalMarking;
    this.netMatches = fields.netMatches;
    this.divergence = fields.divergence;
    this.steps = fields.steps;
  }
}

function quoted(value: string): string {
  return `'${value}'`;
}
