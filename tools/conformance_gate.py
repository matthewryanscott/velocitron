#!/usr/bin/env python3
"""Check a conformance corpus the way CI's corpus runner does.

The petrinet corpus CI runs is ``packages/spec/conformance/petrinet``. The
play corpus is ``packages/spec/conformance/play``. This module is that check
with a root argument, so a planted corpus can prove the check still fails
when a case does not match what it claims.
"""

from __future__ import annotations

import difflib
import json
from pathlib import Path
from typing import Any, cast

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError

from velocitron_dsl import (
    Diagnostic,
    PetrinetDslError,
    emit_petrinet,
    lower_petrinet_text,
)
from velocitron_petrinet import compile_petrinet_text, resolve_contribution_ir
from velocitron_play import read_play
from velocitron_play_check import check_play, trace_json

ROOT = Path(__file__).resolve().parents[1]
IR_SCHEMA = ROOT / "packages" / "spec" / "petrinet-contribution-ir.schema.json"

_IR_SCHEMA_DOCUMENT: dict[str, Any] | None = None


def _ir_schema() -> dict[str, Any]:
    global _IR_SCHEMA_DOCUMENT
    if _IR_SCHEMA_DOCUMENT is None:
        _IR_SCHEMA_DOCUMENT = cast(
            dict[str, Any], json.loads(IR_SCHEMA.read_text(encoding="utf-8"))
        )
    return _IR_SCHEMA_DOCUMENT


def _document(corpus: Path, relative: str) -> dict[str, Any]:
    return cast(
        dict[str, Any],
        json.loads((corpus / relative).read_text(encoding="utf-8")),
    )


def _diagnostic_payload(diagnostic: Diagnostic) -> dict[str, Any]:
    """Serialize a DSL diagnostic exactly like the corpus expectation files."""
    payload: dict[str, Any] = {
        "code": diagnostic.code,
        "column": diagnostic.span.start.column,
        "file": diagnostic.span.source,
        "line": diagnostic.span.start.line,
        "message": diagnostic.message,
        "span": diagnostic.span.as_dict(),
    }
    if diagnostic.help is not None:
        payload["help"] = diagnostic.help
    if diagnostic.related:
        payload["related"] = [
            {"message": item.message, "span": item.span.as_dict()}
            for item in diagnostic.related
        ]
    return payload


def _diff(label: str, actual: Any, expected: Any) -> str:
    actual_lines = json.dumps(
        actual, indent=2, sort_keys=True, ensure_ascii=False
    ).splitlines()
    expected_lines = json.dumps(
        expected, indent=2, sort_keys=True, ensure_ascii=False
    ).splitlines()
    lines = list(
        difflib.unified_diff(
            expected_lines,
            actual_lines,
            fromfile=f"pinned {label}",
            tofile=f"actual {label}",
            lineterm="",
        )
    )
    body = "\n".join(lines[:60])
    if len(lines) > 60:
        body += "\n..."
    return body


def _differs(case_id: str, label: str, actual: Any, expected: Any) -> str | None:
    if actual == expected:
        return None
    return f"{case_id}: {label} differs from the pinned fixture\n{_diff(label, actual, expected)}"


