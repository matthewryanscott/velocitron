import type {ReadonlyJsonObject, Token} from "../schema/types.js";
import type {FiringTimestamps, HandlerError, OutputTokens, TokenBinding} from "../registry/types.js";

export type FiringStatus = "completed" | "failed";

export interface FiringRecord {
  readonly firingId: string;
  readonly netId: string;
  readonly transition: string;
  readonly attempt: number;
  readonly status: FiringStatus;
  readonly inputTokens: TokenBinding;
  readonly outputTokens: OutputTokens;
  readonly error: HandlerError | null;
  readonly metadata: ReadonlyJsonObject;
  readonly timestamps: FiringTimestamps;
}

export type InjectionKind = "inject" | "update";

export interface InjectionRecord {
  readonly injectionId: string;
  readonly netId: string;
  readonly place: string;
  readonly attempt: number;
  readonly kind: InjectionKind;
  readonly tokens: readonly Token[];
  readonly replaced: readonly Token[];
  readonly timestamps: FiringTimestamps;
}

export interface Journal {
  recordFiring(record: FiringRecord): void;
  recordDepositViolation(record: FiringRecord): void;
  recordInjection(record: InjectionRecord): void;
}

/**
 * The six trace events. `tokens_reserved` is runtime-only; the engine writes
 * the other five while it fires, when the journal has `recordTrace`.
 */
export type TraceEvent =
  | "tokens_reserved"
  | "handler_started"
  | "handler_returned"
  | "handler_raised"
  | "guard_checked"
  | "predicate_checked";

/**
 * A timing record, not a causal one. It carries no tokens and no sequence.
 * A reader joins it to the firing record on `firingId`.
 */
export interface TraceRecord {
  readonly event: TraceEvent;
  readonly netId: string;
  readonly firingId: string;
  readonly transition: string;
  readonly handler: string | null;
  readonly method: string | null;
  readonly at: string;
  readonly status: FiringStatus | null;
  readonly result: boolean | null;
  readonly error: HandlerError | null;
}

/**
 * Optional trace capability. A journal may implement `Journal` without this.
 * The engine calls `recordTrace` only when the attached journal has the hook.
 */
export interface TraceJournal {
  recordTrace(record: TraceRecord): void;
}

export type JournalRecord = FiringRecord | InjectionRecord;
export type SequencedJournalRecord = JournalRecord & Readonly<{sequence: number}>;
