"""CEL backends agree on a timer that compares an int clock with a double.

The CEL spec orders ``int``, ``uint``, and ``double`` across those types.
A deadline dated from the clock (``double(clock.now) + 120``) is a latch:
time moves to it when the latched clock time is one the domains file lists,
and stops there, so the state space is finite and the same on every backend.
"""

from __future__ import annotations

import importlib.util
import json
import math
from pathlib import Path
from typing import Any

from velocitron_analysis import NetModel, load, read_settings
import velocitron_analysis.firing as firing
from velocitron_analysis.firing import Firing
from velocitron_analysis.soundness import Environment, Explorer
from velocitron_cel import (
    CelAdapter,
    CelEvalError,
    CelExprAdapter,
    CelRustAdapter,
    CelpyAdapter,
)

_NET = """\
net grace "A deadline dated from the clock"

(ok) -condition-> [notice]
@notice_out: [notice] -condition-> (suspect)
@notice_clock: (clock) -tick->? [notice]
@notice_out data cel "{'brokenAt': double(binding.clock[0].now) + 120.0}"

(suspect) -condition-> [break]
@break_out: [break] -condition-> (ok)
@break_clock: (clock) -tick->? [break]
[break] timer clock (clock) cel "clock.now >= condition.brokenAt"
[break] timer bind condition (suspect)
[break] timer maturity cel "condition.brokenAt"

(clock) annotation fusion true
marking initial (ok) <- $start
$start: condition {"brokenAt": 0}
marking initial (clock) <- $tick
$tick: tick {"now": 0}
"""

_DOMAINS = '{domains: {"tick.now": [0, 120, 240]}}\n'


def _adapters() -> list[tuple[str, type[CelAdapter]]]:
    found: list[tuple[str, type[CelAdapter]]] = [("celpy", CelpyAdapter)]
    if importlib.util.find_spec("cel") is not None:
        found.append(("rust", CelRustAdapter))
    if importlib.util.find_spec("cel_expr_python") is not None:
        found.append(("cpp", CelExprAdapter))
    return found


def _explore(adapter: type[CelAdapter], path: Path) -> Explorer:
    # given the adapter Firing will bind. It is restored by the caller.
    firing.get_default_adapter = lambda: adapter()
    net, _composition = load(path)
    settings = read_settings(path.with_suffix(".domains.json5"))
    declared = net.proofs
    model = NetModel(
        net,
        overrides=settings.domains,
        instance_color=settings.instance_color,
        final=settings.final
        if settings.final is not None
        else (declared.final if declared is not None else None),
    )
    model.kept_marking()
    environment = Environment(
        settings.injections, settings.updates, settings.firings, settings.starts
    )
    explorer = Explorer(
        net,
        model,
        Firing(net, model),
        environment=environment,
        max_states=2_000,
    )
    explorer.explore()
    return explorer


def test_every_backend_finishes_the_same_deadline(tmp_path: Path) -> None:
    # given: a net whose timer compares an int clock with a double deadline
    # dated from that clock, and every CEL backend this process has
    net = tmp_path / "grace.petrinet"
    net.write_text(_NET, encoding="utf-8")
    net.with_suffix(".domains.json5").write_text(_DOMAINS, encoding="utf-8")
    adapters = _adapters()
    previous = firing.get_default_adapter

    # when: each backend explores it
    try:
        runs = [(name, _explore(adapter, net)) for name, adapter in adapters]
    finally:
        firing.get_default_adapter = previous

    # then: every backend finishes, on the same graph, and time moves to the
    # deadline dated from the last listed clock time and no further
    sizes = []
    for name, explorer in runs:
        clocks = {
            token.data.get("now")
            for state in explorer.states
            for token in state.marking.get("clock", ())
        }
        assert not explorer.capped, name
        assert clocks == {0, 120, 240, 360}, (name, clocks)
        assert any(move.transition == "break" for move in explorer.moves), name
        sizes.append(explorer.size())
    assert len(set(sizes)) == 1


# The shared table is the gate for a later backend bump. A result that
# changes fails here. A waived row fails here once that backend starts
# returning the contract result, so the waiver has to come out.
_BACKENDS = frozenset({"celpy", "rust", "cpp", "typescript"})


def _table() -> dict[str, Any]:
    from velocitron_spec import conformance_root

    document = json.loads(
        (conformance_root() / "cel-numeric.json").read_text(encoding="utf-8")
    )
    if not isinstance(document, dict):
        raise AssertionError("cel-numeric.json must be an object")
    return document


