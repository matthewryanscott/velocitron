import type {Net} from "@velocitron/engine";
import {bindEngine} from "@velocitron/netbase";
import * as checkout from "./golden/loan_checkout.net.js";
import * as routes from "./golden/leaf_routes.net.js";
import * as small from "./golden/small_guarded.net.js";

const handlers = small.defineHandlers({
  fire: {go: ({gate_in}) => ({out: gate_in.slice(0, 1)})},
  guard: {go: ({gate_in}) => gate_in[0].data.allowed === true},
  predicate: {skip_done: (token) => token.data.done === false},
});

// given: valid handlers and predeclared maps with mistakes at each level
const {guard, predicate} = handlers;
const fireWithExtra = {...handlers.fire, typo: handlers.fire.go};
const predicateWithExtra = {...predicate, skipDone: predicate.skip_done};
const handlersWithExtra = {...handlers, guards: guard};

// when: a client defines handlers for the generated interface
// then: required sections and exact keys are checked, including for named variables
// @ts-expect-error -- The predicate section is required.
small.defineHandlers({fire: handlers.fire, guard});
// @ts-expect-error -- A fire handler uses the DSL transition name, not the handler ref.
small.defineHandlers({fire: {"go@small": handlers.fire.go}, guard, predicate});
// @ts-expect-error -- The fire map has one extra key.
small.defineHandlers({...handlers, fire: fireWithExtra});
// @ts-expect-error -- The predicate map has one extra key.
small.defineHandlers({...handlers, predicate: predicateWithExtra});
// @ts-expect-error -- The handler object has one extra section.
small.defineHandlers(handlersWithExtra);
// @ts-expect-error -- Fire handlers must return outputs synchronously.
small.defineHandlers({...handlers, fire: {go: async (input: small.GoIn) => handlers.fire.go(input)}});
// @ts-expect-error -- Guards must return a boolean.
small.defineHandlers({...handlers, guard: {go: () => "true"}});
// @ts-expect-error -- Predicates must return a boolean synchronously.
small.defineHandlers({...handlers, predicate: {skip_done: async () => true}});

// given: checkout output types and a guarded transition with read and inhibit arcs
const checkoutFire: checkout.Handlers["fire"] = {
  borrow: () => ({loan_ended: []}),
  stamp_due: () => ({}),
  notify: () => ({due: []}),
};

// when: a client supplies an empty optional section or uses the read tokens
checkout.defineHandlers({fire: checkoutFire, guard: {}});
routes.defineHandlers({
  fire: {route: ({stamped}) => ({fast: stamped, slow: []})},
  guard: {stamp: ({flag}) => flag[0].data.allow === true},
});

// then: an empty section cannot contain a handler, and the inhibit place cannot bind
// @ts-expect-error -- Checkout has no guards.
checkout.defineHandlers({fire: checkoutFire, guard: {notify: () => true}});
// @ts-expect-error -- An empty section is a map, not a callback.
checkout.defineHandlers({fire: checkoutFire, guard: () => true});
// @ts-expect-error -- Inhibit arcs do not supply handler inputs.
const inhibited = (input: routes.StampIn) => input.paused;
// @ts-expect-error -- Notify must return the due place even when its token list is empty.
const noDue: checkout.NotifyOut = {};
// @ts-expect-error -- A hold place cannot receive a stamp token.
const wrongColor: checkout.NotifyOut = {due: [{type: "stamp", data: {}}]};
// @ts-expect-error -- The unused route needs an explicit empty array.
const missingRoute: routes.RouteOut = {fast: []};

export function checkBinding(net: Net) {
  // given: a generated contract and its well-typed handlers
  bindEngine(small.contract, net, {handlers});

  // when: a client bypasses defineHandlers
  // then: the contract's own handler type still applies
  // @ts-expect-error -- The generated contract requires handlers.
  bindEngine(small.contract, net);
  // @ts-expect-error -- An invalid fire handler does not satisfy the generated contract.
  bindEngine(small.contract, net, {handlers: {...handlers, fire: {go: () => ({})}}});
}

export function checkUnionKeys(
  net: Net,
  fire: (typeof handlers.fire & {readonly retry: () => void})
    | (typeof handlers.fire & {readonly debug: () => void}),
) {
  // @ts-expect-error -- Both valid-looking union members have an extra key.
  small.defineHandlers({...handlers, fire});
  // @ts-expect-error -- Binding also rejects extra keys across all union members.
  bindEngine(small.contract, net, {handlers: {...handlers, fire}});
}
