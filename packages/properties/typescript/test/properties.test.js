import assert from "node:assert/strict";
import {describe, it} from "node:test";

import {createDefaultCelAdapter} from "@velocitron/cel";

import {
  AtMostN,
  EventuallyReaches,
  FiringBinding,
  KeyCorrelation,
  MarkingInvariant,
  PlaceEmpty,
  PropertyError,
  capacityProperties,
  checkMarking,
  checkReplay,
} from "../dist/index.js";

const real = createDefaultCelAdapter();
const no = {
  compile(source) {
    return source;
  },
  evaluate() {
    return false;
  },
};
const yes = {
  compile(source) {
    return source;
  },
  evaluate() {
    return true;
  },
};

function tok(type, data = {}) {
  return {type, data};
}

function consume(place, transition, options = {}) {
  return {
    from: {place},
    to: {transition},
    consume: {type: options.type ?? "job", mode: options.mode ?? "consume", weight: options.weight ?? 1},
  };
}

function produce(transition, place, type = "job") {
  return {from: {transition}, to: {place}, produce: {type, destination: place}};
}

function firing(transition, inputTokens, outputTokens = {}, status = "completed") {
  return {firingId: `${transition}/1`, status, transition, inputTokens, outputTokens, sequence: 7};
}

function injection(place, tokens, kind = "inject") {
  return {injectionId: `in-${place}-${kind}`, place, kind, tokens};
}

function marking(net, marked, properties = [], adapter = no) {
  return checkMarking(net, marked, properties, {celAdapter: adapter});
}

function replay(net, initial, records, properties = [], adapter = no) {
  return checkReplay(net, initial, records, properties, {celAdapter: adapter});
}

function shelfNet(key = "id", max = 1) {
  return {
    name: "box",
    places: [{name: "shelf", accepts: ["job"], capacityPerColorKey: {key, max}}],
    transitions: [],
    arcs: [],
  };
}

