# `packages/viz`

The net → view / render library, in two language packages:

- [`python/`](python/) — distribution `velocitron-viz`, import `velocitron_viz`
- [`typescript/`](typescript/) — package `@velocitron/viz` (`"private": true`)

`net_to_dot` / `netToDot` draws an already-built net as Graphviz DOT.
`apply_view` / `applyView` pins an authored view onto that drawing through
the render model's line index. `decorate (P) copies` draws a solid gray
copy at each connected transition without making `P` a fusion place.
Each copy shows the same marking, even when several arcs use it. Fusion
places draw dashed gray copies by default. `view V fusion (P) single`
or `copies` overrides the drawing for either kind of place in that view.
Two neighbor transitions of one choice can share a
copy when the place is `beside` and names no side. `beside unshared` keeps
one copy per transition and pushes a choice's copies outward. A view places
a copy from a `place:<P>@transition:<T>` entry, else from the whole-place
entry, else beside its pinned transition.

Nothing here is published to npm or PyPI. Consumers install a git
subdirectory of `matthewryanscott/velocitron`. Each language
README has the install snippet.

Callers import `velocitron_viz` or `@velocitron/viz`. The `velocitron-viz`
console script lives in `velocitron-cli`. `python3 tools/viz_package.py
check` fails if a retired facade grows the renderer back. The TypeScript
renderer is a port of the standalone-net surface.

## Native layout and SVG

Pass a validated net **JSON document**, not DSL text or a Python `Net`
instance. Both packages compute the drawing without Graphviz, browser APIs,
or font measurements. Use `view` to select authored positions and copy
modes. The native router computes its own paths.

```python
from velocitron_viz import layout, scene_json, render_svg, net_to_svg

scene = layout(document, style="inscriptions", legend=True, font_family="Georgia")
encoded = scene_json(scene)
svg = render_svg(scene)
default_svg = net_to_svg(document)
```

```ts
import {layout, sceneJson, renderSvg, netToSvg} from "@velocitron/viz";

const scene = layout(document, {style: "inscriptions", legend: true, fontFamily: "Georgia"});
const encoded = sceneJson(scene);
const svg = renderSvg(scene);
const defaultSvg = netToSvg(document);
```

`velocitron-viz FILE` and `velocitron-ts viz FILE` default to DOT.
Use `--format svg` for the image or `--format scene` for the coordinates.
Use `-o PATH` to write a file.

| Option | Default | Alternatives |
| --- | --- | --- |
| `--routing` | `auto` | `rounded-ortho`, `bezier` |
| `--crossings` | `gap` | `plain`, `hop` |
| `--style` | `minimal` | `inscriptions`, `callout` |
| `--legend` | Off | Show only the symbols in the drawing |
| `--font FAMILY` | `Menlo,Consolas,monospace` | A family or list, e.g. `"Helvetica Neue, Arial, sans-serif"` |

Native layout and SVG default to `auto` (`--routing auto`, `routing="auto"`
in Python, or `routing: "auto"` in TypeScript). After grouping nodes and
adjusting supply places, the layout selects `bezier` for the whole drawing
if both conditions hold:

- The highest and lowest causal ranks differ by at most two.
- Every drawn arc advances exactly one rank. This includes read and inhibitor
  arcs and arcs to or from grouped copies.

An empty net also qualifies. Otherwise, `auto` selects `rounded-ortho` to
keep lanes for returns, same-rank arcs, long spans, and deeper nets.
Set `routing` to `rounded-ortho` or `bezier` to force that style.
The scene records the selected style in `options.routing`, never `auto`.
With `--crossings gap`, a mask
breaks the lower stroke at a crossing, including on curves.

`layout` and `net_to_svg` accept `legend` and `font_family` in Python.
`layout` and `netToSvg` accept `legend` and `fontFamily` in TypeScript.
The SVG viewer selects the first available font. Layout uses fixed character
widths for all families, so installed fonts do not affect coordinates.

### Show a run without moving the drawing

Call `layout` once on the original document. Replacing `initialMarking`
before layout can change where a cycle starts. Instead, apply the current
marking to the scene. Any renderer can use the resulting frame.

```python
from velocitron_viz import with_marking

frame = with_marking(scene, current)
encoded = scene_json(frame)
svg = render_svg(frame)
```

```ts
import {withMarking} from "@velocitron/viz";

const frame = withMarking(scene, current);
const encodedFrame = sceneJson(frame);
const frameSvg = renderSvg(frame);
```

Pass a complete, validated marking. Python accepts an engine `Marking`
or a JSON marking (place names to arrays of token objects). TypeScript
accepts a `Marking`. An omitted place is empty, so `{}` clears all places.

The result is a new version 1 scene. Each place copy gets the current
`tokens` count and `detail.initialMarking` array. The input scene does not
change. Treat frames and token data as read-only: frames share unchanged
geometry and can share token payloads. Apply the next marking to the
original scene or the previous frame.

For SVG only, `render_svg(scene, marking=current)` and
`renderSvg(scene, {marking: current})` call the same scene API. Omit the
marking to draw the scene as given.

The callout stays on its original place. Its text shows the current count
and token types, or `• ×0` when empty. Longer text uses a smaller font.
If the types would need less than six-point text, the card shows only the
count. The full token data remains in `data-detail`.
The legend stays as drawn for the original scene, even if a later count
uses a different symbol. The viewport and all drawing coordinates stay fixed.

