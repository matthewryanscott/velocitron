import {expect, it} from "vitest";
import {bindEngine, type Contract} from "@velocitron/netbase";
import {compilePetrinetText, parseNet} from "@velocitron/petrinet";
import source from "../../../python/tests/fixtures/codegen/small_guarded.petrinet?raw";
import {contract, defineHandlers, SOURCE} from "./golden/small_guarded.net.js";

type Effect<Result> = {runSync(): Result};
type EffectHandlers<C> = C extends Contract<infer H> ? {
  [Section in keyof H]: {
    [Key in keyof H[Section]]: H[Section][Key] extends (...args: infer Args) => infer Result
      ? (...args: Args) => Effect<Result>
      : never;
  };
} : never;

function runSync<Args extends unknown[], Result>(handler: (...args: Args) => Effect<Result>) {
  return (...args: Args): Result => handler(...args).runSync();
}

it("lets an external adapter derive effect handlers and run them at the synchronous boundary", () => {
  // given: app-level effect handlers typed from a generated contract
  const net = parseNet(compilePetrinetText(source, SOURCE).document);
  const effects = {
    fire: {go: ({gate_in}) => ({runSync: () => ({out: gate_in.slice(0, 1)})})},
    guard: {go: ({gate_in}) => ({runSync: () => gate_in[0].data.allowed === true})},
    predicate: {skip_done: (token) => ({runSync: () => token.data.done === false})},
  } satisfies EffectHandlers<typeof contract>;
  const token = {type: "task", data: {allowed: true, done: false}};
  const flag = {type: "task", data: {done: false}};

  // when: the app runs the effects through its adapter and fires the bound net
  const bound = bindEngine(contract, net, {handlers: defineHandlers({
    fire: {go: runSync(effects.fire.go)},
    guard: {go: runSync(effects.guard.go)},
    predicate: {skip_done: runSync(effects.predicate.skip_done)},
  })});
  const marking = {gate_in: [token, flag]};
  const enabled = bound.enabledTransitions(marking);
  const result = bound.fire(marking, "go", {attempt: 1, strict: true});

  // then: the adapted handler deposits the permitted token through the normal engine
  expect(enabled).toEqual(["go"]);
  expect(result.marking.out).toEqual([token]);
});