describe("capacity", () => {
  it("reads each place's capacityPerColorKey in place order", () => {
    // given: a string key and a composite key
    const net = {
      name: "box",
      places: [
        {name: "flags", accepts: ["flag"], capacityPerColorKey: {key: "account_id", max: 1}},
        {name: "open", accepts: ["flag"]},
        {name: "staged", accepts: ["flag"], capacityPerColorKey: {key: ["account_id", "copy_id"], max: 2}},
      ],
      transitions: [],
      arcs: [],
    };

    // when: the net's bounds are read
    const props = capacityProperties(net);

    // then: a string key stays a string, and an array key stays a list of fields
    assert.equal(props.length, 2);
    assert.deepEqual(
      props.map((prop) => ({place: prop.place, max: prop.max, key: prop.key})),
      [
        {place: "flags", max: 1, key: "account_id"},
        {place: "staged", max: 2, key: ["account_id", "copy_id"]},
      ],
    );
    assert.equal("scope" in props[0], false);
  });

  it("checks capacity before the caller's properties", () => {
    // given: a capacity violation and a caller bound on another place
    const net = {
      name: "box",
      places: [
        {name: "flags", accepts: ["flag"], capacityPerColorKey: {key: "account_id", max: 1}},
        {name: "fired", accepts: ["alarm"]},
      ],
      transitions: [],
      arcs: [],
    };
    const marked = {
      flags: [tok("flag", {account_id: "A"}), tok("flag", {account_id: "A"})],
      fired: [tok("alarm"), tok("alarm")],
    };

    // when: one marking is checked
    const report = marking(net, marked, [new AtMostN({place: "fired", max: 1})]);

    // then: the net's bound is the first finding
    assert.deepEqual(
      report.violations.map((item) => item.place),
      ["flags", "fired"],
    );
  });

  it("groups one field, a missing field, null, and an object by Python repr", () => {
    // given: tokens that share a key value
    const net = shelfNet("account_id");
    const dup = marking(net, {shelf: [tok("job", {account_id: "A"}), tok("job", {account_id: "A"})]});
    const distinct = marking(net, {shelf: [tok("job", {account_id: "A"}), tok("job", {account_id: "B"})]});
    const absent = marking(net, {shelf: [tok("job"), tok("job", {})]});
    const presentNull = marking(net, {shelf: [tok("job", {account_id: null}), tok("job", {account_id: null})]});
    const split = marking(net, {shelf: [tok("job"), tok("job", {account_id: null})]});
    const nested = marking(net, {
      shelf: [tok("job", {account_id: {n: 1}}), tok("job", {account_id: {n: 1}})],
    });
    const quoted = marking(net, {shelf: [tok("job", {account_id: "a'b"}), tok("job", {account_id: "a'b"})]});
    const ordered = marking(net, {
      shelf: [
        tok("job", {account_id: "B"}),
        tok("job", {account_id: "B"}),
        tok("job", {account_id: "A"}),
        tok("job", {account_id: "A"}),
      ],
    });

    // then: equal values share a group, and the message uses the repr
    assert.equal(distinct.ok, true);
    assert.equal(split.ok, true);
    assert.equal(dup.violations[0].message, "place 'shelf' holds 2 tokens for key ('account_id',) = 'A'; at most 1 allowed");
    assert.equal(absent.violations[0].message, "place 'shelf' holds 2 tokens for key ('account_id',) = <absent>; at most 1 allowed");
    assert.equal(
      presentNull.violations[0].message,
      "place 'shelf' holds 2 tokens for key ('account_id',) = None; at most 1 allowed",
    );
    assert.equal(
      nested.violations[0].message,
      "place 'shelf' holds 2 tokens for key ('account_id',) = {'n': 1}; at most 1 allowed",
    );
    assert.equal(
      quoted.violations[0].message,
      `place 'shelf' holds 2 tokens for key ('account_id',) = "a'b"; at most 1 allowed`,
    );
    assert.deepEqual(
      ordered.violations.map((item) => item.message.includes("= 'B'")),
      [true, false],
    );
    assert.ok(ordered.violations[1].message.includes("= 'A'"));
  });

  it("treats a string key and a one-element list as the same field", () => {
    // given: the same tokens against both spellings
    const marked = {shelf: [tok("job", {account_id: "A"}), tok("job", {account_id: "A"})]};
    const fromNet = marking(shelfNet("account_id"), marked);
    const fromList = marking(shelfNet(["account_id"]), marked);

    // then: the findings match
    assert.equal(fromNet.violations[0].message, fromList.violations[0].message);
  });

  it("distinguishes a composite key by the whole tuple", () => {
    // given: one account under two copies, and one true duplicate
    const net = shelfNet(["account_id", "copy_id"]);
    const ok = marking(net, {
      shelf: [tok("job", {account_id: "A", copy_id: "T1"}), tok("job", {account_id: "A", copy_id: "T2"})],
    });
    const dup = marking(net, {
      shelf: [tok("job", {account_id: "A", copy_id: "T1"}), tok("job", {account_id: "A", copy_id: "T1"})],
    });

    // then: only the duplicate tuple is a finding
    assert.equal(ok.ok, true);
    assert.equal(
      dup.violations[0].message,
      "place 'shelf' holds 2 tokens for key ('account_id', 'copy_id') = ('A', 'T1'); at most 1 allowed",
    );
  });
});

describe("AtMostN", () => {
  const net = {name: "latch", places: [{name: "fired", accepts: ["alarm"]}], transitions: [], arcs: []};

  it("has no scope and reports an unkeyed overflow", () => {
    // given: two latch tokens against a one-token bound
    const prop = new AtMostN({place: "fired", max: 1});

    // when: the marking is checked
    const within = marking(net, {fired: [tok("alarm")]}, [prop]);
    const over = marking(net, {fired: [tok("alarm"), tok("alarm")]}, [prop]);

    // then: one token passes and two are named without a key
    assert.equal("scope" in prop, false);
    assert.equal(within.ok, true);
    assert.equal(over.violations[0].message, "place 'fired' holds 2 tokens; at most 1 allowed");
    assert.equal(over.violations[0].step, null);
  });
});