### Layout scene, version 1

[JSON Schema](layout-scene.schema.json) defines the wire format.
`scene_json` and `sceneJson` use the package's canonical JSON encoder:
UTF-16 key order, compact UTF-8, finite binary64 numbers, no trailing newline.
The layout rounds geometry to 0.001 point, with ties toward positive infinity.
`viewBox` and all boxes are `[left, top, width, height]`. Points are `[x,y]`.
The x axis points right and the y axis points down. Coordinates can be negative.

Draw `arcs` before `places` and `transitions`. Each arc starts at its
`source` and ends at its `target`. Both refer to drawing IDs, not necessarily
place names. `M` moves to a point, `L` draws a line, and `C` draws a cubic
with two controls and an endpoint. Mask `gaps` out of that arc only.
`bridges` repeat the hop curves so a dashed stroke can show a solid crest.
Draw `arrow` as a polygon or an open inhibitor circle. Arc kinds are
`consume`, `read`, `inhibit` (inputs), and `produce` (output).

Place circles carry a token count and separate `copy` and `fusion` flags.
Transition ports pair a point with a zero-based index into `arcs`.
Center each line at `x` on baseline `y`. Names use 11-point bold text.
Other lines use 10-point text. `width` is a layout estimate, not a target
for stretching the glyphs. For compact labels and large token counts,
reduce the font size if the estimated text width (0.6 em per character)
exceeds the available space. Actual text bounds depend on the viewer’s font.
Node `tags` hold type and guard labels or a marking card with a leader.
The inscription style labels every arc. The callout style selects a place
by token count and space for the card.

If present, `legend.box` encloses a strip below the net. Draw each symbol
in `items[].glyph` according to its `kind`. Draw its `label` as one text
line. `options.fontFamily` applies to all text, including the legend.
If absent, use `Menlo,Consolas,monospace`.

`detail` retains the semantic record, including the marking on each place.
SVG groups expose it as JSON in `data-detail`. Use `data-kind`, `data-id`,
`data-name`, `data-source`, and `data-target` for inspection. The SVG
includes token data, guards and predicates, even when the labels omit them.

## What this package draws

- Places, ports, transitions, and consume / read / inhibit / produce arcs
- A selected marking inside each place
- Plain and fusion place copies and `beside` rows, including a shared copy between neighbors
- Decorations: highlight, note, summary, quiet colors, and shown token fields
- Authored views: positions, orthogonal routes, and spline style

## What stays outside

Document loading and the `velocitron-viz` command live in `packages/cli`
(`velocitron_cli.viz_main`). The umbrella keeps the `velocitron.viz:main`
entry. That command merges a fused drawing through `velocitron_merge` and
`validate_net`. Pass an already-merged net to `net_to_dot`. `.petrinet`
compilation ships in `packages/petrinet`. The play walkthrough ships in
`packages/play-check`, which calls `net_twin_dots` from this package.

The Python package also draws composition clusters, port diagrams, the
business overview, the feature legend, and the paired graphs a walkthrough
uses (`net_twin_dots`). The TypeScript package does not. It has no
composition overview, no standalone DOT legend, and no per-token step marks. Those need
the parsed composition and the play checker, which this package does not
carry. `@velocitron/core` still has no renderer of its own.

## Layout metrics

`layout_metrics(json_text)` reads one Graphviz `-Tjson` drawing and reports
how hard it is to follow. It measures the geometry Graphviz produced. It
does not guess a layout from DOT.

`velocitron-viz design.petrinet --metrics` renders the net, runs the engine
the DOT names (`dot`, or `neato` when a view pins positions), and prints
JSON. `velocitron-viz design.petrinet --metrics --view window` measures that
view. `velocitron-viz --metrics -` reads `-Tjson` from stdin. If the engine
is not on `PATH`, the command exits with an error.

Before layout, each arc edge is stamped `id="arc:<handle>"` on the statement
`RenderModel.arc_lines` names. An arc with an authored handle uses that
handle; any other arc uses its declaration index. An edge to a place copy
keeps the source arc's id. The report names each
crossing as `a→b × c→d` together with those ids.

`crossings` counts interior crossings of visible edges. A hit within ε of an
endpoint the two edges share is not a crossing. Adjacent edges that cross
away from that endpoint still count. `style=invis` edges, the `beside`
chains, are skipped. `overlaps` counts collinear runs, the shared channel an
ortho route often takes, and keeps them out of `crossings`.
`edge_node_overlaps` counts an edge drawn through a node that is not one of
its ends. `edge_length` is in points: total, mean, and the longest five
arcs. `bends` counts corners (a turn of at least 20 degrees that leaves the
straight chord), which is the useful number on an ortho route. Curves are
flattened until they are within a fixed tolerance of the chord, and hits
closer than ε are one hit. ε grows with the drawing.

`graphviz_version` and `engine` say what produced the numbers. Compare
crossings, overlaps, lengths, and bends only when they come from the same
Graphviz version. One version lays the same DOT out the same way on every
run. A different version may not. A gate should use a threshold, not an
exact count.

The metrics function and the arc-id stamp are Python. The TypeScript package
ports the standalone-net drawing (`netToDot`, `applyView`) and does not
measure a layout.
