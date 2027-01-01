"""Colors (Chad 0.8.86, the `colors` capability): the method names, and a
color as the protocol carries it ({red, green, blue, alpha}, each 0-1)
to and from hex, written as Chad writes hex (`#rrggbb`, `#rrggbbaa` when
not opaque, lowercase, channels clamped). Chad reads every CSS notation
(rgb(), hsl(), oklch(), names); here only hex is read.

    @plugin.document_colors()
    def colors(params): return [{"range": ..., "color": hex_to_color("#ff0000")}]
"""

import math

COLORS_DOCUMENT = "colors/document"
COLORS_PRESENTATIONS = "colors/presentations"
COLORS_PALETTE = "colors/palette"
PICK_COLOR = "ui/pickColor"
# `ui/pickColor`'s error data.reason while a picker is already open.
BUSY = "busy"

_HEX = "0123456789abcdefABCDEF"


def _byte(x):
    x = 0.0 if math.isnan(float(x)) else min(max(float(x), 0.0), 1.0)
    return int(x * 255 + 0.5)


def color_to_hex(color):
    """{red, green, blue, alpha} -> "#rrggbb" or "#rrggbbaa"."""
    r, g, b = _byte(color["red"]), _byte(color["green"]), _byte(color["blue"])
    a = _byte(color.get("alpha", 1))
    text = f"#{r:02x}{g:02x}{b:02x}"
    return text if a == 255 else f"{text}{a:02x}"


def hex_to_color(text):
    """"#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" -> {red, green, blue, alpha}; None otherwise."""
    if not isinstance(text, str) or not text.startswith("#") or any(c not in _HEX for c in text[1:]):
        return None
    digits = text[1:]
    if len(digits) in (3, 4):
        digits = "".join(c * 2 for c in digits)
    if len(digits) not in (6, 8):
        return None
    if len(digits) == 6:
        digits += "ff"
    r, g, b, a = (int(digits[i:i + 2], 16) / 255 for i in range(0, 8, 2))
    return {"red": r, "green": g, "blue": b, "alpha": a}
