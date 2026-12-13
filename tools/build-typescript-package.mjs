import {spawnSync} from "node:child_process";
import {existsSync, readdirSync, readFileSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {pathToFileURL} from "node:url";

function declarationDirective(declaration) {
  return `// @ts-self-types="./${declaration}"\n`;
}

export function hasBuiltEntry(directory) {
  try {
    return readFileSync(join(directory, "dist", "index.js"), "utf8").startsWith(
      declarationDirective("index.d.ts"),
    );
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function stampDeclarations(directory) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (entry.isDirectory()) {
      stampDeclarations(join(directory, entry.name));
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const declaration = `${entry.name.slice(0, -3)}.d.ts`;
    if (!existsSync(join(directory, declaration))) continue;

    const path = join(directory, entry.name);
    const source = readFileSync(path, "utf8");

    const directive = declarationDirective(declaration);
    const offset = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
    if (source.startsWith(directive, offset)) continue;
    writeFileSync(path, source.slice(0, offset) + directive + source.slice(offset));
  }
}

export function compile(directory, {outDir, compilerDir = directory, allowFailure = false} = {}) {
  const tsc = resolve(compilerDir, "node_modules", "typescript", "bin", "tsc");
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

  const output = outDir ?? join(directory, "dist");
  if (existsSync(output)) stampDeclarations(output);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  compile(process.cwd());
}
