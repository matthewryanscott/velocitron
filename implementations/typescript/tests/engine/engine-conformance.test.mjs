import {readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {InMemoryJournal} from "@velocitron/journal";
import {hasMetadata, stripMetadata, walkDocument} from "./engine-walk.mjs";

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

describe("in-memory journal keeps optional records", () => {
  it("stores trace, net revision, and runtime records on one sequence", () => {
    // given: an empty memory journal
    const journal = new InMemoryJournal();

    // when: the optional channels are used
    journal.recordTrace({event: "handler_started", firingId: "lane/move/0"});
    journal.recordNetRevision({name: "lane"});
    journal.recordRuntime({event: "source_failed", detail: "down"});

    // then: they are kept, in arrival order
    expect(journal.records.map((record) => record.sequence)).toEqual([0, 1, 2]);
    expect(journal.records.map((record) => record.event ?? record.name)).toEqual([
      "handler_started",
      "lane",
      "source_failed",
    ]);
  });
});

describe("waived engine differences stay visible", () => {
  const features = readJson(`${CORPUS}/features.json`);
  const numeric = readJson(`${CORPUS}/../cel-numeric.json`);
  const byId = new Map(numeric.rows.map((row) => [row.id, row]));

  it("names a numeric row for every TypeScript difference that has no walk case", () => {
    // given: the waiver list and the shared numeric table
    const named = [];
    const problems = [];
    for (const entry of features.waived) {
      if (entry.case) continue;
      const rows = entry.rows;
      if (!Array.isArray(rows) || rows.length === 0) {
        problems.push(`${entry.feature} needs numeric rows`);
        continue;
      }
      for (const id of rows) {
        named.push(id);
        const row = byId.get(id);
        if (row === undefined) problems.push(`${entry.feature} names missing row ${id}`);
        else if (row.waive?.typescript === undefined) {
          problems.push(`${entry.feature} row ${id} no longer differs in TypeScript`);
        }
      }
    }
    const typescript = numeric.rows
      .filter((row) => row.waive?.typescript !== undefined)
      .map((row) => row.id);
    for (const id of typescript) {
      if (!named.includes(id)) problems.push(`${id} has no waived feature`);
    }
    // then: every remaining TypeScript difference is still named, and still differs
    expect(problems).toEqual([]);
    expect(new Set(named).size).toBe(named.length);
  });
});
