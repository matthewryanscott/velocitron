---
name: pr-diagrams
description: Draw the one summary SVG that belongs at the top of a Velocitron pull request. Use whenever you open or update a pull request, or when a description needs a picture of what the merge changes.
---

# Pull request diagrams

Every pull request description begins with one SVG of what the merge changes. The picture is the first visible content. An HTML comment may stay above it. Use `tools/pr-diagrams/`. Do not hand-draw SVG coordinates. Do not commit the SVG or the PNG.

## Palette

Only these marks, always with the word as well as the shape:

- Added: Okabe-Ito blue (`#0072B2`) circle with a plus.
- Removed: Okabe-Ito vermillion (`#D55E00`) square with a cross.
- Changed: Okabe-Ito orange (`#E69F00`) triangle with an arrow.

Black is structure and ordinary words. Do not use red to mean "not included." Red means something the merge removes.

## Write a spec

Add a JSON file under `tools/pr-diagrams/specs/`. Layouts are `flow`, `before_after`, `columns`, `steps`, and `bands`. Copy the closest existing spec. Keep labels short. Prefer a before/after, or one flow when the merge only adds a path, over a list of file names.

`flow` uses `nodes` of `{text, sub, mark}`. `before_after` uses `before` and `after`, each `{label, flow}` with the same node shape. `columns` uses `columns` of `{title, lines, mark}`. `steps` uses `steps` in that same shape, with a black arrow between cards. `bands` uses `bands` of `{title, text, mark}`. `notes` is a list of short sentences under the picture. `mark` is `added`, `removed`, or `changed`.

## Render and check

```bash
python3 tools/pr-diagrams/render.py tools/pr-diagrams/specs/<name>.json \
  --svg /tmp/<name>.svg \
  --png /tmp/<name>.png \
  --check
```

`--check` must print `check ok`. Then open the PNG and look. Fix overlaps, clipped or overflowing text, arrows that touch a box or a word, cramped gaps, and any picture that takes more than about thirty seconds to understand. Render again and look again. `tools/pr-diagrams/TECHNIQUES.md` records the failures that already happened, including the arrow drawn through a sentence on pull request 7.

`python3 tools/pr-diagrams/render.py --self-test` checks measurement, wrapping, the arrow-through-a-sentence case, and the pull request 7 spec.

The geometric check does not need a rasterizer. PNG export prefers `rsvg-convert` and falls back to another local SVG rasterizer when that command is missing.

## Put it on the pull request

Do not commit the SVG or the PNG. Attach the SVG with the GitHub CLI. Alt text follows the path after `#`.

Creating the pull request, with the body referring to the file so GitHub rewrites that reference to the uploaded asset:

```bash
gh pr create --title "..." --body-file /tmp/pr-body.md \
  --attach "/tmp/<name>.svg#What the merge changes"
```

In `/tmp/pr-body.md`, the picture is the first visible content. A normal markdown image whose path is the attached file, for example `![What the merge changes](/tmp/<name>.svg)`, is enough. An HTML comment may sit above it. Paths in a `--body-file` are relative to that file's directory, then the working directory.

On an existing pull request, `--attach` without `--body` keeps the current body and appends the picture:

```bash
gh pr edit <number> --attach "/tmp/<name>.svg#What the merge changes"
```

Putting the picture at the top means rewriting the body so the image reference is the first visible content:

```bash
gh pr edit <number> --body-file /tmp/pr-body.md \
  --attach "/tmp/<name>.svg#What the merge changes"
```

A comment uses the same flag:

```bash
gh pr comment <number> --body "..." --attach "/tmp/<name>.svg#What the merge changes"
```

Screenshots use the same `--attach` flags. They are not committed either. Confirm the rendered body contains an `<img>` whose source is the uploaded asset.
