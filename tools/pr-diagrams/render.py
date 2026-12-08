#!/usr/bin/env python3
"""Compose a pull-request diagram from a short JSON spec and render it.

    python3 tools/pr-diagrams/render.py SPEC --svg OUT.svg --png OUT.png --check

Blue circle-plus is added, vermillion square-cross is removed, orange
triangle-arrow is changed. These are the Okabe-Ito blue, vermillion, and
orange. Arrows are placed only in the gap between boxes.

``--check`` is the geometric pass and prints ``check ok`` when the picture
is clear of overflow and overlap. It runs even when PNG rasterization has
to fall back from ``rsvg-convert`` to another local tool, or when no
rasterizer is installed.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from textfit import font, measure, wrap  # noqa: E402

INK = "#161616"
PAPER = "#ffffff"
BLUE = "#0072B2"
RED = "#D55E00"
ORANGE = "#E69F00"

MARKS = ("added", "removed", "changed")
MARK_COLOR = {"added": BLUE, "removed": RED, "changed": ORANGE}


class Item:
    def __init__(self, kind, x, y, w, h, name, parent=None):
        self.kind = kind
        self.x = x
        self.y = y
        self.w = w
        self.h = h
        self.name = name
        self.parent = parent

    def intersects(self, other, pad=0.5):
        return not (
            self.x + self.w <= other.x + pad
            or other.x + other.w <= self.x + pad
            or self.y + self.h <= other.y + pad
            or other.y + other.h <= self.y + pad
        )

    def inside(self, other, pad=2):
        return (
            self.x >= other.x - pad
            and self.y >= other.y - pad
            and self.x + self.w <= other.x + other.w + pad
            and self.y + self.h <= other.y + other.h + pad
        )


class Scene:
    def __init__(self, title):
        self.title = title
        self.parts = []
        self.items = []
        self.width = 960
        self.height = 320

    def add(self, svg):
        self.parts.append(svg)

    def item(self, kind, x, y, w, h, name, parent=None):
        self.items.append(Item(kind, x, y, w, h, name, parent))
        return self.items[-1]

    def text(
        self, x, y, text, size, parent, name, anchor="start", bold=False, fill=INK
    ):
        face = font(bold)
        width = measure(text, size, bold)
        if anchor == "middle":
            left = x - width / 2
        elif anchor == "end":
            left = x - width
        else:
            left = x
        top = y - face.ascent_px(size)
        height = face.ascent_px(size) + face.descent_px(size)
        self.item("text", left, top, width, height, name, parent)
        weight = ' font-weight="700"' if bold else ""
        self.add(
            f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}" '
            f'font-family="DejaVu Sans, sans-serif" font-size="{size}"{weight} '
            f'fill="{fill}">{_esc(text)}</text>'
        )

    def rect(self, x, y, w, h, stroke, name, parent=None, sw=3):
        self.item("box", x, y, w, h, name, parent)
        self.add(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="14" '
            f'fill="{PAPER}" stroke="{stroke}" stroke-width="{sw}"/>'
        )

    def plus(self, cx, cy, parent, name):
        radius = 13
        self.item(
            "symbol", cx - radius, cy - radius, radius * 2, radius * 2, name, parent
        )
        self.add(
            f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{radius}" fill="{BLUE}" '
            f'stroke="{INK}" stroke-width="2"/>'
            f'<path d="M{cx:.1f} {cy - 6:.1f} v12 M{cx - 6:.1f} {cy:.1f} h12" '
            f'stroke="{PAPER}" stroke-width="2.4"/>'
        )

    def cross(self, x, y, parent, name):
        size = 24
        self.item("symbol", x, y, size, size, name, parent)
        self.add(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{size}" height="{size}" fill="{RED}" '
            f'stroke="{INK}" stroke-width="2"/>'
            f'<path d="M{x + 6:.1f} {y + 6:.1f} l12 12 M{x + 18:.1f} {y + 6:.1f} l-12 12" '
            f'stroke="{PAPER}" stroke-width="2.4"/>'
        )

    def triangle(self, cx, cy, parent, name, scale=12):
        top = cy - scale
        left = cx - scale
        right = cx + scale
        bottom = cy + scale * 0.75
        self.item("symbol", left, top, right - left, bottom - top, name, parent)
        self.add(
            f'<path d="M{cx:.1f} {top:.1f} L{right:.1f} {bottom:.1f} L{left:.1f} {bottom:.1f} Z" '
            f'fill="{ORANGE}" stroke="{INK}" stroke-width="2"/>'
        )

    def arrow(self, x1, x2, y, color, name, parent):
        if x2 < x1:
            x1, x2 = x2, x1
        self.item("arrow", x1, y - 8, max(1, x2 - x1), 16, name, parent)
        self.add(
            f'<path d="M{x1:.1f} {y:.1f} H{x2 - 14:.1f}" fill="none" '
            f'stroke="{color}" stroke-width="3"/>'
            f'<path d="M{x2 - 16:.1f} {y - 7:.1f} l14 7 l-14 7" fill="none" '
            f'stroke="{color}" stroke-width="3"/>'
        )

    def mark(self, kind, x, y, parent, name):
        """Draw a symbol whose left-top is near (x, y). Returns the width it occupies."""
        if kind == "added":
            self.plus(x + 13, y + 13, parent, name)
            return 32
        if kind == "removed":
            self.cross(x, y + 1, parent, name)
            return 32
        if kind == "changed":
            self.triangle(x + 14, y + 14, parent, name, 12)
            return 32
        return 0

    def svg(self):
        body = "\n".join(self.parts)
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" '
            f'height="{self.height}" viewBox="0 0 {self.width} {self.height}" role="img">\n'
            f"<title>{_esc(self.title)}</title>\n"
            f'<rect width="{self.width}" height="{self.height}" fill="{PAPER}"/>\n'
            f'<rect x="2" y="2" width="{self.width - 4}" height="{self.height - 4}" '
            f'fill="none" stroke="{INK}" stroke-width="2"/>\n'
            f"{body}\n</svg>\n"
        )

    def problems(self):
        found = []
        canvas = Item("canvas", 0, 0, self.width, self.height, "canvas")
        texts = [item for item in self.items if item.kind == "text"]
        arrows = [item for item in self.items if item.kind == "arrow"]
        boxes = [item for item in self.items if item.kind == "box"]
        for text in texts:
            if not text.inside(canvas, pad=1):
                found.append(f"text overflows the canvas: {text.name}")
            if text.parent and not text.inside(text.parent, pad=1):
                found.append(f"text overflows its box: {text.name}")
        for index, left in enumerate(texts):
            for right in texts[index + 1 :]:
                if left.intersects(right):
                    found.append(f"text overlaps text: {left.name} / {right.name}")
        for arrow in arrows:
            for text in texts:
                if arrow.intersects(text):
                    found.append(f"arrow overlaps text: {arrow.name} / {text.name}")
            for box in boxes:
                # Panels and bands contain their arrows. Node boxes must not.
                if "panel" in box.name or box.name.startswith("band"):
                    continue
                if arrow.intersects(box):
                    found.append(f"arrow overlaps a box: {arrow.name} / {box.name}")
        for symbol in (item for item in self.items if item.kind == "symbol"):
            for text in texts:
                if symbol.intersects(text):
                    found.append(f"symbol overlaps text: {symbol.name} / {text.name}")
        return found


def _esc(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _mark(value, where):
    if value is None:
        return None
    if value not in MARKS:
        raise SystemExit(f"unknown mark {value!r} on {where}")
    return value


def _lines(text, max_width, size, bold=False):
    if not text:
        return []
    return wrap(text, max_width, size, bold)


def compose(spec):
    if "title" not in spec or not str(spec["title"]).strip():
        raise SystemExit("spec needs a title")
    layout = spec.get("layout", "flow")
    scene = Scene(spec["title"])
    if layout == "flow":
        _layout_flow(scene, spec)
    elif layout == "before_after":
        _layout_before_after(scene, spec)
    elif layout == "columns":
        _layout_columns(scene, spec, arrows=False)
    elif layout == "steps":
        _layout_columns(scene, spec, arrows=True)
    elif layout == "bands":
        _layout_bands(scene, spec)
    else:
        raise SystemExit(f"unknown layout {layout}")
    return scene


def _header(scene, width):
    scene.width = width
    scene.text(28, 42, scene.title, 24, None, "title", bold=True)
    # legend sits under the title and must not collide with it
    legend_y = 78
    scene.plus(28, legend_y, None, "legend-plus")
    scene.text(48, legend_y + 6, "added", 16, None, "legend-added")
    scene.cross(124, legend_y - 12, None, "legend-cross")
    scene.text(156, legend_y + 6, "removed", 16, None, "legend-removed")
    scene.triangle(292, legend_y, None, "legend-triangle", 11)
    scene.arrow(318, 360, legend_y, ORANGE, "legend-arrow", None)
    scene.text(372, legend_y + 6, "changed", 16, None, "legend-changed")
    return 112


def _flow_row(scene, nodes, x, y, parent):
    """Place nodes left to right. Returns (width, height)."""
    if not nodes:
        raise SystemExit("a flow needs at least one box")
    prepared = []
    for index, node in enumerate(nodes):
        title = node.get("text") or node.get("title") or ""
        sub = node.get("sub") or ""
        mark = _mark(node.get("mark"), title or f"node {index + 1}")
        text_width = 168
        title_lines = _lines(title, text_width, 22, bold=True) or [""]
        sub_lines = _lines(sub, text_width, 16) if sub else []
        widest = max(
            [measure(line, 22, True) for line in title_lines]
            + [measure(line, 16, False) for line in sub_lines]
            + [0]
        )
        width = 18 + (34 if mark else 0) + widest + 18
        width = max(width, 168)
        height = 22 + len(title_lines) * 30 + len(sub_lines) * 24 + 18
        height = max(height, 78)
        prepared.append((node, title_lines, sub_lines, width, height, mark))
    row_h = max(item[4] for item in prepared)
    cursor = x
    for index, (node, title_lines, sub_lines, width, height, mark) in enumerate(
        prepared
    ):
        top = y + (row_h - height) / 2
        color = MARK_COLOR.get(mark, INK)
        box = scene.rect(cursor, top, width, height, color, f"node-{index}", parent)
        mark_w = 0
        if mark:
            # Sit the symbol on the title line, not in the vertical middle of the box.
            mark_w = scene.mark(mark, cursor + 16, top + 14, box, f"mark-{index}")
        text_left = cursor + 16 + mark_w + 8
        baseline = top + 36
        for line_index, line in enumerate(title_lines):
            scene.text(
                text_left,
                baseline + line_index * 30,
                line,
                22,
                box,
                f"node-{index}-title-{line_index}",
                bold=True,
            )
        sub_base = baseline + len(title_lines) * 30
        for line_index, line in enumerate(sub_lines):
            scene.text(
                text_left,
                sub_base + line_index * 24,
                line,
                16,
                box,
                f"node-{index}-sub-{line_index}",
            )
        cursor += width
        if index < len(prepared) - 1:
            gap = 64
            scene.arrow(
                cursor + 10,
                cursor + gap - 10,
                y + row_h / 2,
                INK,
                f"flow-arrow-{index}",
                parent,
            )
            cursor += gap
    return cursor - x, row_h


def _notes(scene, notes, x, y, width, parent):
    cursor = y
    for index, note in enumerate(notes):
        lines = _lines(note, width, 18)
        for line_index, line in enumerate(lines):
            scene.text(x, cursor + 18, line, 18, parent, f"note-{index}-{line_index}")
            cursor += 28
        cursor += 6
    return cursor - y


def _layout_flow(scene, spec):
    content_x = 36
    # provisional width, then grow the canvas to the row
    header = _header(scene, 1100)
    row_w, row_h = _flow_row(scene, spec.get("nodes", []), content_x, header + 16, None)
    notes = spec.get("notes") or []
    note_h = 0
    width = max(880, content_x + row_w + 36)
    scene.width = width
    if notes:
        note_h = _notes(
            scene, notes, content_x, header + 16 + row_h + 28, width - 72, None
        )
    scene.height = header + 16 + row_h + (36 + note_h if notes else 28)
    scene.width = max(scene.width, measure(scene.title, 24, True) + 72, 880)


def _layout_before_after(scene, spec):
    header = _header(scene, 1100)
    before = spec.get("before") or {}
    after = spec.get("after") or {}
    y = header + 28
    scene.text(
        40, y, before.get("label", "Before"), 18, None, "before-label", bold=True
    )
    row_y = y + 18
    left_x = 40
    before_w, before_h = _flow_row(
        scene, before.get("flow", []), left_x + 16, row_y + 16, None
    )
    gap = 120
    after_x = left_x + 16 + before_w + gap
    after_w, after_h = _flow_row(
        scene, after.get("flow", []), after_x, row_y + 16, None
    )
    row_h = max(before_h, after_h)
    panel_h = row_h + 32
    before_panel = (left_x, row_y, before_w + 32, panel_h)
    after_panel = (after_x - 16, row_y, after_w + 32, panel_h)
    panels = (
        f'<rect x="{before_panel[0]:.1f}" y="{before_panel[1]:.1f}" '
        f'width="{before_panel[2]:.1f}" height="{before_panel[3]:.1f}" rx="14" '
        f'fill="{PAPER}" stroke="{INK}" stroke-width="2"/>\n'
        f'<rect x="{after_panel[0]:.1f}" y="{after_panel[1]:.1f}" '
        f'width="{after_panel[2]:.1f}" height="{after_panel[3]:.1f}" rx="14" '
        f'fill="{PAPER}" stroke="{ORANGE}" stroke-width="3"/>\n'
    )
    scene.parts.insert(0, panels)
    scene.item("box", *before_panel, "before-panel")
    scene.item("box", *after_panel, "after-panel")
    scene.text(
        after_panel[0],
        y,
        after.get("label", "After"),
        18,
        None,
        "after-label",
        bold=True,
    )
    # changed marker in the gap, above the arrow line, clear of both panels
    gap_left = before_panel[0] + before_panel[2]
    gap_right = after_panel[0]
    mid = (gap_left + gap_right) / 2
    arrow_y = row_y + 16 + row_h / 2
    scene.text(mid, arrow_y - 36, "changed", 16, None, "changed-label", anchor="middle")
    scene.triangle(mid, arrow_y - 22, None, "changed-triangle", 10)
    scene.arrow(gap_left + 14, gap_right - 14, arrow_y, ORANGE, "changed-arrow", None)
    notes = (
        (before.get("notes") or [])
        + (after.get("notes") or [])
        + (spec.get("notes") or [])
    )
    width = after_panel[0] + after_panel[2] + 36
    scene.width = max(960, width)
    note_h = 0
    if notes:
        note_h = _notes(scene, notes, 40, row_y + panel_h + 28, scene.width - 80, None)
    scene.height = row_y + panel_h + (28 + note_h if notes else 36)
    scene.width = max(scene.width, measure(scene.title, 24, True) + 72, 960)


def _layout_columns(scene, spec, arrows):
    entries = spec.get("columns") or spec.get("steps") or []
    if not entries:
        raise SystemExit("columns and steps need at least one card")
    header = _header(scene, 1100)
    count = len(entries)
    gap = 72 if arrows else 28
    outer = 36
    card_w = 280
    width = outer * 2 + count * card_w + (count - 1) * gap
    scene.width = max(880, width)
    card_w = (scene.width - outer * 2 - (count - 1) * gap) / count
    top = header + 16
    prepared = []
    text_w = card_w - 48
    for index, entry in enumerate(entries):
        title = entry.get("title") or entry.get("text") or ""
        mark = _mark(entry.get("mark"), title or f"card {index + 1}")
        lines = []
        for line in entry.get("lines") or []:
            lines.extend(_lines(line, text_w, 18))
        title_lines = _lines(title, text_w - (40 if mark else 0), 22, bold=True) or [""]
        body_h = 20 + len(title_lines) * 30 + 12 + len(lines) * 28 + 16
        prepared.append((entry, title_lines, lines, max(150, body_h), mark))
    card_h = max(item[3] for item in prepared)
    for index, (entry, title_lines, lines, _height, mark) in enumerate(prepared):
        x = outer + index * (card_w + gap)
        color = MARK_COLOR.get(mark, INK)
        box = scene.rect(x, top, card_w, card_h, color, f"card-{index}")
        if mark:
            scene.mark(mark, x + 16, top + 16, box, f"card-mark-{index}")
        title_x = x + (56 if mark else 20)
        scene.text(
            title_x,
            top + 36,
            title_lines[0],
            22,
            box,
            f"card-title-{index}",
            bold=True,
        )
        for extra, line in enumerate(title_lines[1:]):
            scene.text(
                x + 20,
                top + 66 + extra * 28,
                line,
                22,
                box,
                f"card-title-{index}-{extra}",
                bold=True,
            )
        body_y = top + 36 + len(title_lines) * 30 + 8
        for line_index, line in enumerate(lines):
            scene.text(
                x + 20,
                body_y + line_index * 28,
                line,
                18,
                box,
                f"card-line-{index}-{line_index}",
            )
        if arrows and index < count - 1:
            # A step arrow is structure, the same black as a flow's "then".
            scene.arrow(
                x + card_w + 12,
                x + card_w + gap - 12,
                top + card_h / 2,
                INK,
                f"step-arrow-{index}",
                None,
            )
    notes = spec.get("notes") or []
    note_h = 0
    if notes:
        note_h = _notes(
            scene, notes, outer, top + card_h + 28, scene.width - outer * 2, None
        )
    scene.height = top + card_h + (28 + note_h if notes else 32)
    scene.width = max(scene.width, measure(scene.title, 24, True) + 72, 880)


def _layout_bands(scene, spec):
    bands = spec.get("bands") or []
    if not bands:
        raise SystemExit("bands need at least one band")
    header = _header(scene, 980)
    scene.width = max(980, measure(scene.title, 24, True) + 72)
    y = header + 12
    text_w = scene.width - 36 * 2 - 64
    for index, band in enumerate(bands):
        title = band.get("title") or ""
        body = band.get("text") or ""
        mark = _mark(band.get("mark"), title or f"band {index + 1}")
        title_lines = _lines(title, text_w, 22, bold=True) or [""]
        body_lines = _lines(body, text_w, 18) if body else []
        height = 24 + len(title_lines) * 30 + len(body_lines) * 26 + 16
        color = MARK_COLOR.get(mark, INK)
        box = scene.rect(36, y, scene.width - 72, height, color, f"band-{index}")
        if mark:
            scene.mark(mark, 52, y + 16, box, f"band-mark-{index}")
        for line_index, line in enumerate(title_lines):
            scene.text(
                96,
                y + 36 + line_index * 30,
                line,
                22,
                box,
                f"band-title-{index}-{line_index}",
                bold=True,
            )
        body_base = y + 38 + len(title_lines) * 30
        for line_index, line in enumerate(body_lines):
            scene.text(
                96,
                body_base + line_index * 26,
                line,
                18,
                box,
                f"band-line-{index}-{line_index}",
            )
        y += height + 16
    scene.height = y + 20


def problems_of(scene):
    return scene.problems()


def _rasterizer_command(svg_path: Path, png_path: Path):
    if shutil.which("rsvg-convert"):
        return ["rsvg-convert", "-z", "2", "-o", str(png_path), str(svg_path)]
    if shutil.which("resvg"):
        return ["resvg", "--zoom", "2", str(svg_path), str(png_path)]
    for tool in ("magick", "convert"):
        if shutil.which(tool):
            return [
                tool,
                "-background",
                "white",
                "-density",
                "192",
                str(svg_path),
                str(png_path),
            ]
    if shutil.which("inkscape"):
        return [
            "inkscape",
            str(svg_path),
            "--export-type=png",
            f"--export-filename={png_path}",
            "--export-dpi=192",
        ]
    if shutil.which("cairosvg"):
        return ["cairosvg", str(svg_path), "-o", str(png_path), "-s", "2"]
    return None


def _cairosvg_png(svg_path: Path, png_path: Path) -> bool:
    try:
        import cairosvg
    except ImportError:
        return False
    cairosvg.svg2png(url=str(svg_path), write_to=str(png_path), scale=2.0)
    return True


def render_png(svg_path, png_path):
    """Rasterize ``svg_path``. ``rsvg-convert`` wins; other local tools follow."""
    svg_path = Path(svg_path)
    png_path = Path(png_path)
    errors = []
    command = _rasterizer_command(svg_path, png_path)
    if command is not None:
        try:
            subprocess.check_call(command)
            return
        except subprocess.CalledProcessError as error:
            errors.append(str(error))
    try:
        if _cairosvg_png(svg_path, png_path):
            return
    except Exception as error:
        errors.append(str(error))
    tried = "rsvg-convert, resvg, magick, convert, inkscape, and cairosvg"
    detail = f"; {errors[0]}" if errors else ""
    raise SystemExit(f"no SVG rasterizer found; tried {tried}{detail}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Render a pull-request diagram spec")
    parser.add_argument("spec", nargs="?", help="JSON spec path")
    parser.add_argument("--svg", help="where to write the SVG")
    parser.add_argument("--png", help="where to write the PNG")
    parser.add_argument(
        "--check", action="store_true", help="flag overflow and overlap"
    )
    parser.add_argument(
        "--self-test", action="store_true", help="run the kit's own checks"
    )
    args = parser.parse_args(argv)
    if args.self_test:
        return _self_test()
    if not args.spec:
        parser.error("a spec path is required")
    spec = json.loads(Path(args.spec).read_text())
    scene = compose(spec)
    svg = scene.svg()
    svg_path = Path(args.svg or "diagram.svg")
    svg_path.write_text(svg)
    failed = False
    if args.check:
        issues = scene.problems()
        if issues:
            print(f"{len(issues)} problem(s) in {args.spec}", flush=True)
            for issue in issues:
                print(f"  - {issue}", flush=True)
            failed = True
        else:
            print(f"check ok: {args.spec}", flush=True)
    if args.png:
        try:
            render_png(svg_path, args.png)
        except subprocess.CalledProcessError as error:
            print(f"png failed: {error}", file=sys.stderr)
            return 1
        except SystemExit as error:
            if error.code not in (0, None):
                message = error.code if isinstance(error.code, str) else "png failed"
                print(message, file=sys.stderr)
                return 1
    return 1 if failed else 0


def _self_test():
    sample = measure("W", 22) > measure("i", 22)
    wrapped = wrap("Move the pointer only after the new process is healthy", 160, 18)
    assert sample, "wide letters should measure wider than narrow ones"
    assert len(wrapped) >= 2, wrapped
    bad = Scene("overlap")
    bad.width, bad.height = 400, 200
    bad.text(20, 40, "one", 18, None, "a")
    bad.text(24, 42, "two", 18, None, "b")
    assert bad.problems(), "overlapping text should be flagged"
    pierced = Scene("pierced")
    pierced.width, pierced.height = 400, 200
    pierced.text(40, 80, "a sentence the arrow must not cross", 18, None, "sentence")
    pierced.arrow(30, 360, 80, INK, "through", None)
    assert any("arrow overlaps text" in issue for issue in pierced.problems()), (
        pierced.problems()
    )
    spec = json.loads((HERE / "specs" / "pr-7.json").read_text())
    scene = compose(spec)
    issues = scene.problems()
    if issues:
        print("pr-7 spec failed the geometric check")
        for issue in issues:
            print(f"  - {issue}")
        return 1
    print("self-test ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
