import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, relative, resolve, sep} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../../..");
const repoPackages = resolve(packageRoot, "../..");

const siblings = [
  ["@velocitron/replay", packageRoot],
  ["@velocitron/cel", resolve(repoPackages, "cel/typescript")],
  ["@velocitron/engine", resolve(repoPackages, "engine/typescript")],
  ["@velocitron/netbase", resolve(repoPackages, "netbase/typescript")],
  ["@velocitron/codegen", resolve(repoPackages, "codegen/typescript")],
  ["@velocitron/viz", resolve(repoPackages, "viz/typescript")],
  ["@velocitron/petrinet", resolve(repoPackages, "petrinet/typescript")],
  ["@velocitron/dsl", resolve(repoPackages, "dsl/typescript")],
  ["@velocitron/merge", resolve(repoPackages, "merge/typescript")],
];

const checkSource = `
import {createRequire} from "node:module";
import {HandlerRegistry} from "@velocitron/engine";
import {ReplayBase, ReplayCursor, replayRun} from "@velocitron/replay";

const require = createRequire(import.meta.url);
try {
  require.resolve("@velocitron/core");
  throw new Error("unexpected dependency @velocitron/core");
} catch (error) {
  if (String(error && error.message).startsWith("unexpected dependency")) throw error;
}

const net = {
  name: "move",
  places: [
    {name: "src", accepts: ["job"]},
    {name: "dst", accepts: ["job"]},
  ],
  transitions: [{name: "move", handler: "move"}],
  arcs: [
    {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
    {from: {transition: "move"}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
  ],
};
const cursor = new ReplayCursor([{
  firingId: "move/move/0",
  status: "completed",
  attempt: 0,
  sequence: 0,
  outputTokens: {dst: [{type: "job", data: {done: true}}]},
}]);
const result = replayRun(net, new ReplayBase(cursor), new HandlerRegistry(), cursor, {
  marking: {src: [{type: "job", data: {n: 1}}]},
  celAdapter: {compile: (source) => source, evaluate: () => false},
});
if (result.steps !== 1 || result.netMatches !== null) throw new Error("replay");
if (result.finalMarking.dst[0].data.done !== true) throw new Error("marking");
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

function pack(directory, destination) {
  const stageRoot = mkdtempSync(join(tmpdir(), "velocitron-stage-"));
  const stage = join(stageRoot, relative(repoRoot, directory));
  mkdirSync(dirname(stage), {recursive: true});
  cpSync(directory, stage, {
    recursive: true,
    filter(source) {
      const parts = relative(directory, source).split(sep);
      return !parts.includes("node_modules") && !parts.includes("dist");
    },
  });
  cpSync(join(repoRoot, "tsconfig.base.json"), join(stageRoot, "tsconfig.base.json"));
  const repoModules = join(repoRoot, "node_modules");
  if (existsSync(repoModules)) symlinkSync(repoModules, join(stageRoot, "node_modules"));
  const modules = join(directory, "node_modules");
  if (existsSync(modules)) symlinkSync(modules, join(stage, "node_modules"));
  execFileSync(typescriptCompiler(directory), ["-p", "tsconfig.build.json"], {
    cwd: stage,
    stdio: "pipe",
  });
  const before = new Set(readdirSync(destination));
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destination], {
    cwd: stage,
    stdio: "pipe",
  });
  const tarball = readdirSync(destination).find((name) => name.endsWith(".tgz") && !before.has(name));
  if (tarball === undefined) throw new Error(`npm pack produced no tarball in ${directory}`);
  return join(destination, tarball);
}

test("an npm pack install replays a tape without the umbrella", () => {
  // given: packed tarballs of this package and the packages the driver calls
  const dir = mkdtempSync(join(tmpdir(), "velocitron-replay-"));
  const packed = Object.fromEntries(siblings.map(([name, directory]) => [name, pack(directory, dir)]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "velocitron-replay-consumer",
    private: true,
    type: "module",
    dependencies: Object.fromEntries(
      Object.entries(packed).map(([name, tarball]) => [name, `file:${tarball}`]),
    ),
  }));
  execFileSync("npm", ["install", "--ignore-scripts"], {cwd: dir, stdio: "pipe"});
  writeFileSync(join(dir, "check.js"), checkSource);
  // when: a fresh process imports the installed package and replays one step
  const output = execFileSync("node", ["check.js"], {cwd: dir, encoding: "utf8"});
  // then: the replay finishes and does not see the umbrella
  assert.equal(output.trim(), "ok");
});
