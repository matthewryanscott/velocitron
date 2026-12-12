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

const {compile, hasBuiltEntry} = await import("../../../tools/build-typescript-package.mjs");
const ready = [
  "../../engine/typescript",
  "../../cel/typescript",
  "../../netbase/typescript",
  "../../petrinet/typescript",
].every((relative) => hasBuiltEntry(fileURLToPath(new URL(relative, import.meta.url))));
if (!ready) process.exit(0);
process.exit(compile(packageDir, {allowFailure: true}));
