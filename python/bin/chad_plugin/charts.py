"""Chart builders for UI kit canvases (the TypeScript SDK's `barChart` and
`lineChart`): `[(label, value)]` drawn in `CHART_BOX` units with a grid,
value labels and focusable regions with "label: value" tooltips."""

import math
from typing import Any

from .ui import draw, ui

#: The view box of `bar_chart` and `line_chart`.
CHART_BOX = (600, 240)


def _finite(v):
    return isinstance(v, (int, float)) and math.isfinite(v)


def _short(v):
    if v >= 1e6:
        return f"{v / 1e6:.1f}M"
    if v >= 1e3:
        return f"{v / 1e3:.1f}k"
    return str(int(v)) if float(v).is_integer() else f"{v:.1f}"


def _axes(values):
    top = max([v for v in values if _finite(v)] + [0])
    peak = top if top > 0 else 1
    left, upper, width, height = 48, 12, 540, 196

    def y(v):
        v = min(max(v, 0), peak) if _finite(v) else 0
        return upper + height * (1 - v / peak)

    grid = []
    for i in range(5):
        gy = y(peak * i / 4)
        grid.append(draw.line([(left, gy), (left + width, gy)], stroke="text_ghost", dash=[3, 3] if i else None))
        grid.append(draw.text(_short(peak * i / 4), left - 6, gy + 4, size="small", role="text_muted", align="end"))

    def label(x, text, slot):
        # Cut to its slot (with "…") so neighbours never overlap.
        return draw.text(text, x, upper + height + 18, size="small", role="text_muted", align="center", max_width=max(slot * 0.92, 1))

    return y, grid, label, left, width


def _tip(label, v):
    return f"{label}: {_short(v if _finite(v) else 0)}"


def bar_chart(id, role, data) -> Any:
    """A bar chart of `[(label, value)]`: bars are regions `bar-<i>`, reachable by Tab."""
    y, grid, label, left, width = _axes([v for _, v in data])
    step = width / max(len(data), 1)
    cmds = list(grid)
    for i, (name, v) in enumerate(data):
        x = left + step * i + step * 0.15
        top = y(v)
        cmds.append(draw.rect(x, top, step * 0.7, y(0) - top, fill=role, radius="small", hit=f"bar-{i}",
                              tooltip=_tip(name, v), focusable=True, hover=True))
        cmds.append(label(x + step * 0.35, name, step))
    return ui.canvas(id, CHART_BOX, cmds)


def line_chart(id, role, data) -> Any:
    """A line chart of `[(label, value)]`: a line with a dot per point; dots are regions `point-<i>`."""
    y, grid, label, left, width = _axes([v for _, v in data])
    step = width / max(len(data), 1)

    def at(i, v):
        return (left + step * (i + 0.5), y(v))

    cmds = list(grid)
    if len(data) > 1:
        cmds.append(draw.line([at(i, v) for i, (_, v) in enumerate(data)], stroke=role, width=2))
    for i, (name, v) in enumerate(data):
        x, py = at(i, v)
        cmds.append(draw.circle(x, py, 4, fill=role, hit=f"point-{i}", hit_exact=True, tooltip=_tip(name, v),
                                focusable=True, hover=True))
        cmds.append(label(x, name, step))
    return ui.canvas(id, CHART_BOX, cmds)
