"""Find a path that can add the same multiset of tokens on every repetition."""

from __future__ import annotations

from collections import Counter
from itertools import chain
from typing import TYPE_CHECKING

from velocitron_engine import Marking, Token

from .firing import token_key
from .report import Finding, Move, marking_json

if TYPE_CHECKING:
    from .soundness import Explorer


def find_pump(explorer: Explorer, index: int) -> Finding | None:
    """Return a repeatable strict cover on the discovery path to this state."""
    end = explorer.states[index]
    if end.final or explorer.model.unsupported or explorer.model.unplaced_timers:
        return None

    # Given a path with no new arrivals, finite updates or capped firings.
    # These counters only increase, so a mismatch also rules out older ancestors.
    steps: list[tuple[Marking, Move]] = []
    while index in explorer.parent:
        index, move_id = explorer.parent[index]
        start = explorer.states[index]
        move = explorer.moves[move_id]
        if start.used != end.used or move.kind == "advance":
            break
        steps.append((start.marking, move))

        # When the end contains every original token and at least one more.
        growth, changed = _cover(start.marking, end.marking)
        if not growth or changed & explorer.roles.clocks:
            continue
        if not all(
            _repeatable(explorer, m, step, growth, changed) for m, step in steps
        ):
            continue

        # Then every step preserves the surplus, and each turn adds it again.
        place = min(growth)
        before = len(start.marking.get(place, ()))
        after = len(end.marking[place])
        return Finding(
            kind="pump",
            summary=(
                f"The pump raises the token count in ({place}) from {before} to {after} "
                "and can repeat without limit."
            ),
            place=place,
            path=tuple(explorer.moves[i] for i in explorer.path_to(index)),
            cycle=tuple(step for _, step in reversed(steps)),
            marking=marking_json(start.marking),
        )
    return None


def _cover(before: Marking, after: Marking) -> tuple[dict[str, list[Token]], set[str]]:
    """Return surplus tokens and places whose token order or contents changed."""
    if any(len(tokens) > len(after.get(p, ())) for p, tokens in before.items()):
        return {}, set()
    growth: dict[str, list[Token]] = {}
    changed: set[str] = set()
    for place, tokens in after.items():
        original = before.get(place, ())
        if tokens is original:
            continue
        keys = [token_key(t) for t in original]
        remaining = Counter(keys)
        for i, token in enumerate(tokens):
            key = token_key(token)
            if i >= len(keys) or keys[i] != key:
                changed.add(place)
            if remaining[key]:
                remaining[key] -= 1
            else:
                growth.setdefault(place, []).append(token)
        if any(remaining.values()):
            return {}, set()
    return growth, changed


def _repeatable(
    explorer: Explorer,
    marking: Marking,
    move: Move,
    growth: dict[str, list[Token]],
    changed: set[str],
) -> bool:
    # A place needs at most one token per start, even in overlapping finals.
    # Test every intermediate marking with all growing final places full.
    if explorer.roles.final.intersection(growth):
        starts = explorer.environment.starts
        counts = {
            p: range(starts) if p in growth else marking.get(p, ())
            for p in explorer.roles.final
        }
        if explorer.roles.finished(counts, starts):
            return False

    if move.kind == "update":
        return move.place not in growth
    name = move.transition
    assert name is not None
    if explorer.priority_mode and name not in explorer.record_moves:
        for rival, priority in explorer.priority.items():
            if priority <= explorer.priority[name] or rival in explorer.record_moves:
                continue
            if _can_gain_binding(explorer, rival, marking, growth, changed):
                return False

    # The engine removes the first equal token. Python equality can conflate
    # distinct JSON values such as true and 1 if the removal order changes.
    for place, bound in move.binding:
        if place in changed and any(
            token == chosen and token_key(token) != token_key(chosen)
            for token in chain(marking.get(place, ()), growth.get(place, ()))
            for chosen in bound
        ):
            return False

    augmented = marking
    for arc in explorer.model.inputs.get(name, ()):
        place, pattern = arc.from_place, arc.consume
        assert place is not None and pattern is not None
        if pattern.mode == "inhibit":
            if place in growth:
                augmented = augmented.set(
                    place, chain(marking.get(place, ()), growth[place])
                )
        elif pattern.weight > 1 and place in changed:
            # A weighted arc binds in insertion order. Only equal tokens
            # guarantee the same ordered selection after a permutation.
            bound = dict(move.binding)[place]
            if any(token_key(t) != token_key(bound[0]) for t in bound[1:]):
                return False
    if augmented is marking:
        return True

    # One copy of the surplus suffices for every zero-test, including a
    # correlate. More copies cannot change which tokens match this binding.
    wanted = {p: tuple(map(token_key, tokens)) for p, tokens in move.binding}
    reservation = explorer.firing.engine.reserve(
        explorer.net,
        augmented,
        name,
        attempt=0,
        choose=lambda binding: all(
            tuple(map(token_key, binding[p])) == keys for p, keys in wanted.items()
        ),
    )
    return reservation is not None


def _can_gain_binding(
    explorer: Explorer,
    rival: str,
    marking: Marking,
    growth: dict[str, list[Token]],
    changed: set[str],
) -> bool:
    """Could later turns enable a higher priority transition?"""
    # A rival can need many turns to meet a weight. Treat every growing
    # input as unlimited. Inhibitors alone can only remove bindings.
    possible = False
    for arc in explorer.model.inputs.get(rival, ()):
        place, pattern = arc.from_place, arc.consume
        assert place is not None and pattern is not None
        if pattern.mode == "inhibit":
            continue
        if place in growth:
            possible = True
        elif len(marking.get(place, ())) < pattern.weight:
            return False
        elif pattern.weight > 1 and place in changed:
            possible = True
    return possible
