import {Runtime} from "@velocitron/runtime";

import {
  HashMismatch,
  SYNTH_HANDLER,
  VelocitronNet,
  canonicalNetJson,
  bindCompositionEngine,
  bindCompositionRuntime,
  bindEngine,
  bindRuntime,
  netDocument,
  netSha256,
  type CompositionContract,
  type Contract,
  type ExactCompositionHandlers,
  type ExactHandlers,
  type NetbaseUnavailableError,
  type Registration,
  type RuntimeCompositionHandlers,
  type RuntimeHandlers,
} from "./dist/index.js";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function digest(net: Parameters<typeof netSha256>[0]): string {
  netDocument(net);
  return `${canonicalNetJson(net)}\n${netSha256(net)}`;
}

export function mismatch(message: string): HashMismatch {
  return new HashMismatch(message);
}

export function unavailable(): NetbaseUnavailableError {
  try {
    return new VelocitronNet() as never;
  } catch (error) {
    return error as NetbaseUnavailableError;
  }
}

export type Registered = Registration;

type Job = {readonly type: "job"; readonly data: {readonly id: number}};
type GoIn = {readonly input: readonly Job[]};
type GoOut = {readonly output: readonly Job[]};
type Handlers = {
  readonly fire: {readonly go: (input: GoIn) => GoOut};
  readonly guard?: Record<never, never>;
  readonly predicate?: Record<never, never>;
};
declare const contract: Contract<Handlers>;
declare const structural: Contract<{readonly fire?: Record<never, never>}>;
declare const net: Parameters<typeof netSha256>[0];
declare function defineHandlers<const H extends Handlers>(handlers: H & ExactHandlers<Handlers, H>): H;

const handlers = defineHandlers({fire: {go: ({input}) => ({output: input})}, guard: {}});
bindEngine(contract, net, {handlers}).fire({}, "go", {attempt: 0});
bindEngine(structural, net).enabledTransitions({});

// @ts-expect-error a contract with a fire handler requires options
bindEngine(contract, net);
// @ts-expect-error an implementation cannot return an effect in the core binding
bindEngine(contract, net, {handlers: {fire: {go: async ({input}) => ({output: input})}}});
const extra = {fire: {...handlers.fire, other: handlers.fire.go}};
// @ts-expect-error handler names are exact, even in a variable
defineHandlers(extra);
// @ts-expect-error bindEngine also rejects extra handler keys in a variable
bindEngine(contract, net, {handlers: extra});
// @ts-expect-error an empty section cannot contain handlers
defineHandlers({...handlers, guard: {go: () => true}});
// @ts-expect-error an empty section cannot be a function
defineHandlers({...handlers, guard: () => true});
// @ts-expect-error an empty section cannot be an array
defineHandlers({...handlers, guard: []});

declare const outerUnion: typeof handlers | (typeof handlers & {readonly extras: true});
declare const sectionUnion: {readonly fire: typeof handlers.fire | typeof extra.fire};
declare const outerNestedUnion: typeof handlers | {readonly fire: typeof extra.fire};
// @ts-expect-error a handler variant cannot add another section
defineHandlers(outerUnion);
// @ts-expect-error a section variant cannot add another handler
defineHandlers(sectionUnion);
// @ts-expect-error an outer variant cannot add a handler inside a section
bindEngine(contract, net, {handlers: outerNestedUnion});

type Effect<A> = () => Promise<A>;
type EffectHandlers<C> = C extends Contract<infer H> ? {
  [S in keyof H]: {[K in keyof H[S]]: H[S][K] extends (input: infer In) => infer Out
    ? (input: In) => Effect<Out>
    : never};
} : never;

export const effectHandlers: EffectHandlers<typeof contract> = {
  fire: {go: ({input}) => async () => ({output: input})},
};

const runtimeHandlers: RuntimeHandlers<Handlers> = {
  fire: {go: async ({input}, ctx) => {
    const signal: AbortSignal = ctx.signal;
    signal.throwIfAborted();
    // @ts-expect-error the signal belongs to the runtime
    ctx.signal = new AbortController().signal;
    return {output: input};
  }},
};
bindRuntime(contract, net, {defaultLane: "main", handlers: runtimeHandlers});
bindRuntime(contract, net, {defaultLane: "main", handlers: {
  fire: {go: ({input}, ctx) => {
    ctx.signal.throwIfAborted();
    return {output: input};
  }},
}});
bindRuntime(contract, net, {
  defaultLane: "main",
  handlers,
  specs: {go: {blocking: true, scope: ({transitionId}) => transitionId}},
});
const wiring = bindRuntime(structural, net, {
  defaultLane: "main",
  celAdapter: {compile: (source) => source, evaluate: () => true},
});
new Runtime({...wiring, lanes: {main: 1}});

type GuardedHandlers = {
  readonly fire: Handlers["fire"];
  readonly guard: {readonly go: (input: GoIn) => boolean};
  readonly predicate: {readonly ready: (token: Job) => boolean};
};
declare const guarded: Contract<GuardedHandlers>;
const guardedHandlers: RuntimeHandlers<GuardedHandlers> = {
  fire: runtimeHandlers.fire,
  guard: {go: ({input}) => input.length === 1},
  predicate: {ready: ({data}) => data.id > 0},
};
bindRuntime(guarded, net, {defaultLane: "main", handlers: guardedHandlers});

