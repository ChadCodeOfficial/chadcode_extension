"""The Python REPL (VS Code's "Run Selection/Line in Python REPL")."""

import os
import time
import unittest

from helpers import HostTest, make_venv

SESSION = "Python REPL"


@unittest.skipIf(os.name == "nt", "the session tests use POSIX signals and wrapper scripts")
class Session(HostTest):

    def setUp(self):
        super().setUp()
        self.path = self.write("project/main.py", "x = 1\n")
        self.start()

    def run_code(self, code, wait=True):
        """Run `code` as a selection; the session output it produced."""
        start = self.host.mark()
        reply = self.host.command("python.repl_run_selection",
                                  {"file": self.path, "projectRoot": self.root, "selection": code})
        self.assertNotIn("error", reply)
        if wait:
            self.wait_idle(start)
        return start

    def wait_idle(self, start, timeout=15):
        """The run's progress ended (its status bar fallback removed here:
        the tests' Chad has no `progress` capability)."""
        self.host.wait_for(lambda m: m.get("method") == "ui/status" and m["params"].get("id") == "progress:repl"
                           and m["params"].get("text") is None, timeout, start)

    def texts(self, start):
        """Output after the `>>> label` line of the run that began at `start`."""
        lines = self.host.output(SESSION, start)
        while lines and not lines[0].startswith(">>> "):
            lines.pop(0)
        return lines[1:]

    def test_expression_value_printed_and_none_not(self):
        self.assertEqual(self.texts(self.run_code("1 + 1")), ["2\n"])
        self.assertEqual(self.texts(self.run_code("None")), [])
        self.assertEqual(self.texts(self.run_code("y = 5")), [])
        self.assertEqual(self.texts(self.run_code("y * 2")), ["10\n"])
        self.assertEqual(self.texts(self.run_code("_")), ["10\n"])

    def test_variables_persist_between_runs(self):
        self.run_code("import math\nz = math.pi")
        self.assertEqual(self.texts(self.run_code("round(z, 2)")), ["3.14\n"])

    def test_no_stray_blank_lines(self):
        self.assertEqual(self.texts(self.run_code("print('a')")), ["a\n"])
        self.assertEqual(self.texts(self.run_code("print('a', end='')")), ["a\n"])
        self.assertEqual(self.texts(self.run_code("print('a')\nprint()")), ["a\n", "\n"])
        self.assertEqual(self.texts(self.run_code("print('a\\n\\nb')")), ["a\n", "\n", "b\n"])

    def test_unicode_output(self):
        self.assertEqual(self.texts(self.run_code("print('héllo ✓ 日本 🐍')")), ["héllo ✓ 日本 🐍\n"])

    def test_exception_traceback_trimmed_to_the_input(self):
        text = "".join(self.texts(self.run_code("def f():\n    return 1 / 0\n\nf()")))
        self.assertIn("ZeroDivisionError", text)
        self.assertIn('File "<repl>", line 2, in f', text)
        self.assertNotIn("exec(compile", text)
        self.assertNotIn("<string>", text)
        self.assertEqual(self.texts(self.run_code("41 + 1")), ["42\n"])

    def test_syntax_error(self):
        text = "".join(self.texts(self.run_code("x = (1,\nprint(x")))
        self.assertIn("SyntaxError", text)
        self.assertNotIn("<string>", text)
        self.assertEqual(self.texts(self.run_code("2")), ["2\n"])

    def test_system_exit_keeps_the_session(self):
        self.run_code("keep = 7")
        self.run_code("import sys\nsys.exit(3)")
        self.assertEqual(self.texts(self.run_code("keep")), ["7\n"])

    def test_input_does_not_eat_the_next_run(self):
        text = "".join(self.texts(self.run_code("try:\n    input('name? ')\nexcept EOFError:\n    print('no input')")))
        self.assertIn("no input", text)
        self.assertEqual(self.texts(self.run_code("3 * 3")), ["9\n"])

    def test_user_replacing_stdout_does_not_hang_the_session(self):
        self.run_code("import sys, io\nsys.stdout = io.StringIO()")
        self.run_code("sys.stdout = sys.__stdout__")
        self.assertEqual(self.texts(self.run_code("5")), ["5\n"])

    def test_interrupt_mid_run(self):
        start = self.run_code("import time\nprint('start', flush=True)\ntime.sleep(30)", wait=False)
        self.host.wait_output(SESSION, "start", start=start)
        began = time.time()
        self.assertNotIn("error", self.host.command("python.repl_interrupt", {"file": self.path, "projectRoot": self.root}))
        self.wait_idle(start)
        self.assertLess(time.time() - began, 10)
        self.assertIn("KeyboardInterrupt", "".join(self.host.output(SESSION, start)))
        self.assertEqual(self.texts(self.run_code("6 * 7")), ["42\n"])

    def test_interrupt_while_idle(self):
        self.run_code("a = 1")
        for _ in range(3):
            self.host.command("python.repl_interrupt", {"file": self.path, "projectRoot": self.root})
            time.sleep(0.2)
        self.assertEqual(self.texts(self.run_code("a + 1")), ["2\n"])

    def test_interrupt_without_a_session(self):
        reply = self.host.command("python.repl_interrupt", {"file": self.path, "projectRoot": self.root})
        self.assertNotIn("error", reply)

    def test_process_death_mid_run_restarts_next_time(self):
        start = self.run_code("import os\nos._exit(3)", wait=False)
        self.host.wait_output(SESSION, "[REPL ended]", start=start)
        self.wait_idle(start)
        self.assertEqual(self.texts(self.run_code("8")), ["8\n"])

    def test_session_restarts_when_the_interpreter_changes(self):
        self.run_code("v = 1")
        other = make_venv(os.path.join(self.tmp, "other"))
        self.host.notify("settings/didChange", {"settings": {"interpreter": other}})
        time.sleep(0.3)
        start = self.run_code("'v' in dir()")
        self.assertIn(f"Python REPL: {other}\n", self.host.output(SESSION, start))
        self.assertEqual(self.texts(start), ["False\n"])

    def test_restart_command_clears_state(self):
        self.run_code("w = 1")
        self.host.command("python.repl_restart", {"file": self.path, "projectRoot": self.root})
        self.assertEqual(self.texts(self.run_code("'w' in dir()")), ["False\n"])

    def test_huge_output(self):
        start = self.run_code("for i in range(20000):\n    print(i)\nprint('x' * 300000)")
        lines = self.texts(start)
        self.assertEqual(lines[0], "0\n")
        self.assertEqual(lines[19999], "19999\n")
        self.assertEqual(lines[20000], "x" * 300000 + "\n")

    def test_runs_in_the_project_folder_with_env(self):
        self.write("project/helper_mod.py", "VALUE = 'imported'\n")
        self.write("project/.env", "SECRET=from-env\n")
        self.host.notify("settings/didChange", {"settings": {}})
        time.sleep(0.3)
        self.host.command("python.repl_restart", {"file": self.path, "projectRoot": self.root})
        text = "".join(self.texts(self.run_code("import os, helper_mod\nprint(helper_mod.VALUE, os.environ['SECRET'], os.getcwd())")))
        self.assertEqual(text, f"imported from-env {self.root}\n")

    def test_crlf_file(self):
        path = self.write("project/crlf.py", "x = 2\r\nx * 3\r\n")
        start = self.host.mark()
        self.host.command("python.repl_run_file", {"file": path, "projectRoot": self.root})
        self.wait_idle(start)
        self.assertEqual(self.texts(start), ["6\n"])

    def test_run_file_uses_the_unsaved_buffer(self):
        self.host.handlers["editor/document"] = lambda p: {"text": "print('buffer')\n", "version": 2}
        start = self.host.mark()
        self.host.command("python.repl_run_file", {"file": self.path, "projectRoot": self.root})
        self.wait_idle(start)
        self.assertEqual(self.texts(start), ["buffer\n"])

    def test_nothing_to_run(self):
        reply = self.host.command("python.repl_run_selection", {"file": self.path, "projectRoot": self.root,
                                                           "selection": "   \n  "})
        self.assertEqual(reply["error"]["message"], "Nothing to run")

    def test_current_line_and_indented_selection(self):
        self.write("project/l.py", "x = 1\n    40 + 2\n")
        start = self.host.mark()
        self.host.command("python.repl_run_selection", {"file": os.path.join(self.root, "l.py"), "projectRoot": self.root,
                                                   "cursor": {"line": 1}})
        self.wait_idle(start)
        self.assertEqual(self.texts(start), ["42\n"])
        self.assertEqual(self.texts(self.run_code("    if True:\n        print('ok')\n")), ["ok\n"])

    def test_unicode_output_whatever_the_locale(self):
        self.host.close()
        self.start(env={"LC_ALL": "en_US.ISO8859-1", "LANG": "en_US.ISO8859-1"})
        self.assertEqual(self.texts(self.run_code("print('✓ 日本')")), ["✓ 日本\n"])


if __name__ == "__main__":
    unittest.main()
