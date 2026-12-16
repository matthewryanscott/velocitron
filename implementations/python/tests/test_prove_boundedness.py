from __future__ import annotations

import json
from pathlib import Path

import pytest

from velocitron_analysis import Proof, ProofSettings, load, load_net, prove
from velocitron_cli import main
from velocitron_petrinet import parse_petrinet_text
from velocitron_play import read_play
from velocitron_play_check import check_play

FIXTURES = Path(__file__).parent / "fixtures" / "prove"


def _assert_unknown(proof: Proof) -> None:
    assert proof.status == "unknown"
    assert proof.reason
    assert "bounds" not in proof.details
    assert not proof.findings


def test_bounds_include_side_outputs_and_exceed_the_largest_read_weight():
    # given: each step writes a receipt and a stamp, but the reader needs only one stamp
    net = parse_petrinet_text(
        "net receipts\n\n"
        "(request) -> [open] -> (active)\n"
        "[open] -receipt-> (receipts)\n"
        "[open] -stamp-> (stamps)\n"
        "(active) -> [close] -> (closed)\n"
        "[close] -receipt-> (receipts)\n"
        "[close] -stamp-> (stamps)\n"
        "(closed) -> [finish] -> (done)\n"
        "(stamps) -stamp->? [finish]\n"
        "(unused) accepts [receipt]\n"
        "final (done)\n"
    )
    # when:
    (proof,) = prove(net, facts=["boundedness"]).proofs
    # then: each place has its own maximum, including places empty at completion
    assert proof.status == "proved"
    assert list(proof.details["bounds"].items()) == [
        ("active", 1),
        ("closed", 1),
        ("done", 1),
        ("receipts", 2),
        ("request", 1),
        ("stamps", 2),
        ("unused", 0),
    ]


def test_a_pump_play_reaches_the_ancestor_then_shows_one_turn(tmp_path: Path):
    # given: opening the job leaves a note, and each trip back to active adds another
    path = tmp_path / "notes.petrinet"
    path.write_text(
        "net notes\n\n"
        "(request) -> [open] -> (active)\n"
        "[open] -memo-> (notes)\n"
        "(active) -> [send] -> (sent)\n"
        "(sent) -> [retry] -> (active)\n"
        "[retry] -memo-> (notes)\n"
        "(active) -> [finish] -> (done)\n"
        "final (done)\n",
        encoding="utf-8",
    )
    # when:
    report = prove(
        load_net(path),
        facts=["boundedness"],
        max_states=10,
        counterexamples=tmp_path,
        net_file=path,
    )
    # then: the prefix ends before the repeatable part
    (proof,) = report.proofs
    assert proof.status == "refuted"
    assert "bounds" not in proof.details
    (pump,) = proof.findings
    assert pump.kind == "pump"
    assert pump.place == "notes"
    assert [(m.kind, m.place, m.transition) for m in pump.path] == [
        ("inject", "request", None),
        ("fire", None, "open"),
    ]
    assert [m.transition for m in pump.cycle] == ["send", "retry"]
    assert pump.marking == {
        "active": [{"type": "token", "data": {}}],
        "notes": [{"type": "memo", "data": {}}],
    }
    # and: the checker verifies the counts on both sides of the pump
    assert pump.play is not None
    text = Path(pump.play).read_text(encoding="utf-8")
    assert text.count("fire [retry]") == 1
    assert text.index("(notes) count 1") < text.index("fire [send]")
    assert text.index("fire [retry]") < text.index("(notes) count 2")
    result = check_play(read_play(pump.play))
    assert result.passed, [d.render() for d in result.diagnostics()]


def test_a_pump_play_leaves_the_ready_job_for_the_cycle(tmp_path: Path):
    # given: starting the phase must leave the ready job for the next step
    path = tmp_path / "audit.petrinet"
    path.write_text(
        "net audit\n\n"
        "(jobs) -job-> [start] -> (phase)\n"
        "(phase) -> [record] -> (phase)\n"
        "(phase) -> [finish] -> (done)\n"
        "@ready: (jobs) -job->? [record]\n"
        '@ready predicate cel "ready"\n'
        '[record] -"audit event"-> (events)\n'
        "marking initial (jobs) <- $ready\n"
        "marking initial (jobs) <- 2 * $empty\n"
        '$ready: job {"ready": true}\n'
        "$empty: job {}\n",
        encoding="utf-8",
    )
    # when:
    (proof,) = prove(
        load_net(path), facts=["boundedness"], counterexamples=tmp_path, net_file=path
    ).proofs
    # then: the prefix takes the empty job, even though {} also matches the first job
    (pump,) = proof.findings
    assert pump.kind == "pump"
    assert [m.transition for m in pump.path] == ["start"]
    assert [m.transition for m in pump.cycle] == ["record"]
    assert pump.play is not None
    text = Path(pump.play).read_text(encoding="utf-8")
    assert "fire [start] with (jobs) #1" in text
    assert "fire [record] with (jobs) #0" in text
    assert '-> (events) "audit event" {}' in text
    result = check_play(read_play(pump.play))
    assert result.passed, [d.render() for d in result.diagnostics()]


