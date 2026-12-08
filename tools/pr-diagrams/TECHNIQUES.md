# What the diagram kit learned

Pull request 7's first picture looked odd because the arrow was a fixed line through a sentence. The words "Triangle" and "Arrow back" described the symbols instead of the change, and "changed" floated between a list of steps with no before and after.

## What works

- A before panel and an after panel, with one orange "changed" arrow in the gap between them.
- A single left-to-right flow when the merge only adds a path.
- A few large labels. A person should get the change in about thirty seconds without reading code.
- The symbol sits on the same line as the title it marks. A plus dropped under the title reads as a second, unlabeled row.
- Arrows live only in the measured gap between boxes. They stop short of the box edge.
- Text is wrapped from DejaVu Sans widths, and the checker rejects a text box that leaves its card or meets an arrow.
- Black is for structure (borders, ordinary "then" arrows, words). Blue, red, and orange are only the three marks.

## What to avoid

- Hand-placed coordinates. They are how the pull request 7 arrow landed on top of a sentence.
- Using the red cross to mean "we did not add this." Red means something the merge removes.
- Naming the symbol in the sentence ("the triangle means…"). The legend already says that. The picture should name the change.
- A second copy of the same story: a row of chips and then the same row as a flow.
- Letting a subtitle collide with a plus by centering the symbol on the whole box.

## Check

```bash
python3 tools/pr-diagrams/render.py tools/pr-diagrams/specs/pr-7.json \
  --svg /tmp/change.svg --png /tmp/change.png --check
```

`--check` is the geometric pass. Then open the PNG and look. Fix the spec or the layout, render again, and look again before the pull request body is updated. Do not commit the SVG or the PNG.
