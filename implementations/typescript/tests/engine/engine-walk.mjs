/**
 * TypeScript interpreter for an engine-conformance case.
 *
 * Keep this in step with tools/engine_walk.py. A case passes when the
 * projected walk matches the Python golden. Ids and timestamps are not
 * part of the projection. Script ops are advance, inject, time, symbolic,
 * explain, reserve, probe, and reservations. A waiver strips one named
 * field, or expects a separate TypeScript golden; it does not loosen every case.
 */

import {Engine} from "@velocitron/runtime";
import {HandlerRegistry, symbolicOutputs} from "@velocitron/engine";
import {parseNet} from "@velocitron/petrinet";

const DEPOSIT_TYPES = new Set(["DepositViolation", "DepositViolationError"]);

export function unmarkedSources(document) {
  const producers = new Set(
    (document.arcs ?? [])
      .filter((arc) => arc.produce && arc.to?.place)
      .map((arc) => arc.to.place),
  );
  const clocks = new Set(
    (document.transitions ?? [])
      .filter((transition) => transition.timer?.clock)
      .map((transition) => transition.timer.clock),
  );
  const seed = {};
  for (const place of document.places ?? []) {
    if (producers.has(place.name) || clocks.has(place.name) || place.port) continue;
    const accepts = place.accepts ?? [];
    if (accepts.length === 0) continue;
    seed[place.name] = [{type: accepts[0], data: {}}];
  }
  return seed;
}

export function prepareDocument(document, caseFile) {
  const prepared = structuredClone(document);
  if (caseFile.assignMissingHandlers) {
    for (const transition of prepared.transitions ?? []) {
      transition.handler ??= `h:${transition.name}`;
    }
  }
  if (caseFile.seed === "unmarked-sources") {
    if (!prepared.initialMarking || Object.keys(prepared.initialMarking).length === 0) {
      prepared.initialMarking = unmarkedSources(prepared);
    }
  } else if (caseFile.seed && typeof caseFile.seed === "object") {
    prepared.initialMarking = structuredClone(caseFile.seed);
  }
  return prepared;
}

function completed(outputTokens) {
  return {status: "completed", outputTokens, error: null, metadata: {}};
}

function tokensFromJson(places) {
  const outputs = {};
  for (const [place, tokens] of Object.entries(places ?? {})) {
    outputs[place] = tokens.map((token) => ({type: token.type, data: {...(token.data ?? {})}}));
  }
  return outputs;
}

function carry(document, handlerInput) {
  let carried = {};
  for (const tokens of Object.values(handlerInput.inputTokens)) {
    if (tokens.length > 0) {
      carried = {...tokens[0].data};
      break;
    }
  }
  const outputs = {};
  for (const arc of document.arcs ?? []) {
    if (arc.from?.transition !== handlerInput.transitionId || !arc.produce) continue;
    if ("data" in arc.produce || "cel" in arc.produce) continue;
    (outputs[arc.produce.destination] ??= []).push({
      type: arc.produce.type,
      data: {...carried},
    });
  }
  return completed(outputs);
}

function handlerFor(document, rule) {
  const kind = rule?.rule ?? "carry";
  if (kind === "carry") return (input) => carry(document, input);
  if (kind === "empty") return () => completed({});
  if (kind === "outputs") {
    const outputs = tokensFromJson(rule.outputTokens);
    return () => completed(structuredClone(outputs));
  }
  if (kind === "fail") {
    const limit = rule.times;
    let seen = 0;
    return (input) => {
      if (limit !== undefined && seen >= limit) {
        return handlerFor(document, {rule: rule.then ?? "empty"})(input);
      }
      seen += 1;
      return {
        status: "failed",
        outputTokens: {},
        error: {...rule.error},
        metadata: {},
      };
    };
  }
  throw new Error(`unknown handler rule ${JSON.stringify(kind)}`);
}

