from velocitron_viz import (
    Arc,
    ConsumePattern,
    Decoration,
    Decorations,
    Net,
    Place,
    ProduceTemplate,
    Transition,
    net_to_dot,
)


def _read(place: str, transition: str) -> Arc:
    return Arc(
        from_place=place,
        to_transition=transition,
        consume=ConsumePattern("job", None, "read"),
    )


def test_copy_avoids_authored_place_and_transition_names() -> None:
    # given: a place and a transition already use the first two candidate IDs
    net = Net(
        name="loop",
        places=[Place("P", ["job"]), Place("P@T", ["job"])],
        transitions=[Transition("T"), Transition("copy_1")],
        arcs=[
            _read("P", "T"),
            Arc(from_transition="T", to_place="P", produce=ProduceTemplate("job", "P")),
            _read("P@T", "copy_1"),
        ],
    )
    decorations = Decorations(nodes={"place:P": Decoration(copies=True, beside=True)})
    # when: T reads and writes the same local copy
    dot = net_to_dot(net, decorations=decorations)
    # then: the copy has its own node, arcs and rank beside T
    assert '"copy_2" [shape=ellipse' in dot
    assert '"copy_2" -> "T"' in dot and '"T" -> "copy_2"' in dot
    assert 'rank=same; "copy_2"; "T";' in dot
    assert '"P@T" -> "copy_1"' in dot


def test_shared_copy_stays_distinct_from_a_local_copy_with_the_same_id() -> None:
    # given: A and B share P, but the transition named A+B has its own copy
    net = Net(
        name="choice",
        places=[Place("P", ["job"]), Place("start", ["job"])],
        transitions=[Transition(name) for name in ("A", "B", "A+B", "P@A+B")],
        arcs=[
            _read("start", "A"),
            _read("start", "B"),
            *(_read("P", t) for t in ("A", "B", "A+B")),
        ],
    )
    decorations = Decorations(nodes={"place:P": Decoration(copies=True, beside=True)})
    # when: a transition already uses the ID both copies would get
    dot = net_to_dot(net, decorations=decorations)
    # then: only the two siblings share a node
    assert 'rank=same; "A"; "copy_1"; "B";' in dot
    assert '"copy_1" -> "A"' in dot and '"copy_1" -> "B"' in dot
    assert 'rank=same; "copy_2"; "A+B";' in dot
    assert '"copy_2" -> "A+B"' in dot


def test_at_signs_in_names_do_not_merge_two_local_copies() -> None:
    # given: two different place and transition pairs spell P@A@B
    net = Net(
        name="local",
        places=[Place(name, ["job"]) for name in ("P", "P@A")],
        transitions=[Transition("A@B"), Transition("B")],
        arcs=[_read("P@A", "B"), _read("P", "A@B")],
    )
    # when: both places use local copies
    dot = net_to_dot(net, fusion_modes={"P": "copies", "P@A": "copies"})
    # then: each transition reads its own place
    assert '"P@A@B" -> "A@B"' in dot
    assert '"copy_1" -> "B"' in dot
