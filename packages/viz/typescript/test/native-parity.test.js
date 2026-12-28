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

for (const {name, options, resolvedRouting, legendKinds, sceneSha256, svgSha256} of cases) {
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
    if ((options.routing ?? "auto") === "auto") {
      assert.equal(scene.options.routing, resolvedRouting);
      const explicit = {...options, routing: resolvedRouting};
      assert.deepEqual(scene, layout(raw, explicit));
      assert.equal(netToSvg(raw, explicit), svg);
    }
    if (["shallow_crossing", "k33_nonplanar"].includes(name)
        && scene.options.routing === "bezier" && scene.options.crossings === "gap") {
      const under = scene.arcs.filter(arc => arc.gaps.length);
      assert.ok(scene.arcs.some(arc => arc.commands.some(([op]) => op === "C")));
      assert.ok(under.length > 0);
      if (name === "shallow_crossing") assert.equal(under.length, 1);
      for (const arc of under) {
        const id = `under-${scene.arcs.indexOf(arc)}`;
        assert.ok(svg.includes(`<mask id="${id}"`));
        assert.ok(svg.includes(`mask="url(#${id})"`));
      }
    }
    assert.equal(Object.hasOwn(scene.options, "fontFamily"), "fontFamily" in options);
    assert.equal(scene.options.fontFamily, options.fontFamily);
    assert.deepEqual(scene.legend?.items.map(item => item.kind), legendKinds);
    assert.equal(svg.includes('class="legend"'), options.legend ?? false);
    if (scene.legend) {
      if (legendKinds.includes("count")) {
        const [drawing, legend] = svg.split('<g class="legend"');
        assert.match(legend, /data-kind="count">\s*<g [^>]+><text [^>]+>×n<\/text>/);
        if (name === "ladder_cookie_vending") assert.ok(drawing.includes(">×5</text>"));
      }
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
      assert.doesNotMatch(tag, / (?:textLength|lengthAdjust)=/);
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
  assert.deepEqual(scene, layout(raw, {routing: "auto"}));
  assert.deepEqual(scene, layout(raw, {routing: "bezier"}));
});

for (const mode of ["read", "inhibit"]) {
  test(`auto counts a ${mode} return arc in a three-rank net`, () => {
    // given: one output feeds back to the other branch of a choice
    const file = new URL("ladder_guarded_curation_choice.json", fixtures);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    raw.arcs.push({
      from: {place: "speak_request"},
      to: {transition: "speak_gate_skip"},
      consume: {type: "speak_req", mode},
    });

    // when: select routing for the whole net
    const scene = layout(raw, {routing: "auto"});

    // then: the return arc rules out curves even though it consumes no tokens
    assert.equal(scene.options.routing, "rounded-ortho");
  });
}

test("compact text keeps glyph proportions", () => {
  // given: a compact name and a count wider than the place interior
  const scene = layout(JSON.parse(readFileSync(new URL("shallow_crossing.json", fixtures), "utf8")));
  const place = scene.places[0];
  Object.assign(place.label.lines[0], {text: "gate", width: 21.2});
  place.tokens = 1234;

  // when: render the scene without measuring an installed font
  const svg = renderSvg(scene);

  // then: both labels use smaller fonts without scaling individual glyphs
  assert.match(svg, /<text [^>]*font-size="8\.8">gate<\/text>/);
  assert.match(svg, /<text [^>]*font-size="7\.3">×1234<\/text>/);
  assert.doesNotMatch(svg, / (?:textLength|lengthAdjust)=/);
});
