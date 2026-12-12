import {Buffer} from "node:buffer";
import {readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {parseArgs} from "node:util";

import {generateModule} from "@velocitron/codegen";
import {compilePetrinetText, parseNet} from "@velocitron/petrinet";

const usage = "Usage: velocitron-ts codegen <file.petrinet> [--out <path>] [--check]";

function checkOutput(output: string, text: string): void {
  let existing: Buffer;
  try {
    existing = readFileSync(output);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(`Generated file is missing: ${output}`);
  }
  if (!existing.equals(Buffer.from(text))) {
    throw new Error(`Generated file is out of date: ${output}`);
  }
}

/** Run `velocitron-ts` with the arguments after the executable name. */
export function main(args: string[]): number {
  try {
    const {positionals, values} = parseArgs({
      args,
      allowPositionals: true,
      options: {
        out: {type: "string"},
        check: {type: "boolean"},
        help: {type: "boolean"},
      },
    });
    if (values.help) {
      console.log(usage);
      return 0;
    }
    if (positionals.length !== 2 || positionals[0] !== "codegen") throw new Error(usage);

    const input = positionals[1]!;
    const sourceText = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(readFileSync(input));
    const compiled = compilePetrinetText(sourceText, input);
    if (compiled.documentKind !== "net") {
      throw new Error(`Expected a leaf net, not a composition: ${input}`);
    }
    const {text, fileName} = generateModule(parseNet(compiled.document), {source: input});
    const output = values.out ?? join(dirname(input), fileName);
    if (values.check) {
      checkOutput(output, text);
    } else {
      writeFileSync(output, text);
    }
    return 0;
  } catch (error) {
    console.error(`velocitron-ts: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
