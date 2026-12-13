import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {posix} from "node:path";
import test from "node:test";

import {CodegenError, generateComposition, generateModule, netSha256} from "../dist/index.js";
import {compilePetrinetText, mergeComposition, parseComposition, parseNet} from "../../../petrinet/typescript/dist/index.js";

const fixtures = new URL("../../../../implementations/python/tests/fixtures/codegen/library_holds/", import.meta.url);

function loadFixture(source, editNet = (_source, document) => document) {
  const documents = new Map();
  function read(ref) {
    if (!documents.has(ref)) {
      const compiled = compilePetrinetText(readFileSync(new URL(ref, fixtures), "utf8"), ref);
      documents.set(ref, {...compiled, document: compiled.documentKind === "net"
        ? editNet(ref, compiled.document)
        : compiled.document});
    }
    return documents.get(ref);
  }
  function load(ref) {
    const {document, documentKind} = read(ref);
    if (documentKind === "net") return {source: ref, net: parseNet(document)};
    const resolve = (child) => posix.join(posix.dirname(ref), child);
    const composition = parseComposition(document, {loadRef: (child) => read(resolve(child)).document});
    const members = new Map(document.nets.map(({alias, ref: child}) => {
      const member = load(resolve(child));
      return [alias ?? member.net.name, member];
    }));
    return {source: ref, composition, members};
  }
  return load(source);
}

test("branch policy keeps the circulation desk's slice without changing the net digest", () => {
  const {source, net} = loadFixture("branch-policy.petrinet");
  // The excluded survey and lending steps have no output fallback.
  assert.throws(() => generateModule(net, {source}), /SC303/);

  const {text, sha256} = generateModule(net, {source, actor: "circulation desk"});
  assert.equal(sha256, netSha256(net));
  assert.match(text, /export const ACTOR = "circulation desk";/);
  assert.match(text, /handlerlessTransitions: \["quiet_for_a_day"\]/);
  const excluded = JSON.parse(/EXCLUDED_TRANSITIONS = (\[.*\]) as const/.exec(text)[1]);
  assert.deepEqual(new Set(excluded), new Set([
    "send_to_annex", "send_to_main", "post_slip", "post_slip_again", "annex_lends", "waitlist", "survey_copies",
  ]));
});

test("library holds removes the abstract borrow surface only from the outer contract", () => {
  const input = loadFixture("library-holds.petrinet", (source, document) => source !== "desk/checkout.petrinet"
    ? document
    : {...document, arcs: document.arcs.map((arc) => arc.to.transition === "borrow"
      ? {...arc, consume: {...arc.consume, predicate: {handler: "borrowable"}}}
      : arc)});
  const {root, modules} = generateComposition(input, {
    moduleSpecifier: (from, to) => posix.relative(posix.dirname(from.source),
      posix.join(posix.dirname(to.source), to.fileName)).replace(/^(?!\.)/, "./"),
  });
  const bySource = new Map(modules.map((module) => [module.source, module]));
  const checkout = bySource.get("desk/checkout.petrinet");
  const lifecycle = bySource.get("hold-lifecycle.petrinet");
  const {document, parsedNets} = input.composition;

  assert.equal(root.sha256, netSha256(mergeComposition(document, parsedNets)));
  assert.equal(modules.at(-1), root);
  assert.equal(modules.length, 9);
  assert.match(root.text, /import type \{Handlers as Member\d+\} from "\.\/desk\/loan_checkout\.net\.ts";/);
  assert.match(root.text, /readonly "lifecycle\.checkout":/);
  assert.match(root.text, /"stamp_due": "stamp_due@checkout"/);
  assert.match(root.text, /"lending": "lifecycle\.notice\.lending__lifecycle\.shelf\.lending"/);
  assert.doesNotMatch(root.text, /"borrow"|"borrowable"|ACTOR|excludedTransitions/);
  for (const {text} of [checkout, lifecycle]) {
    assert.match(text, /"borrow": "borrow@checkout"/);
    assert.match(text, /"borrowable": "borrowable"/);
  }
});

test("duplicate fire refs name both flattened transitions even if refined or excluded", () => {
  const input = loadFixture("library-holds.petrinet", (source, document) => source !== "union-catalog.petrinet"
    ? document
    : {...document, transitions: document.transitions.map((transition) => transition.name === "poll_catalog"
      ? {...transition, handler: "borrow@checkout"}
      : transition)});

  assert.throws(() => generateComposition(input, {actor: "loan desk"}), (error) => {
    assert.ok(error instanceof CodegenError);
    assert.match(error.message,
      /library-holds\.petrinet: Handler ref "borrow@checkout" is shared by \[lifecycle\.checkout\.borrow\] and \[catalog\.poll_catalog\]/);
    return true;
  });
});

