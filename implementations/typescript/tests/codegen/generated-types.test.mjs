import {spawnSync} from "node:child_process";
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";

const workspace = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("@velocitron/cli/package.json")), "dist", "bin.js");
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
const libraryHolds = new URL("../../../python/tests/fixtures/codegen/library_holds/", import.meta.url);

function run(script, args, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], {cwd, encoding: "utf8"});
  if (result.error) throw result.error;
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
}

function stage(onTestFinished) {
  const cwd = mkdtempSync(join(workspace, ".generated-types-"));
  onTestFinished(() => rmSync(cwd, {recursive: true, force: true}));
  return cwd;
}

function generate(cwd, ...args) {
  run(cli, ["codegen", ...args], cwd);
}

function compile(cwd, consumer) {
  writeFileSync(join(cwd, "consumer.ts"), consumer);
  const config = join(cwd, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: "../tsconfig.json",
    compilerOptions: {allowImportingTsExtensions: true},
    include: ["consumer.ts"],
  }));
  run(tsc, ["-p", config], workspace);
}

describe("types of generated modules", () => {
  it("keeps the selected actor's fire, guard, and predicate keys only", ({onTestFinished}) => {
    // given: one transition uses the net actor and another names a different actor
    const cwd = stage(onTestFinished);
    copyFileSync(new URL("./fixtures/actor_split.petrinet", import.meta.url), join(cwd, "actor_split.petrinet"));

    // when: the CLI emits contracts with and without an actor filter
    generate(cwd, "actor_split.petrinet", "--out", "all.net.ts");
    generate(cwd, "actor_split.petrinet", "--actor", "Desk", "--out", "desk.net.ts");

    // then: TypeScript accepts the desk handlers and rejects each excluded key
    compile(cwd, `
import type * as all from "./all.net.js";
import * as desk from "./desk.net.js";

declare const unfiltered: all.Handlers;
const handlers = desk.defineHandlers({
  fire: {dispatch: ({desk_queue}) => ({dispatched: desk_queue})},
  guard: {dispatch: ({desk_queue}) => desk_queue[0].data.ready === true},
  predicate: {desk_ready: (token) => token.type === "task"},
});

const withCollect = {...handlers.fire, collect: unfiltered.fire.collect};
const withCollectGuard = {...handlers.guard, collect: unfiltered.guard.collect};
const withPatronPredicate = {...handlers.predicate, patron_ready: unfiltered.predicate.patron_ready};

// @ts-expect-error -- Collect belongs to the Patron actor.
desk.defineHandlers({...handlers, fire: withCollect});
// @ts-expect-error -- The desk contract does not ask for the collect guard.
desk.defineHandlers({...handlers, guard: withCollectGuard});
// @ts-expect-error -- Only the excluded transition uses this predicate.
desk.defineHandlers({...handlers, predicate: withPatronPredicate});
`);
  });

  it("keeps checkout handlers that survive the refinement", ({onTestFinished}) => {
    // given: the library composition replaces checkout.borrow with the partner loan
    const cwd = stage(onTestFinished);
    cpSync(libraryHolds, join(cwd, "library"), {recursive: true});
    mkdirSync(join(cwd, "out"));

    // when: the CLI writes the root module apart from the generated member modules
    generate(cwd, "library/library-holds.petrinet", "--out", "out/library.ts");

    // then: TypeScript accepts local checkout inputs and outputs, but not borrow
    compile(cwd, `
import type {Net} from "@velocitron/engine";
import {bindCompositionEngine, bindCompositionRuntime} from "@velocitron/netbase";
import type {RuntimeCompositionHandlers} from "@velocitron/netbase";
import type * as checkout from "./library/desk/loan_checkout.net.js";
import * as library from "./out/library.js";

declare const otherMembers: Omit<library.Handlers, "lifecycle.checkout">;
declare const borrow: checkout.Handlers["fire"]["borrow"];

const handlers = library.defineHandlers({
  ...otherMembers,
  "lifecycle.checkout": {
    fire: {
      stamp_due: () => ({}),
      notify: ({loan_ended}) => ({due: [{type: "hold", data: {result: loan_ended[0].data}}]}),
    },
  },
});
const checkoutFire = handlers["lifecycle.checkout"].fire;
const withBorrow = {...handlers, "lifecycle.checkout": {fire: {...checkoutFire, borrow}}};

type CheckoutFire = library.Handlers["lifecycle.checkout"]["fire"];
type AssertAbsent<T extends never> = T;
type BorrowIsAbsent = AssertAbsent<Extract<"borrow", keyof CheckoutFire>>;

// @ts-expect-error -- The root composition replaces checkout.borrow.
library.defineHandlers(withBorrow);
// @ts-expect-error -- Notify returns holds, not stamps.
const wrongColor: ReturnType<CheckoutFire["notify"]> = {due: [{type: "stamp", data: {}}]};

export function checkBinding(net: Net) {
  bindCompositionEngine(library.contract, net, {handlers});
  // @ts-expect-error -- Binding directly does not restore checkout.borrow.
  bindCompositionEngine(library.contract, net, {handlers: withBorrow});

  const runtimeHandlers: RuntimeCompositionHandlers<library.Handlers> = {
    ...handlers,
    "lifecycle.checkout": {
      fire: {...checkoutFire, notify: async (input) => checkoutFire.notify(input)},
    },
  };
  bindCompositionRuntime(library.contract, net, {
    defaultLane: "desk",
    handlers: runtimeHandlers,
    specs: {"lifecycle.checkout": {notify: {lane: "notices"}}},
  });
}
`);
  });
});
