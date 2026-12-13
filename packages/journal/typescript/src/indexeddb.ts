/// <reference lib="dom" preserve="true" />

import type {FiringRecord, InjectionRecord, Journal} from "@velocitron/engine";

import {
  DEPOSIT_VIOLATION,
  FIRING,
  INJECTION,
  NET_REVISION,
  RUNTIME,
  TRACE,
} from "./kinds.js";
import type {StoredEvent} from "./replay.js";
import {stringifyRecord} from "./serialize.js";

/**
 * Durable journal for a browser, stored in IndexedDB.
 *
 * IndexedDB holds structured rows keyed by instance and sequence, the same
 * shape as the sqlite event log. A synchronous Origin Private File System
 * handle exists only inside a worker, and `Engine.settle` calls `recordFiring`
 * inline on the caller's thread, so this adapter buffers in memory and
 * commits on `flush()`.
 *
 * `record*` returns after the record is in `records()`. That record is
 * durable when the `flush()` that observed it resolves: the IndexedDB
 * transaction has completed. `close()` waits until the committed rows are
 * loaded, flushes, then closes the connection. Unflushed rows are dropped
 * if the page goes away before that. Open the same database name and
 * instance again with `openIndexedDbJournal` to load the committed rows
 * and continue the sequence. `readIndexedDbEvents` returns those rows for
 * `replayEvents`.
 *
 * `records()` and `record*` throw until `ready()` has loaded the committed
 * rows. `isReady` is false until that load finishes and stays true after
 * `close()`. A read after `close()` still returns the loaded rows,
 * including any row the close flushed.
 *
 * One writer per instance. A second opener does not see rows the first
 * writer has not flushed.
 */

const STORE = "events";
const INSTANCE_INDEX = "instance";
const DATABASE_VERSION = 1;

interface EventRow {
  instance: string;
  seq: number;
  kind: string;
  payload: string;
  recorded_at: string;
}

export interface IndexedDbJournalOptions {
  /** IndexedDB database name. One database may hold several instances. */
  readonly databaseName: string;
  /** Namespace of one net's log inside the database. */
  readonly instance: string;
  /**
   * Factory to open. The default is `globalThis.indexedDB`. Tests pass a
   * fake. Hosts without IndexedDB fail at `ready()`, not at import.
   */
  readonly indexedDB?: IDBFactory;
}

function requireName(value: string, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`IndexedDbJournal ${label} must be a non-empty string`);
  }
  return value;
}

function defaultFactory(): IDBFactory | undefined {
  const host = globalThis as typeof globalThis & {indexedDB?: IDBFactory};
  return host.indexedDB;
}

function resolveFactory(options: {readonly indexedDB?: IDBFactory}): IDBFactory | undefined {
  return options.indexedDB ?? defaultFactory();
}

function missingFactory(): Error {
  return new Error(
    "IndexedDbJournal requires indexedDB. Browsers provide it; pass options.indexedDB from a host that does not.",
  );
}

function requestError(error: DOMException | null, fallback: string): Error {
  return error ?? new Error(fallback);
}

function openDatabase(factory: IDBFactory, databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(databaseName, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) {
        const store = database.createObjectStore(STORE, {keyPath: ["instance", "seq"]});
        store.createIndex(INSTANCE_INDEX, "instance", {unique: false});
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(requestError(request.error, "IndexedDB open failed"));
    request.onblocked = () => reject(new Error(`IndexedDB open blocked for ${databaseName}`));
  });
}

function readRows(database: IDBDatabase, instance: string): Promise<EventRow[]> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).index(INSTANCE_INDEX).getAll(instance);
    request.onsuccess = () => {
      const rows = request.result as EventRow[];
      rows.sort((left, right) => left.seq - right.seq);
      resolve(rows);
    };
    request.onerror = () => reject(requestError(request.error, "IndexedDB read failed"));
  });
}

function readAllRows(database: IDBDatabase): Promise<EventRow[]> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as EventRow[]);
    request.onerror = () => reject(requestError(request.error, "IndexedDB read failed"));
  });
}

function commitRows(database: IDBDatabase, rows: readonly EventRow[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    for (const row of rows) store.add(row);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(requestError(transaction.error, "IndexedDB write failed"));
    transaction.onabort = () => reject(requestError(transaction.error, "IndexedDB write aborted"));
  });
}

function decode(row: EventRow): Record<string, unknown> {
  return {
    ...(JSON.parse(row.payload) as Record<string, unknown>),
    kind: row.kind,
    sequence: row.seq,
    recorded_at: row.recorded_at,
  };
}

function nextSequence(rows: readonly EventRow[]): number {
  return rows.reduce((max, row) => Math.max(max, row.seq), -1) + 1;
}

/** Open a ready journal. `record*` and `records()` are legal after this promise resolves. */
export async function openIndexedDbJournal(
  options: IndexedDbJournalOptions,
): Promise<IndexedDbJournal> {
  const journal = new IndexedDbJournal(options);
  await journal.ready();
  return journal;
}

/**
 * Committed events for one instance, in sequence order.
 *
 * The payload keeps an injection's own `inject` / `update` kind. The
 * channel kind is `StoredEvent.kind`. This is the `readEvents` shape, and
 * the input `replayEvents` expects.
 */
export async function readIndexedDbEvents(
  options: IndexedDbJournalOptions,
): Promise<StoredEvent[]> {
  const factory = resolveFactory(options);
  if (factory === undefined) throw missingFactory();
  const databaseName = requireName(options.databaseName, "databaseName");
  const instance = requireName(options.instance, "instance");
  const database = await openDatabase(factory, databaseName);
  try {
    const rows = await readRows(database, instance);
    return rows.map((row) => ({
      seq: row.seq,
      kind: row.kind,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
    }));
  } finally {
    database.close();
  }
}

