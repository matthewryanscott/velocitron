"""Engine-side public-surface parity between Python and TypeScript.

Each package in ``packages/spec/parity-surface.json`` lists every name in
that package's Python ``__all__``. The name is either mapped to a TypeScript
export or waived with a reason and the issue or ADR that owns the gap.
The check fails when a public Python name is unmapped, when the manifest
names a Python symbol that is no longer public, or when a mapped TypeScript
name is not exported from that package's public entry.

Run ``python3 tools/parity_surface.py`` from the repository root.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path
from typing import Any


_REPO = Path(__file__).resolve().parents[1]
_DEFAULT_MANIFEST = _REPO / "packages" / "spec" / "parity-surface.json"

_EXPORT_FROM = re.compile(
    r"export\s+(type\s+)?(\*\s+as\s+\w+\s+)?\{([^}]*)\}\s+from\s+['\"]([^'\"]+)['\"]",
    re.MULTILINE,
)
_EXPORT_STAR = re.compile(
    r"export\s+(type\s+)?\*\s+from\s+['\"]([^'\"]+)['\"]",
    re.MULTILINE,
)
_EXPORT_NAMED = re.compile(
    r"export\s+(type\s+)?\{([^}]*)\}\s*;",
    re.MULTILINE,
)
_EXPORT_DECL = re.compile(
    r"export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?"
    r"(?:async\s+)?(?:function|class|const|let|var|enum|interface|type)\s+(\w+)",
    re.MULTILINE,
)


def _strip_ts_comments(source: str) -> str:
    """Drop comments so export scans do not see commented-out names."""
    without_block = re.sub(r"/\*.*?\*/", "", source, flags=re.DOTALL)
    return re.sub(r"(^|[^:\\])//.*?$", r"\1", without_block, flags=re.MULTILINE)


def _clause_names(clause: str) -> set[str]:
    names: set[str] = set()
    for raw in clause.split(","):
        part = raw.strip()
        if not part:
            continue
        if part.startswith("type "):
            part = part[5:].strip()
        if " as " in part:
            part = part.split(" as ", 1)[1].strip()
        name = part.split()[-1]
        if name and name != "type":
            names.add(name)
    return names


def _resolve_relative(source: Path, specifier: str) -> Path | None:
    if not specifier.startswith("."):
        return None
    base = (source.parent / specifier).resolve()
    candidates = [
        base,
        base.with_suffix(".ts"),
        base.with_suffix(".tsx"),
        base.with_suffix(".mjs"),
        Path(str(base) + ".ts"),
        base / "index.ts",
    ]
    # `./file.js` is the TypeScript source at `./file.ts`.
    if base.suffix == ".js":
        candidates.append(base.with_suffix(".ts"))
        candidates.append(base.with_suffix(".tsx"))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def typescript_exports(entry: Path, seen: set[Path] | None = None) -> set[str]:
    """Names exported by a TypeScript entry, following relative re-exports."""
    seen = set() if seen is None else seen
    entry = entry.resolve()
    if entry in seen or not entry.is_file():
        return set()
    seen.add(entry)
    text = _strip_ts_comments(entry.read_text(encoding="utf-8"))
    names: set[str] = set()
    for match in _EXPORT_DECL.finditer(text):
        names.add(match.group(1))
    for match in _EXPORT_NAMED.finditer(text):
        names.update(_clause_names(match.group(2)))
    for match in _EXPORT_FROM.finditer(text):
        names.update(_clause_names(match.group(3)))
    for match in _EXPORT_STAR.finditer(text):
        target = _resolve_relative(entry, match.group(2))
        if target is not None:
            names.update(typescript_exports(target, seen))
    return names


def python_public_names(init_py: Path) -> list[str]:
    """The ``__all__`` list, in source order."""
    tree = ast.parse(init_py.read_text(encoding="utf-8"), filename=str(init_py))
    for node in tree.body:
        if not isinstance(node, ast.Assign):
            continue
        if not any(
            isinstance(target, ast.Name) and target.id == "__all__"
            for target in node.targets
        ):
            continue
        value = ast.literal_eval(node.value)
        if not isinstance(value, list) or not all(
            isinstance(item, str) for item in value
        ):
            raise ValueError(f"{init_py} __all__ must be a list of strings")
        return list(value)
    raise ValueError(f"{init_py} does not assign __all__")


def _load_manifest(path: Path) -> dict[str, Any]:
    document = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or not isinstance(document.get("packages"), list):
        raise ValueError(f"{path} must be an object with a packages array")
    return document


def _waiver_problems(package_id: str, python_name: str, waiver: Any) -> list[str]:
    if not isinstance(waiver, dict):
        return [f"{package_id}.{python_name} waiver must be an object"]
    reason = waiver.get("reason")
    issue = waiver.get("issue")
    adr = waiver.get("adr")
    problems: list[str] = []
    if not isinstance(reason, str) or not reason.strip():
        problems.append(f"{package_id}.{python_name} waiver needs a reason")
    has_issue = isinstance(issue, int) and not isinstance(issue, bool)
    has_adr = isinstance(adr, str) and bool(re.fullmatch(r"\d{4}", adr))
    if not has_issue and not has_adr:
        problems.append(
            f"{package_id}.{python_name} waiver needs an issue number or an ADR id"
        )
    return problems


def _package_exports(root: Path, package: dict[str, Any]) -> set[str]:
    exported: set[str] = set()
    for entry in package.get("typescript") or []:
        entry_path = root / str(entry)
        if entry_path.is_file():
            exported.update(typescript_exports(entry_path))
    return exported


def problems_for(root: Path, manifest_path: Path) -> list[str]:
    """Differences between the manifest, Python ``__all__``, and TypeScript exports.

    A mapping's ``fromPackage`` names another engine-side package whose public
    entry exports the TypeScript name. Use that when TypeScript publishes a
    shared symbol from a different package than Python does.
    """
    document = _load_manifest(manifest_path)
    problems: list[str] = []
    packages: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for package in document["packages"]:
        if not isinstance(package, dict):
            problems.append("a package entry is not an object")
            continue
        package_id = package.get("id")
        if not isinstance(package_id, str) or not package_id:
            problems.append("a package entry is missing id")
            continue
        if package_id in seen_ids:
            problems.append(f"{package_id} is listed twice")
            continue
        seen_ids.add(package_id)
        packages.append(package)
        python_path = root / str(package.get("python", ""))
        entries = package.get("typescript")
        if not python_path.is_file():
            problems.append(f"{package_id} Python package is missing: {python_path}")
        if not isinstance(entries, list) or not entries:
            problems.append(f"{package_id} needs a typescript entry list")
        else:
            for entry in entries:
                entry_path = root / str(entry)
                if not entry_path.is_file():
                    problems.append(
                        f"{package_id} TypeScript entry is missing: {entry_path}"
                    )
        if not isinstance(package.get("names"), list):
            problems.append(f"{package_id} needs a names array")
    exports = {package["id"]: _package_exports(root, package) for package in packages}
    for package in packages:
        package_id = package["id"]
        python_path = root / str(package.get("python", ""))
        names = package.get("names")
        if not python_path.is_file() or not isinstance(names, list):
            continue
        try:
            public = python_public_names(python_path)
        except (ValueError, SyntaxError) as exc:
            problems.append(str(exc))
            continue
        listed: dict[str, Any] = {}
        for entry in names:
            if not isinstance(entry, dict) or not isinstance(entry.get("python"), str):
                problems.append(
                    f"{package_id} has a name entry without a python string"
                )
                continue
            python_name = entry["python"]
            if python_name in listed:
                problems.append(f"{package_id}.{python_name} is listed twice")
                continue
            listed[python_name] = entry
            typescript_name = entry.get("typescript")
            waiver = entry.get("waive")
            home = entry.get("fromPackage", package_id)
            if typescript_name is not None and waiver is not None:
                problems.append(f"{package_id}.{python_name} is both mapped and waived")
                continue
            if isinstance(typescript_name, str):
                if not isinstance(home, str) or home not in exports:
                    problems.append(
                        f"{package_id}.{python_name} fromPackage {home!r} is not a manifest package"
                    )
                    continue
                if typescript_name not in exports[home]:
                    where = (
                        typescript_name
                        if home == package_id
                        else f"{home}.{typescript_name}"
                    )
                    problems.append(
                        f"{package_id}.{python_name} maps to {where}, which is not exported"
                    )
                continue
            if waiver is not None:
                problems.extend(_waiver_problems(package_id, python_name, waiver))
                continue
            problems.append(f"{package_id}.{python_name} is neither mapped nor waived")
        for python_name in public:
            if python_name not in listed:
                problems.append(
                    f"{package_id}.{python_name} is a public Python name with no manifest entry"
                )
        for python_name in listed:
            if python_name not in public:
                problems.append(
                    f"{package_id}.{python_name} is in the manifest but not in Python __all__"
                )
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=_REPO)
    parser.add_argument("--manifest", type=Path, default=None)
    args = parser.parse_args(argv)
    root = args.root.resolve()
    manifest = (
        args.manifest
        if args.manifest is not None
        else (
            root / "packages" / "spec" / "parity-surface.json"
            if root != _REPO
            else _DEFAULT_MANIFEST
        )
    )
    if not manifest.is_file():
        print(f"parity surface manifest is missing: {manifest}", file=sys.stderr)
        return 1
    found = problems_for(root, manifest)
    if found:
        for problem in found:
            print(problem)
        print(f"{len(found)} engine public-surface problem(s).", file=sys.stderr)
        return 1
    print("Engine public surface matches the parity manifest.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
