import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, relative, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../../..");

function stagePackage(directory, stageRoot) {
  const stage = join(stageRoot, relative(repoRoot, directory));
  if (existsSync(stage)) return stage;
  mkdirSync(stage, {recursive: true});
  for (const name of ["src", "package.json", "tsconfig.build.json"]) {
    cpSync(join(directory, name), join(stage, name), {recursive: true});
  }
  const vendor = join(directory, "vendor");
  if (existsSync(vendor)) cpSync(vendor, join(stage, "vendor"), {recursive: true});
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  for (const dependency of Object.values(manifest.velocitronGitDependencies ?? {})) {
    stagePackage(resolve(directory, dependency), stageRoot);
  }
  return stage;
}

function pack(destination) {
  const stageRoot = join(destination, "stage");
  const stage = stagePackage(packageRoot, stageRoot);
  mkdirSync(join(stageRoot, "tools"));
  for (const name of ["prepare-git-package.mjs", "build-typescript-package.mjs"]) {
    cpSync(join(repoRoot, "tools", name), join(stageRoot, "tools", name));
  }
  cpSync(join(repoRoot, "tsconfig.base.json"), join(stageRoot, "tsconfig.base.json"));
  for (const name of ["LICENSE", "prepare.mjs", "README.md"]) {
    cpSync(join(packageRoot, name), join(stage, name));
  }
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
  for (const name of [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies)]) {
    const link = join(stage, "node_modules", name);
    mkdirSync(dirname(link), {recursive: true});
    symlinkSync(join(packageRoot, "node_modules", name), link, "junction");
  }
  const output = execFileSync("npm", ["pack", "--json", "--pack-destination", destination], {
    cwd: stage,
    env: {...process.env, VELOCITRON_GIT_INSTALL: "1"},
    encoding: "utf8",
  });
  return join(destination, JSON.parse(output)[0].filename);
}

test("an installed tarball runs velocitron-ts without the workspace", (t) => {
  // given: a tarball with the CLI and its vendored dependencies
  const dir = mkdtempSync(join(tmpdir(), "velocitron-cli-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const packed = pack(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "velocitron-cli-consumer",
    private: true,
    dependencies: {"@velocitron/cli": `file:${packed}`},
  }));
  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: dir,
    stdio: "pipe",
  });
  writeFileSync(
    join(dir, "input.petrinet"),
    "net shop\n\n(orders) -purchase-> [accept] -purchase-> (accepted)\n",
  );

  // when: the installed executable generates a module
  execFileSync(join(dir, "node_modules", ".bin", "velocitron-ts"), ["codegen", "input.petrinet"], {cwd: dir});

  // then: the module exists and the installed host entry accepts its exact bytes
  assert.match(readFileSync(join(dir, "shop.net.ts"), "utf8"), /\bNET_NAME\s*=\s*"shop"/);
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import {main} from "@velocitron/cli/node";
    process.exitCode = main(["codegen", "input.petrinet", "--check"]);
  `], {cwd: dir});
});
