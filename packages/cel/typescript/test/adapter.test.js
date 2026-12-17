import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CelCompileError,
  CelEvaluationError,
  createDefaultCelAdapter,
} from "../dist/index.js";

describe("DefaultCelAdapter", () => {
  it("compiles once by exact source and evaluates synchronously", () => {
    // given: one adapter and one predicate
    const adapter = createDefaultCelAdapter();
    // when: the same source is compiled twice and evaluated
    const first = adapter.compile("n >= 1");
    const second = adapter.compile("n >= 1");
    const enabled = adapter.evaluate(first, {n: 1});
    const disabled = adapter.evaluate(first, {n: 0});
    // then: the program object is reused and the predicate sees JSON numbers
    assert.equal(second, first);
    assert.equal(enabled, true);
    assert.equal(disabled, false);
    assert.equal(typeof first, "object");
    assert.deepEqual(Reflect.ownKeys(first), []);
  });

  it("promotes safe JSON integers for portable CEL arithmetic", () => {
    // given: a missing field and integer arithmetic over nested JSON
    const adapter = createDefaultCelAdapter();
    const missing = adapter.compile("missing.field");
    const arithmetic = adapter.compile("n + 1");
    const cadence = adapter.compile("clock.now >= latch.fired_at + latch.cadence_s");
    // when: each program is evaluated
    // then: a missing field fails, and safe integers cross back as JSON numbers
    assert.throws(() => adapter.evaluate(missing, {}), CelEvaluationError);
    assert.equal(adapter.evaluate(arithmetic, {n: 1}), 2);
    assert.equal(
      adapter.evaluate(cadence, {
        clock: {now: 300},
        latch: {cadence_s: 300, fired_at: 0},
      }),
      true,
    );
  });

  it("normalizes compile errors without exposing backend instances", () => {
    // given: a source that is not CEL
    const adapter = createDefaultCelAdapter();
    // when: it is compiled
    // then: the failure is a frozen compile diagnostic
    assert.throws(
      () => adapter.compile("value.("),
      (error) => {
        assert.ok(error instanceof CelCompileError);
        assert.equal(error.diagnostic.phase, "compile");
        assert.equal(typeof error.diagnostic.code, "string");
        assert.ok(error.diagnostic.summary.length > 0);
        assert.equal("cause" in error, false);
        assert.equal(Object.isFrozen(error.diagnostic), true);
        return true;
      },
    );
  });

  it("rejects non-JSON contexts and programs from another adapter", () => {
    // given: two adapters and a program from the first
    const first = createDefaultCelAdapter();
    const second = createDefaultCelAdapter();
    const program = first.compile("value");
    // when: the context is not JSON, and the other adapter is given the program
    // then: both failures name the boundary they crossed
    assert.throws(
      () => first.evaluate(program, {value: new Date()}),
      (error) => error instanceof CelEvaluationError && error.diagnostic.code === "invalid_context",
    );
    assert.throws(
      () => second.evaluate(program, {value: true}),
      (error) => error instanceof CelEvaluationError && error.diagnostic.code === "invalid_program",
    );
  });

  it("keeps numeric keys distinct from strings with the same digits", () => {
    // given: two CEL keys that would share a JSON property name
    const adapter = createDefaultCelAdapter();
    const map = "{1: 'number', '1': 'string'}";
    // when: CEL reads each entry before the result crosses the JSON boundary
    const values = adapter.evaluate(adapter.compile(`[${map}[1], ${map}['1']]`), {});
    // then: both entries survive, but JSON cannot represent the map itself
    assert.deepEqual(values, ["number", "string"]);
    assert.throws(() => adapter.evaluate(adapter.compile(map), {}), CelEvaluationError);
    assert.deepEqual({...adapter.evaluate(adapter.compile("{1: 'number'}"), {})}, {"1": "number"});
  });

  it("accepts map and list literals that mix binding values with literals", () => {
    // given: a map and a list that mix literals with a bound value
    const adapter = createDefaultCelAdapter();
    const mapped = adapter.compile("{'kind': 'held', 'delivery': binding.pending[0].id, 'attempt': 1}");
    const listed = adapter.compile("[1, 'a', binding.pending[0].id]");
    const context = {binding: {pending: [{id: "d-1"}]}};
    // when: both are evaluated
    const mapResult = adapter.evaluate(mapped, context);
    const listResult = adapter.evaluate(listed, context);
    // then: both match the Python adapter's values. Map results use a null prototype.
    assert.deepEqual({...mapResult}, {kind: "held", delivery: "d-1", attempt: 1});
    assert.equal(Object.getPrototypeOf(mapResult), null);
    assert.deepEqual(listResult, [1, "a", "d-1"]);
  });

  it("normalizes nested safe integers and rejects non-JSON results", () => {
    // given: nested integers, a fractional number, and results outside JSON
    const adapter = createDefaultCelAdapter();
    const nested = adapter.compile("outer.values[0] + outer.values[1].amount + 1");
    const fraction = adapter.compile("n + 0.25");
    const rows = adapter.compile("[[n + 1], [n + 2], [n + 3]]");
    const unsafe = adapter.compile("9007199254740992");
    const bytes = adapter.compile("b'abc'");
    // when: each is evaluated
    const sum = adapter.evaluate(nested, {outer: {values: [2, {amount: 3}]}});
    const decimal = adapter.evaluate(fraction, {n: 1.5});
    const table = adapter.evaluate(rows, {n: 4});
    // then: safe integers stay JSON numbers, and unsafe results are evaluation errors
    assert.equal(sum, 6);
    assert.equal(typeof sum, "number");
    assert.equal(decimal, 1.75);
    assert.deepEqual(table, [[5], [6], [7]]);
    assert.throws(
      () => adapter.evaluate(unsafe, {}),
      (error) => error instanceof CelEvaluationError && error.diagnostic.code === "invalid_result",
    );
    assert.throws(() => adapter.evaluate(bytes, {}), CelEvaluationError);
  });

  it("compares mixed numeric scalars and returns uints as JSON numbers", () => {
    // given: scalar comparisons, a size comparison, and uint conversions
    const adapter = createDefaultCelAdapter();
    // when: each is evaluated
    // then: the comparisons are true, and uint results come back as JSON numbers
    assert.equal(adapter.evaluate(adapter.compile("1 == 1.0"), {}), true);
    assert.equal(adapter.evaluate(adapter.compile("1u == 1"), {}), true);
    assert.equal(adapter.evaluate(adapter.compile('size("abc") == 3.0'), {}), true);
    assert.equal(adapter.evaluate(adapter.compile("1u"), {}), 1);
    assert.equal(adapter.evaluate(adapter.compile("int(1u)"), {}), 1);
    assert.equal(adapter.evaluate(adapter.compile("uint(5)"), {}), 5);
  });

  it("compares nested lists and promotes only the pairs that contain doubles", () => {
    // given: adjacent integers that round to the same double
    const adapter = createDefaultCelAdapter();
    const cases = [
      ["[1] == [1.0]", true],
      ["[[1]] == [[1.0]]", true],
      ["[[1]] == [[1]]", true],
      ["[['a']] == [['a']]", true],
      ["([[-1, 2u], [3.5]]) != [[-1.0, 2], [3.5]]", false],
      ["[1u, 2.0] != [2, 1]", true],
      ["[1] == [1.0, 2.0]", false],
      ["[9007199254740993, 1u] == [9007199254740992.0, 1]", true],
      ["[9007199254740993, 1] == [9007199254740992u, 1.0]", false],
    ];
    // when: each list comparison runs
    for (const [source, expected] of cases) {
      // then: each pair uses scalar numeric equality without changing list order or length
      assert.equal(adapter.evaluate(adapter.compile(source), {}), expected, source);
    }
  });

  it("checks numeric membership against each candidate without rounding integer pairs", () => {
    // given: literal and bound values in lists of different numeric types
    const adapter = createDefaultCelAdapter();
    const cases = [
      ["x in [1.0, 2.0]", true],
      ["3.0 in [1, 2, 3]", true],
      ["-(2) in [1u, -2.0]", true],
      ["2u in [1.0, 3]", false],
      ["[1u] in [[2], [1.0]]", true],
      ["-0 in [0, 18446744073709551615u]", true],
      ["-1 in [18446744073709551615u, 1]", false],
      ["9223372036854775808u in [1u, 9223372036854775807]", false],
      ["9007199254740993 in [0, 9007199254740992.0]", true],
      ["9007199254740993 in [9007199254740992u, 1.0]", false],
      ["9007199254740993u in [9007199254740992.0]", true],
    ];
    // when: each membership test runs
    for (const [source, expected] of cases) {
      // then: a single numeric match suffices
      assert.equal(adapter.evaluate(adapter.compile(source), {x: 2}), expected, source);
    }
  });

  it("compares numeric map keys and values across types, even in nested literals", () => {
    // given: maps with mixed numeric keys and values
    const adapter = createDefaultCelAdapter();
    const cases = [
      ["{'k': 1} == {'k': 1.0}", true],
      ["{1: 'a'} == {1u: 'a'}", true],
      ["{1: 'a'} != {1u: 'b'}", true],
      ["{1: 1.0, 2u: 3u} == {2: 3.0, 1u: 1}", true],
      ["{'k': {1: 'a'}} == {'k': {1u: 'a'}}", true],
      ["[{1: 'a'}] == [{1u: 'a'}]", true],
      ["[[{1: 'a'}]] == [[{1u: 'a'}]]", true],
      ["[{1: 'a'}] == [{1u: 'b'}]", false],
      ["1u in {1: 'a'}", true],
      ["1.0 in {1: 'a'}", true],
      ["1 in {1u: 'a'}", true],
      ["9007199254740993 in {9007199254740992.0: 'a'}", true],
      ["9007199254740992.0 in {9007199254740993: 'a'}", true],
      ["2.0 in {1: 'a'}", false],
      ["double('NaN') in {1: 'a'}", false],
    ];
    // when: each comparison runs
    for (const [source, expected] of cases) {
      // then: numeric equality determines key matches and value equality
      assert.equal(adapter.evaluate(adapter.compile(source), {}), expected, source);
    }
  });

  it("preserves numeric key types during map iteration", () => {
    // given: maps with uint and int keys
    const adapter = createDefaultCelAdapter();
    const increment = adapter.compile("{1u: 'a'}.map(k, k + 1u)");
    const allInts = adapter.compile("{1: 1, 2u: 2}.all(i, type(i) == int)");
    // when: each macro visits the keys
    // then: uint arithmetic works and the mixed keys are not all ints
    assert.deepEqual(adapter.evaluate(increment, {}), [2]);
    assert.equal(adapter.evaluate(allInts, {}), false);
  });

  it("validates bound map keys and excludes reserved names", () => {
    // given: map literals with a key from the context
    const adapter = createDefaultCelAdapter();
    const contains = adapter.compile("k in {k: 1}");
    const size = adapter.compile("{k: 1, 'constructor': 2}.size()");
    // when: the bound key varies
    // then: objects fail and only the valid bound key counts
    assert.throws(() => adapter.evaluate(contains, {k: {}}), CelEvaluationError);
    assert.equal(adapter.evaluate(size, {k: 1}), 1);
    assert.equal(adapter.evaluate(size, {k: "name"}), 1);
  });

  it("requires a string key to index a JSON object", () => {
    // given: an object with an ordinary key and a key that looks like an integer
    const adapter = createDefaultCelAdapter();
    const lookup = adapter.compile("m[k]");
    const m = {name: "Ada", "1": "a"};
    // when: the key comes from the context
    // then: only strings can select these fields
    assert.equal(adapter.evaluate(lookup, {m, k: "name"}), "Ada");
    assert.equal(adapter.evaluate(lookup, {m, k: "1"}), "a");
    assert.throws(() => adapter.evaluate(lookup, {m, k: 1}), CelEvaluationError);
  });

  it("rejects empty integer input and int64 remainder overflow", () => {
    // given: two expressions that must not return zero
    const adapter = createDefaultCelAdapter();
    for (const source of ["int('')", "-9223372036854775808 % -1"]) {
      // when: the adapter evaluates the compiled expression
      const program = adapter.compile(source);
      // then: it reports an evaluation error
      assert.throws(() => adapter.evaluate(program, {}), CelEvaluationError, source);
    }
  });

  it("preserves an own __proto__ data member", () => {
    // given: an ordinary JSON context with an own __proto__ data member
    const adapter = createDefaultCelAdapter();
    const program = adapter.compile("payload");
    const context = JSON.parse('{"payload":{"__proto__":3}}');
    // when: CEL returns the object
    const result = adapter.evaluate(program, context);
    // then: the key remains own data on a null-prototype object
    assert.equal(Object.hasOwn(result, "__proto__"), true);
    assert.equal(Object.getPrototypeOf(result), null);
    assert.equal(result.__proto__, 3);
  });
});
