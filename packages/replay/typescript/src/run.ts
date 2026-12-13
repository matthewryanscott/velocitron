/**
 * Walk a tape: inject what it injected, and let the engine fire between.
 *
 * The engine chooses among enabled transitions. The tape supplies the
 * injections, the attempt numbers, and the handler outputs.
 */

import {createDefaultCelAdapter, type CelAdapter} from "@velocitron/cel";
import {
  DEFAULT_FIRING_POLICY,
  Engine,
  type FireResult,
  type HandlerRegistry,
  type Journal,
  type Marking,
  type Net,
} from "@velocitron/engine";
import {SYNTH_HANDLER, netSha256} from "@velocitron/netbase";
import {parseNet} from "@velocitron/petrinet";

import {ReplayBase} from "./base.js";
import type {ReplayCursor} from "./cursor.js";
import {ReplayNetMismatch, ReplayResult, type ReplayMode} from "./result.js";
import {tokensFromRecord} from "./tokens.js";
import {ReplayProbeDivergence, TypedReplayBase} from "./typed-base.js";

const REVISION_KEYS = new Set(["kind", "sequence", "recorded_at"]);

export interface ReplayRunOptions {
  /** Defaults to `replay.mode`. Python keeps a second mode that callers set to the same value. */
  readonly mode?: ReplayMode;
  readonly marking?: Marking;
  readonly journal?: Journal;
  readonly policy?: string;
  readonly maxSteps?: number;
  readonly maxConsecutiveFailures?: number | null;
  readonly allowSameJournal?: boolean;
  readonly celAdapter?: CelAdapter;
}

export function replayRun(
  net: Net,
  replay: ReplayBase,
  registry: HandlerRegistry,
  cursor: ReplayCursor,
  options: ReplayRunOptions = {},
): ReplayResult {
  if (!(replay instanceof ReplayBase)) throw new TypeError("replayRun requires a ReplayBase");
  return runReplay(net, replay, registry, cursor, options);
}

