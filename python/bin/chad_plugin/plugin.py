"""The `Plugin` runtime: the message loop, commands, settings and helpers
for every part of the protocol a language plugin uses, each falling back
gracefully on a Chad that doesn't have it (capabilities missing).

Threads: the loop reads messages on the main thread. Commands, host
requests marked `thread=True`, and hooks that can block run on their own
threads, so they may call `request` (which blocks until Chad answers).
"""

import os
import subprocess
import sys
import threading
import time
import traceback
from contextlib import contextmanager

#: The plugin API level this SDK speaks (sent as `initialize`'s `api`).
API = "1.0"

#: Methods renamed in API 1.0 (old, new): an older Chad sends the old names.
RENAMED = (
    ("command/execute", "commands/execute"),
    ("tools/call", "agentTools/call"),
    ("document/hover", "provide/hover"),
    ("document/codeLens", "provide/codeLens"),
    ("document/inlineCompletion", "provide/inlineCompletion"),
    ("test/parse", "provide/testResults"),
    ("tests/discover", "provide/tests"),
    ("debug/resolveConfiguration", "provide/debugResolve"),
)


def current_name(method):
    """A method's 1.0 name."""
    for old, new in RENAMED:
        if method == old:
            return new
    return method


def provide_method(kind):
    """`provide/<kind>` of a [[providers]] kind ("debug.resolve" -> "provide/debugResolve")."""
    parts = kind.split(".")
    return "provide/" + parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


from .errors import Cancelled, RequestError, UserError
from .hooks import HooksMixin
from .host import Auth, Secrets, StateStore
from .rpc import INVALID, Connection
from .services import SERVICE_LIST, SERVICE_NOTIFY, SERVICE_REQUEST
from .shell import display, own_group, quote, split_words, stop_process, strip_ansi
from .ui_panel import ABOUT, OpenPanels, Panel, ServedPanel, ServedPanels, about

# A save in Chad comes twice: document/didSave at once, files/didChange a
# moment later (the file changed on disk). The second is skipped.
SAVE_ECHO_SECONDS = 2.0

# What may carry the `origin` it comes from (Chad 0.8.106).
ORIGIN_METHODS = frozenset(("panel/open", "picker/open", "ui/input", "ui/notify", "editor/open", "editor/openText",
                            "commands/execute", "agent/open", "secrets/prompt", "panel/toast", "panel/reveal"))


def spawn(fn, *args, **kwargs):
    """Run fn on a daemon thread (what it asks Chad for is for the window and
    the phone this one is about)."""
    now = ABOUT.get()

    def run():
        ABOUT.set(now)
        fn(*args, **kwargs)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


class Progress:
    """One `ui/progress` (or, on an older Chad, a status bar spinner).
    Use as a context manager or call `end()`."""

    def __init__(self, plugin, token, title, cancellable=False, location="notification", on_cancel=None,
                 message=None, percent=None):
        self.plugin = plugin
        self.token = token
        self.title = title
        self.cancelled = threading.Event()
        self.on_cancel = on_cancel
        self.native = plugin.cap("progress")
        self.ended = False
        plugin._progress[token] = self
        if self.native:
            params = {"token": token, "title": title, "location": location, "cancellable": bool(cancellable)}
            if message:
                params["message"] = message
            if percent is not None:
                params["percent"] = percent
            plugin.notify("ui/progress/begin", params)
        else:
            plugin.notify("ui/status", {"id": "progress:" + token, "text": title, "spinner": True})

    def report(self, message=None, percent=None):
        if self.ended:
            return
        if self.native:
            params = {"token": self.token}
            if message is not None:
                params["message"] = message
            if percent is not None:
                params["percent"] = percent
            self.plugin.notify("ui/progress/report", params)
        elif message:
            self.plugin.notify("ui/status", {"id": "progress:" + self.token, "text": f"{self.title}: {message}",
                                             "spinner": True})

    def end(self):
        if self.ended:
            return
        self.ended = True
        self.plugin._progress.pop(self.token, None)
        if self.native:
            self.plugin.notify("ui/progress/end", {"token": self.token})
        else:
            self.plugin.notify("ui/status", {"id": "progress:" + self.token, "text": None})

    def _cancel(self):
        self.cancelled.set()
        if self.on_cancel:
            spawn(self.on_cancel)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.end()
        return False


