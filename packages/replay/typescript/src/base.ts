/**
 * Answers handler, guard, and predicate calls from the tape.
 *
 * Python `ReplayBase` subclasses `VelocitronNet` so registration can wire
 * the generated methods. TypeScript has no generated net class, and
 * `VelocitronNet` still throws. This class is the tape-answering handler
 * source. `replayRun` registers its methods on a `HandlerRegistry`. The
 * caller's transition methods are not part of that registry and do not run.
 *
 * Guards and predicates can take an optional live function. With no live
 * function, a probe the tape did not record raises `ReplayOrderError` in
 * both modes. The engine's predicate seam still treats a thrown predicate
 * as false. Its guard seam re-raises `ReplayOrderError`.
 */

import type {
  GuardHandler,
  HandlerRegistry,
  Net,
  PredicateHandler,
  PredicateHandlerInput,
  TransitionHandlerInput,
  TransitionHandlerOutput,
} from "@velocitron/engine";

import type {ReplayCursor, TapeAnswer} from "./cursor.js";
import {Divergence, ReplayOrderError, type ReplayMode} from "./result.js";
import {jsonObject, tokensFromRecord} from "./tokens.js";

export interface ReplayLive {
  readonly guards?: Readonly<Record<string, GuardHandler>>;
  readonly predicates?: Readonly<Record<string, PredicateHandler>>;
}

type ProbeKind = "guard" | "predicate";

export class ReplayBase {
  readonly cursor: ReplayCursor;
  readonly mode: ReplayMode;
  readonly live: ReplayLive | undefined;

  constructor(
    cursor: ReplayCursor,
    options?: {readonly mode?: ReplayMode; readonly live?: ReplayLive},
  ) {
    this.cursor = cursor;
    this.mode = options?.mode ?? "strict";
    this.live = options?.live;
  }

  /** Register tape handlers for every ref on `net`. Shared handler refs are refused. */
  install(registry: HandlerRegistry, net: Net): void {
    assertUniqueHandlers(net);
    const transitions = new Set<string>();
    for (const transition of net.transitions) {
      const ref = transition.handler;
      if (ref === undefined || transitions.has(ref)) continue;
      transitions.add(ref);
      registry.registerTransition(ref, (input) => this.serve(input));
    }
    const guards = new Set<string>();
    for (const transition of net.transitions) {
      const ref = transition.guard;
      if (ref === undefined || guards.has(ref)) continue;
      guards.add(ref);
      registry.registerGuard(ref, (input) => this.serveGuard(ref, input));
    }
    const predicates = new Set<string>();
    for (const arc of net.arcs) {
      const ref = predicateRef(arc);
      if (ref === undefined || predicates.has(ref)) continue;
      predicates.add(ref);
      registry.registerPredicate(ref, (input) => this.servePredicate(ref, input));
    }
  }

  /** The transition handler. The user method is not called. */
  serve(input: TransitionHandlerInput): TransitionHandlerOutput {
    const firingId = input.firingContext.firingId;
    const record = this.#orderedFiring(firingId);
    if (record === null) {
      return {
        status: "failed",
        outputTokens: {},
        error: {
          type: "ReplayDiverged",
          message: `firing '${firingId}' is not where the tape goes`,
        },
        metadata: {},
      };
    }
    return recordOutput(record);
  }

  serveGuard(ref: string, input: TransitionHandlerInput): boolean {
    return this.#answer("guard", input.firingContext.firingId, ref, input);
  }

  servePredicate(ref: string, input: PredicateHandlerInput): boolean {
    return this.#answer("predicate", input.firingContext.firingId, ref, input);
  }

