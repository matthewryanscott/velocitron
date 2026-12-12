import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../../..");
const celRoot = resolve(packageRoot, "../../cel/typescript");
const codegenRoot = resolve(packageRoot, "../../codegen/typescript");
const engineRoot = resolve(packageRoot, "../../engine/typescript");
const vizRoot = resolve(packageRoot, "../../viz/typescript");

const checkSource = `
import { createRequire } from "node:module";
import {bindEngine, HashMismatch, SYNTH_HANDLER, VelocitronNet, netSha256} from "@velocitron/netbase";

const require = createRequire(import.meta.url);
for (const name of ["@velocitron/core", "@velocitron/runtime"]) {
  try {
    require.resolve(name);
    throw new Error("unexpected dependency " + name);
  } catch (error) {
    if (String(error && error.message).startsWith("unexpected dependency")) throw error;
  }
}
if (SYNTH_HANDLER !== "velocitron:synth:") throw new Error("prefix");
const source = {
  name: "move",
  places: [{name: "src", accepts: ["job"]}],
  transitions: [{name: "move"}],
  arcs: [
    {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
    {from: {transition: "move"}, to: {place: "src"}, produce: {type: "job", destination: "src", cel: '{"id": binding.src[0].id + 1}'}},
  ],
};
const digest = netSha256(source);
if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("digest");
const bound = bindEngine({
  sourceSha256: digest, fireRefs: {}, guardRefs: {}, predicateRefs: {}, handlerlessTransitions: ["move"],
}, source);
const fired = bound.fire({src: [{type: "job", data: {id: 1}}]}, "move", {attempt: 0});
if (fired.marking.src[0].data.id !== 2) throw new Error("bound firing");
const mismatch = new HashMismatch("regenerate");
if (mismatch.name !== "HashMismatch" || mismatch.message !== "regenerate") throw new Error("mismatch");
try {
  new VelocitronNet();
  throw new Error("constructed");
} catch (error) {
  if (error && error.name !== "NetbaseUnavailableError") throw error;
}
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
  // Compile a private copy. npm pack's prepare script is tsc, and another
  // package's test is compiling this same dist at the same time.
  const stageRoot = mkdtempSync(join(tmpdir(), "velocitron-stage-"));
  const stage = join(stageRoot, relative(repoRoot, directory));
  mkdirSync(dirname(stage), { recursive: true });
  cpSync(directory, stage, {
    recursive: true,
    filter(source) {
      const parts = relative(directory, source).split(sep);
      return !parts.includes("node_modules") && !parts.includes("dist");
    },
  });
  cpSync(join(repoRoot, "tsconfig.base.json"), join(stageRoot, "tsconfig.base.json"));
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
  const tarball = readdirSync(destination).find(
    (name) => name.endsWith(".tgz") && !before.has(name),
  );
  if (tarball === undefined) {
    throw new Error(`npm pack produced no tarball in ${directory}`);
  }
  return join(destination, tarball);
}

test("an npm pack install binds and fires without an umbrella package", () => {
  // given: packed tarballs of netbase and its direct and transitive dependencies
  const dir = mkdtempSync(join(tmpdir(), "velocitron-netbase-"));
  const cel = pack(celRoot, dir);
  const codegen = pack(codegenRoot, dir);
  const engine = pack(engineRoot, dir);
  const viz = pack(vizRoot, dir);
  const packed = pack(packageRoot, dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "velocitron-netbase-consumer",
      private: true,
      type: "module",
      dependencies: {
        "@velocitron/cel": `file:${cel}`,
        "@velocitron/codegen": `file:${codegen}`,
        "@velocitron/engine": `file:${engine}`,
        "@velocitron/netbase": `file:${packed}`,
        "@velocitron/viz": `file:${viz}`,
      },
    }),
  );
  execFileSync("npm", ["install", "--ignore-scripts"], { cwd: dir, stdio: "pipe" });
  writeFileSync(join(dir, "check.js"), checkSource);
  // when: a fresh process imports the installed package
  const output = execFileSync("node", ["check.js"], { cwd: dir, encoding: "utf8" });
  // then: the binding can fire and does not see the umbrella
  assert.equal(output.trim(), "ok");
});
