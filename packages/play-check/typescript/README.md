# `@velocitron/play-check`

Check a `.play` document against a net and step a walkthrough. The Python
package is `velocitron-play-check`.

This package is part of the [velocitron](https://github.com/matthewryanscott/velocitron)
monorepo. It is not published to npm (`"private": true`). Downstream
projects depend on a git revision of `matthewryanscott/velocitron`
and the `packages/play-check/typescript` subdirectory.

Version 0.1.0 is alpha software. The checker may change without notice.
Support is best-effort. Do not use Velocitron for production or sensitive
workloads.

## What this package does

`checkPlay(play, options?)` loads the play's net and plays each path.
`PlayCheckError` is `SC2xx`. A step that fails (`SC3xx`) ends that path's
trace. `walkthroughDocument` steps one path: statements, markings, and
checks. `renderWalkthrough` prints that document as Markdown.
`markingJson` is one marking as JSON. `traceJson` writes the pinned play
trace document: `status`, `inherited`, projected records, `afterEach`,
and `failure`.

Symbolic firing reserves a binding and settles it. A `with` clause is the
`choose` callback passed to `reserve`, and `settle` deposits the outputs
the play supplies, or the carry rule. The engine fills `data` / `data cel`
templates. `explainEnablement` supplies an `SC301` reason, the viable
bindings of an `SC302`, and the reasons on a failed `expect enabled`.

## What this package does not do

- Parse `.play`. The grammar and AST are `@velocitron/play`.
- Own the fire loop. Enablement, binding, timers, and deposit stay in
  `@velocitron/engine`. This package calls `reserve`, `settle`, and
  `explainEnablement`.
- Draw paired Graphviz graphs or PlantUML. Those stay in
  `velocitron-play-check`.
- Store a journal, write `recordsToPlay`, or own a CLI.
- Skip contribution-IR validation. `compilePetrinetText` has no
  `validateIr` switch.
- Import `@velocitron/core`. The umbrella does not re-export this package.

## Install from a git subdirectory

Replace `<ref>` with a commit, tag, or branch. These snippets describe the
intended consumer shape. They are not a claim that a particular ref is
published. They point at this repository. `prepare` compiles the Velocitron
packages this one imports, from this same commit, into `dist/vendor`. The
example below also installs `@velocitron/play`, because `parsePlay` is that
package.

pnpm:

```json
{
  "dependencies": {
    "@velocitron/play-check": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/play-check/typescript",
    "@velocitron/play": "git+https://github.com/matthewryanscott/velocitron.git#<ref>&path:/packages/play/typescript"
  }
}
```

pnpm 11.13 downloads a GitHub commit as a tarball and runs `prepare` only when `allowBuilds` matches that tarball. Use the same full commit here as in the dependency:

```yaml
allowBuilds:
  "@velocitron/play-check@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/play-check/typescript": true
  "@velocitron/play@https://codeload.github.com/matthewryanscott/velocitron/tar.gz/<full-sha>#path:/packages/play/typescript": true
```

`<full-sha>` is that commit. `dangerouslyAllowAllBuilds: true` allows every commit. It also allows build scripts of other dependencies.

npm, with a full 40-character commit:

```json
{
  "dependencies": {
    "@velocitron/play-check": "github:matthewryanscott/velocitron#<full-sha>::path:packages/play-check/typescript",
    "@velocitron/play": "github:matthewryanscott/velocitron#<full-sha>::path:packages/play/typescript"
  }
}
```

`&path:` does not select a directory for npm. A branch or tag drops `::path:`
too, and npm installs the repository root (`velocitron-workspace`).

`tsc` compiles this package into `dist/` before it can be imported. A git
install runs the `prepare` script, which is that build.

```javascript
import {parsePlay} from "@velocitron/play";
import {checkPlay, renderWalkthrough} from "@velocitron/play-check";

const play = parsePlay(text, "shop.play");
const report = checkPlay(play, {origin: "."});
if (report.passed) console.log(renderWalkthrough(report.traces[0]));
```