/** Every instance that has at least one committed event. */
export async function knownIndexedDbInstances(
  options: Omit<IndexedDbJournalOptions, "instance">,
): Promise<string[]> {
  const factory = resolveFactory(options);
  if (factory === undefined) throw missingFactory();
  const databaseName = requireName(options.databaseName, "databaseName");
  const database = await openDatabase(factory, databaseName);
  try {
    const rows = await readAllRows(database);
    return [...new Set(rows.map((row) => row.instance))].sort();
  } finally {
    database.close();
  }
}

export class IndexedDbJournal implements Journal {
  readonly #databaseName: string;
  readonly #instance: string;
  readonly #factory: IDBFactory | undefined;
  #database: IDBDatabase | null = null;
  #rows: EventRow[] = [];
  #pending: EventRow[] = [];
  #sequence = 0;
  #ready = false;
  #opening: Promise<void> | null = null;
  #tail: Promise<void> = Promise.resolve();
  #closing = false;
  #closed = false;

  constructor(options: IndexedDbJournalOptions) {
    this.#databaseName = requireName(options.databaseName, "databaseName");
    this.#instance = requireName(options.instance, "instance");
    this.#factory = resolveFactory(options);
  }

  /**
   * Open the database and load committed rows.
   *
   * Sequence continues after the highest committed seq. Calling this twice
   * returns the same open.
   */
  ready(): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("IndexedDbJournal is closed"));
    if (this.#ready) return Promise.resolve();
    this.#opening ??= this.#open().catch((error: unknown) => {
      this.#opening = null;
      throw error;
    });
    return this.#opening;
  }

  /**
   * Commit every record accepted before this call.
   *
   * Resolves on IndexedDB `transaction.oncomplete`. Records accepted while
   * the commit is in flight stay buffered for a later flush. A rejected
   * flush leaves the failed batch buffered so the caller can retry.
   */
  async flush(): Promise<void> {
    await this.ready();
    if (this.#closed) throw new Error("IndexedDbJournal is closed");
    const batch = this.#pending.splice(0, this.#pending.length);
    if (batch.length === 0) {
      await this.#tail;
      return;
    }
    const database = this.#database;
    if (database === null) throw new Error("IndexedDbJournal has no database");
    const write = this.#tail.then(() => commitRows(database, batch));
    this.#tail = write.then(() => undefined, () => undefined);
    try {
      await write;
    } catch (error) {
      this.#pending = [...batch, ...this.#pending];
      throw error;
    }
  }

  /** Load committed rows if needed, flush, then close the connection. A second call does nothing. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closing = true;
    await this.flush();
    this.#closed = true;
    this.#database?.close();
    this.#database = null;
  }

  /**
   * Whether the committed rows have been loaded into memory.
   *
   * False until `ready()` finishes. True after that load, including after
   * `close()`. `close()` waits for the load, and `records()` still returns
   * those rows once the connection is closed. `ready()` rejects after
   * `close()`, and `record*` throws because the journal is closed, so this
   * flag is the read-side check.
   */
  get isReady(): boolean {
    return this.#ready;
  }

  /**
   * Accepted records, including rows `flush()` has not committed.
   *
   * Each object is a fresh copy: the payload plus `kind`, `sequence`, and
   * `recorded_at`. `kind` is the channel name, so an injection's own
   * `inject` / `update` is overwritten the same way `DurableJournal.records`
   * overwrites it. Replay from `readIndexedDbEvents` keeps that field.
   *
   * Throws until `ready()` has loaded the committed rows. `close()` waits
   * for that load, so a read after `close()` still returns the stored rows.
   */
  records(): ReadonlyArray<Record<string, unknown>> {
    if (!this.#ready) {
      throw new Error(
        "IndexedDbJournal is not ready; await ready() or openIndexedDbJournal() before reading records",
      );
    }
    return this.#rows.map((row) => decode(row));
  }

  recordFiring(record: FiringRecord): void {
    this.#append(FIRING, record);
  }

  recordDepositViolation(record: FiringRecord): void {
    this.#append(DEPOSIT_VIOLATION, record);
  }

  recordInjection(record: InjectionRecord): void {
    this.#append(INJECTION, record);
  }

  recordTrace(record: Readonly<Record<string, unknown>>): void {
    this.#append(TRACE, record);
  }

  recordRuntime(record: Readonly<Record<string, unknown>>): void {
    this.#append(RUNTIME, record);
  }

  recordNetRevision(netDocument: Readonly<Record<string, unknown>>): void {
    this.#append(NET_REVISION, netDocument);
  }

  async #open(): Promise<void> {
    if (this.#ready) return;
    if (this.#factory === undefined) throw missingFactory();
    const database = await openDatabase(this.#factory, this.#databaseName);
    const rows = await readRows(database, this.#instance);
    this.#database = database;
    this.#rows = rows;
    this.#sequence = nextSequence(rows);
    this.#ready = true;
  }

  #append(kind: string, record: object): void {
    if (this.#closed || this.#closing) throw new Error("IndexedDbJournal is closed");
    if (!this.#ready) {
      throw new Error(
        "IndexedDbJournal is not ready; await ready() or openIndexedDbJournal() before recording",
      );
    }
    const row: EventRow = {
      instance: this.#instance,
      seq: this.#sequence,
      kind,
      payload: stringifyRecord(record),
      recorded_at: new Date().toISOString(),
    };
    this.#sequence += 1;
    this.#rows.push(row);
    this.#pending.push(row);
  }
}
