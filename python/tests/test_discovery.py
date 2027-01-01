"""Test discovery (`tests/discover`): pytest's node ids as a tree (classes,
parametrized cases), lines from the syntax tree, the by-name fallback
without pytest, and collection errors.

The pytest cases need an interpreter with pytest: $CHAD_TEST_PYTEST_PYTHON,
else this one if it has pytest; otherwise they're skipped.
"""

import importlib.util
import os
import subprocess
import sys
import unittest

from helpers import TempDirTest, load_plugin

P = load_plugin()

CALC = '''import pytest


def test_add():
    assert 1 + 1 == 2


@pytest.mark.parametrize("a,b", [(1, 2), (2, 2)])
def test_param(a, b):
    assert a < b


class TestSign:
    def test_pos(self):
        assert True

    @pytest.mark.parametrize("x", ["a b", "x::y"])
    def test_ids(self, x):
        assert x

    class TestNested:
        def test_inner(self):
            pass


class Helper:
    def test_not_collected(self):
        pass


class TestWithInit:
    def __init__(self):
        pass

    def test_skipped_by_pytest(self):
        pass


def helper():
    pass
'''


def pytest_python():
    python = os.environ.get("CHAD_TEST_PYTEST_PYTHON")
    if python:
        return python
    return sys.executable if importlib.util.find_spec("pytest") else None


def strip(tree):
    """(id, label, kind, line, [children]) for comparing."""
    return [(n["id"], n["label"], n["kind"], n.get("line"), strip(n.get("children", []))) for n in tree]


class NodeIds(unittest.TestCase):
    def test_split(self):
        self.assertEqual(P.split_nodeid("t.py::A::f[x::y]"), ("t.py", ["A", "f[x::y]"]))
        self.assertEqual(P.split_nodeid("t.py::f"), ("t.py", ["f"]))
        self.assertEqual(P.split_nodeid("t.py"), ("t.py", []))

    def test_tree_from_items(self):
        index = P.syntax_index(CALC)
        self.assertEqual(index["TestSign::TestNested::test_inner"][0], "def")
        items = [
            {"nodeid": "tests/t.py::test_add", "line": 3, "originalname": "test_add"},
            {"nodeid": "tests/t.py::test_param[1-2]", "line": 7, "originalname": "test_param"},
            {"nodeid": "tests/t.py::test_param[2-2]", "line": 7, "originalname": "test_param"},
            {"nodeid": "tests/t.py::TestSign::test_ids[x::y]", "line": 17, "originalname": "test_ids"},
            {"nodeid": "tests/t.py::TestSign::TestNested::test_inner", "line": 21, "originalname": "test_inner"},
        ]
        tree = P.tests_tree(items, index)
        self.assertEqual(strip(tree), [
            ("test_add", "test_add", "test", 3, []),
            ("test_param", "test_param", "test", 8, [
                ("test_param[1-2]", "[1-2]", "test", None, []),
                ("test_param[2-2]", "[2-2]", "test", None, []),
            ]),
            ("TestSign", "TestSign", "group", 12, [
                ("TestSign::test_ids", "test_ids", "test", 17, [("TestSign::test_ids[x::y]", "[x::y]", "test", None, [])]),
                ("TestSign::TestNested", "TestNested", "group", 20, [
                    ("TestSign::TestNested::test_inner", "test_inner", "test", 21, []),
                ]),
            ]),
        ])
        self.assertEqual(tree[1]["runId"], "tests/t.py::test_param")
        self.assertEqual(tree[1]["children"][0]["runId"], "tests/t.py::test_param[1-2]")
        self.assertEqual((tree[2]["line"], tree[2]["endLine"]), (12, 22))

    def test_by_name(self):
        tree = P.tests_by_name("/p/tests/t.py", "/p", P.syntax_index(CALC))
        self.assertEqual([n["id"] for n in tree], ["test_add", "test_param", "TestSign"])
        self.assertEqual([c["id"] for c in tree[2]["children"]], ["TestSign::test_pos", "TestSign::test_ids", "TestSign::TestNested"])
        self.assertEqual(tree[0]["runId"], "tests/t.py::test_add")
        # Broken text: nothing (pytest's error is said instead).
        self.assertEqual(P.syntax_index("def (:\n"), {})


class WithInterpreter(TempDirTest):
    def setUp(self):
        super().setUp()
        P.state["interpreters"].clear()
        self.addCleanup(P.state["interpreters"].clear)
        self.addCleanup(P.state.__setitem__, "settings", {})
        self.write("pyproject.toml", "[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n")
        self.calc = self.write("tests/test_calc.py", CALC)
        self.broken = self.write("tests/test_broken.py", "import nope_not_a_module\n\ndef test_x():\n    pass\n")
        self.write("other/test_outside.py", "def test_outside():\n    pass\n")

    def use(self, python):
        P.state["settings"] = {"interpreter": python}

    def test_pytest_tree_cases_and_errors(self):
        python = pytest_python()
        if not python:
            self.skipTest("no interpreter with pytest (set CHAD_TEST_PYTEST_PYTHON)")
        self.use(python)
        result = P.discover_tests(self.tmp)
        files = {f["path"]: f["tests"] for f in result["files"]}
        # testpaths: only tests/; the broken file by name, with pytest's error.
        self.assertEqual(sorted(files), [self.broken, self.calc])
        tree = files[self.calc]
        ids = [n["id"] for n in tree]
        self.assertEqual(ids, ["test_add", "test_param", "TestSign"])
        self.assertEqual([c["label"] for c in tree[1]["children"]], ["[1-2]", "[2-2]"])
        sign = tree[2]["children"]
        self.assertEqual([n["id"] for n in sign], ["TestSign::test_pos", "TestSign::test_ids", "TestSign::TestNested"])
        self.assertEqual([c["id"] for c in sign[1]["children"]], ["TestSign::test_ids[a b]", "TestSign::test_ids[x::y]"])
        self.assertEqual(sign[1]["runId"], "tests/test_calc.py::TestSign::test_ids")
        self.assertEqual([n["id"] for n in files[self.broken]], ["test_x"])
        self.assertTrue(any("test_broken.py" in n and "nope_not_a_module" in n for n in result["notes"]), result["notes"])
        # Some files: only those; a deleted one isn't listed.
        result = P.discover_tests(self.tmp, [self.calc, os.path.join(self.tmp, "tests/gone.py")])
        self.assertEqual([f["path"] for f in result["files"]], [self.calc])
        self.assertNotIn("notes", result)

    def test_without_pytest_by_name(self):
        # This interpreter without site-packages: no pytest.
        wrapper = os.path.join(self.tmp, "bin", "python")
        os.makedirs(os.path.dirname(wrapper))
        with open(wrapper, "w", encoding="utf-8") as handle:
            handle.write(f'#!/bin/sh\nexec "{sys.executable}" -S "$@"\n')
        os.chmod(wrapper, 0o755)
        if subprocess.run([wrapper, "-c", "import pytest"], check=False, capture_output=True).returncode == 0:
            self.skipTest("pytest importable without site-packages")
        self.use(wrapper)
        result = P.discover_tests(self.tmp)
        paths = [f["path"] for f in result["files"]]
        self.assertEqual(paths, sorted([self.calc, self.broken, os.path.join(self.tmp, "other/test_outside.py")]))
        self.assertIn("pytest isn't installed", result["notes"][0])


if __name__ == "__main__":
    unittest.main()