class Plugin(HooksMixin):
    """A plugin program. `name` is the plugin id (logs, the initialize
    answer), `channel` its Output channel, `title` how errors name it
    ("Python plugin error: …")."""

    def __init__(self, name, version, channel=None, title=None, stdin=None, stdout=None):
        self.name = name
        self.version = version
        self.channel = channel or name
        self.title = title or self.channel
        self.conn = Connection(stdin, stdout)
        self.state = {
            "root": os.getcwd(),
            "settings": {},
            "capabilities": {},
            "plugin_dir": os.path.dirname(os.path.dirname(os.path.abspath(sys.argv[0] or __file__))),
            "chad_version": None,
            "child": None,        # the fallback runner's process (no task/run)
            "trusted": True,      # `project.trusted` (absent: an older Chad trusts every folder)
            "variables": {},      # the [[variables]] values (initialize, variables/didChange)
            "plugin_data": None,  # `plugin.data`: the plugin's own data folder
        }
        self.project_state = StateStore(self, "project")
        self.global_state = StateStore(self, "global")
        self.secrets = Secrets(self)
        self.auth = Auth(self)
        self._panels = OpenPanels()
        self._panels_heard = False
        self.result_capabilities = {}
        self.commands = {}
        self.answer_first = set()
        self.show_output_setting = "show_output"
        self._handlers = {}       # method -> (fn, thread, raw)
        self._listeners = {}      # method -> [fn]
        self._init_hooks = []     # (fn, thread)
        self._settings_hooks = []
        self._shutdown_hooks = []
        self._task_exits = {}     # task key -> callback(params)
        self._task_progress = {}  # task key -> Progress
        self._progress = {}       # token -> Progress
        self._client_commands = {}
        self._files_hooks = []    # (fn, dedupe)
        self._recent_saves = {}
        self._published = {}      # "variables" / "environment" -> last params
        self._notified = set()
        self.publish_lock = threading.Lock()

    # ------------------------------------------------------------ messages

    def send(self, message):
        self.conn.send(message)

    def notify(self, method, params=None):
        self.conn.notify(method, self._outgoing(method, params, False))

    def _outgoing(self, method, params, request):
        """Everything this program sends goes through here: the one place that adds fields of
        the SDK's own to `params`. In a program shared by every window that is `window`: of the
        panel a message names, or for a request what this thread is about (a notification says
        nothing else: a status belongs to no window). And `origin`: the tap on a phone this
        thread works for, on what opens or asks something."""
        if ABOUT.origin is not None and method in ORIGIN_METHODS and (params is None or isinstance(params, dict)):
            params = {"origin": ABOUT.origin, **(params or {})}
        if not self._panels.many or (params is not None and not isinstance(params, dict)):
            return params
        given = params or {}
        if given.get("window") is not None:
            return params
        if isinstance(given.get("handle"), str):
            panel = self._panels.of(given)
            window = None if panel is None else panel.window
        else:
            window = ABOUT.window if request else None
        return params if window is None else {**given, "window": window}

    @property
    def origin(self):
        """The tap on a phone this thread works for, or None: opaque, for `with_origin`. What a
        handler, a command and a thread started with `spawn` open or ask goes to that phone by
        itself; a thread or a queue of your own needs this. Chad 0.8.106."""
        return ABOUT.origin

    @contextmanager
    def with_origin(self, origin):
        """`with plugin.with_origin(origin):` what's opened or asked inside shows on the phone
        `origin` names (None: on the computer). Chad 0.8.106."""
        before = ABOUT.get()
        ABOUT.set((before[0], origin))
        try:
            yield
        finally:
            ABOUT.set(before)

    def respond(self, msg_id, result):
        self.conn.respond(msg_id, result)

    def respond_error(self, msg_id, code, message):
        self.conn.respond_error(msg_id, code, message)

    def request(self, method, params=None, timeout=None):
        """Ask Chad and wait (worker threads only). Errors raise RequestError
        (a UserError: its message is fit to show)."""
        return self.conn.request(method, self._outgoing(method, params, True), timeout)

    def log(self, text):
        print(f"{self.name}: {text}", file=sys.stderr, flush=True)

    # ------------------------------------------------------------ state

    @property
    def root(self):
        return self.state["root"]

    @property
    def settings(self):
        return self.state["settings"]

    @property
    def capabilities(self):
        return self.state["capabilities"]

    def cap(self, name):
        """Whether Chad has an optional feature (`initialize` capabilities;
        missing means no: an older Chad)."""
        return bool(self.state["capabilities"].get(name))

    def matchers(self, matcher):
        """The problem matchers of `matcher` (a name or a list) this Chad
        can use: none without `problemMatchers`; a built-in `$name` only if
        Chad lists it. None when none is left."""
        caps = self.state["capabilities"].get("problemMatchers")
        if not matcher or not caps:
            return None
        names = [matcher] if isinstance(matcher, str) else list(matcher)
        builtins = caps if isinstance(caps, list) else []
        kept = [n for n in names if not n.startswith("$") or not builtins or n in builtins]
        if not kept:
            return None
        return kept[0] if isinstance(matcher, str) else kept

    def setting(self, key, default=None):
        value = self.state["settings"].get(key)
        return default if value is None else value

    def list_setting(self, key, windows=None):
        """A list setting as strings; a string (hand-edited settings) is split
        like a shell line."""
        value = self.setting(key, [])
        if isinstance(value, str):
            return split_words(value, windows)
        if not isinstance(value, list):
            return []
        import json
        return [v if isinstance(v, str) else json.dumps(v) for v in value]

    def project_root(self, context=None):
        return (context or {}).get("projectRoot") or self.state["root"]

    def once(self, key):
        """True the first time `key` is seen this session."""
        if key in self._notified:
            return False
        self._notified.add(key)
        return True

    # ------------------------------------------------------------ output and status

    def out(self, text, kind=None, channel=None):
        params = {"channel": channel or self.channel, "text": text}
        if kind:
            params["kind"] = kind
        self.notify("output/append", params)

    def clear_output(self, channel=None):
        self.notify("output/clear", {"channel": channel or self.channel})

    def show_output(self, channel=None, focus=False, force=False):
        """Open the Output panel on the channel: always with `focus` or
        `force`, else as the plugin's show-output setting says (default on)."""
        if focus or force or self.setting(self.show_output_setting, True):
            self.notify("output/show", {"channel": channel or self.channel, "focus": focus})

    def message(self, text, level="info"):
        self.notify("ui/notify", {"text": text, "level": level, "transient": True})

    def status(self, item, text, icon=None, spinner=False, command=None, tooltip=None, args=None,
               priority=None, short=None, align=None, menu=None):
        """A status bar item (`text` None removes it). `tooltip`: plain text, or
        Markdown when Chad's `statusFeatures` has `markdownTooltip`. Chad 0.8.84:
        `priority` (who keeps a place when the bar is narrow; -1000..1000, higher
        stays), `short` (text for a narrow bar), `align` ("left" or "right",
        default right; passed on as given) and `menu=True` (a click opens the
        item's `set_menu` section). An older Chad ignores those fields."""
        params = {"id": item, "text": text}
        if text:
            params["spinner"] = spinner
            if icon is not None:
                params["icon"] = icon
            if command:
                params["command"] = command
            if args is not None:
                params["args"] = args
            if tooltip:
                params["tooltip"] = tooltip
            for key, value in (("priority", priority), ("short", short), ("align", align), ("menu", menu)):
                if value is not None:
                    params[key] = value
        self.notify("ui/status", params)

    def set_menu(self, place, item, entries):
        """`menus/set`: fill your section of the menu `place` (`item`: its status item or
        view, or None); `entries=None` removes the section. Build entries with
        `menu_entry(...)`. Chad 0.8.84 (`dynamicMenus`); an older Chad ignores it."""
        params = {"place": place, "items": None if entries is None else list(entries)}
        if item is not None:
            params["item"] = item
        self.notify("menus/set", params)

    def toolbar(self, item, visible, title=None, items=None):
        """Show (`visible`), replace or hide floating toolbar `item`. `items`: UI
        kit toolbar items (`ui.button(id, icon=..., tooltip=..., command=...)`,
        `ui.separator()`, chips, keys); buttons need a `command` (Chad 0.8.84)."""
        if not visible:
            self.notify("ui/toolbar", {"id": item, "visible": False})
        else:
            self.notify("ui/toolbar", {"id": item, "visible": True, "title": title or self.title,
                                       "items": items or []})

    # ------------------------------------------------------------ asking the user

    def pick(self, title, items, placeholder=None, cancel=True):
        """`ui/pick`: the chosen item's value. Dismissed: Cancelled (or None
        with cancel=False)."""
        params = {"title": title, "items": items}
        if placeholder:
            params["placeholder"] = placeholder
        choice = self.request("picker/open", params)
        if choice is None and cancel:
            raise Cancelled()
        return choice

    def input(self, title, value="", placeholder=None, cancel=True, pattern=None, pattern_message=None):
        """`ui/input`: the text typed. `pattern` (a regular expression the whole answer must
        match; Chad 0.8.84) keeps the field open, saying `pattern_message`, until it does."""
        params = {"title": title, "value": value}
        if placeholder:
            params["placeholder"] = placeholder
        if pattern:
            params["pattern"] = pattern
            if pattern_message:
                params["patternMessage"] = pattern_message
        answer = self.request("ui/input", params)
        if answer is None and cancel:
            raise Cancelled()
        return answer

    def confirm(self, title, yes="Yes", no="No"):
        choice = self.request("picker/open", {"title": title, "items": [
            {"label": yes, "value": "yes"}, {"label": no, "value": "no"}]})
        return choice == "yes"

    def notify_user(self, text, actions=None, level="info", detail=None, once=None, modal=False, timeout=None):
        """A notification with buttons (`ui/notify`): the chosen action's
        value, or None (dismissed, timed out, or an older Chad, which shows
        `text` as a message instead). `once`: shown once per session."""
        if once and not self.once(once):
            return None
        if not self.cap("notify"):
            self.message(text + (f" {detail}" if detail else ""), level)
            return None
        params = {"level": level, "text": text, "actions": list(actions or [])}
        if detail:
            params["detail"] = detail
        if modal:
            params["modal"] = True
        if timeout:
            params["timeout"] = int(timeout)
        try:
            return self.request("ui/notify", params)
        except UserError as err:
            self.log(f"ui/notify: {err}")
            return None

    def progress(self, title, token=None, cancellable=False, location="notification", on_cancel=None,
                 message=None, percent=None):
        """Begin progress; returns a Progress (context manager)."""
        token = token or f"{self.name}:{time.monotonic_ns()}"
        return Progress(self, token, title, cancellable, location, on_cancel, message, percent)

    # ------------------------------------------------------------ editor

    def save_all(self, setting_key=None):
        """`editor/saveAll` (when `setting_key` is given: only if that
        setting is on, default on). A failure is logged, not raised."""
        if setting_key and not self.setting(setting_key, True):
            return
        try:
            self.request("editor/saveAll", {})
        except UserError as err:
            self.log(f"saveAll failed: {err}")

    def open_file(self, path, line=None, col=None):
        params = {"path": path}
        if line is not None:
            params["line"] = max(0, line)
            params["col"] = max(0, col or 0)
        self.request("editor/open", params)

    def open_text(self, title, text, language=None):
        params = {"title": title, "text": text}
        if language:
            params["language"] = language
        self.request("editor/openText", params)

    def peek(self, title, places):
        """Show places in a box under the cursor's line (Chad 0.8.96).

        Each place is ``{"path", "line", "col"?, "endLine"?, "endCol"?,
        "label"?}``, 0-based. False: nothing could be shown.
        """
        result = self.request("editor/peek", {"title": title, "places": places})
        return bool((result or {}).get("shown"))

    def document_text(self, path):
        """The buffer (unsaved edits included) or the file on disk."""
        doc = self.request("editor/document", {"path": path})
        if doc:
            return doc["text"]
        with open(path, encoding="utf-8") as handle:
            return handle.read()

    def run_command(self, command, args=None):
        params = {"command": command}
        if args is not None:
            params["args"] = args
        return self.request("commands/execute", params)

    def open_url(self, url):
        """Open a web page in the user's browser (http/https only) through
        Chad (`env/openExternal`, which may ask the user first); True when
        it opened, False when the user said no. An older Chad can't: the URL
        is shown as a message instead (False), as when Chad refuses it (a
        permission). It never starts a browser itself."""
        if not url.startswith(("https://", "http://")):
            raise UserError(f"Not a web address: {url}")
        if self.cap("openExternal"):
            try:
                return self.open_external(url)
            except RequestError as e:
                self.log(f"open {url}: {e}")
        self.message(url)
        return False

    def open_external(self, url):
        """`env/openExternal`: True once opened, False when the user said no (Chad 0.8.84)."""
        return self.request("env/openExternal", {"url": url}) is not False

    def clipboard_read(self):
        """`env/clipboardRead`: the clipboard's text (None: none). Needs the `clipboard`
        permission (or `clipboard = "read"` in `[program]`; Chad 0.8.84)."""
        return self.request("env/clipboardRead", None)

    def clipboard_write(self, text):
        """`env/clipboardWrite` (Chad 0.8.84)."""
        self.request("env/clipboardWrite", {"text": text})

    def insert_snippet(self, snippet, at=None, path=None, version=None):
        """`editor/insertSnippet`: VS Code snippet syntax with tab stops, at the cursor or the
        range `at`; `path` / `version`: only if that file / version is active. Chad 0.8.84."""
        params = {"snippet": snippet}
        for key, value in (("at", at), ("path", path), ("version", version)):
            if value is not None:
                params[key] = value
        return self.request("editor/insertSnippet", params)

    def locale(self):
        """`editor/locale`: the user's language (`{"locale": "pt-BR", "language": "pt"}`)."""
        return self.request("editor/locale", None)

    def set_setting(self, key, value, scope="user"):
        """`settings/set`: write one of your own declared settings (`scope`: "user" or
        "project"); returns once Chad has written the config. Chad 0.8.84 (`settingsSet`)."""
        self.request("settings/set", {"key": key, "value": value, "scope": scope})

    def data_dir(self):
        """The plugin's own data folder (caches, downloads), created: Chad's
        `initialize` `plugin.data`, else `CHAD_PLUGIN_DATA`. UserError when neither is known."""
        path = self.state["plugin_data"] or os.environ.get("CHAD_PLUGIN_DATA")
        if not path:
            raise UserError("This plugin's data folder isn't known (no plugin.data, no CHAD_PLUGIN_DATA)")
        os.makedirs(path, exist_ok=True)
        return path

    # ------------------------------------------------------------ diagnostics and source control

    def diagnostics(self, path=None, severity=None, source=None):
        """`diagnostics/get`: the problems Chad knows, worst first (at most 5,000),
        optionally only of one file, this severity or worse, or one source.
        Chad 0.8.84 (`diagnosticsRead`)."""
        params = {}
        for key, value in (("path", path), ("severity", severity), ("source", source)):
            if value is not None:
                params[key] = value
        return self.request("diagnostics/get", params)

    def on_diagnostics_changed(self, fn):
        """`fn({"paths": [...], "all"?: True})` for `diagnostics/didChange` (needs
        `subscribe = ["diagnostics"]` in `[program]`)."""
        def normal(params):
            fn({"paths": params.get("paths") or [], **({"all": True} if params.get("all") else {})})
        self._listeners.setdefault("diagnostics/didChange", []).append(normal)
        return fn

    def scm_status(self, root=None):
        """`scm/status`: the project's repositories (or the one holding `root`): branch,
        ahead/behind, changed files. Chad 0.8.84 (`scm`)."""
        return self.request("scm/status", {} if root is None else {"root": root})

    def scm_diff(self, path, staged=False):
        """`scm/diff`: a file's unified diff against the index (`staged`: the index against HEAD)."""
        return self.request("scm/diff", {"path": path, "staged": staged})

    def scm_log(self, path=None, limit=None, root=None, skip=None):
        """`scm/log`: commits newest first (`path`: that file's history), `limit` default 50, at most 500."""
        params = {}
        for key, value in (("path", path), ("limit", limit), ("root", root), ("skip", skip)):
            if value is not None:
                params[key] = value
        return self.request("scm/log", params)

    def agent_start(self, prompt, title=None, provider=None, show=False):
        """`agent/start`: a new agent thread on `prompt` -> `{"thread", "provider"}` (Chad 0.8.105,
        `agents` permission). It uses the user's plan: only when they ask for it."""
        params = {"prompt": prompt, "show": show}
        for key, value in (("title", title), ("provider", provider)):
            if value is not None:
                params[key] = value
        return self.request("agent/start", params)

    def agent_open(self, thread):
        """`agent/open`: show `thread` in the agent panel."""
        self.request("agent/open", {"thread": thread})

    def pick_color(self, value=None, anchor=None, alpha=False, formats=None, palettes=None, title=None, contrast=None):
        """`ui/pickColor`: open Chad's color picker (Chad 0.8.86, `colors`) and wait for the user:
        {value: "#rrggbb[aa]", format, text}, or None when cancelled. `anchor`: "cursor" (default),
        "center" or {"range": ...}; `formats`: "hex", "rgb", "hsl", "oklch" (the first the default);
        `palettes`: [{"name", "colors"}]; `contrast`: a background color, or True: the editor's.
        Another while one is open raises RequestError (data.reason "busy")."""
        params = {"alpha": alpha} if alpha else {}
        for key, v in (("value", value), ("anchor", anchor), ("formats", formats), ("palettes", palettes), ("title", title), ("contrast", contrast)):
            if v is not None:
                params[key] = v
        return self.request("ui/pickColor", params)

    def document_colors(self):
        """Decorator answering `colors/document` for your [[colors]] within 5 s (Chad 0.8.86):
        fn(params) -> [{range: {start: {line, col}, end}, color: {red, green, blue, alpha}}] or None.
        params: path, languageId, version, range (the lines shown and a screen around), and text
        unless you follow documents. Answers for an older version are dropped."""
        return self.handle("colors/document")

    def color_presentations(self):
        """Decorator answering `colors/presentations` within 2 s: fn(params) -> [{label,
        textEdit?: {range, newText}}] or None, the ways to write params["color"] over params["range"]."""
        return self.handle("colors/presentations")

    def palette(self):
        """Decorator answering `colors/palette` for a [[palettes]] dynamic = true within 500 ms:
        fn(params) -> ["#rrggbb", ...] (any CSS notation, at most 64) or None."""
        return self.handle("colors/palette")

    def scm_run(self, command, paths):
        """Run one of Chad's Source Control commands on files (`scm.stage`, `scm.unstage`,
        `scm.discard`...): writes go through Chad, which asks before discarding."""
        return self.request("commands/execute", {"command": command, "args": {"paths": list(paths)}})

    def on_scm_change(self, fn):
        """`fn({"paths", "roots", "all"})` for `scm/didChange` (needs `subscribe = { scm = true }`)."""
        def normal(params):
            fn({"paths": params.get("paths") or [], "roots": params.get("roots") or [],
                "all": params.get("all") is True})
        self._listeners.setdefault("scm/didChange", []).append(normal)
        return fn

    # ------------------------------------------------------------ trust and variables

    @property
    def trusted(self):
        """Whether the folder is trusted (an older Chad trusts every folder)."""
        return self.state["trusted"]

    def on_window_focus(self, fn):
        """`fn(focused)` when the window gains or loses focus (`window/didChangeFocus`; needs
        `[program] subscribe = { window_focus = true }`; Chad 0.8.84)."""
        self._listeners.setdefault("window/didChangeFocus", []).append(lambda params: fn(bool(params.get("focused", True))))
        return fn

    def on_trust_changed(self, fn):
        """`fn(trusted)` when trust is granted while you run (`workspace/didChangeTrust`; Chad
        0.8.84): start what you held back."""
        self._listeners.setdefault("workspace/didChangeTrust", []).append(lambda params: fn(self.state["trusted"]))
        return fn

    def request_trust(self, reason):
        """`workspace/requestTrust`: ask the user to trust the folder, with `reason` under the
        question. Once per session. Returns whether it's trusted now (worker threads only)."""
        if self.state["trusted"]:
            return True
        reply = self.request("workspace/requestTrust", {"reason": reason})
        if isinstance(reply, dict) and "trusted" in reply:
            self.state["trusted"] = bool(reply["trusted"])
        return self.state["trusted"]

    @property
    def variables(self):
        """The values of your `[[variables]]` known now (a copy)."""
        return dict(self.state["variables"])

    def variable(self, variable_id, default=None):
        """The value of one of your `[[variables]]` (from `initialize`, kept current)."""
        value = self.state["variables"].get(variable_id)
        return default if value is None else value

    def on_variables_changed(self, fn):
        """`fn(variables)`: the user picked a value of one of your `[[variables]]`."""
        self._listeners.setdefault("variables/didChange", []).append(lambda params: fn(params.get("variables") or {}))
        return fn

    # ------------------------------------------------------------ UI kit panels

    def open_panel(self, panel, state, view, key=None, title=None, focus=None, kept=None):
        """`panel/open`: one of your `[[panels]]` drawn from `view(state)` (a `ui` tree); returns a
        `Panel`. `panel.set(...)` changes the state and sends only what changed; handlers
        (`panel.on_click(id, fn)`...) change it on events. `kept`: what `panel.set_state` keeps
        for after a restart. Worker threads only. Chad 0.8.84 (`uiKit`)."""
        return self._open_panel(ServedPanel(state, view), panel, key, title, focus, kept)

    def _open_panel(self, served, panel, key, title, focus, kept):
        """`panel/open` for `served`'s state. The same panel open already goes on with the new one."""
        if not self.cap("uiKit"):
            raise UserError("This Chad has no UI kit panels: update Chad")
        shared = served.shared
        self._listen_panels()
        with shared.lock:
            first = shared.draw("computer")
        params = {"panel": panel, "ui": first}
        for name, value in (("key", key), ("title", title), ("focus", focus), ("state", kept)):
            if value is not None:
                params[name] = value
        params = self._outgoing("panel/open", params, True) or params
        answer = self.request("panel/open", params) or {}
        handle, window = answer.get("handle"), answer.get("window", params.get("window"))
        old = self._panels.of({"handle": handle, "window": window})
        opened = Panel(handle, shared, None, self.notify, first, old.retire() if old else None, window, answer.get("on"))
        self._panels.put(opened)
        return opened

    def serve_panel(self, panel, state, view):
        """Serve `[[panels]]` entry `panel` when Chad opens it by itself (a side or bottom panel
        shown, a tab from its command or back after a restart): each instance is drawn from the
        shared state with `view` on `panel/visible`; `served.set(...)` redraws them all. For a
        tab per `key`: `serve_panels`."""
        served = ServedPanel(state, view)
        self._serve(panel, served)
        return served

    def serve_panel_on(self, panel, state, view):
        """As `serve_panel`, for a panel with `companion_layout = true`: the phone has an
        instance of its own, and `view(state, on)` draws what suits it (`on`: "computer" or
        "companion"). Chad 0.8.106."""
        served = ServedPanel(state, view, told=True)
        self._serve(panel, served)
        return served

    def serve_panels(self, panel, make, view):
        """Serve the tabs of `[[panels]]` entry `panel`, one state per `key`: `make(key, kept)`
        gives a key's state when Chad shows its tab (its command, a restart of Chad or of your
        program), `kept` being what `panel.set_state` stored (or None). Keep `make` quick (loop
        thread) and fill the state in later (`served.get(key).set(...)`). `open_served` opens
        one yourself."""
        served = ServedPanels(panel, make, view)
        self._serve(panel, served)
        return served

    def serve_panels_on(self, panel, make, view):
        """As `serve_panels`, for a panel with `companion_layout = true` (`serve_panel_on`).
        Chad 0.8.106."""
        served = ServedPanels(panel, make, view, told=True)
        self._serve(panel, served)
        return served

    def open_served(self, served, key="", title=None, focus=None, kept=None):
        """Open (or bring forward) a tab of `serve_panels`: `key`'s state is the served one.
        Worker threads only."""
        with served.using(key, kept) as state:
            return self._open_panel(state, served.panel, key or None, title, focus, kept)

    def _serve(self, panel, served):
        self._listen_panels()

        def visible(params):
            if params.get("panel") == panel and params.get("visible") and self._panels.of(params) is None:
                self._panels.put(served.attach(params, self.notify))

        self._listeners.setdefault("panel/visible", []).append(visible)

    def set_panel_title(self, handle, title=None, icon=None, badge=None, dirty=None, mention=None,
                        badge_role=None):
        """`panel/setTitle`: a panel's title, icon, badge (`""` clears) or unsaved dot.

        `mention`: what an agent is told when the user drags the tab into a
        message (Chad 0.8.105). `badge_role`: the badge's colour, when it means something:
        `accent`, `warning` or `danger`, `""` for none (Chad 0.8.106)."""
        params = {"handle": handle}
        for key, value in (("title", title), ("icon", icon), ("badge", badge), ("dirty", dirty), ("mention", mention),
                           ("badgeRole", badge_role)):
            if value is not None:
                params[key] = value
        self.notify("panel/setTitle", params)

    def on_panel_visible(self, fn):
        """`fn(params)` for `panel/visible`: one of your panels was shown, hidden or resized."""
        self._listeners.setdefault("panel/visible", []).append(fn)
        return fn

    def on_panel_event(self, fn):
        """`fn(event)` for every `panel/event`, before stale ones are dropped. Most plugins use
        the panel's own handlers instead."""
        # An event that waits for an answer gets one from the listener.
        self._listen_panels()
        self._listeners.setdefault("panel/event", []).append(fn)
        return fn

    def on_panel_refused(self, fn):
        """`fn(params)` for `panel/refused`: Chad didn't show an update (over a limit, or it
        couldn't read it) and keeps the panel's last good tree. The SDK writes it to your log
        and sends the next update whole; hear it to show less. Chad 0.8.106 (`refused`)."""
        self._listen_panels()
        self._listeners.setdefault("panel/refused", []).append(fn)
        return fn

    def on_panel_closed(self, fn):
        """`fn(params)` for `panel/didClose`: one of your panels closed."""
        self._listeners.setdefault("panel/didClose", []).append(fn)
        return fn

    def _listen_panels(self):
        """Pass on what Chad says about panels opened or served here (once)."""
        if self._panels_heard:
            return
        self._panels_heard = True
        panels = self._panels

        def resync(params):
            panel = panels.of(params)
            if panel:
                panel.resync()

        def refused(params):
            self.log(f"panel {params.get('handle')}: Chad didn't show the last update: {params.get('message')}")
            panel = panels.of(params)
            if panel:
                panel.sender.resync()

        def event(params):
            panel = panels.of(params)
            if not isinstance(params.get("id"), str) or not isinstance(params.get("kind"), str):
                return
            if panel:
                panel.dispatch(params)
            elif params.get("ack"):
                # Heard by `on_panel_event` only.
                self.notify("panel/eventResult", {k: params[k] for k in ("handle", "seq", "window") if k in params})

        def closed(params):
            panel = panels.remove(params)
            if panel:
                panel.gone()

        def load_more(params):
            panel = panels.of(params)
            if panel is None:
                raise UserError(f"no open panel {params.get('handle')!r}")
            return panel.load_more(params)

        for name, fn in (("resync", resync), ("refused", refused), ("event", event), ("didClose", closed)):
            self._listeners.setdefault("panel/" + name, []).append(fn)
        self._handlers["panel/loadMore"] = (load_more, True, False)

    def write_new(self, path, text, open_it=True, exist_ok=False):
        """Create a file (never overwrite one unless `exist_ok`), and its
        folders; open it."""
        if os.path.exists(path) and not exist_ok:
            raise UserError(f"{os.path.basename(path)} already exists")
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        if open_it:
            self.request("editor/open", {"path": path})
        return path

    # ------------------------------------------------------------ tasks

    def run_task(self, key, label, command, cwd=None, env=None, channel=None, matcher=None, on_exit=None,
                 reveal=None, progress=None, clear=None, stop_command=None):
        """Run a command as a Chad task (`task/run`: Stop button, process
        group, output channel; `matcher` problem matchers turn its output
        into Problems, replaced by the next run of `key`). `command` is an
        argv (quoted safely) or a shell line. `on_exit(params)` gets
        `task/exited`'s params on a thread of its own; `progress` a title
        for a progress card (Cancel stops the task).

        On a Chad without tasks it runs as our own process, its output in
        `channel` (stdin closed), and on_exit gets {"code"}."""
        argv = command if isinstance(command, (list, tuple)) else None
        cwd = cwd or self.root
        if not self.cap("tasks"):
            if argv is None:
                argv = ["cmd", "/D", "/S", "/C", command] if os.name == "nt" else ["/bin/sh", "-c", command]
            return self.run_process(label, list(argv), cwd, env, on_exit, channel, stop_command=stop_command)
        if on_exit:
            self._task_exits[key] = on_exit
        else:
            self._task_exits.pop(key, None)
        params = {"key": key, "label": label, "command": quote(argv) if argv is not None else command,
                  "cwd": cwd, "env": {k: str(v) for k, v in (env or {}).items()}, "channel": channel or self.channel,
                  "reveal": bool(self.setting(self.show_output_setting, True)) if reveal is None else bool(reveal)}
        if clear is not None:
            params["clear"] = bool(clear)
        matcher = self.matchers(matcher)
        if matcher:
            params["problemMatcher"] = matcher
        try:
            result = self.request("task/run", params)
        except UserError:
            self._task_exits.pop(key, None)
            raise
        old = self._task_progress.pop(key, None)
        if old:
            old.end()
        if progress:
            self._task_progress[key] = self.progress(progress, token=f"task:{key}", cancellable=True,
                                                     on_cancel=lambda: self.stop_task(key))
        return result

    def run_task_wait(self, key, label, command, cwd=None, timeout=None, **kwargs):
        """run_task, then wait for it to end: `task/exited`'s params
        ({"code", "stopped", "problems"}; {"code"} for our own process)."""
        done = threading.Event()
        box = {}
        then = kwargs.pop("on_exit", None)

        def finished(params):
            box.update(params or {})
            done.set()
            if then:
                then(params)

        self.run_task(key, label, command, cwd, on_exit=finished, **kwargs)
        if not done.wait(timeout):
            raise UserError(f"{label} took longer than {timeout} s")
        return box

    def stop_task(self, key):
        """`task/stop` (and our own process, if that's what runs)."""
        stopped = False
        if self.cap("tasks"):
            try:
                stopped = bool((self.request("task/stop", {"key": key}) or {}).get("stopped"))
            except UserError as err:
                self.log(f"task/stop {key}: {err}")
        return self.stop_child() or stopped

    def _task_exited(self, params):
        key = params.get("key")
        progress = self._task_progress.pop(key, None)
        if progress:
            progress.end()
        callback = self._task_exits.pop(key, None)
        if callback:
            spawn(callback, params)

    def run_process(self, label, argv, cwd, env=None, on_exit=None, channel=None, stdin_text=None,
                    stop_command=None, clear=True):
        """Our own runner (a Chad without tasks): one child at a time, its
        output streamed to `channel`, `[label: exit N]` at the end."""
        channel = channel or self.channel
        self.stop_child()
        if clear:
            self.clear_output(channel)
        self.out(f"$ {display(argv)}\n", "info", channel)
        self.show_output(channel)
        self.status(self.name, label, icon="", spinner=True, command=stop_command,
                    tooltip="Click to stop" if stop_command else None)
        full_env = dict(os.environ)
        full_env.update({k: str(v) for k, v in (env or {}).items()})
        try:
            child = subprocess.Popen(argv, cwd=cwd, env=full_env,
                                     stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **own_group())
        except OSError as err:
            self.status(self.name, None)
            raise UserError(f"Could not start {argv[0]}: {err}")
        self.state["child"] = child
        if stdin_text is not None and child.stdin is not None:
            try:
                child.stdin.write(stdin_text.encode("utf-8"))
                child.stdin.close()
            except OSError:
                pass

        stdout = child.stdout
        assert stdout is not None  # stdout=PIPE

        def pump():
            for raw in iter(stdout.readline, b""):
                self.out(strip_ansi(raw.decode("utf-8", "replace")), "stdout", channel)
            code = child.wait()
            if self.state["child"] is child:
                self.state["child"] = None
                self.status(self.name, None)
            self.out(f"[{label}: exit {code}]\n", "info" if code == 0 else "error", channel)
            if on_exit:
                on_exit({"code": code})

        spawn(pump)
        return {"pid": child.pid}

    def stop_child(self):
        """Stop our own runner's process; whether one was running."""
        child = self.state["child"]
        self.state["child"] = None
        if child is None or child.poll() is not None:
            return False
        stop_process(child)
        return True

    # ------------------------------------------------------------ terminals

    def open_terminal(self, key, command=None, title=None, cwd=None, env=None, reveal=True, focus=False,
                      restart=False, keep_open=False):
        """`terminal/create` (shown again if open). UserError on a Chad
        without terminals: check `cap("terminals")` to fall back."""
        if not self.cap("terminals"):
            raise UserError("This Chad has no plugin terminals: update Chad")
        params = {"key": key, "cwd": cwd or self.root, "reveal": reveal, "focus": focus, "restart": restart}
        if command:
            params["command"] = list(command)
        if title:
            params["title"] = title
        if env:
            params["env"] = {k: str(v) for k, v in env.items()}
        if keep_open:
            params["keepOpen"] = True
        return self.request("terminal/create", params)

    def send_to_terminal(self, key, text, newline=True, bracketed=None):
        params = {"key": key, "text": text, "newline": newline}
        if bracketed is not None:
            params["bracketed"] = bracketed
        return self.request("terminal/send", params)

    # ------------------------------------------------------------ publishing

    def set_variables(self, variables, force=False):
        """`variables/set` when Chad has it and they changed; True if sent."""
        with self.publish_lock:
            if not self.cap("variables") or (not force and self._published.get("variables") == variables):
                return False
            self._published["variables"] = dict(variables)
            self.notify("variables/set", {"variables": variables})
            return True

    def set_environment(self, variables, description=None, clear=True, force=False):
        """`environment/set` when Chad has it and it changed. `variables`:
        name -> {"value", "op"?, "separator"?} (or a plain string value)."""
        changes = {k: ({"value": v} if isinstance(v, str) else v) for k, v in variables.items()}
        params = {"clear": clear, "variables": changes}
        if description:
            params["description"] = description
        with self.publish_lock:
            if not self.cap("environment") or (not force and self._published.get("environment") == params):
                return False
            self._published["environment"] = params
            self.notify("environment/set", params)
            return True

    def set_context(self, key, value):
        if self.cap("contexts"):
            self.notify("context/set", {"key": key, "value": value})

    # ------------------------------------------------------------ tests and coverage

    def tests_changed(self, runner=None, files=None):
        if not self.cap("testDiscovery"):
            return False
        params = {}
        if runner:
            params["runner"] = runner
        if files:
            params["files"] = list(files)
        self.notify("tests/changed", params)
        return True

    def publish_coverage(self, path, covered=(), uncovered=(), partial=(), source=None):
        """One file's coverage (0-based lines); `covered=None` clears it."""
        if not self.cap("coverage"):
            return False
        lines = None if covered is None else {"covered": sorted(covered), "uncovered": sorted(uncovered),
                                              "partial": sorted(partial)}
        params = {"path": path, "lines": lines}
        if source:
            params["source"] = source
        self.notify("coverage/publish", params)
        return True

    def load_coverage(self, file, format=None, root=None, replace=True):
        """Chad reads an LCOV / Cobertura report and shows it."""
        if not self.cap("coverage"):
            return False
        params = {"file": file, "replace": replace}
        if format:
            params["format"] = format
        if root:
            params["root"] = root
        self.notify("coverage/load", params)
        return True

    # ------------------------------------------------------------ files

    def watch_files(self, watch_id, globs):
        """`files/watch` (beyond `[process] watch`); False on an older Chad."""
        if not self.cap("fileWatch"):
            return False
        try:
            self.request("files/watch", {"id": watch_id, "globs": list(globs)})
            return True
        except UserError as err:
            self.log(f"files/watch {watch_id}: {err}")
            return False

    def on_files(self, fn, dedupe_saves=True):
        """fn(paths, overflow) for `files/didChange` (and, with
        `dedupe_saves`, saves: `document/didSave` is passed on at once and
        the watcher's echo of it skipped)."""
        self._files_hooks.append((fn, dedupe_saves))
        return fn

    def _did_save(self, params):
        path = params.get("path") or ""
        now = time.monotonic()
        for old in [p for p, at in self._recent_saves.items() if now - at > SAVE_ECHO_SECONDS]:
            del self._recent_saves[old]
        self._recent_saves[path] = now
        for fn, dedupe in self._files_hooks:
            if dedupe and path:
                self._call(fn, [path], False)

    def _files_changed(self, params):
        overflow = bool(params.get("overflow"))
        now = time.monotonic()
        paths, fresh = [], []
        for change in params.get("changes") or []:
            path = change.get("path") if isinstance(change, dict) else None
            if not isinstance(path, str):
                continue
            paths.append(path)
            saved = self._recent_saves.pop(path, None)
            if saved is not None and now - saved <= SAVE_ECHO_SECONDS:
                continue  # the save Chad told us about already
            fresh.append(path)
        for fn, dedupe in self._files_hooks:
            chosen = fresh if dedupe else paths
            if chosen or overflow:
                self._call(fn, chosen, overflow)

    def _call(self, fn, *args):
        try:
            fn(*args)
        except Exception as err:  # noqa: BLE001 - a hook never ends the loop
            self.log(f"{getattr(fn, '__name__', fn)}: {err!r}")
            traceback.print_exc(file=sys.stderr)

    # ------------------------------------------------------------ services

    def service_request(self, service, method, params=None, timeout_ms=None):
        """Call `method` of `service`, provided by a plugin you list in
        `requires` / `optional`, and wait for its answer (worker threads
        only). `timeout_ms`: how long the provider may take (default
        `[[uses]] timeout`, else 120 s; at most 600 s). Errors raise
        RequestError: code -32010 (`is_service_unavailable`) means no
        provider is there, so degrade; `service_error_reason(err)` says why.
        `chad plugin types --lang python` makes a typed client over this."""
        body = {"service": service, "method": method}
        if params is not None:
            body["params"] = params
        if timeout_ms is not None:
            body["timeoutMs"] = timeout_ms
        return self.request(SERVICE_REQUEST, body)

    def service_list(self, all=False, schemas=False):
        """The services you can call, each with its provider and version
        (`{"services": [...]}`); `all=True`: every service here, saying
        whether you can (`callable`, `why`); `schemas=True` adds schemas."""
        body = {}
        if all:
            body["all"] = True
        if schemas:
            body["schemas"] = True
        return self.request(SERVICE_LIST, body)

    def service_notify(self, service, method, params=None):
        """A message to the provider of `service` (after a first `service_request`)."""
        body = {"service": service, "method": method}
        if params is not None:
            body["params"] = params
        self.notify(SERVICE_NOTIFY, body)

    # ------------------------------------------------------------ language servers

    def lsp_request(self, path, method, params=None, server=None, timeout=None):
        """`languageServer/request` to the server of `path`: its result."""
        body = {"path": path, "method": method, "params": params if params is not None else {}}
        if server:
            body["server"] = server
        reply = self.request("languageServer/request", body, timeout)
        return (reply or {}).get("result") if isinstance(reply, dict) else reply

    def client_command(self, *ids):
        """Decorator: fn(arguments, params) handles a server's client
        command (`client_commands` in the manifest)."""
        def register(fn):
            for command_id in ids:
                self._client_commands[command_id] = fn
            return fn
        return register

    # ------------------------------------------------------------ tools

    def offer_install(self, name, install, why=None, level="warning", once=None, on_done=None, text=None):
        """`name` is missing: a notification with Install; when chosen, the
        install runs as a task with progress, then `on_done(code)`. `install`:
        {"command": argv or line, "cwd"?, "env"?, "label"?} or a callable
        that starts it. True when the install started."""
        choice = self.notify_user(text or f"`{name}` isn't installed.",
                                  [{"title": "Install", "value": "install", "primary": True}, {"title": "Not now"}],
                                  level=level, detail=why, once=once)
        if choice != "install":
            return False
        if callable(install):
            install()
            return True
        label = install.get("label") or f"Install {name}"

        def finished(params):
            code = params.get("code")
            if code == 0:
                self.message(f"Installed {name}")
            elif not params.get("stopped"):
                self.message(f"Installing {name} failed (exit {code}): see Output › {self.channel}", "error")
            if on_done:
                on_done(code)

        self.run_task("install:" + name, label, install["command"], install.get("cwd"), install.get("env"),
                      matcher=None, on_exit=finished, progress=f"Installing {name}", reveal=True)
        return True

    def require_tool(self, name, find, install=None, why=None, hint=None, on_done=None):
        """The tool's path, from `find()`. Missing: offer to install it (see
        offer_install) and raise Cancelled, so the command stops quietly;
        nothing to offer (or an older Chad): UserError with `hint`."""
        path = find() if callable(find) else find
        if path:
            return path
        if install and self.cap("notify"):
            self.offer_install(name, install, why, on_done=on_done)
            raise Cancelled()
        raise UserError(f"{name} not found" + (f". {hint}" if hint else ""))

    # ------------------------------------------------------------ registration

    def command(self, command_id, answer_first=False):
        """Decorator: fn(context, args) runs `command_id`. `answer_first`:
        answer at once (long work reports by itself; errors become messages)."""
        def register(fn):
            self.commands[command_id] = fn
            if answer_first:
                self.answer_first.add(command_id)
            return fn
        return register

    def handle(self, method, thread=True, raw=False):
        """Decorator for a host request: fn(params) -> result (raw:
        fn(msg_id, params), answering itself). UserError answers -32000 with
        its message; Cancelled answers null."""
        def register(fn):
            self._handlers[current_name(method)] = (fn, thread, raw)
            return fn
        return register

    def provide(self, kind, thread=True):
        """Decorator answering `provide/<kind>` (a [[providers]] kind:
        "variable", "tasks", "debug.configurations"…): fn(params) -> the
        answer (None: nothing from me). params has `provider` ({kind, for?})
        and `context`."""
        return self.handle(provide_method(kind), thread)

    def provider_changed(self, kind, for_=None):
        """`provider/changed`: answers of `kind` (for `for_`, or all) are stale."""
        params = {"kind": kind}
        if for_ is not None:
            params["for"] = for_
        self.notify("provider/changed", params)

    def test_result(self, item, state, **extra):
        """`tests/result`: one test of a run you carry out (`provide/testRun`
        answered `{"handled": True}`); `state` is queued, running, passed,
        failed, errored or skipped; `extra`: file, message, durationMs, line,
        output."""
        self.notify("tests/result", {"item": item, "state": state, **extra})

    def test_end(self, success=True):
        """`tests/end`: the run you carried out is over."""
        self.notify("tests/end", {"success": success})

    def state_get(self, key, global_=False):
        """`state/get`: the value under `key` (None: nothing)."""
        return self.request("state/get", {"key": key, "scope": "global" if global_ else "project"})

    def state_set(self, key, value, global_=False):
        """`state/set`: keep `value` under `key` (None removes; 1 MB per scope)."""
        self.request("state/set", {"key": key, "value": value, "scope": "global" if global_ else "project"})

    def on(self, method):
        """Decorator for a host notification: fn(params), on the loop thread
        (keep it quick, or spawn)."""
        def register(fn):
            self._listeners.setdefault(current_name(method), []).append(fn)
            return fn
        return register

    def on_initialize(self, fn=None, thread=True):
        def register(f):
            self._init_hooks.append((f, thread))
            return f
        return register(fn) if fn else register

    def on_settings(self, fn):
        self._settings_hooks.append(fn)
        return fn

    def on_shutdown(self, fn):
        self._shutdown_hooks.append(fn)
        return fn

    def on_debug_resolve(self, fn, wait=None):
        """`debug/resolveConfiguration`: fn(params) -> configuration or None.
        UserError: said, launch dropped; Cancelled: dropped quietly; other
        errors: answered as an error (Chad launches it as written).
        `wait` seconds (a build): past it, answer None and, when fn
        finishes, start the session itself with `debug/start`."""
        def handler(msg_id, params):
            box = {"done": threading.Event(), "result": None, "error": None, "fail": None, "late": False}

            def work():
                try:
                    box["result"] = fn(params)
                except Cancelled:
                    box["result"] = None
                except UserError as err:
                    box["error"] = str(err)
                except Exception as err:  # noqa: BLE001
                    traceback.print_exc(file=sys.stderr)
                    box["fail"] = f"{self.title} plugin error: {err}"
                box["done"].set()
                if box["late"]:
                    if box["result"] is not None:
                        try:
                            self.request("debug/start", {"adapter": params.get("adapter"),
                                                         "configuration": box["result"]})
                        except UserError as err:
                            self.message(str(err), "error")
                    elif box["error"] or box["fail"]:
                        self.message(box["error"] or box["fail"], "error")

            if wait is None:
                work()
            else:
                spawn(work)
                if not box["done"].wait(wait):
                    box["late"] = True
                    self.respond(msg_id, None)
                    self.message("Still building: the debugger starts when the build is done")
                    return
            if box["fail"]:
                self.respond_error(msg_id, -32000, box["fail"])
            elif box["error"]:
                self.message(box["error"], "error")
                self.respond(msg_id, None)
            else:
                self.respond(msg_id, box["result"])

        self._handlers["provide/debugResolve"] = (handler, True, True)
        return fn

    # ------------------------------------------------------------ the loop

    def execute(self, msg_id, params):
        """`command/execute` on a worker thread."""
        command = params.get("command")
        fn = self.commands.get(command)
        if fn is None:
            self.respond_error(msg_id, -32601, f"Unknown command {command}")
            return
        answered = command in self.answer_first
        if answered:
            self.respond(msg_id, None)
        try:
            fn(params.get("context") or {}, params.get("args"))
            if not answered:
                self.respond(msg_id, None)
        except Cancelled:
            if not answered:
                self.respond(msg_id, None)
        except UserError as err:
            if answered:
                self.message(str(err), "error")
            else:
                self.respond_error(msg_id, -32000, str(err))
        except Exception as err:  # noqa: BLE001 - report, never crash the loop
            self.log(f"{command}: {err!r}")
            traceback.print_exc(file=sys.stderr)
            text = f"{self.title} plugin error: {err}"
            if answered:
                self.message(text, "error")
            else:
                self.respond_error(msg_id, -32000, text)

    def _answer(self, fn, raw, msg_id, params):
        try:
            if raw:
                fn(msg_id, params)
            else:
                self.respond(msg_id, fn(params))
        except Cancelled:
            self.respond(msg_id, None)
        except UserError as err:
            self.respond_error(msg_id, -32000, str(err))
        except Exception as err:  # noqa: BLE001
            self.log(f"{err!r}")
            traceback.print_exc(file=sys.stderr)
            self.respond_error(msg_id, -32000, f"{self.title} plugin error: {err}")

    def _client_command(self, msg_id, params):
        command = params.get("command")
        fn = self._client_commands.get(command)
        if fn is None:
            for pattern, candidate in self._client_commands.items():
                if pattern.endswith("*") and str(command).startswith(pattern[:-1]):
                    fn = candidate
                    break
        if fn is None:
            self.respond_error(msg_id, -32601, f"Unknown client command {command}")
            return
        self._answer(lambda p: fn(p.get("arguments") or [], p), False, msg_id, params)

    def initialize(self, params):
        self.state["root"] = params.get("projectRoot") or self.state["root"]
        self.state["settings"] = params.get("settings") or {}
        caps = params.get("capabilities")
        self.state["capabilities"] = caps if isinstance(caps, dict) else {}
        self.state["plugin_dir"] = params.get("pluginDir") or self.state["plugin_dir"]
        self.state["chad_version"] = params.get("chadVersion")
        project = params.get("project")
        self.state["trusted"] = project.get("trusted", True) is not False if isinstance(project, dict) else True
        self.state["variables"] = dict(params.get("variables") or {})
        self._panels.many = isinstance(params.get("window"), int)
        info = params.get("plugin")
        self.state["plugin_data"] = (info.get("data") or None) if isinstance(info, dict) else None

    def dispatch(self, msg):
        """Handle one message; False to stop the loop."""
        method, msg_id = msg.get("method"), msg.get("id")
        # An older Chad sends the names from before API 1.0.
        method = current_name(method) if method is not None else None
        params = msg.get("params")
        if not isinstance(params, dict):
            params = {}
        if method is None:
            self.conn.on_response(msg)
            return True
        ABOUT.set(about(params))
        if method == "initialize":
            self.initialize(params)
            # `api`: this SDK speaks the 1.0 method names.
            result = {"name": self.name, "version": self.version, "api": API}
            # `$/ping` is answered in order with Chad's other messages
            # (below): Chad notices within seconds when we stop handling them.
            caps = {"ping": True, "eventResult": True, "origin": True, **self.result_capabilities}
            result["handles"] = caps
            result["capabilities"] = caps
            self.respond(msg_id, result)
            for fn, thread in self._init_hooks:
                spawn(self._call, fn, params) if thread else self._call(fn, params)
            return True
        if method == "exit":
            return False
        if method == "$/ping" and msg_id is None:
            self.notify("$/pong", {"seq": params.get("seq")})
            return True
        if method == "shutdown":
            self.shutdown()
            if msg_id is not None:
                self.respond(msg_id, None)
            return True
        if method == "commands/execute" and msg_id is not None:
            spawn(self.execute, msg_id, params)
            return True
        if method in self._handlers and msg_id is not None:
            fn, thread, raw = self._handlers[method]
            if thread:
                spawn(self._answer, fn, raw, msg_id, params)
            else:
                self._answer(fn, raw, msg_id, params)
            return True
        if method == "languageServer/clientCommand" and msg_id is not None:
            spawn(self._client_command, msg_id, params)
            return True
        if method == "settings/didChange":
            self.state["settings"] = params.get("settings") or {}
            for fn in self._settings_hooks:
                self._call(fn, self.state["settings"])
        elif method == "variables/didChange":
            self.state["variables"].update(params.get("variables") or {})
        elif method == "workspace/didChangeTrust":
            self.state["trusted"] = params.get("trusted", True) is not False
        elif method == "task/exited":
            self._task_exited(params)
        elif method == "document/didSave":
            self._did_save(params)
        elif method == "files/didChange":
            self._files_changed(params)
        elif method == "ui/progress/cancel":
            progress = self._progress.get(params.get("token"))
            if progress:
                progress._cancel()
        listeners = self._listeners.get(method)
        if listeners:
            for fn in listeners:
                self._call(fn, params)
            if msg_id is not None:  # a request we only listen to (languageServer/didReceive)
                self.respond(msg_id, None)
            return True
        if msg_id is not None and method not in ("settings/didChange", "task/exited", "document/didSave",
                                                 "files/didChange", "ui/progress/cancel"):
            self.respond_error(msg_id, -32601, f"Unknown method {method}")
        return True

    def shutdown(self):
        """Stop what we started (once): our process, the shutdown hooks."""
        if getattr(self, "_shut_down", False):
            return
        self._shut_down = True
        self.stop_child()
        for fn in self._shutdown_hooks:
            self._call(fn)

    def run(self):
        """Read and handle messages until `exit` or the end of input."""
        try:
            while True:
                msg = self.conn.read()
                if msg is None:
                    break
                if msg is INVALID:
                    continue
                if not self.dispatch(msg):
                    break
        finally:
            self.shutdown()
            self.conn.cancel_all()


__all__ = ["Cancelled", "Plugin", "Progress", "RequestError", "UserError", "spawn"]
