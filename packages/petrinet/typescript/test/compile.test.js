import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compilePetrinetText, parseNet } from "../dist/index.js";

const net = `net coin_deposit "Coin deposit"

(coin_slot) -coin-> [accept_coin] -coin-> (cash_box)
`;

describe("compilePetrinetText", () => {
  it("compiles a net to canonical JSON", () => {
    // given: one net with a single chain
    // when: the package compiles it
    const compiled = compilePetrinetText(net, "coin_deposit.petrinet");
    // then: the result is a frozen canonical net, not contribution IR
    assert.equal(compiled.documentKind, "net");
    assert.equal(compiled.document.name, "coin_deposit");
    assert.equal(compiled.document.description, "Coin deposit");
    assert.equal("contributions" in compiled.document, false);
    assert.equal("format" in compiled.document, false);
    const parsed = parseNet(compiled.document);
    assert.equal(parsed.name, "coin_deposit");
  });
});

const unshared = `net copies

(idle) -job-> [go]
(clock) -now->? [go]
(clock) annotation fusion true
decorate (clock) beside unshared
`;

const sided = `net copies

(idle) -job-> [go]
(clock) -now->? [go]
(clock) annotation fusion true
decorate (clock) beside right unshared
`;

function besideOf(source) {
  const compiled = compilePetrinetText(source, "copies.petrinet");
  const annotations = compiled.document.annotations;
  return annotations["petrinet.dsl/v1"].decorations["place:clock"].beside;
}

describe("beside unshared", () => {
  it("lowers to share false", () => {
    // given: a fusion place decorated beside unshared
    // when: the package compiles it
    // then: the payload opts out of sharing and names no side
    assert.deepEqual(besideOf(unshared), {share: false});
  });

  it("keeps a fixed side beside the share flag", () => {
    // given: beside right unshared
    // when: the package compiles it
    // then: both the side and the opt-out are in the payload
    assert.deepEqual(besideOf(sided), {side: "right", share: false});
  });
});

const choice = `net choice
(seed) -job-> [lend]
(seed) -job-> [recall]
(badge) -flag->? [lend]
(badge) -flag->? [recall]
decorate (badge) beside
view lanes position (badge)@[lend] at {"x": 1, "y": 0}
view lanes position (badge)@[recall] at {"x": 2, "y": 0}
`;

describe("place copy positions", () => {
  it("shares according to the inputs drawn once in each view", () => {
    // given: both inputs have copies in lanes, but only badge has copies in pair
    const source = choice + `view pair position (badge)@[lend] at {"x": 3, "y": 0}
view lanes fusion (seed) copies
view lanes fusion (badge) copies
view pair fusion (badge) copies
`;
    // when: the views choose their modes after the positions
    const {document} = compilePetrinetText(source, "choice.petrinet");
    // then: lanes keeps two points, and pair rejects a second, different point
    const views = document.annotations["petrinet.dsl/v1"].views;
    assert.equal(views.lanes.positions["place:badge@transition:recall"].x, 2);
    assert.throws(
      () => compilePetrinetText(
        source + 'view pair position (badge)@[recall] at {"x": 4, "y": 0}\n',
        "choice.petrinet",
      ),
      /shared place copy .* in view 'pair'/,
    );
  });

  it("keeps ignored positions without pairing them in a single view", () => {
    // given: a view that collapses a copied plain place
    const source = choice + "decorate (badge) copies\nview lanes fusion (badge) single\n";
    // when: its two positions disagree
    const {document} = compilePetrinetText(source, "choice.petrinet");
    // then: they survive for lint, but no shared node uses them
    const payload = document.annotations["petrinet.dsl/v1"];
    assert.deepEqual(payload.decorations["place:badge"], {beside: {}, copies: true});
    assert.equal(Object.keys(payload.views.lanes.positions).length, 2);
  });

  it("does not let another view authorize a plain copy position", () => {
    // given: only pair draws badge as copies
    const source = choice + "view pair fusion (badge) copies\n";
    // when: lanes tries to position one of them
    // then: the position is invalid in lanes
    assert.throws(() => compilePetrinetText(source, "choice.petrinet"), /has no copies in this view/);
  });
});
