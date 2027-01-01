"""Commands through the fake host: run, run module, stop, packages, Jupyter
delegation, concurrency."""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import threading
import time
import unittest
from typing import Any, ClassVar

from helpers import HostTest


def task_argv(task):
    return shlex.split(task["command"])


class Run(HostTest):
    def ctx(self, path=None, **extra):
        context = {"projectRoot": self.root}
        if path:
            context["file"] = path
        context.update(extra)
        return context

    def test_run_current_file(self):
        path = self.write("project/app.py", "print(1)\n")
        host = self.start()
        self.assertEqual(host.command("python.run", self.ctx(path))["result"], None)
        self.assertEqual(len(host.plugin_requests("editor/saveAll")), 1)
        task = host.plugin_requests("task/run")[-1]
        self.assertEqual(task_argv(task), [self.python, path])
        self.assertEqual(task["cwd"], self.root)
        self.assertEqual(task["key"], "run")
        self.assertEqual(task["env"]["VIRTUAL_ENV"], os.path.join(self.root, ".venv"))
        self.assertEqual(task["env"]["PYTHONUNBUFFERED"], "1")

    def test_no_file(self):
        host = self.start()
        self.assertEqual(host.command("python.run", self.ctx())["error"]["message"], "Save the file first")
        self.assertEqual(host.plugin_requests("task/run"), [])

    def test_not_python(self):
        path = self.write("project/notes.txt", "x")
        host = self.start()
        self.assertEqual(host.command("python.run", self.ctx(path))["error"]["message"], "Not a Python file")
        # A python buffer whatever its name (a shebang script) runs.
        script = self.write("project/tool", "print(1)\n")
        self.assertNotIn("error", host.command("python.run", self.ctx(script, languageId="python")))

    def test_save_before_run_off(self):
        path = self.write("project/app.py", "")
        host = self.start(settings={"save_before_run": False})
        host.command("python.run", self.ctx(path))
        self.assertEqual(host.plugin_requests("editor/saveAll"), [])

    def test_settings_args_env_and_cwd(self):
        path = self.write("project/sub/app.py", "")
        self.write("project/.env", "FROM_FILE=1\n")
        host = self.start(settings={"run_args": ["--name", "a b"], "interpreter_args": ["-X", "dev"],
                                    "env": ["X=1"], "run_cwd": "file"})
        host.command("python.run", self.ctx(path))
        task = host.plugin_requests("task/run")[-1]
        self.assertEqual(task_argv(task), [self.python, "-X", "dev", path, "--name", "a b"])
        self.assertEqual(task["cwd"], os.path.join(self.root, "sub"))
        self.assertEqual((task["env"]["X"], task["env"]["FROM_FILE"]), ("1", "1"))

    def test_run_args_with_quotes_and_spaces(self):
        path = self.write("project/app.py", "")
        host = self.start(handlers={"ui/input": lambda p: """one "two words" 'it''s' --x="a b" """})
        host.command("python.run_args", self.ctx(path))
        self.assertEqual(task_argv(host.plugin_requests("task/run")[-1])[2:], ["one", "two words", "its", "--x=a b"])

    def test_run_args_unbalanced_quote_is_a_clear_error(self):
        path = self.write("project/app.py", "")
        host = self.start(handlers={"ui/input": lambda p: 'one "two'})
        reply = host.command("python.run_args", self.ctx(path))
        self.assertIn("quot", reply["error"]["message"].lower())
        self.assertNotIn("plugin error", reply["error"]["message"])

    def test_run_args_cancelled(self):
        path = self.write("project/app.py", "")
        host = self.start(handlers={"ui/input": lambda p: None})
        self.assertIsNone(host.command("python.run_args", self.ctx(path))["result"])
        self.assertEqual(host.plugin_requests("task/run"), [])

    def test_paths_with_spaces_and_shell_metacharacters_run_as_is(self):
        folder = os.path.join(self.root, "we ird $(touch PWNED); 'q' `x` & \"d\"")
        path = self.write(os.path.join(folder, "a b.py"), "import sys, json; print(json.dumps(sys.argv[1:]))\n")
        host = self.start(settings={"run_args": ["$HOME", "; touch PWNED2"]})
        host.command("python.run", self.ctx(path))
        task = host.plugin_requests("task/run")[-1]
        result = subprocess.run(["/bin/sh", "-c", task["command"]], check=False, cwd=self.root, capture_output=True, text=True)
        self.assertEqual(json.loads(result.stdout), ["$HOME", "; touch PWNED2"], result.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.root, "PWNED")))
        self.assertFalse(os.path.exists(os.path.join(self.root, "PWNED2")))

    def test_run_module_guess(self):
        for rel, guess in (("src/pkg/mod.py", "pkg.mod"), ("src/pkg/__init__.py", "pkg"),
                           ("src/pkg/__main__.py", "pkg"), ("tools/cli.py", "tools.cli")):
            with self.subTest(rel=rel):
                path = self.write("project/" + rel, "")
                seen = []
                host = self.start(handlers={"ui/input": lambda p, seen=seen: seen.append(p) or None})
                host.command("python.run_module", self.ctx(path))
                self.assertEqual(seen[0]["value"], guess)

    def test_run_module_args_string(self):
        host = self.start()
        host.command("python.run_module", self.ctx(), args="http.server 8000 --bind '127.0.0.1'")
        task = host.plugin_requests("task/run")[-1]
        self.assertEqual(task_argv(task), [self.python, "-m", "http.server", "8000", "--bind", "127.0.0.1"])
        self.assertEqual(task["label"], "python -m http.server")

    def test_run_module_blank_or_cancelled(self):
        for answer in (None, "", "   "):
            with self.subTest(answer=answer):
                host = self.start(handlers={"ui/input": lambda p, answer=answer: answer})
                reply = host.command("python.run_module", self.ctx())
                self.assertNotIn("plugin error", json.dumps(reply))
                self.assertEqual(host.plugin_requests("task/run"), [])

    def test_provided_tasks_and_interpreter_choices(self):
        path = self.write("project/app.py", "")
        host = self.start()
        context = {"projectRoot": self.root, "file": path}
        tasks = host.request("provide/tasks", {"provider": {"kind": "tasks"}, "context": context})["result"]["tasks"]
        run = next(t for t in tasks if t["id"] == "run")
        self.assertEqual((run["group"], run["exec"]["path"], run["exec"]["args"][-1]), ("run", self.python, path))
        choices = host.request("provide/variableChoices", {"provider": {"kind": "variable.choices", "for": "interpreter"},
                                                           "context": context, "variable": "interpreter"})["result"]
        self.assertEqual(choices[0]["value"], self.python)
        self.assertTrue(choices[0]["detail"].startswith("in use"), choices[0])
        # Enter a path… and Automatic are the variable's actions, not choices.
        self.assertFalse({"__path__", "__auto__"} & {c["value"] for c in choices})
        value = host.request("provide/variable", {"provider": {"kind": "variable", "for": "interpreter"},
                                                  "context": context, "variable": "interpreter"})["result"]
        self.assertEqual(value, self.python)

    def test_debug(self):
        path = self.write("project/app.py", "")
        host = self.start(settings={"run_args": ["a"], "interpreter_args": ["-X", "dev"]})
        self.assertNotIn("error", host.command("python.debug", self.ctx(path)))
        start = host.plugin_requests("debug/start")[-1]
        args = start["configuration"]["arguments"]
        self.assertEqual(start["adapter"], "debugpy")
        self.assertEqual((args["program"], args["python"], args["args"], args["pythonArgs"]),
                         (path, self.python, ["a"], ["-X", "dev"]))

    def test_unknown_command(self):
        host = self.start()
        self.assertEqual(host.command("python.nope")["error"]["code"], -32601)

    def test_install_command(self):
        host = self.start(settings={"package_manager": "pip"})
        host.command("python.install", self.ctx(), args="requests 'django>=5' --dev")
        self.assertEqual(task_argv(host.plugin_requests("task/run")[-1]),
                         [self.python, "-m", "pip", "install", "requests", "django>=5"])

    def test_install_unbalanced_quote(self):
        host = self.start(settings={"package_manager": "pip"})
        reply = host.command("python.install", self.ctx(), args="'requests")
        self.assertNotIn("plugin error", reply["error"]["message"])


