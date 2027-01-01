"""Testing a plugin program: a fake Chad host that runs it and speaks
JSON-RPC to it, plus temp-folder helpers. Standard library only.

    host = FakeHost(program="bin/my_plugin.py", root=tmp, plugin_id="mine")
    host.initialize({"show_output": False}, {"tasks": True})
    reply = host.command("mine.build", {"projectRoot": tmp})
    host.plugin_requests("task/run")   # what it asked Chad
    host.close()
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from typing import Any, ClassVar

from .testing_panels import UI_KIT, PanelHost, PanelRefusal


def frame(message, header="Content-Length"):
    body = json.dumps(message).encode("utf-8") if not isinstance(message, bytes) else message
    return f"{header}: {len(body)}\r\n\r\n".encode("ascii") + body


class HostError(Exception):
    """Raise from a handler to answer the plugin's request with an error."""

    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


def default_handlers():
    """Answers for the requests most programs make; override per test.
    `state/*` and `secrets/*` keep what the plugin stores (per scope / name);
    `secrets/prompt` is cancelled, `workspace/requestTrust` says no."""
    state, secrets = {}, {}

    def state_set(p):
        if p.get("value") is None:
            state.pop((p.get("scope") or "project", p.get("key")), None)
        else:
            state[(p.get("scope") or "project", p.get("key"))] = p.get("value")

    def secret_set(p):
        secrets[p.get("name")] = p.get("value")

    def secret_delete(p):
        secrets.pop(p.get("name"), None)

    handlers = {
        "state/get": lambda p: state.get((p.get("scope") or "project", p.get("key"))),
        "state/set": state_set,
        "secrets/get": lambda p: {"value": secrets[p["name"]]} if p.get("name") in secrets else None,
        "secrets/set": secret_set,
        "secrets/delete": secret_delete,
        "secrets/prompt": lambda p: None,
        "settings/set": lambda p: None,
        "auth/getSession": lambda p: None,
        "auth/getAccounts": lambda p: [],
        "auth/offerKey": lambda p: {"accepted": False},
        "workspace/requestTrust": lambda p: {"trusted": False},
        "diagnostics/get": lambda p: {"items": [], "total": 0, "capped": False},
        "scm/status": lambda p: {"detached": False, "ahead": 0, "behind": 0, "files": [], "total": 0,
                                 "capped": False, "repositories": []},
        "scm/diff": lambda p: {"path": p.get("path"), "staged": p.get("staged") is True, "diff": "",
                               "binary": False, "truncated": False},
        "scm/log": lambda p: {"commits": [], "capped": False},
        "agent/start": lambda p: {"thread": "thread-1", "provider": "fake"},
        "agent/open": lambda p: None,
        "env/clipboardRead": lambda p: None,
        "env/clipboardWrite": lambda p: None,
        "env/openExternal": lambda p: True,
        "editor/insertSnippet": lambda p: {"applied": True},
        "editor/locale": lambda p: {"locale": "en", "language": "en"},
        "panel/open": lambda p: {"handle": f"panel-{p.get('panel')}-{p.get('key') or 0}"},
    }
    handlers.update({
        "editor/saveAll": lambda p: None,
        "editor/document": lambda p: None,
        "editor/open": lambda p: None,
        "editor/openText": lambda p: None,
        "editor/peek": lambda p: {"shown": True},
        "commands/execute": lambda p: None,
        "picker/open": lambda p: None,
        "task/run": lambda p: {"key": p.get("key"), "pid": 1},
        "task/stop": lambda p: {"stopped": True},
        "task/list": lambda p: {"tasks": []},
        "terminal/create": lambda p: {"key": p.get("key"), "pid": 1},
        "terminal/send": lambda p: {"sent": True},
        "files/watch": lambda p: None,
        "files/unwatch": lambda p: None,
        "debug/start": lambda p: None,
        "ui/input": lambda p: None,
        "ui/pickColor": lambda p: None,
        "ui/notify": lambda p: None,
        "service/request": unavailable,
        # Nothing provided unless a test answers `service/list` itself.
        "service/list": lambda p: {"services": []},
    })
    return handlers


def unavailable(params):
    service = params.get("service") if isinstance(params, dict) else None
    raise HostError(-32010, f"service unavailable: no plugin provides {service or 'it'} here",
                    {"service": service or "", "missing": [], "required": False, "reason": "notListed"})


