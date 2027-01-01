"""The Python REPL in a Chad terminal (`capabilities.terminals`): the
requests sent, the code shaped for REPLs that read a line at a time
(checked against a real REPL on a pseudo-terminal), and the Output-panel
session kept for older Chads."""

from __future__ import annotations

import os
import re
import select
import sys
import time
import unittest
from typing import Any, ClassVar

from helpers import HostTest, load_plugin

plugin = load_plugin()


class Terminals(HostTest):
    capabilities: ClassVar[dict[str, Any]] = {"tasks": True, "variables": True, "services": True, "terminals": True}

    def setUp(self):
        super().setUp()
        self.path = self.write("project/main.py", "x = 1\n")
        self.created, self.sent = [], []

        def create(params):
            self.created.append(params)
            return {"key": params["key"], "pid": 1}

        def send(params):
            if not any(c["key"] == params["key"] for c in self.created):
                from helpers import HostError
                raise HostError(-32000, 'no terminal "{}" of yours is open'.format(params["key"]))
            self.sent.append(params)
            return {"sent": True}

        self.start(handlers={"terminal/create": create, "terminal/send": send})

    def context(self, **extra):
        return dict({"file": self.path, "projectRoot": self.root}, **extra)

    def ok(self, command, context=None):
        reply = self.host.command(command, context or self.context())
        self.assertNotIn("error", reply, reply)

    def test_selection_goes_to_a_terminal_running_the_projects_interpreter(self):
        self.ok("python.repl_run_selection", self.context(selection="    y = 2\n    print(y)\n"))
        [create] = self.created
        self.assertEqual(create["key"], "repl:" + self.python)
        self.assertEqual(create["command"], [self.python])
        self.assertEqual(create["cwd"], self.root)
        self.assertRegex(create["title"], r"^Python 3\.\d+ REPL$")
        # The venv's environment: its bin first on PATH.
        self.assertEqual(create["env"]["VIRTUAL_ENV"], os.path.join(self.root, ".venv"))
        self.assertTrue(create["env"]["PATH"].startswith(os.path.join(self.root, ".venv", "bin")))
        [send] = self.sent
        self.assertEqual(send["key"], create["key"])
        # Python 3.13's REPL takes bracketed paste; older ones get plain lines.
        bracketed = sys.version_info >= (3, 13)
        self.assertEqual((send["text"], send["bracketed"]), ("y = 2\nprint(y)\n", bracketed))
        # Nothing in the Output panel's session.
        self.assertEqual(self.host.output("Python REPL"), [])

    def test_the_cursors_line_without_a_selection(self):
        self.write("project/main.py", "a = 1\nprint(a + 1)\n")
        self.ok("python.repl_run_selection", self.context(cursor={"line": 1, "col": 0}))
        # The REPL of the interpreter found (the one running these tests).
        # Python 3.13+ takes a paste: a single line goes as it is (the
        # terminal adds Enter); older REPLs read line by line, so the line
        # comes with its own end.
        m = re.search(r"Python (\d+)\.(\d+) REPL", self.created[-1]["title"])
        new_repl = bool(m) and (int(m.group(1)), int(m.group(2))) >= (3, 13)
        self.assertEqual(self.sent[-1]["text"], "print(a + 1)" if new_repl else "print(a + 1)\n")
        self.assertFalse(self.sent[-1]["bracketed"])

    def test_run_file_in_repl_execs_the_saved_file_in_its_namespace(self):
        self.ok("python.repl_run_file")
        text = self.sent[-1]["text"]
        self.assertIn(repr(self.path), text)
        self.assertIn("exec(compile(open(__file__", text)
        self.assertNotIn("\n", text.rstrip("\n"), "one line")
        self.assertTrue(self.host.plugin_requests("editor/saveAll"))

    def test_interrupt_sends_ctrl_c_and_restart_restarts(self):
        self.ok("python.repl_run_selection", self.context(selection="1"))
        self.ok("python.repl_interrupt")
        self.assertEqual(self.sent[-1], {"key": "repl:" + self.python, "text": "\u0003", "newline": False, "bracketed": False})
        self.ok("python.repl_restart")
        self.assertTrue(self.created[-1]["restart"])

    def test_interrupt_without_a_repl_says_so(self):
        reply = self.host.command("python.repl_interrupt", self.context())
        self.assertIn("No Python REPL is open", reply["error"]["message"])

    def test_run_in_terminal_runs_the_file_in_its_own_terminal(self):
        self.ok("python.run_in_terminal")
        create = self.created[-1]
        self.assertEqual(create["command"], [self.python, self.path])
        self.assertEqual((create["key"], create["keepOpen"], create["restart"], create["focus"]), ("run", True, True, True))
        self.assertEqual(create["env"]["VIRTUAL_ENV"], os.path.join(self.root, ".venv"))

    def test_the_output_setting_keeps_the_session(self):
        self.host.notify("settings/didChange", {"settings": {"repl": "output"}})
        start = self.host.mark()
        self.ok("python.repl_run_selection", self.context(selection="print('in the session')"))
        self.host.wait_output("Python REPL", "in the session", start=start)
        self.assertEqual(self.created, [])


