# `@velocitron/viz`

Render an already-built Velocitron net as SVG, scene JSON, or Graphviz DOT. The Python
distribution name is `velocitron-viz` (import `velocitron_viz`).

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm. The package is marked `"private": true`
so a workspace publish does not send it to the registry. Git subdirectory
installs still resolve it. Downstream projects depend on a git revision of
`matthewryanscott/velocitron` and the
`packages/viz/typescript` subdirectory.

Version 0.1.0 is alpha software. The renderer may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`layout(document, {legend: true, fontFamily: "Georgia"})` adds a key below
the net and selects a font. Use `renderSvg(scene)` to draw the scene.
`withMarking(scene, marking)` returns a new scene for any renderer.
Pass a complete marking. Missing places are empty. The geometry and legend
stay fixed. `renderSvg(scene, {marking})` uses the same scene API.
`netToSvg` accepts the same options as `layout`. The CLI equivalents are
`--format svg --legend --font Georgia`.

`layout` and `netToSvg` default to `routing: "auto"`. The layout selects
`bezier` if the final causal ranks span at most two steps and every drawn
arc advances exactly one rank. Otherwise it selects `rounded-ortho`.
Use `routing: "rounded-ortho"` or `routing: "bezier"` to force either style.
The scene records the selected style in `options.routing`, never `auto`.

`netToDot` draws one net. `netRenderModel` returns that DOT plus the line
index a view needs. `applyView` writes positions and routes through that
index. `fusionLayout` places plain and fusion copies, including one shared copy
between two neighbor transitions of one choice.

Pass a net in the same shape `@velocitron/engine` accepts (`Net`, `Place`,
`Arc`). This package does not parse JSON or compile `.petrinet`. It does
not draw a composition, a standalone DOT legend, or a paired walkthrough. Those
stay in the Python package, because they need a parsed composition or the
play checker.

`tsc` compiles the TypeScript into `dist/` before the package can be
imported. `pnpm --filter @velocitron/viz test` does that build. A git
install runs the `prepare` script, which is the same build.

`render.ts`, `view.ts`, `canonical.ts`, and the structural net types in this
package are the TypeScript renderer. Edit them here.
`python3 tools/viz_package.py check` fails if the umbrella grows a renderer
back.

## What stays in the language implementations

`velocitron.viz` re-exports the Python package. `@velocitron/core` does not
render nets and does not depend on `@velocitron/viz`. The product console
command lives in `packages/cli`. The umbrella keeps the script entry.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/viz": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/viz/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/viz@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/viz/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.


npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/viz": "github:matthewryanscott/velocitron#<full-sha>::path:packages/viz/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

```typescript
import {netToDot, type Net} from "@velocitron/viz";

export function draw(net: Net): string {
  return netToDot(net, {rankdir: "LR"});
}
```

## License

[MIT](LICENSE). Matthew R. Scott is the sole author and copyright holder.
