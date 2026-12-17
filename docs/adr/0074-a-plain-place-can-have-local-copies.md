# A plain place can have local copies

**Status:** Accepted (2026-12-16). Extends ADR 0029, 0068, 0071 and 0072.

A shared clock can have a long read arc to each transition. Authors want
one clock next to each reader. `annotation fusion true` gives that layout,
but it also tells the prover that the environment supplies the place.
Drawing a shorter arc must not change what the net can prove.

## Decision 1: choose copies without changing the place

```text
decorate (clock) copies
decorate (clock) beside right
view overview fusion (clock) single
```

`decoration.copies` adds `decorations["place:clock"].copies = true` to
`petrinet.dsl/v1`. Like `single`, it applies without a view, including in a
Markdown fence. Neither fact writes a place annotation. A view can now use
`fusion (P) single` or `fusion (P) copies` for any declared place.

The first applicable rule wins:

1. `--no-fusion` draws every place once as an ordinary node.
2. The active view selects `single` or `copies` for the place.
3. The place decoration selects `single` or `copies`.
4. A fusion place has copies. A plain place has one node.

A repeated choice is harmless. We accept `copies` on a fusion place without
warning so the drawing choice can stay explicit if the annotation changes.
`single` and `copies` conflict on the same place. ADR 0071 still restricts
the `single` decoration to fusion places and rejects `single` with `beside`.
Neither a transition nor an arc handle can have a `copies` decoration.

## Decision 2: distinguish copies from supply

Each transition gets one local copy for all its arcs to the place, regardless
of direction or arc kind. A plain copy has a solid gray outline (DOT class
`copy`). A dashed gray outline still means a fusion place. Each copy shows
the same marking when the renderer shows tokens. These are views of one
place, not separate token stores.

`beside` requires a fusion place, a `copies` decoration or at least one view
that selects `copies`. Otherwise PN202 points to the drawing choice, not a
change to the net. A render that selects `single` omits the place's rows.
The usual sharing rules apply within a row (ADR 0035 and 0070). Only inputs
drawn once count when the renderer groups sibling transitions. Use a fixed
side or `unshared` to keep separate copies even between siblings.

## Decision 3: use the same copy positions

`(P)@[T]` can name a plain copy if the decoration or that view requests
copies and `T` touches `P`. Another view cannot supply the missing copy.
ADR 0068 applies to relative bases and shared copies. The copy position wins
over the whole-place position, then the `beside` offset (ADR 0067 and 0072).
A view that overrides a `copies` decoration with `single` uses the whole-place
position and ignores copy positions. `single-copy-position` warns as before.

## Consequences

Python and TypeScript share conformance case `29-decoration-copies` (ADR 0025,
Decision 5). `explain`, `prove` and `play` keep the same place. PlantUML
sequence diagrams still show lifelines, not the nodes of the net drawing.
