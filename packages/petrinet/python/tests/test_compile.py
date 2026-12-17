"""The public compile seam turns .petrinet text into canonical JSON."""

from __future__ import annotations

import pytest
from velocitron_dsl import PetrinetDslError, emit_petrinet
from velocitron_petrinet import compile_petrinet_text, parse_net

_NET = """net coin_deposit "Coin deposit"

(coin_slot) -coin-> [accept_coin] -coin-> (cash_box)
"""


def test_compile_petrinet_text_returns_a_canonical_net() -> None:
    # given: one net with a single chain
    # when: the package compiles it
    document = compile_petrinet_text(_NET, "coin_deposit.petrinet")
    # then: the result is a canonical net, not contribution IR
    assert document["name"] == "coin_deposit"
    assert document["description"] == "Coin deposit"
    assert {place["name"] for place in document["places"]} == {"coin_slot", "cash_box"}
    assert "contributions" not in document
    assert "format" not in document
    # and: the closing parser accepts that document
    net = parse_net(document)
    assert net.name == "coin_deposit"


_UNSHARED = """\
net copies

(idle) -job-> [go]
(clock) -now->? [go]
(clock) annotation fusion true
decorate (clock) beside unshared
"""

_SIDED = """\
net copies

(idle) -job-> [go]
(clock) -now->? [go]
(clock) annotation fusion true
decorate (clock) beside left unshared
"""

_SHARED = """\
net copies

(idle) -job-> [go]
(clock) -now->? [go]
(clock) annotation fusion true
decorate (clock) beside
"""


def _beside(source: str) -> dict[str, object]:
    document = compile_petrinet_text(source, "copies.petrinet")
    decorations = document["annotations"]["petrinet.dsl/v1"]["decorations"]
    return decorations["place:clock"]["beside"]


def test_beside_unshared_lowers_to_share_false_and_round_trips() -> None:
    # given: a fusion place decorated beside unshared
    # when: the package compiles it and emits the canonical source
    document = compile_petrinet_text(_UNSHARED, "copies.petrinet")
    emitted = emit_petrinet(document)
    # then: the payload opts out of sharing, and emission restores the modifier
    assert _beside(_UNSHARED) == {"share": False}
    assert "decorate (clock) beside unshared\n" in emitted
    assert compile_petrinet_text(emitted, "copies.petrinet") == document
    assert emit_petrinet(compile_petrinet_text(emitted, "copies.petrinet")) == emitted


def test_beside_left_unshared_keeps_the_side_and_round_trips() -> None:
    # given: a fixed side together with unshared
    document = compile_petrinet_text(_SIDED, "copies.petrinet")
    emitted = emit_petrinet(document)
    # then: both facts survive, and the source round-trips
    assert _beside(_SIDED) == {"side": "left", "share": False}
    assert "decorate (clock) beside left unshared\n" in emitted
    assert compile_petrinet_text(emitted, "copies.petrinet") == document


def test_beside_without_unshared_omits_share() -> None:
    # given: beside with no modifier
    document = compile_petrinet_text(_SHARED, "copies.petrinet")
    # then: sharing stays the default, and emission does not add unshared
    assert _beside(_SHARED) == {}
    assert "unshared" not in emit_petrinet(document)


_CHOICE = """\
net choice
(seed) -job-> [lend]
(seed) -job-> [recall]
(badge) -flag->? [lend]
(badge) -flag->? [recall]
decorate (badge) beside
view lanes position (badge)@[lend] at {"x": 1, "y": 0}
view lanes position (badge)@[recall] at {"x": 2, "y": 0}
"""


def test_copy_sharing_uses_the_inputs_drawn_once_in_each_view() -> None:
    # given: both inputs have copies in lanes, but only badge has copies in pair
    source = (
        _CHOICE
        + """\
view pair position (badge)@[lend] at {"x": 3, "y": 0}
view lanes fusion (seed) copies
view lanes fusion (badge) copies
view pair fusion (badge) copies
"""
    )
    # when: the views choose their modes after the positions
    document = compile_petrinet_text(source, "choice.petrinet")
    emitted = emit_petrinet(document)
    # then: lanes keeps two points, and pair rejects a second, different point
    views = document["annotations"]["petrinet.dsl/v1"]["views"]
    assert views["lanes"]["positions"]["place:badge@transition:recall"]["x"] == 2
    assert compile_petrinet_text(emitted, "choice.petrinet") == document
    with pytest.raises(PetrinetDslError, match="shared place copy .* in view 'pair'"):
        compile_petrinet_text(
            source + 'view pair position (badge)@[recall] at {"x": 4, "y": 0}\n',
            "choice.petrinet",
        )


def test_single_view_keeps_ignored_positions_without_pairing_them() -> None:
    # given: a view that collapses a copied plain place
    source = _CHOICE + "decorate (badge) copies\nview lanes fusion (badge) single\n"
    # when: its two positions disagree
    document = compile_petrinet_text(source, "choice.petrinet")
    # then: they survive for lint, but no shared node uses them
    payload = document["annotations"]["petrinet.dsl/v1"]
    assert payload["decorations"]["place:badge"] == {"beside": {}, "copies": True}
    assert len(payload["views"]["lanes"]["positions"]) == 2
    assert compile_petrinet_text(emit_petrinet(document), "choice.petrinet") == document


def test_another_view_cannot_authorize_a_plain_copy_position() -> None:
    # given: only pair draws badge as copies
    source = _CHOICE + "view pair fusion (badge) copies\n"
    # when: lanes tries to position one of them
    # then: neither resolution nor emission accepts that position
    with pytest.raises(PetrinetDslError, match="has no copies in this view"):
        compile_petrinet_text(source, "choice.petrinet")
    document = compile_petrinet_text(
        source + "decorate (badge) copies\nview lanes fusion (seed) copies\n",
        "choice.petrinet",
    )
    payload = document["annotations"]["petrinet.dsl/v1"]
    del payload["decorations"]["place:badge"]["copies"]
    with pytest.raises(ValueError, match="has no copies in this view"):
        emit_petrinet(document)
