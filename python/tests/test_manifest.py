"""plugin.toml: pytest discovery and coverage, consistency, `chad plugin check`
and highlighting (the last two only when `chad` is on PATH)."""

import os
import re
import shutil
import subprocess
import tempfile
import unittest

from helpers import PLUGIN_DIR

with open(os.path.join(PLUGIN_DIR, "plugin.toml"), encoding="utf-8") as _handle:
    MANIFEST = _handle.read()


def must_search(pattern, text, flags=0):
    """re.search that must match."""
    found = re.search(pattern, text, flags)
    assert found is not None, f"no match for {pattern!r}"
    return found


def toml_list(key, section_header):
    section = MANIFEST.split(section_header, 1)[1]
    return must_search(rf"^{key}\s*=\s*(\[.*\])", section, re.MULTILINE).group(1)


class Discovery(unittest.TestCase):
    def test_the_program_finds_the_tests(self):
        section = MANIFEST.split("[test_runners.discovery]", 1)[1].split("\n[", 1)[0]
        self.assertRegex(section, r"(?m)^program = true$")
        self.assertRegex(section, r'(?m)^separator = "::"$')

    def test_coverage_through_pytest_cov(self):
        args = toml_list("coverage_args", "[[test_runners]]")
        self.assertIn('"--cov-report=xml:${coverage.report}"', args)
        self.assertIn('coverage_report = "${run.tmp}/coverage.xml"', MANIFEST)


class Debugger(unittest.TestCase):
    def test_debugpy_is_resolved_with_fallbacks_kept(self):
        self.assertRegex(MANIFEST, r'kind = "debug.resolve"\nfor = "debugpy"')
        # The program's resolve replaces the chain; without it the chain applies.
        launches = MANIFEST.split('request = "launch"')[1:]
        self.assertTrue(launches)
        for section in launches:
            self.assertIn('python = "${tool:python}"', section.split("\n[[", 1)[0])


class Consistency(unittest.TestCase):
    def test_pytest_runs_never_write_a_cache(self):
        for key in ("run_all", "run_file", "run_nearest"):
            with self.subTest(key=key):
                self.assertIn('"no:cacheprovider"', toml_list(key, "[[test_runners]]"))
        self.assertIn('"no:cacheprovider"', toml_list("args", "[test_runners.debug.configuration]"))
        debug_pytest = MANIFEST.split('name = "Python: Debug pytest (current file)"', 1)[1]
        self.assertIn('"no:cacheprovider"', must_search(r"^args\s*=\s*(\[.*\])", debug_pytest, re.MULTILINE).group(1))

    def test_published_variables_are_used(self):
        import helpers
        plugin = helpers.load_plugin()
        assert plugin.__file__ is not None
        with open(plugin.__file__, encoding="utf-8") as handle:
            source = handle.read()
        block = source.split('variables = {', 1)[1].split("}", 1)[0]
        names = re.findall(r'"(\w+)":', block)
        self.assertTrue(names)
        for name in names:
            with self.subTest(name=name):
                used = f"${{var:python.{name}}}" in MANIFEST or f'{{ var = "{name}" }}' in MANIFEST
                self.assertTrue(used, f"python.{name} is published but unused")

    def test_no_jupyter_dependency(self):
        self.assertNotIn("jupyter", MANIFEST.lower().split("# ---------------------------------------------------------------- language")[0].replace("jupyter plugin", ""))
        self.assertNotIn("jupyter-kernel", MANIFEST)
        for key in ("cell_runner", "cell_lenses"):
            self.assertNotIn(f'key = "{key}"', MANIFEST)
        import helpers
        with open(helpers.PROGRAM, encoding="utf-8") as handle:
            self.assertNotIn("jupyter-kernel", handle.read())

    def test_commands_in_manifest_exist_in_program(self):
        import helpers
        plugin = helpers.load_plugin()
        ids = re.findall(r'^\[\[commands\]\]\nid = "([^"]+)"', MANIFEST, re.MULTILINE)
        # `python.pick.<variable>` is Chad's (the variable's picker).
        ids = [i for i in ids if ".pick." not in i]
        self.assertTrue(ids)
        self.assertEqual(sorted(ids), sorted(plugin.COMMANDS))


