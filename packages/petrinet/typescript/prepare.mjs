import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";

const tool = fileURLToPath(new URL("../../../tools/prepare-git-package.mjs", import.meta.url));
if (!existsSync(tool)) process.exit(0);
await import(new URL("../../../tools/prepare-git-package.mjs", import.meta.url));
