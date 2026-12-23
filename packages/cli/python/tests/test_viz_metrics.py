"""``velocitron-viz --metrics`` runs Graphviz or reads its JSON."""

from __future__ import annotations

import io
import json
import shutil
from pathlib import Path

import pytest

from velocitron_cli import viz_main

_LEAF = """
net sample "One step"

(src) -> [go] -> (dst)
[go] handler "go@sample"

view placed position (src) at {"x": 0, "y": 0}
view placed position [go] at {"x": 120, "y": 0}
view placed position (dst) at {"x": 240, "y": 0}
"""

# Two straight diagonals. Graphviz would draw this the same way.
_CROSSED = {
    "layout": "neato",
    "objects": [
        {"_gvid": 0, "name": "a", "pos": "0,0"},
        {"_gvid": 1, "name": "b", "pos": "2,2"},
        {"_gvid": 2, "name": "c", "pos": "0,2"},
        {"_gvid": 3, "name": "d", "pos": "2,0"},
    ],
    "edges": [
        {"tail": 0, "head": 1, "id": "arc:0", "pos": "e,2,2 0,0 0,0 2,2 2,2"},
        {"tail": 2, "head": 3, "id": "arc:1", "pos": "e,2,0 0,2 0,2 2,0 2,0"},
    ],
}

_COMPOSITION = (
    Path(__file__).resolve().parents[4]
    / "examples/capability-ladder/10-wired-pulse/wired_pulse.petrinet"
)


def test_metrics_reads_piped_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: Graphviz JSON on stdin, including the engine that wrote it
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(_CROSSED)))
    # when: the command measures it
    code = viz_main(["--metrics", "-"])
    # then: the crossing is named and the engine is the one in the JSON
    captured = capsys.readouterr()
    assert code == 0, captured.err
    report = json.loads(captured.out)
    assert report["crossings"] == 1
    assert report["engine"] == "neato"
    assert report["pairs"][0]["drawn"] == "a→b × c→d"
    assert "graphviz_version" in report
    if shutil.which("dot") is None:
        assert report["graphviz_version"] is None
    else:
        assert isinstance(report["graphviz_version"], str)


def test_metrics_rejects_text_that_is_not_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: stdin that is not Graphviz JSON
    monkeypatch.setattr("sys.stdin", io.StringIO("not json"))
    # when: the command tries to measure it
    code = viz_main(["--metrics", "-"])
    # then: it fails before printing a report
    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert (
        "velocitron-viz: error: layout metrics expected Graphviz JSON" in captured.err
    )


