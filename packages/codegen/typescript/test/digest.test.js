import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

import {canonicalNetJson, netDocument, netSha256} from "../dist/index.js";
import {sha256Hex} from "../dist/sha256.js";
import {compilePetrinetText, parseNet} from "../../../petrinet/typescript/dist/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const pythonCandidates = [
  join(repoRoot, "implementations/python/.venv/bin/python"),
  join(repoRoot, "packages/codegen/python/.venv/bin/python"),
];
const python = pythonCandidates.find((candidate) => existsSync(candidate)) ?? "python3";

const SEED_PLANT_SHA256 =
  "37f2bd3a0580fd6e5eee4102bf158516752e06939a620e5eaca4853d781f7b80";

const SEED_PLANT = `net seed_plant "Seed -> Plant: one seed token per captured seed, hub awake as a flag token"

// Happy path
(captured) -seed-> [start_upload] -seed-> (uploading)
(uploading) -seed-> [finish_upload] -seed-> (stored)
(stored) -seed-> [plant] -seed-> (planted)

// The hub must be awake to receive an upload (read arc: the flag stays)
(hub_awake) -hub->? [start_upload]

// Hub asleep: park the seed; wake it back up when the hub is awake again
(captured) -seed-> [park] -seed-> (queued)
(hub_awake) -hub->0 [park]
(queued) -seed-> [unpark] -seed-> (captured)
(hub_awake) -hub->? [unpark]

// Upload failed: the handler routes the seed to \`failed\` instead of \`stored\`.
// A seed that has used 5 attempts stays in \`failed\` (dead letter) until a person acts.
[finish_upload] -seed-> (failed)
@retry_in: (failed) -seed-> [retry] -seed-> (captured)

[start_upload] handler "begin_upload"
[finish_upload] handler "finish_upload"
[plant] handler "plant_seed"
[retry] handler "bump_attempts"
@retry_in predicate cel "attempts < 5"
`;

function filesUnder(root, accept) {
  const found = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (accept(name)) found.push(path);
    }
  };
  walk(root);
  return found;
}

function labelOf(job) {
  if (job.kind === "path") return job.path.slice(repoRoot.length + 1);
  return job.name;
}

function typescriptDigest(job) {
  const text = job.kind === "path" ? readFileSync(job.path, "utf8") : job.text;
  const name = job.kind === "path" ? job.path.split("/").pop() : job.name;
  const json = job.kind === "path" ? job.path.endsWith(".json") : job.kind === "json";
  try {
    const document = json
      ? JSON.parse(text)
      : compilePetrinetText(text, name);
    if (!json && document.documentKind !== "net") return {skip: "composition"};
    const net = parseNet(json ? document : document.document);
    const canonical = canonicalNetJson(net);
    return {net, canonical, sha: netSha256(net)};
  } catch (error) {
    const caught = error instanceof Error ? error : new Error(String(error));
    return {error: `${caught.name}: ${caught.message}`};
  }
}