ALL_CAPABILITIES = {
    "tasks": True, "variables": True, "environment": True, "services": True, "terminals": True,
    "notify": True, "progress": True, "uiKit": UI_KIT,
    "dynamicMenus": True, "settingsSet": True, "diagnosticsRead": True, "scm": True, "clipboard": True,
    "openExternal": True, "insertSnippet": True, "secrets": True, "inlineContext": {"version": 1},
    "statusFeatures": ["priority", "align", "short", "menu", "markdownTooltip"],
    "testDiscovery": True, "testParse": True, "coverage": True,
    "debug": True, "fileWatch": True, "languageServerMessages": True, "contexts": True,
    "problemMatchers": ["$gcc", "$tsc", "$tsc-watch", "$eslint-stylish", "$python", "$pytest", "$rustc"],
    "menus": ["editor", "explorer", "tab", "editor_title", "view_title", "view_item"],
}


class FakeConnection:
    """A stand-in for `Plugin.conn` to test helpers in process (no program):
    `plugin.conn = FakeConnection()`, then read `notifications` / `requests`
    (lists of (method, params)); `answers` maps a method to a result or a
    fn(params) (default answers come from `default_handlers`)."""

    def __init__(self, answers=None):
        self.notifications = []
        self.requests = []
        self.answers = default_handlers()
        self.answers.update(answers or {})

    def notify(self, method, params=None):
        self.notifications.append((method, params))

    def request(self, method, params=None, timeout=None):
        self.requests.append((method, params))
        if method not in self.answers:
            raise RuntimeError(f"no answer for {method}")
        answer = self.answers[method]
        return answer(params) if callable(answer) else answer

    def sent(self, method):
        """The params of every notification or request of `method`, in order."""
        return [p for m, p in self.notifications + self.requests if m == method]


