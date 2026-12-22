import json
from itertools import combinations, pairwise
from pathlib import Path
from typing import Any

import pytest

from velocitron_viz import layout as layout_scene
from velocitron_viz.native.crossings import decorated_edges
from velocitron_viz.native.labels import detached_nodes
from velocitron_viz.native.measure import measure
from velocitron_viz.native.model import build_model
from velocitron_viz.native.placement import layout

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "native"


def _cases() -> list[tuple[str, str | None, str, str]]:
    # Crossing marks change the paint, not the routes that the scorer sees.
    cases: dict[tuple[str, str | None, str, str], None] = {}
    for case in json.loads((FIXTURES / "cases.json").read_text(encoding="utf-8")):
        options = case["options"]
        routing = options.get("routing", "rounded-ortho")
        key = (
            case["name"],
            options.get("view"),
            "ortho" if routing == "rounded-ortho" else routing,
            options.get("style", "minimal"),
        )
        cases[key] = None
    return list(cases)


@pytest.mark.parametrize("name,view,routing,style", _cases())
def test_native_geometry(name: str, view: str | None, routing: str, style: str) -> None:
    # given: the same resolved copies and authored positions as the drawing
    raw = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    model = build_model(raw, view)

    # when: route the arcs and place all labels
    graph = layout(model, "causal", routing, style)

    # then: the centerlines and each crossing treatment clear the labels and nodes
    for mode in ("gap", "hop"):
        decorated = measure({**graph, "edges": decorated_edges(graph, mode)})
        for field in ("overlaps", "edge_nodes", "labels", "label_nodes", "label_arcs"):
            assert decorated[field] == 0, (mode, field)
    metrics = measure(graph)
    assert graph["routing"] in ("ortho", "bezier")
    if name == "shallow_crossing":
        assert metrics["crossings"] == 1
    assert metrics["edges"] == len(model["edges"])
    assert metrics["correct"] == len(model["sides"])
    assert metrics["inferred_correct"] == len(model["inferred"])
    assert metrics["overlaps"] == 0
    assert metrics["edge_nodes"] == 0
    assert metrics["labels"] == 0
    assert metrics["label_nodes"] == 0
    assert metrics["label_arcs"] == 0
    assert metrics["arc_label_hits"] == 0
    assert not detached_nodes(graph)
    if name == "read_heavy":
        assert graph["nodes"]["operator"]["label"] == "operator"

    if name == "mirrored_lanes" and view == "detail":
        # Both places have a local copy at each take and post transition.
        assert metrics["correct"] == 8
        for transition in ("take_east", "post_east", "take_west", "post_west"):
            assert {
                side for _, owner, side in graph["sides"] if owner == transition
            } == {"left", "right"}
    if name == "clock_reads" and style == "inscriptions":
        for token in ("job", "permit"):
            assert any(edge["label"] == token for edge in graph["edges"])
            assert any(
                item["text"] == f"⟨{token}⟩"
                for node in graph["nodes"].values()
                for item in node.get("extras", ())
            )
    if name == "ladder_guarded_curation_choice":
        for transition in raw["transitions"]:
            assert any(
                item["kind"] == "guard" and item["text"] == f"[{transition['guard']}]"
                for item in graph["nodes"][transition["name"]]["extras"]
            )
    nodes = graph["nodes"]
    if style == "inscriptions":
        assert metrics["arc_labels"] == len(model["edges"])
        for node in nodes.values():
            if node["type"]:
                assert any(e["kind"] == "type" for e in node.get("extras", ()))
    if name == "ladder_cookie_vending":
        assert nodes["storage"]["y"] == nodes["signal"]["y"] > nodes["vend_packet"]["y"]
        if style == "callout":
            assert any(
                e["kind"] == "callout" and "×5" in e["text"] and "packet" in e["text"]
                for e in nodes["storage"]["extras"]
            )
    for edge in graph["edges"]:
        _check_ports(edge["commands"], nodes[edge["source"]]["kind"], graph["routing"])


def _check_ports(commands: list[Any], source: str, routing: str) -> None:
    if routing == "ortho":
        for previous, command in pairwise(commands):
            x, y = previous[-2:]
            u, v = command[-2:]
            assert command[0] == "C" or x == u or y == v
    else:
        if source == "transition":
            x, y = commands[0][-2:]
            u, v = commands[1][1:3]
        else:
            last = commands[-1]
            x, y = last[-2:]
            u, v = last[-4:-2] if last[0] == "C" else commands[-2][-2:]
        assert x == u or y == v


def _contains(outer: list[float], inner: list[float]) -> bool:
    x, y, w, h = outer
    a, b, u, v = inner
    return x <= a and y <= b and a + u <= x + w and b + v <= y + h


@pytest.mark.parametrize(
    "name,style",
    [
        ("decoration_copies", "minimal"),
        ("read_heavy", "minimal"),
        ("mirrored_lanes", "minimal"),
        ("inhibitor_gates", "inscriptions"),
        ("ladder_cookie_vending", "inscriptions"),
        ("ladder_cookie_vending", "callout"),
    ],
)
def test_legend_geometry(name: str, style: str) -> None:
    # given: the complete drawing without a legend
    raw = json.loads((FIXTURES / f"{name}.json").read_bytes())
    original = layout_scene(raw, style=style)

    # when: add a legend and change the font
    scene = layout_scene(raw, style=style, legend=True)
    custom = layout_scene(raw, style=style, legend=True, font_family="Georgia")

    # then: the font changes no geometry, and the legend clears the drawing
    assert custom == {**scene, "options": {**scene["options"], "fontFamily": "Georgia"}}
    for key in ("places", "transitions", "arcs"):
        assert scene[key] == original[key]
    assert "legend" in scene
    legend = scene["legend"]
    box = legend["box"]
    view = original["viewBox"]
    assert _contains(scene["viewBox"], view)
    assert _contains(scene["viewBox"], box)
    assert box[1] >= view[1] + view[3]

    # and: every glyph and text line fits without touching its neighbors
    footprints = []
    for item in legend["items"]:
        glyph, label = item["glyph"], item["label"]
        assert glyph[2:] == [24, 16]
        width = label["width"]
        text: list[float] = [label["x"] - width / 2, label["y"] - 10, width, 13]
        assert _contains(box, glyph)
        assert _contains(box, text)
        footprints.extend((glyph, text))
    for (x, y, w, h), (a, b, u, v) in combinations(footprints, 2):
        assert x + w < a or a + u < x or y + h < b or b + v < y
