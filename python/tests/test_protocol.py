"""The program over stdio: framing, initialize, variables/set, shutdown."""

from __future__ import annotations

import json
import os
import time
import unittest
from typing import Any, ClassVar

from helpers import (
    FakeHost,
    HostTest,
    frame,
    make_venv,
    pid_alive,
    read_pids,
    wait_until,
)

MAIN = "if __name__ == '__main__':\n    main()\n"


class Framing(HostTest):
    def test_multibyte_utf8_bodies(self):
        host = self.start()
        text = "s = 'café ✓ 日本 🐍'\nif __name__ == '__main__':\n    print(s)\n"
        reply = host.request("provide/codeLens", {"path": "/x.py", "text": text})
        self.assertEqual([(l["line"], l["command"]) for l in reply["result"]], [(1, "python.run"), (1, "python.debug")])

    def test_several_messages_in_one_write(self):
        host = self.start()
        data = b"".join(frame({"jsonrpc": "2.0", "id": 900 + i, "method": "provide/codeLens",
                               "params": {"path": "/x.py", "text": MAIN}}) for i in range(5))
        host.send_raw(data)
        for i in range(5):
            self.assertIn("result", host.wait_response(900 + i))

    def test_split_across_writes(self):
        host = self.start()
        data = frame({"jsonrpc": "2.0", "id": 950, "method": "provide/codeLens",
                      "params": {"path": "/x.py", "text": "# é\n" + MAIN}})
        for i in range(0, len(data), 7):
            host.send_raw(data[i:i + 7])
            time.sleep(0.002)
        self.assertIn("result", host.wait_response(950))

    def test_header_name_in_any_case_and_extra_headers(self):
        host = self.start()
        body = json.dumps({"jsonrpc": "2.0", "id": 960, "method": "provide/codeLens",
                           "params": {"path": "/x.py", "text": ""}}).encode()
        host.send_raw(b"content-length: %d\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n%s"
                      % (len(body), body))
        self.assertEqual(host.wait_response(960)["result"], [])
        host.send_raw(frame({"jsonrpc": "2.0", "id": 961, "method": "provide/codeLens",
                             "params": {"path": "/x.py", "text": ""}}, header="CONTENT-LENGTH"))
        self.assertEqual(host.wait_response(961)["result"], [])

    def test_unknown_request_and_notification(self):
        host = self.start()
        reply = host.request("no/such", {})
        self.assertEqual(reply["error"]["code"], -32601)
        host.notify("no/such/notification", {})
        host.notify("$/cancelRequest", {"id": 1})
        self.assertIn("result", host.request("provide/codeLens", {"text": ""}))

    def test_responses_to_unknown_ids_are_ignored(self):
        host = self.start()
        for bad in (424242, "str-id", None, [1], {"a": 1}):
            host.send({"jsonrpc": "2.0", "id": bad, "result": None})
        host.send({"jsonrpc": "2.0", "id": 5, "error": {"code": 1, "message": "x"}})
        self.assertIn("result", host.request("provide/codeLens", {"text": ""}))
        self.assertIsNone(host.proc.poll())

    def test_garbage_does_not_kill_the_program(self):
        host = self.start()
        host.send_raw(b"Content-Length: 9\r\n\r\n{not json")
        host.send_raw(b"Content-Length: nope\r\n\r\n")
        host.send_raw(frame(b"[1, 2, 3]"))
        host.send_raw(frame(b'"just a string"'))
        host.send_raw(frame(b"\xff\xfe"))
        host.send_raw(frame({"jsonrpc": "2.0", "id": 970, "method": "provide/codeLens", "params": [1, 2]}))
        reply = host.request("provide/codeLens", {"text": MAIN})
        self.assertEqual(len(reply["result"]), 2)
        self.assertIsNone(host.proc.poll())

    def test_null_and_missing_params(self):
        host = self.start()
        self.assertEqual(host.request("provide/codeLens", None)["result"], [])
        host.send({"jsonrpc": "2.0", "id": 980, "method": "provide/codeLens"})
        self.assertEqual(host.wait_response(980)["result"], [])
        reply = host.request("commands/execute", None)
        self.assertEqual(reply["error"]["code"], -32601)

    def test_eof_exits(self):
        host = FakeHost(self.root, data_dir=os.path.join(self.tmp, "data"))
        self.addCleanup(host.close)
        host.initialize()
        assert host.proc.stdin is not None
        host.proc.stdin.close()
        self.assertEqual(host.proc.wait(5), 0)


