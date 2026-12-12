# `@velocitron/engine`

Fire an already-built Velocitron net. The Python distribution name is
`velocitron-engine` (import `velocitron_engine`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/engine/typescript` subdirectory.

Version 0.1.0 is alpha software. The engine may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`Engine` runs the firing phase on a net the caller already built:

1. `enabledTransitions` lists transitions with a satisfiable binding.
2. `fire` consumes, calls the handler, and deposits against the produce
   templates. A failure leaves the marking unchanged. With a trace journal,
   `fire` also writes `handler_started` and `handler_returned`.
3. `advance` repeats that selection loop until quiescence or `maxSteps`.
   `time` replaces one place first and stamps `metadata.maturedBy` on the
   firing records. `inject` records an arrival on its own.
4. `advance({outputs})` settles a handlerless firing from an
   `OutputProvider`. `symbolicOutputs` carries the one consumed token of a
   color the net does not fill itself.
5. `explainEnablement` names why a transition is or is not enabled, with the
   values. `reserve({choose})` picks a binding; `unreserve` puts it back.
6. Every CEL expression goes through the injected `CelAdapter`.

Constructing an engine without `celAdapter` throws
`EngineConfigurationError`.

`structuralHandler(net, transition)` builds a registry handler for codegen.
It emits literal, CEL, and carry outputs in produce-arc order. Read tokens
are available to CEL but never carry. If produce CEL fails, the handler
returns a failed attempt instead of a deposit violation.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/engine test` does that build. A git
install runs the `prepare` script, which is the same build.

This package is the source of truth for the firing core. `Engine` requires
an injected CEL adapter. `python3 tools/engine_package.py check` fails if
the umbrella grows the engine back.

## What stays in the language implementations

`@velocitron/core` subclasses this package and injects
`createDefaultCelAdapter` from `@velocitron/cel`. Journal durability ships
in `@velocitron/journal`. The async runtime ships in `@velocitron/runtime`.
DSL resolution ships in
`@velocitron/petrinet`. `@velocitron/core` does
not render nets.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/engine": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/engine/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/engine@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/engine/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/engine": "github:matthewryanscott/velocitron#<full-sha>::path:packages/engine/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {Engine, HandlerRegistry, type CelAdapter, type Net} from "@velocitron/engine";

const adapter: CelAdapter = {
  compile: (source) => source,
  evaluate: () => false,
};

export function advance(net: Net) {
  return new Engine(new HandlerRegistry(), {celAdapter: adapter}).advance(net, {});
}
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
