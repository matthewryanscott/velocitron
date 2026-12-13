"""Prover reports do not depend on declaration order."""

from __future__ import annotations

import json
import shutil
from hashlib import sha256
from pathlib import Path
from typing import Any

import pytest

from velocitron_cli import main
from velocitron_play import read_play
from velocitron_play_check import check_play

FIXTURES = Path(__file__).parent / "fixtures"
BENCHMARKS = Path(__file__).resolve().parents[3] / "benchmarks" / "prover" / "nets"
COOKIE_VENDING = (
    Path(__file__).resolve().parents[3]
    / "examples"
    / "capability-ladder"
    / "03-cookie-vending"
    / "cookie-vending.petrinet"
)


def _reverse_arcs(text: str) -> str:
    lines = text.splitlines(keepends=True)
    arcs = iter(reversed([line for line in lines if "->" in line]))
    return "".join(next(arcs) if "->" in line else line for line in lines)


def _copies(tmp_path: Path, original: str, reordered: str) -> tuple[Path, Path]:
    assert original != reordered
    first = tmp_path / "original.petrinet"
    second = tmp_path / "reordered.petrinet"
    first.write_text(original, encoding="utf-8")
    second.write_text(reordered, encoding="utf-8")
    return first, second


def _run_reports(
    path: Path,
    capsys: pytest.CaptureFixture[str],
    exit_code: int,
    facts: tuple[str, ...],
) -> tuple[str, str, dict[str, Any], dict[str, str]]:
    # Keep the counterexample directory fixed so the report paths match.
    directory = path.parent / "plays"
    args = ["prove", str(path), "--counterexamples", str(directory)]
    for fact in facts:
        args += ["--fact", fact]

    assert main(args) == exit_code
    text, errors = capsys.readouterr()
    assert not errors
    assert text.startswith(f"{path} — net ")
    text = text.removeprefix(str(path))

    assert main([*args, "--json"]) == exit_code
    raw_json, errors = capsys.readouterr()
    assert not errors
    report = json.loads(raw_json)
    assert report["source"] == str(path)
    source_line = f'  "source": {json.dumps(str(path), ensure_ascii=False)},\n'
    assert source_line in raw_json
    raw_json = raw_json.replace(source_line, "", 1)

    plays: dict[str, str] = {}
    for fact in report["facts"]:
        for finding in fact["findings"]:
            if "play" not in finding:
                continue
            play = Path(finding["play"])
            checked = check_play(read_play(play))
            assert checked.passed, (play, [d.render() for d in checked.diagnostics()])
            title, net, rest = play.read_text(encoding="utf-8").split("\n", 2)
            assert net == f'net "../{path.name}"'
            plays[play.name] = f"{title}\n{rest}"
    return text, raw_json, report, plays


def _compare_reports(
    paths: tuple[Path, Path],
    capsys: pytest.CaptureFixture[str],
    exit_code: int,
    *facts: str,
) -> tuple[str, dict[str, Any], dict[str, str]]:
    text, raw_json, report, plays = _run_reports(paths[0], capsys, exit_code, facts)
    reordered_text, reordered_json, _, reordered_plays = _run_reports(
        paths[1], capsys, exit_code, facts
    )
    assert reordered_text == text
    assert reordered_json == raw_json
    assert reordered_plays == plays
    return text, report, plays


def _proof(report: dict[str, Any], subject: str) -> dict[str, Any]:
    (proof,) = [p for p in report["facts"] if p["subject"].startswith(subject)]
    return proof


