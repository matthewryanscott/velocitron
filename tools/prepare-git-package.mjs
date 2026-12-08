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
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {dirname, join, relative, resolve} from "node:path";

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

function linkCreated(path, target) {
  symlinkSync(target, path);
  createdLinks.push(path);
}

function compile(directory) {
  const tsc = join(packageDir, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) {
    throw new Error(`typescript is not installed at ${tsc}`);
  }
  const result = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
    cwd: directory,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`tsc failed in ${directory}`);
  }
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

function linkWorkspace(directories) {
  const scope = join(packageDir, "node_modules", "@velocitron");
  mkdirSync(scope, {recursive: true});
  for (const directory of directories) {
    const name = packageName(directory);
    const link = join(scope, name);
    if (!existsSync(link)) linkCreated(link, directory);
    const modules = join(directory, "node_modules");
    if (!existsSync(modules)) {
      linkCreated(modules, join(packageDir, "node_modules"));
    }
  }
}

function copyVendor(directory) {
  const name = packageName(directory);
  const dest = join(packageDir, "dist", "vendor", name);
  rmSync(dest, {recursive: true, force: true});
  cpSync(join(directory, "dist"), dest, {
    recursive: true,
    filter(source) {
      return !source.endsWith(".tsbuildinfo");
    },
  });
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
    if (existsSync(link) && lstatSync(link).isSymbolicLink()) unlinkSync(link);
  }
}

function vendorBuild() {
  const directories = dependencyClosure(directDeps);
  try {
    linkWorkspace(directories);
    for (const directory of directories) compile(directory);
    rmSync(join(packageDir, "dist"), {recursive: true, force: true});
    compile(packageDir);
    for (const directory of directories) copyVendor(directory);
    rewriteTree(join(packageDir, "dist"));
  } finally {
    cleanup();
  }
}

const force = process.env.VELOCITRON_GIT_INSTALL === "1";
const linked = Object.keys(directDeps).every((name) => workspaceLinked(name));
// A git subdirectory install runs the package manager in that directory, so
// INIT_CWD is the package. A workspace install from the repository root is not.
const gitPackagePrepare = process.env.INIT_CWD === packageDir;
if (process.env.VELOCITRON_PREPARE_DEBUG === "1") {
  console.error(`prepare-debug ${manifest.name} linked=${linked} git=${gitPackagePrepare} init=${process.env.INIT_CWD ?? ""}`);
}
if (linked && !force && !gitPackagePrepare) {
  rmSync(join(packageDir, "dist", "vendor"), {recursive: true, force: true});
  compile(packageDir);
} else if (linked && !force) {
  compile(packageDir);
  for (const directory of dependencyClosure(directDeps)) copyVendor(directory);
  rewriteTree(join(packageDir, "dist"));
} else {
  vendorBuild();
}
