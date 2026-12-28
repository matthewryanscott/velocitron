import html
import json
from hashlib import sha256
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pytest
from jsonschema import Draft202012Validator

from velocitron_viz import (
    Marking,
    Token,
    layout,
    net_to_svg,
    render_svg,
    scene_json,
    with_marking,
)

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
    if options.get("routing", "auto") == "auto":
        assert scene["options"]["routing"] == case["resolvedRouting"]
        explicit = {**options, "routing": case["resolvedRouting"]}
        assert scene == layout(raw, **explicit)
        assert net_to_svg(raw, **explicit) == svg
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
        assert "textLength" not in line.attrib
        assert "lengthAdjust" not in line.attrib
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
            if item["kind"] == "count":
                assert group.findtext("{*}g/{*}text") == "×n"
            assert label["width"] > 0
            assert float(line.attrib["x"]) == label["x"]
            assert float(line.attrib["y"]) == label["y"]
        if case["name"] == "ladder_cookie_vending":
            storage = drawing.find("./*[@data-name='storage']")
            assert storage is not None
            assert storage.findtext("{*}g/{*}text") == "×5"
    else:
        assert "legend" not in scene
        assert legend is None
    if case["name"] in ("shallow_crossing", "k33_nonplanar"):
        mode = options.get("crossings", "gap")
        assert any(a["gaps"] for a in scene["arcs"]) == (mode != "plain")
        assert any(a["bridges"] for a in scene["arcs"]) == (mode == "hop")
        if scene["options"]["routing"] == "bezier" and mode == "gap":
            groups = drawing.findall("./*[@class='arc']")
            assert any(c[0] == "C" for a in scene["arcs"] for c in a["commands"])
            for group, arc in zip(groups, scene["arcs"], strict=True):
                if not arc["gaps"]:
                    continue
                mask = group.find("{*}mask")
                path = group.find("{*}path")
                assert mask is not None and path is not None
                assert path.get("mask") == f"url(#{mask.attrib['id']})"
                cuts = mask.findall("./*[@fill='black']")
                assert len(cuts) == len(arc["gaps"])
                for cut, gap in zip(cuts, arc["gaps"], strict=True):
                    keys = ("x", "y", "width", "height")
                    assert [float(cut.attrib[k]) for k in keys] == gap
    for other in (repeat, reordered):
        assert scene_json(other) == text
        assert render_svg(other) == svg
    assert render_svg(json.loads(text)) == svg
    assert net_to_svg(raw, **options) == svg
    assert raw == json.loads(source)


@pytest.mark.parametrize("mode", ["read", "inhibit"])
def test_auto_counts_non_consuming_return_arcs(mode: str) -> None:
    # given: a three-rank choice with a return arc from one output to the other branch
    raw = json.loads((FIXTURES / "ladder_guarded_curation_choice.json").read_bytes())
    raw["arcs"].append(
        {
            "from": {"place": "speak_request"},
            "to": {"transition": "speak_gate_skip"},
            "consume": {"type": "speak_req", "mode": mode},
        }
    )

    # when: select routing for the whole net
    scene = layout(raw, routing="auto")

    # then: the return arc rules out curves even though it consumes no tokens
    assert scene["options"]["routing"] == "rounded-ortho"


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
    assert scene == layout(raw, routing="auto") == layout(raw, routing="bezier")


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


def test_compact_text_keeps_glyph_proportions() -> None:
    # given: a compact name and a count wider than the place interior
    scene = layout(json.loads((FIXTURES / "shallow_crossing.json").read_bytes()))
    place = scene["places"][0]
    place["label"]["lines"][0].update(text="gate", width=21.2)
    place["tokens"] = 1234

    # when: render the scene without measuring an installed font
    root = ElementTree.fromstring(render_svg(scene))

    # then: both labels use smaller fonts without scaling individual glyphs
    lines = {
        line.text: line.attrib for line in root.iter("{http://www.w3.org/2000/svg}text")
    }
    assert lines["gate"]["font-size"] == "8.8"
    assert lines["×1234"]["font-size"] == "7.3"
    for text in ("gate", "×1234"):
        assert "textLength" not in lines[text]
        assert "lengthAdjust" not in lines[text]


def test_live_marking_preserves_scene() -> None:
    # given: a callout on the fusion copy and two plain copies of seed
    raw = json.loads((FIXTURES / "decoration_copies.json").read_bytes())
    long_type = "x" * 1000
    power = next(p for p in raw["places"] if p["name"] == "power")
    power["accepts"].extend([long_type, "job\u0085"])
    raw["initialMarking"] = {"power": [{"type": "flag", "data": {}}]}
    scene = layout(raw, style="callout", legend=True)
    original = scene_json(scene)
    base = render_svg(scene)
    assert sum(p["detail"]["name"] == "seed" for p in scene["places"]) == 2
    assert "• ×1 flag" in base

    # when: a new type does not fit or ends in a Unicode space
    def frame(kind: str) -> str:
        return render_svg(scene, marking={"power": [{"type": kind, "data": {}}]})

    # then: keep the count readable and preserve the exact type in metadata
    assert "• ×1</text>" in frame(long_type)
    assert long_type in frame(long_type)
    assert "• ×1 job\u0085</text>" in frame("job\u0085")

    previous = scene
    for count in (0, 1, 3, 4, 10, 0):
        marking = {
            name: [{"type": kind, "data": {"i": i}} for i in range(count)]
            for name, kind in (("seed", "job"), ("power", "flag"))
            if count
        }

        # when: apply a complete marking to the previous frame
        before = scene_json(previous)
        updated = with_marking(previous, marking)

        # then: only token details, symbols and callout text can differ
        expected = json.loads(original)
        for place in expected["places"]:
            tokens = marking.get(place["detail"]["name"], [])
            place["detail"]["initialMarking"] = tokens
            place["tokens"] = len(tokens)
            for tag in place["tags"]:
                if tag["kind"] == "callout":
                    tag["lines"][0]["text"] = f"• ×{count} flag" if count else "• ×0"
        assert updated == expected
        assert scene_json(updated) == scene_json(with_marking(scene, marking))
        SCHEMA.validate(updated)
        assert render_svg(updated) == render_svg(scene, marking=marking)
        assert scene_json(previous) == before
        previous = updated
        assert scene_json(scene) == original
        assert render_svg(scene) == base


def test_live_marking_keeps_cycle_coordinates() -> None:
    # given: a cycle whose ranking starts at the marked place
    raw = json.loads((FIXTURES / "nested_retries.json").read_bytes())
    scene = layout(raw)
    base = render_svg(scene)
    current = Marking({"routed": [Token("token", {})]})

    # when: move the token from ready to routed
    updated = with_marking(json.loads(scene_json(scene)), current)
    svg = render_svg(updated)

    # then: remove only the token dot and place metadata before comparing geometry
    def geometry(frame: str) -> bytes:
        root = ElementTree.fromstring(frame)
        for place in root.findall(".//{*}g[@class='place']"):
            del place.attrib["data-detail"]
            group = place.find("{*}g")
            assert group is not None
            for dot in group.findall("{*}circle[@r='3']"):
                group.remove(dot)
        return ElementTree.tostring(root)

    assert updated["arcs"] == scene["arcs"]
    assert updated["transitions"] == scene["transitions"]
    assert updated["viewBox"] == scene["viewBox"]
    assert [p["detail"]["name"] for p in updated["places"] if p["tokens"]] == ["routed"]
    assert svg != base
    assert geometry(svg) == geometry(base)
    assert svg == render_svg(scene, marking={"routed": raw["initialMarking"]["ready"]})
