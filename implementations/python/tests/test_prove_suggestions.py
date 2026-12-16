from __future__ import annotations

import json
from pathlib import Path

import pytest

from velocitron_analysis import Invariant, load, load_net, prove
from velocitron_cli import main
from velocitron_petrinet import compile_petrinet_text, parse_net, parse_petrinet_text

FIXTURES = Path(__file__).parent / "fixtures" / "prove"
LOCK = (
    "net lock\n"
    "(free) -> [take] -> (busy)\n"
    "(busy) -> [release] -> (free)\n"
    "marking initial (free) <- 1\n"
)


def test_prove_suggests_the_lock_in_text_and_json_without_editing_the_net(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given:
    path = tmp_path / "lock.petrinet"
    path.write_bytes(LOCK.encode())
    args = ["prove", str(path), "--fact", "invariants"]
    # when:
    text_code = main(args)
    lines = [line.strip() for line in capsys.readouterr().out.splitlines()]
    json_code = main([*args, "--json"])
    report = json.loads(capsys.readouterr().out)
    # then:
    assert text_code == json_code == 0
    (fact,) = report["facts"]
    assert fact["fact"] == "invariant"
    assert fact["status"] == report["status"] == "proved"
    assert fact["details"]["suggestion"] == "invariant (busy) + (free) = 1"
    assert lines[lines.index(fact["statement"]) + 1] == (
        "suggestion: invariant (busy) + (free) = 1"
    )
    assert path.read_bytes() == LOCK.encode()


def test_an_open_workflow_counts_the_request_the_environment_supplies():
    # given:
    net = load_net(FIXTURES / "release.petrinet")
    # when:
    report = prove(net, facts=["invariants"])
    # then:
    (flow,) = report.proofs
    assert flow.details["initial"] == 0
    assert flow.details["suggestion"] == (
        "invariant (held) + (pending) + (requests) + (sent) = 1"
    )


def test_a_proportional_declaration_suppresses_the_note_even_with_a_wrong_constant():
    # given:
    net = parse_petrinet_text(LOCK + 'invariant "double" 2 * (free) + 2 * (busy) = 1\n')
    # when:
    report = prove(net, facts=["invariants"])
    # then:
    flow, declared = report.proofs
    assert flow.status == "proved"
    assert declared.subject == "double"
    assert declared.status == report.status == "refuted"
    assert all("suggestion" not in p.details for p in report.proofs)
    assert "suggestion:" not in report.text()


def test_integer_valued_json_weights_match_the_computed_flow():
    # given:
    document = compile_petrinet_text(LOCK)
    document["proofs"] = {"invariants": [{"weights": {"free": 2.0, "busy": 2.0}}]}
    # when:
    report = prove(parse_net(document), facts=["invariants"])
    # then:
    computed, declared = report.proofs
    assert computed.status == declared.status == "proved"
    assert "suggestion" not in computed.details


def test_suggestions_keep_weights_and_constants_in_the_language_integer_range():
    # given:
    source = (
        "net batch\n"
        "@a: (input) -> [pack] -> (box)\n"
        "@a weight 9007199254740991\n"
        "marking initial (box) <- 2\n"
    )
    # when: only the total exceeds the limit
    (flow,) = prove(parse_petrinet_text(source), facts=["invariants"]).proofs
    # then:
    assert flow.details["suggestion"] == "invariant 9007199254740991 * (box) + (input)"
    # when: the smallest integer weight for a pair of boxes exceeds the limit
    source += "@b: (box) -> [pair] -> (pair)\n@b weight 2\n"
    (flow,) = prove(parse_petrinet_text(source), facts=["invariants"]).proofs
    # then:
    assert flow.status == "proved"
    assert "suggestion" not in flow.details


def test_an_api_declaration_only_covers_the_matching_flow():
    # given:
    net = load_net(FIXTURES / "mutex.petrinet")
    lock = Invariant({"free": 3, "crit2": 3, "crit1": 3}, name="lock")
    # when:
    report = prove(net, facts=["invariants"], invariants=[lock])
    # then:
    assert report.status == "proved"
    suggestions = [
        p.details["suggestion"] for p in report.proofs if "suggestion" in p.details
    ]
    assert suggestions == [
        "invariant (crit1) + (idle1) = 1",
        "invariant (crit2) + (idle2) = 1",
    ]


def test_different_weight_ratios_leave_a_paste_ready_suggestion_for_quoted_places():
    # given:
    source = (
        "net packing\n"
        '@items: ("true") -> [pack]\n'
        "@items weight 2\n"
        '[pack] -> ("box \\"A\\"")\n'
        'marking initial ("true") <- 2\n'
        'marking initial ("box \\"A\\"") <- 1\n'
    )
    wrong = Invariant({'box "A"': 3, "true": 1}, name="wrong ratio")
    # when:
    report = prove(
        parse_petrinet_text(source), facts=["invariants"], invariants=[wrong]
    )
    # then:
    flow, declared = report.proofs
    assert flow.status == "proved"
    assert declared.status == report.status == "refuted"
    assert "suggestion" not in declared.details
    line = flow.details["suggestion"]
    assert line == 'invariant 2 * ("box \\"A\\"") + ("true") = 4'
    # when: the author pastes the line into the original net
    pasted = prove(parse_petrinet_text(source + line + "\n"), facts=["invariants"])
    # then:
    computed, accepted = pasted.proofs
    assert computed.status == accepted.status == "proved"
    assert "suggestion" not in computed.details
    assert "suggestion" not in accepted.details


def test_a_composition_proves_merged_invariants_without_suggesting_declarations():
    # given:
    net, composition = load(FIXTURES / "shop" / "shop.petrinet")
    # when:
    report = prove(net, facts=["invariants"], composition=composition)
    # then:
    assert any(p.fact == "invariant" and p.status == "proved" for p in report.proofs)
    assert all("suggestion" not in p.details for p in report.proofs)
    assert "suggestion:" not in report.text()
