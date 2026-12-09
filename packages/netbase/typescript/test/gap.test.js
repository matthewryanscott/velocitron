import assert from "node:assert/strict";
import test from "node:test";

import {
  HashMismatch,
  SYNTH_HANDLER,
  NetbaseUnavailableError,
  Registration,
  VelocitronNet,
  handlerSpec,
  netSha256,
} from "../dist/index.js";
import {netSha256 as codegenNetSha256} from "../../../codegen/typescript/dist/index.js";

test("SYNTH_HANDLER matches the Python synthesized-handler prefix", () => {
  // then: the spelling is the one registration and the generator share
  assert.equal(SYNTH_HANDLER, "velocitron:synth:");
});

test("the digest is the codegen digest and HashMismatch is the gate", () => {
  // then: registration and the generator share one function, and the gate is an error
  assert.equal(netSha256, codegenNetSha256);
  const error = new HashMismatch("regenerate");
  assert.equal(error.name, "HashMismatch");
  assert.equal(error.message, "regenerate");
  assert.ok(error instanceof Error);
});

test("VelocitronNet, Registration, and handlerSpec stay on the Python package", () => {
  // when / then: the TypeScript names fail closed
  assert.throws(() => new VelocitronNet(), NetbaseUnavailableError);
  assert.throws(() => new Registration(), NetbaseUnavailableError);
  assert.throws(() => handlerSpec(), NetbaseUnavailableError);
});
