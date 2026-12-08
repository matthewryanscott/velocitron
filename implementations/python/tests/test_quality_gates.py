"""Planted defects for the quality gates CI runs.

Each fixture under ``tools/gate_fixtures`` plants one problem and sits outside
the trees those gates scan. The gate must fail with the diagnostic named here,
and its clean fixture must pass.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, cast

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[3]
_FIXTURES = _REPO_ROOT / "tools" / "gate_fixtures"


def _load(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


conformance_gate = _load(
    "conformance_gate", _REPO_ROOT / "tools" / "conformance_gate.py"
)
release_checks = _load("release_checks", _REPO_ROOT / "tools" / "release_checks.py")


def _run(script: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(script), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def _layer(name: str) -> subprocess.CompletedProcess[str]:
    return _run(
        _REPO_ROOT / "tools" / "layer_lint.py",
        "--root",
        str(_FIXTURES / "layer_lint" / name),
    )


def _manifest(name: str) -> dict[str, Any]:
    path = _FIXTURES / "conformance" / name / "manifest.json"
    return cast(dict[str, Any], json.loads(path.read_text(encoding="utf-8")))


# (fixture, diagnostic that must appear, whether a runtime cycle is a second failure)
_LAYER_DEFECTS: tuple[tuple[str, str, bool], ...] = (
    (
        "python-disallowed-import",
        "engine imports cel via velocitron_cel, which its allow list does not permit",
        False,
    ),
    (
        "python-below-package-root",
        "imports velocitron_engine.schema below the public package root of engine",
        False,
    ),
    (
        "python-type-checking-disallowed-import",
        "engine imports cel via velocitron_cel, which its allow list does not permit",
        True,
    ),
    (
        "python-runtime-cycle",
        "runtime import cycle: velocitron_engine.a -> velocitron_engine.b -> velocitron_engine.a",
        False,
    ),
    (
        "python-dependency-not-allowed",
        "engine imports cel via velocitron-cel, which its allow list does not permit",
        False,
    ),
    (
        "typescript-disallowed-import",
        "engine imports cel via @velocitron/cel, which its allow list does not permit",
        False,
    ),
    (
        "typescript-below-package-root",
        "imports @velocitron/engine/schema below the public package root of engine",
        False,
    ),
    (
        "typescript-type-only-disallowed-import",
        "engine imports cel via @velocitron/cel, which its allow list does not permit",
        True,
    ),
    (
        "typescript-runtime-cycle",
        "runtime import cycle: packages/engine/typescript/src/a -> "
        "packages/engine/typescript/src/b -> packages/engine/typescript/src/a",
        False,
    ),
    (
        "typescript-relative-cross-package",
        "imports engine through a relative path instead of that package's public root",
        False,
    ),
    (
        "typescript-dependency-not-allowed",
        "engine imports cel via @velocitron/cel, which its allow list does not permit",
        False,
    ),
    (
        "typescript-unresolved-relative",
        "unresolved relative import ./missing.js",
        False,
    ),
)


def test_layer_lint_accepts_a_clean_tree() -> None:
    # given: a journal that may import the engine, including a type-only import
    # when: the layer lint scans that tree
    completed = _layer("clean")
    # then: the tree matches its allow list
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert "Layer imports match layers.yaml." in completed.stdout


@pytest.mark.parametrize(
    ("name", "diagnostic", "type_only"),
    _LAYER_DEFECTS,
    ids=[item[0] for item in _LAYER_DEFECTS],
)
def test_layer_lint_rejects_a_planted_defect(
    name: str, diagnostic: str, type_only: bool
) -> None:
    # given: one planted import defect
    # when: the layer lint scans that tree
    completed = _layer(name)
    # then: it fails with that diagnostic and no other problem
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert diagnostic in completed.stdout
    assert "1 layer lint problem(s)" in completed.stderr
    if type_only:
        assert "runtime import cycle" not in completed.stdout


def test_schema_copy_check_accepts_matching_copies() -> None:
    # given: packaged IR schema copies that match the canonical file
    # when: the schema copy check runs
    completed = _run(
        _REPO_ROOT / "tools" / "generate-schemas-python.py",
        "--check",
        "--root",
        str(_FIXTURES / "schema_copies" / "clean"),
    )
    # then: the copies are current
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert "Packaged Python schemas are current." in completed.stdout


def test_schema_copy_check_rejects_a_drifted_python_copy() -> None:
    # given: the Python packaged copy differs by one field
    # when: the schema copy check runs
    completed = _run(
        _REPO_ROOT / "tools" / "generate-schemas-python.py",
        "--check",
        "--root",
        str(_FIXTURES / "schema_copies" / "python-copy-drift"),
    )
    # then: only that Python copy is stale
    assert completed.returncode == 1
    assert "Packaged Python schemas are stale:" in completed.stderr
    assert (
        "packages/ir/python/src/velocitron_ir/schemas/petrinet-contribution-ir.schema.json"
        in completed.stderr
    )
    assert (
        "packages/ir/typescript/petrinet-contribution-ir.schema.json"
        not in completed.stderr
    )


def test_schema_copy_check_rejects_a_missing_typescript_copy() -> None:
    # given: the TypeScript packaged copy is absent
    # when: the schema copy check runs
    completed = _run(
        _REPO_ROOT / "tools" / "generate-schemas-python.py",
        "--check",
        "--root",
        str(_FIXTURES / "schema_copies" / "typescript-copy-missing"),
    )
    # then: that missing copy is stale and the Python copy is not
    assert completed.returncode == 1
    assert (
        "packages/ir/typescript/petrinet-contribution-ir.schema.json"
        in completed.stderr
    )
    assert (
        "packages/ir/python/src/velocitron_ir/schemas/petrinet-contribution-ir.schema.json"
        not in completed.stderr
    )


def test_facade_check_accepts_an_empty_tree() -> None:
    # given: a tree with no umbrella sources
    # when: the cel facade check runs
    completed = _run(
        _REPO_ROOT / "tools" / "cel_package.py",
        "check",
        "--root",
        str(_FIXTURES / "umbrella" / "clean"),
    )
    # then: the umbrella does not redefine the package
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert "the umbrella does not redefine it" in completed.stdout


def test_facade_check_rejects_a_planted_python_definition() -> None:
    # given: a returned cel.py that defines CachingCelAdapter
    # when: the cel facade check runs
    completed = _run(
        _REPO_ROOT / "tools" / "cel_package.py",
        "check",
        "--root",
        str(_FIXTURES / "umbrella" / "python-forbidden-definition"),
    )
    # then: the definition and the returned tree are reported
    assert completed.returncode == 1
    assert (
        "implementations/python/src/velocitron/cel.py defines CachingCelAdapter"
        in completed.stderr
    )
    assert "implementations/python/src/velocitron still exists" in completed.stderr


def test_facade_check_rejects_a_planted_python_path() -> None:
    # given: a returned _celpy.py path
    # when: the cel facade check runs
    completed = _run(
        _REPO_ROOT / "tools" / "cel_package.py",
        "check",
        "--root",
        str(_FIXTURES / "umbrella" / "python-forbidden-path"),
    )
    # then: that path is reported
    assert completed.returncode == 1
    assert (
        "implementations/python/src/velocitron/_celpy.py still exists"
        in completed.stderr
    )


def test_facade_check_rejects_a_planted_typescript_snippet() -> None:
    # given: a returned api.ts that contains compilePetrinetText
    # when: the petrinet facade check runs
    completed = _run(
        _REPO_ROOT / "tools" / "petrinet_package.py",
        "check",
        "--root",
        str(_FIXTURES / "umbrella" / "typescript-forbidden-snippet"),
    )
    # then: the snippet and the returned tree are reported
    assert completed.returncode == 1
    assert (
        "implementations/typescript/src/dsl/api.ts contains function compilePetrinetText"
        in completed.stderr
    )
    assert "implementations/typescript/src still exists" in completed.stderr


def _audit(name: str) -> dict[str, int]:
    return cast(
        dict[str, int],
        release_checks._audit_browser_seam(
            {"planted": _FIXTURES / "browser_seam" / name / "src"},
            {"fs"},
            suffixes=(".ts",),
        ),
    )


def test_browser_seam_accepts_a_clean_source() -> None:
    # given: a TypeScript file with no forbidden token
    # when: the browser-seam audit scans it
    counts = _audit("clean")
    # then: the file is accepted
    assert counts == {"planted": 1}


def test_browser_seam_rejects_direct_eval() -> None:
    # given: a source that calls eval
    # when: the browser-seam audit scans it
    with pytest.raises(release_checks.ReleaseCheckError, match="direct eval"):
        _audit("direct-eval")


def test_browser_seam_rejects_a_node_builtin_import() -> None:
    # given: a source that imports the Node fs builtin
    # when: the browser-seam audit scans it
    with pytest.raises(release_checks.ReleaseCheckError, match="Node builtin import"):
        _audit("node-builtin-import")


def test_conformance_accepts_a_clean_case() -> None:
    # given: a one-transition net whose manifest pins its IR and document
    entry = _manifest("clean")["cases"][0]
    # when: the conformance gate checks the valid case
    problems = conformance_gate.check_valid_case(
        _FIXTURES / "conformance" / "clean", entry["id"], entry["valid"]
    )
    # then: the case matches
    assert problems == []


def test_conformance_rejects_a_drifted_contribution_ir() -> None:
    # given: a valid source whose pinned IR has an extra field
    entry = _manifest("valid-ir-drift")["cases"][0]
    # when: the conformance gate checks the valid case
    problems = conformance_gate.check_valid_case(
        _FIXTURES / "conformance" / "valid-ir-drift", entry["id"], entry["valid"]
    )
    # then: the lowered IR does not match the pin
    assert any("lowered contribution IR differs" in problem for problem in problems)


def test_conformance_rejects_an_invalid_case_that_compiles() -> None:
    # given: a manifest invalid case whose source is actually valid
    entry = _manifest("invalid-case-accepted")["cases"][0]
    fixture = entry["invalid"][0]
    # when: the conformance gate checks the resolution-phase diagnostic
    problems = conformance_gate.check_resolution_source(
        _FIXTURES / "conformance" / "invalid-case-accepted", entry["id"], fixture
    )
    # then: compilation succeeded instead of producing the pinned diagnostic
    assert problems == [
        "invalid-case-accepted: expected diagnostic PN202 "
        "'planted: this source is valid' but compilation succeeded"
    ]


def test_conformance_rejects_a_diagnostic_that_does_not_match() -> None:
    # given: an undefined template whose pinned diagnostic is a different code
    entry = _manifest("invalid-diagnostic-mismatch")["cases"][0]
    fixture = entry["invalid"][0]
    # when: the conformance gate checks the resolution-phase diagnostic
    problems = conformance_gate.check_resolution_source(
        _FIXTURES / "conformance" / "invalid-diagnostic-mismatch", entry["id"], fixture
    )
    # then: the real diagnostic differs from the pin
    assert len(problems) == 1
    assert "differs from pinned PN000 'planted mismatch'" in problems[0]
    assert "undefined template $missing" in problems[0]


def test_play_conformance_accepts_a_clean_case() -> None:
    # given: a one-step play whose expected trace matches
    # when: the play conformance gate checks it
    problems = conformance_gate.play_case_problems(_FIXTURES / "play" / "clean")
    # then: the trace matches
    assert problems == []


def test_play_conformance_rejects_a_trace_mismatch() -> None:
    # given: the same play with an empty expected trace
    # when: the play conformance gate checks it
    problems = conformance_gate.play_case_problems(
        _FIXTURES / "play" / "trace-mismatch"
    )
    # then: the trace differs
    assert problems
    assert "trace differs from expected.trace.json" in problems[0]


def _surface(name: str) -> subprocess.CompletedProcess[str]:
    fixture = _FIXTURES / "parity_surface" / name
    return _run(
        _REPO_ROOT / "tools" / "parity_surface.py",
        "--root",
        str(fixture),
        "--manifest",
        str(fixture / "manifest.json"),
    )


def test_parity_surface_accepts_a_mapped_and_waived_tree() -> None:
    # given: a Python name mapped to an export, and one waived with an issue
    # when: the surface check scans that tree
    completed = _surface("clean")
    # then: the manifest covers the public names
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert "Engine public surface matches the parity manifest." in completed.stdout


def test_parity_surface_rejects_an_unmapped_python_name() -> None:
    # given: a public Python name with no manifest entry
    # when: the surface check scans that tree
    completed = _surface("unmapped")
    # then: the new name fails the gate
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert (
        "engine.explain_enablement is a public Python name with no manifest entry"
        in completed.stdout
    )
    assert "1 engine public-surface problem(s)." in completed.stderr


def test_parity_surface_rejects_a_missing_typescript_export() -> None:
    # given: a mapping whose TypeScript name is not exported
    # when: the surface check scans that tree
    completed = _surface("missing-export")
    # then: the missing export fails the gate
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert (
        "engine.explain_enablement maps to explainEnablement, which is not exported"
        in completed.stdout
    )


def test_parity_surface_accepts_the_repository_manifest() -> None:
    # given: the engine-side packages and packages/spec/parity-surface.json
    # when: the surface check scans the repository
    completed = _run(_REPO_ROOT / "tools" / "parity_surface.py")
    # then: every public Python name is mapped or waived
    assert completed.returncode == 0, completed.stdout + completed.stderr
