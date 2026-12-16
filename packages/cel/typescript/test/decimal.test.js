import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {CelCompileError, createDefaultCelAdapter} from "../dist/index.js";

describe("leading-dot decimals", () => {
  const adapter = createDefaultCelAdapter();

  it("reads signed fractions and exponents as doubles", () => {
    // given: several fractions and a field on an object
    const source = "[.5 + .25, -.5e+1, (.125E-1), data.amount - .5]";
    // when: the adapter evaluates the expression
    const result = adapter.evaluate(adapter.compile(source), {data: {amount: 1.5}});
    // then: the field access and each fraction keep their values
    assert.deepEqual(result, [0.75, -5, 0.0125, 1]);
  });

  it("leaves decimal text in strings and comments alone", () => {
    // given: quoted dots and a comment with an unmatched quote before a fraction
    const source = `['.5', "a\\\".6", r'.7', '''.8''', // '.9
      .25, 1.5]`;
    // when: the adapter evaluates the list
    const result = adapter.evaluate(adapter.compile(source), {});
    // then: only the unquoted fraction needs a leading zero
    assert.deepEqual(result, [".5", 'a".6', ".7", ".8", 0.25, 1.5]);
  });

  it("rejects malformed numbers and numeric field names", () => {
    // given: invalid syntax alongside a valid fraction
    for (const invalid of ["1.2.3", "1e-.5", "..5", ".5e+", ".5u", "data.5", "data .5"]) {
      // when: the adapter compiles the expression
      const compile = () => adapter.compile(`[.25, ${invalid}]`);
      // then: the syntax error still stops compilation
      assert.throws(compile, CelCompileError, invalid);
    }
  });
});
