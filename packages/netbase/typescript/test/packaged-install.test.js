import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../../..");

const checkSource = `
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {
  bindEngine, bindRuntime, HashMismatch, SYNTH_HANDLER, VelocitronNet, netSha256, type Contract,
} from "@velocitron/netbase";
import {Runtime, type Net, type RuntimeContext} from "@velocitron/runtime";

const require = createRequire(import.meta.url);
assert.throws(() => require.resolve("@velocitron/core"), {code: "MODULE_NOT_FOUND"});
assert.equal(SYNTH_HANDLER, "velocitron:synth:");

const source: Net = {
  name: "move",
  places: ["src", "mid", "out"].map((name) => ({name, accepts: ["job"]})),
  transitions: [{name: "move"}, {name: "finish", handler: "finish"}],
  arcs: [
    {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
    {from: {transition: "move"}, to: {place: "mid"}, produce: {type: "job", destination: "mid", cel: '{"id": binding.src[0].id + 1}'}},
    {from: {place: "mid"}, to: {transition: "finish"}, consume: {type: "job", mode: "consume", weight: 1}},
    {from: {transition: "finish"}, to: {place: "out"}, produce: {type: "job", destination: "out"}},
  ],
};
const digest = netSha256(source);
assert.match(digest, /^[0-9a-f]{64}$/);

type Job = {readonly type: "job"; readonly data: {readonly id: number}};
type FinishInput = {readonly mid: readonly Job[]};
type FinishOutput = {readonly out: readonly Job[]};
type Handlers = {readonly fire: {readonly finish: (input: FinishInput) => FinishOutput}};
const contract: Contract<Handlers> = {
  sourceSha256: digest, fireRefs: {finish: "finish"}, guardRefs: {}, predicateRefs: {},
  handlerlessTransitions: ["move"],
};
function finish({mid}: FinishInput): FinishOutput {
  return {out: [{type: "job", data: {id: mid[0].data.id + 1}}]};
}

const marking = {src: [{type: "job", data: {id: 1}}]};
const engine = bindEngine(contract, source, {handlers: {fire: {finish}}});
const fired = engine.fire(marking, "move", {attempt: 0});
assert.equal(fired.marking.mid[0].data.id, 2);

const runtime = new Runtime({
  ...bindRuntime(contract, source, {
    defaultLane: "main",
    handlers: {fire: {finish: async (input, ctx: RuntimeContext) => {
      ctx.signal.throwIfAborted();
      return finish(input);
    }}},
  }),
  marking,
  lanes: {main: 1},
});
try {
  await runtime.start();
  await runtime.waitIdle();
  assert.equal(runtime.marking.out?.[0]?.data.id, 3);
} finally {
  await runtime.stop();
}
const mismatch = new HashMismatch("regenerate");
assert.equal(mismatch.name, "HashMismatch");
assert.equal(mismatch.message, "regenerate");
assert.throws(() => new VelocitronNet(), {name: "NetbaseUnavailableError"});
console.log("ok");
`;

function typescriptCompiler(directory) {
  const candidates = [
    join(directory, "node_modules", ".bin", "tsc"),
    join(repoRoot, "node_modules", ".bin", "tsc"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) throw new Error("tsc is not installed");
  return found;
}

function copyPackage(directory, stageRoot) {
  const stage = join(stageRoot, relative(repoRoot, directory));
  mkdirSync(dirname(stage), {recursive: true});
  cpSync(directory, stage, {
    recursive: true,
    filter(source) {
      const parts = relative(directory, source).split(sep);
      return !parts.includes("node_modules") && !parts.includes("dist");
    },
  });
  return stage;
}

function prepareAndPack(stage, original, destination) {
  const modules = join(stage, "node_modules");
  mkdirSync(modules);
  for (const dependency of ["typescript", "@types", "@marcbachmann"]) {
    symlinkSync(join(original, "node_modules", dependency), join(modules, dependency), "dir");
  }
  execFileSync(process.execPath, ["prepare.mjs"], {
    cwd: stage,
    env: {...process.env, VELOCITRON_GIT_INSTALL: "1"},
    stdio: "pipe",
  });
  const before = new Set(readdirSync(destination));
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destination], {
    cwd: stage,
    stdio: "pipe",
  });
  const tarball = readdirSync(destination).find((name) => name.endsWith(".tgz") && !before.has(name));
  if (tarball === undefined) throw new Error(`npm pack produced no tarball in ${stage}`);
  return join(destination, tarball);
}

test("separate packed git installs typecheck and fire in Engine and Runtime without an umbrella package", (t) => {
  // given: each packed package has its own vendor declarations
  const stageRoot = mkdtempSync(join(tmpdir(), "velocitron-netbase-git-install-"));
  t.after(() => rmSync(stageRoot, {recursive: true, force: true}));
  cpSync(join(repoRoot, "tsconfig.base.json"), join(stageRoot, "tsconfig.base.json"));
  mkdirSync(join(stageRoot, "tools"));
  for (const name of ["prepare-git-package.mjs", "build-typescript-package.mjs"]) {
    cpSync(join(repoRoot, "tools", name), join(stageRoot, "tools", name));
  }
  for (const name of ["cel", "codegen", "engine", "merge", "viz"]) {
    copyPackage(join(repoRoot, "packages", name, "typescript"), stageRoot);
  }
  const runtimeRoot = join(repoRoot, "packages", "runtime", "typescript");
  const netbase = copyPackage(packageRoot, stageRoot);
  const runtime = copyPackage(runtimeRoot, stageRoot);
  const consumer = join(stageRoot, "consumer");
  mkdirSync(consumer);
  const dependencies = {
    "@velocitron/netbase": `file:${prepareAndPack(netbase, packageRoot, consumer)}`,
    "@velocitron/runtime": `file:${prepareAndPack(runtime, runtimeRoot, consumer)}`,
  };
  writeFileSync(join(consumer, "package.json"), JSON.stringify({private: true, type: "module", dependencies}));
  execFileSync("npm", ["install", "--ignore-scripts"], {cwd: consumer, stdio: "pipe"});
  symlinkSync(join(packageRoot, "node_modules", "@types"), join(consumer, "node_modules", "@types"), "dir");
  writeFileSync(join(consumer, "check.ts"), checkSource);

  // when: the consumer compiles and runs the same TypeScript program
  execFileSync(typescriptCompiler(packageRoot), [
    "--strict", "--skipLibCheck", "--module", "NodeNext", "--target", "ES2022", "--types", "node",
    "--noEmitOnError", "check.ts",
  ], {cwd: consumer, encoding: "utf8", stdio: "pipe"});
  const output = execFileSync(process.execPath, ["check.js"], {cwd: consumer, encoding: "utf8"});

  // then: the independently installed packages fire and deposit the job
  assert.equal(output.trim(), "ok");
});