function buildRegistry(document, caseFile) {
  const registry = new HandlerRegistry();
  const rules = caseFile.handlers ?? {default: {rule: "carry"}};
  const fallback = rules.default ?? {rule: "carry"};
  const byHandler = rules.byHandler ?? {};
  const seen = new Set();
  for (const transition of document.transitions ?? []) {
    const ref = transition.handler;
    if (typeof ref !== "string" || seen.has(ref)) continue;
    seen.add(ref);
    registry.registerTransition(ref, handlerFor(document, byHandler[ref] ?? fallback));
  }
  const guardNames = new Set(
    (document.transitions ?? []).map((transition) => transition.guard).filter((name) => typeof name === "string"),
  );
  const guards = caseFile.guards ?? "all-true";
  if (guards === "all-true") {
    for (const name of [...guardNames].sort()) registry.registerGuard(name, () => true);
  } else {
    for (const [name, answer] of Object.entries(guards)) {
      registry.registerGuard(name, () => Boolean(answer));
    }
  }
  const predicateNames = new Set();
  for (const arc of document.arcs ?? []) {
    const handler = arc.consume?.predicate?.handler;
    if (typeof handler === "string") predicateNames.add(handler);
  }
  const predicates = caseFile.predicates ?? "all-true";
  if (predicates === "all-true") {
    for (const name of [...predicateNames].sort()) registry.registerPredicate(name, () => true);
  } else {
    for (const [name, answer] of Object.entries(predicates)) {
      registry.registerPredicate(name, () => Boolean(answer));
    }
  }
  return registry;
}

function projectTokens(tokens) {
  return (tokens ?? []).map((token) => ({type: token.type, data: token.data ?? {}}));
}

function projectError(error) {
  if (error == null) return null;
  return {type: error.type, message: error.message};
}

function projectEvent(channel, record) {
  if (channel === "injection") {
    return {
      kind: "injection",
      injectionKind: record.kind,
      place: record.place,
      replaced: projectTokens(record.replaced),
      tokens: projectTokens(record.tokens),
    };
  }
  if (channel === "trace") {
    return {
      kind: "trace",
      error: projectError(record.error),
      event: record.event,
      handler: record.handler,
      result: record.result ?? null,
      status: record.status ?? null,
      transition: record.transition,
    };
  }
  return {
    kind: channel,
    error: projectError(record.error),
    metadata: record.metadata ?? {},
    outputs: Object.fromEntries(
      Object.entries(record.outputTokens ?? {}).map(([place, tokens]) => [place, projectTokens(tokens)]),
    ),
    status: record.status,
    transition: record.transition,
  };
}

export function projectMarking(marking) {
  const projected = {};
  for (const [place, tokens] of Object.entries(marking ?? {})) {
    const plain = projectTokens(tokens);
    if (plain.length > 0) projected[place] = plain;
  }
  return projected;
}

function projectRaised(error) {
  const name = DEPOSIT_TYPES.has(error?.name) || DEPOSIT_TYPES.has(error?.constructor?.name)
    ? "DepositViolation"
    : (error?.name || error?.constructor?.name || "Error");
  return {type: name, message: String(error?.message ?? error)};
}

function maxSteps(caseFile, step) {
  if (step.maxSteps !== undefined) return step.maxSteps;
  return caseFile.options?.maxSteps ?? 60;
}

export function walkDocument(document, caseFile) {
  const prepared = prepareDocument(document, caseFile);
  const net = parseNet(prepared);
  const registry = buildRegistry(prepared, caseFile);
  const events = [];
  const journal = {
    recordFiring: (record) => events.push(["firing", record]),
    recordDepositViolation: (record) => events.push(["deposit_violation", record]),
    recordInjection: (record) => events.push(["injection", record]),
  };
  if (caseFile.journal === "trace") {
    journal.recordTrace = (record) => events.push(["trace", record]);
  }
  const options = caseFile.options ?? {};
  const engineOptions = {journal};
  if (options.policy) engineOptions.policy = options.policy;
  if (options.depositViolation) engineOptions.depositViolation = options.depositViolation;
  if (options.maxConsecutiveFailures != null) {
    engineOptions.maxConsecutiveFailures = options.maxConsecutiveFailures;
  }
  const engine = new Engine(registry, engineOptions);
  let marking = net.initialMarking ?? {};
  let raised = null;
  let injectionAttempt = 0;
  const checks = [];
  for (const step of caseFile.script ?? [{op: "advance"}]) {
    const op = step.op ?? "advance";
    try {
      if (op === "advance") {
        marking = engine.advance(net, marking, {maxSteps: maxSteps(caseFile, step)});
      } else if (op === "inject") {
        const token = {type: step.token.type, data: {...(step.token.data ?? {})}};
        const injected = engine.inject(net, marking, step.place, token, {
          attempt: injectionAttempt,
          replace: Boolean(step.replace),
        });
        marking = injected.marking;
        injectionAttempt += 1;
      } else if (op === "time") {
        const token = {type: step.token.type, data: {...(step.token.data ?? {})}};
        marking = engine.advance(net, marking, {
          time: {place: step.place, token},
          attempt: injectionAttempt,
          maxSteps: maxSteps(caseFile, step),
        });
        injectionAttempt += 1;
      } else if (op === "symbolic" || op === "explain" || op === "reserve" || op === "probe" || op === "reservations") {
        const observed = observe(engine, net, marking, step, injectionAttempt, maxSteps(caseFile, step));
        if (observed.marking !== undefined) marking = observed.marking;
        if (observed.attempt !== undefined) injectionAttempt = observed.attempt;
        if (observed.check !== undefined) checks.push(observed.check);
      } else {
        throw new Error(`unknown script op ${JSON.stringify(op)}`);
      }
    } catch (error) {
      raised = projectRaised(error);
      break;
    }
  }
  const walk = {
    events: events.map(([channel, record]) => projectEvent(channel, record)),
    final: projectMarking(marking),
    raised,
  };
  if (checks.length > 0) walk.checks = checks;
  return walk;
}

