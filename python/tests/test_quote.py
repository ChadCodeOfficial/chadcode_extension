"""quote(): argv -> one shell line for task/run (`sh -c` / `cmd /D /S /C`).
Nothing in an argument may reach the shell as syntax."""

import os
import subprocess
import sys
import unittest
from unittest import mock

from helpers import TempDirTest, load_plugin

P = load_plugin()

NASTY = [
    "", " ", "plain", "with space", "it's", 'say "hi"', "$(touch PWNED)", "`touch PWNED`", "a;touch PWNED",
    "a && touch PWNED", "a | cat", "a > out", "<in", "${HOME}", "$HOME", "%PATH%", "100%", "!x!", "a^b",
    "(paren)", "back\\slash\\", 'trail\\"', "\\\\server\\share\\x y\\", "tab\there", "glob*?[x]", "~",
    "-flag", "--x=1 2", "ünïcode ✓ 日本", "#hash", "a=b", "{a,b}",
]


@unittest.skipIf(os.name == "nt", "POSIX shell")
class PosixQuote(TempDirTest):
    def test_sh_gets_back_exactly_the_argv(self):
        argv = [sys.executable, "-c", "import sys, json; print(json.dumps(sys.argv[1:]))"] + NASTY + ["a\nb"]
        line = P.quote(argv)
        result = subprocess.run(["/bin/sh", "-c", line], check=False, cwd=self.tmp, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        import json
        self.assertEqual(json.loads(result.stdout), NASTY + ["a\nb"])
        self.assertEqual(os.listdir(self.tmp), [])


# ---------------------------------------------------------------- Windows
# Chad runs the line as `cmd.exe /D /S /C "<line>"`: cmd removes the outer
# quotes, then reads the line itself (metacharacters, %VAR%, ^ escapes,
# "…" regions), then the program splits what's left with the C runtime's
# rules. Simulate both and check the program gets the argv back while cmd
# never sees an unescaped metacharacter.


def cmd_parse(line):
    """What cmd passes on, or raises AssertionError when cmd would act on
    something (an operator, a variable) in the line."""
    out = []
    quoted = False
    i = 0
    while i < len(line):
        c = line[i]
        if c == "\n" or c == "\r":
            raise AssertionError(f"newline ends the command in cmd: {line!r}")
        if c == '"':
            quoted = not quoted
            out.append(c)
        elif c == "%":
            # An unescaped %NAME% expands, inside quotes too (^ only works outside).
            if "%" in line[i + 1:]:
                raise AssertionError(f"cmd would expand a %variable% in {line!r}")
            out.append(c)
        elif quoted:
            out.append(c)
        elif c == "^":
            i += 1
            if i < len(line):
                out.append(line[i])
        elif c in "&|<>()":
            raise AssertionError(f"cmd would act on {c!r} in {line!r}")
        else:
            out.append(c)
        i += 1
    return "".join(out)


def crt_split(text):
    """CommandLineToArgvW / the MSVC runtime's argument splitting."""
    args, cur, quoted, has, i = [], [], False, False, 0
    while i < len(text):
        c = text[i]
        if c == "\\":
            n = 0
            while i < len(text) and text[i] == "\\":
                n += 1
                i += 1
            if i < len(text) and text[i] == '"':
                cur.append("\\" * (n // 2))
                if n % 2:
                    cur.append('"')
                    i += 1
            else:
                cur.append("\\" * n)
            has = True
            continue
        if c == '"':
            if quoted and i + 1 < len(text) and text[i + 1] == '"':
                cur.append('"')
                i += 2
                continue
            quoted = not quoted
            has = True
            i += 1
            continue
        if c in " \t" and not quoted:
            if has:
                args.append("".join(cur))
                cur, has = [], False
            i += 1
            continue
        cur.append(c)
        has = True
        i += 1
    if has:
        args.append("".join(cur))
    return args


class WindowsQuote(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(P, "IS_WINDOWS", True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def check(self, argv):
        line = P.quote(argv)
        self.assertEqual(crt_split(cmd_parse(line)), argv, line)

    def test_simple(self):
        self.check(["C:\\Python312\\python.exe", "C:\\proj\\main.py"])
        self.check(["C:\\Program Files\\Python\\python.exe", "-m", "pytest", "-q"])

    def test_every_nasty_argument(self):
        for arg in NASTY:
            with self.subTest(arg=arg):
                self.check(["C:\\py\\python.exe", arg])

    def test_quote_then_operator_cannot_escape(self):
        self.check(["python", 'a" & calc & "b'])
        self.check(["python", 'C:\\a&b\\x.py', "x|y", "%USERPROFILE%"])

    def test_newline_is_refused(self):
        with self.assertRaises(P.UserError):
            P.quote(["python", "a\nb"])


if __name__ == "__main__":
    unittest.main()
