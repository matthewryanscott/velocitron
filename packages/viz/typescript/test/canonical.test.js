import assert from "node:assert/strict";
import test from "node:test";

import {renderCanonicalJson} from "../dist/index.js";

test("compact canonical JSON keeps primitive spellings and UTF-16 key order", () => {
  // given: nested values whose keys and numbers have a canonical spelling
  const value = {
    "\ue000": 2,
    "😀": [{é: "雪", a: -0}, 1e-7],
  };

  // when: rendered without indentation
  const compact = renderCanonicalJson(value);

  // then: arrays stay in order and object keys sort by UTF-16 code units
  assert.equal(compact, '{"😀":[{"a":0,"é":"雪"},1e-7],"\ue000":2}');
});

test("indented canonical JSON changes whitespace only", () => {
  // given: the same primitives the pretty profile spells
  const value = {
    z: 1,
    array: [-0, 0.000001, 1e-7, 4.5, {é: "雪"}],
  };

  // when: rendered at two spaces, and at zero spaces
  const pretty = renderCanonicalJson(value, 2);
  const flat = renderCanonicalJson({b: 1, a: 2}, 0);

  // then: colons have a space, keys are sorted, and the compact spelling is unchanged
  assert.equal(
    pretty,
    [
      "{",
      '  "array": [',
      "    0,",
      "    0.000001,",
      "    1e-7,",
      "    4.5,",
      "    {",
      '      "é": "雪"',
      "    }",
      "  ],",
      '  "z": 1',
      "}",
    ].join("\n"),
  );
  assert.equal(flat, '{\n"a": 2,\n"b": 1\n}');
  assert.throws(() => renderCanonicalJson(value, -1), /nonnegative/);
});