class FakeHost(PanelHost):
    """Runs the plugin program and plays Chad: answers its requests with
    `handlers` (method -> fn(params) returning a result or raising
    HostError) and records everything it sends. UI kit panels
    (`panel_tree`, `click`, `show_panel`...) follow Chad's own rules."""

    def __init__(self, program, root, env=None, cwd=None, handlers=None, data_dir=None, plugin_id=None,
                 python=None, argv=None):
        super().__init__()
        self.root = root
        self.handlers = default_handlers()
        self.handlers["panel/open"] = self._panel_open
        self.handlers.update(handlers or {})
        self.received = []          # every message from the plugin, in order
        self.requests = []          # (method, params) of plugin -> host requests
        self.cond = threading.Condition()
        self.responses = {}
        self.write_lock = threading.Lock()
        self.next_id = 1000
        self.stderr = []
        full_env = dict(os.environ)
        full_env.pop("VIRTUAL_ENV", None)
        data = data_dir or os.path.join(root, ".chad-data")
        if plugin_id:
            full_env["CHAD_PLUGIN_DATA"] = os.path.join(data, "plugin-data", plugin_id)
        full_env["CHAD_SERVERS_DIR"] = os.path.join(data, "servers")
        full_env.update(env or {})
        command = argv or [python or sys.executable, program]
        self.proc = subprocess.Popen(command, cwd=cwd or root, env=full_env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()

    def _panel_open(self, params):
        try:
            return self.open_panel(params)
        except PanelRefusal as err:
            raise HostError(-32000, str(err)) from None

    # ------------------------------------------------------------ io

    def _read_stderr(self):
        stderr = self.proc.stderr
        assert stderr is not None  # stderr=PIPE
        for line in iter(stderr.readline, b""):
            self.stderr.append(line.decode("utf-8", "replace"))

    def _read(self):
        stream = self.proc.stdout
        assert stream is not None  # stdout=PIPE
        while True:
            length = None
            while True:
                line = stream.readline()
                if not line:
                    with self.cond:
                        self.cond.notify_all()
                    return
                line = line.strip()
                if not line:
                    if length is not None:
                        break
                    continue
                name, _, value = line.decode("ascii").partition(":")
                if name.lower() == "content-length":
                    length = int(value)
            message = json.loads(stream.read(length).decode("utf-8"))
            if str(message.get("method")).startswith("panel/") and "id" not in message:
                self.panel_message(message["method"], message.get("params") or {})
            with self.cond:
                self.received.append(message)
                if "method" not in message:
                    self.responses[message.get("id")] = message
                self.cond.notify_all()
            if "method" in message and "id" in message:
                self.requests.append((message["method"], message.get("params")))
                threading.Thread(target=self._answer, args=(message,), daemon=True).start()

    def _answer(self, message):
        handler = self.handlers.get(message["method"])
        reply = {"jsonrpc": "2.0", "id": message["id"]}
        if handler is None:
            reply["error"] = {"code": -32601, "message": "method not found: " + message["method"]}
        else:
            try:
                reply["result"] = handler(message.get("params"))
            except HostError as err:
                reply["error"] = {"code": err.code, "message": err.message}
                if err.data is not None:
                    reply["error"]["data"] = err.data
        self.send(reply)

    def send_raw(self, data):
        with self.write_lock:
            stdin = self.proc.stdin
            assert stdin is not None  # stdin=PIPE
            try:
                stdin.write(data)
                stdin.flush()
            except (BrokenPipeError, OSError):
                pass

    def send(self, message):
        self.send_raw(frame(message))

    # ------------------------------------------------------------ rpc

    def notify(self, method, params=None):
        self.send({"jsonrpc": "2.0", "method": method, "params": params})

    def request(self, method, params=None, timeout=15):
        self.next_id += 1
        msg_id = self.next_id
        self.send({"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params})
        return self.wait_response(msg_id, timeout)

    def wait_response(self, msg_id, timeout=15):
        deadline = time.time() + timeout
        with self.cond:
            while msg_id not in self.responses:
                left = deadline - time.time()
                if left <= 0 or self.proc.poll() is not None and msg_id not in self.responses:
                    raise AssertionError("no answer to request {!r}; stderr:\n{}".format(msg_id, "".join(self.stderr)))
                self.cond.wait(min(left, 0.2))
            return self.responses[msg_id]

    def initialize(self, settings=None, capabilities=None, root=None, plugin_dir=None):
        params = {"protocolVersion": 1, "projectRoot": root or self.root, "settings": settings or {}}
        if capabilities is not None:
            params["capabilities"] = capabilities
        if plugin_dir:
            params["pluginDir"] = plugin_dir
        if self.app_scope:
            params["window"] = 1
        reply = self.request("initialize", params)
        assert "result" in reply, reply
        self.answers_events = ((reply["result"] or {}).get("handles") or {}).get("eventResult") is True
        return reply

    def command(self, command, context=None, args=None, timeout=20):
        params = {"command": command, "context": context or {}}
        if args is not None:
            params["args"] = args
        return self.request("commands/execute", params, timeout)

    # ------------------------------------------------------------ inspection

    def wait_for(self, predicate, timeout=10, start=0):
        """The first message (from index `start`) for which predicate holds."""
        deadline = time.time() + timeout
        with self.cond:
            while True:
                for message in self.received[start:]:
                    if predicate(message):
                        return message
                left = deadline - time.time()
                if left <= 0:
                    raise AssertionError("timed out waiting; got:\n" + "\n".join(
                        json.dumps(m)[:300] for m in self.received[start:]) + "\nstderr:\n" + "".join(self.stderr))
                self.cond.wait(min(left, 0.2))

    def wait_notification(self, method, predicate=None, timeout=10, start=0):
        message = self.wait_for(lambda m: m.get("method") == method and "id" not in m
                                and (predicate is None or predicate(m.get("params") or {})), timeout, start)
        return message.get("params")

    def wait_request(self, method, predicate=None, timeout=10, start=0):
        message = self.wait_for(lambda m: m.get("method") == method and "id" in m
                                and (predicate is None or predicate(m.get("params") or {})), timeout, start)
        return message.get("params")

    def notifications(self, method):
        with self.cond:
            return [m["params"] for m in self.received if m.get("method") == method and "id" not in m]

    def plugin_requests(self, method):
        return [p for m, p in list(self.requests) if m == method]

    def output(self, channel, start=0):
        with self.cond:
            return [m["params"]["text"] for m in self.received[start:]
                    if m.get("method") == "output/append" and m["params"].get("channel") == channel]

    def wait_output(self, channel, needle, timeout=10, start=0):
        return self.wait_for(lambda m: m.get("method") == "output/append"
                             and m["params"].get("channel") == channel
                             and needle in m["params"].get("text", ""), timeout, start)

    def mark(self):
        with self.cond:
            return len(self.received)

    def close(self):
        """End the program. AssertionError when a panel's last update had problems no test
        asked about (`panel_problems`)."""
        unread = self.unread_problems()
        self._end()
        if unread:
            raise AssertionError(unread)

    def _end(self):
        if self.proc.poll() is None:
            try:
                self.request("shutdown", None, timeout=5)
            except AssertionError:
                pass
            self.notify("exit")
            try:
                if self.proc.stdin is not None:
                    self.proc.stdin.close()
            except OSError:
                pass
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        for stream in (self.proc.stdout, self.proc.stderr, self.proc.stdin):
            if stream is None:
                continue
            try:
                stream.close()
            except (OSError, ValueError):
                pass


class TempDirTest(unittest.TestCase):
    """Gives each test `self.tmp` (removed afterwards) and `self.write`."""

    prefix = "chad-plugin-test-"

    def setUp(self):
        super().setUp()
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix=self.prefix))
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def write(self, rel, text="", base=None):
        path = os.path.join(base or self.tmp, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        return path


class HostTest(TempDirTest):
    """`self.start()` runs `program` against a project in `self.root`."""

    program = None
    plugin_id = None
    capabilities: ClassVar[dict[str, Any]] = ALL_CAPABILITIES
    settings: ClassVar[dict[str, Any]] = {}

    def setUp(self):
        super().setUp()
        self.root = os.path.join(self.tmp, "project")
        os.makedirs(self.root, exist_ok=True)

    def start(self, settings=None, capabilities: str | dict[str, Any] | None = "default", handlers=None,
              env=None, cwd=None):
        host = FakeHost(self.program, self.root, env=env, cwd=cwd, handlers=handlers,
                        data_dir=os.path.join(self.tmp, "data"), plugin_id=self.plugin_id)
        self.addCleanup(host.close)
        caps = self.capabilities if capabilities == "default" else capabilities
        host.initialize(settings if settings is not None else dict(self.settings), caps)
        self.host = host
        return host


def wait_until(predicate, timeout=10, interval=0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    # A zombie (exited, not yet reaped by its parent) counts as gone.
    try:
        out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], check=False, capture_output=True, text=True).stdout
        return bool(out.strip()) and not out.strip().startswith("Z")
    except OSError:
        return True


def vendored_copy_matches(vendored_dir, sdk_dir=None):
    """For a plugin's test: (True, []) when `vendored_dir` (bin/chad_plugin)
    has exactly the SDK's files; (None, []) when the SDK isn't there (a
    checkout without chad-code); else (False, differing names). The SDK is
    looked for in $CHAD_PYTHON_SDK, then ../chad-code/sdk/plugin-python
    next to the plugins repository."""
    if sdk_dir is None:
        sdk_dir = os.environ.get("CHAD_PYTHON_SDK")
        if not sdk_dir:
            repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(vendored_dir))))
            sdk_dir = os.path.join(os.path.dirname(repo), "chad-code", "sdk", "plugin-python")
    sdk_dir = os.path.join(sdk_dir, "chad_plugin")
    if not os.path.isdir(sdk_dir):
        return None, []

    def files(folder):
        return {n for n in os.listdir(folder) if n.endswith(".py")}

    want, have = files(sdk_dir), files(vendored_dir)
    differ = sorted(want ^ have)
    for name in sorted(want & have):
        with open(os.path.join(sdk_dir, name), "rb") as a, open(os.path.join(vendored_dir, name), "rb") as b:
            if a.read() != b.read():
                differ.append(name)
    return not differ, differ


