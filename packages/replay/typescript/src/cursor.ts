/**
 * One snapshot of a journal's records.
 *
 * Records are classified by keys, not by a journal's event-kind names.
 * A trace record has `event`. An injection record has `injectionId`.
 * A firing record has `firingId`. Anything else is a net revision.
 */

import {ReplayOrderError, type Divergence} from "./result.js";

export interface JournalSnapshot {
  records(): readonly Readonly<Record<string, unknown>>[];
}

export interface TapeAnswer {
  readonly value: boolean;
  readonly sequence: number | null;
}

type RecordKind = "trace" | "injection" | "firing" | "net_revision";

export class ReplayCursor {
  /** The journal `fromJournal` snapshotted, when there is one. */
  readonly sourceJournal: object | undefined;
  /** Named in error messages. Reading does not branch on it. */
  readonly owner: string | undefined;
  /** Index of the next record the ordering walk will read. */
  position: number;
  /** Compare mode's first divergence. Strict mode leaves this null. */
  divergence: Divergence | null;

  readonly #records: Readonly<Record<string, unknown>>[];

  constructor(
    records: readonly Readonly<Record<string, unknown>>[],
    options?: {readonly sourceJournal?: object; readonly owner?: string},
  ) {
    this.#records = records.map((record) => ({...record}));
    this.sourceJournal = options?.sourceJournal;
    this.owner = options?.owner;
    this.position = 0;
    this.divergence = null;
  }

  /**
   * Snapshot `journal.records()` now.
   *
   * An `IndexedDbJournal` that is not ready throws from `records()`, so this
   * throws too. Await `ready()` or `openIndexedDbJournal()` first. After
   * `close()`, the loaded rows are still readable.
   */
  static fromJournal(journal: JournalSnapshot, options?: {readonly owner?: string}): ReplayCursor {
    return new ReplayCursor(journal.records(), {
      sourceJournal: journal,
      owner: options?.owner,
    });
  }

  /**
   * The next firing record. It must name `firingId`.
   *
   * Trace and net-revision records are skipped. An injection that has not
   * been replayed yet is the same ordering break.
   */
  nextFiring(firingId: string): Readonly<Record<string, unknown>> {
    while (this.position < this.#records.length) {
      const record = this.#records[this.position]!;
      const kind = kindOf(record);
      if (kind === "trace" || kind === "net_revision") {
        this.position += 1;
        continue;
      }
      this.position += 1;
      const sequence = sequenceOf(record, this.position - 1);
      if (kind === "injection") {
        throw new ReplayOrderError(
          `an injection record (${String(record.injectionId)})`,
          firingId,
          sequence,
          this.owner,
        );
      }
      const recorded = requiredString(record, "firingId");
      if (recorded === firingId) return record;
      throw new ReplayOrderError(recorded, firingId, sequence, this.owner);
    }
    const last = this.#records.at(-1);
    const sequence = last === undefined ? 0 : sequenceOf(last, this.#records.length - 1) + 1;
    throw new ReplayOrderError("<tape exhausted>", firingId, sequence, this.owner);
  }

  /** The first `guard_checked` answer for this firing and ref, without advancing. */
  nextGuard(firingId: string, ref: string): TapeAnswer {
    return requireTape(this.#scanTrace("guard_checked", firingId, ref), "guard_checked", firingId, ref, this);
  }

  /** The first `predicate_checked` answer for this firing and ref, without advancing. */
  nextPredicate(firingId: string, ref: string): TapeAnswer {
    return requireTape(
      this.#scanTrace("predicate_checked", firingId, ref),
      "predicate_checked",
      firingId,
      ref,
      this,
    );
  }

  /**
   * The next injection, or null when a firing comes first or the tape is done.
   *
   * Trace and net-revision records are skipped and not consumed.
   */
  pendingInjection(): Readonly<Record<string, unknown>> | null {
    let index = this.position;
    while (index < this.#records.length) {
      const record = this.#records[index]!;
      const kind = kindOf(record);
      if (kind === "injection") return record;
      if (kind === "firing") return null;
      index += 1;
    }
    return null;
  }

  /** Consume the pending injection, advancing past the records in front of it. */
  nextInjection(): Readonly<Record<string, unknown>> {
    const record = this.pendingInjection();
    if (record === null) {
      throw new ReplayOrderError("an injection record", "the tape holds none pending", this.position, this.owner);
    }
    while (this.position < this.#records.length) {
      const current = this.#records[this.position]!;
      this.position += 1;
      if (kindOf(current) === "injection") return record;
    }
    return record;
  }

  /** The recorded net document, or null. Does not advance. */
  netRevision(): Readonly<Record<string, unknown>> | null {
    for (const record of this.#records) {
      if (kindOf(record) === "net_revision") return record;
    }
    return null;
  }

  /** The attempt of the next firing or injection, or null when the tape is done. */
  peekAttempt(): number | null {
    let index = this.position;
    while (index < this.#records.length) {
      const record = this.#records[index]!;
      const kind = kindOf(record);
      if (kind === "firing" || kind === "injection") return requiredNumber(record, "attempt");
      index += 1;
    }
    return null;
  }

  #scanTrace(event: string, firingId: string, ref: string): TapeAnswer | null {
    for (let index = this.position; index < this.#records.length; index += 1) {
      const record = this.#records[index]!;
      if (kindOf(record) !== "trace") continue;
      if (record.event === event && record.firingId === firingId && record.handler === ref) {
        return {
          value: record.result === true,
          sequence: typeof record.sequence === "number" ? record.sequence : index,
        };
      }
    }
    return null;
  }
}

function kindOf(record: Readonly<Record<string, unknown>>): RecordKind {
  if ("event" in record) return "trace";
  if ("injectionId" in record) return "injection";
  if ("firingId" in record) return "firing";
  return "net_revision";
}

function sequenceOf(record: Readonly<Record<string, unknown>>, fallback: number): number {
  return typeof record.sequence === "number" ? record.sequence : fallback;
}

function requiredString(record: Readonly<Record<string, unknown>>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new TypeError(`tape record ${key} must be a string`);
  return value;
}

function requiredNumber(record: Readonly<Record<string, unknown>>, key: string): number {
  const value = record[key];
  if (typeof value !== "number") throw new TypeError(`tape record ${key} must be a number`);
  return value;
}

function requireTape(
  tape: TapeAnswer | null,
  event: string,
  firingId: string,
  ref: string,
  cursor: ReplayCursor,
): TapeAnswer {
  if (tape === null) {
    throw new ReplayOrderError(
      `a ${event} record for ${quoted(firingId)} ref ${quoted(ref)}`,
      "none on the tape",
      cursor.position,
      cursor.owner,
    );
  }
  return tape;
}

function quoted(value: string): string {
  return `'${value}'`;
}
