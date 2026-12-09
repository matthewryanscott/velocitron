/**
 * The net's canonical document and the sha256 registration checks.
 *
 * `netDocument`, `canonicalNetJson`, and `netSha256` match Python
 * `net_document`, `canonical_net_json`, and `net_sha256`.
 * `@velocitron/netbase` re-exports them. `generateModule` and
 * `generateComposition` raise `CodegenUnavailableError`. TypeScript
 * codegen is planned in #51
 * (https://github.com/matthewryanscott/velocitron/issues/51).
 *
 * `renderCanonicalJson` is the viz package's RFC 8785 renderer. This
 * module does not import `@velocitron/core`.
 */

import type {
  Arc,
  ConsumeArc,
  Marking,
  Net,
  Place,
  Predicate,
  ProduceArc,
  ProofFacts,
  ReadonlyJsonObject,
  Transition,
} from "@velocitron/engine";
import {renderCanonicalJson} from "@velocitron/viz";

import {sha256Hex} from "./sha256.js";

type JsonDocument = {[key: string]: unknown};

export function netDocument(net: Net): JsonDocument {
  const document: JsonDocument = {name: net.name};
  if (net.description !== undefined) document.description = net.description;
  if (net.annotations !== undefined) document.annotations = {...net.annotations};
  if (net.domains !== undefined) {
    document.domains = Object.fromEntries(
      Object.entries(net.domains).map(([key, values]) => [key, [...values]]),
    );
  }
  if (net.proofs !== undefined) document.proofs = proofsDocument(net.proofs);
  if (net.initialMarking !== undefined) {
    document.initialMarking = markingDocument(net.initialMarking);
  }
  document.places = net.places.map(placeDocument);
  document.transitions = net.transitions.map(transitionDocument);
  document.arcs = net.arcs.map(arcDocument);
  return document;
}

function placeDocument(place: Place): JsonDocument {
  const document: JsonDocument = {name: place.name, accepts: [...place.accepts]};
  if (place.port !== undefined) {
    document.port = {direction: place.port.direction, type: place.port.type};
  }
  if (place.description !== undefined) document.description = place.description;
  if (place.annotations !== undefined) document.annotations = {...place.annotations};
  if (place.capacityPerColorKey !== undefined) {
    document.capacityPerColorKey = {
      key: capacityKey(place.capacityPerColorKey.key),
      max: place.capacityPerColorKey.max,
    };
  }
  return document;
}

/** A one-field key is a string, the same shape Python emits for a one-tuple. */
function capacityKey(key: string | readonly string[]): string | string[] {
  if (typeof key === "string") return key;
  if (key.length === 1) return key[0]!;
  return [...key];
}

function transitionDocument(transition: Transition): JsonDocument {
  const document: JsonDocument = {name: transition.name};
  if (transition.handler !== undefined) document.handler = transition.handler;
  if (transition.guard !== undefined) document.guard = transition.guard;
  if (transition.priority !== undefined) document.priority = transition.priority;
  if (transition.description !== undefined) document.description = transition.description;
  if (transition.annotations !== undefined) {
    document.annotations = {...transition.annotations};
  }
  if (transition.bindingNames !== undefined) {
    document.bindingNames = {...transition.bindingNames};
  }
  if (transition.timer !== undefined) {
    const timer: JsonDocument = {
      clock: transition.timer.clock,
      cel: transition.timer.cel,
    };
    if (transition.timer.bind !== undefined) timer.bind = {...transition.timer.bind};
    if (transition.timer.maturity !== undefined) timer.maturity = transition.timer.maturity;
    document.timer = timer;
  }
  return document;
}

function arcDocument(arc: Arc): JsonDocument {
  if (arc.consume !== undefined) return consumeDocument(arc);
  if (arc.produce !== undefined) return produceDocument(arc);
  throw new Error(`arc with no inscription: ${JSON.stringify(arc)}`);
}

function consumeDocument(arc: ConsumeArc): JsonDocument {
  const consume = arc.consume;
  const pattern: JsonDocument = {};
  if (consume.mode !== "consume") pattern.mode = consume.mode;
  if (consume.weight !== 1) pattern.weight = consume.weight;
  pattern.type = consume.type;
  if (consume.predicate !== undefined) pattern.predicate = predicateDocument(consume.predicate);
  if (consume.correlate !== undefined) pattern.correlate = {cel: consume.correlate.cel};
  const document: JsonDocument = {
    from: {place: arc.from.place},
    to: {transition: arc.to.transition},
    consume: pattern,
  };
  return withNotes(document, arc);
}

function produceDocument(arc: ProduceArc): JsonDocument {
  const produce = arc.produce;
  const produced: JsonDocument = {type: produce.type};
  if (produce.data !== undefined) produced.data = {...produce.data};
  if (produce.cel !== undefined) produced.cel = produce.cel;
  produced.destination = produce.destination;
  const document: JsonDocument = {
    from: {transition: arc.from.transition},
    to: {place: arc.to.place},
    produce: produced,
  };
  return withNotes(document, arc);
}

function predicateDocument(predicate: Predicate): JsonDocument {
  if ("cel" in predicate && typeof predicate.cel === "string") return {cel: predicate.cel};
  return {handler: predicate.handler};
}

function withNotes(
  document: JsonDocument,
  element: {readonly description?: string; readonly annotations?: ReadonlyJsonObject},
): JsonDocument {
  if (element.description !== undefined) document.description = element.description;
  if (element.annotations !== undefined) document.annotations = {...element.annotations};
  return document;
}

function proofsDocument(proofs: ProofFacts): JsonDocument {
  const document: JsonDocument = {};
  if (proofs.final !== undefined) {
    document.final = proofs.final.map((entry) => {
      if (typeof entry === "string") return entry;
      // A one-place final marking is a string, matching Python.
      return entry.length === 1 ? entry[0]! : [...entry];
    });
  }
  if (proofs.invariants !== undefined) {
    document.invariants = proofs.invariants.map((invariant) => {
      const fact: JsonDocument = {weights: {...invariant.weights}};
      if (invariant.constant !== undefined) fact.constant = invariant.constant;
      if (invariant.name !== undefined) fact.name = invariant.name;
      return fact;
    });
  }
  return document;
}

function markingDocument(marking: Marking): JsonDocument {
  const document: JsonDocument = {};
  for (const [place, tokens] of Object.entries(marking)) {
    document[place] = tokens.map((token) => ({
      type: token.type,
      data: {...token.data},
    }));
  }
  return document;
}

export function canonicalNetJson(net: Net): string {
  return `${renderCanonicalJson(netDocument(net) as Parameters<typeof renderCanonicalJson>[0], 2)}\n`;
}

export function netSha256(net: Net): string {
  return sha256Hex(new TextEncoder().encode(canonicalNetJson(net)));
}
