import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {fileURLToPath} from "node:url";

const executable = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const source = `net coin_deposit "Coin deposit"

(coin_slot) -coin-> [accept_coin] -coin-> (cash_box)
`;

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "velocitron-ts-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  mkdirSync(join(cwd, "nets"));
  const input = join("nets", "input.petrinet");
  writeFileSync(join(cwd, input), source);
  const run = (...args) => spawnSync(process.execPath, [executable, ...args], {cwd, encoding: "utf8"});
  return {cwd, input, run};
}

describe("velocitron-ts", () => {
  it("writes the net module beside its source unless --out names another file", (t) => {
    // given: a source whose file name and net name differ
    const {cwd, input, run} = fixture(t);
    // when: the command generates a default file and an explicit file
    const defaultRun = run("codegen", input);
    const explicitRun = run("codegen", input, "--out", "chosen.ts");
    // then: both emit the same module with the net name and input path
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    assert.equal(explicitRun.status, 0, explicitRun.stderr);
    const module = readFileSync(join(cwd, "nets", "coin_deposit.net.ts"), "utf8");
    assert.match(module, /\bNET_NAME\s*=\s*"coin_deposit"/);
    assert.equal(module.match(/^export const SOURCE\s*=\s*([^;\n]+);$/m)?.[1], '"nets/input.petrinet"');
    assert.equal(readFileSync(join(cwd, "chosen.ts"), "utf8"), module);
  });

  it("escapes a quoted net name so the default output stays next to the input", (t) => {
    // given: a quoted name with a parent path segment
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, input), source.replace("coin_deposit", '"../outside"'));
    // when: the command generates the default file
    const result = run("codegen", input);
    // then: the output uses one file name next to the input
    assert.equal(result.status, 0, result.stderr);
    const module = readFileSync(join(cwd, "nets", "..%2Foutside.net.ts"), "utf8");
    assert.match(module, /\bNET_NAME\s*=\s*"\.\.\/outside"/);
  });

  it("rejects malformed UTF-8 instead of replacing invalid bytes", (t) => {
    // given: a malformed byte in the quoted net description
    const {cwd, input, run} = fixture(t);
    const bytes = Buffer.from(source);
    bytes[source.indexOf("Coin deposit")] = 0xff;
    writeFileSync(join(cwd, input), bytes);
    // when: the command reads the source
    const result = run("codegen", input);
    // then: the command rejects the source and does not write a file
    assert.equal(result.status, 1);
    assert.equal(existsSync(join(cwd, "nets", "coin_deposit.net.ts")), false);
  });

  it("passes a UTF-8 byte order mark to the parser for rejection", (t) => {
    // given: a valid leaf net with a leading byte order mark
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, input), `\uFEFF${source}`);
    // when: the command reads the source
    const result = run("codegen", input);
    // then: the parser rejects the mark and the command does not write a file
    assert.equal(result.status, 1);
    assert.match(result.stderr, /without a BOM/);
    assert.equal(existsSync(join(cwd, "nets", "coin_deposit.net.ts")), false);
  });

  it("requires the codegen subcommand", (t) => {
    // given: a valid leaf net
    const {cwd, input, run} = fixture(t);
    // when: the command omits the subcommand
    const result = run(input);
    // then: the command shows usage and does not generate a module
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: velocitron-ts codegen/);
    assert.equal(existsSync(join(cwd, "nets", "coin_deposit.net.ts")), false);
  });

  it("checks exact bytes without writing missing, current, or stale files", (t) => {
    // given: a source and an output that does not exist yet
    const {cwd, input, run} = fixture(t);
    const output = join(cwd, "chosen.ts");
    const check = () => run("codegen", input, "--check", "--out", "chosen.ts");
    // when / then: a missing output fails without creating a file
    const missing = check();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Generated file is missing/);
    assert.equal(existsSync(output), false);

    // given: an output with the expected bytes and a known modification time
    const generation = run("codegen", input, "--out", "chosen.ts");
    assert.equal(generation.status, 0, generation.stderr);
    const timestamp = new Date("2000-01-01T00:00:00Z");
    utimesSync(output, timestamp, timestamp);
    const current = readFileSync(output, "utf8");
    // when / then: an exact match passes without changing the file
    const matched = check();
    assert.equal(matched.status, 0, matched.stderr);
    assert.equal(statSync(output).mtimeMs, timestamp.getTime());

    // given: the same text with different line endings
    const stale = Buffer.from(current.replaceAll("\n", "\r\n"));
    writeFileSync(output, stale);
    utimesSync(output, timestamp, timestamp);
    // when / then: a byte mismatch fails without changing the file
    const drift = check();
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /Generated file is out of date/);
    assert.deepEqual(readFileSync(output), stale);
    assert.equal(statSync(output).mtimeMs, timestamp.getTime());
  });

  it("rejects compositions without loading their references or writing output", (t) => {
    // given: a valid composition that references a missing file
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, input), 'composition assembly\n\nuse "missing.petrinet" as part\n');
    // when: the command reads the composition
    const result = run("codegen", input, "--out", "chosen.ts");
    // then: the command requires a leaf net and does not write a file
    assert.equal(result.status, 1);
    assert.match(result.stderr, /leaf net/);
    assert.equal(existsSync(join(cwd, "chosen.ts")), false);
  });
});
