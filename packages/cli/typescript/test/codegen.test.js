import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {fileURLToPath} from "node:url";

const executable = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const libraryHolds = new URL("../../../../implementations/python/tests/fixtures/codegen/library_holds/", import.meta.url);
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

function libraryFixture(t) {
  const {cwd, run} = fixture(t);
  cpSync(libraryHolds, join(cwd, "nets", "library"), {recursive: true});
  return {cwd, run, input: "nets/library/library-holds.petrinet"};
}

describe("velocitron-ts", () => {
  it("draws a standalone net as DOT, scene JSON, or SVG", (t) => {
    const {cwd, input, run} = fixture(t);
    const dot = run("viz", input);
    assert.equal(dot.status, 0, dot.stderr);
    assert.match(dot.stdout, /digraph/);

    const options = ["--routing", "bezier", "--crossings", "hop", "--style", "inscriptions"];
    const scene = run("viz", input, "--format", "scene", ...options);
    assert.equal(scene.status, 0, scene.stderr);
    const drawing = JSON.parse(scene.stdout);
    assert.deepEqual(drawing.options, {routing: "bezier", crossings: "hop", style: "inscriptions"});
    assert.equal(drawing.places.length, 2);
    assert.equal(drawing.arcs.length, 2);

    const svg = run("viz", input, "--format", "svg", ...options, "-o", "net.svg");
    assert.equal(svg.status, 0, svg.stderr);
    assert.equal(svg.stdout, "");
    assert.match(readFileSync(join(cwd, "net.svg"), "utf8"), /<svg/);
  });

  for (const [source, routing] of [["shallow_crossing.json", "bezier"], ["read_heavy.json", "rounded-ortho"]]) {
    it(`selects ${routing} for ${source} by default and with --routing auto`, (t) => {
      // given: a net and its expected routing
      const {run} = fixture(t);
      const input = fileURLToPath(new URL(`../../../viz/fixtures/native/${source}`, import.meta.url));
      const expected = run("viz", input, "--format", "svg", "--routing", routing);
      assert.equal(expected.status, 0, expected.stderr);
      for (const options of [[], ["--routing", "auto"]]) {
        // when: the command selects routing for both native formats
        const scene = run("viz", input, "--format", "scene", ...options);
        const svg = run("viz", input, "--format", "svg", ...options);
        // then: the scene names the route and the SVG matches the explicit choice
        assert.equal(scene.status, 0, scene.stderr);
        assert.equal(JSON.parse(scene.stdout).options.routing, routing);
        assert.equal(svg.status, 0, svg.stderr);
        assert.equal(svg.stdout, expected.stdout);
      }

      // when: the caller forces the other style
      const override = routing === "bezier" ? "rounded-ortho" : "bezier";
      const forced = run("viz", input, "--format", "scene", "--routing", override);
      // then: the explicit choice takes precedence
      assert.equal(forced.status, 0, forced.stderr);
      assert.equal(JSON.parse(forced.stdout).options.routing, override);
    });
  }

  it("adds a net legend and uses the selected font in both native formats", (t) => {
    // given: a net with consume and produce arcs
    const {input, run} = fixture(t);
    const options = ["--legend", "--font", "Source Sans 3"];
    // when: both native formats use the same options
    const scene = run("viz", input, "--format", "scene", ...options);
    const svg = run("viz", input, "--format", "svg", ...options);
    // then: the legend describes this net and both formats use the selected font
    assert.equal(scene.status, 0, scene.stderr);
    const drawing = JSON.parse(scene.stdout);
    assert.equal(drawing.options.fontFamily, "Source Sans 3");
    assert.deepEqual(drawing.legend.items.map(item => item.kind), ["place", "transition", "consume", "produce"]);
    assert.equal(svg.status, 0, svg.stderr);
    assert.match(svg.stdout, /font-family="Source Sans 3"/);
    assert.match(svg.stdout, />Consume</);
  });

  it("requires a source for a native legend", (t) => {
    // given: no source document
    const {run} = fixture(t);
    // when: the caller asks for a native legend
    const result = run("viz", "--format", "scene", "--legend");
    // then: the command shows the required input
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: velocitron-ts viz <file/);
    assert.equal(result.stdout, "");
  });

  it("rejects native options with DOT output", (t) => {
    // given: a standalone net
    const {input, run} = fixture(t);
    for (const options of [["--routing", "auto"], ["--routing", "bezier"], ["--legend"], ["--font", "serif"]]) {
      // when: the caller requests a native option with DOT
      const result = run("viz", input, "--format", "dot", ...options);
      // then: the command explains which formats support the option
      assert.equal(result.status, 1);
      assert.match(result.stderr, /--format svg or scene/);
      assert.equal(result.stdout, "");
    }
  });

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

  it("moves only the root module and rebases its type imports for nested leaves", (t) => {
    const {cwd, input, run} = libraryFixture(t);
    mkdirSync(join(cwd, "generated"));
    const result = run("codegen", input, "--out", "generated/library.ts");
    assert.equal(result.status, 0, result.stderr);

    const root = readFileSync(join(cwd, "generated/library.ts"), "utf8");
    assert.match(root, /\bSOURCE\s*=\s*"nets\/library\/library-holds\.petrinet"/);
    assert.match(root, /import type .* from "\.\.\/nets\/library\/desk\/loan_checkout\.net\.ts";/);
    assert.match(root, /"lifecycle\.checkout"/);
    assert.doesNotMatch(root, /"borrow@checkout"/);
    assert.equal(existsSync(join(cwd, "nets/library/library_holds.net.ts")), false);
    const inner = readFileSync(join(cwd, "nets/library/hold_lifecycle.net.ts"), "utf8");
    assert.match(inner, /import type .* from "\.\/desk\/loan_checkout\.net\.ts";/);
    assert.match(inner, /"borrow@checkout"/);
    const checkout = readFileSync(join(cwd, "nets/library/desk/loan_checkout.net.ts"), "utf8");
    assert.match(checkout, /\bSOURCE\s*=\s*"nets\/library\/desk\/checkout\.petrinet"/);
    assert.match(checkout, /"borrow@checkout"/);

    const check = run("codegen", input, "--out", "generated/library.ts", "--check");
    assert.equal(check.status, 0, check.stderr);
  });

  it("checks the root and all members without writing stale or missing output", (t) => {
    const {cwd, input, run} = libraryFixture(t);
    const result = run("codegen", input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(cwd, "nets/library/library_holds.net.ts")), true);

    const check = () => run("codegen", input, "--check");
    const current = check();
    assert.equal(current.status, 0, current.stderr);
    const missing = join("nets", "library", "hold_lifecycle.net.ts");
    const outdated = join("nets", "library", "desk", "loan_checkout.net.ts");
    rmSync(join(cwd, missing));
    const stale = Buffer.from(readFileSync(join(cwd, outdated), "utf8").replaceAll("\n", "\r\n"));
    writeFileSync(join(cwd, outdated), stale);

    const drift = check();
    assert.equal(drift.status, 1);
    assert.ok(drift.stderr.includes(`Generated file is missing: ${missing}`), drift.stderr);
    assert.ok(drift.stderr.includes(`Generated file is out of date: ${outdated}`), drift.stderr);
    assert.equal(existsSync(join(cwd, missing)), false);
    assert.deepEqual(readFileSync(join(cwd, outdated)), stale);
  });

  it("uses the selected actor in the branch policy", (t) => {
    const {cwd, run} = libraryFixture(t);
    const input = "nets/library/branch-policy.petrinet";
    const result = run("codegen", input, "--actor", "circulation desk");
    assert.equal(result.status, 0, result.stderr);

    const module = readFileSync(join(cwd, "nets/library/branch_policy.net.ts"), "utf8");
    assert.match(module, /\bACTOR\s*=\s*"circulation desk"/);
    assert.match(module, /\bhandlerlessTransitions:\s*\["quiet_for_a_day"\]/);
    const excluded = module.match(/\bEXCLUDED_TRANSITIONS\s*=\s*\[([^\]]*)\]/)?.[1];
    assert.ok(excluded);
    assert.match(excluded, /"annex_lends"/);
    assert.match(excluded, /"survey_copies"/);
    assert.doesNotMatch(excluded, /"quiet_for_a_day"/);

    const check = run("codegen", input, "--actor", "circulation desk", "--check");
    assert.equal(check.status, 0, check.stderr);
  });

  it("passes the actor to a composition and its member modules", (t) => {
    const {cwd, run} = libraryFixture(t);
    const input = join("nets", "library", "local-policy.petrinet");
    writeFileSync(join(cwd, input), 'composition local_policy\n\nuse "branch-policy.petrinet" as branch\n');
    const result = run("codegen", input, "--actor", "circulation desk");
    assert.equal(result.status, 0, result.stderr);

    const root = readFileSync(join(cwd, "nets/library/local_policy.net.ts"), "utf8");
    assert.match(root, /\bACTOR\s*=\s*"circulation desk"/);
    assert.match(root, /\bexcludedTransitions:\s*\[[^\]]*"annex_lends"/);
    const member = readFileSync(join(cwd, "nets/library/branch_policy.net.ts"), "utf8");
    assert.match(member, /\bACTOR\s*=\s*"circulation desk"/);
  });

  it("loads referenced files before writing the composition", (t) => {
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, input), 'composition assembly\n\nuse "missing.petrinet" as part\n');
    const result = run("codegen", input, "--out", "chosen.ts");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /loader failed.*missing\.petrinet/);
    assert.equal(existsSync(join(cwd, "chosen.ts")), false);
  });

  it("reports a composition reference cycle", (t) => {
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, input), 'composition assembly\n\nuse "other.petrinet" as part\n');
    writeFileSync(join(cwd, "nets/other.petrinet"), 'composition inner\n\nuse "./input.petrinet" as part\n');
    const result = run("codegen", input, "--out", "chosen.ts");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /composition reference cycle/);
    assert.equal(existsSync(join(cwd, "chosen.ts")), false);
  });

  it("reports conflicting output paths before writing any modules", (t) => {
    const {cwd, run} = fixture(t);
    writeFileSync(join(cwd, "nets/other.petrinet"), source);
    writeFileSync(join(cwd, "nets/assembly.petrinet"),
      'composition assembly\n\nuse "input.petrinet" as first\nuse "other.petrinet" as second\n');
    const result = run("codegen", "nets/assembly.petrinet", "--out", "chosen.ts");
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`Conflicting output path: ${join("nets", "coin_deposit.net.ts")}`));
    assert.equal(existsSync(join(cwd, "chosen.ts")), false);
    assert.equal(existsSync(join(cwd, "nets/coin_deposit.net.ts")), false);
  });

  it("rejects an output symlink to a referenced source before writing any modules", (t) => {
    const {cwd, input, run} = fixture(t);
    writeFileSync(join(cwd, "nets/assembly.petrinet"), 'composition assembly\n\nuse "input.petrinet" as part\n');
    symlinkSync(join(cwd, input), join(cwd, "chosen.ts"), "file");
    const result = run("codegen", "nets/assembly.petrinet", "--out", "chosen.ts");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Conflicting output path: chosen\.ts/);
    assert.equal(readFileSync(join(cwd, input), "utf8"), source);
    assert.equal(existsSync(join(cwd, "nets/coin_deposit.net.ts")), false);
  });

  it("does not accept --async", (t) => {
    const {cwd, input, run} = fixture(t);
    const result = run("codegen", input, "--async");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--async/);
    assert.equal(existsSync(join(cwd, "nets/coin_deposit.net.ts")), false);
  });
});
