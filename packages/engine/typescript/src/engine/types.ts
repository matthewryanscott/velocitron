import type {CelAdapter} from "../adapter.js";
import type {FiringRecord, InjectionRecord, Journal} from "../journal/types.js";
import type {FiringContext, TokenBinding, TransitionHandlerOutput} from "../registry/types.js";
import type {Marking, Net, Token} from "../schema/types.js";

export type DepositViolationPolicy = "raise" | "record_then_raise" | "record_then_drop";

export interface EngineClock {
  now(): string;
}

export interface FiringIdInput {
  readonly netId: string;
  readonly transition: string;
  readonly attempt: number;
}

export interface InjectionIdInput {
  readonly netId: string;
  readonly place: string;
  readonly attempt: number;
}

export interface EngineIdFactory {
  firingId(input: FiringIdInput): string;
  injectionId(input: InjectionIdInput): string;
}

export interface EngineOptions {
  readonly celAdapter: CelAdapter;
  readonly policy?: string;
  readonly journal?: Journal;
  readonly depositViolation?: DepositViolationPolicy;
  readonly maxConsecutiveFailures?: number | null;
  readonly clock?: EngineClock;
  readonly idFactory?: EngineIdFactory;
}

export interface AttemptOptions {
  readonly attempt: number;
}

export interface OptionalAttemptOptions {
  readonly attempt?: number;
}

export interface InjectOptions extends AttemptOptions {
  readonly replace?: boolean;
}

export interface RunOptions {
  readonly maxSteps?: number;
  /**
   * Raise `ConflictError` when the policy would pick among two or more
   * enabled transitions, and `FailedAttemptError` on a failed attempt.
   */
  readonly strict?: boolean;
}

/**
 * A caller's filter over full candidate bindings. `reserve` takes the first
 * viable binding for which this returns true. It cannot make a rejected
 * binding viable.
 */
export type BindingChoice = (binding: TokenBinding) => boolean;

/**
 * Fills a symbolic firing's outputs, or returns `null` to skip the transition
 * for the rest of the advance. Must be a pure function of `(net, reservation)`:
 * the engine may probe more candidates than it settles.
 */
export type OutputProvider = (
  net: Net,
  reservation: FiringReservation,
) => TransitionHandlerOutput | null;

export interface AdvanceOptions extends OptionalAttemptOptions, RunOptions {
  /**
   * Replace `place` with `token`, then fire to quiescence. Each firing record
   * from this call is stamped `metadata.maturedBy` with the injection id.
   */
  readonly time?: TokenPlacement;
  /**
   * Symbolic advance. When set, `advance` returns an `AdvanceOutcome` instead
   * of the marking alone.
   */
  readonly outputs?: OutputProvider;
}

export interface FireResult {
  readonly marking: Marking;
  readonly record: FiringRecord;
}

export interface InjectionResult {
  readonly marking: Marking;
  readonly record: InjectionRecord;
}

export interface BatchInjectionResult {
  readonly marking: Marking;
  readonly records: readonly InjectionRecord[];
}

export interface TokenPlacement {
  readonly place: string;
  readonly token: Token;
}

/** One reserved firing. `reservedMarking` has already consumed the consume-mode tokens. */
export interface FiringReservation {
  readonly net: Net;
  readonly originalMarking: Marking;
  readonly reservedMarking: Marking;
  readonly transition: string;
  readonly attempt: number;
  readonly context: FiringContext;
  readonly inputTokens: TokenBinding;
  readonly consumedTokens: TokenBinding;
}

/** Places a transition consumes, reads, or writes. Inhibit arcs are none of these. */
export interface TransitionFootprint {
  readonly consume: ReadonlySet<string>;
  readonly read: ReadonlySet<string>;
  readonly write: ReadonlySet<string>;
}

export interface TimerMaturity {
  readonly transition: string;
  readonly clock: string;
  readonly at: number;
}

export type SelectedBinding = TokenBinding | null;

export type EnablementGate =
  | "clock-empty"
  | "inhibit-hit"
  | "arc-short"
  | "sub-multiset"
  | "correlate-miss"
  | "correlated-inhibit"
  | "timer-hold"
  | "guard-unresolved"
  | "guard-rejected"
  | "guard-error";

/** One gate that turned a transition's binding, or every binding, away. */
export interface EnablementReason {
  readonly gate: EnablementGate;
  readonly message: string;
  readonly place: string | null;
  readonly arc: number | null;
  readonly tokens: readonly Token[];
  readonly binding: TokenBinding | null;
  readonly details: readonly string[];
}

/**
 * Why a transition is or is not enabled in one marking.
 *
 * `enabled` and `binding` are what `selectBinding` decides. `viable` lists
 * the candidate bindings that passed every pure gate, in enumeration order,
 * at most `Engine.EXPLAIN_LIMIT`. `reasons` lists the gates that rejected
 * candidates, at most that many distinct messages per gate.
 */
export interface EnablementExplanation {
  readonly transition: string;
  readonly enabled: boolean;
  readonly binding: TokenBinding | null;
  readonly viable: readonly TokenBinding[];
  readonly reasons: readonly EnablementReason[];
}

/** One settled firing of a symbolic advance, and the marking it produced. */
export interface AdvanceFiring {
  readonly record: FiringRecord;
  readonly marking: Marking;
}

/**
 * What `advance` returns when an output provider is given: the marking after
 * every settled firing, and per firing the record with the marking that
 * firing alone produced.
 */
export interface AdvanceOutcome {
  readonly marking: Marking;
  readonly firings: readonly AdvanceFiring[];
}
