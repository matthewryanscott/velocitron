"""``velocitron equiv``: two nets are the same net up to renaming (ADR 0042).

The fixtures in fixtures/lock hold one lock three ways: a single net, a flat
composition of its pieces, and a composition that uses another composition.
"""

from __future__ import annotations

import json
import shutil
from dataclasses import replace
from pathlib import Path

import pytest

from velocitron_cli import main as velocitron_main
from velocitron_equiv import compare
from velocitron_analysis import load
from velocitron_equiv import equiv as equiv_module
from velocitron_petrinet import parse_petrinet_text

LOCK = Path(__file__).parent / "fixtures" / "lock"
_SINGLE = (LOCK / "single.petrinet").read_text(encoding="utf-8")
_TAKE = (LOCK / "take.petrinet").read_text(encoding="utf-8")
_COIN_CHOICE = (
    Path(__file__).parents[3] / "examples" / "capability-ladder" / "02-coin-choice"
)


@pytest.fixture
def lock_nets(tmp_path: Path) -> Path:
    for source in LOCK.iterdir():
        shutil.copy(source, tmp_path / source.name)
    return tmp_path


def _write(directory: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        (directory / name).write_text(text, encoding="utf-8")


def test_the_nested_and_flat_compositions_are_equivalent(lock_nets: Path) -> None:
    # given:
    nested, nested_composed = load(lock_nets / "nested.petrinet")
    flat, flat_composed = load(lock_nets / "flat.petrinet")

    # when:
    result = compare(flat, nested, flat_composed, nested_composed)

    # then:
    assert result.differences == ()
    assert ("(take.busy)", "(pair.take.busy)") in result.renaming


def test_a_composition_is_equivalent_to_the_single_net(lock_nets: Path) -> None:
    # given:
    single, _ = load(lock_nets / "single.petrinet")
    flat, flat_composed = load(lock_nets / "flat.petrinet")

    # when:
    result = compare(single, flat, None, flat_composed)

    # then: same behavior; the ports of the pieces are interface facts only
    assert result.equivalent
    assert ("(lock)", "(give.lock__take.lock)") in result.renaming
    assert "(done): no port in the first net, output port job in the second" in (
        result.interface
    )


def test_a_changed_predicate_is_a_difference(lock_nets: Path) -> None:
    # given:
    _write(
        lock_nets, {"changed.petrinet": _SINGLE + '@lock_in predicate cel "id == 1"\n'}
    )
    single, _ = load(lock_nets / "single.petrinet")
    changed, _ = load(lock_nets / "changed.petrinet")

    # when:
    result = compare(single, changed)

    # then:
    assert result.differences == (
        "arc (lock) -key-> [take]: predicate none in the first net, `id == 1` in "
        "the second",
    )


def test_a_wired_lock_is_not_the_same_as_a_supplied_one(lock_nets: Path) -> None:
    # given: the lock is closed when no member says the environment supplies it
    _write(
        lock_nets,
        {
            "take.petrinet": _TAKE.replace("(lock) annotation fusion true\n", ""),
        },
    )
    single, _ = load(lock_nets / "single.petrinet")
    flat, flat_composed = load(lock_nets / "flat.petrinet")

    # when:
    result = compare(single, flat, None, flat_composed)

    # then:
    assert result.differences == (
        "place (lock) supplied by the environment: yes in the first net, no in "
        "the second",
    )


def test_the_equiv_command_exits_by_the_result(
    lock_nets: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # when:
    same = velocitron_main(
        ["equiv", str(lock_nets / "flat.petrinet"), str(lock_nets / "nested.petrinet")]
    )
    same_out = capsys.readouterr().out
    _write(
        lock_nets,
        {
            "changed.petrinet": _SINGLE.replace(
                "[take] -job-> (busy)", "[take] -job-> (done)"
            )
        },
    )
    different = velocitron_main(
        [
            "equiv",
            "--json",
            str(lock_nets / "single.petrinet"),
            str(lock_nets / "changed.petrinet"),
        ]
    )
    different_out = json.loads(capsys.readouterr().out)
    missing = velocitron_main(
        ["equiv", str(lock_nets / "none.petrinet"), str(lock_nets / "flat.petrinet")]
    )

    # then:
    assert same == 0
    assert same_out.startswith("equivalent up to renaming:")
    assert different == 1
    assert different_out["equivalent"] is False
    assert (
        "arc [take] -job-> (busy) is only in the first net"
        in different_out["differences"]
    )
    assert missing == 2


def test_coin_choice_examples_report_the_order_difference_in_text(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # given: the ordered example accepts first and the order-free example returns first
    ordered = _COIN_CHOICE / "coin-choice.petrinet"
    order_free = _COIN_CHOICE / "coin-choice-order-free.petrinet"

    # when:
    status = velocitron_main(["equiv", str(ordered), str(order_free)])
    output = capsys.readouterr().out

    # then:
    assert status == 1
    (difference,) = (
        line for line in output.splitlines() if line.startswith("  - transition order:")
    )
    assert "[accept_coin]" in difference
    assert "[return_coin]" in difference
    assert "can be enabled together" in difference


def test_coin_choice_reorder_exits_one_with_a_json_order_difference(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: the same coin choice with only its transition list reversed
    original = _COIN_CHOICE / "coin-choice-order-free.json"
    document = json.loads(original.read_text(encoding="utf-8"))
    document["transitions"].reverse()
    reordered = tmp_path / "reordered.json"
    reordered.write_text(json.dumps(document), encoding="utf-8")

    # when:
    status = velocitron_main(["equiv", "--json", str(original), str(reordered)])
    result = json.loads(capsys.readouterr().out)

    # then: either transition can fire first, but the list picks a different one
    assert status == 1
    assert result["equivalent"] is False
    (difference,) = result["differences"]
    assert difference.startswith("transition order:")
    assert "[return_coin]" in difference
    assert "[accept_coin]" in difference
    assert "can be enabled together" in difference


def test_explicit_dsl_transition_order_can_change_equivalence(tmp_path: Path) -> None:
    # given: the authored ranks change, but the arc ranks and lines stay the same
    original = _COIN_CHOICE / "coin-choice.petrinet"
    text = original.read_text(encoding="utf-8")
    reordered = tmp_path / "reordered.petrinet"
    reordered.write_text(
        text.replace(
            "[accept_coin] order 1\n[return_coin] order 2",
            "[accept_coin] order 2\n[return_coin] order 1",
        ),
        encoding="utf-8",
    )
    first, _ = load(original)
    second, _ = load(reordered)

    # when:
    result = compare(first, second)

    # then:
    assert not result.equivalent
    (difference,) = result.differences
    assert difference.startswith("transition order:")
    assert "can be enabled together" in difference


def test_sequential_transitions_can_be_reordered() -> None:
    # given: a single token moves around a closed cycle
    first = parse_petrinet_text(
        """\
net cycle
(waiting) -job-> [start] -job-> (running)
(running) -job-> [finish] -job-> (waiting)
marking initial (waiting) <- $job
$job: job {}
"""
    )
    second = replace(first, transitions=first.transitions[::-1])

    # when:
    result = compare(first, second)

    # then: the pair is never enabled together
    assert result.equivalent


def test_independent_enabled_transitions_cannot_be_reordered() -> None:
    # given: two transitions use separate tokens and share no places
    first = parse_petrinet_text(
        """\
net independent
(parcel) -job-> [scan]
(letter) -job-> [stamp]
marking initial (parcel) <- $job
marking initial (letter) <- $job
$job: job {}
"""
    )
    second = replace(first, transitions=first.transitions[::-1])

    # when:
    result = compare(first, second)

    # then: the first firing changes even without a conflict over a token
    assert not result.equivalent
    (difference,) = result.differences
    assert "[scan]" in difference
    assert "[stamp]" in difference
    assert "can be enabled together" in difference


def test_an_input_port_can_witness_reordered_transitions_in_the_second_net() -> None:
    # given: only the second net can receive a token at the empty place
    text = """\
net repeat
(ready) -job-> [scan] -job-> (ready)
(ready) -job-> [stamp] -job-> (ready)
"""
    first = parse_petrinet_text(text)
    opened = parse_petrinet_text(text + "(ready) port input job\n")
    second = replace(opened, transitions=opened.transitions[::-1])

    # when:
    result = compare(first, second)

    # then:
    assert not result.equivalent
    (difference,) = result.differences
    assert difference.startswith("transition order:")
    assert "[scan]" in difference
    assert "[stamp]" in difference
    assert "can be enabled together in the second net" in difference


def test_distinct_priorities_do_not_hide_an_order_change_under_first_found() -> None:
    # given: each transition keeps its own priority when the order changes
    coin, _ = load(_COIN_CHOICE / "coin-choice-order-free.json")
    first = replace(
        coin,
        transitions=[
            replace(transition, priority=priority)
            for priority, transition in enumerate(coin.transitions, start=1)
        ],
    )
    second = replace(first, transitions=first.transitions[::-1])

    # when:
    result = compare(first, second)

    # then: first-found does not use priority to pick a transition
    assert not result.equivalent
    (difference,) = result.differences
    assert "can be enabled together" in difference


def test_state_cap_distinguishes_unresolved_order_from_a_later_witness(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # given: release comes first, but discard has higher priority
    first = parse_petrinet_text(
        """\
net dispatch
(stored) -job-> [release] -job-> (ready)
(stored) -job-> [discard] -job-> (discarded)
(ready) -job-> [send] -job-> (stored)
(ready) -job-> [hold] -job-> (stored)
[release] priority 1
[send] priority 2
[hold] priority 3
[discard] priority 4
marking initial (stored) <- $job
$job: job {}
"""
    )
    release, discard, send, hold = first.transitions
    second = replace(first, transitions=[release, discard, hold, send])

    # when:
    witnessed = compare(first, second)
    monkeypatch.setattr(equiv_module, "_ORDER_MAX_STATES", 1)
    unresolved = compare(first, second)

    # then: a capped comparison cannot report equivalence or claim a witness
    assert not witnessed.equivalent
    (witnessed_difference,) = witnessed.differences
    assert "[send]" in witnessed_difference
    assert "[hold]" in witnessed_difference
    assert "can be enabled together" in witnessed_difference
    assert not unresolved.equivalent
    (unresolved_difference,) = unresolved.differences
    assert unresolved_difference.startswith("transition order:")
    assert "[send]" in unresolved_difference
    assert "[hold]" in unresolved_difference
    assert "co-enablement could not be ruled out" in unresolved_difference
    assert "state cap" in unresolved_difference
    assert "can be enabled together" not in unresolved_difference


@pytest.mark.parametrize(
    "topology",
    [
        "(source) -job-> [start]",
        "(source) -job-> [start] -job-> (ready)\n(ready) -job-> [finish]",
    ],
    ids=["single transition", "same order"],
)
def test_unchanged_transition_order_needs_no_exploration(
    topology: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # given:
    def unexpected_exploration(*args: object, **kwargs: object) -> None:
        pytest.fail("equiv explored a net with unchanged transition order")

    monkeypatch.setattr(equiv_module, "co_enabled_pairs", unexpected_exploration)
    source = f"net job_flow\n{topology}\n"
    first = parse_petrinet_text(source)
    second = parse_petrinet_text(source)

    # when:
    result = compare(first, second)

    # then:
    assert result.equivalent
