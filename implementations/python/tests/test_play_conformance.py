"""The play conformance cases in ``packages/spec/conformance/play``.

Each case directory holds ``case.play``, the nets it names, and
``expected.trace.json``: one trace per path, as ``trace_json`` writes it
(no timestamps). Regenerate with ``VELOCITRON_UPDATE_GOLDEN=1`` after an
intended change, and review the diff.

References: spec/play-language.md; ADR 0031.
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import sys

import pytest

_REPO_ROOT = Path(__file__).parents[3]
_CASES = _REPO_ROOT / "packages" / "spec" / "conformance" / "play"
_GATE_SPEC = importlib.util.spec_from_file_location(
    "conformance_gate", _REPO_ROOT / "tools" / "conformance_gate.py"
)
assert _GATE_SPEC is not None and _GATE_SPEC.loader is not None
conformance_gate = importlib.util.module_from_spec(_GATE_SPEC)
sys.modules["conformance_gate"] = conformance_gate
_GATE_SPEC.loader.exec_module(conformance_gate)
_CASE_DIRS = (
    sorted(p for p in _CASES.iterdir() if p.is_dir()) if _CASES.is_dir() else []
)


@pytest.mark.skipif(not _CASE_DIRS, reason="the spec tree is not present")
@pytest.mark.parametrize("case", _CASE_DIRS, ids=lambda p: p.name)
def test_case_matches_its_expected_traces(case: Path) -> None:
    # given: the case play and its expected traces
    # when: a golden update rewrites the trace, then the corpus gate checks it
    if os.environ.get("VELOCITRON_UPDATE_GOLDEN"):
        rendered = (
            json.dumps(conformance_gate.play_traces(case), indent=2, ensure_ascii=False)
            + "\n"
        )
        (case / "expected.trace.json").write_text(rendered, encoding="utf-8")
    problems = conformance_gate.play_case_problems(case)
    # then: the traces match
    assert problems == []