class OlderChad(HostTest):
    """No `capabilities.terminals`: the Output-panel session and Run."""

    def test_no_terminal_requests(self):
        self.start()
        path = self.write("project/main.py", "x = 1\n")
        start = self.host.mark()
        reply = self.host.command("python.repl_run_selection", {"file": path, "projectRoot": self.root, "selection": "print('fallback')"})
        self.assertNotIn("error", reply)
        self.host.wait_output("Python REPL", "fallback", start=start)
        reply = self.host.command("python.run_in_terminal", {"file": path, "projectRoot": self.root})
        self.assertNotIn("error", reply)
        self.assertEqual(self.host.plugin_requests("terminal/create"), [])
        self.assertTrue(self.host.plugin_requests("task/run"), "Run, in the Output panel")


class ReplLines(unittest.TestCase):
    """Code typed into a REPL a line at a time."""

    def test_blocks_end_with_a_blank_line_and_lose_inner_blank_lines(self):
        code = "def f(x):\n    y = x * 2\n\n    return y\nprint(f(20))\nfor i in range(2):\n    print(i)\n"
        self.assertEqual(plugin.repl_lines(code), "def f(x):\n    y = x * 2\n    return y\n\nprint(f(20))\nfor i in range(2):\n    print(i)\n\n")

    def test_strings_keep_their_blank_lines_and_decorators_stay(self):
        code = 's = """a\n\nb"""\n@staticmethod\ndef g():\n    pass\n'
        self.assertEqual(plugin.repl_lines(code), 's = """a\n\nb"""\n\n@staticmethod\ndef g():\n    pass\n\n')

    def test_one_line_compound_statements_and_shared_lines(self):
        self.assertEqual(plugin.repl_lines("for i in range(2): print(i)\nx = 1; y = 2\n"), "for i in range(2): print(i)\n\nx = 1; y = 2\n")

    def test_indented_selection_is_dedented_and_bad_code_goes_as_written(self):
        self.assertEqual(plugin.repl_lines("    a = 1\n    b = a\n"), "a = 1\nb = a\n")
        self.assertEqual(plugin.repl_lines("x = (1,\n"), "x = (1,\n")
        self.assertEqual(plugin.repl_lines("# only a comment\n"), "")


@unittest.skipIf(os.name == "nt", "a pseudo-terminal (pty) is POSIX")
class RealRepl(unittest.TestCase):
    """What repl_lines makes runs in Python's own line-at-a-time REPL."""

    def run_in_repl(self, text):
        import pty
        env = dict(os.environ, TERM="dumb", PYTHON_BASIC_REPL="1")
        env.pop("PYTHONSTARTUP", None)
        pid, fd = pty.fork()
        if pid == 0:  # the child: the REPL
            os.execve(sys.executable, [sys.executable, "-i", "-q"], env)
        out = b""

        def pump(seconds):
            nonlocal out
            end = time.time() + seconds
            while time.time() < end:
                ready, _, _ = select.select([fd], [], [], 0.05)
                if ready:
                    try:
                        out += os.read(fd, 65536)
                    except OSError:
                        return

        try:
            pump(0.5)
            os.write(fd, text.replace("\n", "\r").encode("utf-8"))
            os.write(fd, b"print('<<end>>')\r")
            deadline = time.time() + 15
            while b"<<end>>\r\n" not in out and time.time() < deadline:
                pump(0.1)
            os.write(fd, b"\x04")
            pump(0.3)
        finally:
            try:
                os.kill(pid, 9)
            except OSError:
                pass
            os.waitpid(pid, 0)
            os.close(fd)
        return re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", out.decode("utf-8", "replace")).replace("\r", "")

    def test_shaped_code_runs_as_a_whole(self):
        code = ("def f(x):\n    y = x * 2\n\n    return y + 1\n"
                "print('f', f(20))\n"
                "class C:\n    '''doc\n\n    more'''\n    n = 3\n\n    def m(self):\n        return self.n\n"
                "for i in range(2):\n    print('i', i)\n"
                "print('m', C().m(), len(C.__doc__.splitlines()))\n")
        text = self.run_in_repl(plugin.repl_lines(code))
        self.assertNotIn("Error", text, text)
        self.assertIn("f 41\n", text)
        self.assertIn("i 0\ni 1\n", text)
        self.assertIn("m 3 3\n", text)


if __name__ == "__main__":
    unittest.main()
