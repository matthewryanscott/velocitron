# `@velocitron/netbase`

Bind a generated TypeScript contract to a synchronous leaf net. The Python
distribution name is `velocitron-netbase` (import `velocitron_netbase`).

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

`bindEngine(contract, net, {handlers, engineOptions})` checks the canonical
net digest before it checks or registers any handlers. A digest mismatch
raises `HashMismatch`. Handler sections must have exactly the keys declared
by the generated contract. Use `engineOptions.celAdapter` to override the
default CEL adapter. Omit `handlers` if the contract requires none.

The bound engine exposes `enabledTransitions(marking, options?)` and
`fire(marking, transition, options)`. It stamps synthesized refs on a
private copy and leaves the input net unchanged. It does not run async
handlers or compose nets.

This package re-exports `SYNTH_HANDLER`, `netDocument`, `canonicalNetJson`,
and `netSha256` from `@velocitron/codegen`. `VelocitronNet`, `Registration`,
and `handlerSpec` raise `NetbaseUnavailableError` in TypeScript.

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
