"""The fake host's UI kit panels: Chad's own rules for a panel's messages, so
a test fails where Chad would refuse a tree, draw an error in it or ignore
part of it. As `fake_host_panels.rs` in the Rust SDK."""

import json
import re
import threading
from typing import Any

from .ui_check import ACK_KINDS, LIMITS, byte_size, find_node, keyed, too_big
from .ui_held import Held
from .ui_rules import RULES

#: `capabilities.uiKit` of the fake host: everything this SDK knows.
UI_KIT = {"version": 1, "components": list(RULES["components"]),
          "places": ["tab", "side", "sidebar", "bottom", "settings", "modal"], "features": list(RULES["features"])}


class PanelRefusal(Exception):
    """`panel/open` was refused (the message Chad answers with)."""


class FakePanel:
    """A panel the fake host holds."""

    def __init__(self, panel, place, key=None, window=None, state=None):
        self.panel = panel
        self.place = place
        self.key = key
        self.window = window
        self.state = state      # what the program kept with it (`panel/setState`)
        self.tree = Held()      # what Chad shows: `tree.tree` and `tree.version`
        self.resyncs = 0        # `panel/resync`s sent
        self.events = 0         # `panel/event`s sent (their `seq`)
        self.closed = False


def panels_of_manifest(toml):
    """Each `[[panels]]` entry's id and place in a `plugin.toml`."""
    out, inside = [], False
    for line in (raw.strip() for raw in toml.splitlines()):
        if line.startswith("["):
            inside = re.match(r"\[\[\s*panels\s*\]\]", line) is not None
            if inside:
                out.append(["", "tab"])
            continue
        found = re.match(r'(id|place)\s*=\s*"([^"]*)"', line)
        if inside and found:
            name, value = found.groups()
            out[-1][name == "place"] = "bottom" if (name, value) == ("place", "panel") else value
    return [tuple(p) for p in out]


