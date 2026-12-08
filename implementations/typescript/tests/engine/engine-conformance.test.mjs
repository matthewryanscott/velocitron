import {execFileSync} from "node:child_process";
import {readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {createDefaultCelAdapter} from "@velocitron/cel";
import * as engine from "@velocitron/engine";
import {InMemoryJournal} from "@velocitron/journal";
import * as netbase from "@velocitron/netbase";
import {replayRun} from "@velocitron/replay";
import {hasMetadata, stripMetadata, walkDocument} from "./engine-walk.mjs";
import {PYTHON} from "./python.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CORPUS = `${ROOT}/packages/spec/conformance/engine`;
const PETRINET = `${ROOT}/packages/spec/conformance/petrinet`;
const UPDATE_DIVERGED = Boolean(process.env.VELOCITRON_UPDATE_DIVERGED);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function netFiles() {
  const found = [];
  for (const directory of readdirSync(PETRINET).sort()) {
    const full = `${PETRINET}/${directory}`;
    if (!statSync(full).isDirectory()) continue;
    for (const name of readdirSync(full).sort()) {
      if (name.endsWith(".net.json")) found.push(`${directory}/${name}`);
    }
  }
  return found;
}

function slug(relative) {
  return relative.replaceAll("/", "__").replace(/\.net\.json$/, "");
}

const PROBES = {
  "no-symbolic-advance": () => {
    expect(engine.symbolicOutputs).toBeUndefined();
    expect(engine.OutputProvider).toBeUndefined();
  },
  "no-unreserve": () => {
    expect(engine.Engine.prototype.unreserve).toBeUndefined();
  },
  "no-explain-enablement": () => {
    expect(engine.Engine.prototype.explainEnablement).toBeUndefined();
  },
  "replay-throws": () => {
    expect(() => replayRun()).toThrow(/no tape replay/i);
  },
  "no-net-sha256": () => {
    expect(netbase.netSha256).toBeUndefined();
    expect(netbase.netDocument).toBeUndefined();
  },
  "memory-journal-drops-trace": () => {
    const journal = new InMemoryJournal();
    expect(journal.recordTrace).toBeUndefined();
    expect(journal.recordNetRevision).toBeUndefined();
  },
  "cel-mixed-literal": () => {
    const python = execFileSync(PYTHON, ["-c", `
from velocitron_cel import get_default_adapter
adapter = get_default_adapter()
print("true" if adapter.eval(adapter.compile("1 == 1.0"), {}) is True else "false")
`], {encoding: "utf8"}).trim();
    const adapter = createDefaultCelAdapter();
    expect(python).toBe("true");
    expect(() => adapter.evaluate(adapter.compile("1 == 1.0"), {})).toThrow();
  },
};

describe("engine conformance walks", () => {
  const standard = readJson(`${CORPUS}/standard-net.json`);
  const skipped = new Map(
    readJson(`${CORPUS}/nets/skipped.json`).map((entry) => [entry.net, entry.error]),
  );

  it.each(netFiles())("%s matches the Python walk", (relative) => {
    // given: the shared seeding rule and the Python golden
    const document = readJson(`${PETRINET}/${relative}`);
    let walk;
    let failed = null;
    try {
      walk = walkDocument(document, standard);
    } catch (error) {
      failed = `${error.name}: ${error.message}`;
    }
    // when: TypeScript walks the net
    if (skipped.has(relative)) {
      // then: a net Python cannot parse still cannot be walked here
      expect(failed).not.toBeNull();
      return;
    }
    expect(failed).toBeNull();
    // then: firing sequence, statuses, errors, outputs, kinds, and the marking match
    expect(walk).toEqual(readJson(`${CORPUS}/nets/${slug(relative)}.expected.walk.json`));
  });

  const caseDirs = readdirSync(`${CORPUS}/cases`).filter((name) =>
    statSync(`${CORPUS}/cases/${name}`).isDirectory(),
  ).sort();

  it.each(caseDirs)("%s matches the Python walk unless its waiver says otherwise", (name) => {
    // given: one behavior case and its golden
    const directory = `${CORPUS}/cases/${name}`;
    const caseFile = readJson(`${directory}/case.json`);
    const walk = walkDocument(readJson(`${directory}/${caseFile.net}`), caseFile);
    const golden = readJson(`${directory}/expected.walk.json`);
    const waiver = caseFile.waiver;
    // when: TypeScript walks the same case
    if (!waiver) {
      // then: it matches the Python golden
      expect(walk).toEqual(golden);
      return;
    }
    if (waiver.kind === "field") {
      expect(waiver.path).toBe("metadata.maturedBy");
      expect(hasMetadata(golden, "maturedBy")).toBe(waiver.python === "present");
      expect(hasMetadata(walk, "maturedBy")).toBe(waiver.typescript === "present");
      expect(stripMetadata(walk, "maturedBy")).toEqual(stripMetadata(golden, "maturedBy"));
      return;
    }
    if (waiver.kind === "diverges") {
      const divergedPath = `${directory}/expected.diverged.json`;
      if (UPDATE_DIVERGED) writeFileSync(divergedPath, `${JSON.stringify(walk, null, 2)}\n`);
      const diverged = readJson(divergedPath);
      // then: the recorded difference is still there, and this side matches its own golden
      expect(walk).toEqual(diverged);
      expect(diverged).not.toEqual(golden);
      return;
    }
    throw new Error(`${name} has an unknown waiver kind ${waiver.kind}`);
  });
});

describe("waived engine differences stay visible", () => {
  const features = readJson(`${CORPUS}/features.json`);

  it("runs a probe for every waived feature that has no walk case", async () => {
    // given: the waiver list
    const missing = [];
    for (const entry of features.waived) {
      if (entry.case) continue;
      const probe = PROBES[entry.probe];
      if (probe === undefined) missing.push(entry.feature);
      else await probe();
    }
    // then: each waiver still points at a difference, or the probe is missing
    expect(missing).toEqual([]);
  });
});
