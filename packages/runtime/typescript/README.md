# `@velocitron/runtime`

Run a net asynchronously and evaluate intended waits. The Python
distribution name is `velocitron-runtime` (import `velocitron_runtime`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. Downstream projects depend on a git
revision of `matthewryanscott/velocitron` and the
`packages/runtime/typescript` subdirectory.

Version 0.1.0 is alpha software. The runtime may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`Runtime` reserves a firing (`Engine.reserve`), runs the handler, and
settles it (`Engine.settle`). It does not call `Engine.fire`.

Each handler receives a `RuntimeContext` with a readonly `signal` for its
firing. `ctx.cancel(scope)` aborts the signals of other active firings in
that scope. `runtime.stop()` aborts all active firing signals. Pass
`ctx.signal` to work that accepts an `AbortSignal` so it can stop and clean
up. The runtime settles a cancelled firing as `Cancelled` without waiting
for the handler to finish.

`Engine` is `@velocitron/engine`'s `Engine` with `celAdapter` defaulting to
`createDefaultCelAdapter()`. Pass `celAdapter` to select a backend. The
firing core stays in `@velocitron/engine` and still requires one.

Pass a `HandlerRegistry` for guards, predicates, and the firing policy.
Omit `celAdapter` and the constructor uses `createDefaultCelAdapter`.
`intendedWaits`, `holds`, and `waitProblems` read the `wait` annotation.
The engine ignores it.

Firing ids stay `<net>/<transition>/<attempt>` and injection ids stay
`<net>/@inject/<place>/<attempt>`. Built on a journal whose `records`
already lists rows, the firing counter and the injection counter each
start one past the highest attempt those rows used. Guards and handlers
see that continued number after a restart. A trace or runtime row with a
`firingId` counts, so a reserved firing that never settled is not issued
again. No journal, or a reader that lists nothing, still starts at 0.
Construction reads `records()` synchronously. An `IndexedDbJournal` that
is not ready throws from `records()`, so constructing a `Runtime` on it
throws until `ready()` or `openIndexedDbJournal()` has loaded the committed
rows. `JsonlJournal.flush` writes a new timestamped file and does not read
older files, so a newly constructed `JsonlJournal` starts at 0. Reusing
the same journal object continues the counters.

Build before import. `pnpm --filter @velocitron/runtime test` does that
build. A git install runs the `prepare` script, which is the same build.

## What stays outside

This package does not store a journal or render a net. Journal durability
ships in `@velocitron/journal`. The handler registry ships in
`@velocitron/engine`. Python `ReplayCursor`, `ReplayBase`, and `replay_run`
live in `velocitron_replay`: `ReplayBase` subclasses
`velocitron_netbase.VelocitronNet` and
`replay_run` drives `Engine.fire`. This package does not import
`@velocitron/core`.

`@velocitron/core` re-exports this entry.
`python3 tools/runtime_package.py check` fails if the umbrella grows the
runtime back.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository. `prepare` compiles
`@velocitron/engine` and `@velocitron/cel` from this same commit into
`dist/vendor`. Import `HandlerRegistry` from this package. A separate
install of `@velocitron/engine` is a second copy.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/runtime": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/runtime/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/runtime@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/runtime/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.

npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/runtime": "github:matthewryanscott/velocitron#<full-sha>::path:packages/runtime/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {HandlerRegistry, Runtime, type HandlerSpec, type Net} from "@velocitron/runtime";

export function runMove(net: Net, handler: HandlerSpec["handler"]): Runtime {
  return new Runtime({
    net,
    handlers: {move: {handler, lane: "main"}},
    lanes: {main: 1},
    registry: new HandlerRegistry(),
    celAdapter: {compile: (source) => source, evaluate: () => false},
  });
}
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