export function runReplay(
  net: Net,
  replay: ReplayBase,
  registry: HandlerRegistry,
  cursor: ReplayCursor,
  options: ReplayRunOptions = {},
  legacyDigest?: () => string,
): ReplayResult {
  const mode = options.mode ?? replay.mode;
  const journal = options.journal;
  if (
    journal !== undefined &&
    options.allowSameJournal !== true &&
    cursor.sourceJournal === journal &&
    !journalSnapshotsAreCopies(journal)
  ) {
    throw new Error(
      "the same DurableJournal instance is both the replay's snapshot source and its sink; " +
        "pass allowSameJournal: true to opt in (the snapshot must have been taken before the run)",
    );
  }

  const typedReplay = replay instanceof TypedReplayBase ? replay : undefined;
  const played = typedReplay === undefined ? stampHandlerless(net) : net;
  const revision = checkRevision(played, cursor, mode, legacyDigest);
  const netMatches = revision === null ? null : revision !== "unrecognized";
  typedReplay?.usePredicateNamespace(
    revision === "typescript" ? "scoped" : revision === "legacy" ? "raw" : "either",
  );
  replay.install(registry, played);
  const engine = new Engine(registry, {
    journal,
    policy: options.policy ?? DEFAULT_FIRING_POLICY,
    maxConsecutiveFailures: options.maxConsecutiveFailures ?? null,
    celAdapter: options.celAdapter ?? createDefaultCelAdapter(),
  });
  let current: Marking = options.marking ?? played.initialMarking ?? {};
  const maxSteps = options.maxSteps ?? 1000;
  const policy = options.policy ?? DEFAULT_FIRING_POLICY;
  let steps = 0;
  const ledger = engine.selectionLedger();
  const priorities: Record<string, number> = Object.create(null);
  for (const transition of played.transitions) {
    priorities[transition.name] = transition.priority ?? 0;
  }

  const firstBindingPlace = typedReplay === undefined ? undefined : new Map<string, string>();
  if (firstBindingPlace !== undefined) {
    for (const arc of played.arcs) {
      if (arc.consume === undefined || (arc.consume.mode !== "consume" && arc.consume.mode !== "read")) continue;
      if (!firstBindingPlace.has(arc.to.transition)) firstBindingPlace.set(arc.to.transition, arc.from.place);
    }
  }

  replaySteps: while (steps < maxSteps) {
    let injection = cursor.pendingInjection();
    while (injection !== null) {
      const place = requiredString(injection, "place");
      const attempt = requiredNumber(injection, "attempt");
      const replace = injection.kind === "update";
      for (const token of tokensFromRecord(injection.tokens)) {
        const injected = engine.inject(played, current, place, token, {attempt, replace});
        current = injected.marking;
      }
      cursor.nextInjection();
      injection = cursor.pendingInjection();
    }

    const tapeAttempt = cursor.peekAttempt();
    if (tapeAttempt === null) break;

    let enabled: readonly string[];
    if (typedReplay === undefined || firstBindingPlace === undefined) {
      enabled = engine.enabledTransitions(played, current, {attempt: tapeAttempt})
        .filter((name) => ledger.admissible(name));
    } else {
      typedReplay.beginEnablement();
      const candidates: string[] = [];
      for (const {name} of played.transitions) {
        const source = firstBindingPlace.get(name);
        if (source !== undefined && (current[source]?.length ?? 0) === 0) continue;
        const binding = engine.selectBinding(played, name, current, {attempt: tapeAttempt});
        if (typedReplay.checkProbes()) break replaySteps;
        if (binding !== null && ledger.admissible(name)) candidates.push(name);
      }
      enabled = candidates;
    }
    if (enabled.length === 0) break;

    const choice = engine.registry.resolveFiringPolicy(policy)({
      marking: current,
      enabledTransitions: enabled,
      priorities,
      consecutiveFailures: ledger.counts(enabled),
    });
    if (choice === null) break;

    typedReplay?.beginFire();
    let fired: FireResult;
    try {
      fired = engine.fire(played, current, choice, {attempt: tapeAttempt});
    } catch (error) {
      if (typedReplay !== undefined && error instanceof ReplayProbeDivergence) break;
      throw error;
    }
    if (typedReplay?.checkProbes()) break;
    current = fired.marking;
    ledger.record(choice, fired.record.status);
    steps += 1;
    if (mode === "compare" && cursor.divergence !== null) break;
  }

  return new ReplayResult({
    finalMarking: current,
    netMatches,
    divergence: cursor.divergence,
    steps,
  });
}

/**
 * The copy Python registration hashes and fires.
 *
 * A handlerless transition is stamped `velocitron:synth:<transition>` before
 * the digest check and before `fire`, so a tape recorded by Python registration
 * compares equal.
 */
export function stampHandlerless(net: Net): Net {
  let changed = false;
  const transitions = net.transitions.map((transition) => {
    if (transition.handler !== undefined) return transition;
    changed = true;
    return {...transition, handler: `${SYNTH_HANDLER}${transition.name}`};
  });
  if (!changed) return net;
  return {...net, transitions};
}

function checkRevision(
  net: Net,
  cursor: ReplayCursor,
  mode: ReplayMode,
  legacyDigest?: () => string,
): "typescript" | "legacy" | "unrecognized" | null {
  const revision = cursor.netRevision();
  if (revision === null) return null;
  const document: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(revision)) {
    if (!REVISION_KEYS.has(key)) document[key] = value;
  }
  let recordedHash: string | null;
  try {
    recordedHash = netSha256(parseNet(document));
  } catch {
    recordedHash = null;
  }
  if (recordedHash !== null) {
    if (recordedHash === netSha256(net)) return "typescript";
    if (recordedHash === legacyDigest?.()) return "legacy";
  }
  if (mode === "strict") {
    throw new ReplayNetMismatch(
      `the tape was recorded under a different revision of '${net.name}' than the registration carries`,
    );
  }
  return "unrecognized";
}

function journalSnapshotsAreCopies(journal: object): boolean {
  return journal.constructor.name !== "DurableJournal";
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
