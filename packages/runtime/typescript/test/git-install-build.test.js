import {execFileSync} from "node:child_process";
import {cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../../..");

const checkSource = `
import {HandlerRegistry, Runtime, TokenArrival} from "@velocitron/runtime";
const runtime = new Runtime({
  net: {
    name: "move",
    places: [{name: "src", accepts: ["job"]}, {name: "dst", accepts: ["job"]}],
    transitions: [{name: "move", handler: "move"}],
    arcs: [
      {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
      {from: {transition: "move"}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
    ],
    initialMarking: {},
  },
  handlers: {
    move: {
      handler: async () => ({
        status: "completed",
        outputTokens: {dst: [{type: "job", data: {done: true}}]},
        error: null,
        metadata: {},
      }),
      lane: "main",
    },
  },
  lanes: {main: 1},
  registry: new HandlerRegistry(),
  celAdapter: {compile: (source) => source, evaluate: () => false},
});
await runtime.start();
await runtime.inject(new TokenArrival("src", {type: "job", data: {id: 1}}));
await runtime.waitIdle();
await runtime.stop();
if ((runtime.marking.src ?? []).length !== 0) throw new Error("src was not consumed");
if (runtime.marking.dst[0].data.done !== true) throw new Error("dst was not deposited");
console.log("ok");
`;

function copyPackage(name, stageRoot) {
  const source = join(repoRoot, "packages", name, "typescript");
  const dest = join(stageRoot, "packages", name, "typescript");
  mkdirSync(dirname(dest), {recursive: true});
  cpSync(source, dest, {
    recursive: true,
    filter(path) {
      return !path.includes("node_modules") && !path.includes(`${name}/typescript/dist`);
    },
  });
  return dest;
}

test("prepare vendors engine and cel when the workspace links are absent", () => {
  // given: a checkout copy whose runtime package cannot see the workspace links
  const stageRoot = mkdtempSync(join(tmpdir(), "velocitron-git-install-"));
  cpSync(join(repoRoot, "tsconfig.base.json"), join(stageRoot, "tsconfig.base.json"));
  mkdirSync(join(stageRoot, "tools"), {recursive: true});
  for (const name of ["prepare-git-package.mjs", "build-typescript-package.mjs"]) {
    cpSync(join(repoRoot, "tools", name), join(stageRoot, "tools", name));
  }
  copyPackage("engine", stageRoot);
  copyPackage("cel", stageRoot);
  const runtime = copyPackage("runtime", stageRoot);
  const modules = join(runtime, "node_modules");
  mkdirSync(modules, {recursive: true});
  for (const name of ["typescript", "@types", "@marcbachmann"]) {
    symlinkSync(join(packageRoot, "node_modules", name), join(modules, name), "dir");
  }
  const consumer = join(stageRoot, "consumer");
  mkdirSync(consumer, {recursive: true});
  writeFileSync(join(consumer, "package.json"), JSON.stringify({
    name: "velocitron-git-install-consumer",
    private: true,
    type: "module",
  }));
  // when: prepare builds the vendored layout and a consumer imports it
  execFileSync(process.execPath, ["prepare.mjs"], {
    cwd: runtime,
    env: {...process.env, VELOCITRON_GIT_INSTALL: "1"},
    stdio: "pipe",
  });
  execFileSync("npm", ["install", "--ignore-scripts", runtime], {
    cwd: consumer,
    stdio: "pipe",
  });
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", checkSource], {
    cwd: consumer,
    encoding: "utf8",
  });
  // then: one install runs the net, including HandlerRegistry from that package
  if (output.trim() !== "ok") throw new Error(output);
});
