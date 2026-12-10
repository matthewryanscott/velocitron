"""A restarted Runtime continues firing and injection attempt counters.

The id text stays ``<net>/<transition>/<attempt>`` and
``<net>/@inject/<place>/<attempt>``. Counters move forward only when the
journal can list the records it already holds. A new ``JsonlJournal`` cannot:
``flush`` writes a fresh file and does not read it back.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from typing import cast

from velocitron_engine import (
    Arc,
    ConsumePattern,
    HandlerRegistry,
    InjectionRecord,
    Marking,
    Net,
    Place,
    ProduceTemplate,
    Timer,
    Token,
    Transition,
    TransitionHandlerInput,
    TransitionHandlerOutput,
)
from velocitron_journal import DurableJournal, JsonlJournal, open_database, replay_records
from velocitron_runtime import HandlerSpec, Runtime, RuntimeContext, TokenArrival


_FIRING_IDS = ["runtime/work/0", "runtime/work/1", "runtime/work/6"]
_INJECTION_IDS = [
    "runtime/@inject/inbox/0",
    "runtime/@inject/inbox/1",
    "runtime/@inject/inbox/2",
]
_HANDLER_ATTEMPTS = [0, 1, 6]
_CRASHED_FIRING = "runtime/work/5"


class _Cel:
    def compile(self, expr: str) -> str:
        return expr

    def eval(self, compiled: str, data: dict[str, Any]) -> Any:
        del compiled, data
        return False


class _FutureCel:
    """Maturity sits in the future so the timer loop waits instead of spinning."""

    def compile(self, expr: str) -> str:
        return expr

    def eval(self, compiled: str, data: dict[str, Any]) -> Any:
        if compiled == "later":
            return float(data["clock"]["now"]) + 1000.0
        return False


class _Clock:
    def now(self) -> float:
        return 10.0

    async def sleep_until(self, when: float) -> None:
        del when
        await asyncio.sleep(60)


class _BareJournal:
    """A journal with the engine hooks and no records reader."""

    def record_firing(self, record: dict[str, Any]) -> None:
        del record

    def record_deposit_violation(self, record: dict[str, Any]) -> None:
        del record

    def record_injection(self, record: dict[str, Any]) -> None:
        del record


class _Listing:
    def __init__(self, records: list[dict[str, Any]]) -> None:
        self.rows = records

    def record_firing(self, record: dict[str, Any]) -> None:
        self.rows.append(dict(record))

    def record_deposit_violation(self, record: dict[str, Any]) -> None:
        self.rows.append(dict(record))

    def record_injection(self, record: dict[str, Any]) -> None:
        self.rows.append(dict(record))

    def record_trace(self, record: dict[str, Any]) -> None:
        self.rows.append(dict(record))

    def record_runtime(self, record: dict[str, Any]) -> None:
        self.rows.append(dict(record))


class _MethodListing(_Listing):
    def records(self) -> list[dict[str, Any]]:
        return [dict(row) for row in self.rows]


class _PropertyListing(_Listing):
    @property
    def records(self) -> list[dict[str, Any]]:
        return [dict(row) for row in self.rows]


def _net() -> Net:
    return Net(
        name="runtime",
        places=[Place("inbox", ["job"]), Place("outbox", ["job"])],
        transitions=[Transition("work", handler="work", guard="once")],
        arcs=[
            Arc(
                from_place="inbox",
                to_transition="work",
                consume=ConsumePattern("job", None, "consume"),
            ),
            Arc(
                from_transition="work",
                to_place="outbox",
                produce=ProduceTemplate("job", "outbox"),
            ),
        ],
        initial_marking=Marking(),
    )


def _handlers(seen: list[int]) -> dict[str, HandlerSpec]:
    async def handler(
        inp: TransitionHandlerInput, ctx: RuntimeContext
    ) -> TransitionHandlerOutput:
        del ctx
        seen.append(inp["firingContext"]["attempt"])
        token = inp["inputTokens"]["inbox"][0]
        return {
            "status": "completed",
            "outputTokens": {"outbox": [Token("job", {**token.data, "done": True})]},
            "error": None,
            "metadata": {},
        }

    return {"work": HandlerSpec(handler, "main")}


def _guard(seen: list[int]):
    def guard(inp: TransitionHandlerInput) -> bool:
        seen.append(inp["firingContext"]["attempt"])
        return True

    return guard


def _runtime(
    journal: Any,
    handler_attempts: list[int],
    guard_attempts: list[int],
    *,
    marking: Marking | None = None,
    net: Net | None = None,
    cel: Any = None,
    clock: Any = None,
    handlers: dict[str, HandlerSpec] | None = None,
) -> Runtime:
    registry = HandlerRegistry()
    registry.register_guard("once", _guard(guard_attempts))
    return Runtime(
        net=net or _net(),
        handlers=handlers or _handlers(handler_attempts),
        lanes={"main": 1},
        journal=journal,
        registry=registry,
        marking=marking,
        cel_adapter=cel or _Cel(),
        clock=clock or "monotonic",
    )


def _trace(firing_id: str) -> dict[str, Any]:
    return {
        "event": "tokens_reserved",
        "netId": "runtime",
        "firingId": firing_id,
        "transition": "work",
        "handler": "work",
        "method": None,
        "at": "2026-01-01T00:00:00+00:00",
        "status": None,
        "result": None,
        "error": None,
    }


def _runtime_row(firing_id: str | None) -> dict[str, Any]:
    return {
        "event": "suppressed" if firing_id else "source_failed",
        "netId": "runtime",
        "firingId": firing_id,
        "source": None if firing_id else "feed",
        "detail": "late",
    }


def _firing_record_ids(records: list[dict[str, Any]] | tuple[dict[str, Any], ...]) -> list[str]:
    found: list[str] = []
    for record in records:
        if "event" in record or "injectionId" in record:
            continue
        firing_id = record.get("firingId")
        if isinstance(firing_id, str):
            found.append(firing_id)
    return found


def _injection_ids(records: list[dict[str, Any]] | tuple[dict[str, Any], ...]) -> list[str]:
    found: list[str] = []
    for record in records:
        injection_id = record.get("injectionId")
        if isinstance(injection_id, str):
            found.append(injection_id)
    return found


async def _fire_jobs(runtime: Runtime, jobs: list[int]) -> None:
    await runtime.start()
    for job in jobs:
        await runtime.inject(TokenArrival("inbox", Token("job", {"n": job})))
        await runtime.wait_idle()
    await runtime.stop()


def _assert_continued(
    records: list[dict[str, Any]] | tuple[dict[str, Any], ...],
    handler_attempts: list[int],
    guard_attempts: list[int],
    guard_before: int,
) -> None:
    assert _firing_record_ids(records) == _FIRING_IDS
    assert _injection_ids(records) == _INJECTION_IDS
    assert handler_attempts == _HANDLER_ATTEMPTS
    assert guard_before > 0
    assert max(guard_attempts[:guard_before]) == 1
    assert guard_attempts[guard_before:]
    assert set(guard_attempts[guard_before:]) == {6}
    crashed = [
        record["sequence"]
        for record in records
        if record.get("event") == "tokens_reserved" and record.get("firingId") == _CRASHED_FIRING
    ]
    continued = [
        record["sequence"]
        for record in records
        if record.get("firingId") == "runtime/work/6" and "event" not in record
    ]
    assert crashed and continued
    assert continued[0] > crashed[0]
    sequences = [record["sequence"] for record in records]
    assert sequences == list(range(len(sequences)))


def _mixed_rows() -> list[dict[str, Any]]:
    """Shapes the journals actually store, including a durable ``kind`` overlay."""
    return [
        {
            "firingId": "custom",
            "attempt": 4,
            "status": "completed",
            "transition": "work",
            "kind": "firing",
        },
        {
            "firingId": "runtime/work/1",
            "attempt": 1,
            "status": "failed",
            "transition": "work",
            "kind": "deposit_violation",
        },
        {"event": "tokens_reserved", "firingId": "runtime/work/2", "kind": "trace"},
        {
            "event": "suppressed",
            "firingId": "runtime/work/3",
            "kind": "runtime",
            "detail": "late",
        },
        {"event": "source_failed", "firingId": None, "kind": "runtime", "detail": "down"},
        {"injectionId": "runtime/@inject/inbox/2", "kind": "inject", "place": "inbox"},
        {
            "injectionId": "runtime/@inject/clock/0",
            "attempt": 0,
            "kind": "injection",
            "place": "clock",
        },
        {"name": "runtime", "places": [], "kind": "net_revision"},
    ]


def test_sqlite_restart_continues_firing_and_injection_ids(tmp_path: Path) -> None:
    """Two sessions on one sqlite file share no firing or injection id."""
    # given: a committed session, then a reserved firing that never settled
    net = _net()
    path = tmp_path / "events.db"
    handler_attempts: list[int] = []
    guard_attempts: list[int] = []
    first_connection = open_database(path)
    first_journal = DurableJournal(first_connection, "runtime")
    first = _runtime(first_journal, handler_attempts, guard_attempts)
    asyncio.run(_fire_jobs(first, [1, 2]))
    first_journal.record_trace(_trace(_CRASHED_FIRING))  # type: ignore[arg-type]
    guard_before = len(guard_attempts)
    first_connection.close()

    # when: a new Runtime is built on the reopened journal
    second_connection = open_database(path)
    second_journal = DurableJournal(second_connection, "runtime")
    marking = replay_records(net, second_journal.records())
    second = _runtime(
        second_journal, handler_attempts, guard_attempts, marking=marking
    )
    asyncio.run(_fire_jobs(second, [3]))

    # then: ids continue after the crashed attempt, and the guard sees that number
    _assert_continued(
        second_journal.records(), handler_attempts, guard_attempts, guard_before
    )
    second_connection.close()


def test_same_jsonl_journal_continues_ids() -> None:
    """Reusing one in-memory JsonlJournal continues both counters."""
    # given: one journal object that still holds its buffer, plus an unsettled firing
    net = _net()
    journal = JsonlJournal()
    handler_attempts: list[int] = []
    guard_attempts: list[int] = []
    first = _runtime(journal, handler_attempts, guard_attempts)
    asyncio.run(_fire_jobs(first, [1, 2]))
    journal.record_trace(_trace(_CRASHED_FIRING))  # type: ignore[arg-type]
    journal.record_runtime(_runtime_row("runtime/work/4"))  # type: ignore[arg-type]
    guard_before = len(guard_attempts)

    # when: a new Runtime reads that same object
    second = _runtime(
        journal,
        handler_attempts,
        guard_attempts,
        marking=replay_records(net, journal.records()),
    )
    asyncio.run(_fire_jobs(second, [3]))

    # then: the continued ids match the sqlite restart
    _assert_continued(journal.records(), handler_attempts, guard_attempts, guard_before)


def test_a_new_jsonl_journal_does_not_read_flushed_files(tmp_path: Path) -> None:
    """flush writes a new file and a new JsonlJournal does not load it.

    The new Runtime therefore starts at 0. That repeat is the journal's
    limit: nothing reads the file back. Reusing the same object is the
    case that continues.
    """
    # given: a flushed file that holds runtime/work/0
    prefix = tmp_path / "run"
    first = JsonlJournal(str(prefix))
    handler_attempts: list[int] = []
    asyncio.run(_fire_jobs(_runtime(first, handler_attempts, []), [1]))
    first.flush()
    written = list(tmp_path.glob("run-*.jsonl"))
    assert len(written) == 1
    assert "runtime/work/0" in written[0].read_text(encoding="utf-8")
    assert handler_attempts == [0]

    # when: a new JsonlJournal is built with the same prefix
    second = JsonlJournal(str(prefix))
    assert second.records() == ()
    second_attempts: list[int] = []
    asyncio.run(_fire_jobs(_runtime(second, second_attempts, []), [1]))

    # then: the new journal's own buffer starts at 0 and never loaded the file
    assert second.records() != ()
    assert _firing_record_ids(second.records()) == ["runtime/work/0"]
    assert _injection_ids(second.records()) == ["runtime/@inject/inbox/0"]
    assert second_attempts == [0]
    assert _firing_record_ids(first.records()) == ["runtime/work/0"]


def test_empty_and_unreadable_journals_start_at_zero(tmp_path: Path) -> None:
    """No journal, a journal without records, and an empty store all start at 0."""
    # given: the empty cases
    fresh = open_database(tmp_path / "events.db")
    durable = DurableJournal(fresh, "runtime")
    cases: list[tuple[Any, list[int]]] = [
        (None, []),
        (_BareJournal(), []),
        (JsonlJournal(), []),
        (durable, []),
    ]

    # when: each Runtime fires once
    for journal, seen in cases:
        asyncio.run(_fire_jobs(_runtime(journal, seen, []), [1]))

    # then: the handler saw attempt 0, and stored ids use that attempt
    assert [seen for _journal, seen in cases] == [[0], [0], [0], [0]]
    assert _firing_record_ids(cases[2][0].records()) == ["runtime/work/0"]
    assert _injection_ids(cases[2][0].records()) == ["runtime/@inject/inbox/0"]
    assert _firing_record_ids(durable.records()) == ["runtime/work/0"]
    assert _injection_ids(durable.records()) == ["runtime/@inject/inbox/0"]
    fresh.close()


def test_reopened_sqlite_trace_without_a_firing_record_stays_used(tmp_path: Path) -> None:
    """A tokens_reserved trace left by a crash counts after the file is reopened."""
    # given: a durable trace for attempt 3 and no firing record
    path = tmp_path / "events.db"
    first = open_database(path)
    DurableJournal(first, "runtime").record_trace(_trace("runtime/work/3"))  # type: ignore[arg-type]
    first.close()
    second_connection = open_database(path)
    journal = DurableJournal(second_connection, "runtime")
    assert journal.records()[0]["kind"] == "trace"
    assert "attempt" not in journal.records()[0]

    # when: a new Runtime fires on the reopened journal
    seen: list[int] = []
    asyncio.run(_fire_jobs(_runtime(journal, seen, []), [1]))

    # then: the next firing is attempt 4 and the injection counter is still 0
    assert seen == [4]
    assert _firing_record_ids(journal.records()) == ["runtime/work/4"]
    assert _injection_ids(journal.records()) == ["runtime/@inject/inbox/0"]
    second_connection.close()


def test_runtime_record_without_a_firing_record_counts() -> None:
    """A runtime row's firingId counts, and a null firingId does not."""
    # given: a suppressed firing at attempt 3 and an injection id with no attempt field
    journal = JsonlJournal()
    journal.record_runtime(_runtime_row("runtime/work/3"))  # type: ignore[arg-type]
    journal.record_runtime(_runtime_row(None))  # type: ignore[arg-type]
    journal.record_injection(
        cast(
            InjectionRecord,
            {
                "injectionId": "runtime/@inject/clock/2",
                "netId": "runtime",
                "place": "clock",
                "kind": "update",
                "tokens": [],
                "replaced": [],
                "timestamps": {"fired_at": "2026-01-01T00:00:00+00:00"},
            },
        )
    )
    seen: list[int] = []

    # when: the Runtime fires once
    asyncio.run(_fire_jobs(_runtime(journal, seen, []), [1]))

    # then: the two counters moved independently
    assert seen == [4]
    assert _firing_record_ids(journal.records()) == ["runtime/work/4"]
    assert _injection_ids(journal.records()) == [
        "runtime/@inject/clock/2",
        "runtime/@inject/inbox/3",
    ]


