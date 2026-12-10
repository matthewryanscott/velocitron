/**
 * Node store adapters: sqlite and a JSONL file flush.
 *
 * Import this entry from Node. The package root stays free of Node builtins
 * so a browser can import `@velocitron/journal`.
 */

export {JsonlJournal} from "./jsonl.js";
export {
  DurableJournal,
  knownInstances,
  openDatabase,
  readEvents,
} from "./sqlite.js";
export type {SqliteDatabase, SqliteStatement} from "./sqlite.js";
export {
  DEPOSIT_VIOLATION,
  FIRING,
  INJECTION,
  IndexedDbJournal,
  InMemoryJournal,
  NET_REVISION,
  RUNTIME,
  TRACE,
  knownIndexedDbInstances,
  openIndexedDbJournal,
  readIndexedDbEvents,
  replayEvents,
  replayRecords,
  serializeRecordValue,
} from "./index.js";
export type {
  FiringRecord,
  IndexedDbJournalOptions,
  InjectionRecord,
  Journal,
  JournalRecordLike,
  Marking,
  MemoryJournalRecord,
  Net,
  SequencedJournalRecord,
  StoredEvent,
  Token,
  TraceEvent,
  TraceJournal,
  TraceRecord,
} from "./index.js";
