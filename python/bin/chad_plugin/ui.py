"""Chad's UI kit (Chad 0.8.84, `capabilities.uiKit`): describe a panel as a
tree of Chad's own components and Chad draws it.

- Builders: `ui.page(...)`, `ui.section(...)`, `ui.item(...)` make plain
  dict nodes (`{"type", "id"?, ...props, "children"?}`). Keyword names are
  snake_case and become camelCase props (`icon_role` -> `iconRole`); `None`
  props are left out.
- `Panel`: your state and the view that draws it. `set` redraws and sends a
  patch (or a whole render when that's smaller), with the versions,
  `panel/resync` and the 30-a-second rate handled. Controls send
  `panel/event`s to the handlers you give it (`on_click`, `on_change`,
  `on_submit`, `on_event`), stale ones dropped.
- `diff_nodes`, `apply_ops`, `check_tree`, `Sender`, `Stale`: the parts without a connection.

Guide: docs/plugins/guides/ui-kit.md.
"""

from typing import Any

from .ui_check import UI_LIMITS, check_tree
from .ui_panel import (
    LATER,
    Handlers,
    Panel,
    PanelError,
    Sender,
    ServedPanel,
    ServedPanels,
    Stale,
)
from .ui_patch import apply_ops, diff_nodes


def camel(name):
    """`icon_role` -> `iconRole`."""
    head, *rest = name.split("_")
    return head + "".join(p[:1].upper() + p[1:] for p in rest)


def node(type, children=None, **props) -> Any:
    """Any node: `node("chip", text="ok")`. Props that are None are left out."""
    out = {"type": type}
    for key, value in props.items():
        if value is not None:
            out[camel(key)] = value
    if children is not None:
        out["children"] = list(children)
    return out


class Ui:
    """The node builders (`from chad_plugin import ui`; `ui.page(...)`)."""

    node = staticmethod(node)

    # Level 1: layout and display.
    @staticmethod
    def page(title, children=None, hints=None, **props) -> Any:
        """The root of a tab panel; `hints`: [(keys, label), ...]."""
        if hints:
            props["hints"] = [{"keys": k, "label": label} for k, label in hints]
        return node("page", children if children is not None else [], title=title, **props)

    @staticmethod
    def tabs(id, tabs, children, selected=None) -> Any:
        return node("tabs", children, id=id, tabs=tabs, selected=selected)

    @staticmethod
    def section(title, children=None, **props) -> Any:
        return node("section", children if children is not None else [], title=title, **props)

    @staticmethod
    def card(children=None, **props) -> Any:
        return node("card", children if children is not None else [], **props)

    @staticmethod
    def item(label, **props) -> Any:
        """A row: icon, label, detail, badge, keys; `command` runs on a click."""
        return node("item", label=label, **props)

    @staticmethod
    def state(kind, text, id=None, **props) -> Any:
        """Empty, loading or error, with words. Chad 0.8.106: `detail` (the next step), `icon`,
        `actions` (buttons under it)."""
        return node("state", kind=kind, text=text, id=id, **props)

    @staticmethod
    def chip(text, **props) -> Any:
        return node("chip", text=text, **props)

    @staticmethod
    def keys(**props) -> Any:
        return node("keys", **props)

    @staticmethod
    def progress(**props) -> Any:
        """`value` 0-1; leave it out for "not known how far"."""
        return node("progress", **props)

    @staticmethod
    def markdown(text, **props) -> Any:
        return node("markdown", text=text, **props)

    @staticmethod
    def code(text, **props) -> Any:
        return node("code", text=text, **props)

    @staticmethod
    def diff(**props) -> Any:
        """A unified diff (`patch=`), or `old=` and `new=` texts."""
        return node("diff", **props)

    @staticmethod
    def image(src, **props) -> Any:
        return node("image", src=src, **props)

    @staticmethod
    def row(children, **props) -> Any:
        return node("row", children, **props)

    @staticmethod
    def column(children, **props) -> Any:
        return node("column", children, **props)

    @staticmethod
    def grid(columns, children, **props) -> Any:
        """`columns`: a count, or `{"minWidth": n}` for as many as fit."""
        return node("grid", children, columns=columns, **props)

    @staticmethod
    def scroll(children, **props) -> Any:
        return node("scroll", children, **props)

    @staticmethod
    def spacer() -> Any:
        return node("spacer")

    # Chad 0.8.106.
    @staticmethod
    def text(text, **props) -> Any:
        """Plain text, shown as it is. `size`: small, normal, large; `mono`, `truncate`, `lines`."""
        return node("text", text=text, **props)

    @staticmethod
    def comment(author, text, children=None, **props) -> Any:
        """A comment (Markdown); `children` are the replies. `when` is shown as it is."""
        return node("comment", children if children is not None else [], author=author, text=text, **props)

    @staticmethod
    def timeline(children, **props) -> Any:
        """`event`s and `comment`s, one under another."""
        return node("timeline", children, **props)

    @staticmethod
    def event(text, **props) -> Any:
        """Something that happened: `actor` did `text`, `when` (shown as it is)."""
        return node("event", text=text, **props)

    @staticmethod
    def banner(text, **props) -> Any:
        """A notice in the page: `role`, `icon`, `actions`, `dismiss`."""
        return node("banner", text=text, **props)

    @staticmethod
    def avatar(name, **props) -> Any:
        """A person's picture (`src`), else their initial."""
        return node("avatar", name=name, **props)

    @staticmethod
    def details(items, **props) -> Any:
        """Pairs: `[{"label", "value", "copy"?, "command"?}]`."""
        return node("details", items=items, **props)

    @staticmethod
    def stat(label, value, **props) -> Any:
        """A number and what it is; `delta` its change, tinted by `role`."""
        return node("stat", label=label, value=value, **props)

    @staticmethod
    def breadcrumbs(id, items) -> Any:
        """`[{"id", "label", "icon"?}]`; a click on a step sends `open` with `{"item": id}`."""
        return node("breadcrumbs", id=id, items=items)

    @staticmethod
    def separator(label=None) -> Any:
        return node("separator", label=label)

    # Level 2: controls. Each needs an `id`: events and values name it.
    @staticmethod
    def button(id, **props) -> Any:
        """`click`, or runs its `command`. `kind`: primary, secondary, danger, ghost."""
        return node("button", id=id, **props)

    @staticmethod
    def input(id, **props) -> Any:
        """A text field: `change` after a pause, `submit` on Enter."""
        return node("input", id=id, **props)

    @staticmethod
    def select(id, options=None, **props) -> Any:
        return node("select", id=id, options=options, **props)

    @staticmethod
    def switch(id, **props) -> Any:
        return node("switch", id=id, **props)

    @staticmethod
    def checkbox(id, label, **props) -> Any:
        return node("checkbox", id=id, label=label, **props)

    @staticmethod
    def radio(id, options, **props) -> Any:
        return node("radio", id=id, options=options, **props)

    @staticmethod
    def number(id, **props) -> Any:
        return node("number", id=id, **props)

    @staticmethod
    def slider(id, **props) -> Any:
        return node("slider", id=id, **props)

    @staticmethod
    def date(id, **props) -> Any:
        return node("date", id=id, **props)

    @staticmethod
    def color(id, **props) -> Any:
        """A color value the user picks or types. Chad 0.8.86 options: mode="full", alpha=True,
        formats=["hex", "rgb", "hsl", "oklch"] (the first the value's), palette=[{"name", "colors"}],
        live=True (change while dragging, at most 10 a second), contrast=True or a background color."""
        return node("color", id=id, **props)

    @staticmethod
    def setting(label, control, **props) -> Any:
        """A Settings-page row: label and help on the left, `control` on the right."""
        return node("setting", label=label, control=control, **props)

    @staticmethod
    def field(label, control, **props) -> Any:
        """A labelled control in a form."""
        return node("field", label=label, control=control, **props)

    @staticmethod
    def form(id, children, **props) -> Any:
        """Fields with a submit button: `submit` sends `{id: value}` of its controls."""
        return node("form", children, id=id, **props)

    # Level 3: data. Paged with `panel/loadMore`; Chad owns selection.
    @staticmethod
    def row_item(id, label, **props) -> Any:
        """A row of a list / table / tree, or a `menu` entry (a plain dict, no `type`)."""
        out = {"id": id, "label": label}
        out.update({camel(k): v for k, v in props.items() if v is not None})
        return out

    @staticmethod
    def list(id, **props) -> Any:
        return node("list", id=id, **props)

    @staticmethod
    def table(id, columns, **props) -> Any:
        return node("table", id=id, columns=columns, **props)

    @staticmethod
    def tree(id, **props) -> Any:
        return node("tree", id=id, **props)

    @staticmethod
    def split(direction, children, **props) -> Any:
        """Two or three parts side by side (`"row"`) or stacked (`"column"`)."""
        return node("split", children, direction=direction, **props)

    @staticmethod
    def popover(id, trigger, children, **props) -> Any:
        return node("popover", children, id=id, trigger=trigger, **props)

    @staticmethod
    def toolbar(items, **props) -> Any:
        return node("toolbar", items=items, **props)

    @staticmethod
    def canvas(id, view_box, commands, **props) -> Any:
        """Drawing in `view_box` units (`[width, height]`); see `draw`."""
        return node("canvas", id=id, view_box=list(view_box), commands=commands, **props)