describe("PlaceEmpty", () => {
  const net = {name: "latch", places: [{name: "fired", accepts: ["alarm"]}], transitions: [], arcs: []};

  it("reports a stuck token and ignores scope on one marking", () => {
    // given: a quiescence-scoped emptiness check
    const prop = new PlaceEmpty({place: "fired"});

    // when: an empty place and a stranded token are checked
    const empty = marking(net, {}, [prop]);
    const stuck = marking(net, {fired: [tok("alarm")]}, [prop]);

    // then: the single marking is checked even though the scope is quiescence
    assert.equal(prop.scope, "quiescence");
    assert.equal(empty.ok, true);
    assert.equal(stuck.violations[0].kind, "place-empty");
    assert.equal(stuck.violations[0].message, "place 'fired' expected empty but holds 1 token(s)");
  });

  it("matches a truthy CEL result and treats an error as no match", () => {
    // given: a drop place and a predicate over one token
    const drops = {name: "drops", places: [{name: "dropped", accepts: ["entry"]}], transitions: [], arcs: []};
    const prop = new PlaceEmpty({place: "dropped", cel: 'protocol == "slip"'});
    const note = {dropped: [tok("entry", {protocol: "note"})]};
    const slip = {dropped: [tok("entry", {protocol: "slip"})]};

    // when: the real adapter evaluates the predicate, and a throwing adapter is substituted
    const noteReport = marking(drops, note, [prop], real);
    const slipReport = marking(drops, slip, [prop], real);
    const errored = marking(drops, slip, [prop], {
      compile() {
        throw new Error("compile");
      },
      evaluate() {
        throw new Error("eval");
      },
    });
    const truthy = marking(drops, note, [prop], {
      compile(source) {
        return source;
      },
      evaluate() {
        return 1;
      },
    });

    // then: only a truthy result is a stuck token
    assert.equal(noteReport.ok, true);
    assert.equal(
      slipReport.violations[0].message,
      `place 'dropped' expected empty but holds 1 token(s) matching 'protocol == "slip"'`,
    );
    assert.equal(errored.ok, true);
    assert.equal(truthy.violations[0].kind, "place-empty");
  });

  it("checks always during a replay and quiescence only at the end", () => {
    // given: a token that sits in mid and then leaves
    const net = {
      name: "hops",
      places: [
        {name: "raw", accepts: ["job"]},
        {name: "mid", accepts: ["job"]},
        {name: "loaded", accepts: ["job"]},
      ],
      transitions: [{name: "hop1"}, {name: "hop2"}],
      arcs: [consume("raw", "hop1"), produce("hop1", "mid"), consume("mid", "hop2"), produce("hop2", "loaded")],
    };
    const initial = {raw: [tok("job", {id: "j1"})]};
    const records = [
      firing("hop1", {raw: [tok("job", {id: "j1"})]}, {mid: [tok("job", {id: "j1"})]}),
      firing("hop2", {mid: [tok("job", {id: "j1"})]}, {loaded: [tok("job", {id: "j1"})]}),
    ];

    // when: mid is required empty under both scopes
    const quiescent = replay(net, initial, records, [new PlaceEmpty({place: "mid"})]);
    const always = replay(net, initial, records, [new PlaceEmpty({place: "mid", scope: "always"})]);

    // then: the transit is visible only to the always scope, at the depositing step
    assert.equal(quiescent.ok, true);
    assert.equal(always.ok, false);
    assert.equal(always.violations.length, 1);
    assert.equal(always.violations[0].step, 0);
  });
});

describe("MarkingInvariant", () => {
  const net = {
    name: "channel",
    places: [
      {name: "channel_free", accepts: ["slot"]},
      {name: "channel", accepts: ["slot"]},
    ],
    transitions: [{name: "enqueue"}],
    arcs: [consume("channel_free", "enqueue", {type: "slot"}), produce("enqueue", "channel", "slot")],
  };

  it("holds only for an exact true result, including places absent from the marking", () => {
    // given: one slot and a count that reads a place the marking never names
    const prop = new MarkingInvariant({cel: "count.channel == 0"});
    const marked = {channel_free: [tok("slot")]};

    // when: the real adapter evaluates it, a truthy non-true result is substituted, and the default adapter is used
    const held = marking(net, marked, [prop], real);
    const omitted = checkMarking(net, marked, [new MarkingInvariant({cel: "count.channel == 0"})]);
    const truthy = marking(net, marked, [prop], {
      compile(source) {
        return source;
      },
      evaluate() {
        return 1;
      },
    });
    const exact = marking(net, marked, [prop], yes);
    const unevaluable = marking(net, marked, [new MarkingInvariant({cel: "count.nope > 0"})], real);

    // then: missing places count as zero, and anything other than true is a finding
    assert.equal(prop.scope, "always");
    assert.equal(held.ok, true);
    assert.equal(omitted.ok, true);
    assert.equal(exact.ok, true);
    assert.equal(truthy.violations[0].message, "invariant 'count.channel == 0' does not hold");
    assert.equal(truthy.violations[0].place, null);
    assert.equal(unevaluable.violations[0].kind, "marking-invariant");
  });

  it("checks an always invariant at every step and a quiescence invariant at the end", () => {
    // given: two slots that move one at a time
    const initial = {channel_free: [tok("slot"), tok("slot")]};
    const records = [
      firing("enqueue", {channel_free: [tok("slot")]}, {channel: [tok("slot")]}),
      firing("enqueue", {channel_free: [tok("slot")]}, {channel: [tok("slot")]}),
    ];

    // when: conservation is checked at every step, and the final count only at the end
    const conserved = replay(net, initial, records, [new MarkingInvariant({cel: "count.channel + count.channel_free == 2"})], real);
    const early = replay(net, initial, records, [new MarkingInvariant({cel: "count.channel == 2", scope: "always"})], real);
    const done = replay(net, initial, records, [new MarkingInvariant({cel: "count.channel == 2", scope: "quiescence"})], real);

    // then: the final marking satisfies the end check, and the early markings do not
    assert.equal(conserved.ok, true);
    assert.equal(done.ok, true);
    assert.equal(early.ok, false);
    assert.equal(early.violations[0].step, null);
  });
});

