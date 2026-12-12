import {
  HashMismatch,
  SYNTH_HANDLER,
  VelocitronNet,
  canonicalNetJson,
  bindEngine,
  handlerSpec,
  netDocument,
  netSha256,
  type Contract,
  type ExactHandlers,
  type NetbaseUnavailableError,
  type Registration,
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

export function specUnavailable(): NetbaseUnavailableError {
  try {
    handlerSpec();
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
