import {createDefaultCelAdapter} from "@velocitron/cel";
import {netSha256, SYNTH_HANDLER} from "@velocitron/codegen";
import {
  Engine,
  HandlerConflictError,
  HandlerNotFoundError,
  HandlerRegistry,
  type EngineOptions,
  type Net,
  type OutputTokens,
  type Token,
  type TokenBinding,
  type TransitionHandler,
  type TransitionHandlerOutput,
} from "@velocitron/engine";
import type {AsyncTransitionHandler, HandlerSpec, RuntimeContext} from "@velocitron/runtime";

const sections = ["fire", "guard", "predicate"] as const;
type Section = typeof sections[number];
type Keys<T> = T extends unknown ? keyof T : never;
type SectionValue<T, S extends Section> = T extends unknown ? S extends keyof T ? T[S] : never : never;
type NonRecord<T> = T extends object ? T extends Function | readonly unknown[] ? T : never : T;
type RefMap<H, S extends Section> = Readonly<
  Record<Keys<NonNullable<SectionValue<H, S>>>, string>
>;
declare const handlerTypes: unique symbol;

/** The runtime refs and handler types for a generated leaf net. */
export interface Contract<H extends object> {
  readonly sourceSha256: string;
  readonly fireRefs: RefMap<H, "fire">;
  readonly guardRefs: RefMap<H, "guard">;
  readonly predicateRefs: RefMap<H, "predicate">;
  readonly handlerlessTransitions: readonly string[];
  readonly [handlerTypes]?: H;
}

/** Reject extra sections and extra handler keys, even in a variable. */
export type ExactHandlers<Expected, Actual> =
  Record<Exclude<Keys<Actual>, Keys<Expected>>, never> & {
    [S in Section]?: [NonRecord<Exclude<SectionValue<Actual, S>, undefined>>] extends [never]
      ? Record<
        Exclude<Keys<NonNullable<SectionValue<Actual, S>>>, Keys<NonNullable<SectionValue<Expected, S>>>>,
        never
      >
      : never;
  };

type RuntimeFireHandler<F> = F extends (input: infer Input) => infer Output
  ? (input: Input, ctx: RuntimeContext) => Output | Promise<Output>
  : F;
type RuntimeFireHandlers<F> = {[K in keyof F]: RuntimeFireHandler<F[K]>};

/** Use the same handler inputs and outputs with a runtime context for fire handlers. */
export type RuntimeHandlers<H> = {
  [S in keyof H]: S extends "fire" ? RuntimeFireHandlers<H[S]> : H[S];
};

/** The net's canonical hash differs from the generated contract's hash. */
export class HashMismatch extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "HashMismatch";
  }
}

type BindOptions<H, Actual> = {
  readonly engineOptions?: Partial<EngineOptions>;
  readonly handlers?: Actual & ExactHandlers<H, Actual>;
} & ({} extends H ? unknown : {readonly handlers: H});

type RuntimeSpec = Partial<Omit<HandlerSpec, "handler">>;
type RuntimeBindOptions<H, Actual> = {
  readonly defaultLane: string;
  readonly celAdapter?: EngineOptions["celAdapter"];
  readonly handlers?: Actual & ExactHandlers<RuntimeHandlers<H>, Actual>;
  readonly specs?: Partial<Record<Keys<NonNullable<SectionValue<H, "fire">>>, RuntimeSpec>>;
} & ({} extends RuntimeHandlers<H> ? unknown : {readonly handlers: RuntimeHandlers<H>});

type RuntimeFire = (input: TokenBinding, ctx: RuntimeContext) => OutputTokens | Promise<OutputTokens>;

type WithoutNet<T extends readonly unknown[]> = T extends readonly [Net, ...infer Args] ? Args : never;

