# `packages/journal`

Journal durability, in two language packages:

- [`python/`](python/) — distribution `velocitron-journal`, import `velocitron_journal`
- [`typescript/`](typescript/) — package `@velocitron/journal` (`"private": true`)

Append a firing, injection, trace, runtime event, or net revision. Read the
records back. Replay them to a marking without calling handlers. Store them
in memory, in IndexedDB, in a JSONL file, or in sqlite. A JSONL `flush`
writes a new timestamped file and does not read older files back, so a
new `JsonlJournal` cannot resume a previous run's records. Sqlite and
IndexedDB load the rows they committed.

Nothing here is published to npm or PyPI. Consumers install a git
subdirectory of `matthewryanscott/velocitron`. Each language
README has the install snippet.

Callers import `velocitron_journal` or `@velocitron/journal`. The TypeScript
browser entry is `InMemoryJournal` and `IndexedDbJournal`. `IndexedDbJournal`
keeps the engine hooks synchronous: `record*` updates `records()` immediately,
and `flush()` resolves once IndexedDB has committed those rows. `records()`
and `record*` throw until `ready()` has loaded the committed rows.
`isReady` is false until that load and stays true after it, including after `close()`.
`close()` waits for the load, flushes, then closes the connection, and
`records()` still returns those rows. A later `openIndexedDbJournal` on the
same database name and instance loads the committed rows and continues the
sequence. `readIndexedDbEvents` is the replay input, the same role as
`readEvents`. Unflushed rows are dropped if the page goes away before
`flush()` resolves. One writer per instance.

The sqlite adapter and the JSONL flush are `@velocitron/journal/node`.
Python's in-memory journal is `JsonlJournal()` with no prefix. It already
appends trace, runtime, and net-revision records, so this change does not
add a Python adapter. `python3 tools/journal_package.py check` fails if a
retired facade grows the journal back.

## What stays outside

The firing engine stays in `packages/engine`. It emits record shapes and
does not choose storage. The async runtime ships in `packages/runtime`.
The handler registry stays in `packages/engine`; the runtime injects it.
`ReplayCursor`, `ReplayBase`, and `replay_run` live in `packages/replay`
because that driver subclasses `VelocitronNet` and calls `Engine.fire`.
Putting them here would make this package fire a net. This
package only folds recorded effects into a marking. Play checking stays in
`packages/play-check`. Analysis ships in `packages/analysis`. Codegen ships
in `packages/codegen`. The CLI ships in `packages/cli`.