def check_valid_case(corpus: Path, case_id: str, valid: dict[str, Any]) -> list[str]:
    """Return problems for one manifest ``valid`` entry. Empty means it matches."""
    expect = cast(dict[str, Any], valid["expect"])
    source = _document(corpus, expect.get("source") or valid["canonicalSource"])
    contribution_ir = _document(corpus, valid["contributionIr"])
    is_composition = "canonicalNet" not in valid
    document = _document(
        corpus,
        valid["canonicalComposition"] if is_composition else valid["canonicalNet"],
    )
    canonical = _document(corpus, valid["canonicalSource"])
    problems: list[str] = []

    try:
        lowered = lower_petrinet_text(source["text"], source["sourceId"])
    except PetrinetDslError as exc:
        return [
            f"{case_id}: lowering failed: {exc.diagnostic.code} {exc.diagnostic.message}"
        ]

    try:
        Draft202012Validator(_ir_schema()).validate(lowered)
    except ValidationError as exc:
        return [f"{case_id}: lowered contribution IR failed the schema: {exc.message}"]

    mismatch = _differs(case_id, "lowered contribution IR", lowered, contribution_ir)
    if mismatch:
        problems.append(mismatch)
    if lowered.get("format") != "velocitron.petrinet/contribution-ir":
        problems.append(
            f"{case_id}: contribution IR format {lowered.get('format')!r} "
            "is not velocitron.petrinet/contribution-ir"
        )
    if lowered.get("version") != expect["contributionIrVersion"]:
        problems.append(
            f"{case_id}: contribution IR version {lowered.get('version')!r} "
            f"differs from pinned {expect['contributionIrVersion']!r}"
        )

    try:
        resolved = resolve_contribution_ir(contribution_ir)
    except PetrinetDslError as exc:
        problems.append(
            f"{case_id}: resolving the pinned IR failed: "
            f"{exc.diagnostic.code} {exc.diagnostic.message}"
        )
        resolved = None
    if resolved is not None:
        mismatch = _differs(case_id, "resolved document", resolved, document)
        if mismatch:
            problems.append(mismatch)

    try:
        compiled = compile_petrinet_text(source["text"], source["sourceId"])
    except PetrinetDslError as exc:
        problems.append(
            f"{case_id}: compilation failed: {exc.diagnostic.code} {exc.diagnostic.message}"
        )
        compiled = None
    if compiled is not None:
        mismatch = _differs(case_id, "compiled document", compiled, document)
        if mismatch:
            problems.append(mismatch)

    if expect["canonicalSourceFixedPoint"] is not True:
        problems.append(f"{case_id}: canonicalSourceFixedPoint is not true")
    try:
        canonical_doc = compile_petrinet_text(canonical["text"], canonical["sourceId"])
    except PetrinetDslError as exc:
        problems.append(
            f"{case_id}: canonical source failed to compile: "
            f"{exc.diagnostic.code} {exc.diagnostic.message}"
        )
        canonical_doc = None
    if canonical_doc is not None:
        mismatch = _differs(case_id, "canonical source", canonical_doc, document)
        if mismatch:
            problems.append(mismatch)

    try:
        emitted = emit_petrinet(document)
        recompiled = compile_petrinet_text(emitted, source["sourceId"])
    except (PetrinetDslError, ValueError) as exc:
        problems.append(f"{case_id}: emission fixed point failed: {exc}")
    else:
        mismatch = _differs(case_id, "emitted source", recompiled, document)
        if mismatch:
            problems.append(mismatch)
        if emit_petrinet(recompiled) != emitted:
            problems.append(f"{case_id}: emission is not a fixed point")

    if "placeOrder" in expect:
        if [place["name"] for place in document["places"]] != expect["placeOrder"]:
            problems.append(f"{case_id}: place order differs from the pinned fixture")
        if [transition["name"] for transition in document["transitions"]] != expect[
            "transitionOrder"
        ]:
            problems.append(
                f"{case_id}: transition order differs from the pinned fixture"
            )
        arcs = [
            next(iter(arc["from"].values())) + "->" + next(iter(arc["to"].values()))
            for arc in document["arcs"]
        ]
        if arcs != expect["arcOrder"]:
            problems.append(f"{case_id}: arc order differs from the pinned fixture")
    if "tokenOrder" in expect and document["initialMarking"] != expect["tokenOrder"]:
        problems.append(f"{case_id}: initial marking differs from the pinned fixture")
    return problems


def _source_diagnostic_problems(
    corpus: Path,
    case_id: str,
    fixture: dict[str, Any],
    *,
    structure_parses: bool,
) -> list[str]:
    expectation = _document(corpus, fixture["expectation"])
    source = cast(dict[str, str], expectation["source"])
    pinned = cast(dict[str, Any], expectation["diagnostic"])
    problems: list[str] = []
    try:
        compile_petrinet_text(source["text"], source["sourceId"])
    except PetrinetDslError as exc:
        actual = _diagnostic_payload(exc.diagnostic)
        if actual != pinned:
            problems.append(
                f"{case_id}: diagnostic {actual.get('code')} {actual.get('message')!r} "
                f"differs from pinned {pinned.get('code')} {pinned.get('message')!r}"
            )
    else:
        problems.append(
            f"{case_id}: expected diagnostic {pinned.get('code')} {pinned.get('message')!r} "
            "but compilation succeeded"
        )
    if fixture["structureParses"] is not structure_parses:
        problems.append(
            f"{case_id}: structureParses is {fixture['structureParses']!r}, "
            f"pinned phase requires {structure_parses}"
        )
    return problems