function pythonDigests(jobs) {
  const script = `
import json, sys
from pathlib import Path
from velocitron_codegen import canonical_net_json, net_sha256
from velocitron_petrinet import compile_petrinet_text, parse_net

def digest(kind, name, text):
    try:
        document = json.loads(text) if kind == "json" else compile_petrinet_text(text, name)
        if not isinstance(document, dict) or "places" not in document:
            return {"skip": "composition"}
        net = parse_net(document)
    except Exception as error:
        return {"error": type(error).__name__ + ": " + str(error)}
    return {"sha": net_sha256(net), "canonical": canonical_net_json(net)}

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    job = json.loads(raw)
    if job["kind"] == "path":
        path = Path(job["path"])
        text = path.read_text(encoding="utf-8")
        kind = "json" if path.suffix == ".json" else "petrinet"
        name = path.name
    else:
        text = job["text"]
        kind = job["kind"]
        name = job["name"]
    sys.stdout.write(json.dumps(digest(kind, name, text), ensure_ascii=False) + "\\n")
`;
  const output = execFileSync(python, ["-c", script], {
    input: `${jobs.map((job) => JSON.stringify(job)).join("\n")}\n`,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return output.trim().split("\n").map((line) => JSON.parse(line));
}

test("sha256 matches the platform digest for several block sizes", () => {
  // given: empty, short, and multi-block messages
  const samples = [
    new Uint8Array(),
    new TextEncoder().encode("abc"),
    new Uint8Array(1000).fill(0x61),
    new Uint8Array([0, 255, 128]),
    new TextEncoder().encode("雪"),
  ];

  // when / then: the local digest is the platform sha256
  for (const bytes of samples) {
    assert.equal(sha256Hex(bytes), createHash("sha256").update(bytes).digest("hex"));
  }
});

test("netDocument omits a consume arc's default mode and weight", () => {
  // given: a parsed net whose consume arcs use defaults and non-defaults
  const net = parseNet({
    name: "omit",
    places: [
      {name: "src", accepts: ["job"]},
      {
        name: "held",
        accepts: ["job"],
        capacityPerColorKey: {key: ["account", "copy"], max: 2},
      },
    ],
    transitions: [{name: "go", handler: "go"}, {name: "hold"}],
    arcs: [
      {
        from: {place: "src"},
        to: {transition: "go"},
        consume: {type: "job", mode: "consume", weight: 1},
      },
      {
        from: {place: "held"},
        to: {transition: "hold"},
        consume: {type: "job", mode: "read", weight: 2, predicate: {cel: "true"}},
      },
      {
        from: {transition: "go"},
        to: {place: "held"},
        produce: {type: "job", destination: "held"},
      },
    ],
  });

  // when: the net is written back to a document and parsed again
  const document = netDocument(net);
  const again = parseNet(document);

  // then: defaults are absent, non-defaults remain, and the net is unchanged
  assert.equal(document.arcs[0].consume.mode, undefined);
  assert.equal(document.arcs[0].consume.weight, undefined);
  assert.equal(document.arcs[0].consume.type, "job");
  assert.equal(document.arcs[1].consume.mode, "read");
  assert.equal(document.arcs[1].consume.weight, 2);
  assert.deepEqual(document.places[1].capacityPerColorKey.key, ["account", "copy"]);
  assert.deepEqual(again, net);
  assert.equal(canonicalNetJson(net).endsWith("\n"), true);
  assert.match(canonicalNetJson(net), /\n {2}"arcs"/);
});

test("netSha256 of a parsed net matches Python, including seed_plant", () => {
  // given: seed_plant, the example nets, and the conformance net documents
  const jobs = [
    {kind: "petrinet", name: "seed_plant.petrinet", text: SEED_PLANT},
    ...filesUnder(join(repoRoot, "examples"), (name) => name.endsWith(".petrinet")).map(
      (path) => ({kind: "path", path}),
    ),
    ...filesUnder(
      join(repoRoot, "packages/spec/conformance/petrinet"),
      (name) => name.endsWith(".net.json"),
    ).map((path) => ({kind: "path", path})),
  ];
  const fromPython = pythonDigests(jobs);
  let sawMode = false;
  let sawWeight = false;
  let compared = 0;

  // when: each document is hashed on both sides
  jobs.forEach((job, index) => {
    const label = labelOf(job);
    const ts = typescriptDigest(job);
    const py = fromPython[index];
    if (ts.skip && py.skip) return;
    if (ts.error && py.error) return;
    assert.equal(ts.error, undefined, `${label} TypeScript: ${ts.error ?? ""}`);
    assert.equal(py.error, undefined, `${label} Python: ${py.error ?? ""}`);
    assert.equal(py.skip, undefined, label);
    compared += 1;
    // then: the pretty bytes, the digest, and the parsed net match
    assert.equal(ts.canonical, py.canonical, label);
    assert.equal(ts.sha, py.sha, label);
    assert.equal(
      ts.sha,
      createHash("sha256").update(ts.canonical, "utf8").digest("hex"),
      label,
    );
    assert.equal(ts.sha.length, 64);
    assert.deepEqual(parseNet(netDocument(ts.net)), ts.net, label);
    assert.deepEqual(parseNet(JSON.parse(ts.canonical)), ts.net, label);
    for (const arc of ts.net.arcs) {
      if (arc.consume === undefined) continue;
      if (arc.consume.mode !== "consume") sawMode = true;
      if (arc.consume.weight !== 1) sawWeight = true;
    }
    if (job.name === "seed_plant.petrinet") {
      assert.equal(ts.sha, SEED_PLANT_SHA256);
    }
  });

  // then: the checked set actually contains non-default consume arcs
  assert.ok(compared > 15);
  assert.equal(sawMode, true);
  assert.equal(sawWeight, true);
});
