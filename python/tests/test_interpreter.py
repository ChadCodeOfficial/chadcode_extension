"""Interpreter discovery, project config (pyrightconfig / pyproject)."""

import json
import os
import shutil
import sys
import types
import unittest
from unittest import mock

from helpers import TempDirTest, load_plugin, make_python, make_venv

REAL_WHICH = shutil.which


class DiscoveryTest(TempDirTest):
    def setUp(self):
        super().setUp()
        self.P = load_plugin()
        self.root = os.path.join(self.tmp, "proj")
        os.makedirs(self.root)
        self.data = os.path.join(self.tmp, "data", "plugin-data", "python")
        patcher = mock.patch.dict(os.environ, {"CHAD_PLUGIN_DATA": self.data})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("VIRTUAL_ENV", None)
        # No interpreter on PATH unless a test adds one; no Poetry.
        self.path_dir = os.path.join(self.tmp, "pathbin")
        os.makedirs(self.path_dir)
        which = mock.patch.object(self.P.shutil, "which",
                                  side_effect=lambda name, *a, **k: REAL_WHICH(name, path=self.path_dir))
        which.start()
        self.addCleanup(which.stop)

    def find(self, **settings):
        self.P.state["settings"] = settings
        return self.P.find_interpreter(self.root, use_cache=False)