describe("KeyCorrelation", () => {
  const net = {
    name: "pair",
    places: [
      {name: "child", accepts: ["job"]},
      {name: "parent", accepts: ["job"]},
    ],
    transitions: [],
    arcs: [],
  };

  it("requires a same-key witness for every token", () => {
    // given: one child with a parent and two without
    const prop = new KeyCorrelation({place: "child", witnessPlace: "parent", key: "account_id"});
    const paired = marking(net, {
      child: [tok("job", {account_id: "A"})],
      parent: [tok("job", {account_id: "A"})],
    }, [prop]);
    const orphan = marking(net, {
      child: [tok("job", {account_id: "B"}), tok("job", {account_id: "C"})],
      parent: [tok("job", {account_id: "A"})],
    }, [prop]);

    // then: each child without a witness is its own finding, in token order
    assert.equal(prop.scope, "always");
    assert.equal(paired.ok, true);
    assert.equal(orphan.violations.length, 2);
    assert.equal(
      orphan.violations[0].message,
      "token in 'child' with key ('account_id',) = 'B' has no same-key witness in 'parent'",
    );
    assert.ok(orphan.violations[1].message.includes("= 'C'"));
    assert.equal(orphan.violations[0].place, "child");
  });
});

describe("EventuallyReaches", () => {
  it("accepts a key that ends in any target and names one that does not", () => {
    // given: j1 advances, j2 is rejected, and j3 arrives by injection and stays
    const net = {
      name: "pipe",
      places: [
        {name: "raw", accepts: ["job"]},
        {name: "loaded", accepts: ["job"]},
        {name: "failed", accepts: ["job"]},
      ],
      transitions: [{name: "advance"}, {name: "reject"}],
      arcs: [
        consume("raw", "advance"),
        produce("advance", "loaded"),
        consume("raw", "reject"),
        produce("reject", "failed"),
      ],
    };
    const initial = {raw: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]};
    const prop = new EventuallyReaches({source: "raw", targets: ["loaded", "failed"], key: "id"});
    const records = [
      firing("advance", {raw: [tok("job", {id: "j1"})]}, {loaded: [tok("job", {id: "j1"})]}),
      firing("reject", {raw: [tok("job", {id: "j2"})]}, {failed: [tok("job", {id: "j2"})]}),
    ];

    // when: conservation is checked, then again with an orphan injection
    const held = replay(net, initial, records, [prop]);
    const orphan = replay(net, initial, [...records, injection("raw", [tok("job", {id: "j3"})])], [prop]);

    // then: the orphan key is named and the step is the end of the replay
    assert.equal(held.ok, true);
    assert.equal(orphan.violations.length, 1);
    assert.equal(orphan.violations[0].kind, "eventually-reaches");
    assert.equal(orphan.violations[0].place, "raw");
    assert.equal(orphan.violations[0].step, null);
    assert.equal(
      orphan.violations[0].message,
      "key ('id',) = 'j3' entered 'raw' but is in none of ('loaded', 'failed') at end of replay",
    );
  });

  it("counts a token deposited into the source, and sorts the missing keys", () => {
    // given: mid is filled by a firing, and a later injection adds two keys that never leave
    const net = {
      name: "hops",
      places: [
        {name: "raw", accepts: ["job"]},
        {name: "mid", accepts: ["job"]},
        {name: "loaded", accepts: ["job"]},
      ],
      transitions: [{name: "hop1"}, {name: "hop2"}],
      arcs: [consume("raw", "hop1"), produce("hop1", "mid"), consume("mid", "hop2"), produce("hop2", "loaded")],
    };
    const moved = replay(
      net,
      {raw: [tok("job", {id: "j1"})]},
      [
        firing("hop1", {raw: [tok("job", {id: "j1"})]}, {mid: [tok("job", {id: "j1"})]}),
        firing("hop2", {mid: [tok("job", {id: "j1"})]}, {loaded: [tok("job", {id: "j1"})]}),
      ],
      [new EventuallyReaches({source: "mid", targets: ["loaded"], key: "id"})],
    );
    const stranded = replay(
      net,
      {},
      [injection("mid", [tok("job", {id: "b"}), tok("job", {id: "a"})])],
      [new EventuallyReaches({source: "mid", targets: ["loaded"], key: "id"})],
    );

    // then: the deposited key reached loaded, and the stranded keys are sorted by repr
    assert.equal(moved.ok, true);
    assert.equal(stranded.violations.length, 2);
    assert.ok(stranded.violations[0].message.includes("= 'a'"));
    assert.ok(stranded.violations[1].message.includes("= 'b'"));
  });

  it("keeps a key that an update replaced", () => {
    // given: a source token replaced by another key, with nowhere to arrive
    const net = {name: "clock", places: [{name: "clock", accepts: ["tick"]}], transitions: [], arcs: []};
    const report = replay(
      net,
      {clock: [tok("tick", {n: 1})]},
      [injection("clock", [tok("tick", {n: 2})], "update")],
      [new EventuallyReaches({source: "clock", targets: [], key: "n"})],
    );

    // then: both the original key and the replacement entered, and neither is in a target
    assert.deepEqual(
      report.violations.map((item) => item.message),
      [
        "key ('n',) = 1 entered 'clock' but is in none of () at end of replay",
        "key ('n',) = 2 entered 'clock' but is in none of () at end of replay",
      ],
    );
  });
});

