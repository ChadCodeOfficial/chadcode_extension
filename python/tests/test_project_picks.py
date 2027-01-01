"""The interpreter is picked per project: kept in the project's settings
(`settings/set` with scope "project"), never the user's; picks of older
versions (interpreters.json) move there once; the status item shows it."""

from __future__ import annotations

import json
import os
import unittest

from helpers import HostTest, make_venv

CAPS = {"tasks": True, "variables": True, "services": True, "settingsSet": True, "state": True}


def writes(host):
    return [p for m, p in host.requests if m == "settings/set"]


class ProjectPicks(HostTest):
    capabilities = CAPS

    def published(self, host, python):
        host.wait_for(lambda m: m.get("method") == "variables/set" and m["params"]["variables"]["interpreter"] == python)

    def test_a_pick_in_chads_menu_is_used_and_not_written_again(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start()
        self.published(host, self.python)
        # Chad wrote the pick to the project's settings and tells the program.
        host.notify("variables/didChange", {"variables": {"interpreter": other}})
        self.published(host, other)
        self.assertEqual(writes(host), [])

    def test_automatic_forgets_the_projects_pick(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start(settings={"interpreter": other})
        self.published(host, other)
        self.assertNotIn("error", host.command("python.interpreter_auto", {"projectRoot": self.root}))
        self.assertEqual(writes(host), [{"key": "interpreter", "value": "", "scope": "project"}])
        self.published(host, self.python)

    def test_a_typed_path_is_the_projects(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        host = self.start(handlers={"ui/input": lambda p: "envs/x"})
        self.assertNotIn("error", host.command("python.interpreter_path", {"projectRoot": self.root}))
        self.assertEqual(writes(host), [{"key": "interpreter", "value": other, "scope": "project"}])
        self.published(host, other)

    def test_an_old_pick_moves_to_the_project_once(self):
        other = make_venv(os.path.join(self.root, "envs", "x"))
        data = os.path.join(self.tmp, "data", "plugin-data", "python")
        os.makedirs(data)
        with open(os.path.join(data, "interpreters.json"), "w") as handle:
            json.dump({self.root: other, "/elsewhere": "/elsewhere/.venv/bin/python"}, handle)
        store = {}
        handlers = {"state/get": lambda p: store.get(p["key"]),
                    "state/set": lambda p: store.__setitem__(p["key"], p["value"])}
        host = self.start(handlers=handlers)
        self.published(host, other)
        self.assertEqual(writes(host), [{"key": "interpreter", "value": other, "scope": "project"}])
        self.assertEqual(store, {"legacy_pick_moved": True})
        host.close()
        # Moved once: the next start (the user chose Automatic since) leaves it.
        host = self.start(handlers=handlers, settings={"interpreter": ""})
        self.published(host, self.python)
        self.assertEqual(writes(host), [])

    def test_status_item_shows_the_interpreter(self):
        host = self.start()
        item = host.wait_for(lambda m: m.get("method") == "ui/status" and m["params"]["id"] == "interpreter")["params"]
        self.assertRegex(item["text"], r"^Python \d+\.\d+.* \(\.venv\)$")
        self.assertEqual(item["command"], "python.pick.interpreter")
        self.assertEqual(item["priority"], 10)
        self.assertTrue(item["text"].startswith(f"Python {item['short']}"), item)


if __name__ == "__main__":
    unittest.main()
