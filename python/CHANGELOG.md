# Changelog

## 0.4.4

- New home: ChadCodeOfficial/chadcode_extension. Nothing else changed.

## 0.4.3

- The menu Chad shows after `<leader>y` has a name instead of `+more`.

## 0.4.2

- A logo, shown in the Plugins popup and in Browse.

## 0.4.1

- Newer copy of Chad's Python plugin SDK. Nothing else changes.

## 0.4.0

Needs Chad 0.8.84 or newer.

- The vendored SDK answers Chad's `$/ping`, so Chad notices quickly if
  the program stops reading.
- The interpreter is per project: a pick goes to the *Python interpreter*
  setting of the project (`.chad/config.toml`), not your own config, where
  0.3 put it (so a pick in one project was used in every other). A value an
  older version left in your config that is another project's pick is
  ignored, and this project's pick from `interpreters.json` moves to its
  settings once; the file is no longer written.
- A status item shows the interpreter (`Python 3.12 (.venv)`, `3.12` when
  the bar is narrow, a Markdown tooltip); a click opens what's found as a
  menu, the one in use ticked, then *Enter a path…* and *Automatic* (the
  variable's actions, also new commands).
- The REPL's running code and the interpreter search show as progress
  (Cancel interrupts the REPL) instead of a status item.
- Terminal links: a traceback's `File "x.py", line 12` opens the file at
  that line.
- The explorer folds `uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile*`,
  `.python-version`, `requirements*.txt`, `ruff.toml`, `setup.cfg`,
  `setup.py` and `MANIFEST.in` under `pyproject.toml`.
- *New from template…*: pytest file, module with `__main__`, dataclass.
- The `python-env` service has a schema (`schema/python-env.json`).
- `permissions`: state; it runs Python and the package tools, which
  install packages, and looks for interpreters in pyenv's, uv's and conda's
  folders.
- The vendored Python SDK is current: `write_new` creates missing folders,
  and the 0.8.84 helpers (`on_window_focus`, `input(pattern=)`, the
  editor and agent hooks) are there.

## 0.3.0

Needs Chad 0.8.84 or newer.

- Restricted folders (workspace trust): basedpyright and Ruff run; runs, tests, debugging and the REPL don't.
- The interpreter you pick is kept in the *Python interpreter* setting, so the Settings page and the status bar show one value. It's `trusted_only`: a restricted folder's config can't choose it.

## 0.2.0

Needs Chad 0.8.69 or newer (plugin API 1.0).

- The interpreter is a variable: *Python: Select interpreter…* is Chad's
  picker (`python.pick.interpreter`, `<leader>yv`) with the same choices
  (found interpreters, Enter a path…, Automatic); the choice is still
  remembered by the plugin per project.
- Running the file in front, pytest, Ruff check / format and the type
  checker are provided to Chad's Tasks UI (`:Task`, Run test task).
- *Python: Stop running program* and *Python: Show output* are gone:
  their keys (`<leader>ys`, `<leader>yo`) run *Tasks: Stop* and *Tasks:
  Show output*.
- The program speaks only the 1.0 method names (`picker/open`,
  `provide/codeLens`, `provide/tests`).

## 0.1.x

- The program runs on the shared Python plugin SDK (`bin/chad_plugin`,
  vendored from chad-code): same behaviour, less code of its own.
- Follows configuration changed outside Chad (`[process] watch`, Chad
  0.8.66): `uv add` in a terminal, `git checkout`, a `.venv` created or
  removed, `tox.ini` / `setup.cfg` edits drop the cached interpreter and
  find tests again, as saves in Chad did (a save isn't handled twice).
- Tests are found by pytest (`tests/discover`, Chad 0.8.66): parametrized
  cases as rows of their own with their own results, classes (nested too),
  inherited and generated tests, the project's `testpaths` / `python_files`.
  Without pytest, or for a file pytest can't collect, by name, with a note.
  Found again on open / save, on `conftest.py` / `pytest.ini` /
  `pyproject.toml` saves and when the interpreter changes.
- Debugging fills in launch configurations (`debug/resolveConfiguration`,
  Chad 0.8.66): a `launch.json` entry without `python`, `env`, `cwd` or
  `justMyCode` gets the selected interpreter, the Environment setting and
  `.env`, the project folder and `justMyCode = true`; what it sets is kept.
  The manifest's `${var:python.interpreter} || …` fallbacks stay for when
  the program can't answer.
- Coverage: Run with coverage uses pytest-cov (`--cov --cov-branch`,
  Cobertura report) and shows it in the sign column and the Tests panel.
- Lint (ruff check), Fix file, Type check (basedpyright) and pytest name
  problem matchers (`[[problem_matchers]]` `ruff`, `basedpyright`; the
  built-in `$pytest`; Chad 0.8.66), so their findings show in Problems;
  the next run replaces them. Format project runs as its own task
  (`ruff-format`) and leaves Lint's findings alone.

## 0.1.0

- Python language: `.py`, `.pyi`, `.pyw`, SCons files; tree-sitter-python 0.25
  highlighting (builtins, decorators, docstrings, f-strings, `self` / `cls`,
  type hints, exceptions), injections (regex in `re.*`,
  SQL in `execute`), text objects, file icons.
- basedpyright language server (pip install when missing; Microsoft's pyright
  as fallback) and Ruff's server (lint, quick fixes, format, organize imports).
- Interpreter discovery: setting, Select interpreter, pyright config,
  `$VIRTUAL_ENV`, `.venv` / `venv`, Poetry, pyenv, uv, conda, `PATH`.
- Run file / module / with arguments, a Python REPL for the selection, line
  or file (as VS Code's "Run Selection/Line in Python REPL"), Run | Debug
  lenses, debugpy debugging, pytest runner with debug.
- Packages with uv, pip or Poetry; Ruff and basedpyright over the project.
- Service `python-env` gives the Jupyter plugin (and others) the
  interpreter. As in VS Code, `# %%` cells, notebooks and their conversion
  are the Jupyter plugin's; this plugin doesn't depend on it.
- The chosen interpreter reaches basedpyright (`python.pythonPath`), the
  pytest runner and debugpy through `${var:python.interpreter}` (Chad 0.8.66).
- The Python REPL runs in a Chad terminal (Chad's `terminal/*`, 0.8.66):
  Python's own REPL with the interpreter's environment, typed into by the
  selection, line or file and by you; Interrupt sends Ctrl+C. Older Chads,
  or the **Python REPL** setting on Output panel, keep the Output-panel
  session. New: **Run current file in terminal** (`<leader>yR`).
