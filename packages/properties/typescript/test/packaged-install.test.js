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
  ["@velocitron/properties", packageRoot],
  ["@velocitron/cel", resolve(repoPackages, "cel/typescript")],
];

const checkSource = `
import {createRequire} from "node:module";
import {AtMostN, checkMarking, checkReplay} from "@velocitron/properties";

const require = createRequire(import.meta.url);
for (const name of ["@velocitron/core", "@velocitron/engine", "@velocitron/journal"]) {
  try {
    require.resolve(name);
    throw new Error("unexpected dependency " + name);
  } catch (error) {
    if (String(error && error.message).startsWith("unexpected dependency")) throw error;
  }
}

const net = {
  name: "box",
  places: [{name: "shelf", accepts: ["job"], capacityPerColorKey: {key: "id", max: 1}}],
  transitions: [],
  arcs: [],
};
const adapter = {compile: (source) => source, evaluate: () => false};
const report = checkMarking(net, {
  shelf: [{type: "job", data: {id: "a"}}, {type: "job", data: {id: "a"}}],
}, [new AtMostN({place: "bin", max: 1})], {celAdapter: adapter});
if (report.ok || report.violations[0].kind !== "at-most-n" || report.violations[0].place !== "shelf") {
  throw new Error("marking");
}
const replay = checkReplay(net, {}, [{
  injectionId: "in-1",
  place: "shelf",
  kind: "inject",
  tokens: [{type: "job", data: {id: "a"}}],
}], [], {celAdapter: adapter});
if (!replay.ok) throw new Error("replay");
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

test("an npm pack install checks a marking without the engine or the umbrella", () => {
  // given: packed tarballs of this package and the CEL adapter it calls
  const dir = mkdtempSync(join(tmpdir(), "velocitron-properties-"));
  const packed = Object.fromEntries(siblings.map(([name, directory]) => [name, pack(directory, dir)]));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "velocitron-properties-consumer",
      private: true,
      type: "module",
      dependencies: Object.fromEntries(Object.entries(packed).map(([name, tarball]) => [name, `file:${tarball}`])),
    }),
  );
  execFileSync("npm", ["install", "--ignore-scripts"], {cwd: dir, stdio: "pipe"});
  writeFileSync(join(dir, "check.js"), checkSource);
  // when: a fresh process imports the installed package and checks a marking
  const output = execFileSync("node", ["check.js"], {cwd: dir, encoding: "utf8"});
  // then: the checker runs and does not see the engine, the journal, or the umbrella
  assert.equal(output.trim(), "ok");
});
