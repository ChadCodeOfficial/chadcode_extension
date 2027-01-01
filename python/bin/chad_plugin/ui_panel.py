"""The program's side of a panel: what to send for a new tree (`Sender`),
which events are too old (`Stale`), an open panel with its state (`Panel`),
and those Chad opens by itself (`ServedPanel`, `ServedPanels`).

One lock per state: held while a handler, `set` or the view runs (and may
be taken again by the same thread, so a handler can call the panel). Events
don't wait for it: when a worker thread has it they queue, in order, for a
thread of their own, so the thread that reads Chad's messages never stops.
"""

import json
import sys
import threading
import time
import traceback
from collections import deque
from contextlib import contextmanager
from typing import Any

from .errors import Cancelled, UserError
from .ui_check import UI_LIMITS, byte_size, inside, text_of
from .ui_patch import diff_nodes, same


class PanelError(UserError):
    """Raise it in a handler to say what went wrong: `text` shows by the control the user
    pressed, `fields` ({id: text}) under single controls (Chad 0.8.106, `eventResult`). A
    `UserError` shows its text too; any other error shows as the plugin's own."""

    def __init__(self, text="", fields=None):
        super().__init__(text)
        self.fields = dict(fields or {})


class _About(threading.local):
    """What this thread is about: what Chad's message it handles was about."""

    window: Any = None
    #: The tap on a phone it comes from.
    origin: Any = None

    def get(self):
        return self.window, self.origin

    def set(self, about):
        self.window, self.origin = about


def about(params):
    """What a message with these params is about."""
    window, origin = params.get("window"), params.get("origin")
    return window if isinstance(window, int) else None, origin if isinstance(origin, str) else None


ABOUT = _About()

#: Return it from a handler whose work goes on elsewhere: the control stays busy until
#: `panel.answer(seq)` (30 s at most).
LATER: Any = object()


def _types(tree):
    out = {}

    def go(n):
        if isinstance(n.get("id"), str):
            out.setdefault(n["id"], n.get("type"))
        for c in inside(n):
            go(c)

    if tree:
        go(tree)
    return out


class Stale:
    """The stale-event rule: an event about node `id` from version `v` is
    dropped when a later version replaced, removed or retyped it."""

    def __init__(self):
        self.history = deque(maxlen=64)

    def record(self, version, touched):
        self.history.append((version, touched))

    def is_stale(self, version, node_id):
        history = list(self.history)
        if len(history) == 64 and version + 1 < history[0][0]:
            return True
        return any(at > version and node_id in ids for at, ids in history)


class Sender:
    """The sending side: the last tree sent, its version, what each version replaced."""

    def __init__(self, tree=None):
        """Opened with `tree` as version 0 (else Chad has nothing: the first is a render)."""
        # A copy, as Chad reads it.
        self.sent = json.loads(text_of(tree)) if tree else None
        self.version = 0
        self.types = _types(tree)
        self.whole = False
        self.stale = Stale()

    def reopened(self, version):
        """The panel was open already, at `version`: the count goes on (a Chad before
        0.8.105 drops older ones) and the next message is whole."""
        self.version = version
        self.whole = True

    def next(self, tree) -> Any:
        """The next message for `tree`: None (unchanged), ("patch", version,
        base, ops) when under half the tree's size, else ("render", version, tree)."""
        text = text_of(tree)
        tree = json.loads(text)
        if self.sent is not None and not self.whole and same(self.sent, tree):
            return None
        ops = diff_nodes(self.sent, tree) if self.sent is not None and not self.whole else None
        if ops is not None and byte_size(ops) >= byte_size(text) // 2:
            ops = None
        new_types = _types(tree)
        touched = {i for i, t in self.types.items() if new_types.get(i) != t}
        touched.update(op["id"] for op in ops or [] if op["op"] == "replace")
        base = self.version
        self.version += 1
        self.stale.record(self.version, touched)
        self.types = new_types
        self.sent = tree
        self.whole = False
        if ops is not None:
            return ("patch", self.version, base, ops)
        return ("render", self.version, tree)

    def resync(self):
        """`panel/resync`: the next message is a whole render."""
        self.whole = True


