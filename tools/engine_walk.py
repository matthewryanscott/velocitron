"""Walk an engine-conformance case and compare it to the Python golden.

A case is data: a net, a seed marking, a declarative handler rule, and an
optional script of injections, time moves, symbolic advances, and enablement
checks. ``expected.walk.json`` is the
Python walk with ids and timestamps removed. Regenerate it with
``VELOCITRON_UPDATE_GOLDEN=1``. A waiver names the issue that owns a known
cross-language difference; it does not drop fields from every case.

The TypeScript runner in ``implementations/typescript/tests/engine`` follows
this module. Keep the two interpreters on the same case shape.
"""

from __future__ import annotations

import copy
import dataclasses
import json
import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from velocitron_engine import HandlerRegistry, Token, symbolic_outputs
from velocitron_petrinet import parse_net
from velocitron_runtime import Engine


_REPO = Path(__file__).resolve().parents[1]
_CORPUS = _REPO / "packages" / "spec" / "conformance" / "engine"
_PETRINET = _REPO / "packages" / "spec" / "conformance" / "petrinet"
_DEPOSIT_TYPES = {"DepositViolation", "DepositViolationError"}


def _read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def _plain(value: Any) -> Any:
    if isinstance(value, Token):
        return {"type": value.type, "data": _plain(value.data)}
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return _plain(dataclasses.asdict(value))
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, (bytes, bytearray)):
        raise TypeError(f"cannot project {type(value).__name__}")
    try:
        items = list(value)
    except TypeError:
        raise TypeError(f"cannot project {type(value).__name__}") from None
    return [_plain(item) for item in items]