def check_parse_phase(corpus: Path, case_id: str, fixture: dict[str, Any]) -> list[str]:
    """Parse-phase fixtures fail compilation with their committed diagnostic."""
    return _source_diagnostic_problems(corpus, case_id, fixture, structure_parses=False)


def check_resolution_source(
    corpus: Path, case_id: str, fixture: dict[str, Any]
) -> list[str]:
    """Resolution-phase source fixtures fail with their committed diagnostic."""
    return _source_diagnostic_problems(corpus, case_id, fixture, structure_parses=True)


def check_resolution_net(
    corpus: Path, case_id: str, fixture: dict[str, Any]
) -> list[str]:
    """Net-only fixtures are rejected by the emitter's closed reconstruction."""
    expectation = _document(corpus, fixture["expectation"])
    net = cast(dict[str, Any], expectation["net"])
    problems: list[str] = []
    try:
        emit_petrinet(net)
    except ValueError as exc:
        if str(exc) == "":
            problems.append(f"{case_id}: emitter raised an empty error")
    else:
        problems.append(f"{case_id}: emitter accepted a tampered net")
    if "source" in expectation:
        problems.append(f"{case_id}: net fixture carries a source")
    if fixture["structureParses"] is not True:
        problems.append(f"{case_id}: structureParses is not true")
    return problems


def check_composition_compiles(
    corpus: Path, case_id: str, fixture: dict[str, Any]
) -> list[str]:
    """Composition-loader fixtures compile structurally before the loader runs."""
    expectation = _document(corpus, fixture["expectation"])
    source = cast(dict[str, str], expectation["source"])
    try:
        compiled = compile_petrinet_text(source["text"], source["sourceId"])
    except PetrinetDslError as exc:
        return [
            f"{case_id}: compilation failed: {exc.diagnostic.code} {exc.diagnostic.message}"
        ]
    problems: list[str] = []
    if "nets" not in compiled or "wires" not in compiled:
        problems.append(f"{case_id}: compilation did not produce a composition")
    if fixture["phase"] != "resolution" or fixture["structureParses"] is not True:
        problems.append(
            f"{case_id}: composition-loader fixture is not a resolution phase"
        )
    return problems


def check_composition_loader(
    corpus: Path, case_id: str, fixture: dict[str, Any]
) -> list[str]:
    """With sibling sources loaded, the diagnostic is the committed one."""
    expectation = _document(corpus, fixture["expectation"])
    source = cast(dict[str, str], expectation["source"])
    pinned = cast(dict[str, Any], expectation["diagnostic"])
    directory = Path(fixture["expectation"]).parent

    def load(ref: str) -> dict[str, Any]:
        sibling = _document(
            corpus, str(directory / ref.replace(".petrinet", ".source.json"))
        )
        return compile_petrinet_text(sibling["text"], sibling["sourceId"])

    problems: list[str] = []
    try:
        compile_petrinet_text(source["text"], source["sourceId"], net_loader=load)
    except PetrinetDslError as exc:
        actual = _diagnostic_payload(exc.diagnostic)
        if actual != pinned:
            problems.append(
                f"{case_id}: diagnostic {actual.get('code')} {actual.get('message')!r} "
                f"differs from pinned {pinned.get('code')} {pinned.get('message')!r}"
            )
    else:
        problems.append(
            f"{case_id}: expected diagnostic {pinned.get('code')} {pinned.get('message')!r} "
            "but the loader accepted the composition"
        )
    return problems


def play_traces(case: Path) -> list[Any]:
    """The traces ``check_play`` produces for one play case directory."""
    play = read_play(case / "case.play")
    return [trace_json(item) for item in check_play(play).traces]


def play_case_problems(case: Path) -> list[str]:
    """Return problems when a play case's traces differ from ``expected.trace.json``."""
    expected_path = case / "expected.trace.json"
    if not expected_path.is_file():
        return [f"{case.name}: expected.trace.json is missing"]
    expected = json.loads(expected_path.read_text(encoding="utf-8"))
    traces = play_traces(case)
    if traces != expected:
        return [
            f"{case.name}: trace differs from expected.trace.json\n"
            f"{_diff('trace', traces, expected)}"
        ]
    return []