def test_a_rendered_net_stamps_arc_ids(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: a standalone net
    path = tmp_path / "sample.petrinet"
    path.write_text(_LEAF, encoding="utf-8")
    # when: the command renders DOT
    code = viz_main([str(path)])
    # then: each arc edge carries an id a later metrics pass can read
    captured = capsys.readouterr()
    assert code == 0, captured.err
    assert 'id="arc:0"' in captured.out
    assert 'id="arc:1"' in captured.out


def test_native_scene_and_svg(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "sample.petrinet"
    path.write_text(_LEAF, encoding="utf-8")
    svg = tmp_path / "sample.svg"
    options = [
        str(path),
        "--view",
        "placed",
        "--routing",
        "bezier",
        "--crossings",
        "hop",
        "--style",
        "inscriptions",
    ]

    assert viz_main([*options, "--format", "scene"]) == 0
    scene = json.loads(capsys.readouterr().out)
    assert scene["options"] == {
        "routing": "bezier",
        "crossings": "hop",
        "style": "inscriptions",
    }
    assert len(scene["places"]) == 2
    assert len(scene["arcs"]) == 2
    assert viz_main([*options, "--format", "svg", "-o", str(svg)]) == 0
    assert capsys.readouterr().out == ""
    assert "<svg" in svg.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("source", "routing"),
    [("shallow_crossing.json", "bezier"), ("read_heavy.json", "rounded-ortho")],
)
def test_auto_routing_in_scene_and_svg(
    source: str, routing: str, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: a net and its expected routing
    path = Path(__file__).resolve().parents[3] / "viz/fixtures/native" / source
    args = [str(path), "--format"]
    assert viz_main([*args, "svg", "--routing", routing]) == 0
    expected = capsys.readouterr().out
    for options in ((), ("--routing", "auto")):
        # when: the command selects routing for both native formats
        scene_code = viz_main([*args, "scene", *options])
        scene = capsys.readouterr()
        svg_code = viz_main([*args, "svg", *options])
        svg = capsys.readouterr()
        # then: the scene names the route and the SVG matches the explicit choice
        assert scene_code == 0, scene.err
        assert json.loads(scene.out)["options"]["routing"] == routing
        assert svg_code == 0, svg.err
        assert svg.out == expected

    # when: the caller forces the other style
    override = "rounded-ortho" if routing == "bezier" else "bezier"
    assert viz_main([*args, "scene", "--routing", override]) == 0
    # then: the explicit choice takes precedence
    assert json.loads(capsys.readouterr().out)["options"]["routing"] == override


def test_native_legend_and_font(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: a net with consume and produce arcs and an explicit empty marking
    path = tmp_path / "sample.petrinet"
    path.write_text(_LEAF, encoding="utf-8")
    args = [str(path), "--marking-json", "{}", "--legend", "--font", "Source Sans 3"]
    # when: both native formats use the same options
    assert viz_main([*args, "--format", "scene"]) == 0
    scene = json.loads(capsys.readouterr().out)
    assert viz_main([*args, "--format", "svg"]) == 0
    svg = capsys.readouterr().out
    # then: the legend describes this net and both formats use the selected font
    assert scene["options"]["fontFamily"] == "Source Sans 3"
    assert [item["kind"] for item in scene["legend"]["items"]] == [
        "place",
        "transition",
        "consume",
        "produce",
    ]
    assert 'font-family="Source Sans 3"' in svg
    assert ">Consume<" in svg


@pytest.mark.parametrize("output_format", ["scene", "svg"])
def test_native_legend_requires_a_source(
    output_format: str, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: no source document
    # when: the caller asks for a native legend
    with pytest.raises(SystemExit) as caught:
        viz_main(["--format", output_format, "--legend"])
    # then: the command does not fall back to the standalone DOT legend
    assert caught.value.code == 2
    assert "a source document is required" in capsys.readouterr().err


@pytest.mark.parametrize(
    "options", [["--routing", "auto"], ["--routing", "bezier"], ["--font", "serif"]]
)
def test_native_options_require_a_native_format(
    options: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    # given: the standalone DOT legend
    # when: the caller requests a native option
    with pytest.raises(SystemExit) as caught:
        viz_main(["--format", "dot", *options, "--legend"])
    # then: the command explains which formats support the option
    assert caught.value.code == 2
    assert "--format" in capsys.readouterr().err


def test_plain_copies_follow_the_selected_view_and_keep_arc_ids(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: the default view swaps which place has a local copy
    path = tmp_path / "sample.petrinet"
    path.write_text(
        _LEAF
        + """
decorate (src) copies
decorate (src) beside
decorate (dst) beside
view default fusion (src) single
view default fusion (dst) copies
view default position (src) at {"x": 3, "y": 4}
view default position (src)@[go] at {"x": 5, "y": 6}
view default position (dst)@[go] at {"x": 250, "y": 0}
""",
        encoding="utf-8",
    )

    def draw(*args: str) -> str:
        code = viz_main([str(path), *args])
        captured = capsys.readouterr()
        assert code == 0, captured.err
        return captured.out

    # when: the command selects the default, no view, another view or no copies
    default = draw()
    bare = draw("--no-view")
    placed = draw("--view", "placed")
    flat = draw("--no-fusion")
    # then: the default uses the place point for src and the copy point for dst
    assert '"src" -> "go"' in default and '"go" -> "dst@go"' in default
    assert 'pos="3,4!"' in default and 'pos="5,6!"' not in default
    assert 'pos="250,0!"' in default
    assert 'id="arc:0"' in default and 'id="arc:1"' in default
    # and: other views and no view use the decoration, not the default view
    for dot in (bare, placed):
        assert '"src@go" -> "go"' in dot and '"go" -> "dst"' in dot
        assert dot.count('class="copy"') == 1
    assert "cluster_beside" in bare and "cluster_beside" not in placed
    assert '"go" -> "dst"' in flat and '"src" -> "go"' in flat
    assert 'class="copy"' not in flat and 'pos="250,0!"' not in flat


def test_metrics_reports_a_missing_graphviz(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # given: Graphviz is not on PATH
    path = tmp_path / "sample.petrinet"
    path.write_text(_LEAF, encoding="utf-8")
    monkeypatch.setattr("velocitron_cli.viz.shutil.which", lambda _engine: None)
    # when: the command is asked to measure the net
    code = viz_main([str(path), "--metrics"])
    # then: the error names the missing engine
    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert "Graphviz is required for --metrics" in captured.err
    assert "'dot' was not found on PATH" in captured.err


def test_metrics_rejects_a_composition(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # given: a composition document
    # when: metrics is requested
    code = viz_main([str(_COMPOSITION), "--metrics"])
    # then: the command asks for a standalone net
    captured = capsys.readouterr()
    assert code == 1
    assert "--metrics applies to a standalone net" in captured.err


@pytest.mark.skipif(shutil.which("dot") is None, reason="Graphviz is not installed")
@pytest.mark.skipif(
    shutil.which("neato") is None, reason="Graphviz neato is not installed"
)
def test_metrics_runs_the_engine_named_in_the_dot(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # given: a net whose placed view pins positions, so the DOT names neato
    path = tmp_path / "sample.petrinet"
    path.write_text(_LEAF + "\nview placed fusion (src) copies\n", encoding="utf-8")
    # when: metrics runs with no view, then with the pinned view
    plain = viz_main([str(path), "--metrics"])
    plain_out = capsys.readouterr()
    viewed = viz_main([str(path), "--metrics", "--view", "placed"])
    viewed_out = capsys.readouterr()
    # then: each report names the engine that drew it
    assert plain == 0, plain_out.err
    assert viewed == 0, viewed_out.err
    plain_report = json.loads(plain_out.out)
    viewed_report = json.loads(viewed_out.out)
    assert plain_report["engine"] == "dot"
    assert viewed_report["engine"] == "neato"
    # and: the edge to a local copy still names its source arc
    assert {edge["id"] for edge in viewed_report["edge_length"]["longest"]} == {
        "arc:0",
        "arc:1",
    }
    assert isinstance(plain_report["crossings"], int)
    assert isinstance(viewed_report["crossings"], int)
    assert plain_report["graphviz_version"]
    for key in (
        "crossings",
        "pairs",
        "overlaps",
        "edge_node_overlaps",
        "edge_length",
        "bends",
        "graphviz_version",
        "engine",
    ):
        assert key in plain_report
