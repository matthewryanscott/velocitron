// @ts-expect-error -- Node globals are provided by the Vitest process; the
// browser-safe production package intentionally does not depend on @types/node.
import {execFileSync} from "node:child_process";
// @ts-expect-error -- See the node:child_process import above.
import {execPath} from "node:process";
// @ts-expect-error -- See the node:child_process import above.
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";

const schemaScript = fileURLToPath(new URL("../../tools/generate-schemas.mjs", import.meta.url));
const irScript = fileURLToPath(new URL("../../tools/generate-ir-schema.mjs", import.meta.url));
const fixtures = fileURLToPath(
  new URL("../../../../tools/gate_fixtures/generated_schema/", import.meta.url),
).replace(/\/?$/u, "/");

interface GateResult {
  readonly status: number;
  readonly stderr: string;
  readonly stdout: string;
}

function run(script: string, fixture: string): GateResult {
  const root = `${fixtures}${fixture}`;
  try {
    const stdout = execFileSync(execPath, [script, "--check", "--repository-root", root], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {status: 0, stderr: "", stdout};
  } catch (error) {
    const failed = error as {status: number; stderr: string; stdout: string};
    return {status: failed.status ?? 1, stderr: String(failed.stderr), stdout: String(failed.stdout)};
  }
}

describe("generated schema contracts", () => {
  it("accepts a clean minimal schema", () => {
    const net = run(schemaScript, "clean");
    const ir = run(irScript, "clean");

    expect(net.status).toBe(0);
    expect(net.stdout).toContain("Generated schema artifacts are current.");
    expect(ir.status).toBe(0);
    expect(ir.stdout).toContain("Generated IR validator is current.");
  });

  it("rejects a stale net validator", () => {
    const result = run(schemaScript, "stale-net-validator");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Generated schema artifacts are stale:");
    expect(result.stderr).toContain(
      "packages/petrinet/typescript/src/generated/validators.ts",
    );
    expect(result.stderr).not.toContain("schemas.ts");
  });

  it("rejects a stale contribution-IR validator", () => {
    const result = run(irScript, "stale-ir-validator");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Generated IR validator is stale:");
    expect(result.stderr).toContain(
      "packages/petrinet/typescript/src/generated/contribution-ir-validator.ts",
    );
  });
});
