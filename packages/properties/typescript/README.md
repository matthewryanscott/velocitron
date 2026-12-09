# `@velocitron/properties`

Check declarative properties against a produced marking or a journal replay.
The Python distribution name is `velocitron-properties` (import
`velocitron_properties`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/properties/typescript` subdirectory.

Version 0.1.0 is alpha software. The property pass may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`checkMarking`, `checkReplay`, and `capacityProperties` check markings the
way `check_marking`, `check_replay`, and `capacity_properties` do. The pass
reads a net, a marking, and journal records. It fires nothing and needs no
handler registry. A violation is a finding on `PropertyReport`. `ok` is a
getter, true when `violations` is empty. A programmer error throws
`PropertyError`.

The six kinds keep their Python names. Construct them with a fields object.
`witnessPlace` is Python `witness_place`. A key is one field name or a list
of field names. `AtMostN` has no `scope`. `PlaceEmpty` defaults to
`quiescence`. `MarkingInvariant` and `KeyCorrelation` default to `always`.
`FiringBinding` requires exactly one of `key` or `cel` when it is built.
`place` and `step` on a violation are `null` when that kind has none.

`capacityProperties` reads each place's `capacityPerColorKey`. A string `key`
stays a string; a one-field string and a one-element list name the same
field. Both checkers apply those bounds first. `checkMarking` then applies
the caller's stepwise properties and ignores `scope`. A replay-only property
there throws `PropertyError` before any check.

`checkReplay` rebuilds every intermediate marking from the records. It does
not call `replayEvents` or `replayRecords`. A completed firing splits each
place's `inputTokens` into per-arc slices of `weight`, in net arc order
across consume-mode and read-mode arcs. Only consume slices are removed.
Output tokens are appended. An injection appends, and kind `update` replaces
the place. Any other firing status leaves the marking unchanged. A stream
that does not fit raises `PropertyError`.

Pass `celAdapter`, or leave it unset and the checker uses
`createDefaultCelAdapter()`. Key values are grouped and printed with Python's
`repr`, so a missing field is `<absent>` and a present null is `None`.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/properties test` does that build. A git
install runs the `prepare` script, which compiles this package and vendors
`@velocitron/cel` and `@velocitron/engine`. A workspace install does not wait
on those packages, because that wait holds a script slot they need. `pnpm test`
and `pnpm build` compile this package after they exist.

`python3 tools/properties_package.py check` fails if the umbrella grows a
checker back.

## What stays outside

Reachability proofs stay in `@velocitron/analysis`. Journal storage stays in
`@velocitron/journal`. This package does not fire a net. `velocitron.properties`
re-exports the Python package. This package does not import a retired umbrella.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/properties": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/properties/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/properties@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/properties/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/properties": "github:matthewryanscott/velocitron#<full-sha>::path:packages/properties/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {AtMostN, checkMarking} from "@velocitron/properties";

const report = checkMarking(net, marking, [new AtMostN({place: "shelf", max: 1, key: "id"})]);
report.ok;
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
