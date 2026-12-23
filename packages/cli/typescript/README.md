# `@velocitron/cli`

Draw a net or generate TypeScript modules from a `.petrinet` net or composition.

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/cli/typescript` subdirectory.

Version 0.1.0 is alpha software. The command may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## Draw a standalone net

```sh
velocitron-ts viz design.petrinet --format svg --legend --font "IBM Plex Mono, monospace" -o design.svg
velocitron-ts viz design.json --format scene --routing bezier --crossings hop --style inscriptions
```

The default format is `dot`. Use `--output` (`-o` or `--out`) to write a file instead of stdout.
`--view NAME` selects an authored view. `--no-view` skips the default view.
`--no-marking` hides the initial marking.

SVG and scene JSON need no Graphviz. For these formats, choose
`--routing auto|rounded-ortho|bezier`, `--crossings gap|plain|hop`, and
`--style minimal|inscriptions|callout`. The first value in each list is the default.
For both formats, `--legend` adds a key for the symbols in the drawing.
`--font FAMILY` sets a font or fallback list (default: `Menlo,Consolas,monospace`).

The default `--routing auto` selects `bezier` if the final layout spans at most three
consecutive ranks and every drawn arc advances exactly one rank. This includes
read and inhibit arcs and arcs to or from grouped copies. An empty net also
qualifies. Otherwise, the command uses `rounded-ortho`. Use `--routing bezier`
or `--routing rounded-ortho` to force either style. Scene JSON reports the
selected style in `options.routing`, never `auto`.

## Generate a module

Run the installed command with Node:

```sh
velocitron-ts codegen path/to/input.petrinet
velocitron-ts codegen path/to/input.petrinet --out path/to/custom.net.ts
velocitron-ts codegen path/to/composition.petrinet --actor "circulation desk"
velocitron-ts codegen path/to/input.petrinet --check
```

By default, the command writes `<net.name>.net.ts` next to the input file.
The command escapes characters that are not portable in file names.
For example, the net name `../outside` gives `..%2Foutside.net.ts`.
Use `--out` to give the root output path. Referenced composition and leaf
modules still go beside their own source files.
Use `--actor <name>` to omit handler keys for other actors in all modules.
The generated modules record their input paths as `SOURCE`.
`--check` compares the exact bytes of all outputs and writes nothing.
It exits with status `1` if any generated file is missing or differs.
There is no `--async` flag.
Save the source as UTF-8 without a byte order mark.

To run the built command from the repository with Deno:

```sh
deno run --allow-read --allow-write packages/cli/typescript/dist/bin.js codegen path/to/input.petrinet
```

For `--check`, omit `--allow-write`.

`tsc` compiles the TypeScript into `dist/`. A git install builds the
package and its local dependencies with `prepare`.

To use the command from code, import `main` from `@velocitron/cli/node`.
Pass the arguments after the executable name. `main` returns the exit status.

## Python commands

Python provides the `velocitron` and `velocitron-viz` console scripts.
The browser-safe package root names the Python subcommands in `COMMANDS`
and the drawing script in `VIZ_PROGRAM`. `vizMain` raises `CliUnavailableError`.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/cli": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/cli/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/cli@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/cli/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/cli": "github:matthewryanscott/velocitron#<full-sha>::path:packages/cli/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {main} from "@velocitron/cli/node";

const status = main(["codegen", "path/to/input.petrinet", "--check"]);
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