class Handlers:
    """Handlers by node id and kind (None matching any), and row loaders by node id."""

    def __init__(self):
        self.list = []
        self.loaders = {}

    def add(self, node_id, kind, fn):
        self.list.append((node_id, kind, fn))

    def of(self, event):
        """Those for `event`: in the order they were added, the catch-alls last."""
        hit = [(i, k, f) for i, k, f in self.list
               if (i is None or i == event.get("id")) and (k is None or k == event.get("kind"))]
        return [f for i, k, f in hit if i is not None or k is not None] + [f for i, k, f in hit if i is None and k is None]


class _Hears:
    """The registering methods `Panel`, `ServedPanel` and `ServedPanels` share.

    A handler is given the state and returns the new one (None: unchanged, or changed in
    place); the panel sends what changed. It runs on the loop thread: `spawn` slow work, and
    return `LATER` to keep the control busy meanwhile. What it raises shows by the control
    (`PanelError`)."""

    def __init__(self, handlers=None):
        self.handlers = handlers or Handlers()

    def on_click(self, node_id, fn):
        """Run `fn(state)` when button `node_id` is pressed."""
        self.handlers.add(node_id, "click", lambda s, e: fn(s))
        return self

    def on_change(self, node_id, fn):
        """Run `fn(state, value)` with control `node_id`'s new value."""
        self.handlers.add(node_id, "change", lambda s, e: fn(s, e.get("value")))
        return self

    def on_submit(self, node_id, fn):
        """Run `fn(state, value)` when input or form `node_id` is submitted."""
        self.handlers.add(node_id, "submit", lambda s, e: fn(s, e.get("value")))
        return self

    def on_event(self, fn):
        """Run `fn(state, event)` for every event (after the specific handlers)."""
        self.handlers.add(None, None, fn)
        return self

    def on_load_more(self, node_id, fn):
        """Answer `panel/loadMore` for paged node `node_id` (None: every node without its own)
        with `fn(state, params)` -> `{"items": [...], "total"?, "done"?}`. It runs on a thread
        of its own, holds nothing up and may call the panel; raise for "Couldn't load"."""
        self.handlers.loaders[node_id] = fn
        return self


class _Shared:
    """One state, and every open panel that draws it."""

    def __init__(self, state, view, handlers, told=False):
        self.state = state
        self.view = view
        self.told = told  # the view takes where it shows, too
        self.handlers = handlers
        self.lock = threading.RLock()
        self.panels = []
        self.jobs = deque()
        self.jobs_lock = threading.Lock()
        self.draining = False

    def draw(self, on):
        """The tree of the state now, for a panel that shows `on`."""
        return self.view(self.state, on) if self.told else self.view(self.state)

    def open_panels(self):
        """The panels open now."""
        return [p for p in self.panels if not p.closed]

    def prune(self):
        """Let go of closed panels (with the lock)."""
        self.panels = self.open_panels()

    def take(self, result):
        if result is not None and result is not LATER:
            self.state = result

    def set(self, new):
        with self.lock:
            self.take(new(self.state) if callable(new) else new)
            self.redraw()

    def redraw(self):
        for panel in self.open_panels():
            panel.flush()

    def run(self, job):
        """`job()` with the state: now, or as soon as it's free, in the order asked."""
        start = False
        with self.jobs_lock:
            now = not self.draining and self.lock.acquire(blocking=False)
            if not now:
                self.jobs.append((ABOUT.get(), job))
                start, self.draining = not self.draining, True
        if now:
            try:
                job()
            finally:
                self.lock.release()
        elif start:
            threading.Thread(target=self._drain, daemon=True).start()

    def _drain(self):
        while True:
            with self.jobs_lock:
                if not self.jobs:
                    self.draining = False
                    return
                now, job = self.jobs.popleft()
                ABOUT.set(now)
            try:
                with self.lock:
                    job()
            except Exception:  # noqa: BLE001 - a view that raises must not end the queue
                traceback.print_exc(file=sys.stderr)


