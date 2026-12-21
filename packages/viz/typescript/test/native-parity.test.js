import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";

import {layout, netToSvg, renderSvg, sceneJson} from "../dist/index.js";

const fixtures = new URL("../../fixtures/native/", import.meta.url);
const cases = JSON.parse(readFileSync(new URL("cases.json", fixtures), "utf8"));

function reverseDeclarations(raw) {
  for (const key of ["places", "transitions", "arcs"]) {
    raw[key].reverse();
  }
  const metadata = raw.annotations?.["petrinet.dsl/v1"];
  for (const handle of Object.values(metadata?.arcHandles ?? {})) {
    handle.index = raw.arcs.length - 1 - handle.index;
  }
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

for (const {name, options, sceneSha256, svgSha256} of cases) {
  test(`native parity: ${name} ${JSON.stringify(options)}`, () => {
    // given: the same net and options as the Python tests
    const source = readFileSync(new URL(`${name}.json`, fixtures), "utf8");
    const raw = JSON.parse(source);
    const reversedNet = JSON.parse(source);
    reverseDeclarations(reversedNet);

    // when: draw twice, then draw with the declarations in reverse order
    const scene = layout(raw, options);
    const text = sceneJson(scene);
    const svg = renderSvg(scene);
    const repeat = layout(raw, options);
    const reordered = layout(reversedNet, options);

    // then: both UTF-8 outputs match the shared digests byte for byte
    assert.equal(sha256(text), sceneSha256);
    assert.equal(sha256(svg), svgSha256);
    for (const other of [repeat, reordered]) {
      assert.equal(sceneJson(other), text);
      assert.equal(renderSvg(other), svg);
    }
    assert.equal(renderSvg(JSON.parse(text)), svg);
    assert.equal(netToSvg(raw, options), svg);
    assert.deepEqual(raw, JSON.parse(source));
  });
}
