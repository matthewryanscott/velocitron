"""Draw a layout scene without a font probe or an external renderer."""

import html
import re
from collections.abc import Mapping, Sequence
from math import floor
from typing import Any

from ..schema import Marking, Token
from .scene import LayoutScene, Record, layout
from .util import canonical

INK = "#203650"
TEAL = "#007666"
ARCS = {
    "consume": (INK, ""),
    "produce": (TEAL, ""),
    "read": ("#245dcc", ' stroke-dasharray="5 3"'),
    "inhibit": ("#bd304c", ' stroke-dasharray="2 3"'),
}


def escape(text: str) -> str:
    return html.escape(
        re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "\ufffd", text)
    )


def _numbers(values: list[Any]) -> str:
    return " ".join(canonical(v) for v in values)


def _rect(box: list[float]) -> str:
    x, y, w, h = map(canonical, box)
    return f'x="{x}" y="{y}" width="{w}" height="{h}"'


def _path(commands: list[list[Any]]) -> str:
    return " ".join(op + _numbers(coords) for op, *coords in commands)


def _font_size(text: str, width: float, size: int = 10) -> str:
    # Layout reserves 0.6 em per character. Reduce compact lines in tenths of a point.
    if not text or width >= 6 * size * len(text) / 10:
        return ""
    fitted = floor(width * 100 / (6 * len(text))) / 10
    return f' font-size="{canonical(fitted)}"'


def _text(line: Record, size: int = 10) -> str:
    fit = _font_size(line["text"], line["width"], size)
    return (
        f'<text x="{canonical(line["x"])}" y="{canonical(line["y"])}"{fit}>'
        f"{escape(line['text'])}</text>"
    )


def _label(out: list[str], label: Record, color: str) -> None:
    kind = label["kind"]
    weight = ' font-size="11" font-weight="600"' if kind == "name" else ""
    out.append(f'<g class="{kind}" fill="{color}"{weight}>')
    if kind == "callout":
        start, end = label["leader"]
        out.append(f'<path d="M{_numbers(start)} L{_numbers(end)}" stroke="#559a8e"/>')
        out.append(
            f'<rect {_rect(label["box"])} rx="6" fill="#eaf8f5" stroke="#70ada1"/>'
        )
    for line in label["lines"]:
        out.append(_text(line, 11 if kind == "name" else 10))
    out.append("</g>")


def _place_style(copy: bool, fusion: bool) -> str:
    stroke = "#66717f" if copy or fusion else INK
    dash = ' stroke-dasharray="5 3"' if fusion else ""
    return f'stroke="{stroke}"{dash} stroke-width="1.5" fill="white"'


def _glyph(kind: str) -> str:
    if kind in ("place", "copy", "fusion"):
        style = _place_style(kind == "copy", kind == "fusion")
        return f'<circle cx="12" cy="8" r="6.5" {style}/>'
    if kind == "transition":
        return f'<rect x="9" y="1" width="6" height="14" fill="{INK}"/>'
    if kind == "token":
        return f'<circle cx="12" cy="8" r="3" fill="{TEAL}"/>'
    if kind == "count":
        return f'<text x="12" y="12" fill="{TEAL}">×n</text>'
    color, dash = ARCS[kind]
    shaft = f'<path d="M1 8 H17" stroke="{color}"{dash} stroke-width="1.6"/>'
    if kind == "inhibit":
        return (
            shaft
            + f'<circle cx="19" cy="8" r="3.5" fill="white" stroke="{color}" stroke-width="1.6"/>'
        )
    return shaft + f'<polygon points="23 8 14 4 16 8 14 12" fill="{color}"/>'


type _Marking = Marking | Mapping[str, Sequence[Record]]


def _marked_place(place: Record, marking: _Marking) -> Record:
    name = place["detail"]["name"]
    tokens: list[Record] = [
        {"type": token.type, "data": token.data} if isinstance(token, Token) else token
        for token in marking.get(name, ())
    ]
    detail = {**place["detail"], "initialMarking": tokens}
    tags: list[Record] = []
    for tag in place["tags"]:
        if tag["kind"] == "callout":
            types = sorted({token["type"] for token in tokens})
            line = tag["lines"][0]
            count = f"• ×{len(tokens)}"
            full = f"{count} {' | '.join(types)}" if types else count
            # Keep the count if the type list would need less than six-point text.
            text = full if 3.6 * len(full) <= line["width"] else count
            tag = {**tag, "lines": [{**line, "text": text}]}
        tags.append(tag)
    return {**place, "detail": detail, "tokens": len(tokens), "tags": tags}