def unmarked_sources(document: Mapping[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """One empty token on each source place that is not a clock or a port.

    Producer places and timer clocks stay empty, matching the seeding used
    when both engines were first compared on the petrinet corpus.
    """
    producers = {
        arc["to"]["place"]
        for arc in document.get("arcs", [])
        if "produce" in arc and arc.get("to", {}).get("place")
    }
    clocks = {
        transition["timer"]["clock"]
        for transition in document.get("transitions", [])
        if transition.get("timer") and transition["timer"].get("clock")
    }
    seed: dict[str, list[dict[str, Any]]] = {}
    for place in document.get("places", []):
        name = place["name"]
        if name in producers or name in clocks or "port" in place:
            continue
        accepts = place.get("accepts") or []
        if not accepts:
            continue
        seed[name] = [{"type": accepts[0], "data": {}}]
    return seed


def prepare_document(
    document: Mapping[str, Any], case: Mapping[str, Any]
) -> dict[str, Any]:
    """Copy the net and apply the case's handler assignment and seed."""
    prepared = copy.deepcopy(dict(document))
    if case.get("assignMissingHandlers"):
        for transition in prepared.get("transitions", []):
            transition.setdefault("handler", f"h:{transition['name']}")
    seed = case.get("seed", None)
    if seed == "unmarked-sources":
        if not prepared.get("initialMarking"):
            prepared["initialMarking"] = unmarked_sources(prepared)
    elif isinstance(seed, dict):
        prepared["initialMarking"] = copy.deepcopy(seed)
    return prepared


def _completed(output_tokens: dict[str, list[Token]]) -> dict[str, Any]:
    return {
        "status": "completed",
        "outputTokens": output_tokens,
        "error": None,
        "metadata": {},
    }


def _tokens_from_json(places: Mapping[str, Any]) -> dict[str, list[Token]]:
    return {
        place: [
            Token(type=token["type"], data=dict(token.get("data") or {}))
            for token in tokens
        ]
        for place, tokens in places.items()
    }


def _carry(
    document: Mapping[str, Any], handler_input: Mapping[str, Any]
) -> dict[str, Any]:
    """Copy the first input token's data onto produce arcs that name no data or CEL."""
    carried: dict[str, Any] = {}
    for tokens in handler_input["inputTokens"].values():
        if tokens:
            carried = dict(tokens[0].data)
            break
    outputs: dict[str, list[Token]] = {}
    transition = handler_input["transitionId"]
    for arc in document.get("arcs", []):
        if arc.get("from", {}).get("transition") != transition or "produce" not in arc:
            continue
        produce = arc["produce"]
        if "data" in produce or "cel" in produce:
            continue
        outputs.setdefault(produce["destination"], []).append(
            Token(type=produce["type"], data=dict(carried))
        )
    return _completed(outputs)


def _handler(document: Mapping[str, Any], rule: Mapping[str, Any]):
    kind = rule.get("rule", "carry")
    if kind == "carry":
        return lambda handler_input: _carry(document, handler_input)
    if kind == "empty":
        return lambda handler_input: _completed({})
    if kind == "outputs":
        outputs = _tokens_from_json(rule.get("outputTokens") or {})
        return lambda handler_input: _completed(
            {place: list(tokens) for place, tokens in outputs.items()}
        )
    if kind == "fail":
        limit = rule.get("times")
        seen = {"n": 0}
        error = dict(rule["error"])

        def fail(handler_input: Mapping[str, Any]) -> dict[str, Any]:
            if limit is not None and seen["n"] >= limit:
                return _handler(document, {"rule": rule.get("then", "empty")})(
                    handler_input
                )
            seen["n"] += 1
            return {
                "status": "failed",
                "outputTokens": {},
                "error": dict(error),
                "metadata": {},
            }

        return fail
    raise ValueError(f"unknown handler rule {kind!r}")


def _register_bools(register, names: Any, default_true: bool) -> None:
    if names == "all-true":
        return
    if not isinstance(names, dict):
        raise ValueError("guards and predicates must be 'all-true' or an object")
    for name, answer in names.items():
        register(name, (lambda handler_input, value=bool(answer): value))
    if default_true:
        return


def build_registry(
    document: Mapping[str, Any], case: Mapping[str, Any]
) -> HandlerRegistry:
    registry = HandlerRegistry()
    rules = case.get("handlers") or {"default": {"rule": "carry"}}
    default = rules.get("default") or {"rule": "carry"}
    by_handler = rules.get("byHandler") or {}
    seen: set[str] = set()
    for transition in document.get("transitions", []):
        ref = transition.get("handler")
        if not isinstance(ref, str) or ref in seen:
            continue
        seen.add(ref)
        registry.register_transition(
            ref, _handler(document, by_handler.get(ref, default))
        )
    guards = case.get("guards", "all-true")
    guard_names = {
        transition["guard"]
        for transition in document.get("transitions", [])
        if isinstance(transition.get("guard"), str)
    }
    if guards == "all-true":
        for name in sorted(guard_names):
            registry.register_guard(name, lambda handler_input: True)
    else:
        _register_bools(registry.register_guard, guards, False)
    predicates = case.get("predicates", "all-true")
    predicate_names: set[str] = set()
    for arc in document.get("arcs", []):
        predicate = (arc.get("consume") or {}).get("predicate") or {}
        if isinstance(predicate, dict) and isinstance(predicate.get("handler"), str):
            predicate_names.add(predicate["handler"])
    if predicates == "all-true":
        for name in sorted(predicate_names):
            registry.register_predicate(name, lambda handler_input: True)
    else:
        _register_bools(registry.register_predicate, predicates, False)
    return registry


class _Journal:
    def __init__(self) -> None:
        self.events: list[tuple[str, Any]] = []

    def record_firing(self, record: Any) -> None:
        self.events.append(("firing", _plain(record)))

    def record_deposit_violation(self, record: Any) -> None:
        self.events.append(("deposit_violation", _plain(record)))

    def record_injection(self, record: Any) -> None:
        self.events.append(("injection", _plain(record)))


class _TraceJournal(_Journal):
    """Causal journal plus trace. Python ``Engine.fire`` emits trace when this exists."""

    def record_trace(self, record: Any) -> None:
        self.events.append(("trace", _plain(record)))


def _project_error(error: Any) -> Any:
    if error is None:
        return None
    if isinstance(error, Mapping):
        return {"type": error.get("type"), "message": error.get("message")}
    return {"type": type(error).__name__, "message": str(error)}


def _project_tokens(tokens: Any) -> list[dict[str, Any]]:
    return [
        {"type": token["type"], "data": token.get("data") or {}}
        for token in tokens or []
    ]


def _project_event(channel: str, record: Mapping[str, Any]) -> dict[str, Any]:
    if channel == "injection":
        return {
            "kind": "injection",
            "injectionKind": record.get("kind"),
            "place": record.get("place"),
            "replaced": _project_tokens(record.get("replaced")),
            "tokens": _project_tokens(record.get("tokens")),
        }
    if channel == "trace":
        return {
            "kind": "trace",
            "error": _project_error(record.get("error")),
            "event": record.get("event"),
            "handler": record.get("handler"),
            "result": record.get("result"),
            "status": record.get("status"),
            "transition": record.get("transition"),
        }
    return {
        "kind": channel,
        "error": _project_error(record.get("error")),
        "metadata": record.get("metadata") or {},
        "outputs": {
            place: _project_tokens(tokens)
            for place, tokens in (record.get("outputTokens") or {}).items()
        },
        "status": record.get("status"),
        "transition": record.get("transition"),
    }


def project_marking(marking: Mapping[str, Any]) -> dict[str, list[dict[str, Any]]]:
    projected: dict[str, list[dict[str, Any]]] = {}
    for place, tokens in marking.items():
        plain_tokens = _project_tokens(_plain(tokens))
        if plain_tokens:
            projected[str(place)] = plain_tokens
    return projected


def project_raised(exc: BaseException) -> dict[str, str]:
    name = type(exc).__name__
    if name in _DEPOSIT_TYPES:
        name = "DepositViolation"
    return {"type": name, "message": str(exc)}


def _max_steps(case: Mapping[str, Any], step: Mapping[str, Any]) -> int:
    if "maxSteps" in step:
        return int(step["maxSteps"])
    options = case.get("options") or {}
    return int(options.get("maxSteps", 60))


def walk_document(
    document: Mapping[str, Any], case: Mapping[str, Any]
) -> dict[str, Any]:
    """Run one prepared net and return the projected walk."""
    prepared = prepare_document(document, case)
    net = parse_net(prepared)
    registry = build_registry(prepared, case)
    journal: _Journal = (
        _TraceJournal() if case.get("journal") == "trace" else _Journal()
    )
    options = case.get("options") or {}
    kwargs: dict[str, Any] = {"journal": journal}
    if options.get("policy"):
        kwargs["policy"] = options["policy"]
    if options.get("depositViolation"):
        kwargs["deposit_violation"] = options["depositViolation"]
    if options.get("maxConsecutiveFailures") is not None:
        kwargs["max_consecutive_failures"] = options["maxConsecutiveFailures"]
    engine = Engine(registry, **kwargs)
    marking = net.initial_marking
    raised = None
    injection_attempt = 0
    checks: list[dict[str, Any]] = []
    for step in case.get("script") or [{"op": "advance"}]:
        op = step.get("op", "advance")
        try:
            if op == "advance":
                marking = engine.advance(net, marking, max_steps=_max_steps(case, step))
            elif op == "inject":
                token = Token(
                    type=step["token"]["type"],
                    data=dict(step["token"].get("data") or {}),
                )
                marking, _record = engine.inject_token(
                    net,
                    marking,
                    step["place"],
                    token,
                    attempt=injection_attempt,
                    replace=bool(step.get("replace", False)),
                )
                injection_attempt += 1
            elif op == "time":
                token = Token(
                    type=step["token"]["type"],
                    data=dict(step["token"].get("data") or {}),
                )
                marking = engine.advance(
                    net,
                    marking,
                    time=(step["place"], token),
                    attempt=injection_attempt,
                    max_steps=_max_steps(case, step),
                )
                injection_attempt += 1
            elif op in {"symbolic", "explain", "reserve", "probe", "reservations"}:
                observed = _observe(
                    engine,
                    net,
                    marking,
                    step,
                    injection_attempt,
                    _max_steps(case, step),
                )
                if "marking" in observed:
                    marking = observed["marking"]
                if "attempt" in observed:
                    injection_attempt = observed["attempt"]
                if "check" in observed:
                    checks.append(observed["check"])
            else:
                raise ValueError(f"unknown script op {op!r}")
        except Exception as exc:
            raised = project_raised(exc)
            break
    walk: dict[str, Any] = {
        "events": [
            _project_event(channel, record) for channel, record in journal.events
        ],
        "final": project_marking(marking),
        "raised": raised,
    }
    if checks:
        walk["checks"] = checks
    return walk


def _project_binding(binding: Any) -> dict[str, list[dict[str, Any]]] | None:
    if binding is None:
        return None
    projected: dict[str, list[dict[str, Any]]] = {}
    for place, tokens in _plain(binding).items():
        plain = _project_tokens(tokens)
        if plain:
            projected[str(place)] = plain
    return projected


def _choose_from(step: Mapping[str, Any]):
    choose = step.get("choose")
    if not isinstance(choose, Mapping):
        return None
    place = choose["place"]
    wanted = dict(choose.get("data") or {})

    def accept(binding: Mapping[str, Any]) -> bool:
        tokens = list(binding.get(place) or [])
        if not tokens:
            return False
        return dict(tokens[0].data) == wanted

    return accept


def _observe(
    engine: Engine,
    net: Any,
    marking: Any,
    step: Mapping[str, Any],
    injection_attempt: int,
    limit: int,
) -> dict[str, Any]:
    op = step.get("op")
    if op == "symbolic":
        time = None
        attempt = 0
        if "time" in step:
            clock = step["time"]
            time = (
                clock["place"],
                Token(
                    type=clock["token"]["type"],
                    data=dict(clock["token"].get("data") or {}),
                ),
            )
            attempt = injection_attempt
        outcome = engine.advance(
            net,
            marking,
            time=time,
            attempt=attempt,
            max_steps=limit,
            outputs=symbolic_outputs,
        )
        return {
            "marking": outcome.marking,
            "attempt": injection_attempt + (1 if time is not None else 0),
        }
    if op == "explain":
        explanation = engine.explain_enablement(
            net, marking, step["transition"], attempt=int(step.get("attempt", 0))
        )
        return {
            "check": {
                "binding": _project_binding(explanation.binding),
                "enabled": explanation.enabled,
                "kind": "explain",
                "reasons": [
                    {
                        "arc": reason.arc,
                        "binding": _project_binding(reason.binding),
                        "details": list(reason.details),
                        "gate": reason.gate,
                        "message": reason.message,
                        "place": reason.place,
                        "tokens": _project_tokens(_plain(reason.tokens)),
                    }
                    for reason in explanation.reasons
                ],
                "transition": explanation.transition,
                "viable": [_project_binding(binding) for binding in explanation.viable],
            }
        }
    if op == "probe":
        binding = engine.probe_binding(
            net, marking, step["transition"], attempt=int(step["attempt"])
        )
        return {
            "check": {
                "attempt": step["attempt"],
                "binding": _project_binding(binding),
                "kind": "probe",
                "transition": step["transition"],
            }
        }
    if op == "reserve":
        before = project_marking(marking)
        reservation = engine.reserve(
            net,
            marking,
            step["transition"],
            attempt=int(step.get("attempt", 0)),
            choose=_choose_from(step),
        )
        if reservation is None:
            return {
                "check": {
                    "consumed": None,
                    "kind": "reserve",
                    "reserved": None,
                    "restored": True,
                    "transition": step["transition"],
                }
            }
        restored = project_marking(engine.unreserve(marking, reservation))
        return {
            "check": {
                "consumed": _project_binding(reservation.consumed_tokens),
                "kind": "reserve",
                "reserved": project_marking(reservation.reserved_marking),
                "restored": restored == before,
                "transition": step["transition"],
            }
        }
    if op == "reservations":
        found = engine.reservations(net, marking, attempt=int(step.get("attempt", 0)))
        return {
            "check": {
                "kind": "reservations",
                "transitions": [
                    {
                        "consumed": [
                            _project_binding(item.consumed_tokens) for item in items
                        ],
                        "transition": name,
                    }
                    for name, items in found.items()
                ],
            }
        }
    raise ValueError(f"unknown script op {op!r}")


def strip_metadata(walk: Mapping[str, Any], key: str) -> dict[str, Any]:
    """Drop one metadata key. Used by a case waiver, not by every comparison."""
    projected = copy.deepcopy(dict(walk))
    for event in projected["events"]:
        metadata = event.get("metadata")
        if isinstance(metadata, dict):
            metadata.pop(key, None)
    return projected


def has_metadata(walk: Mapping[str, Any], key: str) -> bool:
    return any(key in (event.get("metadata") or {}) for event in walk["events"])


def _net_slug(path: Path) -> str:
    relative = path.relative_to(_PETRINET).as_posix()
    return relative.replace("/", "__").removesuffix(".net.json")


def petrinet_nets() -> list[Path]:
    return sorted(_PETRINET.glob("*/*.net.json"))


def case_directories() -> list[Path]:
    cases = _CORPUS / "cases"
    if not cases.is_dir():
        return []
    return sorted(path for path in cases.iterdir() if (path / "case.json").is_file())


def _standard_case() -> dict[str, Any]:
    return _read(_CORPUS / "standard-net.json")


def corpus_walks(update: bool) -> list[str]:
    """Compare every parseable petrinet net to its golden. Return problems."""
    case = _standard_case()
    problems: list[str] = []
    skipped: list[dict[str, str]] = []
    golden_dir = _CORPUS / "nets"
    for path in petrinet_nets():
        relative = path.relative_to(_PETRINET).as_posix()
        document = _read(path)
        try:
            walk = walk_document(document, case)
        except Exception as exc:
            skipped.append({"error": f"{type(exc).__name__}: {exc}", "net": relative})
            continue
        golden = golden_dir / f"{_net_slug(path)}.expected.walk.json"
        if update:
            _write(golden, walk)
            continue
        if not golden.is_file():
            problems.append(f"{relative} has no engine walk golden")
            continue
        expected = _read(golden)
        if expected != walk:
            problems.append(f"{relative} walk differs from {golden.name}")
    skipped_path = golden_dir / "skipped.json"
    if update:
        _write(skipped_path, skipped)
    elif not skipped_path.is_file():
        problems.append("nets/skipped.json is missing")
    elif _read(skipped_path) != skipped:
        problems.append("nets/skipped.json does not match the nets that fail to parse")
    if not update:
        expected_goldens = {
            f"{_net_slug(path)}.expected.walk.json"
            for path in petrinet_nets()
            if path.relative_to(_PETRINET).as_posix()
            not in {item["net"] for item in skipped}
        }
        actual_goldens = {path.name for path in golden_dir.glob("*.expected.walk.json")}
        extra = actual_goldens - expected_goldens
        if extra:
            problems.append(
                "unexpected engine walk golden(s): " + ", ".join(sorted(extra))
            )
    return problems


def _case_problem(case_dir: Path, update: bool) -> list[str]:
    case = _read(case_dir / "case.json")
    net_path = case_dir / case["net"]
    walk = walk_document(_read(net_path), case)
    golden_path = case_dir / "expected.walk.json"
    problems: list[str] = []
    if update:
        _write(golden_path, walk)
        return problems
    if not golden_path.is_file():
        return [f"{case_dir.name} has no expected.walk.json"]
    expected = _read(golden_path)
    if expected != walk:
        problems.append(f"{case_dir.name} walk differs from expected.walk.json")
    waiver = case.get("waiver")
    if not waiver:
        return problems
    if waiver.get("kind") == "field":
        key = waiver.get("path")
        if key != "metadata.maturedBy":
            problems.append(
                f"{case_dir.name} field waiver only allows metadata.maturedBy"
            )
        elif has_metadata(walk, "maturedBy") != (waiver.get("python") == "present"):
            problems.append(
                f"{case_dir.name} Python maturedBy presence no longer matches its waiver"
            )
    if waiver.get("kind") == "diverges":
        diverged_path = case_dir / "expected.diverged.json"
        if not diverged_path.is_file():
            problems.append(
                f"{case_dir.name} diverges but has no expected.diverged.json"
            )
        elif _read(diverged_path) == walk:
            problems.append(
                f"{case_dir.name} TypeScript walk now matches Python; remove the waiver"
            )
    return problems


def feature_problems() -> list[str]:
    """Required features need an agreeing case. Waived features name an owner."""
    features = _read(_CORPUS / "features.json")
    problems: list[str] = []
    waived = features.get("waived") or []
    waived_ids = set()
    for entry in waived:
        feature = entry.get("feature")
        if not isinstance(feature, str) or not feature:
            problems.append("a waived feature is missing its name")
            continue
        waived_ids.add(feature)
        reason = entry.get("reason")
        issue = entry.get("issue")
        adr = entry.get("adr")
        if not isinstance(reason, str) or not reason.strip():
            problems.append(f"waived feature {feature} needs a reason")
        has_issue = isinstance(issue, int) and not isinstance(issue, bool)
        has_adr = isinstance(adr, str) and len(adr) == 4 and adr.isdigit()
        if not has_issue and not has_adr:
            problems.append(f"waived feature {feature} needs an issue or an ADR")
        case_name = entry.get("case")
        probe = entry.get("probe")
        rows = entry.get("rows")
        has_rows = (
            isinstance(rows, list)
            and len(rows) > 0
            and all(isinstance(row_id, str) and row_id.strip() for row_id in rows)
        )
        has_probe = isinstance(probe, str) and bool(probe.strip())
        if case_name is None and not has_probe and not has_rows:
            problems.append(
                f"waived feature {feature} needs a case, a probe, or numeric rows"
            )
        if isinstance(case_name, str):
            case_path = _CORPUS / "cases" / case_name / "case.json"
            if not case_path.is_file():
                problems.append(
                    f"waived feature {feature} names missing case {case_name}"
                )
            else:
                waiver = (_read(case_path)).get("waiver") or {}
                if has_issue and waiver.get("issue") != issue:
                    problems.append(
                        f"waived feature {feature} case {case_name} does not cite issue {issue}"
                    )
    agreeing: set[str] = set()
    if any(petrinet_nets()):
        agreeing.add("conformance-net")
    for case_dir in case_directories():
        case = _read(case_dir / "case.json")
        waiver = case.get("waiver") or {}
        if waiver.get("kind") == "diverges":
            continue
        for feature in case.get("features") or []:
            agreeing.add(feature)
    for feature in features.get("required") or []:
        if feature in waived_ids:
            problems.append(f"required feature {feature} is also waived")
        if feature not in agreeing:
            problems.append(f"required feature {feature} has no agreeing case")
    for case_dir in case_directories():
        waiver = (_read(case_dir / "case.json")).get("waiver")
        if not waiver:
            continue
        issue = waiver.get("issue")
        if not any(entry.get("issue") == issue for entry in waived):
            problems.append(
                f"{case_dir.name} waiver issue {issue} is not listed in features.json"
            )
    problems.extend(_numeric_waiver_problems(waived))
    return problems


def _numeric_waiver_problems(waived: list[Any]) -> list[str]:
    """Each remaining numeric difference names a table row, and each row is named."""
    table_path = _CORPUS.parent / "cel-numeric.json"
    if not table_path.is_file():
        return ["cel-numeric.json is missing"]
    document = _read(table_path)
    rows = document.get("rows") if isinstance(document, dict) else None
    if not isinstance(rows, list):
        return ["cel-numeric.json needs rows"]
    by_id: dict[str, Any] = {}
    typescript: set[str] = set()
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            return ["cel-numeric.json has a row without an id"]
        by_id[row["id"]] = row
        waive = row.get("waive") or {}
        if isinstance(waive, dict) and "typescript" in waive:
            typescript.add(row["id"])
    problems: list[str] = []
    named: list[str] = []
    for entry in waived:
        feature = entry.get("feature")
        rows_named = entry.get("rows")
        if not isinstance(rows_named, list):
            continue
        for row_id in rows_named:
            if not isinstance(row_id, str):
                continue
            named.append(row_id)
            row = by_id.get(row_id)
            if row is None:
                problems.append(
                    f"waived feature {feature} names missing numeric row {row_id}"
                )
                continue
            waive = row.get("waive") or {}
            if not (isinstance(waive, dict) and "typescript" in waive):
                problems.append(
                    f"waived feature {feature} row {row_id} no longer differs "
                    "in TypeScript; remove it"
                )
    if len(named) != len(set(named)):
        problems.append("a numeric row is named by more than one waived feature")
    missing = sorted(typescript - set(named))
    if missing:
        problems.append(
            "TypeScript numeric differences with no waived feature: "
            + ", ".join(missing)
        )
    return problems


def problems(update: bool = False) -> list[str]:
    found = corpus_walks(update)
    for case_dir in case_directories():
        found.extend(_case_problem(case_dir, update))
    if not update:
        found.extend(feature_problems())
    return found


def main() -> int:
    update = bool(os.environ.get("VELOCITRON_UPDATE_GOLDEN"))
    found = problems(update)
    if found:
        for problem in found:
            print(problem)
        print(f"{len(found)} engine conformance problem(s).")
        return 1
    print("Engine conformance walks match.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
