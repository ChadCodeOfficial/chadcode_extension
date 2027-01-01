"""Chad's side of a panel's updates, for the fake host: the version rules
(`Receiver`), and what it refuses or draws as an error (`Held`). As
`ui/receive.rs` and `ui/held.rs` in the Rust SDK."""

import copy
from typing import Any

from .ui_check import (
    LIMITS,
    Refused,
    byte_size,
    check_tree,
    is_node,
    text_of,
    too_big,
    unreadable,
)
from .ui_patch import apply_ops


class Receiver:
    """The receiving side. `render` and `patch` say "new", "ignored" or "resync" (send
    `panel/resync`, once)."""

    def __init__(self, tree=None):
        self.tree: Any = tree
        self.version = 0
        self.need_render = False
        self.asked = False

    def open(self, tree):
        """`panel/open` with a tree: the program starts (again) from it as version 0."""
        self.tree, self.version, self.need_render, self.asked = tree, 0, False, False

    def render(self, version, tree):
        if (version <= self.version and self.tree is not None) or not is_node(tree):
            return "ignored"
        self.tree, self.version, self.need_render, self.asked = tree, version, False, False
        return "new"

    def patch(self, version, base, ops):
        if version <= self.version:
            return "ignored"
        if not self.need_render and base == self.version and self.tree is not None:
            after = copy.deepcopy(self.tree)
            try:
                apply_ops(after, ops)
                self.tree, self.version = after, version
                return "new"
            except ValueError:
                pass
        self.need_render = True
        asked, self.asked = self.asked, True
        return "ignored" if asked else "resync"

    def lost(self):
        """An update was lost and `panel/resync` already sent: patches wait for the render."""
        self.need_render = self.asked = True

    def refuse(self, last_good):
        """The tree taken can't be shown: back to `last_good`; the next patch asks for a render."""
        self.tree, self.need_render, self.asked = last_good, True, False


def _is_count(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _misread(method, p):
    """Why Chad can't read an update (None: it can)."""
    if not is_node(p) or not isinstance(p.get("handle"), str):
        return "missing field `handle`"
    if not _is_count(p.get("version")):
        return "missing field `version`"
    if method == "panel/render":
        return None if is_node(p.get("ui")) else "`ui` must be a node (an object)"
    if not _is_count(p.get("base")):
        return "missing field `base`"
    if not isinstance(p.get("ops"), (list, tuple)):
        return "missing field `ops`"
    texts = {"set": ("id",), "replace": ("id",), "insert": ("parent",), "remove": ("id",), "move": ("id", "parent")}
    for op in p["ops"]:
        kind = op.get("op") if is_node(op) else None
        ok = kind in texts and all(isinstance(op.get(k), str) for k in texts[kind])
        if ok and kind in ("insert", "move"):
            ok = _is_count(op.get("at"))
        if ok and kind in ("replace", "insert"):
            ok = "node" in op
        if ok and kind == "set":
            ok = is_node(op.get("props"))
        if not ok:
            return f"an op it doesn't know: {text_of(op)[:200]}"
    return None


class Held(Receiver):
    """A panel in the fake host: the tree Chad would show."""

    def __init__(self, tree=None):
        super().__init__(tree)
        #: Why the last update wasn't shown, or what in the tree Chad would
        #: draw as an error or ignore: a test fails on them.
        self.problems = []

    def start(self, tree, place="tab"):
        """`panel/open` with a tree: ("shown", None) or ("refused", Refused)."""
        good = self.tree
        self.open(tree)
        return self._check(good, place)

    def take(self, method, params, place="tab"):
        """Take `panel/render` or `panel/patch`: (what became of it, `Refused` or None), the
        first "shown", "ignored", "resync", "unreadable" or "refused"."""
        size, why = byte_size(params), _misread(method, params)
        if size > LIMITS["messageBytes"] or why is not None:
            # A lost patch is made up for by a render, asked for now; a render
            # that can't be read would only come again the same.
            if method == "panel/patch":
                self.lost()
            else:
                self.refuse(self.tree)
            refused = too_big(size) if size > LIMITS["messageBytes"] else unreadable(why)
            self.problems = [refused.message]
            return ("unreadable" if refused.reason == "unreadable" else "refused"), refused
        good = self.tree
        taken = (self.render(params["version"], params["ui"]) if method == "panel/render"
                 else self.patch(params["version"], params["base"], params["ops"]))
        return self._check(good, place) if taken == "new" else (taken, None)

    def _check(self, good, place):
        try:
            self.problems = check_tree(self.tree, place)
            return "shown", None
        except Refused as refused:
            self.refuse(good)
            self.problems = [refused.message]
            return "refused", refused