class Panel(_Hears):
    """An open panel: your state and the view that draws it. `set` changes
    the state and sends what changed, at most 30 times a second (the newest
    state wins). Any thread may use it, a handler too."""

    def __init__(self, handle, state, view, send, first=None, was=None, window=None, on=None):
        """`first`: the tree Chad has (from `panel/open`); without it the first message is a whole
        render. `was`: the version an earlier panel of this handle got to. `window`: the one it's
        in, in a program that serves several. `on`:
        "companion" for the phone's own instance. (`state` may be the shared one of a served panel.)"""
        shared = state if isinstance(state, _Shared) else _Shared(state, view, Handlers())
        super().__init__(shared.handlers)
        self.handle = handle
        self.window = window
        #: Where it shows: "computer", or "companion" for the instance a panel with
        #: `companion_layout = true` has on the phone (Chad 0.8.106).
        self.on = on or "computer"
        self.send = send
        self.sender = Sender(first)
        self.closed = False
        self.dropped = 0
        self._shared = shared
        self._times = []
        self._timer = None
        self._after = []  # messages about the tree to come (`panel/reveal`): sent after it
        # The handle was another panel's, at version `was`.
        if was is not None:
            self.sender.reopened(was)
        with shared.lock:
            shared.prune()
            shared.panels.append(self)
            self.flush()

    @property
    def state(self):
        return self._shared.state

    def set(self, new):
        """Change the state (a new value, or a function of the old one) and send what changed.
        Waits while another thread has the state."""
        self._shared.set(new)

    def is_stale(self, version, node_id):
        return self.sender.stale.is_stale(version, node_id)

    def load_more(self, params):
        loaders = self.handlers.loaders
        fn = loaders.get(params.get("id")) or loaders.get(None)
        if fn is None:
            raise UserError(f"no rows for {json.dumps(params.get('id'))}: give the panel on_load_more")
        result = dict(fn(self.state, params))
        count = min(params.get("count") or UI_LIMITS["page"], UI_LIMITS["page"])
        result["items"] = list(result.get("items") or [])[:count]
        return result

    def dispatch(self, event):
        """A `panel/event` from Chad: stale ones dropped, else the handlers run, what they
        changed is sent, and Chad gets its answer."""
        self._shared.run(lambda: self._handle(event))

    def _handle(self, event):
        if self.closed:
            return
        error, fields, later = "", {}, False
        if self.is_stale(event.get("version") or 0, event.get("id")):
            self.dropped += 1
            handlers = []
        else:
            handlers = self.handlers.of(event)

        def attempt(fn):
            """Several handlers: the first error is shown."""
            nonlocal error, fields, later
            try:
                result = fn()
                later = later or result is LATER
                self._shared.take(result)
            except Cancelled:
                pass  # the user backed out: nothing went wrong
            except UserError as err:
                error = error or str(err)
                fields = {**getattr(err, "fields", {}), **fields}
            except Exception as err:  # noqa: BLE001 - an answer, never the end of the loop
                traceback.print_exc(file=sys.stderr)
                error = error or f"The plugin hit an error: {err}"

        for fn in handlers:
            attempt(lambda fn=fn: fn(self.state, event))
        if handlers:
            attempt(self._shared.redraw)
        if not later:
            self._answer(event, error, fields)

    def _answer(self, event, error, fields):
        if event.get("ack"):
            result = {"seq": event.get("seq")}
            if error:
                result["error"] = error
            if fields:
                result["fields"] = fields
            self._tell("panel/eventResult", result)
        elif error or fields:
            # An older Chad doesn't wait for answers: a notification says it.
            self.send("ui/notify", {"level": "error", "text": error or next(iter(fields.values())), "transient": True})

    def answer(self, seq, error=None, fields=None):
        """The answer to event `seq` whose handler returned `LATER`. Chad 0.8.106."""
        self._answer({"seq": seq, "ack": True}, error, fields)

    def _tell(self, method, params):
        """Send `method` with this panel's handle, and the window that shows it."""
        message = {"handle": self.handle, **params}
        if self.window is not None:
            message["window"] = self.window
        self.send(method, message)

    def _tell_after(self, method, params):
        """Send `method` once the tree of the state as it is now is out."""
        if not self.closed:
            self._after.append((ABOUT.get(), method, params))
            self._shared.run(self.flush)

    def flush(self):
        """Send the view of the state now, or as soon as the rate allows."""
        with self._shared.lock:
            if self.closed or self._timer is not None:
                return
            now = time.monotonic()
            self._times = [t for t in self._times if now - t < 1]
            if len(self._times) >= UI_LIMITS["updatesPerSecond"]:
                self._timer = threading.Timer(1 - (now - self._times[0]), self._later)
                self._timer.daemon = True
                self._timer.start()
                return
            update = self.sender.next(self._shared.draw(self.on))
            if update is not None:
                self._times.append(now)
                if update[0] == "render":
                    self._tell("panel/render", {"version": update[1], "ui": update[2]})
                else:
                    self._tell("panel/patch", {"version": update[1], "base": update[2], "ops": update[3]})
            after, self._after = self._after, []
            here = ABOUT.get()
            for about_it, method, params in after:
                # It stays about the tap (`origin`) it was said for.
                ABOUT.set(about_it)
                self._tell(method, params)
            ABOUT.set(here)

    def _later(self):
        with self._shared.lock:
            self._timer = None
            self.flush()

    def resync(self):
        """`panel/resync` came: a whole render next."""
        self.sender.resync()
        self._shared.run(self.flush)

    def reveal(self, node_id, item=None, focus=False, select=False, align=None):
        """Scroll to a node or a row, after what you just changed is shown. `focus` puts the
        cursor on it (not while the user types somewhere else); `align`: nearest, start, center
        or end. Chad 0.8.106 (`reveal`)."""
        params = {"id": node_id, "item": item, "focus": focus or None, "select": select or None, "align": align}
        self._tell_after("panel/reveal", {k: v for k, v in params.items() if v is not None})

    def invalidate(self, node_id, parent=None):
        """The rows of paged node `node_id` (or only `parent`'s children) are out of date: Chad
        asks for those on screen again. Chad 0.8.106 (`invalidate`)."""
        self._tell_after("panel/invalidate", {"id": node_id} if parent is None else {"id": node_id, "parent": parent})

    def toast(self, text, action=None, timeout_ms=None):
        """A short message about what the user just did here. `action`: (label, event), a button
        whose press arrives as an event with that id and kind `click`. Chad 0.8.106 (`toast`)."""
        params: Any = {"text": text}
        if action is not None:
            params["action"] = {"label": action[0], "event": action[1]}
        if timeout_ms is not None:
            params["timeoutMs"] = timeout_ms
        if not self.closed:
            self._tell("panel/toast", params)

    def set_state(self, state):
        """Keep `state` (64 KB of JSON) with this tab for after a restart: it comes back in
        `panel/visible`'s `state`. What the panel draws is changed with `set`. Chad 0.8.106
        (`restore`)."""
        if not self.closed:
            self._tell("panel/setState", {"state": state})

    def mark_closed(self):
        """Closed by the user or Chad (`panel/didClose`): nothing more is sent."""
        self.closed = True
        timer = self._timer
        if timer is not None:
            timer.cancel()

    def gone(self):
        """`panel/didClose` came."""
        self.mark_closed()
        self._shared.run(self._shared.prune)

    def retire(self):
        """Another panel takes the handle over: nothing more is sent. The version it got to."""
        with self._shared.lock:
            self.mark_closed()
            return self.sender.version

    def close(self):
        """`panel/close`."""
        if self.closed:
            return
        self.mark_closed()
        self._tell("panel/close", {})


