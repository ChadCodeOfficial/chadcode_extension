"""`debug/resolveConfiguration` (`[[debug_adapters]] resolve = true`): the
plugin fills in the interpreter, environment, cwd and justMyCode before
a debugpy launch, keeping what the configuration sets."""

from __future__ import annotations

import os
from typing import Any, ClassVar

from helpers import HostTest, make_python

MANIFEST_PYTHON = "${var:python.interpreter} || ${root}/.venv/bin/python || ${which:python3}"


class ResolveTest(HostTest):
    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True, "environment": True, "debug": True}

    def resolve(self, host, configuration, adapter="debugpy", file=None):
        params = {"adapter": adapter, "configuration": configuration, "root": self.root}
        if file:
            params["file"] = file
        reply = host.request("provide/debugResolve", params)
        self.assertNotIn("error", reply)
        return reply["result"]

    def test_fills_what_is_missing(self):
        self.write("project/.env", "API=1\nexport MODE='dev'\n")
        host = self.start(settings={"env": ["EXTRA=2"]})
        got = self.resolve(host, {"name": "Python: launch.json", "request": "launch",
                                  "arguments": {"program": "${file}"}}, file=os.path.join(self.root, "a.py"))
        args = got["arguments"]
        self.assertEqual(got["name"], "Python: launch.json")
        self.assertEqual(args["program"], "${file}", "variables stay for Chad to expand")
        self.assertEqual(args["python"], self.python)
        self.assertIs(args["justMyCode"], True)
        self.assertEqual(args["cwd"], self.root)
        self.assertEqual((args["env"]["API"], args["env"]["MODE"], args["env"]["EXTRA"]), ("1", "dev", "2"))
        self.assertEqual(args["env"]["PYTHONUNBUFFERED"], "1")
        # Chad puts the venv into debug sessions itself (environment/set).
        self.assertNotIn("VIRTUAL_ENV", args["env"])

    def test_keeps_what_the_configuration_sets(self):
        other = make_python(os.path.join(self.tmp, "other", "bin", "python"))
        host = self.start()
        args = {"program": "m.py", "python": other, "cwd": "${root}/sub", "justMyCode": False,
                "env": {"PYTHONUNBUFFERED": "0", "OWN": "x"}}
        got = self.resolve(host, {"name": "n", "request": "launch", "arguments": dict(args)})["arguments"]
        self.assertEqual((got["python"], got["cwd"], got["justMyCode"]), (other, "${root}/sub", False))
        self.assertEqual((got["env"]["PYTHONUNBUFFERED"], got["env"]["OWN"]), ("0", "x"), "the configuration's env wins")

    def test_manifest_fallback_chain_is_replaced(self):
        host = self.start()
        got = self.resolve(host, {"name": "Python: Debug current file", "request": "launch",
                                  "arguments": {"program": "${file}", "python": MANIFEST_PYTHON, "cwd": "${root}"}})
        self.assertEqual(got["arguments"]["python"], self.python)
        self.assertEqual(got["arguments"]["cwd"], "${root}")

    def test_no_interpreter_keeps_the_fallbacks(self):
        host = self.start(settings={"interpreter": os.path.join(self.tmp, "missing", "python")})
        got = self.resolve(host, {"name": "n", "request": "launch",
                                  "arguments": {"program": "${file}", "python": MANIFEST_PYTHON}})
        self.assertEqual(got["arguments"]["python"], MANIFEST_PYTHON)

    def test_attach_and_other_adapters(self):
        host = self.start()
        got = self.resolve(host, {"name": "Attach", "request": "attach",
                                  "arguments": {"connect": {"host": "127.0.0.1", "port": 5678}}})
        self.assertEqual(got["arguments"], {"connect": {"host": "127.0.0.1", "port": 5678}, "justMyCode": True})
        config = {"name": "x", "request": "launch", "arguments": {"program": "a"}}
        self.assertEqual(self.resolve(host, config, adapter="lldb"), config)

    def test_older_chad_gets_the_venv_in_env(self):
        host = self.start(capabilities={"tasks": True, "variables": True})
        got = self.resolve(host, {"name": "n", "request": "launch", "arguments": {"program": "a.py"}})
        env = got["arguments"]["env"]
        self.assertEqual(env["VIRTUAL_ENV"], os.path.join(self.root, ".venv"))
        self.assertTrue(env["PATH"].startswith(os.path.join(self.root, ".venv", "bin")))
