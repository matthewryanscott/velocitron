# `@velocitron/codegen`

Generate TypeScript handler contracts for Velocitron nets and compositions.
The Python distribution is `velocitron-codegen` (import `velocitron_codegen`).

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

`generateModule(net, {source, actor?})` takes a parsed `Net` and returns
`{text, fileName, sha256}`. It does not parse source or write files.
`fileName` is `<net-name>.net.ts`. It uses percent escapes for characters
that are unsafe in file names, percent signs, and Windows device names.
The same net and source string produce the same bytes.

The module exports `NET_NAME`, `SOURCE`, and `SOURCE_SHA256`. `SOURCE`
uses forward slashes. The digest describes the canonical net, not the
source file. The module has only type imports from `@velocitron/engine`
and `@velocitron/netbase`.

The generator emits one byte-identical leaf-net contract for `bindEngine`
and `bindRuntime`. TypeScript codegen has no `--async` flag or alias.
`defineHandlers` checks a synchronous map with `fire`, `guard`, and
`predicate` sections. Fire and guard keys use exact transition names.
Predicate keys use exact predicate refs. Each predicate accepts tokens
with the colors of arcs that reference it. A section with no handlers
is optional. See [`@velocitron/netbase`](../../netbase/typescript/) to
bind the contract and parsed net.

Each included transition has `<Transition>In` and `<Transition>Out` types with token
arrays keyed by place. Inputs include consume and read arcs, not inhibitors.
Return `[]` for an unused required output. A destination is optional when
all its templates have literal or CEL fallbacks.

Each closed domain has a literal union named for its domain path. For
example, `job.status` becomes `JobStatus`. A numeric suffix separates names
that would otherwise collide.

Without a declared handler, an open output can carry only one consumed
token of its color. Read and inhibit arcs do not count. Generation reports
`SC303` when the same-color consume weights sum to zero or more than one.
It also rejects shared fire refs and fire refs with the reserved
`velocitron:synth:` prefix. Guard and predicate refs can be shared.

With `actor`, the generator keeps unassigned transitions and transitions
assigned to that actor. A transition's actor takes precedence over the net
default. Excluded transitions add no handler keys and skip carry checks.
The module exports `ACTOR` and `EXCLUDED_TRANSITIONS`, and records them
as `contract.actor` and `contract.excludedTransitions`. The digest still
covers the whole net.

`generateComposition(input, {actor?, moduleSpecifier?})` takes a
`LoadedComposition` tree. Each composition node contains its source path,
the flattened result of `parseComposition`, and its direct members by alias.
A leaf node contains its source path and parsed net. The result contains
`root` and `modules`, including the root, nested compositions, and leaves.
Each module adds `source` to the leaf result shape. The default imports
assume the files share a directory. Use `moduleSpecifier(from, to)` for
other layouts. The generator does not read or write files.

Composition handler maps use qualified leaf aliases such as
`lifecycle.checkout`. A refinement omits the replaced transition's
handler keys from that member map, not from the standalone leaf contract.
The composition digest covers the merged net.

`netDocument`, `canonicalNetJson`, and `netSha256` match the Python
digest functions. `netSha256` is synchronous. The same contracts work
with [`@velocitron/replay`](../../replay/typescript/). Codegen does not
emit replay classes. An optional external Effect adapter stays outside core.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/codegen test` does that build. A git
install runs the `prepare` script, which compiles this package and vendors
the local packages it imports.

`python3 tools/codegen_package.py check` fails if the umbrella grows a
generator back.

## What stays in the language implementations

`velocitron.codegen` re-exports the Python package. `velocitron codegen`
lives in `packages/cli`. The TypeScript command is `velocitron-ts codegen`.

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
import {generateModule} from "@velocitron/codegen";
import type {Net} from "@velocitron/engine";

export function emit(net: Net, source: string) {
  return generateModule(net, {source});
}
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
