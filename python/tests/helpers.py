"""Shared test helpers: load the plugin module, a fake Chad host that speaks
JSON-RPC to the plugin program, and throwaway projects / virtual envs.

Standard library only; works on Python 3.8+.
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from typing import Any, ClassVar

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(HERE)
PROGRAM = os.path.join(PLUGIN_DIR, "bin", "python_plugin.py")
IS_WINDOWS = os.name == "nt"


def load_plugin():
    """A fresh copy of bin/python_plugin.py as a module (its globals reset)."""
    spec = importlib.util.spec_from_file_location("python_plugin_under_test", PROGRAM)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---------------------------------------------------------------- files


class TempDirTest(unittest.TestCase):
    """Gives each test `self.tmp`, removed afterwards."""

    def setUp(self):
        super().setUp()
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="chad-py-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def write(self, rel, text="", base=None):
        path = os.path.join(base or self.tmp, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        return path


def make_python(path):
    """An executable at `path` that runs this test's Python (a wrapper script,
    so it works wherever it's put without pyvenv.cfg side effects)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def make_venv(folder, windows=False, cfg=True):
    """A fake virtual environment: pyvenv.cfg + bin/python (Scripts/python.exe)."""
    os.makedirs(folder, exist_ok=True)
    if cfg:
        with open(os.path.join(folder, "pyvenv.cfg"), "w") as handle:
            handle.write("home = /usr/bin\n")
    if windows:
        path = os.path.join(folder, "Scripts", "python.exe")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w").close()
        return path
    return make_python(os.path.join(folder, "bin", "python"))


# ---------------------------------------------------------------- framing


def frame(message, header="Content-Length"):
    body = json.dumps(message).encode("utf-8") if not isinstance(message, bytes) else message
    return f"{header}: {len(body)}\r\n\r\n".encode("ascii") + body


class HostError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def default_handlers():
    return {
        "editor/saveAll": lambda p: None,
        "editor/document": lambda p: None,
        "editor/open": lambda p: None,
        "editor/openText": lambda p: None,
        "task/run": lambda p: {"key": p.get("key"), "pid": 1},
        "task/stop": lambda p: {"stopped": True},
        "debug/start": lambda p: None,
        "picker/open": lambda p: None,
        "ui/input": lambda p: None,
        "service/request": unavailable,
        "state/get": lambda p: None,
        "state/set": lambda p: None,
        "settings/set": lambda p: None,
    }


def unavailable(_params):
    raise HostError(-32010, "service unavailable: jupyter-kernel")


class FakeHost:
    """Runs the plugin program and plays Chad: answers its requests with
    `handlers` (method -> fn(params) returning a result or raising
    HostError) and records everything it sends."""

    def __init__(self, root, env=None, cwd=None, handlers=None, data_dir=None):
        self.root = root
        self.handlers = default_handlers()
        self.handlers.update(handlers or {})
        self.received = []          # every message from the plugin, in order
        self.requests = []          # (method, params) of plugin → host requests
        self.cond = threading.Condition()
        self.responses = {}
        self.write_lock = threading.Lock()
        self.next_id = 1000
        self.stderr = []
        full_env = dict(os.environ)
        full_env.pop("VIRTUAL_ENV", None)
        data = data_dir or os.path.join(root, ".chad-data")
        full_env["CHAD_PLUGIN_DATA"] = os.path.join(data, "plugin-data", "python")
        full_env["CHAD_SERVERS_DIR"] = os.path.join(data, "servers")
        full_env.update(env or {})
        self.proc = subprocess.Popen(
            [sys.executable, PROGRAM], cwd=cwd or root, env=full_env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()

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

    def initialize(self, settings=None, capabilities=None, root=None):
        params = {"projectRoot": root or self.root, "settings": settings or {}}
        if capabilities is not None:
            params["capabilities"] = capabilities
        reply = self.request("initialize", params)
        assert "result" in reply, reply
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
                        json.dumps(m)[:300] for m in self.received[start:]))
                self.cond.wait(min(left, 0.2))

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


class HostTest(TempDirTest):
    """A temp project with a .venv; `self.start()` runs the plugin."""

    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True}
    settings: ClassVar[dict[str, Any]] = {}

    def setUp(self):
        super().setUp()
        self.root = os.path.join(self.tmp, "project")
        os.makedirs(self.root)
        self.python = make_venv(os.path.join(self.root, ".venv"))

    def start(self, settings=None, capabilities: str | dict[str, Any] | None = "default", handlers=None,
              env=None, cwd=None):
        host = FakeHost(self.root, env=env, cwd=cwd, handlers=handlers,
                        data_dir=os.path.join(self.tmp, "data"))
        self.addCleanup(host.close)
        caps = self.capabilities if capabilities == "default" else capabilities
        host.initialize(settings if settings is not None else dict(self.settings), caps)
        self.host = host
        return host


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie (exited, not yet reaped by its parent) counts as gone.
    try:
        out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], check=False, capture_output=True, text=True).stdout
        return bool(out.strip()) and not out.strip().startswith("Z")
    except OSError:
        return True


def wait_until(predicate, timeout=10, interval=0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()



def read_pids(path):
    with open(path) as handle:
        return [int(p) for p in handle.read().split()]