def test_a_pump_play_reads_the_integer_job_instead_of_the_boolean(tmp_path: Path):
    # given: only the second job produces the label "1"
    path = tmp_path / "labels.petrinet"
    path.write_text(
        "net labels\n\n"
        "(pending) -permit-> [label] -> (active)\n"
        "(jobs) -job->? [label]\n"
        "@out: [label] -tag-> (labels)\n"
        """@out data cel "{'value': string(binding.jobs[0].x)}"\n"""
        "(active) -> [record] -> (active)\n"
        "@one: (labels) -tag->? [record]\n"
        """@one predicate cel "value == '1'"\n"""
        "[record] -memo-> (notes)\n"
        "marking initial (pending) <- $permit\n"
        "marking initial (jobs) <- $boolean\n"
        "marking initial (jobs) <- $integer\n"
        "marking initial (labels) <- $other\n"
        "$permit: permit {}\n"
        '$boolean: job {"x": true}\n'
        '$integer: job {"x": 1}\n'
        '$other: tag {"value": "0"}\n',
        encoding="utf-8",
    )
    # when:
    (proof,) = prove(
        load_net(path),
        facts=["boundedness"],
        settings=ProofSettings(instance_color="permit"),
        counterexamples=tmp_path,
        net_file=path,
    ).proofs
    # then: replay selects the integer job and the label it produced
    (pump,) = proof.findings
    assert pump.kind == "pump"
    assert pump.play is not None
    result = check_play(read_play(pump.play))
    assert result.passed, [d.render() for d in result.diagnostics()]


def test_an_inhibitor_blocks_the_second_turn_of_a_covering_path():
    # given: the first stamp prevents another stamp
    net = parse_petrinet_text(
        "net once\n\n"
        "(active) -> [stamp] -> (active)\n"
        "(stamps) -stamp->0 [stamp]\n"
        "[stamp] -stamp-> (stamps)\n"
        "(active) -> [finish] -> (done)\n"
        "(stamps) -stamp->? [finish]\n"
        "marking initial (active) <- 1\n"
    )
    # when: the search sees the cover but cannot reach completion within two states
    (partial,) = prove(net, facts=["boundedness"], max_states=2).proofs
    (complete,) = prove(net, facts=["boundedness"]).proofs
    # then:
    _assert_unknown(partial)
    assert complete.status == "proved"
    assert complete.details["bounds"]["stamps"] == 1


def test_replacing_a_token_does_not_cover_its_old_value():
    # given: the number of jobs stays the same, but only a fresh job can add a note
    net = parse_petrinet_text(
        "net replace_job\n\n"
        "@fresh: (jobs) -job-> [use]\n"
        "@spent: [use] -job-> (jobs)\n"
        "[use] -memo-> (notes)\n"
        "@ready: (jobs) -job-> [finish] -job-> (done)\n"
        '@fresh predicate cel "fresh"\n'
        '@spent data {"fresh": false}\n'
        '@ready predicate cel "!fresh"\n'
        "marking initial (jobs) <- $job\n"
        '$job: job {"fresh": true}\n'
    )
    # when:
    (partial,) = prove(net, facts=["boundedness"], max_states=2).proofs
    (complete,) = prove(net, facts=["boundedness"]).proofs
    # then: the extra note does not make this a pump
    _assert_unknown(partial)
    assert complete.status == "proved"
    assert complete.details["bounds"]["notes"] == 1


def test_a_state_cutoff_without_a_cover_gives_no_bound():
    # given:
    net = load_net(FIXTURES / "sound-workflow.petrinet")
    # when: the search stops after the split
    (proof,) = prove(net, facts=["boundedness"], max_states=2).proofs
    # then:
    _assert_unknown(proof)
    assert proof.reason and "state" in proof.reason.lower()