function map(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function handlerMap(supplied: unknown): Record<string, unknown> {
  const handlers = supplied === undefined ? {} : map(supplied, "Handlers");
  for (const key of Reflect.ownKeys(handlers)) {
    if (!sections.some((section) => section === key)) {
      throw new TypeError(`Unexpected handler section ${JSON.stringify(String(key))}.`);
    }
  }
  return handlers;
}

function checkedHandlers<F>(
  handlers: Record<string, unknown>,
  section: Section,
  refs: Readonly<Record<string, string>>,
  synchronous = true,
): [string, string, F][] {
  const supplied = Object.hasOwn(handlers, section) ? handlers[section] : undefined;
  const actual = supplied === undefined ? {} : map(supplied, `The ${section} handler section`);
  for (const key of Reflect.ownKeys(actual)) {
    if (!Object.hasOwn(refs, key)) {
      throw new TypeError(`Unexpected ${section} handler ${JSON.stringify(String(key))}.`);
    }
  }
  return Object.entries(refs).map(([key, ref]) => {
    const handler = Object.hasOwn(actual, key) ? actual[key] : undefined;
    if (typeof handler !== "function") {
      throw new TypeError(`The ${section} handler ${JSON.stringify(key)} must be a function.`);
    }
    if (synchronous) {
      const tag = Object.prototype.toString.call(handler);
      if (tag === "[object AsyncFunction]" || tag === "[object AsyncGeneratorFunction]") {
        throw new TypeError(`The ${section} handler ${JSON.stringify(key)} must be synchronous.`);
      }
    }
    return [key, ref, handler as F];
  });
}

function synchronousResult<T>(value: T, ref: string): T {
  if (observePromiseRejection(value)) {
    throw new TypeError(`Handler ${JSON.stringify(ref)} must return synchronously.`);
  }
  return value;
}

function observePromiseRejection(value: unknown): boolean {
  if (!(value instanceof Promise)) return false;
  void Promise.prototype.then.call(value, undefined, () => undefined);
  return true;
}

function completedOutput(output: unknown, ref: string): TransitionHandlerOutput {
  const result = map(output, `The result of ${JSON.stringify(ref)}`);
  const prototype = Object.getPrototypeOf(result);
  if ((prototype !== null && prototype !== Object.prototype) || typeof result.then === "function") {
    throw new TypeError(`The result of ${JSON.stringify(ref)} must be a map of output places.`);
  }
  return {status: "completed", outputTokens: result as OutputTokens, error: null, metadata: {}};
}

function adaptFire(handler: (input: TokenBinding) => OutputTokens, ref: string): TransitionHandler {
  return ({inputTokens}) => {
    let outputTokens: OutputTokens;
    try {
      outputTokens = handler(inputTokens);
    } catch (exception) {
      const error = exception instanceof Error
        ? {type: exception.name || "Error", message: exception.message}
        : {type: "Error", message: String(exception)};
      return {status: "failed", outputTokens: {}, error, metadata: {}, exception};
    }
    return completedOutput(synchronousResult(outputTokens, ref), ref);
  };
}

function checkDigest(contract: Contract<object>, net: Net): void {
  const digest = netSha256(net);
  if (digest !== contract.sourceSha256) {
    throw new HashMismatch(
      `Net ${JSON.stringify(net.name)} has SHA-256 ${digest}, not ${contract.sourceSha256}. Regenerate the contract.`,
    );
  }
}

function stampNet(net: Net, synthesized: ReadonlySet<string>): Net {
  const stamped = structuredClone(net);
  for (const transition of stamped.transitions) {
    if (synthesized.has(transition.name)) {
      Object.assign(transition, {handler: `${SYNTH_HANDLER}${transition.name}`});
    }
  }
  return stamped;
}

function registerConditions(
  registry: HandlerRegistry,
  guard: readonly [string, string, (input: TokenBinding) => boolean][],
  predicate: readonly [string, string, (token: Token) => boolean][],
): void {
  const guardsByRef = new Map<string, Map<string, (input: TokenBinding) => boolean>>();
  for (const [transition, ref, handler] of guard) {
    let dispatch = guardsByRef.get(ref);
    if (dispatch === undefined) {
      dispatch = new Map();
      guardsByRef.set(ref, dispatch);
    }
    dispatch.set(transition, handler);
  }
  for (const [ref, dispatch] of guardsByRef) {
    registry.registerGuard(ref, ({inputTokens, transitionId}) =>
      synchronousResult(dispatch.get(transitionId)!(inputTokens), ref));
  }
  for (const [, ref, handler] of predicate) {
    registry.registerPredicate(ref, ({token}) => synchronousResult(handler(token), ref));
  }
}

/** Bind a generated contract to a private copy of its source net. */
export function bindEngine<H extends object, const Actual extends H = H>(
  contract: Contract<H>,
  net: Net,
  ...[options]: [options: BindOptions<NoInfer<H>, Actual>] | ({} extends H ? [] : never)
) {
  checkDigest(contract, net);
  const handlers = handlerMap(options?.handlers);
  const fire = checkedHandlers<(input: TokenBinding) => OutputTokens>(handlers, "fire", contract.fireRefs);
  const guard = checkedHandlers<(input: TokenBinding) => boolean>(handlers, "guard", contract.guardRefs);
  const predicate = checkedHandlers<(token: Token) => boolean>(handlers, "predicate", contract.predicateRefs);
  const registry = new HandlerRegistry();
  const engine = new Engine(registry, {
    ...options?.engineOptions,
    celAdapter: options?.engineOptions?.celAdapter ?? createDefaultCelAdapter(),
  });
  const synthesized = new Set(contract.handlerlessTransitions);
  const stamped = stampNet(net, synthesized);
  for (const [, ref, handler] of fire) registry.registerTransition(ref, adaptFire(handler, ref));
  registerConditions(registry, guard, predicate);
  for (const transition of synthesized) {
    registry.registerTransition(`${SYNTH_HANDLER}${transition}`, engine.structuralHandler(stamped, transition));
  }
  engine.validate(stamped);

  return {
    enabledTransitions: (...args: WithoutNet<Parameters<Engine["enabledTransitions"]>>) =>
      engine.enabledTransitions(stamped, ...args),
    fire: (...args: WithoutNet<Parameters<Engine["fire"]>>) => engine.fire(stamped, ...args),
  };
}

const specOptionTypes = {lane: "string", blocking: "boolean", scope: "function"} as const;

function checkedSpecs(
  supplied: unknown,
  fireRefs: Readonly<Record<string, string>>,
): ReadonlyMap<string, RuntimeSpec> | undefined {
  if (supplied === undefined) return undefined;
  const provided = map(supplied, "Handler specs");
  const specs = new Map<string, RuntimeSpec>();
  for (const key of Reflect.ownKeys(provided)) {
    if (typeof key !== "string" || !Object.hasOwn(fireRefs, key)) {
      throw new TypeError(`Unexpected handler spec for ${JSON.stringify(String(key))}.`);
    }
    const spec = provided[key];
    if (spec === undefined) continue;
    const label = `The handler spec for ${JSON.stringify(key)}`;
    const fields = map(spec, label);
    const settings = Object.create(null) as Record<string, unknown>;
    for (const option of Reflect.ownKeys(fields)) {
      if (option !== "lane" && option !== "blocking" && option !== "scope") {
        throw new TypeError(`${label} has an unexpected option ${JSON.stringify(String(option))}.`);
      }
      const value = fields[option];
      if (value === undefined) continue;
      const expected = specOptionTypes[option];
      if (typeof value !== expected) {
        throw new TypeError(`${label} has a ${option} option that must be a ${expected}.`);
      }
      settings[option] = value;
    }
    specs.set(key, settings as RuntimeSpec);
  }
  return specs;
}

function adaptRuntimeFire(handler: RuntimeFire, ref: string, blocking: boolean): AsyncTransitionHandler {
  if (!blocking) {
    return async ({inputTokens}, ctx) => completedOutput(await handler(inputTokens, ctx), ref);
  }
  return ({inputTokens}, ctx) => {
    const output = handler(inputTokens, ctx);
    if (
      output !== null && (typeof output === "object" || typeof output === "function")
      && typeof Reflect.get(output, "then") === "function"
    ) {
      void Promise.resolve(output).catch(() => undefined);
      throw new TypeError("blocking Runtime handlers must return a completed output, not an awaitable");
    }
    return completedOutput(output, ref);
  };
}

/** Bind a generated contract for use in Runtime options. */
export function bindRuntime<H extends object, const Actual extends RuntimeHandlers<H> = RuntimeHandlers<H>>(
  contract: Contract<H>,
  net: Net,
  options: RuntimeBindOptions<NoInfer<H>, Actual>,
) {
  checkDigest(contract, net);
  const {defaultLane} = options;
  if (typeof defaultLane !== "string") throw new TypeError("The defaultLane option must be a string.");
  const supplied = handlerMap(options.handlers);
  const fire = checkedHandlers<RuntimeFire>(supplied, "fire", contract.fireRefs, false);
  const guard = checkedHandlers<(input: TokenBinding) => boolean>(supplied, "guard", contract.guardRefs);
  const predicate = checkedHandlers<(token: Token) => boolean>(supplied, "predicate", contract.predicateRefs);
  const specs = checkedSpecs(options.specs, contract.fireRefs);
  const synthesized = new Set(contract.handlerlessTransitions);
  const stamped = stampNet(net, synthesized);
  const registry = new HandlerRegistry();
  registerConditions(registry, guard, predicate);

  const handlers = Object.create(null) as Record<string, HandlerSpec>;
  const addSpec = (ref: string, spec: HandlerSpec): void => {
    if (Object.hasOwn(handlers, ref)) throw new HandlerConflictError("transition", ref);
    handlers[ref] = spec;
  };
  for (const [transition, ref, handler] of fire) {
    const settings = specs?.get(transition);
    const blocking = settings?.blocking;
    addSpec(ref, {
      lane: settings?.lane ?? defaultLane,
      blocking,
      scope: settings?.scope,
      handler: adaptRuntimeFire(handler, ref, blocking === true),
    });
  }
  const celAdapter: EngineOptions["celAdapter"] = options.celAdapter ?? createDefaultCelAdapter();
  if (synthesized.size > 0) {
    const engine = new Engine(registry, {celAdapter});
    for (const transition of synthesized) {
      const structural = engine.structuralHandler(stamped, transition);
      addSpec(`${SYNTH_HANDLER}${transition}`, {
        lane: defaultLane,
        handler: async (input) => structural(input),
      });
    }
  }
  for (const transition of stamped.transitions) {
    if (transition.handler !== undefined && !Object.hasOwn(handlers, transition.handler)) {
      throw new HandlerNotFoundError("transition", transition.handler);
    }
    if (transition.guard !== undefined) registry.resolveGuard(transition.guard);
  }
  for (const arc of stamped.arcs) {
    if (arc.consume?.predicate?.handler !== undefined) {
      registry.resolvePredicate(arc.consume.predicate.handler);
    }
  }

  return {net: stamped, registry, handlers, celAdapter};
}
