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


def test_prove_reports_lock_methods_and_only_suggests_the_undeclared_invariant(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    # given:
    path = tmp_path / "lock.petrinet"
    source = (
        "net lock\n"
        "(idle) -> [acquire] -> (busy)\n"
        "(free) -> [acquire]\n"
        "(busy) -> [release] -> (idle)\n"
        "[release] -> (free)\n"
        "marking initial (idle) <- 1\n"
        "marking initial (free) <- 1\n"
        'invariant "lock" (free) + (busy) = 1\n'
    )
    path.write_bytes(source.encode())
    args = ["prove", str(path), "--fact", "invariants"]
    # when:
    text_code = main(args)
    text = capsys.readouterr().out
    json_code = main([*args, "--json"])
    report = json.loads(capsys.readouterr().out)
    # then:
    assert text_code == json_code == 0
    free, idle, declared = report["facts"]
    assert free["details"]["weights"] == {"busy": 1, "free": 1}
    assert idle["details"]["weights"] == {"busy": 1, "idle": 1}
    assert declared["subject"] == "lock"
    for fact in report["facts"]:
        assert fact["fact"] == "invariant"
        assert fact["status"] == report["status"] == "proved"
        assert fact["details"]["method"] == "incidence-matrix"
        assert f"{fact['statement']}\n           method: incidence matrix\n" in text
    assert "suggestion" not in free["details"]
    assert "suggestion" not in declared["details"]
    assert idle["details"]["suggestion"] == "invariant (busy) + (idle) = 1"
    assert text.count("suggestion:") == 1
    assert (
        f"{idle['statement']}\n           method: incidence matrix\n"
        "           suggestion: invariant (busy) + (idle) = 1\n"
    ) in text
    assert path.read_bytes() == source.encode()


def test_an_unbounded_net_reports_the_method_only_for_the_conserved_sum():
    # given:
    net = parse_petrinet_text(
        "net growth\n"
        "(active) -> [grow] -> (active)\n"
        "[grow] -> (pile)\n"
        "marking initial (active) <- 1\n"
        'invariant "active" (active) = 1\n'
        'invariant "pile" (pile) = 0\n'
    )
    # when:
    report = prove(net, facts=["invariants"])
    active, pile = report.as_json()["facts"]
    text = report.text()
    # then:
    assert active["status"] == "proved"
    assert active["details"]["method"] == "incidence-matrix"
    assert pile["status"] == report.status == "refuted"
    assert "method" not in pile["details"]
    (finding,) = pile["findings"]
    assert finding["summary"] == "[grow] changes the sum by +1."
    assert finding["summary"] in text
    assert text.count("method:") == 1
    assert "active = 1\n           method: incidence matrix\n" in text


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
    facts = report.as_json()["facts"]
    assert facts
    for fact in facts:
        assert fact["fact"] == "invariant" and fact["status"] == "proved"
        assert fact["details"]["method"] == "incidence-matrix"
    text = report.text()
    assert text.count("method: incidence matrix") == len(facts)
    assert all("suggestion" not in p.details for p in report.proofs)
    assert "suggestion:" not in text