describe("FiringBinding", () => {
  it("requires exactly one of key or cel when it is built", () => {
    // when / then: neither and both are programmer errors, before any check
    assert.throws(() => new FiringBinding({transition: "move"}), PropertyError);
    assert.throws(() => new FiringBinding({transition: "move", key: "id", cel: "true"}), (error) => {
      assert.equal(error instanceof PropertyError, true);
      assert.equal(error.message, "FiringBinding requires exactly one of 'key' or 'cel'");
      return true;
    });
  });

  it("passes when every bound token shares one key", () => {
    // given: a join whose two inputs carry the same account
    const net = {
      name: "join",
      places: [
        {name: "files", accepts: ["file"]},
        {name: "flags", accepts: ["flag"]},
      ],
      transitions: [{name: "join"}],
      arcs: [consume("files", "join", {type: "file"}), consume("flags", "join", {type: "flag"})],
    };

    // when: the completed firing is checked
    const report = replay(net, {
      files: [tok("file", {account_id: "A"})],
      flags: [tok("flag", {account_id: "A"})],
    }, [
      firing("join", {
        files: [tok("file", {account_id: "A"})],
        flags: [tok("flag", {account_id: "A"})],
      }),
    ], [new FiringBinding({transition: "join", key: "account_id"})]);

    // then: one shared key is not a finding
    assert.equal(report.ok, true);
  });

  it("looks at every bound input token, including a read-arc token", () => {
    // given: a read slice and a consume slice with different keys
    const net = {
      name: "take",
      places: [{name: "pool", accepts: ["job"]}],
      transitions: [{name: "take"}],
      arcs: [consume("pool", "take", {mode: "read"}), consume("pool", "take")],
    };
    const initial = {pool: [tok("job", {id: "A"}), tok("job", {id: "B"})]};
    const record = firing("take", {pool: [tok("job", {id: "A"}), tok("job", {id: "B"})]});

    // when: the binding and the tokens left behind are checked
    const report = replay(net, initial, [record], [
      new FiringBinding({transition: "take", key: "id"}),
      new PlaceEmpty({place: "pool", cel: 'id == "A"'}),
      new PlaceEmpty({place: "pool", cel: 'id == "B"'}),
    ], real);

    // then: both keys are one finding, the read token stays, and the consume token is gone
    assert.equal(report.violations.length, 2);
    assert.equal(
      report.violations[0].message,
      `firing of 'take' bound tokens of 2 distinct keys ('id',): ["'A'", "'B'"]`,
    );
    assert.equal(report.violations[0].step, 0);
    assert.equal(report.violations[0].place, null);
    assert.ok(report.violations[1].message.includes("id == \"A\""));
  });

  it("reports one CEL finding per firing, and an eval error is a violation", () => {
    // given: one complete token and one short token, consumed by separate firings
    const net = {
      name: "gate",
      places: [{name: "request", accepts: ["run"]}],
      transitions: [{name: "admit"}],
      arcs: [consume("request", "admit", {type: "run"})],
    };
    const initial = {
      request: [
        tok("run", {produced_count: 3, configured_count: 3}),
        tok("run", {produced_count: 2, configured_count: 3}),
      ],
    };
    const records = [
      firing("admit", {request: [tok("run", {produced_count: 3, configured_count: 3})]}),
      firing("admit", {request: [tok("run", {produced_count: 2, configured_count: 3})]}),
    ];
    const prop = new FiringBinding({transition: "admit", cel: "produced_count == configured_count"});

    // when: the predicate is evaluated, then an adapter that throws is substituted
    const report = replay(net, initial, records, [prop], real);
    const weightNet = {
      ...net,
      arcs: [consume("request", "admit", {type: "run", weight: 2})],
    };
    const both = replay(
      weightNet,
      {request: [tok("run", {produced_count: 1, configured_count: 2}), tok("run", {produced_count: 0, configured_count: 2})]},
      [firing("admit", {request: [tok("run", {produced_count: 1, configured_count: 2}), tok("run", {produced_count: 0, configured_count: 2})]})],
      [prop],
      real,
    );
    const errored = replay(net, initial, [records[1]], [prop], {
      compile() {
        throw new Error("compile");
      },
      evaluate() {
        throw new Error("eval");
      },
    });

    // then: the short firing is one finding, two failing tokens are still one finding, and an error fails the firing
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].step, 1);
    assert.equal(
      report.violations[0].message,
      "firing of 'admit' bound 1 token(s) failing 'produced_count == configured_count'",
    );
    assert.equal(both.violations.length, 1);
    assert.ok(both.violations[0].message.includes("bound 2 token(s)"));
    assert.equal(errored.violations.length, 1);
  });

  it("ignores a firing of another transition and a firing that did not complete", () => {
    // given: a failed firing and a completed firing of a different transition
    const net = {
      name: "move",
      places: [{name: "src", accepts: ["job"]}],
      transitions: [{name: "move"}, {name: "other"}],
      arcs: [consume("src", "move"), consume("src", "other")],
    };
    const report = replay(
      net,
      {src: [tok("job", {id: "A"})]},
      [
        firing("move", {src: [tok("job", {id: "A"})]}, {}, "failed"),
        firing("other", {src: [tok("job", {id: "A"})]}),
      ],
      [new FiringBinding({transition: "move", key: "id"})],
    );

    // then: neither record is a completed firing of move
    assert.equal(report.ok, true);
  });
});