def test_mixed_record_shapes_seed_both_counters() -> None:
    """A method reader and a property reader use the same row rules."""
    # given: firing, deposit, trace, runtime, injection, and net-revision rows
    for journal in (_MethodListing(_mixed_rows()), _PropertyListing(_mixed_rows())):
        seen: list[int] = []
        guard_seen: list[int] = []

        # when: one firing is admitted
        asyncio.run(_fire_jobs(_runtime(journal, seen, guard_seen), [1]))

        # then: attempt 4 on a suffix-less id wins, and the injection suffix wins
        listed = journal.records() if isinstance(journal, _MethodListing) else journal.records
        assert seen == [5]
        assert guard_seen
        assert set(guard_seen) == {5}
        assert _firing_record_ids(listed)[-1] == "runtime/work/5"
        assert _injection_ids(listed)[-1] == "runtime/@inject/inbox/3"


def test_timer_clock_injection_continues_after_restart() -> None:
    """The clock token a timer bootstraps uses the injection counter."""
    # given: a timer whose maturity is still ahead of the clock
    net = Net(
        name="runtime",
        places=[Place("clock", ["tick"])],
        transitions=[
            Transition(
                "wait",
                handler="wait",
                timer=Timer(clock="clock", cel="hold", maturity="later"),
            )
        ],
        arcs=[],
        initial_marking=Marking(),
    )

    async def handler(
        inp: TransitionHandlerInput, ctx: RuntimeContext
    ) -> TransitionHandlerOutput:
        del inp, ctx
        raise AssertionError("timer transition fired")

    journal = JsonlJournal()
    clock = _Clock()

    async def once(marking: Marking | None) -> None:
        runtime = _runtime(
            journal,
            [],
            [],
            marking=marking,
            net=net,
            cel=_FutureCel(),
            clock=clock,
            handlers={"wait": HandlerSpec(handler, "main")},
        )
        await runtime.start()
        await runtime.stop()

    # when: two Runtimes each seed an empty clock place on the same journal
    asyncio.run(once(None))
    asyncio.run(once(Marking()))

    # then: the second bootstrap continues at attempt 1
    assert _injection_ids(journal.records()) == [
        "runtime/@inject/clock/0",
        "runtime/@inject/clock/1",
    ]
    assert _firing_record_ids(journal.records()) == []