class RunWithoutTasks(HostTest):
    """Chad without task/run: the program runs children itself."""

    capabilities: ClassVar[dict[str, Any]] = {}

    def test_run_streams_output_and_exit(self):
        path = self.write("project/app.py", "print('héllo ✓')\nraise SystemExit(3)\n")
        host = self.start()
        self.assertNotIn("error", host.command("python.run", {"file": path, "projectRoot": self.root}))
        host.wait_output("Python", "exit 3")
        text = "".join(host.output("Python"))
        self.assertIn("héllo ✓", text)
        self.assertIn(f"$ {self.python} {path}", text)
        self.assertEqual(host.plugin_requests("task/run"), [])

    def test_unicode_output_whatever_the_locale(self):
        path = self.write("project/app.py", "print('héllo ✓ 日本')\n")
        host = self.start(env={"LC_ALL": "en_US.ISO8859-1", "LANG": "en_US.ISO8859-1", "PYTHONIOENCODING": ""})
        host.command("python.run", {"file": path, "projectRoot": self.root})
        host.wait_output("Python", "exit")
        self.assertIn("héllo ✓ 日本", "".join(host.output("Python")))

    def test_install_finished_in_fallback(self):
        fake = os.path.join(self.tmp, "fakepy", "python")
        os.makedirs(os.path.dirname(fake))
        with open(fake, "w") as handle:
            handle.write("#!/bin/sh\necho \"fake $*\"\nexit 7\n")
        os.chmod(fake, 0o755)
        host = self.start(settings={"package_manager": "pip", "interpreter": fake})
        reply = host.request("service/call", {"caller": "j", "service": "python-env", "method": "install",
                                              "params": {"packages": ["ipykernel"]}})
        self.assertEqual(reply["result"], {"started": True})
        message = host.wait_for(lambda m: m.get("method") == "service/notify"
                                and m["params"].get("method") == "installFinished")
        self.assertEqual(message["params"]["params"]["code"], 7)
        self.assertIn("fake -m pip install ipykernel", "".join(host.output("Python")))


