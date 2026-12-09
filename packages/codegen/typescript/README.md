# `@velocitron/codegen`

Name the Velocitron codegen seam. The Python distribution name is
`velocitron-codegen` (import `velocitron_codegen`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/codegen/typescript` subdirectory.

Version 0.1.0 is alpha software. The marker may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`SYNTH_HANDLER` is the prefix `velocitron:synth:`. `REFINED_AWAY` is the
string `RefinedAway`. `netDocument`, `canonicalNetJson`, and `netSha256`
turn a parsed net into the same canonical document, pretty JSON, and
sha256 hex digest as Python `net_document`, `canonical_net_json`, and
`net_sha256`. `netSha256` is synchronous. `generateModule` and
`generateComposition` are the TypeScript names of the Python functions.
Both raise `CodegenUnavailableError`.

This package does not emit a module. The Python generator writes a class
that extends `velocitron.netbase.VelocitronNet` (the umbrella re-export of
`velocitron_netbase`), quotes `.petrinet` source
into docstrings, and stamps `net_sha256`. Porting that emitter would mean
keeping two byte-identical Python pretty-printers. ADR 0058 leaves
TypeScript codegen off the roadmap, the same way the analysis package's
TypeScript side reads a proof report and does not explore a net.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/codegen test` does that build. A git
install runs the `prepare` script, which compiles this package and vendors
`@velocitron/engine` and `@velocitron/viz`.

`python3 tools/codegen_package.py check` fails if the umbrella grows a
generator back.

## What stays in the language implementations

`velocitron.codegen` re-exports the Python package. `velocitron codegen`
lives in `packages/cli`. `@velocitron/core` re-exports this
marker and does not emit a module.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository. `prepare` compiles the Velocitron
packages this one imports, from this same commit, into `dist/vendor`.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/codegen": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/codegen/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/codegen@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/codegen/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/codegen": "github:matthewryanscott/velocitron#<full-sha>::path:packages/codegen/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {SYNTH_HANDLER, generateModule, netSha256} from "@velocitron/codegen";
import type {Net} from "@velocitron/engine";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function digest(net: Net): string {
  return netSha256(net);
}

export function emit(): never {
  return generateModule();
}
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