describe("replay reconstruction", () => {
  it("removes only consume slices, keeps read tokens, and appends outputs", () => {
    // given: a read flag, a weight-2 consume, and one deposit
    const net = {
      name: "burst",
      places: [
        {name: "gate", accepts: ["flag"]},
        {name: "pool", accepts: ["job"]},
        {name: "out", accepts: ["job"]},
      ],
      transitions: [{name: "burst"}],
      arcs: [
        consume("gate", "burst", {type: "flag", mode: "read"}),
        consume("pool", "burst", {weight: 2}),
        produce("burst", "out"),
      ],
    };
    const initial = {gate: [tok("flag")], pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]};
    const record = firing(
      "burst",
      {gate: [tok("flag")], pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]},
      {out: [tok("job", {id: "merged"})]},
    );

    // when: the final counts are checked
    const report = replay(net, initial, [record], [
      new MarkingInvariant({cel: "count.gate == 1", scope: "quiescence"}),
      new MarkingInvariant({cel: "count.pool == 0 && count.out == 1", scope: "quiescence"}),
    ], real);

    // then: the read token stayed, both consumed tokens left, and the output landed
    assert.equal(report.ok, true);
  });

  it("splits a shared place in arc order and removes one of two equal tokens", () => {
    // given: read then consume on one place, and a separate one-of-two identical consume
    const shared = {
      name: "shared",
      places: [{name: "pool", accepts: ["job"]}],
      transitions: [{name: "take"}],
      arcs: [consume("pool", "take", {mode: "read"}), consume("pool", "take")],
    };
    const twins = {
      name: "twins",
      places: [{name: "pool", accepts: ["job"]}],
      transitions: [{name: "take"}],
      arcs: [consume("pool", "take")],
    };
    const same = tok("job", {id: "j1"});

    // when: the records are applied
    const split = replay(shared, {pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]}, [
      firing("take", {pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]}),
    ], [
      new PlaceEmpty({place: "pool", cel: 'id == "j1"'}),
      new PlaceEmpty({place: "pool", cel: 'id == "j2"'}),
    ], real);
    const oneLeft = replay(twins, {pool: [same, tok("job", {id: "j1"})]}, [
      firing("take", {pool: [tok("job", {id: "j1"})]}),
    ], [new MarkingInvariant({cel: "count.pool == 1", scope: "quiescence"})], real);

    // then: j1 was the read slice, and one of the two equal tokens remains
    assert.equal(split.violations.length, 1);
    assert.ok(split.violations[0].message.includes('id == "j1"'));
    assert.equal(oneLeft.ok, true);
  });

  it("leaves the marking unchanged for a status other than completed", () => {
    // given: a failed firing that would otherwise consume and deposit
    const net = {
      name: "pipe",
      places: [
        {name: "raw", accepts: ["job"]},
        {name: "loaded", accepts: ["job"]},
      ],
      transitions: [{name: "advance"}],
      arcs: [consume("raw", "advance"), produce("advance", "loaded")],
    };
    const report = replay(
      net,
      {raw: [tok("job", {id: "j1"})]},
      [firing("advance", {raw: [tok("job", {id: "j1"})]}, {raw: [tok("job", {id: "j9"})], loaded: [tok("job", {id: "j1"})]}, "failed")],
      [
        new MarkingInvariant({cel: "count.raw == 1 && count.loaded == 0", scope: "always"}),
        new EventuallyReaches({source: "raw", targets: ["loaded"], key: "id"}),
      ],
      real,
    );

    // then: the failed output is not an entrant and the token is still in raw
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].kind, "eventually-reaches");
    assert.ok(report.violations[0].message.includes("= 'j1'"));
    assert.equal(report.violations[0].message.includes("j9"), false);
  });

  it("appends an injection and replaces on kind update", () => {
    // given: a clock that is replaced, and a shelf that receives two injections
    const clock = {name: "clock", places: [{name: "clock", accepts: ["tick"]}], transitions: [], arcs: []};
    const shelf = {name: "box", places: [{name: "shelf", accepts: ["job"]}], transitions: [], arcs: []};
    const replaced = replay(
      clock,
      {clock: [tok("tick", {now: 1})]},
      [injection("clock", [tok("tick", {now: 2})], "update")],
      [
        new PlaceEmpty({place: "clock", cel: "now == 1"}),
        new MarkingInvariant({cel: "count.clock == 1", scope: "quiescence"}),
      ],
      real,
    );
    const appended = replay(
      shelf,
      {},
      [injection("shelf", [tok("job")]), injection("shelf", [tok("job")])],
      [new MarkingInvariant({cel: "count.shelf == 2", scope: "quiescence"})],
      real,
    );

    // then: update did not accumulate, and inject did
    assert.equal(replaced.ok, true);
    assert.equal(appended.ok, true);
  });

  it("ignores an inhibit arc and extra record fields", () => {
    // given: an inhibit arc declared before the consume arc
    const net = {
      name: "hold",
      places: [
        {name: "gate", accepts: ["flag"]},
        {name: "pool", accepts: ["job"]},
      ],
      transitions: [{name: "take"}],
      arcs: [consume("gate", "take", {type: "flag", mode: "inhibit"}), consume("pool", "take")],
    };
    const record = {...firing("take", {pool: [tok("job", {id: "j1"})]}), sequence: 99, note: "ignored"};

    // when: the consume token is the only recorded input
    const report = replay(net, {gate: [tok("flag")], pool: [tok("job", {id: "j1"})]}, [record], [
      new MarkingInvariant({cel: "count.pool == 0 && count.gate == 1", scope: "quiescence"}),
    ], real);

    // then: the inhibit arc took no slice and the gate token stayed
    assert.equal(report.ok, true);
  });

  it("rejects a stream that does not fit the net or the marking", () => {
    // given: read and consume arcs that expect two pool tokens
    const net = {
      name: "take",
      places: [{name: "pool", accepts: ["job"]}],
      transitions: [{name: "take"}],
      arcs: [consume("pool", "take", {mode: "read"}), consume("pool", "take")],
    };
    const fewer = () => replay(net, {pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"})]}, [
      firing("take", {pool: [tok("job", {id: "j1"})]}),
    ]);
    const more = () => replay(net, {pool: [tok("job", {id: "j1"})]}, [
      firing("take", {pool: [tok("job", {id: "j1"}), tok("job", {id: "j2"}), tok("job", {id: "j3"})]}),
    ]);
    const consumeOnly = {
      ...net,
      arcs: [consume("pool", "take")],
    };
    const absent = () => replay(consumeOnly, {pool: [tok("job", {id: "j1"})]}, [
      firing("take", {pool: [tok("job", {id: "j2"})]}),
    ]);

    // then: each mismatch is a programmer error, not a finding
    assert.throws(fewer, (error) => {
      assert.equal(error instanceof PropertyError, true);
      assert.equal(
        error.message,
        "record for transition 'take' carries fewer inputTokens for place 'pool' than the net's binding arcs require — the stream does not match this net",
      );
      return true;
    });
    assert.throws(more, (error) => {
      assert.equal(error instanceof PropertyError, true);
      assert.equal(
        error.message,
        "record for transition 'take' carries more inputTokens for place 'pool' than the net's binding arcs account for — the stream does not match this net",
      );
      return true;
    });
    assert.throws(absent, (error) => {
      assert.equal(error instanceof PropertyError, true);
      assert.equal(
        error.message,
        "record consumed a token absent from place 'pool' — the stream does not match this net/marking",
      );
      return true;
    });
  });
});

