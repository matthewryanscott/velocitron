import type {
  FiringRecord,
  InjectionRecord,
  Journal,
} from "@velocitron/engine";

/**
 * One accepted record. `sequence` is this journal's monotonic id.
 * Firing, injection, trace, runtime, and net-revision records share it.
 */
export type MemoryJournalRecord = Readonly<Record<string, unknown>> & {
  readonly sequence: number;
};

/** Browser-safe journal with one monotonic stream across every record channel. */
export class InMemoryJournal implements Journal {
  readonly #records: MemoryJournalRecord[] = [];
  #sequence = 0;

  get records(): readonly MemoryJournalRecord[] {
    return this.#records;
  }

  #append(record: object): void {
    const stored: MemoryJournalRecord = Object.freeze({...record, sequence: this.#sequence});
    this.#records.push(stored);
    this.#sequence += 1;
  }

  recordFiring(record: FiringRecord): void {
    this.#append(record);
  }

  recordDepositViolation(record: FiringRecord): void {
    this.#append(record);
  }

  recordInjection(record: InjectionRecord): void {
    this.#append(record);
  }

  recordTrace(record: Readonly<Record<string, unknown>>): void {
    this.#append(record);
  }

  recordRuntime(record: Readonly<Record<string, unknown>>): void {
    this.#append(record);
  }

  recordNetRevision(netDocument: Readonly<Record<string, unknown>>): void {
    this.#append(netDocument);
  }
}
