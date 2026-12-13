# `packages/codegen`

Net codegen, in two language packages:

- [`python/`](python/) — distribution `velocitron-codegen`, import `velocitron_codegen`
- [`typescript/`](typescript/) — package `@velocitron/codegen` (`"private": true`)

Python emits one base class per leaf net and one module per composition.
TypeScript emits one handler contract per leaf net and composition.
Both generators stamp the same canonical net digest.

Nothing here is published to npm or PyPI. Consumers install a git
subdirectory of `matthewryanscott/velocitron`. Each language
README has the install snippet.

Python callers import `velocitron_codegen`. Its generated modules import
`velocitron_netbase` and `velocitron_replay`. TypeScript callers import
`generateModule` or `generateComposition` from `@velocitron/codegen`.
Generated modules use only type imports.

`velocitron codegen` and `velocitron-ts codegen` live in `packages/cli`.
Run `python3 tools/codegen_package.py check` to check that the generator
stays outside the Python umbrella package.

## What this package emits

- Python: an abstract base class per leaf net, with generated handlers for
  transitions without a `handler` fact
- Python: a class per composition, with member instances, `build_registry`,
  and a `RefinedAway` mixin per refined transition
- TypeScript: a `.net.ts` module with a typed handler map for the Engine
  and Runtime. Composition maps omit refined keys from member contracts.

## What stays outside

`velocitron codegen` lives in `velocitron_cli` and is re-exported from
`velocitron.codegen.cli`. Generated modules
still import `velocitron.netbase.VelocitronNet`, replay, and the runtime.
`VelocitronNet` lives in `velocitron_netbase`; the umbrella re-exports it.
Replay lives in `velocitron_replay`; `velocitron.replay` re-exports it.
Both generators support actor-specific contracts. TypeScript uses the same
module for synchronous and asynchronous binding. It does not generate replay.
Neither generator explores a net.
