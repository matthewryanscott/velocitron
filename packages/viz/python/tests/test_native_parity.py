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
    options = case["options"]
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
