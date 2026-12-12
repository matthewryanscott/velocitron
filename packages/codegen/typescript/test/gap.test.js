import assert from "node:assert/strict";
import test from "node:test";

import {
  REFINED_AWAY,
  SYNTH_HANDLER,
  CodegenUnavailableError,
  generateComposition,
} from "../dist/index.js";

test("SYNTH_HANDLER matches the Python synthesized-handler prefix", () => {
  // then: the spelling is the one registration and the generator share
  assert.equal(SYNTH_HANDLER, "velocitron:synth:");
  assert.equal(REFINED_AWAY, "RefinedAway");
});

test("composition generation remains in the Python package", () => {
  // when / then: TypeScript rejects composition generation
  assert.throws(() => generateComposition(), CodegenUnavailableError);
});
