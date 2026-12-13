import type {PredicateHandlerInput, Token, TokenBinding, TransitionHandlerInput, TransitionHandlerOutput} from "@velocitron/engine";

import {ReplayBase} from "./base.js";
import type {IndexedTapeAnswer, ReplayCursor} from "./cursor.js";
import {Divergence, ReplayOrderError, type ReplayMode} from "./result.js";

type ProbeKind = "guard" | "predicate";
type ProbeNamespace = "scoped" | "raw" | "either";
type ProbePass = {nextTrace: number; fireIndex: number; answers: boolean[]};

export type LiveGuard = (input: TokenBinding) => boolean;
export type LivePredicate = (token: Token) => boolean;

export class ReplayProbeDivergence extends Error {}

export class TypedReplayBase extends ReplayBase {
  #probeError: ReplayOrderError | undefined;
  #probeDiverged = false;
  #namespace: ProbeNamespace = "either";
  #rawRefs: ReadonlySet<string> | undefined;
  readonly #passes = {
    guard: new Map<string, Map<string, ProbePass>>(),
    predicate: new Map<string, Map<string, ProbePass>>(),
  };
  #firing = false;

  constructor(
    cursor: ReplayCursor,
    mode: ReplayMode | undefined,
    private readonly guards: ReadonlyMap<string, LiveGuard>,
    private readonly predicates: ReadonlyMap<string, LivePredicate>,
    private readonly rawPredicates: ReadonlyMap<string, string>,
  ) {
    super(cursor, {mode});
  }

  usePredicateNamespace(namespace: ProbeNamespace): void {
    this.#namespace = namespace;
    if (namespace === "either" && this.rawPredicates.size > 0) {
      this.#rawRefs = new Set(this.rawPredicates.values());
    }
  }

  beginEnablement(): void {
    this.#passes.guard.clear();
    this.#passes.predicate.clear();
    this.#firing = false;
  }

  beginFire(): void {
    // Fire repeats the selected transition's binding walk against the same marking.
    this.#firing = true;
  }

  checkProbes(): boolean {
    // The engine catches predicate errors, even when an inhibitor still permits firing.
    if (this.#probeError !== undefined) throw this.#probeError;
    return this.#probeDiverged;
  }

  override serve(input: TransitionHandlerInput): TransitionHandlerOutput {
    if (this.checkProbes()) throw new ReplayProbeDivergence();
    return super.serve(input);
  }

  override serveGuard(ref: string, input: TransitionHandlerInput): boolean {
    return this.#answer("guard", input.firingContext.firingId, ref, this.guards.get(input.transitionId), input.inputTokens);
  }

  override servePredicate(ref: string, input: PredicateHandlerInput): boolean {
    return this.#answer("predicate", input.firingContext.firingId, ref, this.predicates.get(ref), input.token);
  }

  #answer<Input>(
    kind: ProbeKind,
    firingId: string,
    ref: string,
    live: ((input: Input) => boolean) | undefined,
    input: Input,
  ): boolean {
    if (this.checkProbes()) return false;
    const byFiring = this.#passes[kind];
    let byRef = byFiring.get(firingId);
    if (byRef === undefined) byFiring.set(firingId, byRef = new Map());
    let pass = byRef.get(ref);
    if (pass === undefined) {
      pass = {nextTrace: this.cursor.position, fireIndex: 0, answers: []};
      byRef.set(ref, pass);
    }
    if (this.#firing) {
      const answer = pass.answers[pass.fireIndex++];
      if (answer !== undefined) return answer;
      return this.#disagree(kind, firingId, ref, null, null, "no matching enablement probe");
    }

    const tape = this.#readTape(kind, firingId, ref, pass.nextTrace);
    if (tape === null && this.mode === "strict") {
      return this.#disagree(kind, firingId, ref, null, null, "none on the tape");
    }
    const guardError = tape?.guardError;
    let liveAnswer: boolean | null = null;
    try {
      if (live !== undefined) liveAnswer = live(input) === true;
    } catch (error) {
      const type = error instanceof Error ? error.name || "Error" : "Error";
      const detail = error instanceof Error ? error.message : String(error);
      if (guardError === undefined || guardError.type !== type || guardError.message !== detail) {
        return this.#disagree(kind, firingId, ref, tape, detail, `live ${kind} threw: ${detail}`);
      }
    }
    if (tape === null || (liveAnswer !== null && (guardError !== undefined || liveAnswer !== tape.value))) {
      return this.#disagree(kind, firingId, ref, tape, liveAnswer, `live ${kind} answered ${String(liveAnswer)}`);
    }
    pass.nextTrace = tape.index + 1;
    if (guardError !== undefined) {
      const error = new Error(guardError.message);
      if (guardError.type !== "ReplayOrderError") error.name = guardError.type;
      throw error;
    }
    pass.answers.push(tape.value);
    return tape.value;
  }

  #readTape(kind: ProbeKind, firingId: string, ref: string, from: number): IndexedTapeAnswer | null {
    const event = `${kind}_checked` as const;
    const raw = kind === "predicate" ? this.rawPredicates.get(ref) : undefined;
    if (raw === undefined || this.#namespace === "scoped") {
      return this.cursor.nextReplayProbe(event, firingId, ref, from);
    }
    if (this.#namespace === "raw") return this.cursor.nextReplayProbe(event, firingId, raw, from);

    // Without a recognized revision, omit refs that could name a different predicate.
    const scopedRef = this.#rawRefs?.has(ref) === true ? undefined : ref;
    const rawRef = this.rawPredicates.has(raw) ? undefined : raw;
    if (scopedRef !== undefined) return this.cursor.nextReplayProbe(event, firingId, scopedRef, from, rawRef);
    return rawRef === undefined ? null : this.cursor.nextReplayProbe(event, firingId, rawRef, from);
  }

  #disagree(
    kind: ProbeKind,
    firingId: string,
    ref: string,
    tape: IndexedTapeAnswer | null,
    got: boolean | string | null,
    detail: string,
  ): false {
    if (this.mode === "strict") {
      const probe = `for '${firingId}' ref '${ref}'`;
      const expected = tape === null ? `a ${kind}_checked record`
        : tape.guardError === undefined ? `the tape's ${kind} answer ${String(tape.value)}`
        : `the tape's guard error ${tape.guardError.type}: ${tape.guardError.message}`;
      this.#probeError = new ReplayOrderError(
        `${expected} ${probe}`,
        detail,
        tape?.sequence ?? this.cursor.position,
        this.cursor.owner,
      );
      throw this.#probeError;
    }
    this.#probeDiverged = true;
    this.cursor.divergence ??= new Divergence({
      kind,
      sequence: tape?.sequence ?? null,
      expected: tape?.guardError ?? tape?.value ?? null,
      got,
      firingId,
    });
    return false;
  }
}
