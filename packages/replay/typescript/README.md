# `@velocitron/replay`

Replay a recorded leaf or composition run from a journal tape. The Python
distribution is `velocitron-replay` (import `velocitron_replay`).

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

Use `bindReplay(contract, net, cursor, options?)` for a generated leaf
contract. Use `bindCompositionReplay(contract, mergedNet, cursor, options?)`
for a composition contract. Both return `ReplayResult` and work in Node and
Deno. A stale contract throws `HashMismatch` from `@velocitron/netbase`.
The binders prepare a private net copy and leave the supplied net unchanged.

Strict mode is the default. A tape order or probe mismatch throws
`ReplayOrderError`. A recorded revision must match the prepared
TypeScript net, with either scoped or raw composition predicate refs.
Otherwise, strict mode throws `ReplayNetMismatch`. Compare mode returns
the first firing or probe `Divergence` and reports a revision mismatch
separately as `netMatches: false`. If there is no revision, `netMatches`
is `null`.

Use `live: {guard: {transition: handler}, predicate: {ref: handler}}`
to override selected probes. For a composition, put the maps under the
qualified leaf alias. Guards receive local place keys. Other probes and
all transition outputs come from the tape.

Create a fresh `ReplayCursor` for each run. `ReplayCursor.fromJournal`
snapshots `records()` synchronously. For `IndexedDbJournal`, wait for
`ready()` or `openIndexedDbJournal()` first. The same `DurableJournal`
instance can be the snapshot source and `options.journal` only if you
set `allowSameJournal: true`.

For untyped replay, `replayRun` still accepts a `ReplayBase`, a
`HandlerRegistry`, and a cursor. It stamps handlerless transitions and
accepts the original ref-keyed `ReplayLive` interface.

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
import {ReplayCursor, bindReplay} from "@velocitron/replay";
import {contract} from "./move.net.js";

const cursor = ReplayCursor.fromJournal(journal);
const result = bindReplay(contract, net, cursor);
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
