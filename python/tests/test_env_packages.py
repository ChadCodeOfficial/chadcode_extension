"""Environment files, package manager choice, install argv, package names."""

import os
import shutil
import unittest
from unittest import mock

from helpers import TempDirTest, load_plugin, make_python, make_venv

REAL_WHICH = shutil.which
P = load_plugin()


class EnvLines(unittest.TestCase):
    def parse(self, text):
        return P.parse_env_lines(text.splitlines())

    def test_basic(self):
        self.assertEqual(self.parse("A=1\nB=two words\n"), {"A": "1", "B": "two words"})

    def test_export_comments_blank_and_no_equals(self):
        self.assertEqual(self.parse("# c\n\nexport A=1\nexport  B = 2 \nNOVALUE\n   # indented\n"),
                         {"A": "1", "B": "2"})

    def test_quotes(self):
        self.assertEqual(self.parse("A=\"x y\"\nB='q'\nC=\"\"\nD=''\nE=\"it's\"\nF='say \"hi\"'\n"),
                         {"A": "x y", "B": "q", "C": "", "D": "", "E": "it's", "F": 'say "hi"'})

    def test_double_quote_escapes(self):
        self.assertEqual(self.parse('A="a\\nb"\nB=\'a\\nb\'\nC="q\\"q"\n'),
                         {"A": "a\nb", "B": "a\\nb", "C": 'q"q'})

    def test_inline_comments(self):
        self.assertEqual(self.parse('A=val # comment\nB="x" # c\nC=a#b\nD=\'#not\' #yes\n'),
                         {"A": "val", "B": "x", "C": "a#b", "D": "#not"})

    def test_equals_in_values_and_empty_values(self):
        self.assertEqual(self.parse("URL=postgres://u:p@h/db?x=1&y=2\nEMPTY=\nSP= \n"),
                         {"URL": "postgres://u:p@h/db?x=1&y=2", "EMPTY": "", "SP": ""})

    def test_no_trailing_newline_and_crlf(self):
        self.assertEqual(P.parse_env_lines("A=1\r\nB=2".splitlines()), {"A": "1", "B": "2"})

    def test_bom(self):
        self.assertEqual(self.parse("\ufeffFIRST=1\nB=2\n"), {"FIRST": "1", "B": "2"})

    def test_bad_keys_are_skipped(self):
        self.assertEqual(self.parse("=x\n1A=x\nA B=x\nA-B=x\nOK_1=y\n_U=z\n"), {"OK_1": "y", "_U": "z"})

    def test_unclosed_quote_keeps_text(self):
        self.assertEqual(self.parse('A="abc\n'), {"A": '"abc'})

    def test_non_strings_in_settings_are_skipped(self):
        self.assertEqual(P.parse_env_lines(["A=1", None, 3, "B=2"]), {"A": "1", "B": "2"})


class ExtraEnv(TempDirTest):
    def setUp(self):
        super().setUp()
        P.state["settings"] = {}

    def test_env_file_and_settings(self):
        self.write(".env", "\ufeffFROM_FILE=1\nSHARED=file\n")
        P.state["settings"] = {"env": ["SHARED=setting", "X=y"]}
        env = P.extra_env(self.tmp)
        self.assertEqual(env["FROM_FILE"], "1")
        self.assertEqual(env["SHARED"], "setting")
        self.assertEqual(env["PYTHONUNBUFFERED"], "1")
        self.assertEqual(env["PYTHONIOENCODING"], "utf-8")

    def test_user_can_override_io_encoding(self):
        P.state["settings"] = {"env": ["PYTHONIOENCODING=latin-1"]}
        self.assertEqual(P.extra_env(self.tmp)["PYTHONIOENCODING"], "latin-1")

    def test_env_file_setting(self):
        self.write("config/dev.env", "A=1\n")
        absolute = self.write("abs.env", "B=2\n")
        P.state["settings"] = {"env_file": "config/dev.env"}
        self.assertEqual(P.extra_env(self.tmp).get("A"), "1")
        P.state["settings"] = {"env_file": absolute}
        self.assertEqual(P.extra_env(self.tmp).get("B"), "2")
        P.state["settings"] = {"env_file": ""}
        self.write(".env", "C=3\n")
        self.assertNotIn("C", P.extra_env(self.tmp))
        P.state["settings"] = {"env_file": "missing.env"}
        P.extra_env(self.tmp)

    def test_env_file_not_utf8_is_ignored(self):
        with open(os.path.join(self.tmp, ".env"), "wb") as handle:
            handle.write(b"A=\xff\xfe\n")
        P.extra_env(self.tmp)

    def test_venv_activation(self):
        python = make_venv(os.path.join(self.tmp, ".venv"))
        env = P.extra_env(self.tmp, python)
        self.assertEqual(env["VIRTUAL_ENV"], os.path.join(self.tmp, ".venv"))
        self.assertTrue(env["PATH"].startswith(os.path.join(self.tmp, ".venv", "bin") + os.pathsep))
        self.assertNotIn("VIRTUAL_ENV", P.extra_env(self.tmp, make_python(os.path.join(self.tmp, "x", "python"))))


