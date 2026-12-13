import {createDefaultCelAdapter} from "@velocitron/cel";
import {netSha256, SYNTH_HANDLER} from "@velocitron/codegen";
import {
  Engine,
  HandlerConflictError,
  HandlerNotFoundError,
  HandlerRegistry,
  type ConsumePattern,
  type EngineOptions,
  type Net,
  type OutputTokens,
  type Token,
  type TokenBinding,
  type Transition,
  type TransitionHandler,
  type TransitionHandlerInput,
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
  readonly actor?: string;
  readonly fireRefs: RefMap<H, "fire">;
  readonly guardRefs: RefMap<H, "guard">;
  readonly predicateRefs: RefMap<H, "predicate">;
  readonly handlerlessTransitions: readonly string[];
  readonly excludedTransitions?: readonly string[];
  readonly [handlerTypes]?: H;
}

interface MemberBindings {
  readonly fireRefs: Readonly<Record<string, string>>;
  readonly guardRefs: Readonly<Record<string, string>>;
  readonly predicateRefs: Readonly<Record<string, string>>;
  readonly handlerlessTransitions: readonly string[];
  readonly excludedTransitions?: readonly string[];
}

export interface CompositionMember extends MemberBindings {
  /** Maps leaf place names to place names in the merged net. */
  readonly places: Readonly<Record<string, string>>;
  /** Lists local binding arcs in declaration order. */
  readonly inputArcs?: Readonly<Record<string, readonly (readonly [place: string, weight: number])[]>>;
  /** Maps local output places to allowed colors before fusion. */
  readonly outputRoutes?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

/** The runtime refs and handler types for a generated composition. */
export interface CompositionContract<H extends object> {
  readonly sourceSha256: string;
  readonly actor?: string;
  readonly members: Readonly<Record<string, CompositionMember>>;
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

type MemberValue<H, K extends PropertyKey> = H extends unknown ? K extends keyof H ? H[K] : never : never;

/** Reject extra member aliases, sections, and handler keys. */
export type ExactCompositionHandlers<Expected, Actual> =
  Record<Exclude<Keys<Actual>, Keys<Expected>>, never> & {
    [K in Keys<Actual> & Keys<Expected>]?: [NonRecord<Exclude<MemberValue<Actual, K>, undefined>>] extends [never]
      ? ExactHandlers<MemberValue<Expected, K>, MemberValue<Actual, K>>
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

/** Use runtime fire handlers within each member. */
export type RuntimeCompositionHandlers<H> = {[K in keyof H]: RuntimeHandlers<H[K]>};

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

type CompositionBindOptions<H, Actual> = {
  readonly engineOptions?: Partial<EngineOptions>;
  readonly handlers?: Actual & ExactCompositionHandlers<H, NoInfer<Actual>>;
} & ({} extends H ? unknown : {readonly handlers: H});

type RuntimeSpec = Partial<Omit<HandlerSpec, "handler">>;
type RuntimeBindOptions<H, Actual> = {
  readonly defaultLane: string;
  readonly celAdapter?: EngineOptions["celAdapter"];
  readonly handlers?: Actual & ExactHandlers<RuntimeHandlers<H>, Actual>;
  readonly specs?: Partial<Record<Keys<NonNullable<SectionValue<H, "fire">>>, RuntimeSpec>>;
} & ({} extends RuntimeHandlers<H> ? unknown : {readonly handlers: RuntimeHandlers<H>});

type FireKeys<H> = Keys<NonNullable<SectionValue<H, "fire">>>;
type CompositionRuntimeBindOptions<H, Actual> = {
  readonly defaultLane: string;
  readonly celAdapter?: EngineOptions["celAdapter"];
  readonly handlers?: Actual & ExactCompositionHandlers<RuntimeCompositionHandlers<H>, NoInfer<Actual>>;
  readonly specs?: {
    readonly [K in keyof H as FireKeys<H[K]> extends never ? never : K]?: Partial<Record<FireKeys<H[K]>, RuntimeSpec>>;
  };
} & ({} extends RuntimeCompositionHandlers<H> ? unknown : {readonly handlers: RuntimeCompositionHandlers<H>});

type AnyContract = Contract<object> | CompositionContract<object>;
type RuntimePlanOptions = {readonly defaultLane: string; readonly specs?: unknown};
type InputPlace = readonly [local: string, merged: string]
  | readonly [local: string, merged: string, start: number, end: number];
type InputPlaceMap = readonly InputPlace[];
type PlaceTranslation = {
  alias: string;
  input: InputPlaceMap;
  output: CompositionMember["places"];
  outputRoutes?: ReadonlyMap<string, readonly string[]>;
};
type FireBinding<F> = {ref: string; handler: F; places?: PlaceTranslation; spec?: RuntimeSpec};
type Synthesis = "structural" | "excluded";
type BindPlan<F> = {
  net: Net;
  registry: HandlerRegistry;
  fire: readonly FireBinding<F>[];
  synthesized: ReadonlyMap<string, Synthesis>;
};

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

function translateInput(binding: TokenBinding, places?: InputPlaceMap): TokenBinding {
  if (places === undefined) return binding;
  const result = Object.create(null) as Record<string, readonly Token[]>;
  for (const place of places) {
    const [local, merged] = place;
    if (!Object.hasOwn(binding, merged)) continue;
    const tokens = binding[merged]!;
    if (place.length === 2) {
      result[local] = tokens;
    } else {
      const selected = (result[local] ??= []) as Token[];
      for (let index = place[2]; index < place[3]; index++) selected.push(tokens[index]!);
    }
  }
  return result;
}

function inputPlaces(member: CompositionMember, local: string, transition: Transition): InputPlaceMap {
  const arcs = member.inputArcs !== undefined && Object.hasOwn(member.inputArcs, local)
    ? member.inputArcs[local] : undefined;
  const names = transition.bindingNames === undefined ? undefined : Object.entries(transition.bindingNames);
  if (arcs === undefined) {
    return names?.every(([key, place]) => Object.hasOwn(member.places, key) && member.places[key] === place)
      ? names : Object.entries(member.places);
  }

  const sources = new Map<string, {local: string; shared: boolean; offset: number}>();
  let hasFusion = false;
  for (const [place] of arcs) {
    const merged = member.places[place]!;
    const source = sources.get(merged);
    if (source === undefined) {
      sources.set(merged, {local: place, shared: false, offset: 0});
    } else if (source.local !== place) {
      source.shared = hasFusion = true;
    }
  }
  if (!hasFusion) {
    // Custom CEL keys can collide with unrelated local places.
    if (names?.length === sources.size && names.every(([key, merged]) => sources.get(merged)?.local === key)) {
      return names;
    }
    return Array.from(sources, ([merged, {local: place}]) => [place, merged] as const);
  }

  // The Engine appends each arc's selected tokens to the merged place in declaration order.
  const places: InputPlace[] = [];
  for (const [place, weight] of arcs) {
    const merged = member.places[place]!;
    const source = sources.get(merged)!;
    const start = source.offset;
    source.offset += weight;
    if (source.shared) places.push([place, merged, start, source.offset]);
    else if (start === 0) places.push([place, merged]);
  }
  return places;
}

function completedOutput(output: unknown, ref: string, places?: PlaceTranslation): TransitionHandlerOutput {
  const result = map(output, `The result of ${JSON.stringify(ref)}`);
  const prototype = Object.getPrototypeOf(result);
  if ((prototype !== null && prototype !== Object.prototype) || typeof result.then === "function") {
    throw new TypeError(`The result of ${JSON.stringify(ref)} must be a map of output places.`);
  }
  let outputTokens = result as OutputTokens;
  if (places !== undefined) {
    const translated = Object.create(null) as Record<string, readonly Token[]>;
    for (const [local, tokens] of Object.entries(outputTokens)) {
      if (places.outputRoutes !== undefined) {
        const allowed = places.outputRoutes.get(local);
        for (const {type} of tokens) {
          if (!allowed?.includes(type)) return {
            status: "failed", outputTokens: {}, metadata: {},
            error: {
              type: "DepositViolation",
              message: `${JSON.stringify(ref)} cannot put ${JSON.stringify(type)} tokens in ${JSON.stringify(local)}.`,
            },
          };
        }
      }
      const merged = Object.hasOwn(places.output, local) ? places.output[local]! : `${places.alias}.${local}`;
      const previous = translated[merged];
      translated[merged] = previous === undefined ? tokens : [...previous, ...tokens];
    }
    outputTokens = translated;
  }
  return {status: "completed", outputTokens, error: null, metadata: {}};
}

function adaptFire({handler, ref, places}: FireBinding<(input: TokenBinding) => OutputTokens>): TransitionHandler {
  return ({inputTokens}) => {
    let outputTokens: OutputTokens;
    try {
      outputTokens = handler(translateInput(inputTokens, places?.input));
    } catch (exception) {
      const error = exception instanceof Error
        ? {type: exception.name || "Error", message: exception.message}
        : {type: "Error", message: String(exception)};
      return {status: "failed", outputTokens: {}, error, metadata: {}, exception};
    }
    return completedOutput(synchronousResult(outputTokens, ref), ref, places);
  };
}

function checkDigest(contract: AnyContract, net: Net): void {
  const digest = netSha256(net);
  if (digest !== contract.sourceSha256) {
    throw new HashMismatch(
      `Net ${JSON.stringify(net.name)} has SHA-256 ${digest}, not ${contract.sourceSha256}. Regenerate the contract.`,
    );
  }
}

type Guard = (input: TokenBinding) => boolean;
type Predicate = (token: Token) => boolean;

/** Adapt a generated member guard to the merged net's input binding. */
export function adaptCompositionGuard(
  member: CompositionMember,
  local: string,
  transition: Transition,
  handler: (input: TokenBinding) => boolean,
): (input: TokenBinding) => boolean {
  const input = inputPlaces(member, local, transition);
  return (binding) => handler(translateInput(binding, input));
}

/** Return the registry ref for a predicate in one composition member. */
export function compositionPredicateRef(alias: string, ref: string): string {
  return JSON.stringify([alias, ref]);
}

function qualifyTransition(local: string, alias?: string): string {
  return alias === undefined ? local : `${alias}.${local}`;
}

/** Check the source digest and prepare a private net copy for binding. */
export function prepareContractNet(
  contract: Contract<object> | CompositionContract<object>,
  net: Net,
): Net {
  return prepareContractNetPlan(contract, net).net;
}

function prepareContractNetPlan(contract: AnyContract, net: Net) {
  checkDigest(contract, net);
  const stamped = structuredClone(net);
  const transitions = new Map<string, Transition>();
  for (const transition of stamped.transitions) transitions.set(transition.name, transition);

  const synthesized = new Map<string, Synthesis>();
  const predicateScopes = new Map<string, ReadonlyMap<string, string>>();
  const addMember = (member: MemberBindings, alias?: string): void => {
    let scope: Map<string, string> | undefined;
    if (alias !== undefined) {
      for (const ref of Object.values(member.predicateRefs)) {
        (scope ??= new Map()).set(ref, compositionPredicateRef(alias, ref));
      }
      if (scope !== undefined) {
        for (const local of Object.keys(member.fireRefs)) predicateScopes.set(qualifyTransition(local, alias), scope);
        for (const local of Object.keys(member.guardRefs)) predicateScopes.set(qualifyTransition(local, alias), scope);
      }
    }
    for (const local of member.handlerlessTransitions) {
      const name = qualifyTransition(local, alias);
      synthesized.set(name, "structural");
      if (scope !== undefined) predicateScopes.set(name, scope);
    }
    for (const local of member.excludedTransitions ?? []) {
      synthesized.set(qualifyTransition(local, alias), "excluded");
    }
  };

  if ("members" in contract) {
    for (const [alias, member] of Object.entries(contract.members)) addMember(member, alias);
  } else {
    addMember(contract);
  }

  for (const [name, kind] of synthesized) {
    const transition = transitions.get(name)!;
    Object.assign(transition, {handler: `${SYNTH_HANDLER}${name}`});
    if (kind === "excluded") Reflect.deleteProperty(transition, "guard");
  }
  for (const arc of stamped.arcs) {
    const ref = arc.consume?.predicate?.handler;
    if (arc.consume === undefined || ref === undefined) continue;
    const transition = arc.to.transition;
    if (synthesized.get(transition) === "excluded") {
      const {predicate: _, ...consume} = arc.consume;
      Object.assign(arc, {consume});
    } else {
      const scoped = predicateScopes.get(transition)?.get(ref);
      if (scoped !== undefined) {
        const consume: ConsumePattern = {...arc.consume, predicate: {handler: scoped}};
        Object.assign(arc, {consume});
      }
    }
  }
  return {net: stamped, transitions, synthesized};
}

function memberOptions(
  supplied: unknown,
  members: CompositionContract<object>["members"],
  label: string,
): Record<string, unknown> {
  const options = supplied === undefined ? {} : map(supplied, label);
  for (const key of Reflect.ownKeys(options)) {
    if (!Object.hasOwn(members, key)) throw new TypeError(`Unexpected ${label} member ${JSON.stringify(String(key))}.`);
  }
  return options;
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function prepareBinding<F>(
  contract: AnyContract,
  net: Net,
  supplied: unknown,
  runtime?: RuntimePlanOptions,
): BindPlan<F> {
  const {net: stamped, transitions, synthesized} = prepareContractNetPlan(contract, net);
  if (runtime !== undefined && typeof runtime.defaultLane !== "string") {
    throw new TypeError("The defaultLane option must be a string.");
  }
  const registry = new HandlerRegistry();
  const fire: FireBinding<F>[] = [];
  const guard: [string, string, Guard][] = [];
  const addMember = (
    member: MemberBindings,
    handlers: unknown,
    suppliedSpecs: unknown,
    composition?: {alias: string; member: CompositionMember},
  ): void => {
    const memberHandlers = handlerMap(handlers);
    const specs = checkedSpecs(suppliedSpecs, member.fireRefs);
    const alias = composition?.alias;
    for (const [, ref, handler] of checkedHandlers<Predicate>(memberHandlers, "predicate", member.predicateRefs)) {
      // A predicate handler receives no transition ID, so each member needs its own ref.
      const registryRef = alias === undefined ? ref : compositionPredicateRef(alias, ref);
      registry.registerPredicate(registryRef, ({token}) => synchronousResult(handler(token), ref));
    }
    let outputPlaces: CompositionMember["places"] | undefined;
    for (const [local, ref, handler] of checkedHandlers<F>(memberHandlers, "fire", member.fireRefs, runtime === undefined)) {
      let places: PlaceTranslation | undefined;
      if (composition !== undefined) {
        const declared = composition.member.outputRoutes;
        const routes = declared !== undefined && Object.hasOwn(declared, local) ? declared[local] : undefined;
        places = {
          alias: composition.alias,
          input: inputPlaces(composition.member, local, transitions.get(qualifyTransition(local, alias))!),
          output: outputPlaces ??= {...composition.member.places},
          outputRoutes: routes === undefined ? undefined
            : new Map(Object.entries(routes).map(([place, colors]) => [place, [...colors]] as const)),
        };
      }
      fire.push({ref, handler, places, spec: specs?.get(local)});
    }
    for (const [local, ref, handler] of checkedHandlers<Guard>(memberHandlers, "guard", member.guardRefs)) {
      const transition = qualifyTransition(local, alias);
      guard.push([
        transition,
        ref,
        composition === undefined ? handler
          : adaptCompositionGuard(composition.member, local, transitions.get(transition)!, handler),
      ]);
    }
  };
  if ("members" in contract) {
    const handlers = memberOptions(supplied, contract.members, "handlers");
    const specs = memberOptions(runtime?.specs, contract.members, "handler specs");
    for (const [alias, member] of Object.entries(contract.members)) {
      addMember(member, ownValue(handlers, alias), ownValue(specs, alias), {alias, member});
    }
  } else {
    addMember(contract, supplied, runtime?.specs);
  }
  registerGuards(registry, guard);
  return {net: stamped, registry, fire, synthesized};
}

function registerGuards(
  registry: HandlerRegistry,
  guard: readonly [string, string, Guard][],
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
}

/** Bind a generated contract to a private copy of its source net. */
export function bindEngine<H extends object, const Actual extends H = H>(
  contract: Contract<H>,
  net: Net,
  ...[options]: [options: BindOptions<NoInfer<H>, Actual>] | ({} extends H ? [] : never)
) {
  return bindEnginePlan(prepareBinding(contract, net, options?.handlers), options?.engineOptions);
}

/** Bind the members of a generated composition to its merged net. */
export function bindCompositionEngine<H extends object, const Actual extends H = H>(
  contract: CompositionContract<H>,
  net: Net,
  ...[options]: [options: CompositionBindOptions<NoInfer<H>, Actual>] | ({} extends H ? [] : never)
) {
  return bindEnginePlan(prepareBinding(contract, net, options?.handlers), options?.engineOptions);
}

function synthesize(engine: Engine, net: Net, transition: string, kind: Synthesis): TransitionHandler {
  if (kind === "structural") return engine.structuralHandler(net, transition);
  return () => ({
    status: "failed", outputTokens: {}, metadata: {},
    error: {type: "NotThisActor", message: `${transition} belongs to another actor`},
  });
}

function verifyRuntimeBindings(net: Net, registry: HandlerRegistry, handlers: Readonly<Record<string, HandlerSpec>>): void {
  for (const transition of net.transitions) {
    if (transition.handler !== undefined && !Object.hasOwn(handlers, transition.handler)) {
      throw new HandlerNotFoundError("transition", transition.handler);
    }
    if (transition.guard !== undefined) registry.resolveGuard(transition.guard);
  }
  for (const arc of net.arcs) {
    const ref = arc.consume?.predicate?.handler;
    if (ref !== undefined) registry.resolvePredicate(ref);
  }
}

function bindEnginePlan(
  {net, registry, fire, synthesized}: BindPlan<(input: TokenBinding) => OutputTokens>,
  options?: Partial<EngineOptions>,
) {
  const engine = new Engine(registry, {
    ...options,
    celAdapter: options?.celAdapter ?? createDefaultCelAdapter(),
  });
  for (const binding of fire) registry.registerTransition(binding.ref, adaptFire(binding));
  for (const [transition, kind] of synthesized) {
    registry.registerTransition(`${SYNTH_HANDLER}${transition}`, synthesize(engine, net, transition, kind));
  }
  engine.validate(net);

  return {
    enabledTransitions: (...args: WithoutNet<Parameters<Engine["enabledTransitions"]>>) =>
      engine.enabledTransitions(net, ...args),
    fire: (...args: WithoutNet<Parameters<Engine["fire"]>>) => engine.fire(net, ...args),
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

function adaptRuntimeFire({handler, ref, places}: FireBinding<RuntimeFire>, blocking: boolean): AsyncTransitionHandler {
  if (!blocking) {
    return async ({inputTokens}, ctx) =>
      completedOutput(await handler(translateInput(inputTokens, places?.input), ctx), ref, places);
  }
  return ({inputTokens}, ctx) => {
    const output = handler(translateInput(inputTokens, places?.input), ctx);
    if (
      output !== null && (typeof output === "object" || typeof output === "function")
      && typeof Reflect.get(output, "then") === "function"
    ) {
      void Promise.resolve(output).catch(() => undefined);
      throw new TypeError("blocking Runtime handlers must return a completed output, not an awaitable");
    }
    return completedOutput(output, ref, places);
  };
}

/** Bind a generated contract for use in Runtime options. */
export function bindRuntime<H extends object, const Actual extends RuntimeHandlers<H> = RuntimeHandlers<H>>(
  contract: Contract<H>,
  net: Net,
  options: RuntimeBindOptions<NoInfer<H>, Actual>,
) {
  return bindRuntimePlan(prepareBinding(contract, net, options.handlers, options), options);
}

/** Bind the members of a generated composition for use in Runtime options. */
export function bindCompositionRuntime<
  H extends object,
  const Actual extends RuntimeCompositionHandlers<H> = RuntimeCompositionHandlers<H>,
>(
  contract: CompositionContract<H>,
  net: Net,
  options: CompositionRuntimeBindOptions<NoInfer<H>, Actual>,
) {
  return bindRuntimePlan(prepareBinding(contract, net, options.handlers, options), options);
}

function bindRuntimePlan(
  {net, registry, fire, synthesized}: BindPlan<RuntimeFire>,
  {defaultLane, celAdapter: suppliedCelAdapter}: {
    defaultLane: string; celAdapter?: EngineOptions["celAdapter"];
  },
) {
  const celAdapter = suppliedCelAdapter ?? createDefaultCelAdapter();
  const handlers = Object.create(null) as Record<string, HandlerSpec>;
  const addSpec = (ref: string, spec: HandlerSpec): void => {
    if (Object.hasOwn(handlers, ref)) throw new HandlerConflictError("transition", ref);
    handlers[ref] = spec;
  };
  for (const binding of fire) {
    const {ref, places, spec} = binding;
    const {blocking, scope} = spec ?? {};
    addSpec(ref, {
      lane: spec?.lane ?? defaultLane,
      blocking,
      scope: scope === undefined || places === undefined ? scope : (input: TransitionHandlerInput) =>
        scope({...input, inputTokens: translateInput(input.inputTokens, places.input)}),
      handler: adaptRuntimeFire(binding, blocking === true),
    });
  }
  if (synthesized.size > 0) {
    const engine = new Engine(registry, {celAdapter});
    for (const [transition, kind] of synthesized) {
      const handler = synthesize(engine, net, transition, kind);
      addSpec(`${SYNTH_HANDLER}${transition}`, {
        lane: defaultLane,
        handler: async (input) => handler(input),
      });
    }
  }
  verifyRuntimeBindings(net, registry, handlers);

  return {net, registry, handlers, celAdapter};
}