def render_svg(scene: LayoutScene, *, marking: _Marking | None = None) -> str:
    """Paint a complete marking without changing the scene geometry or legend."""
    view = scene["viewBox"]
    family = scene["options"].get("fontFamily", "Menlo,Consolas,monospace")
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{canonical(view[2])}pt" height="{canonical(view[3])}pt" viewBox="{_numbers(view)}" role="img">',
        f"<title>{escape(scene['name'])}</title>",
        "<desc>Circles are places. Bars are transitions. Dark arrows consume, green arrows produce, dashed blue arrows read and red circles inhibit.</desc>",
        f'<rect {_rect(view)} fill="white"/>',
        f'<g font-family="{escape(family)}" font-size="10" text-anchor="middle">',
    ]
    for i, arc in enumerate(scene["arcs"]):
        kind = arc["kind"]
        color, dash = ARCS[kind]
        source, target = escape(arc["source"]), escape(arc["target"])
        out.append(
            f'<g class="arc" data-kind="{kind}" data-source="{source}" data-target="{target}" data-detail="{escape(canonical(arc["detail"]))}">'
        )
        out.append(
            f"<title>{source} → {target} ({kind}): {escape(arc['inscription'])}</title>"
        )
        mask = ""
        if arc["gaps"]:
            out.append(
                f'<mask id="under-{i}" maskUnits="userSpaceOnUse" {_rect(view)}><rect {_rect(view)} fill="white"/>'
            )
            out.extend(f'<rect {_rect(b)} fill="black"/>' for b in arc["gaps"])
            out.append("</mask>")
            mask = f' mask="url(#under-{i})"'
        out.append(
            f'<path d="{_path(arc["commands"])}" fill="none" stroke="{color}"{dash}{mask} stroke-linejoin="round" stroke-width="1.6"/>'
        )
        if dash and arc["bridges"]:
            out.append(
                f'<path d="{_path(arc["bridges"])}" fill="none" stroke="{color}" stroke-width="1.6"/>'
            )
        arrow = arc["arrow"]
        if arrow["kind"] == "circle":
            x, y = map(canonical, arrow["center"])
            out.append(
                f'<circle cx="{x}" cy="{y}" r="{canonical(arrow["radius"])}" fill="white" stroke="{color}" stroke-width="1.6"/>'
            )
        else:
            points = " ".join(map(_numbers, arrow["points"]))
            out.append(f'<polygon points="{points}" fill="{color}"/>')
        if "label" in arc:
            _label(out, arc["label"], color)
        out.append("</g>")
    places = scene["places"]
    if marking is not None:
        places = [_marked_place(place, marking) for place in places]
    for kind, nodes in (
        ("place", places),
        ("transition", scene["transitions"]),
    ):
        for node in nodes:
            name = escape(node["detail"]["name"])
            out.append(
                f'<g class="{kind}" data-kind="{kind}" data-id="{escape(node["id"])}" data-name="{name}" data-detail="{escape(canonical(node["detail"]))}"><title>{name}</title>'
            )
            if kind == "place":
                style = _place_style(node["copy"], node["fusion"])
                count = node["tokens"]
                out.append(
                    f'<g transform="translate({_numbers(node["center"])})" fill="{TEAL}"><circle r="{canonical(node["radius"])}" {style}/>'
                )
                if count <= 3:
                    for j in range(count):
                        out.append(f'<circle cx="{(2 * j - count + 1) * 4}" r="3"/>')
                else:
                    badge = f"×{count}"
                    fit = _font_size(badge, 22)
                    out.append(f'<text y="4"{fit}>{badge}</text>')
                out.append("</g>")
            else:
                out.append(f'<rect {_rect(node["box"])} fill="{INK}"/>')
            _label(out, node["label"], INK)
            for tag in node["tags"]:
                _label(
                    out,
                    tag,
                    {"callout": "#005f54", "type": "#486380", "guard": "#844d21"}[
                        tag["kind"]
                    ],
                )
            out.append("</g>")
    if legend := scene.get("legend"):
        out.append(f'<g class="legend" fill="{INK}">')
        out.append(
            f'<rect {_rect(legend["box"])} rx="6" fill="#f8fafc" stroke="#d4dee8"/>'
        )
        for item in legend["items"]:
            x, y, _, _ = item["glyph"]
            kind = item["kind"]
            out.append(f'<g data-kind="{kind}">')
            out.append(
                f'<g transform="translate({canonical(x)} {canonical(y)})">{_glyph(kind)}</g>'
            )
            out.append(_text(item["label"]))
            out.append("</g>")
        out.append("</g>")
    return "\n".join([*out, "</g>", "</svg>", ""])


def net_to_svg(
    raw: Record,
    *,
    view: str | None = None,
    routing: str = "auto",
    crossings: str = "gap",
    style: str = "minimal",
    legend: bool = False,
    font_family: str | None = None,
) -> str:
    """Lay out a net document and draw its SVG."""
    return render_svg(
        layout(
            raw,
            view=view,
            routing=routing,
            crossings=crossings,
            style=style,
            legend=legend,
            font_family=font_family,
        )
    )