class Discovery(DiscoveryTest):
    def test_nothing_found(self):
        with self.assertRaises(self.P.UserError) as err:
            self.find()
        self.assertIn("No Python found", str(err.exception))

    def test_path_fallback(self):
        python = make_python(os.path.join(self.path_dir, "python3"))
        self.assertEqual(self.find(), (python, "PATH"))

    def test_setting_as_executable_path(self):
        python = make_python(os.path.join(self.tmp, "elsewhere", "bin", "python3.12"))
        self.assertEqual(self.find(interpreter=python), (python, "setting"))

    def test_setting_as_venv_folder(self):
        python = make_venv(os.path.join(self.tmp, "envs", "proj-env"))
        self.assertEqual(self.find(interpreter=os.path.join(self.tmp, "envs", "proj-env")), (python, "setting"))

    def test_setting_with_tilde(self):
        python = make_venv(os.path.join(self.tmp, "home", "venvs", "a"))
        with mock.patch.dict(os.environ, {"HOME": os.path.join(self.tmp, "home")}):
            self.assertEqual(self.find(interpreter="~/venvs/a")[0], python)

    def test_setting_as_name_on_path(self):
        python = make_python(os.path.join(self.path_dir, "python3.11"))
        self.assertEqual(self.find(interpreter="python3.11"), (python, "setting"))

    def test_setting_relative_path_is_relative_to_the_project(self):
        python = make_venv(os.path.join(self.root, "envs", "dev"))
        self.assertEqual(self.find(interpreter="envs/dev")[0], python)
        self.assertEqual(self.find(interpreter="envs/dev/bin/python")[0], python)

    def test_setting_bare_folder_name_is_relative_to_the_project_not_cwd(self):
        python = make_venv(os.path.join(self.root, ".venv-3.12"))
        elsewhere = os.path.join(self.tmp, "cwd")
        os.makedirs(os.path.join(elsewhere, ".venv-3.12"))  # same name, not a venv, in the cwd
        old = os.getcwd()
        os.chdir(elsewhere)
        try:
            self.assertEqual(self.find(interpreter=".venv-3.12")[0], python)
        finally:
            os.chdir(old)

    def test_setting_missing_is_an_error(self):
        make_venv(os.path.join(self.root, ".venv"))
        for value in ("/no/such/python", "no-such-python-name", "missing/dir"):
            with self.subTest(value=value):
                with self.assertRaises(self.P.UserError) as err:
                    self.find(interpreter=value)
                self.assertIn(value, str(err.exception))

    def test_setting_folder_that_is_not_a_venv_is_an_error(self):
        os.makedirs(os.path.join(self.root, "notenv"))
        with self.assertRaises(self.P.UserError):
            self.find(interpreter=os.path.join(self.root, "notenv"))

    def legacy(self, picks):
        """interpreters.json of a version before 0.4."""
        os.makedirs(self.data, exist_ok=True)
        with open(os.path.join(self.data, "interpreters.json"), "w") as handle:
            json.dump(picks, handle)

    def test_another_projects_old_pick_in_the_user_settings_is_ignored(self):
        # Before 0.4 a pick went to the user's settings, so it followed the
        # user to every project.
        python = make_venv(os.path.join(self.root, ".venv"))
        elsewhere = make_venv(os.path.join(self.tmp, "a", ".venv"))
        self.legacy({os.path.join(self.tmp, "a"): elsewhere})
        self.assertEqual(self.find(interpreter=elsewhere), (python, ".venv"))

    def test_this_projects_old_pick_counts(self):
        make_venv(os.path.join(self.root, ".venv"))
        other = make_venv(os.path.join(self.root, "other"))
        self.legacy({self.root: other, os.path.join(self.tmp, "b"): other})
        self.assertEqual(self.find(interpreter=other), (other, "setting"))

    def test_a_setting_no_old_pick_names_is_used(self):
        make_venv(os.path.join(self.root, ".venv"))
        mine = make_venv(os.path.join(self.tmp, "mine"))
        self.legacy({os.path.join(self.tmp, "a"): make_venv(os.path.join(self.tmp, "a", ".venv"))})
        self.assertEqual(self.find(interpreter=mine), (mine, "setting"))

    def test_old_pick_markers_mean_automatic(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        for marker in ("__auto__", "__path__"):
            self.assertEqual(self.find(interpreter=marker), (python, ".venv"))

    def test_corrupt_old_picks_are_ignored(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        os.makedirs(self.data)
        with open(os.path.join(self.data, "interpreters.json"), "w") as handle:
            handle.write("{oops")
        self.assertEqual(self.find(), (python, ".venv"))
        self.assertEqual(self.P.legacy_picks(), {})

    def test_status_item(self):
        venv = os.path.join(self.root, ".venv")
        python = make_venv(venv)
        text, short, tooltip = self.P.interpreter_status(self.root, python, ".venv", "3.12.1")
        self.assertEqual((text, short), ("Python 3.12.1 (.venv)", "3.12.1"))
        self.assertIn(f"`{python}`", tooltip)
        self.assertIn("From the project's `.venv`", tooltip)
        text, _, tooltip = self.P.interpreter_status(self.root, "/usr/bin/python3", "PATH", "3.9.6")
        self.assertEqual(text, "Python 3.9.6")
        self.assertIn("From PATH", tooltip)

    def test_traceback_target(self):
        path = os.path.join(self.root, "app", "x.py")
        os.makedirs(os.path.dirname(path))
        open(path, "w").close()
        self.assertEqual(self.P.traceback_target(["app/x.py", "12"], self.root), (path, 11))
        self.assertEqual(self.P.traceback_target([path, "1"], self.root), (path, 0))
        self.assertIsNone(self.P.traceback_target(["<stdin>", "1"], self.root))
        self.assertIsNone(self.P.traceback_target(["gone.py", "3"], self.root))
        self.assertIsNone(self.P.traceback_target("x.py", self.root))

    def test_virtual_env(self):
        make_venv(os.path.join(self.root, ".venv"))
        env = os.path.join(self.tmp, "activated")
        python = make_venv(env)
        with mock.patch.dict(os.environ, {"VIRTUAL_ENV": env}):
            self.assertEqual(self.find(), (python, "$VIRTUAL_ENV"))

    def test_virtual_env_without_python_is_skipped(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        with mock.patch.dict(os.environ, {"VIRTUAL_ENV": os.path.join(self.tmp, "nothing")}):
            self.assertEqual(self.find(), (python, ".venv"))

    def test_project_venv_names_in_order(self):
        for name in (".env", "env", "venv", ".venv"):
            python = make_venv(os.path.join(self.root, name))
            self.assertEqual(self.find(), (python, name))

    def test_project_venv_needs_pyvenv_cfg(self):
        make_venv(os.path.join(self.root, ".venv"), cfg=False)
        python = make_venv(os.path.join(self.root, "env"))
        self.assertEqual(self.find(), (python, "env"))

    def test_dotenv_file_is_not_a_venv(self):
        self.write("proj/.env", "A=1\n")
        python = make_python(os.path.join(self.path_dir, "python3"))
        self.assertEqual(self.find(), (python, "PATH"))

    def test_poetry_absent(self):
        self.write("proj/poetry.lock", "")
        self.write("proj/pyproject.toml", "[tool.poetry]\nname = 'x'\n")
        python = make_python(os.path.join(self.path_dir, "python3"))
        self.assertIsNone(self.P.poetry_env(self.root))
        self.assertEqual(self.find(), (python, "PATH"))

    def test_poetry_present(self):
        self.write("proj/poetry.lock", "")
        env = os.path.join(self.tmp, "cache", "virtualenvs", "proj-abc-py3.12")
        python = make_venv(env)
        poetry = os.path.join(self.path_dir, "poetry")
        with open(poetry, "w") as handle:
            handle.write(f"#!/bin/sh\necho '{env}'\n")
        os.chmod(poetry, 0o755)
        self.assertEqual(self.find(), (python, "Poetry"))

    def test_cache(self):
        first = make_venv(os.path.join(self.root, "venv"))
        self.P.state["settings"] = {}
        self.assertEqual(self.P.find_interpreter(self.root)[0], first)
        make_venv(os.path.join(self.root, ".venv"))
        self.assertEqual(self.P.find_interpreter(self.root)[0], first)
        self.P.state["interpreters"].clear()
        self.assertNotEqual(self.P.find_interpreter(self.root)[0], first)

    def test_interpreter_venv(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        self.assertEqual(self.P.interpreter_venv(python), os.path.join(self.root, ".venv"))
        self.assertIsNone(self.P.interpreter_venv(make_python(os.path.join(self.path_dir, "python3"))))


class WindowsLayout(DiscoveryTest):
    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(self.P, "IS_WINDOWS", True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_venv_scripts_python_exe(self):
        python = make_venv(os.path.join(self.root, ".venv"), windows=True)
        self.assertEqual(self.P.venv_python(os.path.join(self.root, ".venv")), python)
        self.assertEqual(self.find(), (python, ".venv"))
        self.assertEqual(self.P.interpreter_venv(python), os.path.join(self.root, ".venv"))

    def test_posix_layout_is_not_a_windows_venv(self):
        make_venv(os.path.join(self.root, ".venv"))
        self.assertIsNone(self.P.venv_python(os.path.join(self.root, ".venv")))

    def test_env_tool_and_exe(self):
        python = make_venv(os.path.join(self.root, ".venv"), windows=True)
        open(os.path.join(os.path.dirname(python), "ruff.exe"), "w").close()
        self.assertEqual(self.P.env_tool(python, "ruff"), os.path.join(os.path.dirname(python), "ruff.exe"))
        self.assertIsNone(self.P.env_tool(python, "pytest"))


class PyrightConfig(DiscoveryTest):
    def test_pyrightconfig_venv(self):
        python = make_venv(os.path.join(self.root, "envs", "main"))
        make_venv(os.path.join(self.root, ".venv"))
        self.write("proj/pyrightconfig.json", json.dumps({"venvPath": "envs", "venv": "main"}))
        self.assertEqual(self.find(), (python, "pyright config"))

    def test_pyrightconfig_default_venv_path_is_the_root(self):
        python = make_venv(os.path.join(self.root, "myenv"))
        self.write("proj/pyrightconfig.json", '{"venv": "myenv"}')
        self.assertEqual(self.find()[0], python)

    def test_pyrightconfig_with_comments_and_trailing_commas(self):
        python = make_venv(os.path.join(self.root, "envs", "main"))
        self.write("proj/pyrightconfig.json", """{
  // where the venv lives
  "venvPath": "envs", // inline comment
  /* block
     comment */
  "venv": "main",
  "include": ["src/*", "tests/**/*.py"],  /* trailing */
  "exclude": ["**/node_modules", "http://x//y"],
}
""")
        _path, config = self.P.pyright_config(self.root)
        self.assertEqual(config["venv"], "main")
        self.assertEqual(config["include"], ["src/*", "tests/**/*.py"])
        self.assertEqual(config["exclude"], ["**/node_modules", "http://x//y"])
        self.assertEqual(self.find()[0], python)

    def test_strings_with_comment_like_text_survive(self):
        text = '{"a": "// not a comment", "b": "/* nor this */", "c": "quote \\" // still string",}'
        self.assertEqual(json.loads(self.P.strip_json_comments(text)),
                         {"a": "// not a comment", "b": "/* nor this */", "c": 'quote " // still string'})

    def test_broken_pyrightconfig_is_ignored(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        self.write("proj/pyrightconfig.json", "{broken")
        self.assertEqual(self.find(), (python, ".venv"))

    def test_pyrightconfig_not_an_object(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        self.write("proj/pyrightconfig.json", "[1, 2]")
        self.assertEqual(self.find(), (python, ".venv"))

    def test_pyrightconfig_venv_missing_falls_through(self):
        python = make_venv(os.path.join(self.root, ".venv"))
        self.write("proj/pyrightconfig.json", '{"venv": "nope"}')
        self.assertEqual(self.find(), (python, ".venv"))

    PYPROJECT = """[project]
name = "x"

[tool.basedpyright]
# comment
venvPath = "envs"
venv = 'main'   # trailing comment
typeCheckingMode = "strict"

[tool.ruff]
venv = "wrong"
"""

    def test_pyproject_without_tomllib(self):
        python = make_venv(os.path.join(self.root, "envs", "main"))
        self.write("proj/pyproject.toml", self.PYPROJECT)
        with mock.patch.object(self.P, "load_toml", return_value=None):
            path, config = self.P.pyright_config(self.root)
            self.assertTrue(path.endswith("pyproject.toml"))
            self.assertEqual(config.get("venv"), "main")
            self.assertEqual(config.get("venvPath"), "envs")
            self.assertEqual(self.find(), (python, "pyright config"))

    def test_pyproject_pyright_table_without_tomllib(self):
        self.write("proj/pyproject.toml", '[tool.pyright]\nvenv = ".venv"\n')
        with mock.patch.object(self.P, "load_toml", return_value=None):
            _path, config = self.P.pyright_config(self.root)
        self.assertEqual(config, {"venv": ".venv"})

    def test_pyproject_with_tomllib(self):
        python = make_venv(os.path.join(self.root, "envs", "main"))
        self.write("proj/pyproject.toml", self.PYPROJECT)
        fake = types.SimpleNamespace(load=lambda handle: {"tool": {"basedpyright": {"venvPath": "envs", "venv": "main"}}})
        with mock.patch.dict(sys.modules, {"tomllib": fake}):
            self.assertEqual(self.P.pyright_config(self.root)[1], {"venvPath": "envs", "venv": "main"})
            self.assertEqual(self.find(), (python, "pyright config"))

    def test_pyproject_without_pyright_table(self):
        self.write("proj/pyproject.toml", "[project]\nname = 'x'\n")
        with mock.patch.object(self.P, "load_toml", return_value=None):
            self.assertEqual(self.P.pyright_config(self.root), (None, None))

    def test_pyproject_not_utf8(self):
        with open(os.path.join(self.root, "pyproject.toml"), "wb") as handle:
            handle.write(b"[tool.basedpyright]\nvenv = '\xff'\n")
        with mock.patch.object(self.P, "load_toml", return_value=None):
            self.P.pyright_config(self.root)  # no exception


if __name__ == "__main__":
    unittest.main()