def _rows(document: dict[str, Any]) -> list[dict[str, Any]]:
    rows = document.get("rows")
    if not isinstance(rows, list) or not rows:
        raise AssertionError("cel-numeric.json needs rows")
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            raise AssertionError("a numeric row must be an object")
        row_id = row.get("id")
        if not isinstance(row_id, str) or not row_id or row_id in seen:
            raise AssertionError(f"bad numeric row id {row_id!r}")
        seen.add(row_id)
        waive = row.get("waive") or {}
        if not isinstance(waive, dict):
            raise AssertionError(f"{row_id} waive must be an object")
        for backend, entry in waive.items():
            if backend not in _BACKENDS:
                raise AssertionError(f"{row_id} waives unknown backend {backend}")
            if not isinstance(entry, dict):
                raise AssertionError(f"{row_id} waiver for {backend} must be an object")
            reason = entry.get("reason")
            if not isinstance(reason, str) or not reason.strip():
                raise AssertionError(f"{row_id} waiver for {backend} needs a reason")
            if "result" not in entry:
                raise AssertionError(f"{row_id} waiver for {backend} needs a result")
            if _same(entry["result"], row["expect"]):
                raise AssertionError(
                    f"{row_id} waiver for {backend} matches the contract; remove it"
                )
    return rows


def _spec_number(value: object) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise AssertionError(f"bad numeric spec {value!r}")
    if isinstance(value, str):
        if value in {"inf", "-inf", "nan"}:
            return float(value)
        return int(value) if value.lstrip("-").isdigit() else float(value)
    return value


def _same(got: object, expect: object) -> bool:
    if not isinstance(got, dict) or not isinstance(expect, dict):
        return False
    if got.get("kind") != expect.get("kind"):
        return False
    kind = got.get("kind")
    if kind == "error":
        return True
    if kind == "bool":
        return got.get("value") is expect.get("value")
    if kind == "string":
        return got.get("value") == expect.get("value")
    if kind == "raised":
        return got.get("value") == expect.get("value")
    if kind == "int":
        value = got.get("value")
        return (
            isinstance(value, int)
            and not isinstance(value, bool)
            and value == int(_spec_number(expect.get("value")))
        )
    if kind == "double":
        value = got.get("value")
        if not isinstance(value, float):
            return False
        wanted = expect.get("value")
        if wanted == "nan":
            return math.isnan(value)
        if wanted == "inf":
            return math.isinf(value) and value > 0
        if wanted == "-inf":
            return math.isinf(value) and value < 0
        return value == float(_spec_number(wanted))
    return False


def _observe(adapter: CelAdapter, expr: str, data: dict[str, Any]) -> dict[str, Any]:
    try:
        program = adapter.compile(expr)
    except Exception as exc:  # noqa: BLE001 - each backend raises its own compile error
        return {"kind": "error", "detail": f"compile {type(exc).__name__}: {exc}"}
    try:
        value = adapter.eval(program, data)
    except CelEvalError as exc:
        return {"kind": "error", "detail": str(exc)}
    except Exception as exc:  # noqa: BLE001 - celpy can raise ValueError from json_to_cel
        return {"kind": "raised", "value": type(exc).__name__, "detail": str(exc)}
    if value is True or value is False:
        return {"kind": "bool", "value": value}
    if isinstance(value, int):
        return {"kind": "int", "value": value}
    if isinstance(value, float):
        return {"kind": "double", "value": value}
    if isinstance(value, str):
        return {"kind": "string", "value": value}
    return {"kind": "other", "value": type(value).__name__, "detail": repr(value)}


def test_every_backend_agrees_on_cross_type_numeric_equality() -> None:
    # given: the shared numeric cases, and every CEL backend this process has
    rows = _rows(_table())
    problems: list[str] = []
    for name, adapter_type in _adapters():
        adapter = adapter_type()
        for row in rows:
            expr = row["expr"]
            raw = row.get("data")
            data = {} if raw is None else json.loads(raw)
            # when: the expression is evaluated against this language's JSON
            got = _observe(adapter, expr, data)
            waiver = (row.get("waive") or {}).get(name)
            wanted = waiver["result"] if waiver is not None else row["expect"]
            # then: a waived backend still differs, and every other backend matches
            if _same(got, wanted):
                continue
            problems.append(
                f"{name} {row['id']}: {expr} data={raw!r} got={got} wanted={wanted}"
            )
    assert problems == []


def test_integer_map_keys_match_a_double() -> None:
    # given: an activation map whose key is an int. JSON object keys are
    # strings, so this stays beside the shared table.
    cases = (
        ("m[k]", 1.0, "a"),
        ("k in m", 1.0, True),
        ("k in m", 2.0, False),
    )
    for name, adapter_type in _adapters():
        adapter = adapter_type()
        for expr, key, expected in cases:
            # when: the double looks up or tests that integer key
            got = adapter.eval(adapter.compile(expr), {"m": {1: "a"}, "k": key})
            # then: numeric equality finds the key, and a bool is a real bool
            assert got == expected, (name, expr, key, got)
            if isinstance(expected, bool):
                assert got is expected, (name, expr, key)
