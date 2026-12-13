import assert from "node:assert/strict";
import test from "node:test";

import {CodegenError, generateModule, netSha256} from "../dist/index.js";

const source = "fixture.petrinet";

function consume(place, mode, type, weight = 1) {
  return {from: {place}, to: {transition: "go"}, consume: {type, mode, weight}};
}

const produce = {
  from: {transition: "go"},
  to: {place: "out"},
  produce: {type: "job", destination: "out"},
};

const carryNet = {
  name: "move",
  places: [
    {name: "in", accepts: ["job", "flag"]},
    {name: "other", accepts: ["job"]},
    {name: "out", accepts: ["job"]},
  ],
  transitions: [{name: "go"}],
  arcs: [produce],
};

for (const {label, inputs, count} of [
  {
    label: "a read, an inhibitor, and a consume of a different color",
    inputs: [consume("in", "read", "job"), consume("other", "inhibit", "job"), consume("in", "consume", "flag")],
    count: 0,
  },
  {label: "a weighted consume", inputs: [consume("in", "consume", "job", 2)], count: 2},
  {
    label: "two consumes of the same color",
    inputs: [consume("in", "consume", "job"), consume("other", "consume", "job")],
    count: 2,
  },
]) {
  test(`rejects an open handlerless output with ${label}`, () => {
    // given: a handlerless transition with an open output
    const net = {...carryNet, arcs: [...inputs, produce]};
    // when / then: generation reports the route and its consumed token count
    assert.throws(() => generateModule(net, {source}), {
      name: "CodegenError",
      message: new RegExp(`fixture\\.petrinet: SC303: \\[go\\] -job-> \\(out\\).* Found ${count}\\.`),
    });
  });
}

test("accepts a handler or output data instead of carry", () => {
  // given: a route without a consume of its color
  const withData = {...produce, produce: {...produce.produce, data: {id: 1}}};
  const withCel = {...produce, produce: {...produce.produce, cel: "{'id': 1}"}};
  // when / then: each alternative can fill the route without a carried token
  for (const net of [
    {...carryNet, transitions: [{name: "go", handler: "make"}]},
    {...carryNet, arcs: [withData]},
    {...carryNet, arcs: [withCel]},
  ]) {
    assert.equal(generateModule(net, {source}).fileName, "move.net.ts");
  }
});

test("rejects shared fire refs that need distinct registrations", () => {
  // given: two transitions with the same fire ref
  const net = {
    ...carryNet,
    transitions: [
      {name: "go", handler: "shared-fire"},
      {name: "stop", handler: "shared-fire"},
    ],
  };
  // when / then: generation reports the conflict instead of overwriting a registration
  assert.throws(() => generateModule(net, {source}), (error) => {
    assert.ok(error instanceof CodegenError);
    assert.match(error.message, /Handler ref "shared-fire" is shared by \[go\] and \[stop\]/);
    return true;
  });
});

test("rejects a declared fire ref in the synthesized namespace", () => {
  // given: a declared ref that could collide with a generated handler
  const net = {
    ...carryNet,
    transitions: [{name: "go", handler: "velocitron:synth:stop"}, {name: "stop"}],
  };
  // when / then: generation rejects the reserved spelling before registration
  assert.throws(() => generateModule(net, {source}), {
    name: "CodegenError",
    message: /Handler ref "velocitron:synth:stop" for \[go\] uses the reserved/,
  });
});

test("keeps one guard key per transition even when the ref is shared", () => {
  // given: two transitions that use the same guard ref
  const net = {
    ...carryNet,
    transitions: [
      {name: "go", guard: "shared-guard"},
      {name: "stop", guard: "shared-guard"},
    ],
    arcs: [],
  };
  // when: generation builds the contract
  const {text} = generateModule(net, {source});
  // then: both original transition keys map to that ref
  assert.match(text, /guardRefs: \{\s+"go": "shared-guard",\s+"stop": "shared-guard",\s+\}/);
});

test("exports named predicates, literal domains, and the portable source path", () => {
  // given: a colliding domain alias and two colors that share a named predicate
  const withPredicate = (arc) => ({
    ...arc,
    consume: {...arc.consume, predicate: {handler: "permit"}},
  });
  const net = {
    ...carryNet,
    places: [...carryNet.places, {name: "audit", accepts: ["audit"]}],
    domains: {"go.in": ["queued", false, 1]},
    transitions: [{name: "go", handler: "make"}],
    arcs: [
      withPredicate(consume("in", "read", "job")),
      withPredicate(consume("in", "consume", "flag")),
      consume("audit", "read", "audit"),
      produce,
    ],
  };
  // when: generation uses a source path with backslashes
  const {text} = generateModule(net, {source: "nets\\fixture.petrinet"});
  // then: the alias is distinct and the predicate excludes colors from unrelated arcs
  assert.match(text, /export type GoIn_2 = "queued" \| false \| 1;/);
  assert.match(text, /readonly "permit": \(token: Token<"job" \| "flag">\) => boolean;/);
  assert.match(text, /predicateRefs: \{\s+"permit": "permit",\s+\}/);
  assert.match(text, /export const SOURCE = "nets\/fixture\.petrinet";/);
});