class ServedPanel(_Hears):
    """A `[[panels]]` entry Chad opens by itself, served from one state: every open instance
    (one per window) draws it, and `set` redraws them all. From `Plugin.serve_panel`."""

    def __init__(self, state, view, handlers=None, told=False):
        super().__init__(handlers)
        self.shared = _Shared(state, view, self.handlers, told)

    @property
    def state(self):
        return self.shared.state

    def set(self, new):
        """Change the state and redraw every open instance."""
        self.shared.set(new)

    def panels(self):
        """The instances open now, one per window."""
        return self.shared.open_panels()

    def handles(self):
        """Handles of the instances open now."""
        return [p.handle for p in self.panels()]

    def attach(self, params, send):
        """(Used by `Plugin.serve_panel`.) One instance, drawn from the shared state."""
        return Panel(params.get("handle"), self.shared, None, send, window=params.get("window"), on=params.get("on"))


class ServedPanels(_Hears):
    """A `[[panels]]` entry with a tab per `key` ("PR #12"), served from one state each: made
    when Chad shows a key's tab (from its command, back after a restart, or after your program
    restarted) or when you open one (`Plugin.open_served`). From `Plugin.serve_panels`."""

    def __init__(self, panel, make, view, told=False):
        super().__init__()
        self.panel = panel
        self._make = make
        self._view = view
        self._told = told
        self._keys = {}
        self._opening = []
        self._lock = threading.RLock()

    @contextmanager
    def using(self, key, kept=None):
        """(Used by `Plugin`.) The `ServedPanel` of `key`, made if its tab isn't open, and kept
        while one opens."""
        with self._lock:
            # A closed tab's state goes.
            self._keys = {k: s for k, s in self._keys.items() if s in self._opening or s.panels()}
            if key not in self._keys:
                self._keys[key] = ServedPanel(self._make(key, kept), self._view, self.handlers, self._told)
            served = self._keys[key]
            self._opening.append(served)
        try:
            yield served
        finally:
            with self._lock:
                self._opening.remove(served)

    def attach(self, params, send):
        """(Used by `Plugin.serve_panels`.)"""
        with self.using(params.get("key") or "", params.get("state")) as served:
            return served.attach(params, send)

    def keys(self):
        """The keys whose tabs are open."""
        with self._lock:
            return [k for k, s in self._keys.items() if s.panels()]

    def get(self, key):
        """The tab of `key` (a `ServedPanel`), or None when it isn't open."""
        with self._lock:
            served = self._keys.get(key)
            return served if served is not None and served.panels() else None

    def update_all(self, fn):
        """Change the state of every open tab: `fn(state)`."""
        with self._lock:
            served = list(self._keys.values())
        for s in served:
            s.set(fn)


class OpenPanels:
    """The open panels. A handle alone doesn't name one: before 0.8.106 each window counted its
    own, so a program they share met two `u1`."""

    def __init__(self):
        self._open = {}
        self._lock = threading.Lock()
        #: Chad runs one program for every window (only its messages name their window).
        self.many = False

    def of(self, params):
        """The panel `params` are about (None: none here). One opened before its window was
        known gets it here."""
        handle, window = params.get("handle"), params.get("window")
        if not isinstance(handle, str):
            return None
        with self._lock:
            found = self._open.get((window, handle))
            if found is None and window is None:
                found = next((p for (_, h), p in self._open.items() if h == handle), None)
            elif found is None and (None, handle) in self._open:
                found = self._open[(window, handle)] = self._open.pop((None, handle))
                found.window = window
            return found

    def put(self, panel):
        with self._lock:
            self._open[(panel.window, panel.handle)] = panel

    def remove(self, params):
        panel = self.of(params)
        if panel is not None:
            with self._lock:
                self._open.pop((panel.window, panel.handle), None)
        return panel