class Initialize(HostTest):
    def test_answer(self):
        host = FakeHost(self.root, data_dir=os.path.join(self.tmp, "data"))
        self.addCleanup(host.close)
        reply = host.initialize()
        self.assertEqual(reply["result"]["name"], "python")

    def test_without_capabilities_sends_no_variables(self):
        host = self.start(capabilities=None)
        reply = host.request("provide/codeLens", {"text": ""})
        self.assertIn("result", reply)
        time.sleep(0.5)
        self.assertEqual(host.notifications("variables/set"), [])

    def test_variables_published_once(self):
        host = self.start()
        host.wait_for(lambda m: m.get("method") == "variables/set")
        time.sleep(0.5)
        sets = host.notifications("variables/set")
        self.assertEqual(len(sets), 1)
        variables = sets[0]["variables"]
        self.assertEqual(variables["interpreter"], self.python)
        for name, value in variables.items():
            self.assertRegex(name, r"^[A-Za-z0-9_-]{1,64}$")
            self.assertTrue(value is None or isinstance(value, str))

    def test_variables_republished_only_on_change(self):
        host = self.start()
        host.wait_for(lambda m: m.get("method") == "variables/set")
        host.notify("settings/didChange", {"settings": {}})
        host.notify("document/didSave", {"path": os.path.join(self.root, "pyproject.toml")})
        time.sleep(0.8)
        self.assertEqual(len(host.notifications("variables/set")), 1)
        other = make_venv(os.path.join(self.tmp, "other"))
        open(os.path.join(os.path.dirname(other), "ruff"), "w").close()
        host.notify("settings/didChange", {"settings": {"interpreter": other}})
        host.wait_for(lambda m: m.get("method") == "variables/set" and m["params"]["variables"]["interpreter"] == other)
        latest = host.notifications("variables/set")[-1]["variables"]
        self.assertEqual(latest["ruff"], os.path.join(os.path.dirname(other), "ruff"))
        self.assertIsNone(latest["basedpyright"])
        time.sleep(0.5)
        self.assertEqual(len(host.notifications("variables/set")), 2)

    def test_bad_interpreter_setting_publishes_null(self):
        host = self.start(settings={"interpreter": "/no/such/python"})
        message = host.wait_for(lambda m: m.get("method") == "variables/set")
        self.assertIsNone(message["params"]["variables"]["interpreter"])

    def test_variables_last_one_wins_under_rapid_changes(self):
        host = self.start()
        host.wait_for(lambda m: m.get("method") == "variables/set")
        envs = [make_venv(os.path.join(self.tmp, f"e{i}")) for i in range(6)]
        for python in envs:
            host.notify("settings/didChange", {"settings": {"interpreter": python}})
        host.wait_for(lambda m: m.get("method") == "variables/set"
                      and m["params"]["variables"]["interpreter"] == envs[-1])
        time.sleep(0.8)
        self.assertEqual(host.notifications("variables/set")[-1]["variables"]["interpreter"], envs[-1])


class Shutdown(HostTest):
    def test_shutdown_answers_and_exit_ends(self):
        host = self.start()
        self.assertIsNone(host.request("shutdown")["result"])
        host.notify("exit")
        self.assertEqual(host.proc.wait(5), 0)

    def test_shutdown_stops_the_session_and_fallback_runs_with_their_children(self):
        pidfile = os.path.join(self.tmp, "pids")
        script = self.write("project/spawn.py", (
            "import subprocess, sys, time, os\n"
            "child = subprocess.Popen(['sleep', '60'])\n"
            f"with open({pidfile!r}, 'w') as f: f.write('%d %d' % (os.getpid(), child.pid))\n"
            "print('started', flush=True)\n"
            "time.sleep(60)\n"))
        host = self.start(capabilities={}, settings={})
        self.assertNotIn("error", host.command("python.run", {"file": script, "projectRoot": self.root}))
        host.wait_output("Python", "started")
        pids = read_pids(pidfile)
        self.assertNotIn("error", host.command("python.repl_run_selection",
                                               {"file": script, "projectRoot": self.root, "selection": "import os; print(os.getpid())"}))
        session_pid = int(host.wait_for(lambda m: m.get("method") == "output/append"
                                        and m["params"]["channel"] == "Python REPL"
                                        and m["params"]["text"].strip().isdigit())["params"]["text"])
        host.request("shutdown")
        host.notify("exit")
        host.proc.wait(10)
        for pid in pids + [session_pid]:
            self.assertTrue(wait_until(lambda pid=pid: not pid_alive(pid), 5), f"pid {pid} still running")


if __name__ == "__main__":
    unittest.main()


class WatchedFiles(HostTest):
    """`files/didChange` (`[process] watch`): configuration changed on disk
    however it was changed, saves in Chad not handled twice."""

    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True, "testDiscovery": True, "fileWatch": True}

    def changed(self, host, *rels, kind="changed"):
        host.notify("files/didChange", {"changes": [{"path": os.path.join(self.root, r), "type": kind} for r in rels]})

    def test_config_changes_rediscover_tests_once_per_save(self):
        host = self.start()
        host.wait_for(lambda m: m.get("method") == "variables/set")
        self.changed(host, "pyproject.toml")
        host.wait_for(lambda m: m.get("method") == "tests/changed")
        # A save in Chad: didSave, then the watcher's change of the same file.
        pytest_ini = os.path.join(self.root, "pytest.ini")
        host.notify("document/didSave", {"path": pytest_ini})
        self.changed(host, "pytest.ini")
        # Not pytest's: nothing.
        self.changed(host, "src/app.py")
        time.sleep(0.5)
        self.assertEqual(len(host.notifications("tests/changed")), 2)
        host.notify("files/didChange", {"changes": [], "overflow": True})
        wait_until(lambda: len(host.notifications("tests/changed")) == 3)

    def test_a_venv_removed_outside_chad_changes_the_interpreter(self):
        host = self.start()
        first = host.wait_for(lambda m: m.get("method") == "variables/set")
        self.assertEqual(first["params"]["variables"]["interpreter"], self.python)
        import shutil
        shutil.rmtree(os.path.join(self.root, ".venv"))
        self.changed(host, ".venv/pyvenv.cfg", kind="deleted")
        host.wait_for(lambda m: m.get("method") == "variables/set"
                      and m["params"]["variables"]["interpreter"] != self.python)