class ListSettings(unittest.TestCase):
    def test_list_setting_accepts_a_string(self):
        P.state["settings"] = {"run_args": "--a 'b c'", "interpreter_args": ["-X", "dev"]}
        self.assertEqual(P.list_setting("run_args"), ["--a", "b c"])
        self.assertEqual(P.list_setting("interpreter_args"), ["-X", "dev"])
        P.state["settings"] = {"run_args": None}
        self.assertEqual(P.list_setting("run_args"), [])
        P.state["settings"] = {"run_args": [1, "x"]}
        self.assertEqual(P.list_setting("run_args"), ["1", "x"])


class PackageManager(TempDirTest):
    def setUp(self):
        super().setUp()
        self.bin = os.path.join(self.tmp, "bin")
        os.makedirs(self.bin)
        patcher = mock.patch.object(P.shutil, "which", side_effect=lambda n, *a, **k: REAL_WHICH(n, path=self.bin))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.root = os.path.join(self.tmp, "proj")
        os.makedirs(self.root)
        P.state["settings"] = {}
        P.state["interpreters"].clear()

    def tool(self, name):
        return make_python(os.path.join(self.bin, name))

    def manager(self, **settings):
        P.state["settings"] = settings
        return P.package_manager(self.root)

    def test_setting_wins(self):
        self.tool("uv")
        self.assertEqual(self.manager(package_manager="pip"), "pip")
        self.assertEqual(self.manager(package_manager="poetry"), "poetry")

    def test_nothing_installed_is_pip(self):
        self.write("proj/uv.lock", "")
        self.write("proj/poetry.lock", "")
        self.assertEqual(self.manager(), "pip")

    def test_uv_lock(self):
        self.tool("uv")
        self.write("proj/uv.lock", "")
        self.write("proj/requirements.txt", "")
        self.assertEqual(self.manager(), "uv")

    def test_tool_uv_table(self):
        self.tool("uv")
        self.write("proj/pyproject.toml", "[project]\nname='x'\n[tool.uv]\ndev-dependencies = []\n")
        self.write("proj/requirements.txt", "")
        self.assertEqual(self.manager(), "uv")

    def test_poetry(self):
        self.tool("uv")
        self.tool("poetry")
        self.write("proj/poetry.lock", "")
        self.assertEqual(self.manager(), "poetry")
        os.remove(os.path.join(self.root, "poetry.lock"))
        self.write("proj/pyproject.toml", "[tool.poetry]\nname='x'\n")
        self.assertEqual(self.manager(), "poetry")

    def test_poetry_project_without_poetry(self):
        self.write("proj/poetry.lock", "")
        self.assertEqual(self.manager(), "pip")

    def test_requirements_only_with_uv_is_pip(self):
        self.tool("uv")
        self.write("proj/requirements.txt", "")
        self.assertEqual(self.manager(), "pip")

    def test_uv_on_path_for_new_projects(self):
        self.tool("uv")
        self.assertEqual(self.manager(), "uv")

    def test_need_tool_message(self):
        with self.assertRaises(P.UserError) as err:
            P.need_tool("uv", "")
        self.assertEqual(str(err.exception), "uv not found")
        with self.assertRaises(P.UserError) as err:
            P.need_tool("poetry", "Install it from python-poetry.org")
        self.assertEqual(str(err.exception), "poetry not found. Install it from python-poetry.org")