class PanelHost:
    """What `FakeHost` does about panels (its `notify`, `request`, `wait_notification`)."""

    root: Any
    notify: Any
    request: Any
    wait_notification: Any

    def __init__(self):
        self.panels = {}            # handle -> FakePanel
        self.panels_lock = threading.RLock()
        self.declared = None        # {id: place} (None: no manifest, any id is a tab)
        self.answers_events = False  # the program said `eventResult`
        self.app_scope = False      # one program for every window

    def declare_panels(self, panels):
        """The plugin's panels, [(id, place), ...]: from now on another id is refused, and
        components are checked for the place."""
        self.declared = dict(panels)

    def use_manifest(self, path):
        """`declare_panels` from the `[[panels]]` of the plugin's `plugin.toml`."""
        with open(path, encoding="utf-8") as handle:
            self.declare_panels(panels_of_manifest(handle.read()))

    def set_app_scope(self):
        """One program for every window (`scope = "app"`): `initialize` and every message about
        a panel name the window. Before `initialize`."""
        self.app_scope = True

    def _place(self, panel):
        if self.declared is None:
            return "tab"
        if panel not in self.declared:
            raise PanelRefusal(f"panel/open: no [[panels]] entry {json.dumps(panel)} in plugin.toml")
        return self.declared[panel]

    def _add(self, panel):
        handle = f"p{len(self.panels) + 1}"
        self.panels[handle] = panel
        return handle

    def open_panel(self, params):
        """`panel/open`: a new handle (`p1`, `p2`...), or the open one with the same panel and key."""
        place = self._place(params.get("panel"))
        # One slot: the key means nothing there.
        key = params.get("key") if keyed(place) else None
        window = (params.get("window") or 1) if self.app_scope else None
        size = byte_size(params.get("ui"))
        if size > LIMITS["messageBytes"]:
            raise PanelRefusal(f"panel/open: {too_big(size).message}")
        with self.panels_lock:
            is_open = {h: p for h, p in self.panels.items() if not p.closed}
            want = (params.get("panel"), key, window)
            handle = next((h for h, p in is_open.items() if (p.panel, p.key, p.window) == want), None)
            if handle is None:
                if len(is_open) >= LIMITS["panels"]:
                    raise PanelRefusal(f"panel/open: {LIMITS['panels']} panels are open already; close one first")
                handle = self._add(FakePanel(params.get("panel"), place, key, window))
            panel = self.panels[handle]
            if params.get("state") is not None:
                panel.state = params["state"]
            refused = panel.tree.start(params["ui"], place)[1] if params.get("ui") else None
        if refused:
            self._refused(handle, 0, refused)
        return {"handle": handle} if window is None else {"handle": handle, "window": window}

    def _refused(self, handle, version, refused):
        params = {"version": version, "reason": refused.reason, "message": refused.message}
        for name in ("limit", "got"):
            if getattr(refused, name) is not None:
                params[name] = getattr(refused, name)
        self._about(handle, "panel/refused", params)

    def _about(self, handle, method, params):
        """Tell the program `method` about panel `handle` (and its window)."""
        panel = self.panels.get(handle)
        params = {**params, "handle": handle}
        if panel is not None and panel.window is not None:
            params["window"] = panel.window
        self.notify(method, params)

    def panel_message(self, method, params):
        """The program's `panel/*` notifications, by Chad's rules."""
        handle = params.get("handle")
        with self.panels_lock:
            panel = self.panels.get(handle)
            if panel is None or panel.closed:
                return
            if method == "panel/close":
                panel.closed = True
            elif method == "panel/setState":
                panel.state = params.get("state")
            if method not in ("panel/render", "panel/patch"):
                return
            became, refused = panel.tree.take(method, params, panel.place)
            # A patch Chad lost is made up for by a whole tree.
            resync = became == "resync" or (method == "panel/patch" and refused is not None
                                            and (became == "unreadable" or refused.reason == "tooBig"))
            panel.resyncs += resync
        if refused:
            version = params.get("version")
            self._refused(handle, version if isinstance(version, int) else 0, refused)
        if resync:
            self._about(handle, "panel/resync", {"version": panel.tree.version})

    def panel_tree(self, handle) -> Any:
        """The tree panel `handle` shows (None: nothing yet). AssertionError when Chad refused its
        last update, or would draw part of it as an error or ignore it; `panel_problems` first
        says a test expects them."""
        with self.panels_lock:
            panel = self.panels.get(handle)
            if panel is None:
                return None
            problems = "; ".join(panel.tree.problems)
            if problems:
                raise AssertionError(f"panel {handle!r}, as Chad sees its last update: {problems}")
            return panel.tree.tree

    def panel_problems(self, handle):
        """What Chad has against panel `handle`'s last update (why it was refused, a repeated id,
        an unknown component or prop). Asking takes them, so the test goes on."""
        with self.panels_lock:
            panel = self.panels.get(handle)
            if panel is None:
                return []
            problems, panel.tree.problems = panel.tree.problems, []
            return problems

    def panel_node(self, handle, node_id) -> Any:
        """Node `node_id` of panel `handle`'s tree."""
        return find_node(self.panel_tree(handle), node_id)

    def panel_event(self, handle, kind, node_id, value=None, version=None):
        """The user did `kind` to node `node_id` of panel `handle`, on the tree it shows now
        (`panel/event`); `version` for one that crossed a re-render. Its `seq`, for
        `event_result`."""
        with self.panels_lock:
            panel = self.panels[handle]
            panel.events += 1
            seq = panel.events
            event = {"version": panel.tree.version if version is None else version, "seq": seq, "id": node_id,
                     "kind": kind, "root": self.root}
        if value is not None:
            event["value"] = value
        if self.answers_events and kind in ACK_KINDS:
            event["ack"] = True
        self._about(handle, "panel/event", event)
        return seq

    def event_result(self, handle, seq, timeout=10):
        """The program's answer to event `seq` of panel `handle` (`panel/eventResult`), waiting for it."""
        return self.wait_notification("panel/eventResult", lambda p: p.get("handle") == handle and p.get("seq") == seq, timeout)

    def _usable(self, handle, node_id):
        """Node `node_id`, which the user must be able to use."""
        n = self.panel_node(handle, node_id)
        if n is None:
            raise AssertionError(f"panel {handle!r} shows no node {node_id!r}")
        if n.get("disabled") not in (None, False) or n.get("busy") is True:
            raise AssertionError(f"{node_id!r} is disabled or busy: Chad sends nothing for it")

    def click(self, handle, node_id):
        """Button `node_id` pressed. Its `seq` (see `event_result`)."""
        self._usable(handle, node_id)
        return self.panel_event(handle, "click", node_id)

    def change(self, handle, node_id, value):
        """Control `node_id` changed to `value` (typing: what Chad sends after the pause)."""
        self._usable(handle, node_id)
        return self.panel_event(handle, "change", node_id, value)

    def submit(self, handle, node_id, value):
        """Input or form `node_id` submitted with `value`."""
        self._usable(handle, node_id)
        return self.panel_event(handle, "submit", node_id, value)

    def load_more(self, handle, node_id, offset=0, count=100, parent=None):
        """Chad asks for rows of paged node `node_id` (`panel/loadMore`): the whole answer
        (`result` or `error`)."""
        params = {"handle": handle, "id": node_id, "offset": offset, "count": count}
        if parent is not None:
            params["parent"] = parent
        if self.panels[handle].window is not None:
            params["window"] = self.panels[handle].window
        return self.request("panel/loadMore", params)

    def show_panel(self, panel, key=None, window=None, state=None, restored=False):
        """Chad shows `[[panels]]` entry `panel` by itself (side, bottom, a tab's command): a new
        handle and `panel/visible`; the render lands in `panel_tree`. `window`: in that window of
        a program every window shares (`set_app_scope`)."""
        place = self._place(panel)
        with self.panels_lock:
            handle = self._add(FakePanel(panel, place, key, (window or 1) if self.app_scope else None, state))
        self._visible(handle, restored)
        return handle

    def restore_panel(self, panel, key=None, state=None):
        """Chad was restarted and shows a tab it brought back, with the `key` and `state` kept
        with it (`restored`)."""
        return self.show_panel(panel, key, state=state, restored=True)

    def show_panel_again(self, handle):
        """The program was restarted: panel `handle` (with its `key`) is shown to the new one."""
        self._visible(handle, False)

    def _visible(self, handle, restored):
        panel = self.panels[handle]
        params = {"panel": panel.panel, "visible": True}
        for name, value in (("key", panel.key), ("state", panel.state), ("restored", restored or None)):
            if value is not None:
                params[name] = value
        self._about(handle, "panel/visible", params)

    def close_panel(self, handle):
        """The user closed panel `handle` (`panel/didClose` `user`)."""
        self.panels[handle].closed = True
        self._about(handle, "panel/didClose", {"reason": "user"})

    def resync_panel(self, handle):
        """Chad lost track: `panel/resync`."""
        self._about(handle, "panel/resync", {"version": self.panels[handle].tree.version})

    def unread_problems(self):
        """Problems nobody asked about (taken): a test must not pass over them."""
        for handle, panel in self.panels.items():
            problems = self.panel_problems(handle)
            if problems:
                return (f"panel {handle!r} ({panel.panel}), as Chad sees its last update: {'; '.join(problems)}"
                        " (`panel_problems` says a test expects it)")
        return None
