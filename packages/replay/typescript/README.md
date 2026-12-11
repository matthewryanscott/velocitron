# `@velocitron/replay`

Replay a recorded standalone run from a journal tape. The Python distribution
name is `velocitron-replay` (import `velocitron_replay`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/replay/typescript` subdirectory.

Version 0.1.0 is alpha software. The replay contract may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`ReplayCursor` snapshots journal records and tells trace, injection, firing,
and net revision apart by their keys. `fromJournal` reads `records()`
synchronously. An `IndexedDbJournal` that is not ready throws from that
read, so await `ready()` or `openIndexedDbJournal()` first. After `close()`,
the loaded rows are still readable. `ReplayBase` answers transition
handlers, guards, and predicates from that tape. `replayRun` re-injects the
recorded arrivals and fires through `@velocitron/engine`. Strict mode is the
default: an order break raises `ReplayOrderError`, and a recorded net
revision whose digest differs raises `ReplayNetMismatch` before the first
step. Compare mode returns the first `Divergence` on `ReplayResult` and stops.
A guard or predicate probe with no taped answer and no live function still
raises `ReplayOrderError` in compare mode. The engine's predicate seam counts
a thrown predicate as false, matching Python, so that raise is visible on
`ReplayBase` and on a guard during `replayRun`.

`ReplayBase` does not subclass `VelocitronNet`. Callers pass a
`HandlerRegistry`. `replayRun` registers the tape handlers on it and stamps
`velocitron:synth:<transition>` on handlerless transitions before the digest
check, which is what Python registration records. TypeScript is supported
for that standalone replay.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/replay test` does that build. A git
install runs the `prepare` script, which compiles this package and vendors
`@velocitron/cel`, `@velocitron/engine`, `@velocitron/netbase`, and
`@velocitron/petrinet`. A workspace install does not wait on those packages,
because that wait holds a script slot they need. `pnpm test` and `pnpm build`
compile this package after they exist.

`python3 tools/replay_package.py check` fails if the umbrella grows a
`ReplayCursor` class back.

## What stays in the language implementations

`velocitron.replay` re-exports the Python package. Generated modules still
import that name. This package does not import a retired umbrella.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/replay": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/replay/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/replay@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/replay/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/replay": "github:matthewryanscott/velocitron#<full-sha>::path:packages/replay/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {HandlerRegistry} from "@velocitron/engine";
import {ReplayBase, ReplayCursor, replayRun} from "@velocitron/replay";

const cursor = ReplayCursor.fromJournal(journal);
const result = replayRun(net, new ReplayBase(cursor), new HandlerRegistry(), cursor);
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
