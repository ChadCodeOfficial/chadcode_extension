# Python for Chad

Python support in the spirit of VS Code's Python + Pylance + Ruff
extensions: highlighting, basedpyright, Ruff, virtual environments, run,
a Python REPL, pytest and debugging. As in VS Code, `# %%` cells and
notebooks are the **Jupyter** plugin's: when it's installed it runs them
with the interpreter this plugin picked (service `python-env`).

## Features

| Area | What you get |
|---|---|
| Language | `.py`, `.pyi`, `.pyw`, `SConstruct`; tree-sitter highlighting (builtins, decorators, docstrings, f-strings, `self` / `cls`, type hints, exceptions), `gc` comments (`#`), folding, text objects (`af` function, `ac` class, `aa` argument, `ao` block, `a/` comment) |
| Injections | regular expressions in `re.compile/match/search/…`, SQL in `cursor.execute(...)`, comment markers |
| basedpyright | gets the interpreter you picked (`python.pythonPath`) and switches with it without a restart, as Pylance does; completion with auto-imports, types and diagnostics, hover, go to definition / references, rename, signature help, inlay hints (variable and return types, argument names), semantic tokens. Uses the project's, yours, or installs it with pip (no Node needed). Microsoft's `pyright-langserver` is used when only it is installed |
| Ruff | lint diagnostics with quick fixes, Fix all, organize imports, formatting (and on save with Chad's `format_on_save`). The project's `ruff.toml` / `[tool.ruff]` picks the rules. Installed with pip when missing |
| Interpreter | one choice for everything (language server, Run, the REPL, tests, debugging, the Jupyter plugin's kernels), found automatically: the setting, **Select interpreter**, `pyrightconfig.json` / `[tool.basedpyright]` `venv`, `$VIRTUAL_ENV`, `.venv` / `venv` / `env` in the project, Poetry's environment, then `python3` on `PATH`. The picker also lists pyenv, uv-managed and conda Pythons |
| Run | Run the current file (▶, Ctrl+F5, lens above `if __name__ == "__main__":`), with arguments, or a module (`python -m`); `.env` and extra variables; output streams live with a Stop button. **Run current file in terminal** runs it in a terminal of its own instead (`input()` works, Ctrl+C stops it, the output stays after it ends; run again to restart) |
| Virtual environment | the selected venv is activated (`VIRTUAL_ENV`, its `bin` first on `PATH`) in new terminals, tasks, test runs and debug sessions of the project (Chad 0.8.66+) |
| Python REPL | as VS Code's **Run Selection/Line in Python REPL**: the selection, the current line or the whole file runs in Python's own REPL in a terminal (your interpreter with its virtual environment's `PATH`, the project folder, `.env`), one per interpreter, that keeps its variables and that you can type into; Interrupt sends Ctrl+C, Restart starts it again. Python 3.13+ gets a block as one paste; older REPLs get it shaped to be read a line at a time (no blank lines inside a block, one after it). With the **Python REPL** setting on Output panel, or a Chad without plugin terminals, it's a Python process whose output goes to the **Python REPL** channel (a final expression's value is printed) |
| Tests | pytest with your interpreter: the tests pytest collects (`pytest --collect-only`: your `testpaths`, `python_files`, inherited and generated tests), classes as groups and each parametrized case as its own row with its own result; gutter signs, run a case, a test, a file or all; debug a test. Without pytest, tests are found by name (Chad 0.8.66+) |
| Coverage | **Tests: run this file's tests with coverage** / **run all tests with coverage**: pytest-cov's report as green / yellow / red bars in the sign column and each file's percent in the Tests panel; **Coverage: show or hide**, **Coverage: clear** (Chad 0.8.66+) |
| Debug | F5 with debugpy: current file with your interpreter, all code, pytest, attach to `localhost:5678`; `launch.json` entries of type `python` / `debugpy` are picked up. Before every launch (F5, lenses, `launch.json`, a test's Debug) the plugin fills in what the configuration leaves out: your interpreter (`python`), the Environment setting and `.env` (`env`; the configuration's own values win), `cwd` and `justMyCode` (Chad 0.8.66+) |
| Packages | add a package, install the project's dependencies, list installed, create `.venv`: with uv (`uv add` / `uv sync`), pip (`-r requirements.txt`, `-e .`) or Poetry, picked automatically |
| Project | Ruff over the project (check, format, fix file), basedpyright type check of the whole project, pytest in the Output panel, create `pyproject.toml` (with Ruff, basedpyright and pytest settings), interpreter and tools report. What Lint, Type check and pytest find lands in the Problems list too (problem matchers; the next run replaces it; Chad 0.8.66+) |
| Jupyter | not part of this plugin. The **Jupyter** plugin, when installed, owns `# %%` cells, notebooks and their conversion; it starts kernels with this plugin's interpreter, lists its environments and installs `ipykernel` into it through the `python-env` service, and uses this plugin's language for its cells |

## Requirements

- **Python 3.8+** (`python3`) — also runs this plugin's program.
- **basedpyright** and **Ruff**: the project's (`.venv`), yours on `PATH` /
  Mason, or Chad installs them with pip into its own folder.
- **Debugger**: debugpy — the project's, yours on `PATH`, or **Install** on
  the plugin page's Setup tab (pip). The program being debugged runs with the
  project's interpreter, so it needs nothing installed.
- **Tests**: `pytest` in the project's environment (**Python: Add package**);
  `pytest-cov` too for coverage (without it, a run with coverage stops
  with pytest's `unrecognized arguments: --cov`).
- Optional: `uv` or `poetry` for package commands; the **Jupyter** plugin
  for `# %%` cells and `.ipynb` files.

## Commands

| Command | Keys (Neovim style / Standard) |
|---|---|
| Python: Run current file | `<leader>yr` / ⌘⇧R, ▶, Ctrl+F5 |
| Python: Debug current file | `<leader>yd`, F5 |
| Python: Run current file in terminal | `<leader>yR` |
| Python: Run current file with arguments… | `<leader>yI` |
| Python: Run module (python -m)… | `<leader>yM` |
| Tasks: Stop a running task | `<leader>ys` |
| Python: Run selection/line in Python REPL | `<leader>ye` |
| Python: Run file in Python REPL | `<leader>ya` |
| Python: Interrupt REPL | `<leader>yk` |
| Python: Restart REPL | `<leader>y0` |
| Python: Select interpreter… (`python.pick.interpreter`) | `<leader>yv` |
| Python: Create virtual environment (.venv) | `<leader>yV` |
| Python: Add / install package… | `<leader>yi` |
| Python: Install project dependencies | `<leader>yS` |
| Python: List installed packages | `<leader>yp` |
| Python: Lint project (ruff check) | `<leader>yl` |
| Python: Fix current file (ruff check --fix) | `<leader>yx` |
| Python: Format project (ruff format) | `<leader>yF` |
| Python: Type check project (basedpyright) | `<leader>yt` |
| Python: Run all tests in Output (pytest) | `<leader>yT` |
| Python: Create pyproject.toml | palette |
| Python: Show interpreter and tools | `<leader>yy` |
| Tasks: Show the last task's output | `<leader>yo` |

Tests use Chad's keys: `<leader>tr` nearest, `<leader>tt` file, `<leader>tT`
all, `<leader>tD` debug nearest. The tests are found again when a test file
is opened or saved, when `conftest.py`, `pytest.ini` or `pyproject.toml` is
saved, and when the interpreter changes. Formatting, code actions and the rest of the
language server use Chad's usual keys.

## Settings

| Setting | Purpose |
|---|---|
| Python interpreter | a python executable or venv folder; empty: found automatically (above) |
| Package manager | auto, uv, pip or Poetry |
| Program arguments / Interpreter arguments | for Run and Debug |
| Environment / Environment file | `KEY=VALUE` lines and a `.env` file for runs, the REPL and debugging |
| Run in | project root or the file's folder |
| Python REPL | Terminal (default) or Output panel: where the REPL commands run code |
| Run \| Debug lenses | show Run \| Debug above `if __name__ == "__main__":` |
| Save all files before running / Show output when running | |

**Select interpreter** (or a click on the interpreter in the status bar:
a menu of what's found, the one in use ticked, then *Enter a path…* and
*Automatic*) keeps the choice for the project: the *Python interpreter*
setting in the project's `.chad/config.toml`, never your own config, so a
pick in one project doesn't follow you to the others (Settings shows it
as a per-project setting). A pick made by an older version
(`interpreters.json`) moves there once. The plugin publishes the
interpreter to Chad as `${var:python.interpreter}` (and the tools in that
environment as `${var:python.ruff}`, `${var:python.basedpyright}`,
`${var:python.debugpy_adapter}`), which the language servers, the test
runner and the debugger use. Needs Chad 0.8.84 or newer.

The explorer folds lock files, `requirements*.txt`, `.python-version`,
`ruff.toml` and `setup.cfg` under `pyproject.toml`. *New from template…*
makes a pytest file, a module with `__main__` or a dataclass. In a
terminal, a traceback's `File "app/x.py", line 12` is a link (⌘ / Ctrl
click) to that line. The REPL shows a running selection as progress in
the status bar (Cancel interrupts it).

Language server settings (type checking mode, inlay hints…) are the
plugin's defaults; a project's `pyrightconfig.json`, `[tool.basedpyright]`
and `[tool.ruff]` override them.

## For other plugins: the `python-env` service

```toml
[plugin]
optional = ["python"]

[[uses]]
service = "python-env"
```

| Method | Params | Result |
|---|---|---|
| `getActive` | `{}` | `{ python, source, venv, version, root }` |
| `list` | `{}` | `{ interpreters: [{ python, label, detail, version }] }` |
| `select` | `{}` | opens the interpreter picker (the pick is the project's): `{ python }`, or `null` when cancelled |
| `install` | `{ packages: [names] }` | installs into the active interpreter (pip or `uv pip`) as a visible task: `{ started: true }`, then `installFinished { packages, code }` |

Notifications to callers: `changed { python, source, venv, version, root }`
when the interpreter changes.

The service has a schema (`schema/python-env.json`): `chad plugin types`
makes a typed client from it, and Chad checks calls while you develop.

## Tests

Standard library only (Python 3.8+), from the repository root:

```sh
python3 -m unittest discover -s python/tests
```

The tests import `bin/python_plugin.py` for its pure functions (code
lenses, interpreter discovery, `.env` parsing, quoting, test discovery) and run the
program under a fake Chad host that speaks JSON-RPC over stdio and answers
its requests (`tests/helpers.py`). The REPL tests start real Python
processes; the terminal REPL's line-at-a-time code is checked in Python's
own REPL on a pseudo-terminal (POSIX). `chad plugin check` and highlighting are tested too when `chad`
is on `PATH` (on a temp copy with `min_chad` set to the installed Chad).
Test discovery against real pytest runs with `CHAD_TEST_PYTEST_PYTHON` set
to an interpreter that has pytest (else this one, if it has it).
