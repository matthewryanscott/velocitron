"""Measure and wrap DejaVu Sans so diagram text matches the PNG."""

from __future__ import annotations

import struct
import subprocess
from pathlib import Path

_FONT_DIRS = (
    Path("/usr/share/fonts/truetype/dejavu"),
    Path("/usr/share/fonts/dejavu"),
    Path("/usr/share/fonts/TTF"),
)


class Font:
    def __init__(self, path: Path) -> None:
        data = path.read_bytes()
        tables = _tables(data)
        head = tables[b"head"]
        self.upem = struct.unpack(">H", head[18:20])[0]
        self.ascent = struct.unpack(">h", tables[b"hhea"][4:6])[0]
        self.descent = struct.unpack(">h", tables[b"hhea"][6:8])[0]
        hhea = tables[b"hhea"]
        nmetrics = struct.unpack(">H", hhea[34:36])[0]
        hmtx = tables[b"hmtx"]
        advances = []
        for index in range(nmetrics):
            advances.append(struct.unpack(">H", hmtx[index * 4 : index * 4 + 2])[0])
        num_glyphs = struct.unpack(">H", tables[b"maxp"][4:6])[0]
        last = advances[-1] if advances else 0
        while len(advances) < num_glyphs:
            advances.append(last)
        self.advances = advances
        self.cmap = _cmap(tables[b"cmap"])

    def width(self, text: str, size: float) -> float:
        total = 0
        for char in text:
            glyph = self.cmap.get(ord(char), 0)
            total += (
                self.advances[glyph] if glyph < len(self.advances) else self.advances[0]
            )
        return total * size / self.upem

    def ascent_px(self, size: float) -> float:
        return self.ascent * size / self.upem

    def descent_px(self, size: float) -> float:
        return abs(self.descent) * size / self.upem


def _tables(data: bytes) -> dict[bytes, bytes]:
    count = struct.unpack(">H", data[4:6])[0]
    tables = {}
    offset = 12
    for _ in range(count):
        tag, _check, start, length = struct.unpack(">4sIII", data[offset : offset + 16])
        tables[tag] = data[start : start + length]
        offset += 16
    return tables


def _cmap(cmap: bytes) -> dict[int, int]:
    _version, tables = struct.unpack(">HH", cmap[:4])
    chosen = None
    for index in range(tables):
        platform, encoding, offset = struct.unpack(
            ">HHI", cmap[4 + index * 8 : 12 + index * 8]
        )
        if (platform, encoding) in ((3, 1), (0, 3), (0, 4)):
            chosen = offset
            break
    if chosen is None:
        return {}
    fmt = struct.unpack(">H", cmap[chosen : chosen + 2])[0]
    if fmt != 4:
        return {}
    view = cmap[chosen:]
    _fmt, _length, _lang, seg_count_x2 = struct.unpack(">HHHH", view[:8])
    seg_count = seg_count_x2 // 2
    end_code = struct.unpack(f">{seg_count}H", view[14 : 14 + seg_count * 2])
    start = 16 + seg_count * 2
    start_code = struct.unpack(f">{seg_count}H", view[start : start + seg_count * 2])
    delta_at = start + seg_count * 2
    deltas = struct.unpack(f">{seg_count}h", view[delta_at : delta_at + seg_count * 2])
    range_at = delta_at + seg_count * 2
    range_off = struct.unpack(
        f">{seg_count}H", view[range_at : range_at + seg_count * 2]
    )
    mapping = {}
    for code in range(32, 512):
        glyph = 0
        for seg in range(seg_count):
            if end_code[seg] >= code and start_code[seg] <= code:
                if range_off[seg] == 0:
                    glyph = (code + deltas[seg]) & 0xFFFF
                else:
                    # glyph id is stored after the rangeOffset array
                    offset = range_off[seg] + (code - start_code[seg]) * 2
                    pos = range_at + seg * 2 + offset
                    if pos + 2 <= len(view):
                        glyph = struct.unpack(">H", view[pos : pos + 2])[0]
                        if glyph:
                            glyph = (glyph + deltas[seg]) & 0xFFFF
                break
        mapping[code] = glyph
    return mapping


def _font_file(bold: bool) -> Path:
    filename = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    for directory in _FONT_DIRS:
        path = directory / filename
        if path.is_file():
            return path
    query = "DejaVu Sans:style=Bold" if bold else "DejaVu Sans"
    try:
        found = subprocess.check_output(
            ["fc-match", "-f", "%{file}", query],
            text=True,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        found = ""
    path = Path(found) if found else None
    if path is not None and path.is_file() and path.name.startswith("DejaVuSans"):
        return path
    raise SystemExit(
        f"DejaVu Sans is required to measure diagram text ({filename}). "
        "Install the fonts-dejavu-core package."
    )


_REGULAR: Font | None = None
_BOLD: Font | None = None


def font(bold: bool = False) -> Font:
    global _REGULAR, _BOLD
    if bold:
        if _BOLD is None:
            _BOLD = Font(_font_file(True))
        return _BOLD
    if _REGULAR is None:
        _REGULAR = Font(_font_file(False))
    return _REGULAR


def measure(text: str, size: float, bold: bool = False) -> float:
    return font(bold).width(text, size)


def wrap(text: str, max_width: float, size: float, bold: bool = False) -> list[str]:
    words = text.split()
    if not words:
        return [""]
    lines = []
    current = words[0]
    for word in words[1:]:
        trial = f"{current} {word}"
        if measure(trial, size, bold) <= max_width:
            current = trial
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines
