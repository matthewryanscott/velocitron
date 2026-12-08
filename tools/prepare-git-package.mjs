/**
 * Build one TypeScript package for a git subdirectory install.
 *
 * pnpm prepares a git package by running `npm install` in that directory.
 * npm rejects the `workspace:` protocol, so the manifest cannot depend on
 * another `@velocitron/*` package that way. The workspace links those
 * packages through `packageExtensions` in `pnpm-workspace.yaml`. This script
 * runs their `tsc` build from the same checkout and rewrites the imports
 * into `dist/vendor` when those links are absent.
 *
 * Set `VELOCITRON_GIT_INSTALL=1` to build the vendored layout even when the
 * workspace links resolve.
 */

import {spawnSync} from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {dirname, join, relative, resolve, sep} from "node:path";

const packageDir = process.cwd();
const manifestPath = join(packageDir, "package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const directDeps = manifest.velocitronGitDependencies ?? {};
const createdLinks = [];

function workspaceLinked(name) {
  // The symlink is enough. require.resolve also demands the built export,
  // which does not exist yet while prepare scripts are still running.
  return existsSync(join(packageDir, "node_modules", name));
}

function compile(directory, outDir, allowFailure = false) {
  const tsc = join(packageDir, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) {
    throw new Error(`typescript is not installed at ${tsc}`);
  }
  const args = [tsc, "-p", "tsconfig.build.json"];
  if (outDir) args.push("--outDir", outDir);
  const result = spawnSync(process.execPath, args, {
    cwd: directory,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    if (allowFailure) return result.status ?? 1;
    throw new Error(`tsc failed in ${directory}`);
  }
  return 0;
}

function dependencyClosure(start) {
  const ordered = [];
  const seen = new Set();
  function visit(directory) {
    const abs = resolve(directory);
    if (seen.has(abs)) return;
    seen.add(abs);
    const depManifest = JSON.parse(readFileSync(join(abs, "package.json"), "utf8"));
    const deps = depManifest.velocitronGitDependencies ?? {};
    for (const rel of Object.values(deps)) visit(resolve(abs, rel));
    ordered.push(abs);
  }
  for (const rel of Object.values(start)) visit(resolve(packageDir, rel));
  return ordered;
}

function packageName(directory) {
  const depManifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  if (typeof depManifest.name !== "string" || !depManifest.name.startsWith("@velocitron/")) {
    throw new Error(`${directory} is not an @velocitron package`);
  }
  return depManifest.name.slice("@velocitron/".length);
}

function pointLink(path, target) {
  let previous = null;
  try {
    if (lstatSync(path).isSymbolicLink()) previous = readlinkSync(path);
  } catch {
    previous = null;
  }
  if (previous !== null) unlinkSync(path);
  symlinkSync(target, path);
  createdLinks.push({path, previous});
}

function vendorTarget(file, name, subpath) {
  const base = join(packageDir, "dist", "vendor", name);
  if (subpath === "") return join(base, "index.js");
  const rel = subpath.replace(/^\//, "");
  const asFile = join(base, `${rel}.js`);
  const asIndex = join(base, rel, "index.js");
  if (existsSync(asFile)) return asFile;
  if (existsSync(asIndex)) return asIndex;
  throw new Error(
    `${file} imports @velocitron/${name}${subpath}, and neither ${asFile} nor ${asIndex} exists`,
  );
}

function rewriteSpecifiers(file) {
  const pattern =
    /(from\s+|import\s*\(\s*|import\s+)(["'])@velocitron\/([a-z0-9-]+)((?:\/[A-Za-z0-9._-]+)*)\2/g;
  const source = readFileSync(file, "utf8");
  const rewritten = source.replace(pattern, (_match, lead, quote, name, subpath) => {
    const target = vendorTarget(file, name, subpath);
    let spec = relative(dirname(file), target).split("\\").join("/");
    if (!spec.startsWith(".")) spec = `./${spec}`;
    return `${lead}${quote}${spec}${quote}`;
  });
  if (rewritten !== source) writeFileSync(file, rewritten);
}

function rewriteTree(directory) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) rewriteTree(path);
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".d.ts")) rewriteSpecifiers(path);
  }
}

function cleanup() {
  for (const link of createdLinks.reverse()) {
    try {
      if (lstatSync(link.path).isSymbolicLink()) unlinkSync(link.path);
    } catch {
      continue;
    }
    if (link.previous !== null) symlinkSync(link.previous, link.path);
  }
}

function vendorBuild() {
  const directories = dependencyClosure(directDeps);
  const scope = join(packageDir, "node_modules", "@velocitron");
  mkdirSync(scope, {recursive: true});
  try {
    for (const directory of directories) {
      const name = packageName(directory);
      const modules = join(directory, "node_modules");
      if (!existsSync(modules)) {
        symlinkSync(join(packageDir, "node_modules"), modules);
        createdLinks.push({path: modules, previous: null});
      }
      const outDir = join(packageDir, "dist", "vendor", name);
      rmSync(outDir, {recursive: true, force: true});
      compile(directory, outDir);
      writeFileSync(join(outDir, "package.json"), `${JSON.stringify({
        name: `@velocitron/${name}`,
        type: "module",
        exports: {".": {import: "./index.js", types: "./index.d.ts"}},
      }, null, 2)}\n`);
      pointLink(join(scope, name), outDir);
    }
    compile(packageDir);
    rewriteTree(join(packageDir, "dist"));
  } finally {
    cleanup();
  }
}

function waitForBuiltDependencies(directories) {
  const deadline = Date.now() + 120_000;
  const pending = () => directories.filter((directory) => !existsSync(join(directory, "dist", "index.d.ts")));
  let missing = pending();
  while (missing.length > 0) {
    if (Date.now() > deadline) {
      throw new Error(`dependencies were not built: ${missing.join(", ")}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    missing = pending();
  }
}

const force = process.env.VELOCITRON_GIT_INSTALL === "1";
const linked = Object.keys(directDeps).every((name) => workspaceLinked(name));
const init = process.env.INIT_CWD ? resolve(process.env.INIT_CWD) : "";
const repoRoot = resolve(packageDir, "../../..");
const isTarget = init === resolve(packageDir);
// A git install runs pnpm in one package directory and that command also
// prepares every other workspace package. Those other prepares must not
// fail the install; the selected package builds its own copies.
const siblingOfTarget = init !== "" && init !== repoRoot && init.startsWith(`${repoRoot}${sep}`);
if (!isTarget && !force) {
  // The selected package builds the copies it packs. Compiling every other
  // project here races their types and is discarded with the clone.
  if (siblingOfTarget || !linked) process.exit(0);
  // package.json no longer lists the workspace edges, so pnpm does not
  // order this prepare after those packages. Wait for their declarations.
  waitForBuiltDependencies(dependencyClosure(directDeps));
  rmSync(join(packageDir, "dist", "vendor"), {recursive: true, force: true});
  const status = compile(packageDir, undefined, true);
  if (status !== 0) process.exit(status);
} else {
  vendorBuild();
}
