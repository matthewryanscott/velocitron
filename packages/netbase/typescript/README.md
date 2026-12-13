# `@velocitron/netbase`

Bind a generated TypeScript net or composition contract to the Engine or Runtime.
The Python distribution is `velocitron-netbase` (import `velocitron_netbase`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/netbase/typescript` subdirectory.

Version 0.1.0 is alpha software. The API may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

Use the same byte-identical `.net.ts` contract with either binder.
TypeScript codegen has no `--async` flag or alias. Both binders check the
canonical net digest first and throw `HashMismatch` if it differs. Handler
sections must match the keys in the generated contract. Omit `handlers`
only if the contract requires none. The input net stays unchanged.

`bindEngine(contract, net, {handlers, engineOptions})` returns a synchronous
binding with `enabledTransitions(marking, options?)` and
`fire(marking, transition, options)`. Set `engineOptions.celAdapter` to
override the default CEL adapter.

`bindRuntime(contract, net, {handlers?, defaultLane, specs?, celAdapter?})`
returns `{net, registry, handlers, celAdapter}`. Pass these fields to
`new Runtime` with the lane configuration and any other Runtime options.
This gives synthesized handlers and the Runtime the same CEL backend.

- `handlers` is the handler map. Fire handlers get their typed inputs and
  a `RuntimeContext`. Guards and predicates stay synchronous.
- `defaultLane` is a required string. It sets the lane unless a fire
  transition's spec overrides it.
- `specs` maps declared fire transition keys to
  `Partial<Omit<HandlerSpec, "handler">>`. Set `lane`, `scope`
  (`ScopeResolver`), or `blocking` inline. With no scope resolver, the
  firing has no scope.
- `blocking` defaults to `false`. Nonblocking fire handlers may return
  outputs directly or via a promise. Blocking fire handlers use the Runtime
  blocking path and must return outputs synchronously.
- `celAdapter` selects the CEL adapter. If omitted, the binder selects the
  default adapter.

`RuntimeContext.signal` is a readonly `AbortSignal`. Scope cancellation and
Runtime stop abort the signals of affected firings. Python uses `asyncio`
task cancellation instead of `AbortSignal`.

Firing an enabled actor-excluded transition returns `failed` with
`error.type = "NotThisActor"` and leaves the marking unchanged.
The binders do not call an excluded guard or handler predicate.
The Runtime binder registers the failing handler on `defaultLane`.

Use `bindCompositionEngine(contract, mergedNet, options?)` or
`bindCompositionRuntime(contract, mergedNet, options)` for a composition.
They return the same shapes as the leaf binders. Key `handlers` and
Runtime `specs` by qualified leaf alias, such as `lifecycle.checkout`.
Within each alias, use the same keys and local place names as in a leaf.
Do not supply handlers for refined transitions. The binders check the
merged net's digest and leave the original net unchanged.

For journal replay, pass the same contract and net to
[`@velocitron/replay`](../../replay/typescript/). The replay binders use
the same digest check and private net preparation.

This package re-exports `SYNTH_HANDLER`, `netDocument`, `canonicalNetJson`,
and `netSha256` from `@velocitron/codegen`. `VelocitronNet` and
`Registration` raise `NetbaseUnavailableError` in TypeScript.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/netbase test` does that build. A git
install runs the `prepare` script, which is the same build.

`python3 tools/netbase_package.py check` fails if the umbrella grows a
`VelocitronNet` class back.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository. `prepare` compiles the package
and the Velocitron dependencies it needs from the same commit.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/netbase": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/netbase/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/netbase@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/netbase/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/netbase": "github:matthewryanscott/velocitron#<full-sha>::path:packages/netbase/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {bindEngine} from "@velocitron/netbase";
import {contract, defineHandlers} from "./move.net.js";

const handlers = defineHandlers({
  fire: {move: ({source}) => ({destination: source})},
});
// net is the parsed leaf Net used to generate move.net.ts.
const engine = bindEngine(contract, net, {handlers});
const result = engine.fire(marking, "move", {attempt: 0});
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