describe("report order and programmer errors", () => {
  it("walks capacity, always, firing binding, then quiescence, then eventually-reaches", () => {
    // given: a capacity bound, an always emptiness check, a binding, a final invariant, and a reach
    const net = {
      name: "order",
      places: [
        {name: "shelf", accepts: ["job"], capacityPerColorKey: {key: "id", max: 1}},
        {name: "tag", accepts: ["job"]},
        {name: "bin", accepts: ["job"]},
      ],
      transitions: [{name: "move"}],
      arcs: [consume("shelf", "move"), consume("tag", "move"), produce("move", "bin")],
    };
    const initial = {
      shelf: [tok("job", {id: "a"}), tok("job", {id: "a"})],
      tag: [tok("job", {id: "b"})],
    };
    const records = [
      firing("move", {shelf: [tok("job", {id: "a"})], tag: [tok("job", {id: "b"})]}),
      injection("shelf", [tok("job", {id: "a"})]),
    ];

    // when: the replay is checked
    const report = replay(net, initial, records, [
      new PlaceEmpty({place: "shelf", scope: "always"}),
      new FiringBinding({transition: "move", key: "id"}),
      new MarkingInvariant({cel: "count.shelf == 0", scope: "quiescence"}),
      new EventuallyReaches({source: "shelf", targets: ["bin"], key: "id"}),
    ], real);

    // then: findings follow the walk, and the end-of-replay step is absent
    assert.deepEqual(
      report.violations.map((item) => ({kind: item.kind, step: item.step, place: item.place})),
      [
        {kind: "at-most-n", step: null, place: "shelf"},
        {kind: "place-empty", step: null, place: "shelf"},
        {kind: "place-empty", step: 0, place: "shelf"},
        {kind: "firing-binding", step: 0, place: null},
        {kind: "at-most-n", step: 1, place: "shelf"},
        {kind: "place-empty", step: 1, place: "shelf"},
        {kind: "marking-invariant", step: null, place: null},
        {kind: "eventually-reaches", step: null, place: "shelf"},
      ],
    );
  });

  it("rejects a replay-only property before checking the marking", () => {
    // given: a stepwise predicate ahead of a replay-only property, and a throwing adapter
    const net = shelfNet();
    let calls = 0;
    const adapter = {
      compile(source) {
        calls += 1;
        return source;
      },
      evaluate() {
        calls += 1;
        return true;
      },
    };

    // when / then: the checker raises and does not evaluate
    assert.throws(
      () => marking(net, {shelf: [tok("job", {id: "a"}), tok("job", {id: "a"})]}, [
        new PlaceEmpty({place: "shelf", cel: "true", scope: "always"}),
        new EventuallyReaches({source: "shelf", targets: ["shelf"], key: "id"}),
      ], adapter),
      (error) => {
        assert.equal(error instanceof PropertyError, true);
        assert.equal(error.name, "PropertyError");
        assert.equal(error.message, "EventuallyReaches is a replay-only property; use checkReplay");
        return true;
      },
    );
    assert.throws(
      () => marking(net, {}, [new FiringBinding({transition: "move", key: "id"})]),
      (error) => {
        assert.equal(error.message, "FiringBinding is a replay-only property; use checkReplay");
        return true;
      },
    );
    assert.equal(calls, 0);
  });
});