function stable(value) {
  if (Array.isArray(value)) return value.map((item) => stable(item));
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = stable(value[key]);
    return sorted;
  }
  return value;
}

function sameProjected(left, right) {
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}

function projectBinding(binding) {
  if (binding == null) return null;
  const projected = {};
  for (const [place, tokens] of Object.entries(binding)) {
    const plain = projectTokens(tokens);
    if (plain.length > 0) projected[place] = plain;
  }
  return projected;
}

function chooseFrom(step) {
  const choose = step.choose;
  if (choose === undefined) return undefined;
  const place = choose.place;
  const wanted = choose.data ?? {};
  return (binding) => {
    const token = binding[place]?.[0];
    if (token === undefined) return false;
    const data = token.data ?? {};
    const keys = Object.keys(wanted);
    return keys.length === Object.keys(data).length
      && keys.every((key) => data[key] === wanted[key]);
  };
}

function observe(engine, net, marking, step, injectionAttempt, limit) {
  const op = step.op;
  if (op === "symbolic") {
    const options = {maxSteps: limit, outputs: symbolicOutputs};
    if (step.time !== undefined) {
      options.time = {
        place: step.time.place,
        token: {type: step.time.token.type, data: {...(step.time.token.data ?? {})}},
      };
      options.attempt = injectionAttempt;
    }
    const outcome = engine.advance(net, marking, options);
    return {
      marking: outcome.marking,
      attempt: step.time === undefined ? injectionAttempt : injectionAttempt + 1,
    };
  }
  if (op === "explain") {
    const explanation = engine.explainEnablement(net, marking, step.transition, {
      attempt: step.attempt ?? 0,
    });
    return {
      check: {
        binding: projectBinding(explanation.binding),
        enabled: explanation.enabled,
        kind: "explain",
        reasons: explanation.reasons.map((item) => ({
          arc: item.arc,
          binding: projectBinding(item.binding),
          details: [...item.details],
          gate: item.gate,
          message: item.message,
          place: item.place,
          tokens: projectTokens(item.tokens),
        })),
        transition: explanation.transition,
        viable: explanation.viable.map((binding) => projectBinding(binding)),
      },
    };
  }
  if (op === "probe") {
    const binding = engine.probeBinding(net, marking, step.transition, {attempt: step.attempt});
    return {
      check: {
        attempt: step.attempt,
        binding: projectBinding(binding),
        kind: "probe",
        transition: step.transition,
      },
    };
  }
  if (op === "reserve") {
    const before = projectMarking(marking);
    const reservation = engine.reserve(net, marking, step.transition, {
      attempt: step.attempt ?? 0,
      choose: chooseFrom(step),
    });
    if (reservation === null) {
      return {
        check: {
          consumed: null,
          kind: "reserve",
          reserved: null,
          restored: true,
          transition: step.transition,
        },
      };
    }
    const restored = projectMarking(engine.unreserve(marking, reservation));
    return {
      check: {
        consumed: projectBinding(reservation.consumedTokens),
        kind: "reserve",
        reserved: projectMarking(reservation.reservedMarking),
        restored: sameProjected(restored, before),
        transition: step.transition,
      },
    };
  }
  if (op === "reservations") {
    const found = engine.reservations(net, marking, {attempt: step.attempt ?? 0});
    return {
      check: {
        kind: "reservations",
        transitions: Object.entries(found).map(([name, items]) => ({
          consumed: items.map((item) => projectBinding(item.consumedTokens)),
          transition: name,
        })),
      },
    };
  }
  throw new Error(`unknown script op ${JSON.stringify(op)}`);
}

export function stripMetadata(walk, key) {
  const projected = structuredClone(walk);
  for (const event of projected.events) {
    if (event.metadata && key in event.metadata) delete event.metadata[key];
  }
  return projected;
}

export function hasMetadata(walk, key) {
  return walk.events.some((event) => event.metadata && key in event.metadata);
}