class NoJupyter(HostTest):
    """`# %%` cells and kernels are the Jupyter plugin's: the Python plugin
    never calls it, and has no cell or notebook commands."""

    def test_repl_never_asks_for_a_kernel(self):
        path = self.write("project/nb.py", "# %% a\nx = 1\n")
        host = self.start()
        for command in ("python.repl_run_selection", "python.repl_run_file", "python.repl_interrupt",
                        "python.repl_restart"):
            host.command(command, {"file": path, "projectRoot": self.root, "selection": "x = 1"})
        self.assertEqual(host.plugin_requests("service/request"), [])

    def test_cell_and_notebook_commands_are_gone(self):
        host = self.start()
        for command in ("python.run_cell", "python.run_cells_above", "python.to_notebook", "python.from_notebook"):
            self.assertEqual(host.command(command)["error"]["code"], -32601)


class Concurrency(HostTest):
    def test_code_lens_while_a_command_waits_and_two_commands_at_once(self):
        release = threading.Event()
        asked = threading.Event()

        def slow_input(_params):
            asked.set()
            release.wait(10)

        path = self.write("project/a.py", "")
        host = self.start(handlers={"ui/input": slow_input})
        host.next_id += 1
        waiting_id = host.next_id
        host.send({"jsonrpc": "2.0", "id": waiting_id, "method": "commands/execute",
                   "params": {"command": "python.run_args", "context": {"file": path, "projectRoot": self.root}}})
        self.assertTrue(asked.wait(5))
        started = time.time()
        reply = host.request("provide/codeLens", {"text": "if __name__ == '__main__':\n"}, timeout=3)
        self.assertEqual(len(reply["result"]), 2)
        self.assertNotIn("error", host.command("python.run", {"file": path, "projectRoot": self.root}, timeout=5))
        self.assertLess(time.time() - started, 3)
        release.set()
        self.assertIsNone(host.wait_response(waiting_id)["result"])

    def test_requests_answered_out_of_order(self):
        order = []
        gate = threading.Event()

        def save_all(_params):
            order.append("save")
            gate.wait(5)

        path = self.write("project/a.py", "")
        host = self.start(handlers={"editor/saveAll": save_all})
        host.next_id += 1
        first = host.next_id
        host.send({"jsonrpc": "2.0", "id": first, "method": "commands/execute",
                   "params": {"command": "python.run", "context": {"file": path, "projectRoot": self.root}}})
        time.sleep(0.3)
        reply = host.command("python.repl_run_selection", {"file": self.write("project/b.py", "x = 1\n"),
                                                            "projectRoot": self.root, "selection": "x = 1"}, timeout=5)
        self.assertNotIn("error", reply)
        gate.set()
        self.assertIsNone(host.wait_response(first)["result"])


if __name__ == "__main__":
    unittest.main()


class ToolTasks(HostTest):
    """Lint, Type check and pytest run as tasks with problem matchers (where
    Chad has them), so their findings show in Problems."""

    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True,
                    "problemMatchers": ["$gcc", "$python", "$pytest"]}

    def setUp(self):
        super().setUp()
        for tool in ("ruff", "basedpyright"):
            self.write("project/.venv/bin/" + tool, "")

    def run_command(self, command, path=None):
        context = {"projectRoot": self.root}
        if path:
            context["file"] = path
        host = self.host
        self.assertNotIn("error", host.command(command, context))
        return host.plugin_requests("task/run")[-1]

    def test_lint_fix_and_type_check_name_their_matchers(self):
        self.start()
        lint = self.run_command("python.ruff_check")
        self.assertEqual((lint["key"], lint["problemMatcher"]), ("ruff", "ruff"))
        self.assertIn("--output-format=concise", task_argv(lint))
        path = self.write("project/a.py", "import os\n")
        fix = self.run_command("python.ruff_fix", path)
        self.assertEqual((fix["key"], fix["problemMatcher"]), ("ruff", "ruff"))
        fmt = self.run_command("python.ruff_format")
        self.assertEqual(fmt["key"], "ruff-format", "formatting doesn't clear Lint's findings")
        self.assertNotIn("problemMatcher", fmt)
        check = self.run_command("python.typecheck")
        self.assertEqual((check["key"], check["problemMatcher"]), ("typecheck", "basedpyright"))

    def test_older_chads_get_no_matcher(self):
        self.start(capabilities={"tasks": True, "variables": True, "services": True})
        self.assertNotIn("problemMatcher", self.run_command("python.ruff_check"))