CHAD = os.environ.get("CHAD_BIN") or shutil.which("chad") or ""
HIGHLIGHT_SAMPLE = '''# %% [markdown]
# Title
#%%
type X = int


@app.route("/x")
@dataclass(frozen=True)
class Point[T]:
    """Doc."""
    x: T


def f[T](x: T, key=lambda y=1: y) -> T:
    name = f"{x!r:>{10}} {f'{x}'} {{lit}}"
    if (n := len(name)) > 3:
        pass
    match x:
        case Point(x=0) | [1, *rest]:
            return x
        case _:
            return None


async def g():
    return [i async for i in aiter() if await i]
'''


@unittest.skipUnless(CHAD, "chad is not on PATH")
def _version(text):
    found = re.search(r"(\d+)\.(\d+)\.(\d+)", text or "")
    return tuple(int(n) for n in found.groups()) if found else None


class WithChad(unittest.TestCase):
    """Runs the installed Chad on the plugin. Skipped when that Chad is older
    than the plugin's min_chad: the manifest uses keys an older Chad refuses,
    so its answers would say nothing about the plugin."""

    @classmethod
    def setUpClass(cls):
        with open(os.path.join(PLUGIN_DIR, "plugin.toml"), encoding="utf-8") as handle:
            needed = _version(must_search(r'^min_chad = "(.*)"', handle.read(), re.MULTILINE).group(1))
        installed = _version(subprocess.run([CHAD, "--version"], check=False, capture_output=True, text=True).stdout)
        if installed is None or (needed and installed < needed):
            raise unittest.SkipTest("installed Chad {} is older than the plugin's min_chad {}".format(".".join(map(str, installed or ())) or "?", ".".join(map(str, needed or ()))))
        cls.tmp = tempfile.mkdtemp(prefix="chad-py-manifest-")
        cls.copy = os.path.join(cls.tmp, "python")
        shutil.copytree(PLUGIN_DIR, cls.copy, ignore=shutil.ignore_patterns("tests", "__pycache__", "target"))
        version = subprocess.run([CHAD, "--version"], check=False, capture_output=True, text=True).stdout
        found = re.search(r"\d+\.\d+\.\d+", version)
        if found:
            path = os.path.join(cls.copy, "plugin.toml")
            with open(path, encoding="utf-8") as handle:
                text = handle.read()
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(re.sub(r'^min_chad = ".*"', f'min_chad = "{found.group(0)}"', text, flags=re.MULTILINE))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, True)

    def test_check_is_clean(self):
        result = subprocess.run([CHAD, "plugin", "check", self.copy], check=False, capture_output=True, text=True, timeout=120)
        lines = (result.stdout + result.stderr).splitlines()
        with open(os.path.join(PLUGIN_DIR, "plugin.toml"), encoding="utf-8") as handle:
            version = must_search(r'^version = "(.*)"', handle.read(), re.MULTILINE).group(1)
        self.assertIn(f"python {version}: no problems", lines, "\n".join(lines))
        self.assertEqual([l for l in lines if "python" in l.lower() and "no problems" not in l], [])

    def captures(self):
        path = os.path.join(self.tmp, "sample.py")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(HIGHLIGHT_SAMPLE)
        result = subprocess.run([CHAD, "plugin", "highlight", path, "--plugin", self.copy],
                                check=False, capture_output=True, text=True, timeout=120)
        found = {}
        for line in result.stdout.splitlines():
            parts = line.split(None, 2)
            if len(parts) == 3 and ":" in parts[0]:
                found.setdefault(parts[2].strip(), []).append((parts[0], parts[1]))
        return found

    def capture_of(self, found, text, where=None):
        names = [(pos, name) for pos, name in found.get(text, []) if where is None or pos == where]
        self.assertTrue(names, f"{text!r} not highlighted")
        return names[0][1]

    def test_highlights(self):
        found = self.captures()
        # `# %%` is a plain comment here: cells are the Jupyter plugin's.
        self.assertEqual(self.capture_of(found, "# %% [markdown]"), "comment")
        self.assertEqual(self.capture_of(found, "#%%"), "comment")
        self.assertEqual(self.capture_of(found, "# Title"), "comment")
        self.assertEqual(self.capture_of(found, "type", "4:1"), "keyword")
        self.assertEqual(self.capture_of(found, "@", "7:1"), "attribute")
        self.assertEqual(self.capture_of(found, "route"), "attribute")
        self.assertEqual(self.capture_of(found, "Point", "9:7"), "type")
        self.assertEqual(self.capture_of(found, '"""Doc."""'), "string")
        self.assertEqual(self.capture_of(found, ":="), "operator")
        self.assertEqual(self.capture_of(found, "lambda"), "keyword")
        self.assertEqual(self.capture_of(found, "y"), "variable.parameter")
        self.assertEqual(self.capture_of(found, "!r"), "function.macro")
        self.assertEqual(self.capture_of(found, "{{"), "string.escape")
        self.assertEqual(self.capture_of(found, "async", "26:15"), "keyword")
        self.assertEqual(self.capture_of(found, "await"), "keyword")
        self.assertEqual(self.capture_of(found, "case"), "keyword")
        # f-string braces are punctuation of the string, not brackets.
        self.assertEqual(self.capture_of(found, "{", "15:14"), "punctuation")