test("reused nested sources emit once but keep both flat handler aliases", () => {
  const leaf = {source: "gate.petrinet", net: parseNet({
    name: "gate", places: [{name: "work", accepts: ["job"]}],
    transitions: [{name: "wait", guard: "ready"}],
    arcs: [{from: {place: "work"}, to: {transition: "wait"}, consume: {type: "job", mode: "read"}}],
  })};
  const document = {
    name: "pair", nets: [{ref: leaf.source, alias: "gate"}], wires: [],
  };
  const pair = {
    source: "pair.petrinet", members: new Map([["gate", leaf]]),
    composition: parseComposition(document, {loadRef: () => leaf.net}),
  };
  const input = {
    source: "top.petrinet", members: new Map([["left", pair], ["right", pair]]),
    composition: parseComposition({name: "top", nets: [
      {ref: pair.source, alias: "left"}, {ref: pair.source, alias: "right"},
    ], wires: []}, {loadRef: (ref) => ref === pair.source ? document : leaf.net}),
  };

  const result = generateComposition(input);
  assert.deepEqual(result.modules.map(({source}) => source), [leaf.source, pair.source, input.source]);
  assert.equal(result.root.text.match(/from "\.\/gate\.net\.ts";/g).length, 1);
  assert.match(result.root.text, /readonly "left\.gate":.*readonly "right\.gate":/s);
  assert.match(result.root.text, /inputArcs: \{\s+"wait": \[\["work",1\]\]/);
  assert.doesNotMatch(result.root.text, /outputRoutes/);
  assert.doesNotMatch(result.root.text, /@ts-types/);
  const escaped = generateComposition(input, {
    moduleSpecifier: () => "./desk#west/gate%2F.net.ts",
  }).root.text;
  assert.match(escaped,
    /\/\/ @ts-types="\.\/desk%23west\/gate%252F\.net\.ts"\nimport type \{Handlers as Member\d+\} from "\.\/desk#west\/gate%2F\.net\.ts";/);
  assert.deepEqual(generateComposition(input), result);
});

test("a refined-only member and an excluded member need no user handler maps", () => {
  const members = new Map([
    ["abstract", {source: "abstract.petrinet", net: {
      name: "abstract", places: [], arcs: [], transitions: [{name: "act", handler: "run_step"}],
    }}],
    ["concrete", {source: "concrete.petrinet", net: {
      name: "concrete", places: [], arcs: [], annotations: {actor: "desk"},
      transitions: [{name: "act", handler: "run_detail", guard: "check_detail"}],
    }}],
  ]);
  const {root, modules} = generateComposition({
    source: "flow.petrinet",
    composition: {
      document: {
        name: "flow",
        nets: Array.from(members, ([alias, {source: ref}]) => ({alias, ref})),
        wires: [],
        refinements: [{net: "abstract", transition: "act", by: "concrete"}],
      },
      parsedNets: new Map(Array.from(members, ([alias, {net}]) => [alias, net])),
    },
    members,
  }, {actor: "courier"});

  assert.match(root.text, /export const ACTOR = "courier";/);
  assert.match(root.text, /readonly "abstract"\?: \{\s+readonly fire\?: never;/);
  assert.match(root.text, /readonly "concrete"\?: \{\s+readonly fire\?: never;/);
  assert.match(root.text, /excludedTransitions: \[\]/);
  assert.match(root.text, /excludedTransitions: \["act"\]/);
  assert.doesNotMatch(root.text, /run_step|run_detail|check_detail|import type \{Handlers as/);
  assert.match(modules.find(({source}) => source === "abstract.petrinet").text, /"act": "run_step"/);
});

test("preserves arc order and local destinations when two places fuse within a member", () => {
  const source = "fused.petrinet";
  const net = {
    name: "fused",
    places: ["left", "__proto__", "flag"].map((name) => ({name, accepts: ["job"]})),
    transitions: [{name: "move", handler: "route"}],
    arcs: [
      {from: {place: "left"}, to: {transition: "move"}, consume: {type: "job", mode: "consume", weight: 2}},
      {from: {place: "flag"}, to: {transition: "move"}, consume: {type: "job", mode: "inhibit", weight: 1}},
      {from: {place: "__proto__"}, to: {transition: "move"}, consume: {type: "job", mode: "read", weight: 1}},
      ...["left", "__proto__"].map((place) => ({
        from: {transition: "move"}, to: {place}, produce: {type: "job", destination: place},
      })),
    ],
  };
  const {root} = generateComposition({
    source: "flow.petrinet",
    composition: {
      document: {
        name: "flow", nets: [{ref: source, alias: "part"}], wires: [],
        shares: [{places: [{net: "part", place: "left"}, {net: "part", place: "__proto__"}]}],
      },
      parsedNets: new Map([["part", net]]),
    },
    members: new Map([["part", {source, net}]]),
  });

  assert.match(root.text, /inputArcs: \{\s+"move": \[\["left",2\],\["__proto__",1\]\]/);
  assert.match(root.text, /outputRoutes: \{\s+"move": \{\s+"left": \["job"\],\s+\["__proto__"\]: \["job"\]/);
});

test("requires explicit module layout when distinct sources share a generated filename", () => {
  const net = {name: "gate", places: [], transitions: [{name: "wait", guard: "ready"}], arcs: []};
  const members = new Map([
    ["left", {net, source: "left/gate.petrinet"}],
    ["right", {net, source: "right/gate.petrinet"}],
  ]);
  const input = {
    source: "flow.petrinet",
    composition: {
      document: {
        name: "flow", wires: [],
        nets: Array.from(members, ([alias, {source: ref}]) => ({ref, alias})),
      },
      parsedNets: new Map([["left", net], ["right", net]]),
    },
    members,
  };

  assert.throws(() => generateComposition(input), {
    name: "CodegenError",
    message: /"left\/gate\.petrinet" and "right\/gate\.petrinet" both generate "gate\.net\.ts"/,
  });
  const {root} = generateComposition(input, {
    moduleSpecifier: (_from, to) => `./${posix.dirname(to.source)}/${to.fileName}`,
  });
  assert.match(root.text, /from "\.\/left\/gate\.net\.ts"/);
  assert.match(root.text, /from "\.\/right\/gate\.net\.ts"/);
});