// @ts-expect-error declared fire handlers require a handler map
bindRuntime(contract, net, {defaultLane: "main"});
// @ts-expect-error the fire handler is missing
bindRuntime(contract, net, {defaultLane: "main", handlers: {fire: {}}});
// @ts-expect-error the declared guard section is missing
bindRuntime(guarded, net, {defaultLane: "main", handlers: {fire: guardedHandlers.fire, predicate: guardedHandlers.predicate}});
// @ts-expect-error the declared predicate section is missing
bindRuntime(guarded, net, {defaultLane: "main", handlers: {fire: guardedHandlers.fire, guard: guardedHandlers.guard}});
// @ts-expect-error a variable cannot add a fire key
bindRuntime(contract, net, {defaultLane: "main", handlers: extra});
// @ts-expect-error a variable variant cannot add a fire key
bindRuntime(contract, net, {defaultLane: "main", handlers: outerNestedUnion});
const extraSection = {...handlers, guards: {}};
// @ts-expect-error a variable cannot add a handler section
bindRuntime(contract, net, {defaultLane: "main", handlers: extraSection});
// @ts-expect-error a fire handler must return the declared output tokens
bindRuntime(contract, net, {defaultLane: "main", handlers: {fire: {go: () => ({other: []})}}});
// @ts-expect-error a fire spec key must name a declared fire transition
bindRuntime(contract, net, {defaultLane: "main", handlers, specs: {other: {lane: "main"}}});
// @ts-expect-error a fire spec cannot replace the bound handler
bindRuntime(contract, net, {defaultLane: "main", handlers, specs: {go: {handler: handlers.fire.go}}});
// @ts-expect-error a guard must return a boolean synchronously
bindRuntime(guarded, net, {defaultLane: "main", handlers: {...guardedHandlers, guard: {go: async () => true}}});
// @ts-expect-error a predicate must return a boolean synchronously
bindRuntime(guarded, net, {defaultLane: "main", handlers: {...guardedHandlers, predicate: {ready: async () => true}}});

type CompositionHandlers = {
  readonly "warehouse.loader": GuardedHandlers;
  readonly exit?: {readonly fire?: never; readonly predicate?: never};
};
declare const composition: CompositionContract<CompositionHandlers>;
declare const structuralComposition: CompositionContract<Pick<CompositionHandlers, "exit">>;
declare function defineCompositionHandlers<const H extends CompositionHandlers>(
  handlers: H & ExactCompositionHandlers<CompositionHandlers, H>,
): H;
const compositionHandlers = defineCompositionHandlers({"warehouse.loader": {
  fire: handlers.fire, guard: guardedHandlers.guard, predicate: guardedHandlers.predicate,
}});
bindCompositionEngine(composition, net, {handlers: compositionHandlers});
bindCompositionEngine(structuralComposition, net);

// @ts-expect-error required member handlers cannot be omitted
bindCompositionEngine(composition, net);
const extraAlias = {...compositionHandlers, warehouse: compositionHandlers["warehouse.loader"]};
// @ts-expect-error member aliases are exact, even in a variable
bindCompositionEngine(composition, net, {handlers: extraAlias});
const extraMemberFire = {"warehouse.loader": {...compositionHandlers["warehouse.loader"], fire: extra.fire}};
// @ts-expect-error member handler keys are exact, even in a variable
defineCompositionHandlers(extraMemberFire);
// @ts-expect-error binding cannot add a nested handler key in a variable
bindCompositionEngine(composition, net, {handlers: extraMemberFire});
declare const memberUnion: (typeof compositionHandlers & {readonly exit: {}}) | typeof extraMemberFire;
// @ts-expect-error a variant cannot add a nested handler key
bindCompositionEngine(composition, net, {handlers: memberUnion});
// @ts-expect-error an optional member cannot add fire handlers
bindCompositionEngine(structuralComposition, net, {handlers: {exit: {fire: handlers.fire}}});

const compositionRuntimeHandlers: RuntimeCompositionHandlers<CompositionHandlers> = {
  "warehouse.loader": guardedHandlers,
};
bindCompositionRuntime(composition, net, {
  defaultLane: "main",
  handlers: compositionRuntimeHandlers,
  specs: {"warehouse.loader": {go: {lane: "worker", scope: ({transitionId}) => transitionId}}},
});
bindCompositionRuntime(structuralComposition, net, {defaultLane: "main"});
bindCompositionRuntime(composition, net, {defaultLane: "main", handlers: {
  "warehouse.loader": {
    ...compositionHandlers["warehouse.loader"],
    fire: {go: async ({input}, {signal}) => {
      signal.throwIfAborted();
      return {output: input};
    }},
  },
}});
// @ts-expect-error a composition Runtime spec names a member followed by its local fire transition
bindCompositionRuntime(composition, net, {defaultLane: "main", handlers: compositionRuntimeHandlers, specs: {"warehouse.loader": {other: {lane: "main"}}}});
// @ts-expect-error a composition Runtime guard remains synchronous
bindCompositionRuntime(composition, net, {defaultLane: "main", handlers: {"warehouse.loader": {...guardedHandlers, guard: {go: async () => true}}}});