if __name__ == "__main__":
    unittest.main()


def matcher_pattern(matcher_id):
    """The `pattern` regexp and groups of `[[problem_matchers]]` `id`, read
    without a TOML library (Python 3.8+): one inline table per matcher."""
    block = MANIFEST.split(f'[[problem_matchers]]\nid = "{matcher_id}"', 1)[1].split("\n\n", 1)[0]
    line = must_search(r"^pattern = \{ regexp = '(.*?)', (.*) \}$", block, re.MULTILINE)
    groups = {k: int(v) for k, v in re.findall(r"(\w+) = (\d+)", line.group(2))}
    return re.compile(line.group(1)), groups


class ProblemMatchers(unittest.TestCase):
    """The matchers the Lint and Type check tasks name, against the tools'
    real output (ruff 0.x concise, basedpyright 1.x CLI)."""

    RUFF = (
        "pkg/mod.py:1:1: I001 [*] Import block is un-sorted or un-formatted\n"
        "pkg/mod.py:1:8: F401 [*] `os` imported but unused\n"
        "pkg/mod.py:5:12: F821 Undefined name `undefined_name`\n"
        "test_x.py:2:12: PLR0133 Two constants compared in a comparison, consider replacing `1 == 1`\n"
        "Found 4 errors.\n"
        "[*] 2 fixable with `--fix`.\n"
    )
    PYRIGHT = (
        "/p/pkg/mod.py\n"
        '  /p/pkg/mod.py:1:8 - warning: Import "os" is not accessed (reportUnusedImport)\n'
        '  /p/pkg/mod.py:5:12 - error: "undefined_name" is not defined (reportUndefinedVariable)\n'
        "  /p/pkg/mod.py:7:10 - error: Type \"Literal['é']\" is not assignable to declared type \"int\"\n"
        "    \"Literal['é']\" is not assignable to \"int\" (reportAssignmentType)\n"
        "2 errors, 1 warning, 0 notes\n"
    )

    def matches(self, matcher_id, text):
        regexp, g = matcher_pattern(matcher_id)
        found = []
        for line in text.splitlines():
            m = regexp.match(line)
            if m:
                found.append({k: m.group(n) for k, n in g.items()})
        return found

    def test_ruff(self):
        found = self.matches("ruff", self.RUFF)
        self.assertEqual(len(found), 4)
        self.assertEqual(found[1], {"file": "pkg/mod.py", "line": "1", "column": "8", "code": "F401", "message": "`os` imported but unused"})
        self.assertEqual(found[3]["code"], "PLR0133")

    def test_basedpyright(self):
        found = self.matches("basedpyright", self.PYRIGHT)
        self.assertEqual(len(found), 3)
        self.assertEqual(found[1], {"file": "/p/pkg/mod.py", "line": "5", "column": "12", "severity": "error",
                                    "message": '"undefined_name" is not defined', "code": "reportUndefinedVariable"})
        self.assertEqual(found[2]["code"], None, "the rule is on the continuation line")
