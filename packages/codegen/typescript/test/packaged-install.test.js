import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readdirSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoPackages = resolve(packageRoot, "../..");

const siblings = [
  ["@velocitron/codegen", packageRoot],
  ["@velocitron/merge", resolve(repoPackages, "merge/typescript")],
  ["@velocitron/viz", resolve(repoPackages, "viz/typescript")],
];

const checkSource = `
import {createRequire} from "node:module";
import {SYNTH_HANDLER, generateComposition, generateModule, netSha256} from "@velocitron/codegen";

const require = createRequire(import.meta.url);
for (const name of ["@velocitron/core", "@velocitron/engine", "@velocitron/petrinet"]) {
  try {
    require.resolve(name);
    throw new Error("unexpected dependency " + name);
  } catch (error) {
    if (String(error && error.message).startsWith("unexpected dependency")) throw error;
  }
}
if (SYNTH_HANDLER !== "velocitron:synth:") throw new Error("prefix");
const net = {
  name: "move",
  places: [{name: "src", accepts: ["job"]}, {name: "dst", accepts: ["job"]}],
  transitions: [{name: "move", handler: "move"}],
  arcs: [
    {from: {place: "src"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 1}},
    {from: {transition: "move"}, to: {place: "dst"}, produce: {type: "job", destination: "dst"}},
  ],
};
const digest = netSha256(net);
const generated = generateModule(net, {source: "move.petrinet"});
if (generated.fileName !== "move.net.ts") throw new Error("file name");
if (!/^[0-9a-f]{64}$/.test(digest) || generated.sha256 !== digest) throw new Error("digest");
if (!generated.text.includes('export const SOURCE = "move.petrinet";')) {
  throw new Error("source");
}
if (!generated.text.includes('from "@velocitron/engine";')
    || !generated.text.includes('from "@velocitron/netbase";')) {
  throw new Error("generated imports must use public package names");
}
const source = "move.petrinet";
const {root} = generateComposition({
  source: "flow.petrinet",
  composition: {
    document: {name: "flow", nets: [{alias: "move", ref: source}], wires: []},
    parsedNets: new Map([["move", net]]),
  },
  members: new Map([["move", {source, net}]]),
});
if (!root.text.includes('from "./move.net.ts";')) throw new Error("member import");
console.log("ok");
`;

function pack(directory, destination) {
  const before = new Set(readdirSync(destination));
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destination], {
    cwd: directory,
    stdio: "pipe",
  });
  const tarball = readdirSync(destination).find((name) => name.endsWith(".tgz") && !before.has(name));
  if (tarball === undefined) throw new Error(`npm pack produced no tarball in ${directory}`);
  return join(destination, tarball);
}

test("an npm pack install emits a module without the parser or engine at runtime", () => {
  // given: packed tarballs of codegen and its runtime dependencies
  const dir = mkdtempSync(join(tmpdir(), "velocitron-codegen-"));
  const packed = Object.fromEntries(siblings.map(([name, directory]) => [name, pack(directory, dir)]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "velocitron-codegen-consumer",
    private: true,
    type: "module",
    dependencies: Object.fromEntries(
      Object.entries(packed).map(([name, tarball]) => [name, `file:${tarball}`]),
    ),
  }));
  execFileSync("npm", ["install", "--ignore-scripts"], {cwd: dir, stdio: "pipe"});
  writeFileSync(join(dir, "check.js"), checkSource);
  // when: a fresh process imports the installed package
  const output = execFileSync("node", ["check.js"], {cwd: dir, encoding: "utf8"});
  // then: module generation works without the umbrella, parser, or engine
  assert.equal(output.trim(), "ok");
});
