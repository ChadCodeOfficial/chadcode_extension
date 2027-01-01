"""`environment/set`: the selected virtual environment is activated in
Chad's terminals, tasks, tests and debug sessions."""

from __future__ import annotations

import os
from typing import Any, ClassVar

from helpers import HostTest, make_python, wait_until


class EnvironmentSetTest(HostTest):
    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True, "environment": True}

    def sent(self, host):
        return host.notifications("environment/set")

    def wait_sent(self, host, count):
        self.assertTrue(wait_until(lambda: len(self.sent(host)) >= count), self.sent(host))
        return self.sent(host)

    def test_venv_activated(self):
        host = self.start()
        params = self.wait_sent(host, 1)[0]
        venv = os.path.join(self.root, ".venv")
        self.assertTrue(params["clear"])
        self.assertEqual(params["description"], "Python venv .venv")
        self.assertEqual(params["variables"]["VIRTUAL_ENV"], {"value": venv})
        self.assertEqual(params["variables"]["PATH"],
                         {"value": os.path.join(venv, "bin"), "op": "prepend"})

    def test_not_a_venv_clears(self):
        python = make_python(os.path.join(self.tmp, "plain", "bin", "python"))
        host = self.start(settings={"interpreter": python})
        params = self.wait_sent(host, 1)[0]
        self.assertEqual(params, {"clear": True, "variables": {}})

    def test_no_capability_sends_nothing(self):
        host = self.start(capabilities={"tasks": True, "variables": True})
        host.wait_for(lambda m: m.get("method") == "variables/set")
        self.assertEqual(self.sent(host), [])

    def test_unchanged_not_resent(self):
        host = self.start()
        self.wait_sent(host, 1)
        other = make_python(os.path.join(self.root, ".venv", "bin", "python3"))
        # Same venv chosen again (a settings change): nothing new is sent.
        host.notify("settings/didChange", {"settings": {"interpreter": other}})
        host.wait_for(lambda m: m.get("method") == "variables/set"
                      and m["params"]["variables"]["interpreter"] == other)
        self.assertEqual(len(self.sent(host)), 1)