@pytest.mark.parametrize(("injections", "limit"), [({}, 1), ({"paper": 3}, 3)])
def test_finite_resource_arrivals_do_not_form_a_pump(
    injections: dict[str, int], limit: int
):
    # given: each copy costs one sheet from the environment
    net = parse_petrinet_text(
        "net copier\n\n"
        "(request) -> [open] -> (active)\n"
        "(active) -token->? [copy]\n"
        "(paper) -sheet-> [copy] -sheet-> (copies)\n"
        "(active) -> [finish] -> (done)\n"
        "final (done)\n"
    )
    settings = ProofSettings(injections=injections)
    # when:
    (proof,) = prove(net, facts=["boundedness"], settings=settings).proofs
    # then: the sheets can all arrive together or turn into copies one by one
    assert proof.status == "proved"
    assert proof.details["bounds"]["paper"] == limit
    assert proof.details["bounds"]["copies"] == limit


def test_a_firing_cap_stops_the_pump_but_does_not_bound_the_net():
    # given: a loop from the initial marking leaves one more try per turn
    net = load_net(FIXTURES / "redelivery.petrinet")
    settings = ProofSettings(firings={"redeliver": 2})
    # when:
    (cut,) = prove(net, facts=["boundedness"], settings=settings, max_states=20).proofs
    (uncapped,) = prove(net, facts=["boundedness"], max_states=20).proofs
    # then:
    _assert_unknown(cut)
    assert cut.reason and "firing" in cut.reason.lower()
    assert uncapped.status == "refuted"
    (pump,) = uncapped.findings
    assert pump.place == "tries"
    assert not pump.path
    assert [m.transition for m in pump.cycle] == ["send", "redeliver"]


def test_composition_bounds_use_the_merged_places_once():
    # given: the two wires fuse four ports into two places
    net, composition = load(FIXTURES / "shop" / "shop.petrinet")
    # when:
    (proof,) = prove(net, facts=["boundedness"], composition=composition).proofs
    # then:
    assert proof.status == "proved"
    assert proof.details["bounds"] == {
        "inner.checked": 1,
        "inner.out": 1,
        "outer.done": 1,
        "outer.queue": 1,
        "outer.requests": 1,
    }


def test_cli_only_checks_boundedness_on_request(capsys: pytest.CaptureFixture[str]):
    # given: soundness can ignore tries past the third, but boundedness cannot
    path = FIXTURES / "redelivery.petrinet"
    args = ["prove", str(path), "--json", "--max-states", "30"]
    # when:
    main(args)
    default = json.loads(capsys.readouterr().out)
    code = main([*args, "--fast", "--fact", "boundedness"])
    requested = json.loads(capsys.readouterr().out)
    # then:
    assert all(p["fact"] != "boundedness" for p in default["facts"])
    assert code == 1
    (proof,) = requested["facts"]
    assert proof["fact"] == proof["subject"] == "boundedness"
    assert proof["status"] == "refuted"
    assert proof["findings"][0]["place"] == "tries"


def test_a_higher_priority_step_stops_growth_after_three_turns():
    # given: the first stamp permits another, but the third forces completion
    net = parse_petrinet_text(
        "net three_stamps\n\n"
        "(active) -> [stamp] -> (active)\n"
        "[stamp] -stamp-> (stamps)\n"
        "(active) -> [finish] -> (done)\n"
        "@third: (stamps) -stamp->? [finish]\n"
        "@third weight 3\n"
        "[stamp] priority 1\n"
        "[finish] priority 2\n"
        "marking initial (active) <- 1\n"
    )
    # when: the short search sees two consecutive increases
    (partial,) = prove(net, facts=["boundedness"], max_states=3).proofs
    (complete,) = prove(net, facts=["boundedness"], max_states=10).proofs
    # then: replaying the first step once would give a false refutation
    _assert_unknown(partial)
    assert complete.status == "proved"
    assert complete.details["bounds"]["stamps"] == 3


def test_fast_soundness_and_boundedness_report_separate_searches(
    capsys: pytest.CaptureFixture[str],
):
    # given: soundness stops counting tries at three
    path = FIXTURES / "redelivery.petrinet"
    args = ["prove", str(path), "--json", "--fast", "--max-states", "30"]
    # when: each search runs alone and then with the other
    main([*args, "--fact", "boundedness"])
    exact = json.loads(capsys.readouterr().out)
    main([*args, "--fact", "soundness"])
    soundness = json.loads(capsys.readouterr().out)
    code = main([*args, "--fact", "boundedness", "--fact", "soundness"])
    combined = json.loads(capsys.readouterr().out)
    # then: the pump refutes only boundedness
    assert code == 1
    assert combined["exploration"] == soundness["exploration"]
    assert combined["facts"][:-1] == soundness["facts"]
    boundedness = combined["facts"][-1]
    assert boundedness["fact"] == "boundedness"
    assert boundedness["status"] == "refuted"
    assert boundedness["details"]["exploration"] == exact["exploration"]
