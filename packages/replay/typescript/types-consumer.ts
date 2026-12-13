import type {HandlerRegistry, Marking, Net} from "@velocitron/engine";
import type {CompositionContract, Contract} from "@velocitron/netbase";

import {
  Divergence,
  ReplayBase,
  ReplayCursor,
  ReplayNetMismatch,
  ReplayOrderError,
  ReplayResult,
  bindCompositionReplay,
  bindReplay,
  replayRun,
  type ReplayRunOptions,
} from "./dist/index.js";

export function cursor(records: readonly Readonly<Record<string, unknown>>[]): ReplayCursor {
  return new ReplayCursor(records);
}

export function base(source: ReplayCursor): ReplayBase {
  return new ReplayBase(source, {mode: "compare"});
}

export function order(error: ReplayOrderError): string {
  return error.expected;
}

export function mismatch(error: ReplayNetMismatch): string {
  return error.message;
}

export function divergence(value: Divergence): string {
  return value.kind;
}

export function steps(value: ReplayResult): number {
  return value.steps;
}

export function run(
  net: Net,
  replay: ReplayBase,
  registry: HandlerRegistry,
  source: ReplayCursor,
  options: ReplayRunOptions,
): Marking {
  return replayRun(net, replay, registry, source, options).finalMarking;
}

type Job = {readonly type: "job"; readonly data: {readonly id: number}};
type GoIn = {readonly input: readonly Job[]};
type Handlers = {
  readonly fire: {readonly go: (input: GoIn) => {readonly output: readonly Job[]}};
  readonly guard: {
    readonly go: (input: GoIn) => boolean;
    readonly finish: (input: {readonly output: readonly Job[]}) => boolean;
  };
  readonly predicate: {
    readonly "move.ready": (token: Job) => boolean;
    readonly "move.eligible": (token: Job) => boolean;
  };
};
declare const leaf: Contract<Handlers>;
declare const composition: CompositionContract<{
  readonly "warehouse.loader": Handlers;
  readonly exit: {readonly fire?: never};
}>;
declare const net: Net;
declare const tape: ReplayCursor;

export const leafResult: ReplayResult = bindReplay(leaf, net, tape, {
  live: {
    guard: {go: (inputs) => {
      // @ts-expect-error The guard receives only its local input places.
      inputs.output;
      return inputs.input[0]!.data.id.toFixed() === "1";
    }},
    predicate: {"move.ready": (token) => {
      // @ts-expect-error The predicate receives a token, not a context.
      token.firingContext;
      return token.type === "job" && token.data.id > 0;
    }},
  },
});

export const compositionResult: ReplayResult = bindCompositionReplay(composition, net, tape, {
  live: {
    "warehouse.loader": {
      guard: {finish: (inputs) => {
        // @ts-expect-error The guard receives only its local input places.
        inputs.input;
        return inputs.output[0]!.data.id > 0;
      }},
      predicate: {"move.eligible": (token) => {
        // @ts-expect-error The predicate receives a token, not a context.
        token.firingContext;
        return token.type === "job" && token.data.id > 0;
      }},
    },
  },
});

// @ts-expect-error Guard keys name transitions, not handler refs.
bindReplay(leaf, net, tape, {live: {guard: {"move.allowed": () => true}}});
// @ts-expect-error The contract does not declare this predicate.
bindReplay(leaf, net, tape, {live: {predicate: {undeclared: () => true}}});
// @ts-expect-error Fire answers come only from the tape.
bindReplay(leaf, net, tape, {live: {fire: {go: () => ({output: []})}}});
// @ts-expect-error Live answers must be synchronous.
bindReplay(leaf, net, tape, {live: {predicate: {"move.ready": async () => true}}});
// @ts-expect-error Composition keys name qualified leaf aliases.
bindCompositionReplay(composition, net, tape, {live: {warehouse: {guard: {go: () => true}}}});
// @ts-expect-error The member contract does not declare this guard.
bindCompositionReplay(composition, net, tape, {live: {"warehouse.loader": {guard: {undeclared: () => true}}}});
// @ts-expect-error The member contract does not declare this predicate.
bindCompositionReplay(composition, net, tape, {live: {"warehouse.loader": {predicate: {undeclared: () => true}}}});
// @ts-expect-error Fire answers come only from the tape.
bindCompositionReplay(composition, net, tape, {live: {"warehouse.loader": {fire: {go: () => ({output: []})}}}});

const liveFire = {fire: {go: () => ({output: []})}};
// @ts-expect-error A variable cannot supply live fire answers either.
bindReplay(leaf, net, tape, {live: liveFire});

const liveGuard = {guard: {go: () => true}};
// @ts-expect-error A member with no guard section cannot take a live guard.
bindCompositionReplay(composition, net, tape, {live: {exit: liveGuard}});

const extraGuard = {guard: {go: () => true, undeclared: () => true}};
// @ts-expect-error A valid guard does not make an extra guard key valid.
bindReplay(leaf, net, tape, {live: extraGuard});
// @ts-expect-error Specifying handler types alone must not bypass key checks.
bindReplay<Handlers>(leaf, net, tape, {live: extraGuard});

const extraPredicate = {predicate: {"move.ready": () => true, undeclared: () => true}};
// @ts-expect-error A valid predicate does not make an extra predicate key valid.
bindCompositionReplay(composition, net, tape, {live: {"warehouse.loader": extraPredicate}});
// @ts-expect-error Specifying member handler types alone must not bypass key checks.
bindCompositionReplay<{"warehouse.loader": Handlers}>(composition, net, tape, {live: {"warehouse.loader": extraPredicate}});
