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

for (const {name, options, legendKinds, sceneSha256, svgSha256} of cases) {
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
    assert.equal(Object.hasOwn(scene.options, "fontFamily"), "fontFamily" in options);
    assert.equal(scene.options.fontFamily, options.fontFamily);
    assert.deepEqual(scene.legend?.items.map(item => item.kind), legendKinds);
    assert.equal(svg.includes('class="legend"'), options.legend ?? false);
    if (scene.legend) {
      const [, top, , height] = layout(raw, {...options, legend: false}).viewBox;
      const [x, y, w, h] = scene.legend.box;
      const [left, above, width, depth] = scene.viewBox;
      assert.ok(y >= top + height);
      assert.ok(x >= left && y >= above && x + w <= left + width && y + h <= above + depth);
      const boxes = scene.legend.items.flatMap(({glyph, label}) => [
        glyph, [label.x - label.width / 2, label.y - 10, label.width, 13],
      ]);
      for (const [i, [a, b, u, v]] of boxes.entries()) {
        assert.ok(a >= x && b >= y && a + u <= x + w && b + v <= y + h);
        for (let j = 0; j < i; j++) {
          const [c, d, r, s] = boxes[j];
          assert.ok(a + u < c || c + r < a || b + v < d || d + s < b);
        }
      }
    }
    const family = options.fontFamily ?? "Menlo,Consolas,monospace";
    const escaped = family.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
    assert.ok(svg.includes(`font-family="${escaped}"`));
    for (const [tag] of svg.matchAll(/<text\b[^>]*>/g)) {
      assert.match(tag, / textLength="[\d.]+" lengthAdjust="spacingAndGlyphs"/);
    }
    for (const other of [repeat, reordered]) {
      assert.equal(sceneJson(other), text);
      assert.equal(renderSvg(other), svg);
    }
    assert.equal(renderSvg(JSON.parse(text)), svg);
    assert.equal(netToSvg(raw, options), svg);
    assert.deepEqual(raw, JSON.parse(source));
  });
}

test("an empty net needs no legend", () => {
  // given: no symbols to explain
  const raw = {name: "empty", places: [], transitions: [], arcs: []};

  // when: request a legend
  const scene = layout(raw, {legend: true});

  // then: the scene needs no extra space or markup
  assert.ok(!("legend" in scene));
  assert.deepEqual(scene, layout(raw));
  assert.equal(renderSvg(scene), netToSvg(raw));
});
