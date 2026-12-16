"""Per-place bounds for one lifecycle instance."""

from __future__ import annotations

from collections.abc import Callable

from velocitron_engine import Net

from .analysis import NetModel
from .firing import Firing
from .progress import Progress
from .pump import find_pump
from .report import Proof
from .soundness import Environment, Explorer


def boundedness_proof(
    net: Net,
    model: NetModel,
    *,
    environment: Environment,
    max_states: int,
    progress: Callable[[str], object] | None,
) -> tuple[Proof, Explorer]:
    explorer = Explorer(
        net,
        model,
        Firing(net, model),
        environment=environment,
        max_states=max_states,
        progress=Progress(net.name, max_states, progress) if progress else None,
        find_pump=find_pump,
    )
    explorer.explore()
    statement = "Each place has a finite bound on its token count."
    starts = environment.start_assumptions()
    if explorer.pump is not None:
        return Proof(
            "boundedness",
            "boundedness",
            "refuted",
            statement,
            findings=(explorer.pump,),
            assumptions=starts,
        ), explorer

    reason = explorer.reachability_limit()
    if explorer.stopped:
        cuts = ", ".join(f"[{name}]" for name in sorted(explorer.stopped))
        cut = f"a firing cap stopped {cuts}"
        reason = f"{reason}; {cut}" if reason else cut
    if reason:
        return Proof(
            "boundedness",
            "boundedness",
            "unknown",
            statement,
            reason=reason,
            assumptions=starts + environment.assumptions(),
        ), explorer

    bounds = dict.fromkeys(sorted(explorer.place_names), 0)
    for state in explorer.states:
        for place, tokens in state.marking.items():
            bounds[place] = max(bounds[place], len(tokens))
    return Proof(
        "boundedness",
        "boundedness",
        "proved",
        statement,
        details={"bounds": bounds},
        assumptions=starts,
    ), explorer