ui = Ui()


class Draw:
    """Canvas draw commands: `draw.rect(0, 0, 10, 5, fill="accent", hit="a")`."""

    @staticmethod
    def _cmd(base, props) -> Any:
        base.update({camel(k): v for k, v in props.items() if v is not None})
        return base

    @staticmethod
    def rect(x, y, w, h, **props) -> Any:
        return Draw._cmd({"rect": [x, y, w, h]}, props)

    @staticmethod
    def line(points, **props) -> Any:
        """A line through `points` (`(x, y)` pairs)."""
        return Draw._cmd({"line": [n for p in points for n in p]}, props)

    @staticmethod
    def path(d, **props) -> Any:
        """An SVG path: `M L H V Q C A Z`."""
        return Draw._cmd({"path": d}, props)

    @staticmethod
    def circle(cx, cy, r, **props) -> Any:
        d = f"M{cx - r} {cy} A{r} {r} 0 1 0 {cx + r} {cy} A{r} {r} 0 1 0 {cx - r} {cy} Z"
        return Draw._cmd({"path": d}, props)

    @staticmethod
    def text(text, x, y, **props) -> Any:
        return Draw._cmd({"text": text, "at": [x, y]}, props)

    @staticmethod
    def image(src, x, y, w, h, **props) -> Any:
        return Draw._cmd({"image": src, "rect": [x, y, w, h]}, props)

    @staticmethod
    def group(commands, **props) -> Any:
        return Draw._cmd({"group": commands}, props)


draw = Draw()


__all__ = ["LATER", "UI_LIMITS", "Handlers", "Panel", "PanelError", "Sender", "ServedPanel", "ServedPanels", "Stale",
           "apply_ops", "check_tree", "diff_nodes", "draw", "node", "ui"]