test("makes a destination optional only if all its templates have fallbacks", () => {
  // given: a destination with both open and literal templates and two fallback-only destinations
  const to = (place, template) => ({
    from: produce.from,
    to: {place},
    produce: {...template, destination: place},
  });
  const net = {
    ...carryNet,
    places: [
      {name: "out", accepts: ["job", "flag"]},
      {name: "literal", accepts: ["job"]},
      {name: "computed", accepts: ["job"]},
    ],
    transitions: [{name: "go", handler: "make"}],
    arcs: [
      produce,
      to("out", {type: "flag", data: {}}),
      to("literal", {type: "job", data: {}}),
      to("computed", {type: "job", cel: "{}"}),
    ],
  };
  // when: generation groups the routes by destination
  const {text} = generateModule(net, {source});
  // then: the mixed destination remains required and the other two can be omitted
  assert.match(text, /readonly "out": readonly Token<"job" \| "flag">\[\];/);
  assert.match(text, /readonly "literal"\?: readonly Token<"job">\[\];/);
  assert.match(text, /readonly "computed"\?: readonly Token<"job">\[\];/);
});

test("keeps DSL keys distinct when their type aliases collide", () => {
  // given: two names that normalize to one alias and one name that starts with a digit
  const net = {
    ...carryNet,
    transitions: [
      {name: "send-now", handler: "alpha"},
      {name: "send_now", handler: "beta"},
      {name: "1send", handler: "gamma"},
    ],
    arcs: [],
  };
  // when: generation assigns an alias to each transition
  const {text} = generateModule(net, {source});
  // then: each signature names a valid, separate alias under the original key
  assert.match(text, /"send-now": \(input: SendNowIn\) => SendNowOut;/);
  assert.match(text, /"send_now": \(input: SendNow_2In\) => SendNow_2Out;/);
  assert.match(text, /"1send": \(input: _1sendIn\) => _1sendOut;/);
  assert.equal(generateModule(net, {source}).text, text);
});

test("escapes unsafe file stems without changing the net name or digest", () => {
  // given: net names with a directory separator, unsafe punctuation, or a DOS device stem
  for (const [name, expected] of [
    ["nested/else\\run%:?", "nested%2Felse%5Crun%25%3A%3F.net.ts"],
    ["CON.txt", "%43ON.txt.net.ts"],
    ["lpt¹", "%6Cpt¹.net.ts"],
  ]) {
    const net = {...carryNet, name, transitions: [{name: "go", handler: "make"}]};
    // when: generation picks the default file name
    const {fileName, text, sha256} = generateModule(net, {source});
    // then: the file name is portable and the module still identifies the original net
    assert.equal(fileName, expected);
    assert.ok(text.includes(`export const NET_NAME = ${JSON.stringify(name)};`));
    assert.equal(sha256, netSha256(net));
  }
});

test("actor filtering applies a string transition owner before the net owner", () => {
  const net = {
    ...carryNet,
    annotations: {actor: "desk"},
    transitions: [
      {name: "go", handler: "make", guard: "allow", annotations: {actor: 42}},
      {name: "leave", handler: "exit", guard: "permit", annotations: {actor: "visitor"}},
    ],
    arcs: [
      {...consume("in", "consume", "job"), consume: {
        type: "job", mode: "consume", weight: 1, predicate: {handler: "match_job"},
      }},
      produce,
    ],
  };

  const {text} = generateModule(net, {source, actor: "visitor"});
  assert.match(text, /EXCLUDED_TRANSITIONS = \["go"\]/);
  assert.match(text, /"leave": "exit"/);
  assert.match(text, /"leave": "permit"/);
  assert.doesNotMatch(text, /"make"|"allow"|"match_job"/);

  const excluded = generateModule(net, {source, actor: "courier"}).text;
  assert.match(excluded, /readonly fire\?: never;/);
  assert.match(excluded, /readonly guard\?: never;/);
  assert.match(excluded, /readonly predicate\?: never;/);
});
