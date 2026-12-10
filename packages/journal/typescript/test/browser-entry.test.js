import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

function walk(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const text = readFileSync(file, "utf8");
  const found = [file];
  for (const match of text.matchAll(/from\s*["'](\.[^"']+)["']/g)) {
    found.push(...walk(resolve(dirname(file), match[1]), seen));
  }
  return found;
}

test("the browser entry imports no Node builtin and no Node journal adapter", () => {
  // given: the built package root
  const files = walk(resolve(DIST, "index.js"));
  const names = files.map((file) => file.slice(DIST.length));

  // when: the import graph is read
  const sources = files.map((file) => readFileSync(file, "utf8"));

  // then: sqlite, JSONL, and Node globals stay off this entry
  assert.equal(names.includes("indexeddb.js"), true);
  assert.equal(names.includes("sqlite.js"), false);
  assert.equal(names.includes("jsonl.js"), false);
  assert.equal(names.includes("node.js"), false);
  for (const source of sources) {
    assert.equal(source.includes("node:"), false);
    assert.equal(/\brequire\s*\(/.test(source), false);
    assert.equal(source.includes("__dirname"), false);
    assert.equal(source.includes("__filename"), false);
    assert.equal(/\bprocess\./.test(source), false);
    assert.equal(/\bBuffer\b/.test(source), false);
  }
});