def _find_tool(name, env_var):
    """`name`'s path for a check test, or None: $`env_var`, PATH, the copy
    Chad installs, then /tmp/e2e/tools/bin."""
    candidates = [os.environ.get(env_var), shutil.which(str(name)),
                  os.path.expanduser(f"~/.local/share/chad/servers/{name}/venv/bin/{name}"),
                  f"/tmp/e2e/tools/bin/{name}"]
    for path in candidates:
        if path and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def find_basedpyright():
    """basedpyright's path for a type-check test, or None: $CHAD_BASEDPYRIGHT,
    PATH, the copy Chad installs, then /tmp/e2e/tools/bin."""
    return _find_tool("basedpyright", "CHAD_BASEDPYRIGHT")


def find_ruff():
    """Ruff's path for a lint test, or None: $CHAD_RUFF, PATH, the copy Chad
    installs, then /tmp/e2e/tools/bin."""
    return _find_tool("ruff", "CHAD_RUFF")


def lint_errors(project_dir, timeout=120):
    """`ruff check` of `project_dir` (its ruff.toml), as (exit code, output);
    None when Ruff isn't there."""
    exe = find_ruff()
    if exe is None:
        return None
    proc = subprocess.run([exe, "check", "--no-cache", "--output-format", "concise", "."],
                          check=False, cwd=project_dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          timeout=timeout)
    return proc.returncode, proc.stdout.decode("utf-8", "replace")


def type_errors(project_dir, timeout=300):
    """basedpyright's errors for the pyrightconfig.json in `project_dir`, as
    (summary line, output); None when basedpyright isn't there."""
    exe = find_basedpyright()
    if exe is None:
        return None
    proc = subprocess.run([exe, "-p", os.path.join(project_dir, "pyrightconfig.json"), "--level", "error"],
                          check=False, cwd=project_dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
    out = proc.stdout.decode("utf-8", "replace")
    lines = [line for line in out.splitlines() if line.strip()]
    return (lines[-1] if lines else ""), out
