import {spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";

const packageDir = fileURLToPath(new URL(".", import.meta.url));
const init = process.env.INIT_CWD ? resolve(process.env.INIT_CWD) : "";
const toolUrl = new URL("../../../tools/prepare-git-package.mjs", import.meta.url);
if (!existsSync(fileURLToPath(toolUrl))) process.exit(0);

// A git install of this package vendors its dependencies and compiles.
// A workspace install runs every prepare at once, with only a few slots.
// Waiting here for petrinet and viz holds a slot those builds need.
const gitInstall = init === resolve(packageDir) || process.env.VELOCITRON_GIT_INSTALL === "1";
if (gitInstall) {
  await import(toolUrl);
  process.exit(0);
}

const ready = [
  "../../engine/typescript/dist/index.d.ts",
  "../../cel/typescript/dist/index.d.ts",
  "../../netbase/typescript/dist/index.d.ts",
  "../../petrinet/typescript/dist/index.d.ts",
].every((relative) => existsSync(fileURLToPath(new URL(relative, import.meta.url))));
if (!ready) process.exit(0);

const tsc = fileURLToPath(new URL("./node_modules/typescript/bin/tsc", import.meta.url));
const result = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
  cwd: packageDir,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
