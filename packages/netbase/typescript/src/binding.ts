import {createDefaultCelAdapter} from "@velocitron/cel";
import {netSha256, SYNTH_HANDLER} from "@velocitron/codegen";
import {
  Engine,
  HandlerRegistry,
  type EngineOptions,
  type Net,
  type OutputTokens,
  type Token,
  type TokenBinding,
  type TransitionHandler,
} from "@velocitron/engine";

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

type WithoutNet<T extends readonly unknown[]> = T extends readonly [Net, ...infer Args] ? Args : never;

function map(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function checkedHandlers<F>(
  handlers: Record<string, unknown>,
  section: Section,
  refs: Readonly<Record<string, string>>,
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
    const tag = Object.prototype.toString.call(handler);
    if (tag === "[object AsyncFunction]" || tag === "[object AsyncGeneratorFunction]") {
      throw new TypeError(`The ${section} handler ${JSON.stringify(key)} must be synchronous.`);
    }
    return [key, ref, handler as F];
  });
}

function synchronousResult<T>(value: T, ref: string): T {
  if (value instanceof Promise) {
    // A synchronous handler cannot use this promise. Observe any rejection.
    void Promise.prototype.then.call(value, undefined, () => undefined);
    throw new TypeError(`Handler ${JSON.stringify(ref)} must return synchronously.`);
  }
  return value;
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
    const result = map(synchronousResult(outputTokens, ref), `The result of ${JSON.stringify(ref)}`);
    const prototype = Object.getPrototypeOf(result);
    if ((prototype !== null && prototype !== Object.prototype) || typeof result.then === "function") {
      throw new TypeError(`The result of ${JSON.stringify(ref)} must be a map of output places.`);
    }
    return {status: "completed", outputTokens, error: null, metadata: {}};
  };
}

/** Bind a generated contract to a private copy of its source net. */
export function bindEngine<H extends object, const Actual extends H = H>(
  contract: Contract<H>,
  net: Net,
  ...[options]: [options: BindOptions<NoInfer<H>, Actual>] | ({} extends H ? [] : never)
) {
  const digest = netSha256(net);
  if (digest !== contract.sourceSha256) {
    throw new HashMismatch(
      `Net ${JSON.stringify(net.name)} has SHA-256 ${digest}, not ${contract.sourceSha256}. Regenerate the contract.`,
    );
  }

  const supplied = options?.handlers;
  const handlers = supplied === undefined ? {} : map(supplied, "Handlers");
  for (const key of Reflect.ownKeys(handlers)) {
    if (!sections.some((section) => section === key)) {
      throw new TypeError(`Unexpected handler section ${JSON.stringify(String(key))}.`);
    }
  }
  const fire = checkedHandlers<(input: TokenBinding) => OutputTokens>(handlers, "fire", contract.fireRefs);
  const guard = checkedHandlers<(input: TokenBinding) => boolean>(handlers, "guard", contract.guardRefs);
  const predicate = checkedHandlers<(token: Token) => boolean>(handlers, "predicate", contract.predicateRefs);

  const registry = new HandlerRegistry();
  const engine = new Engine(registry, {
    ...options?.engineOptions,
    celAdapter: options?.engineOptions?.celAdapter ?? createDefaultCelAdapter(),
  });
  const synthesized = new Set(contract.handlerlessTransitions);
  const stamped = structuredClone(net);
  for (const transition of stamped.transitions) {
    if (synthesized.has(transition.name)) {
      Object.assign(transition, {handler: `${SYNTH_HANDLER}${transition.name}`});
    }
  }
  for (const [, ref, handler] of fire) registry.registerTransition(ref, adaptFire(handler, ref));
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