class InstallArgv(PackageManager):
    def setUp(self):
        super().setUp()
        self.python = make_venv(os.path.join(self.root, ".venv"))

    def argv(self, words, project=True, **settings):
        P.state["settings"] = settings
        P.state["interpreters"].clear()
        return P.install_argv(self.root, words, project)

    def test_pip(self):
        self.assertEqual(self.argv(["requests", "--dev"], package_manager="pip"),
                         [self.python, "-m", "pip", "install", "requests"])

    def test_uv_with_project_table(self):
        uv = self.tool("uv")
        self.write("proj/pyproject.toml", "[project]\nname = 'x'\n")
        self.assertEqual(self.argv(["requests"], package_manager="uv"), [uv, "add", "requests"])
        self.assertEqual(self.argv(["--dev", "pytest"], package_manager="uv"), [uv, "add", "--dev", "pytest"])
        self.assertEqual(self.argv(["-e", "."], package_manager="uv"),
                         [uv, "pip", "install", "--python", self.python, "-e", "."])
        self.assertEqual(self.argv(["requests"], project=False, package_manager="uv"),
                         [uv, "pip", "install", "--python", self.python, "requests"])

    def test_uv_without_project_table(self):
        uv = self.tool("uv")
        self.assertEqual(self.argv(["--dev", "pytest"], package_manager="uv"),
                         [uv, "pip", "install", "--python", self.python, "pytest"])

    def test_uv_missing(self):
        with self.assertRaises(P.UserError):
            self.argv(["x"], package_manager="uv")

    def test_poetry(self):
        poetry = self.tool("poetry")
        self.assertEqual(self.argv(["--dev", "pytest"], package_manager="poetry"),
                         [poetry, "add", "--group=dev", "pytest"])
        self.assertEqual(self.argv(["ipykernel"], project=False, package_manager="poetry"),
                         [self.python, "-m", "pip", "install", "ipykernel"])


class PackageNames(unittest.TestCase):
    def test_valid(self):
        for name in ("requests", "ipykernel", "Django", "zope.interface", "typing_extensions", "a",
                     "requests>=2", "requests>=2,<3", "numpy ~= 1.26", "django[bcrypt]==5.0",
                     "pkg[a,b]>=1.0.post1", "torch==2.1.0+cpu", "x!=1.*"):
            with self.subTest(name=name):
                self.assertTrue(P.valid_package(name))

    def test_invalid(self):
        for name in ("", " ", "-e .", "-e", "--index-url x", "--index-url=http://evil", "requests --index-url x",
                     "requests -e .", "pkg @ https://evil/x.whl", "git+https://x/y", "./local", "/abs/path",
                     "x; rm -rf /", "x && y", "a\nb", "requests>=2 --pre", "x" * 300, None, 3, ["x"],
                     "pkg ; python_version<'3'"):
            with self.subTest(name=name):
                self.assertFalse(P.valid_package(name))


class GuessModule(TempDirTest):
    def test_guesses(self):
        root = self.tmp
        j = os.path.join
        self.assertEqual(P.guess_module(j(root, "app.py"), root), "app")
        self.assertEqual(P.guess_module(j(root, "pkg", "mod.py"), root), "pkg.mod")
        self.assertEqual(P.guess_module(j(root, "src", "pkg", "mod.py"), root), "pkg.mod")
        self.assertEqual(P.guess_module(j(root, "src", "pkg", "__init__.py"), root), "pkg")
        self.assertEqual(P.guess_module(j(root, "src", "pkg", "__main__.py"), root), "pkg")
        self.assertEqual(P.guess_module(j(root, "__init__.py"), root), "")

    def test_outside_project_and_non_python(self):
        self.assertEqual(P.guess_module("/elsewhere/x.py", self.tmp), "")
        self.assertEqual(P.guess_module(os.path.join(self.tmp, "README.md"), self.tmp), "")

    def test_other_drive_on_windows(self):
        with mock.patch.object(P.os.path, "relpath", side_effect=ValueError("path is on mount 'D:'")):
            self.assertEqual(P.guess_module("D:\\x\\y.py", "C:\\proj"), "")


class Requirements(TempDirTest):
    def test_requirements_files(self):
        for name in ("requirements.txt", "requirements-dev.txt", "dev-requirements.txt", "requirements.in",
                     "requirements_test.txt", "other.txt"):
            self.write(name)
        self.assertEqual(P.requirements_files(self.tmp),
                         ["dev-requirements.txt", "requirements-dev.txt", "requirements.txt", "requirements_test.txt"])


if __name__ == "__main__":
    unittest.main()