def test_mutex_semiflows_keep_their_names_when_arcs_move(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: the mutex net with its arc lines in opposite orders
    original = (FIXTURES / "prove" / "mutex.petrinet").read_text(encoding="utf-8")
    paths = _copies(tmp_path, original, _reverse_arcs(original))

    # when: both copies report their place invariants
    text, report, _ = _compare_reports(paths, capsys, 0, "invariants")

    # then: each numbered semiflow has the same terms in name order
    assert report["status"] == "proved"
    assert [list(p["details"]["weights"].items()) for p in report["facts"]] == [
        [("crit1", 1), ("crit2", 1), ("free", 1)],
        [("crit1", 1), ("idle1", 1)],
        [("crit2", 1), ("idle2", 1)],
    ]
    assert "crit1 + crit2 + free = 1" in text


def test_choice_witnesses_keep_their_expectations_when_arcs_move(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: a choice where a cancelled order can match two transitions
    original = (FIXTURES / "prove" / "orders.petrinet").read_text(encoding="utf-8")
    paths = _copies(tmp_path, original, _reverse_arcs(original))

    # when: both copies report choice coverage and write their witnesses
    text, report, plays = _compare_reports(paths, capsys, 1, "choice")

    # then: the gap and overlap have playable witnesses with transitions in name order
    choice = _proof(report, "choice at (orders)")
    assert choice["status"] == "refuted"
    assert choice["details"]["transitions"] == ["cancel", "refund", "ship"]
    gap, overlap = choice["findings"]
    assert gap["kind"] == "gap" and gap["cases"] == {"status": "⟨other⟩"}
    assert overlap["kind"] == "overlap" and overlap["enabled"] == ["cancel", "refund"]
    assert overlap["witness"] == {
        "orders": [{"type": "purchase", "data": {"amount": 101, "status": "cancelled"}}]
    }
    assert "choice at (orders): [cancel] | [refund] | [ship]" in text
    assert len(plays) == 2
    assert plays[Path(gap["play"]).name].endswith(
        "expect not enabled [cancel] [refund] [ship]\n"
    )
    assert plays[Path(overlap["play"]).name].endswith(
        "expect enabled [cancel] [refund]\nexpect not enabled [ship]\n"
    )


def test_instance_color_tie_keeps_the_same_reports_when_arcs_move(
    tmp_path: Path, capsysbinary: pytest.CaptureFixture[bytes]
):
    # given: the cookie vending net without its domains file
    original = COOKIE_VENDING.read_text(encoding="utf-8")
    reordered = _reverse_arcs(original)
    assert reordered != original
    path = tmp_path / COOKIE_VENDING.name
    path.write_text(original, encoding="utf-8")

    def reports(exit_code: int, *options: str) -> tuple[bytes, bytes]:
        args = ["prove", str(path), *options]
        assert main(args) == exit_code
        text, errors = capsysbinary.readouterr()
        assert not errors
        assert main([*args, "--json"]) == exit_code
        raw_json, errors = capsysbinary.readouterr()
        assert not errors
        return text, raw_json

    # when: the prover runs before and after the arc lines move at the same path
    text, raw_json = reports(0)
    path.write_text(reordered, encoding="utf-8")
    reordered_text, reordered_json = reports(0)

    # then: both reports explain the tie and do not explore the net
    assert reordered_text == text
    assert reordered_json == raw_json
    assert sha256(reordered_json).digest() == sha256(raw_json).digest()
    reason = (
        "instance color is ambiguous: coin, packet, signal tie; "
        'name "instance" in the domains file'
    )
    assert f"why unknown: {reason}".encode() in text
    report = json.loads(raw_json)
    assert report["status"] == "unknown"
    assert report["model"] == {}
    assert "exploration" not in report
    assert {(fact["fact"], fact["subject"]) for fact in report["facts"]} == {
        ("choice", "choice coverage"),
        ("invariant", "place invariants"),
        ("soundness", "soundness"),
    }
    assert [(fact["status"], fact["reason"]) for fact in report["facts"]] == [
        ("unknown", reason),
    ] * 3

    # when: an explicit domains file names coin as the instance color
    domains = tmp_path / "settings.json5"
    domains.write_text("{ instance: 'coin', }\n", encoding="utf-8")
    reordered_reports = reports(1, "--domains", str(domains))
    path.write_text(original, encoding="utf-8")
    resolved_reports = reports(1, "--domains", str(domains))

    # then: both arc orders report the same concrete result and choice refutation
    assert resolved_reports == reordered_reports
    resolved = json.loads(resolved_reports[1])
    assert resolved["status"] == "refuted"
    assert _proof(resolved, "choice at (coin_slot)")["status"] == "refuted"
    assert resolved["exploration"]["states"] > 1


def test_dead_transitions_in_readers_keep_name_order(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: without an ISBN override, the instance cannot use either copy
    original = (BENCHMARKS / "readers.petrinet").read_text(encoding="utf-8")
    header, topology = original.split("\n\n", 1)
    transitions = ["[write]\n", "[stop_write]\n", "[stop_read]\n", "[read]\n"]
    paths = _copies(
        tmp_path,
        f"{header}\n\n{''.join(transitions)}\n{topology}",
        f"{header}\n\n{''.join(reversed(transitions))}\n{topology}",
    )

    # when: both copies report soundness
    text, report, _ = _compare_reports(paths, capsys, 1, "soundness")

    # then: the completed exploration reports each dead transition in name order
    assert not report["exploration"]["capped"]
    dead = _proof(report, "no dead transitions")
    assert dead["status"] == "refuted"
    assert [(f["kind"], f["transition"]) for f in dead["findings"]] == [
        ("dead", "read"),
        ("dead", "stop_read"),
        ("dead", "stop_write"),
        ("dead", "write"),
    ]
    assert text.index("[read] never fires.") < text.index("[write] never fires.")


def test_deadlock_play_keeps_output_and_final_place_order_when_arcs_move(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: only split can fire. Join needs a token that only join can produce.
    original = (
        "net blocked_join\n\n"
        "(saved)\n"
        "@take: (start) -> [split] -> (z_wait)\n"
        "[split] -> (a_wait)\n"
        "(permit) -> [split]\n"
        "(z_wait) -> [join] -> (z_done)\n"
        "(a_wait) -> [join] -> (a_done)\n"
        "(gate) -> [join] -> (gate)\n"
        "[join] -> (start)\n"
        "[join] -> (permit)\n\n"
        "@take weight 2\n"
        "marking initial (start) <- 3\n"
        "marking initial (permit) <- 3\n"
        '$later: token {"rank": 2}\n'
        '$earlier: token {"rank": 1}\n'
        "marking initial (saved) <- $later\n"
        "marking initial (saved) <- $earlier\n"
        "final (z_done) + (a_done)\n"
    )
    paths = _copies(tmp_path, original, _reverse_arcs(original))

    # when: both copies report soundness and write the deadlock counterexample
    text, report, plays = _compare_reports(paths, capsys, 1, "soundness")

    # then: the sole firing leads to the same deadlock, with places in name order
    option = _proof(report, "option to complete")
    assert option["status"] == "refuted"
    (deadlock,) = option["findings"]
    assert deadlock["kind"] == "deadlock"
    assert deadlock["path"][0]["transition"] == "split"
    assert len(deadlock["path"]) == 1
    assert (
        "The net stops with the instance in (a_wait), (permit), (start), (z_wait)"
        in text
    )
    assert [t["data"]["rank"] for t in deadlock["marking"]["saved"]] == [1, 2]
    (play,) = plays.values()
    assert (
        "fire [split] with (permit) {} with (start) {} with (start) {}"
        " -> (a_wait) token {} -> (z_wait) token {}\n"
    ) in play
    assert play.endswith("expect quiescent, (a_done) empty, (z_done) empty\n")


def test_flat_composition_reports_constituents_in_name_order(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: two copies of the composition with two use lines swapped
    lock = FIXTURES / "lock"
    for name in ("take", "give", "worker"):
        shutil.copyfile(lock / f"{name}.petrinet", tmp_path / f"{name}.petrinet")
    original = (lock / "flat.petrinet").read_text(encoding="utf-8")
    take = 'use "take.petrinet" as take\n'
    give = 'use "give.petrinet" as give\n'
    paths = _copies(tmp_path, original, original.replace(take + give, give + take))

    # when: both copies report all facts
    text, report, _ = _compare_reports(paths, capsys, 0)

    # then: the same report names the constituents in order and proves the refinement
    assert report["status"] == "proved"
    assert list(report["composition"]["nets"]) == ["give", "take", "worker"]
    assert "refinement give.[work] by worker" in text
    assert _proof(report, "refinement give.[work] by worker")["status"] == "proved"
    assert report["exploration"]["states"] > 1


def test_declared_invariants_keep_author_order_but_list_changes_in_name_order(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given: identical invariants with the place and transition declarations reversed
    original = (FIXTURES / "prove" / "mutex.petrinet").read_text(encoding="utf-8")
    header, topology = original.split("\n\n", 1)
    places = ["(free)\n", "(idle2)\n", "(idle1)\n", "(crit2)\n", "(crit1)\n"]
    transitions = ["[exit2]\n", "[exit1]\n", "[enter2]\n", "[enter1]\n"]
    invariants = (
        '\ninvariant "z half lock" (free) + 2 * (crit1)\n'
        'invariant "a whole lock" (free) + (crit2) + (crit1) = 1\n'
    )
    paths = _copies(
        tmp_path,
        f"{header}\n\n{''.join(places + transitions)}\n{topology}{invariants}",
        f"{header}\n\n{''.join(places[::-1] + transitions[::-1])}\n{topology}{invariants}",
    )

    # when: both copies report their place invariants
    text, report, _ = _compare_reports(paths, capsys, 1, "invariants")

    # then: the report keeps the author order of the claims and their terms
    half, whole = report["facts"][-2:]
    assert (half["subject"], half["status"]) == ("z half lock", "refuted")
    assert (whole["subject"], whole["status"]) == ("a whole lock", "proved")
    assert list(half["details"]["weights"].items()) == [("free", 1), ("crit1", 2)]
    assert list(whole["details"]["weights"]) == ["free", "crit2", "crit1"]
    assert "free + 2·crit1 = its initial value" in text
    assert "free + crit2 + crit1 = 1" in text
    # and: the refutation lists the transitions that change the sum in name order
    assert [(f["transition"], f["summary"]) for f in half["findings"]] == [
        ("enter1", "[enter1] changes the sum by +1."),
        ("enter2", "[enter2] changes the sum by -1."),
        ("exit1", "[exit1] changes the sum by -1."),
        ("exit2", "[exit2] changes the sum by +1."),
    ]
