"""The python-env service other plugins call."""

from __future__ import annotations

import os
import time
import unittest
from typing import Any, ClassVar

from helpers import HostTest, make_venv, wait_until


def call(host, method, params=None, caller="jupyter", timeout=20):
    return host.request("service/call", {"caller": caller, "service": "python-env", "method": method,
                                         "params": params if params is not None else {},
                                         "callerDir": "/plugins/" + caller}, timeout)


def to(caller, method):
    return lambda m: (m.get("method") == "service/notify" and m["params"].get("caller") == caller
                      and m["params"].get("method") == method)


class PythonEnv(HostTest):
    def test_get_active(self):
        host = self.start()
        result = call(host, "getActive")["result"]
        self.assertEqual(result["python"], self.python)
        self.assertEqual(result["source"], ".venv")
        self.assertEqual(result["venv"], os.path.join(self.root, ".venv"))
        self.assertEqual(result["root"], self.root)
        self.assertRegex(result["version"], r"^\d+\.\d+")

    def test_get_active_without_python(self):
        host = self.start(settings={"interpreter": "/no/such/python"})
        reply = call(host, "getActive")
        self.assertEqual(reply["error"]["code"], -32000)
        self.assertIn("/no/such/python", reply["error"]["message"])

    def test_list_puts_project_envs_first(self):
        host = self.start()
        found = call(host, "list")["result"]["interpreters"]
        self.assertEqual(found[0]["python"], self.python)
        self.assertEqual(found[0]["label"], ".venv")
        for item in found:
            self.assertEqual(set(item), {"python", "label", "detail", "version"})

    def test_select_cancelled(self):
        host = self.start(handlers={"picker/open": lambda p: None})
        self.assertIsNone(call(host, "select")["result"])

    def test_select_automatic(self):
        host = self.start(handlers={"picker/open": lambda p: "__auto__"})
        self.assertEqual(call(host, "select")["result"], {"python": self.python})

    def test_select_typed_path(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start(handlers={"picker/open": lambda p: "__path__", "ui/input": lambda p: "envs/x"})
        self.assertEqual(call(host, "select")["result"], {"python": other})
        self.assertEqual(call(host, "getActive")["result"]["source"], "setting")

    def test_select_typed_path_missing(self):
        host = self.start(handlers={"picker/open": lambda p: "__path__", "ui/input": lambda p: "nope/nothing"})
        reply = call(host, "select")
        self.assertIn("Not found: nope/nothing", reply["error"]["message"])

    def test_install_validation(self):
        host = self.start()
        for packages in (None, [], "ipykernel", ["-e ."], ["--index-url x"], ["ok", ""], ["ok", 3],
                         ["requests --index-url=http://evil"], ["x; rm -rf ~"], [None], {"a": 1}):
            with self.subTest(packages=packages):
                reply = call(host, "install", {"packages": packages})
                self.assertEqual(reply["error"]["code"], -32602)
        self.assertEqual(host.plugin_requests("task/run"), [])

    def test_bad_params_shape(self):
        host = self.start()
        reply = call(host, "install", ["ipykernel"])
        self.assertEqual(reply["error"]["code"], -32602)

    def test_install_runs_a_task_and_notifies(self):
        host = self.start(settings={"package_manager": "pip"})
        reply = call(host, "install", {"packages": ["ipykernel", "jupyter_client>=8"]})
        self.assertEqual(reply["result"], {"started": True})
        task = host.plugin_requests("task/run")[-1]
        self.assertEqual(task["key"], "packages")
        self.assertIn("pip install ipykernel 'jupyter_client>=8'", task["command"])
        host.notify("task/exited", {"key": "packages", "code": 0})
        message = host.wait_for(to("jupyter", "installFinished"))
        self.assertEqual(message["params"]["params"], {"packages": ["ipykernel", "jupyter_client>=8"], "code": 0})
        self.assertEqual(message["params"]["service"], "python-env")

    def test_install_killed_by_signal(self):
        host = self.start(settings={"package_manager": "pip"})
        call(host, "install", {"packages": ["x"]})
        host.notify("task/exited", {"key": "packages", "stopped": True})
        message = host.wait_for(to("jupyter", "installFinished"))
        self.assertIsNone(message["params"]["params"]["code"])

    def test_unknown_method(self):
        host = self.start()
        self.assertEqual(call(host, "nope")["error"]["code"], -32601)

    def test_changed_only_on_real_change_and_forgotten_after_ended(self):
        host = self.start()
        host.wait_for(lambda m: m.get("method") == "variables/set")
        call(host, "getActive", caller="a")
        call(host, "getActive", caller="b")
        host.notify("settings/didChange", {"settings": {}})
        time.sleep(0.6)
        self.assertEqual([m for m in host.received if m.get("method") == "service/notify"], [])
        other = make_venv(os.path.join(self.tmp, "other"))
        host.notify("service/ended", {"caller": "b"})
        host.notify("settings/didChange", {"settings": {"interpreter": other}})
        message = host.wait_for(to("a", "changed"))
        self.assertEqual(message["params"]["params"]["python"], other)
        time.sleep(0.6)
        notes = [m["params"]["caller"] for m in host.received if m.get("method") == "service/notify"]
        self.assertEqual(notes, ["a"])


class NoVariables(HostTest):
    """Chad 0.8.65 and older: no variables; selecting a venv offers pyrightconfig.json."""

    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "services": True}

    def pick(self, host, python):
        """The user picked `python` in Chad's picker (python.pick.interpreter)."""
        host.notify("variables/didChange", {"variables": {"interpreter": python}})

    def test_select_offers_pyrightconfig(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start(handlers={"picker/open": lambda p: "yes"})
        self.pick(host, other)
        config = os.path.join(self.root, "pyrightconfig.json")
        self.assertTrue(wait_until(lambda: os.path.exists(config)))
        import json

        def written():
            with open(config) as handle:
                return json.load(handle) == {"venvPath": "envs", "venv": "x"}
        self.assertTrue(wait_until(written))
        self.assertEqual(host.notifications("variables/set"), [])

    def test_select_updates_an_existing_jsonc_pyrightconfig(self):
        other = make_venv(os.path.join(self.root, "x"))
        self.write("project/pyrightconfig.json", '{\n  // c\n  "typeCheckingMode": "strict",\n}\n')
        host = self.start()
        self.pick(host, other)
        import json

        def updated():
            try:
                with open(os.path.join(self.root, "pyrightconfig.json")) as handle:
                    return json.load(handle) == {"typeCheckingMode": "strict", "venvPath": ".", "venv": "x"}
            except ValueError:
                return False
        self.assertTrue(wait_until(updated))

    def test_select_never_overwrites_a_broken_pyrightconfig(self):
        other = make_venv(os.path.join(self.root, "x"))
        broken = '{"typeCheckingMode": "strict" "oops"\n'
        self.write("project/pyrightconfig.json", broken)
        host = self.start()
        self.pick(host, other)
        self.assertTrue(wait_until(lambda: any(n.get("level") == "warning" for n in host.notifications("ui/notify"))))
        with open(os.path.join(self.root, "pyrightconfig.json")) as handle:
            self.assertEqual(handle.read(), broken)

    def test_select_declined(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start(handlers={"picker/open": lambda p: "no"})
        self.pick(host, other)
        self.assertTrue(wait_until(lambda: host.plugin_requests("picker/open")))
        self.assertFalse(os.path.exists(os.path.join(self.root, "pyrightconfig.json")))


if __name__ == "__main__":
    unittest.main()
