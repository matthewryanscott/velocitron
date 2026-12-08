"""Engine-behavior conformance shared with the TypeScript engine.

Each case under ``packages/spec/conformance/engine`` walks a net and compares
firing sequence, statuses, errors, outputs, journal event kinds, and the
final marking with ids and timestamps removed. The golden is the Python
walk. Regenerate with ``VELOCITRON_UPDATE_GOLDEN=1``.

The TypeScript suite reads the same files. A waiver names the issue that
owns a known difference.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
import sys


_REPO = Path(__file__).resolve().parents[3]
_SPEC = importlib.util.spec_from_file_location(
    "engine_walk", _REPO / "tools" / "engine_walk.py"
)
assert _SPEC is not None and _SPEC.loader is not None
engine_walk = importlib.util.module_from_spec(_SPEC)
sys.modules["engine_walk"] = engine_walk
_SPEC.loader.exec_module(engine_walk)


def test_engine_walks_match_the_python_goldens() -> None:
    # given: the conformance nets, the behavior cases, and their goldens
    # when: Python walks each one
    found = engine_walk.problems(update=False)
    # then: the walks match, and every required feature has an agreeing case
    assert found == []