  #orderedFiring(firingId: string): Readonly<Record<string, unknown>> | null {
    try {
      return this.cursor.nextFiring(firingId);
    } catch (error) {
      if (!(error instanceof ReplayOrderError)) throw error;
      if (this.mode === "strict") throw error;
      this.cursor.divergence = new Divergence({
        kind: "firing_order",
        sequence: error.sequence,
        expected: error.expected,
        got: error.got,
        firingId: error.got,
      });
      return null;
    }
  }

  #answer(
    kind: ProbeKind,
    firingId: string,
    ref: string,
    input: TransitionHandlerInput | PredicateHandlerInput,
  ): boolean {
    if (this.live !== undefined) {
      const liveAnswer = this.#callLive(kind, ref, input);
      const tapeAnswer = this.#tapeRead(kind, firingId, ref);
      if (tapeAnswer !== null && tapeAnswer.value !== liveAnswer) {
        if (this.mode === "strict") {
          throw new ReplayOrderError(
            `the tape's ${kind} answer ${pythonLiteral(tapeAnswer.value)}`,
            `live ${kind} for '${ref}' answered ${pythonLiteral(liveAnswer)}`,
            tapeAnswer.sequence ?? 0,
          );
        }
        this.cursor.divergence = new Divergence({
          kind,
          sequence: tapeAnswer.sequence,
          expected: tapeAnswer.value,
          got: liveAnswer,
          firingId,
        });
      } else if (tapeAnswer === null && this.mode === "compare") {
        this.cursor.divergence = new Divergence({
          kind,
          sequence: null,
          expected: null,
          got: liveAnswer,
          firingId,
        });
      }
      return liveAnswer;
    }
    const tapeAnswer = this.#tapeRead(kind, firingId, ref);
    if (tapeAnswer === null) {
      throw new ReplayOrderError(
        `a ${kind}_checked record for '${firingId}' ref '${ref}'`,
        "none on the tape",
        this.cursor.position,
      );
    }
    return tapeAnswer.value;
  }

  #tapeRead(kind: ProbeKind, firingId: string, ref: string): TapeAnswer | null {
    try {
      return kind === "guard"
        ? this.cursor.nextGuard(firingId, ref)
        : this.cursor.nextPredicate(firingId, ref);
    } catch (error) {
      if (error instanceof ReplayOrderError) return null;
      throw error;
    }
  }

  #callLive(
    kind: ProbeKind,
    ref: string,
    input: TransitionHandlerInput | PredicateHandlerInput,
  ): boolean {
    const table = kind === "guard" ? this.live?.guards : this.live?.predicates;
    const handler = table?.[ref];
    if (handler === undefined) {
      throw new Error(`live handlers have no ${kind} ref '${ref}'`);
    }
    const answer = kind === "guard"
      ? (handler as GuardHandler)(input as TransitionHandlerInput)
      : (handler as PredicateHandler)(input as PredicateHandlerInput);
    return Boolean(answer);
  }
}

function recordOutput(record: Readonly<Record<string, unknown>>): TransitionHandlerOutput {
  const status = record.status;
  if (status !== "completed" && status !== "failed") {
    throw new TypeError("tape firing status must be completed or failed");
  }
  const outputs: Record<string, ReturnType<typeof tokensFromRecord>> = {};
  const raw = record.outputTokens;
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [place, tokens] of Object.entries(raw)) {
      outputs[place] = tokensFromRecord(tokens);
    }
  }
  return {
    status,
    outputTokens: outputs,
    error: status === "completed" ? null : handlerError(record.error),
    metadata: jsonObject(record.metadata),
  };
}

function handlerError(value: unknown): {readonly type: string; readonly message: string} | null {
  if (value === null || typeof value !== "object") return null;
  const type = (value as {type?: unknown}).type;
  const message = (value as {message?: unknown}).message;
  if (typeof type !== "string" || typeof message !== "string") return null;
  return {type, message};
}

function predicateRef(arc: Net["arcs"][number]): string | undefined {
  if (arc.consume === undefined) return undefined;
  const predicate = arc.consume.predicate;
  if (predicate === undefined || !("handler" in predicate)) return undefined;
  return predicate.handler;
}

function assertUniqueHandlers(net: Net): void {
  const owners = new Map<string, string>();
  for (const transition of net.transitions) {
    const ref = transition.handler;
    if (ref === undefined) continue;
    const previous = owners.get(ref);
    if (previous !== undefined && previous !== transition.name) {
      throw new Error(
        `handler ref '${ref}' is claimed by two transitions: '${previous}' and '${transition.name}'`,
      );
    }
    owners.set(ref, transition.name);
  }
}

function pythonLiteral(value: boolean): string {
  return value ? "True" : "False";
}
