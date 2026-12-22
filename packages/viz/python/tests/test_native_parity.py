import html
import json
from hashlib import sha256
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pytest
from jsonschema import Draft202012Validator

from velocitron_viz import layout, net_to_svg, render_svg, scene_json

FIXTURES = Path(__file__).parents[2] / "fixtures" / "native"
SCHEMA = Draft202012Validator(
    json.loads((FIXTURES.parents[1] / "layout-scene.schema.json").read_bytes())
)
CASES: list[dict[str, Any]] = json.loads((FIXTURES / "cases.json").read_bytes())
LEGEND_LABELS = {
    "place": "Place",
    "transition": "Transition",
    "consume": "Consume",
    "produce": "Produce",
    "read": "Read",
    "inhibit": "Inhibitor",
    "copy": "Plain copy",
    "fusion": "Fusion copy",
    "token": "Token",
    "count": "Token count",
}


def _options(case: dict[str, Any]) -> dict[str, Any]:
    options = case["options"].copy()
    if "fontFamily" in options:
        options["font_family"] = options.pop("fontFamily")
    return options


def _reverse_declarations(raw: dict[str, Any]) -> None:
    for key in ("places", "transitions", "arcs"):
        raw[key].reverse()
    metadata = raw.get("annotations", {}).get("petrinet.dsl/v1", {})
    for handle in metadata.get("arcHandles", {}).values():
        handle["index"] = len(raw["arcs"]) - 1 - handle["index"]


@pytest.mark.parametrize(
    "case", CASES, ids=[f"{c['name']} {c['options']}" for c in CASES]
)
def test_native_parity(case: dict[str, Any]) -> None:
    # given: the same net and options as the Node and Deno tests
    source = (FIXTURES / f"{case['name']}.json").read_bytes()
    raw = json.loads(source)
    options = _options(case)
    reversed_net = json.loads(source)
    _reverse_declarations(reversed_net)

    # when: draw twice, then draw with the declarations in reverse order
    scene = layout(raw, **options)
    text = scene_json(scene)
    svg = render_svg(scene)
    repeat = layout(raw, **options)
    reordered = layout(reversed_net, **options)

    # then: both UTF-8 outputs match the shared digests byte for byte
    assert sha256(text.encode()).hexdigest() == case["sceneSha256"]
    assert sha256(svg.encode()).hexdigest() == case["svgSha256"]
    SCHEMA.validate(scene)
    places = {n["id"] for n in scene["places"]}
    bars = {n["id"] for n in scene["transitions"]}
    assert places.isdisjoint(bars)
    for arc in scene["arcs"]:
        start, target = arc["source"], arc["target"]
        assert (start in places and target in bars) or (
            start in bars and target in places
        )
    for bar in scene["transitions"]:
        for port in bar["ports"]:
            arc = scene["arcs"][port["arc"]]
            assert bar["id"] in (arc["source"], arc["target"])
            endpoint = 0 if arc["source"] == bar["id"] else -1
            assert arc["commands"][endpoint][-2:] == port["point"]
    root = ElementTree.fromstring(svg)
    assert root.tag == "{http://www.w3.org/2000/svg}svg"
    assert len(root.findall(".//*[@class='arc']")) == len(raw["arcs"])
    family = options.get("font_family", "Menlo,Consolas,monospace")
    assert ("fontFamily" in scene["options"]) == ("font_family" in options)
    assert scene["options"].get("fontFamily") == options.get("font_family")
    assert f'font-family="{html.escape(family)}"' in svg
    drawing = root.find("{*}g")
    assert drawing is not None and drawing.get("font-family") == family
    for line in drawing.iter("{http://www.w3.org/2000/svg}text"):
        assert float(line.attrib["textLength"]) > 0
        assert line.get("lengthAdjust") == "spacingAndGlyphs"
    legend = drawing.find("./*[@class='legend']")
    if options.get("legend"):
        assert "legend" in scene
        items = scene["legend"]["items"]
        assert [item["kind"] for item in items] == case["legendKinds"]
        labels = LEGEND_LABELS
        if options.get("view") == "overview":
            labels = {**labels, "fusion": "Fusion place"}
        assert legend is not None
        groups = legend.findall("./*[@data-kind]")
        assert [group.get("data-kind") for group in groups] == case["legendKinds"]
        for group, item in zip(groups, items, strict=True):
            label = item["label"]
            line = group.find("{*}text")
            assert line is not None
            assert line.text == label["text"] == labels[item["kind"]]
            assert float(line.attrib["textLength"]) == label["width"]
            assert float(line.attrib["x"]) == label["x"]
            assert float(line.attrib["y"]) == label["y"]
    else:
        assert "legend" not in scene
        assert legend is None
    if case["name"] == "k33_nonplanar":
        mode = options.get("crossings", "gap")
        assert any(a["gaps"] for a in scene["arcs"]) == (mode != "plain")
        assert any(a["bridges"] for a in scene["arcs"]) == (mode == "hop")
    for other in (repeat, reordered):
        assert scene_json(other) == text
        assert render_svg(other) == svg
    assert render_svg(json.loads(text)) == svg
    assert net_to_svg(raw, **options) == svg
    assert raw == json.loads(source)


def test_empty_net_has_no_legend() -> None:
    # given: no symbols to explain
    raw = {"name": "empty", "places": [], "transitions": [], "arcs": []}

    # when: request a legend
    scene = layout(raw, legend=True)

    # then: the scene needs no extra space or markup
    assert "legend" not in scene
    assert scene == layout(raw)
    assert render_svg(scene) == net_to_svg(raw)
    SCHEMA.validate(scene)


def test_scene_schema_rejects_invalid_legend_and_font() -> None:
    # given: a scene with one legend item
    raw = {
        "name": "single",
        "places": [{"name": "ready", "accepts": ["token"]}],
        "transitions": [],
        "arcs": [],
    }
    scene = json.loads(scene_json(layout(raw, legend=True)))
    legend = scene["legend"]
    (item,) = legend["items"]

    # when: the scene contains an unknown symbol or a non-string font
    bad_item = {**item, "kind": "unknown"}
    bad_glyph = {**item, "glyph": [0, 0, 8, 8]}
    bad_font = {**scene["options"], "fontFamily": ["Georgia"]}

    # then: only the original scene satisfies the schema
    SCHEMA.validate(scene)
    assert not SCHEMA.is_valid({**scene, "legend": {**legend, "items": [bad_item]}})
    assert not SCHEMA.is_valid({**scene, "legend": {**legend, "items": [bad_glyph]}})
    assert not SCHEMA.is_valid({**scene, "options": bad_font})
