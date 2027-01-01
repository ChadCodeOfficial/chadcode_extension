#!/usr/bin/env python3
"""Chad Python plugin program (Python 3.8+, standard library only).

Finds the project's interpreter (virtual environments: uv, venv, Poetry,
$VIRTUAL_ENV), runs files and modules, keeps a Python REPL for selections
and files, starts debugpy, manages packages (uv / pip / Poetry), runs
Ruff, basedpyright and pytest over the project, and gives other plugins
the interpreter (service python-env: the Jupyter plugin's kernels and
`# %%` cells). Code lenses: Run | Debug above `if __name__ == "__main__":`.

Protocol: JSON-RPC 2.0 over stdin/stdout with Content-Length framing. Never
print to stdout; stderr goes to the Output panel (plugin:python).
"""

import ast
import importlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
import threading
import tokenize

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chad_plugin import (
    Plugin,
    UserError,
    own_group,
    stop_process,
)
from chad_plugin import quote as sdk_quote
from chad_plugin import split_words as sdk_split_words

CHANNEL = "Python"
REPL_CHANNEL = "Python REPL"
IS_WINDOWS = os.name == "nt"
HOME = os.path.expanduser("~")
VERSION = "0.4.3"

plugin = Plugin("python", VERSION, channel=CHANNEL, title="Python")
state = plugin.state
state.update({
    "interpreters": {},     # root -> resolved interpreter (cache)
    "generation": 0,        # bumped when the cache is dropped
    "published": None,      # last variables/set (dict)
    "published_environment": None,  # last environment/set params (dict)
    "callers": set(),       # plugins that called python-env
    "legacy": None,         # interpreters.json of versions before 0.4 (read once)
    "env_lock": threading.Lock(),
})
notify, request, respond, respond_error = plugin.notify, plugin.request, plugin.respond, plugin.respond_error
setting, out, message, show_output = plugin.setting, plugin.out, plugin.message, plugin.show_output


# ================================================================ helpers


def list_setting(key):
    """A list setting as strings; a string (hand-edited settings) is split
    like a shell line."""
    return plugin.list_setting(key, windows=IS_WINDOWS)


def split_words(text):
    return sdk_split_words(text, windows=IS_WINDOWS)


# Status priority of the interpreter item (the plugin's only one; the
# REPL and searches show as progress).
INTERPRETER_PRIORITY = 10


def exe(name):
    return name + ".exe" if IS_WINDOWS else name


def venv_bin(venv):
    return os.path.join(venv, "Scripts" if IS_WINDOWS else "bin")


def venv_python(venv):
    path = os.path.join(venv_bin(venv), exe("python"))
    return path if os.path.isfile(path) else None


def is_venv(folder):
    return os.path.isfile(os.path.join(folder, "pyvenv.cfg")) and venv_python(folder) is not None


def safe_listdir(folder):
    try:
        return sorted(os.listdir(folder))
    except OSError:
        return []


def quote(argv):
    """argv as one shell line for task/run, which Chad runs with `sh -c`
    (POSIX) or `cmd /D /S /C "<line>"` (Windows). No argument can reach
    the shell as syntax."""
    return sdk_quote(argv, windows=IS_WINDOWS)


def save_all():
    if setting("save_before_run", True):
        request("editor/saveAll", {})


def current_file(context):
    path = context.get("file")
    if not path:
        raise UserError("Save the file first")
    return path


def project_root(context):
    return context.get("projectRoot") or state["root"]


def read_text(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def document_text(path):
    """The buffer (unsaved edits included) or the file on disk."""
    doc = request("editor/document", {"path": path})
    if doc:
        return doc["text"]
    return read_text(path)


def write_new(path, text, open_it=True):
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    if open_it:
        request("editor/open", {"path": path})


def confirm(title, yes="Yes", no="No"):
    choice = request("picker/open", {"title": title, "items": [
        {"label": yes, "value": "yes"}, {"label": no, "value": "no"}]})
    return choice == "yes"


# ================================================================ project config


def load_toml(path):
    try:
        # By name: on Python before 3.11 there's no tomllib to resolve.
        tomllib = importlib.import_module("tomllib")  # Python 3.11+
    except ImportError:
        return None
    try:
        with open(path, "rb") as handle:
            return tomllib.load(handle)
    except (OSError, ValueError):
        return None


JSONC_COMMENT_RE = re.compile(r'("(?:\\.|[^"\\\n])*")|//[^\n]*|/\*.*?\*/', re.DOTALL)
JSONC_TRAILING_COMMA_RE = re.compile(r'("(?:\\.|[^"\\\n])*")|,(?=\s*[}\]])')


def strip_json_comments(text):
    """JSON with comments and trailing commas (pyrightconfig.json is JSONC)
    as plain JSON. Strings are left alone."""
    text = JSONC_COMMENT_RE.sub(lambda m: m.group(1) or "", text)
    return JSONC_TRAILING_COMMA_RE.sub(lambda m: m.group(1) or "", text)


def pyright_config(root):
    """(file, table) of the project's pyright settings, or (None, None).
    A pyrightconfig.json that can't be read gives (file, None)."""
    path = os.path.join(root, "pyrightconfig.json")
    if os.path.isfile(path):
        try:
            data = json.loads(strip_json_comments(read_text(path)))
        except (OSError, ValueError):
            return path, None
        return path, data if isinstance(data, dict) else None
    pyproject = os.path.join(root, "pyproject.toml")
    if not os.path.isfile(pyproject):
        return None, None
    data = load_toml(pyproject)
    if data:
        tool = data.get("tool") or {}
        for name in ("basedpyright", "pyright"):
            if isinstance(tool.get(name), dict):
                return pyproject, tool[name]
        return None, None
    try:
        text = read_text(pyproject)
    except (OSError, ValueError):
        return None, None
    for name in ("basedpyright", "pyright"):
        table = toml_table_strings(text, "tool." + name)
        if table is not None:
            return pyproject, table
    return None, None


TOML_STRING_RE = re.compile(r"""^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*(?:#.*)?$""")


def toml_table_strings(text, name):
    """Without tomllib (Python < 3.11): the plain string keys of the TOML
    table [name], or None when there's no such table."""
    found = None
    for line in text.splitlines():
        header = re.match(r"^\s*\[([^\[\]]+)\]\s*(?:#.*)?$", line)
        if header:
            if found is not None:
                break
            if header.group(1).strip() == name:
                found = {}
            continue
        if line.lstrip().startswith("[["):
            if found is not None:
                break
            continue
        if found is not None:
            match = TOML_STRING_RE.match(line)
            if match:
                value = match.group(2) if match.group(2) is not None else match.group(3)
                found[match.group(1)] = value
    return found


def pyproject_text(root):
    path = os.path.join(root, "pyproject.toml")
    try:
        return read_text(path)
    except OSError:
        return ""


# ================================================================ interpreter


def chad_data_dir():
    data = os.environ.get("CHAD_PLUGIN_DATA")
    if data:  # <chad data>/plugin-data/python
        return os.path.dirname(os.path.dirname(data))
    if os.environ.get("XDG_DATA_HOME"):
        return os.path.join(os.environ["XDG_DATA_HOME"], "chad")
    if IS_WINDOWS:
        return os.path.join(os.environ.get("LOCALAPPDATA", HOME), "chad")
    return os.path.join(HOME, ".local", "share", "chad")


def chad_installed(tool_id, name):
    """`name` in the copy of tool `tool_id` Chad installed (pip: a venv)."""
    servers = os.environ.get("CHAD_SERVERS_DIR") or os.path.join(chad_data_dir(), "servers")
    path = os.path.join(venv_bin(os.path.join(servers, tool_id, "venv")), exe(name))
    return path if os.path.isfile(path) else None


# Values the interpreter picker of older versions stored as the pick
# itself: they mean "no pick".
PICK_MARKERS = ("__auto__", "__path__")


def legacy_picks():
    """Picks of versions before 0.4, kept in interpreters.json (project
    root -> python) in the plugin's data folder. Read once, never written:
    a pick is the project's `interpreter` setting now."""
    if state["legacy"] is None:
        picks = {}
        try:
            with open(os.path.join(plugin.data_dir(), "interpreters.json"), encoding="utf-8") as handle:
                data = json.load(handle)
            if isinstance(data, dict):
                picks = {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str) and v}
        except (OSError, ValueError, UserError):
            pass
        state["legacy"] = picks
    return state["legacy"]


def another_projects_pick(root, value):
    """An older version wrote each pick to the user's settings (every
    project's): a value that is another project's pick in
    interpreters.json, and not this one's, is that leftover."""
    picks = legacy_picks()
    return picks.get(root) != value and any(v == value for k, v in picks.items() if k != root)


def configured_interpreter(root):
    """The interpreter setting (the project's pick, or the user's), without
    an older version's leftovers."""
    value = setting("interpreter", "")
    if not isinstance(value, str) or value in PICK_MARKERS or another_projects_pick(root, value):
        return ""
    return value


def as_interpreter(path, root):
    """A python executable from a path to one, or to a virtual environment."""
    if not path or not isinstance(path, str):
        return None
    path = os.path.expanduser(path)
    if not os.path.isabs(path):
        # Relative to the project (never to this program's folder); a bare
        # name that isn't there is looked up on PATH.
        in_root = os.path.normpath(os.path.join(root, path))
        if os.path.exists(in_root) or os.sep in path or "/" in path:
            path = in_root
        else:
            return shutil.which(path)
    if os.path.isdir(path):
        return venv_python(path)
    if os.path.isfile(path):
        return path
    return None


def poetry_env(root):
    if not (os.path.isfile(os.path.join(root, "poetry.lock")) or "[tool.poetry]" in pyproject_text(root)):
        return None
    poetry = shutil.which("poetry")
    if not poetry:
        return None
    try:
        result = subprocess.run([poetry, "env", "info", "-p"], check=False, cwd=root, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return None
    folder = result.stdout.strip()
    return venv_python(folder) if result.returncode == 0 and folder else None


def find_interpreter(root, use_cache=True):
    """(python, where-it-came-from) for the project."""
    if use_cache and root in state["interpreters"]:
        return state["interpreters"][root]
    generation = state["generation"]
    found = None
    configured = configured_interpreter(root)
    if configured:
        python = as_interpreter(configured, root)
        if not python:
            raise UserError(f"Python interpreter not found: {configured} (setting Python interpreter)")
        found = (python, "setting")
    if not found:
        _, config = pyright_config(root)
        if config and isinstance(config.get("venv"), str) and config["venv"]:
            venv_path = config.get("venvPath") if isinstance(config.get("venvPath"), str) else ""
            folder = os.path.normpath(os.path.join(root, os.path.expanduser(venv_path or "."), config["venv"]))
            python = venv_python(folder)
            if python:
                found = (python, "pyright config")
    if not found:
        env = os.environ.get("VIRTUAL_ENV")
        python = venv_python(env) if env else None
        if python:
            found = (python, "$VIRTUAL_ENV")
    if not found:
        for name in (".venv", "venv", "env", ".env"):
            folder = os.path.join(root, name)
            python = venv_python(folder)
            if python and is_venv(folder):
                found = (python, name)
                break
    if not found:
        python = poetry_env(root)
        if python:
            found = (python, "Poetry")
    if not found:
        for name in ("python3", "python", "py") if not IS_WINDOWS else ("python", "py", "python3"):
            python = shutil.which(name)
            if python:
                found = (python, "PATH")
                break
    if not found:
        raise UserError("No Python found: install Python 3 or set the Python interpreter setting")
    if generation == state["generation"]:  # not forgotten (settings changed) meanwhile
        state["interpreters"][root] = found
    return found


def interpreter(context):
    return find_interpreter(project_root(context))[0]


def interpreter_venv(python):
    """The virtual environment folder of an interpreter, if it's in one."""
    folder = os.path.dirname(os.path.dirname(python))
    return folder if os.path.isfile(os.path.join(folder, "pyvenv.cfg")) else None


def forget_interpreters():
    state["generation"] += 1
    state["interpreters"].clear()
    REPL_VERSIONS.clear()
    threading.Thread(target=refresh_env, daemon=True).start()


# ================================================================ publishing (variables, python-env)

versions_cache = {}


def cached_version(python):
    if python not in versions_cache:
        versions_cache[python] = python_version(python)
    return versions_cache[python]


def env_tool(python, name):
    """`name` next to the interpreter (its environment's bin), else None."""
    path = os.path.join(os.path.dirname(python), exe(name))
    return path if os.path.isfile(path) else None


def env_info(root=None):
    root = root or state["root"]
    python, source = find_interpreter(root)
    return {"python": python, "source": source, "venv": interpreter_venv(python),
            "version": cached_version(python), "root": root}


def environment_params(root, python):
    """`environment/set` params: activate the interpreter's virtual
    environment in Chad's terminals, tasks, tests and debug sessions
    (nothing to activate: clear what was set before)."""
    venv = interpreter_venv(python) if python else None
    if not venv:
        return {"clear": True, "variables": {}}
    try:
        rel = os.path.relpath(venv, root) if root else ".."
    except ValueError:  # another drive (Windows)
        rel = ".."
    name = os.path.basename(venv) if rel.startswith("..") or os.path.isabs(rel) else rel
    return {"clear": True, "description": "Python venv " + name,
            "variables": {"VIRTUAL_ENV": {"value": venv},
                          "PATH": {"value": os.path.dirname(python), "op": "prepend"}}}


def publish_environment(root, python):
    """Send `environment/set` when Chad supports it and it changed."""
    if not state["capabilities"].get("environment"):
        return
    params = environment_params(root, python)
    if params != state["published_environment"]:
        state["published_environment"] = params
        notify("environment/set", params)


def refresh_env():
    """Publish the interpreter (and tools in its environment) as Chad
    variables for plugin.toml (`${var:python.interpreter}`…), and tell
    python-env callers when it changed."""
    root = state["root"]
    # One at a time, sending inside the lock: rapid changes (settings,
    # saves) can't publish an older interpreter after a newer one.
    with state["env_lock"]:
        try:
            python = find_interpreter(root)[0]
        except UserError:
            python = None
        variables = {
            "interpreter": python,
            "ruff": python and env_tool(python, "ruff"),
            "basedpyright": python and env_tool(python, "basedpyright-langserver"),
            "debugpy_adapter": python and env_tool(python, "debugpy-adapter"),
        }
        before = state["published"]
        state["published"] = variables
        if variables != before and state["capabilities"].get("variables"):
            notify("variables/set", {"variables": variables})
        publish_environment(root, python)
        show_interpreter_status(root, python)
        if before is not None and python and before.get("interpreter") != python:
            # Another interpreter: other packages, maybe pytest now.
            tests_changed()
            info = env_info(root)
            for caller in list(state["callers"]):
                notify("service/notify", {"caller": caller, "service": "python-env", "method": "changed",
                                          "params": info})


SOURCES = {"setting": "the Python interpreter setting (this project's pick, or yours)",
           "pyright config": "the project's pyright configuration", "$VIRTUAL_ENV": "$VIRTUAL_ENV",
           "Poetry": "Poetry's environment", "PATH": "PATH"}


def interpreter_status(root, python, source, version):
    """(text, short, Markdown tooltip) of the interpreter's status item."""
    venv = interpreter_venv(python)
    where = None
    if venv:
        rel = os.path.relpath(venv, root) if venv.startswith(root + os.sep) else None
        where = rel or os.path.basename(venv)
    text = f"Python {version}" + (f" ({where})" if where else "")
    came = SOURCES.get(source) or f"the project's `{source}`"
    tooltip = f"Python {version}\n\n`{python}`\n\nFrom {came}. Click to choose another"
    return text, version, tooltip


def show_interpreter_status(root, python):
    """The status item: the project's interpreter (click: its menu)."""
    if not python:
        plugin.status("interpreter", None)
        return
    try:
        source = find_interpreter(root)[1]
    except UserError:
        source = "setting"
    text, short, tooltip = interpreter_status(root, python, source, cached_version(python))
    plugin.status("interpreter", text, icon="\ue73c", command="python.pick.interpreter", tooltip=tooltip,
                  priority=INTERPRETER_PRIORITY, short=short)


# ================================================================ environment


ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
ENV_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", '"': '"', "$": "$"}


def env_value(value):
    """A .env value: quoted ('…' as is, "…" with \\n \\t \\" escapes) or
    bare, where ` #` starts a comment."""
    if value[:1] == "'":
        end = value.find("'", 1)
        if end > 0:
            return value[1:end]
    elif value[:1] == '"':
        out, i = [], 1
        while i < len(value):
            c = value[i]
            if c == "\\" and i + 1 < len(value):
                out.append(ENV_ESCAPES.get(value[i + 1], "\\" + value[i + 1]))
                i += 2
                continue
            if c == '"':
                return "".join(out)
            out.append(c)
            i += 1
        return value  # unclosed: as written
    return re.split(r"\s+#", value, maxsplit=1)[0].strip()


def parse_env_lines(lines):
    """KEY=VALUE lines (a .env file, the Environment setting) as a dict.
    Comments, blank lines and keys that aren't variable names are skipped."""
    env = {}
    for line in lines:
        if not isinstance(line, str):
            continue
        line = line.lstrip("\ufeff").strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith(("export ", "export\t")):
            line = line[7:].lstrip()
        key, _, value = line.partition("=")
        key = key.strip()
        if ENV_KEY_RE.match(key):
            env[key] = env_value(value.strip())
    return env


def extra_env(root, python=None):
    """Variables added for runs, the session, tests and debugging."""
    # Output is read as UTF-8, whatever the locale (Windows pipes: cp1252).
    env = {"PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8"}
    env_file = setting("env_file", ".env")
    if env_file and isinstance(env_file, str):
        path = os.path.join(root, os.path.expanduser(env_file))
        if os.path.isfile(path):
            try:
                env.update(parse_env_lines(read_text(path).splitlines()))
            except (OSError, ValueError):
                print(f"python: can't read {path}", file=sys.stderr, flush=True)
    env.update(parse_env_lines(list_setting("env")))
    venv = interpreter_venv(python) if python else None
    if venv:
        env["VIRTUAL_ENV"] = venv
        env["PATH"] = venv_bin(venv) + os.pathsep + os.environ.get("PATH", "")
    return env


# ================================================================ running


def run_task(key, label, argv, cwd, env=None, on_exit=None, channel=CHANNEL, matcher=None):
    """Run argv as a Chad task (Stop button, process group), else ourselves.
    `matcher`: problem matchers (plugin.toml's [[problem_matchers]] or a
    built-in `$` one) that turn its output into Problems, where Chad has
    them; the next run of `key` replaces what they found."""
    plugin.run_task(key, label, argv, cwd, env, channel=channel, matcher=matcher, on_exit=on_exit,
                    stop_command="tasks.stop")


stop_child = plugin.stop_child


def run_cwd(path, root):
    return os.path.dirname(path) if setting("run_cwd", "root") == "file" else root


def cmd_run(context, _args=None, extra_args=None):
    path = current_file(context)
    if not path.endswith((".py", ".pyw")) and context.get("languageId") != "python":
        raise UserError("Not a Python file")
    save_all()
    root = project_root(context)
    python = interpreter(context)
    argv = [python] + list_setting("interpreter_args") + [path] + list_setting("run_args")
    argv += extra_args or []
    run_task("run", f"python {os.path.basename(path)}", argv, run_cwd(path, root), extra_env(root, python))


def cmd_run_args(context, _args=None):
    path = current_file(context)
    value = request("ui/input", {"title": "Arguments for " + os.path.basename(path),
                                 "placeholder": "arg1 \"arg two\" --flag"})
    if value is None:
        return
    cmd_run(context, extra_args=split_words(value))


def guess_module(path, root):
    """`pkg.mod` for a file inside the project, following __init__.py files."""
    try:
        rel = os.path.relpath(path, root)
    except ValueError:  # another drive (Windows)
        return ""
    if rel.startswith("..") or not rel.endswith(".py"):
        return ""
    parts = rel[:-3].split(os.sep)
    if parts and parts[0] == "src":
        parts = parts[1:]
    if parts and parts[-1] in ("__init__", "__main__"):
        parts = parts[:-1]
    return ".".join(parts)


def cmd_run_module(context, args=None):
    root = project_root(context)
    guess = guess_module(context["file"], root) if context.get("file") else ""
    value = args if isinstance(args, str) and args else request(
        "ui/input", {"title": "Run module (python -m)", "value": guess, "placeholder": "package.module args…"})
    words = split_words(value) if isinstance(value, str) else []
    if not words:
        return
    save_all()
    python = interpreter(context)
    argv = [python] + list_setting("interpreter_args") + ["-m"] + words
    run_task("run", f"python -m {words[0]}", argv, root, extra_env(root, python))


def cmd_debug(context, _args=None):
    path = current_file(context)
    save_all()
    root = project_root(context)
    python = interpreter(context)
    request("debug/start", {
        "adapter": "debugpy",
        "configuration": {
            "name": "Python: Debug " + os.path.basename(path),
            "request": "launch",
            "arguments": {
                "program": path,
                "python": python,
                "args": list_setting("run_args"),
                "pythonArgs": list_setting("interpreter_args"),
                "cwd": run_cwd(path, root),
                "env": extra_env(root, python),
                "console": "internalConsole",
                "justMyCode": True,
                "redirectOutput": True,
            },
        },
    })


# The manifest's interpreter fallback chain (`${var:python.interpreter} ||
# …`): standing in for an interpreter, so resolving replaces it.
INTERPRETER_VAR = "${var:python.interpreter}"


def resolve_debug_configuration(params):
    """`debug/resolveConfiguration` for debugpy (`resolve = true`): fill in
    what a configuration leaves out before it launches — the selected
    interpreter, the run environment (.env, the Environment setting),
    the working folder, justMyCode — keeping everything it sets. Chad
    expands `${…}` afterwards; without an answer it launches the
    configuration as it was (the manifest's fallbacks then apply)."""
    config = params.get("configuration")
    if not isinstance(config, dict):
        return None
    if params.get("adapter") != "debugpy":
        return config
    config = dict(config)
    args = config.get("arguments")
    args = dict(args) if isinstance(args, dict) else {}
    root = params.get("root") or state["root"]
    if "justMyCode" not in args:
        args["justMyCode"] = True
    if config.get("request", "launch") == "launch":
        python = args.get("python")
        if not python or (isinstance(python, str) and INTERPRETER_VAR in python):
            try:
                python = find_interpreter(root)[0]
                args["python"] = python
            except UserError:
                python = None  # the manifest's fallbacks
        elif not isinstance(python, str):
            python = None  # a list (interpreter + flags): as written
        # Chad already puts the interpreter's venv into debug sessions
        # (`environment/set`); older ones get it here.
        venv_for = None if state["capabilities"].get("environment") else python
        env = extra_env(root, venv_for)
        given = args.get("env")
        if isinstance(given, dict):
            env.update(given)  # the configuration's own win
        args["env"] = env
        if not args.get("cwd"):
            file = params.get("file")
            args["cwd"] = run_cwd(file, root) if file else root
    config["arguments"] = args
    return config


# ================================================================ Python REPL (selections, files)

# As VS Code's "Run Selection/Line in Python REPL": a Python process in the
# project's interpreter that keeps its variables; output in "Python REPL".
# (`# %%` cells belong to the Jupyter plugin, which asks python-env for the
# interpreter.) The REPL runs this; each chunk arrives as
# "<byte length>\n<code>"; a final expression's value is printed, then a
# done marker goes to stdout.
DRIVER = r'''
import ast, os, sys, traceback
ns = {"__name__": "__main__", "__builtins__": __builtins__}
sys.path.insert(0, os.getcwd())
stdin = sys.stdin.buffer
# Cells can't read the code pipe: input() gets end of file.
sys.stdin = open(os.devnull)
out = sys.__stdout__
MARK = "\x1e" + "chad-done"
while True:
    try:
        header = stdin.readline()
    except KeyboardInterrupt:
        continue
    if not header:
        break
    try:
        size = int(header)
    except ValueError:
        continue
    code = stdin.read(size).decode("utf-8")
    ok = True
    try:
        tree = ast.parse(code, "<repl>", "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        exec(compile(tree, "<repl>", "exec"), ns)
        if last is not None:
            value = eval(compile(last, "<repl>", "eval"), ns)
            if value is not None:
                ns["_"] = value
                print(repr(value))
    except SystemExit:
        pass
    except BaseException:
        ok = False
        etype, value, tb = sys.exc_info()
        while tb is not None and tb.tb_frame.f_code.co_filename != "<repl>":
            tb = tb.tb_next
        traceback.print_exception(etype, value, tb)
    for stream in (sys.stdout, sys.stderr, sys.__stderr__):
        try:
            stream.flush()
        except Exception:
            pass
    out.write("\n" + MARK + (" ok" if ok else " error") + "\n")
    out.flush()
'''
DONE_MARK = "\x1echad-done"

session = {"proc": None, "python": None, "lock": threading.Lock(), "busy": 0, "progress": None}


def session_start(context):
    root = project_root(context)
    python = interpreter(context)
    proc = session["proc"]
    if proc and proc.poll() is None and session["python"] == python:
        return proc
    session_stop()
    env = dict(os.environ)
    env.update(extra_env(root, python))
    try:
        proc = subprocess.Popen([python, "-u", "-c", DRIVER], cwd=root, env=env,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                **own_group())
    except OSError as err:
        raise UserError(f"Could not start {python}: {err}")
    session.update(proc=proc, python=python, busy=0)
    notify("output/clear", {"channel": REPL_CHANNEL})
    out(f"Python REPL: {python}\n", "info", REPL_CHANNEL)

    def pump():
        # The driver writes "\n" before its done marker: a blank line just
        # before the marker is held back and dropped.
        held = False
        assert proc.stdout is not None  # stdout=PIPE
        for raw in iter(proc.stdout.readline, b""):
            line = raw.decode("utf-8", "replace")
            if line.startswith(DONE_MARK):
                held = False
                with session["lock"]:
                    session["busy"] = max(0, session["busy"] - 1)
                    idle = session["busy"] == 0
                if idle:
                    end_repl_progress()
                continue
            if held:
                out("\n", "stdout", REPL_CHANNEL)
                held = False
            if line == "\n":
                held = True
                continue
            out(line, "stdout", REPL_CHANNEL)
        if session["proc"] is proc:
            out("[REPL ended]\n", "info", REPL_CHANNEL)
            session.update(proc=None, busy=0)
            end_repl_progress()

    threading.Thread(target=pump, daemon=True).start()
    return proc


def session_stop():
    proc = session["proc"]
    session["proc"] = None
    if proc:
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except OSError:
            pass
        stop_process(proc)


def end_repl_progress():
    """The REPL is idle (or gone): its progress ends."""
    with session["lock"]:
        progress, session["progress"] = session.get("progress"), None
    if progress:
        progress.end()


def session_run(context, code, label):
    if not code.strip():
        raise UserError("Nothing to run")
    proc = session_start(context)
    data = code.encode("utf-8")
    with session["lock"]:
        session["busy"] += 1
        progress = session.get("progress")
    if progress:
        progress.report(label)
    else:
        # Cancel interrupts what runs (Ctrl-C in the REPL).
        progress = plugin.progress("Python REPL", token="repl", cancellable=True, location="status", message=label,
                                   on_cancel=lambda: cmd_repl_interrupt(context))
        with session["lock"]:
            session["progress"] = progress
    out(f">>> {label}\n", "info", REPL_CHANNEL)
    show_output(REPL_CHANNEL)
    assert proc.stdin is not None  # stdin=PIPE
    try:
        proc.stdin.write(b"%d\n" % len(data) + data)
        proc.stdin.flush()
    except OSError:
        session["proc"] = None
        end_repl_progress()
        raise UserError("The Python REPL ended: run again to restart it")


def cursor_line(context):
    line = (context.get("cursor") or {}).get("line", 0)
    return line if isinstance(line, int) and line >= 0 else 0


def cmd_repl_run_file(context, _args=None):
    path = current_file(context)
    if repl_in_terminal():
        # Run from disk in the REPL's namespace, as `python -i file` would
        # (`__name__` is "__main__"); one line, whatever the file holds.
        save_all()
        terminal_repl_send(context, f"__file__ = {path!r}; exec(compile(open(__file__, encoding='utf-8').read(), __file__, 'exec'))")
        return
    session_run(context, document_text(path), os.path.basename(path))


def cmd_repl_run_selection(context, _args=None):
    code = context.get("selection")
    if not code:
        path = current_file(context)
        lines = document_text(path).replace("\r\n", "\n").split("\n")
        line = cursor_line(context)
        code = lines[line].strip() if line < len(lines) else ""
    else:
        code = textwrap.dedent(code.replace("\r\n", "\n"))
    if not code.strip():
        raise UserError("Nothing to run")
    if repl_in_terminal():
        terminal_repl_send(context, code)
        return
    session_run(context, code, code.strip().split("\n")[0][:60])


def cmd_repl_interrupt(context, _args=None):
    if repl_in_terminal():
        try:
            request("terminal/send", {"key": repl_key(interpreter(context)), "text": "\u0003",
                                      "newline": False, "bracketed": False})
        except UserError:
            raise UserError("No Python REPL is open")
        return
    proc = session["proc"]
    if proc and proc.poll() is None:
        if IS_WINDOWS:
            raise UserError("Can't interrupt the REPL on Windows: Python: Restart REPL")
        import signal
        proc.send_signal(signal.SIGINT)


def cmd_repl_restart(context, _args=None):
    if repl_in_terminal():
        terminal_repl(context, restart=True)
        return
    session_stop()
    end_repl_progress()
    session_start(context)
    show_output(REPL_CHANNEL)


# ================================================================ Python REPL in a terminal

# With Chad's terminals (`capabilities.terminals`), the REPL is a real
# terminal running the interpreter, as in VS Code: the user types into it
# too, Ctrl-C interrupts it, input() works. One per interpreter (its key);
# selections are typed into it. Python 3.13+'s REPL takes a block as one
# bracketed paste; older ones read it a line at a time, so the code is
# shaped for that (`repl_lines`). Older Chads: the Output-panel session
# above.

REPL_VERSIONS = {}


def repl_in_terminal():
    return bool(state["capabilities"].get("terminals")) and setting("repl", "terminal") != "output"


def repl_key(python):
    return "repl:" + python


def version_tuple(python):
    """(major, minor) of `python`; (0, 0) when it can't be told."""
    if python not in REPL_VERSIONS:
        m = re.match(r"(\d+)\.(\d+)", python_version(python))
        REPL_VERSIONS[python] = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
    return REPL_VERSIONS[python]


def terminal_repl(context, restart=False):
    """Open (or show again) the REPL terminal of the project's interpreter;
    (its key, whether it takes bracketed paste)."""
    root = project_root(context)
    python = interpreter(context)
    env = extra_env(root, python)
    version = version_tuple(python)
    title = f"Python {version[0]}.{version[1]} REPL" if version != (0, 0) else "Python REPL"
    request("terminal/create", {
        "key": repl_key(python), "title": title,
        "command": [python] + list_setting("interpreter_args"),
        "cwd": root, "env": env, "reveal": True, "restart": restart,
    })
    basic = env.get("PYTHON_BASIC_REPL") or os.environ.get("PYTHON_BASIC_REPL")
    return repl_key(python), version >= (3, 13) and not basic


def terminal_repl_send(context, code):
    key, pasted = terminal_repl(context)
    code = textwrap.dedent(code.replace("\r\n", "\n")).strip("\n")
    if pasted:
        # One paste; a block of several lines must end with a line end
        # inside it for the REPL to run it on Enter.
        several = "\n" in code
        request("terminal/send", {"key": key, "text": code + ("\n" if several else ""), "bracketed": several})
    else:
        request("terminal/send", {"key": key, "text": repl_lines(code), "bracketed": False})


def repl_lines(code):
    """`code` shaped to be typed into a REPL a line at a time (Python
    before 3.13): no blank lines inside a statement (they'd end it early;
    blank lines inside strings stay), a blank line after each statement
    of several lines (which ends it), comments between statements left
    out. Code that doesn't parse goes as written: the REPL says what's
    wrong."""
    code = textwrap.dedent(code.replace("\r\n", "\n")).strip("\n")
    lines = code.split("\n")
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code + "\n"
    in_string = set()
    try:
        for tok in tokenize.generate_tokens(io.StringIO(code + "\n").readline):
            if tok.type == tokenize.STRING and tok.end[0] > tok.start[0]:
                in_string.update(range(tok.start[0] + 1, tok.end[0] + 1))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        pass
    out = []
    done = 0  # the last line written (several statements share a line: `a = 1; b = 2`)
    for node in tree.body:
        start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
        end = getattr(node, "end_lineno", None) or start
        start = max(start, done + 1)
        if start > end:
            continue
        for n in range(start, end + 1):
            line = lines[n - 1]
            if line.strip() or n in in_string:
                out.append(line.rstrip() if n not in in_string else line)
        done = end
        compound = isinstance(getattr(node, "body", None), list)
        if end > start or compound:
            out.append("")
    if not out:
        return ""
    return "\n".join(out).rstrip("\n") + ("\n\n" if out[-1] == "" else "\n")


def cmd_run_in_terminal(context, args=None):
    """Run the file in a terminal of its own (input() works, Ctrl-C stops
    it, its output stays after it ends); Run again restarts it. Without
    Chad's terminals: Run (the Output panel)."""
    if not state["capabilities"].get("terminals"):
        cmd_run(context, args)
        return
    path = current_file(context)
    if not path.endswith((".py", ".pyw")) and context.get("languageId") != "python":
        raise UserError("Not a Python file")
    save_all()
    root = project_root(context)
    python = interpreter(context)
    argv = [python] + list_setting("interpreter_args") + [path] + list_setting("run_args")
    request("terminal/create", {
        "key": "run", "title": f"python {os.path.basename(path)}", "command": argv,
        "cwd": run_cwd(path, root), "env": extra_env(root, python),
        "reveal": True, "focus": True, "keepOpen": True, "restart": True,
    })


# ================================================================ code lenses

MAIN_RE = re.compile(r"""^if\s+(?:__name__\s*==\s*(['"])__main__\1|(['"])__main__\2\s*==\s*__name__)\s*:""")


def code_lenses(params):
    """Run | Debug above `if __name__ == "__main__":`."""
    if not setting("main_lenses", True):
        return []
    text = params.get("text")
    path = params.get("path")
    if text is None and path:
        try:
            text = read_text(path)
        except (OSError, ValueError):
            return []
    lenses = []
    for i, line in enumerate((text or "").split("\n")):
        if line.startswith("if") and MAIN_RE.match(line):
            lenses.append({"line": i, "title": "▶ Run", "command": "python.run", "tooltip": "Run this file"})
            lenses.append({"line": i, "title": "Debug", "command": "python.debug", "tooltip": "Debug this file"})
    return lenses


# ================================================================ interpreters


def candidate_interpreters(root):
    """[(python, label, detail)] on this machine, project ones first."""
    seen = set()
    found = []

    def add(python, label, detail):
        if not python:
            return
        real = interpreter_venv(python) or os.path.realpath(python)
        if real in seen:
            return
        seen.add(real)
        found.append((python, label, detail))

    for name in safe_listdir(root):
        folder = os.path.join(root, name)
        if is_venv(folder):
            add(venv_python(folder), name, "project virtual environment")
    env = os.environ.get("VIRTUAL_ENV")
    if env:
        add(venv_python(env), os.path.basename(env), "$VIRTUAL_ENV")
    add(poetry_env(root), "Poetry environment", "")
    for base in ("~/.pyenv/versions", "~/.local/share/uv/python"):
        base = os.path.expanduser(base)
        for name in reversed(safe_listdir(base)):
            folder = os.path.join(base, name)
            python = os.path.join(folder, "python.exe") if IS_WINDOWS else os.path.join(folder, "bin", "python3")
            if os.path.isfile(python):
                add(python, name, base.replace(HOME, "~"))
    for base in ("~/miniconda3", "~/miniforge3", "~/anaconda3", "~/mambaforge", "/opt/homebrew/Caskroom/miniconda/base"):
        base = os.path.expanduser(base)
        if os.path.isdir(base):
            add(venv_python(base) or os.path.join(base, "bin", "python"), "conda base", base.replace(HOME, "~"))
            for name in safe_listdir(os.path.join(base, "envs")):
                folder = os.path.join(base, "envs", name)
                add(venv_python(folder) or os.path.join(folder, "bin", "python"), f"conda: {name}", "")
    names = ["python3", "python"] + [f"python3.{minor}" for minor in range(15, 7, -1)]
    if IS_WINDOWS:
        names = ["python", "py"]
    for name in names:
        python = shutil.which(name)
        if python:
            add(python, name, "PATH")
    return [(p, label, detail) for p, label, detail in found if os.path.isfile(p)]


def python_version(python):
    try:
        result = subprocess.run([python, "--version"], check=False, capture_output=True, text=True, timeout=5)
        return (result.stdout or result.stderr).strip().replace("Python ", "")
    except (OSError, subprocess.TimeoutExpired):
        return "?"


def with_versions(candidates):
    versions = {}

    def probe(python):
        versions[python] = python_version(python)

    threads = [threading.Thread(target=probe, args=(c[0],), daemon=True) for c in candidates]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(6)
    return versions


# The two ways besides a found interpreter: the variable's `actions`
# (python.interpreter_path, python.interpreter_auto) in Chad's menu and
# picker; these choices in the python-env service's own picker.
PATH_CHOICE = {"label": "Enter a path…", "detail": "a python executable or a virtual environment folder",
               "value": "__path__"}
AUTO_CHOICE = {"label": "Automatic", "detail": "forget the choice: .venv, $VIRTUAL_ENV, Poetry, PATH",
               "value": "__auto__"}


def interpreter_choices(root):
    """The interpreters found (with versions), the one in use first in its
    detail (Chad's menu ticks it)."""
    with plugin.progress("Looking for Python interpreters", token="interpreters", location="status"):
        candidates = candidate_interpreters(root)
        versions = with_versions(candidates)
    try:
        current = find_interpreter(root, use_cache=False)[0]
    except UserError:
        current = None
    items = []
    for python, label, detail in candidates:
        shown = os.path.relpath(python, root) if python.startswith(root + os.sep) else python.replace(HOME, "~")
        now = "in use" if current and os.path.abspath(python) == os.path.abspath(current) else ""
        items.append({"label": f"{label}  Python {versions.get(python, '?')}",
                      "detail": " · ".join(x for x in (now, shown, detail) if x), "value": python})
    return items


def republish_env():
    """Publish the variables again even if unchanged: Chad's picker stored
    the pick (`__auto__`, a path typed later) as the interpreter."""
    with state["env_lock"]:
        before = state["published"]
        if before is not None:
            state["published"] = dict(before, interpreter=None)
    refresh_env()


def set_interpreter_setting(value):
    """Keep `value` ("" : automatic) as this project's interpreter: the
    `interpreter` setting in the project's .chad/config.toml (Chad's
    settings/set), never the user's (it would follow them to every
    project). It takes effect at once; Chad's settings/didChange follows."""
    state["settings"]["interpreter"] = value
    if plugin.cap("settingsSet"):
        plugin.set_setting("interpreter", value, scope="project")


def apply_interpreter_choice(root, choice, write=True):
    """Use `choice` (a python, `__path__`: ask, `__auto__`: forget the
    choice) for the project: kept in its settings (`write`; a pick in
    Chad's menu is written by Chad), the language server told, the REPL
    restarted. The interpreter now, or None (cancelled)."""
    if not choice:
        return None
    if choice == "__auto__":
        set_interpreter_setting("")
        forget_interpreters()
        python = find_interpreter(root)[0]
        message(f"Python: automatic ({python})")
        session_stop()
        republish_env()
        return python
    if choice == "__path__":
        typed = request("ui/input", {"title": "Python interpreter or virtual environment", "value": ".venv"})
        if not typed:
            republish_env()
            return None
        choice = as_interpreter(typed, root)
        if not choice:
            republish_env()
            raise UserError(f"Not found: {typed}")
        write = True
    if write:
        set_interpreter_setting(choice)
    else:
        state["settings"]["interpreter"] = choice
    forget_interpreters()
    tell_language_server(root, choice)
    session_stop()
    republish_env()
    return choice


def cmd_select_interpreter(context, _args=None):
    """Pick the interpreter here (python-env's `select`): the program's own
    picker. In Chad the command is the `interpreter` variable's
    (python.pick.interpreter)."""
    root = project_root(context)
    items = interpreter_choices(root) + [PATH_CHOICE, AUTO_CHOICE]
    choice = request("picker/open", {"title": "Python interpreter", "items": items,
                                     "placeholder": "Interpreter for runs, the session, tests and debugging"})
    return apply_interpreter_choice(root, choice)


def cmd_interpreter_path(context, _args=None):
    """Python: Enter interpreter path… (an action of the interpreter menu)."""
    apply_interpreter_choice(project_root(context), "__path__")


def cmd_interpreter_auto(context, _args=None):
    """Python: Automatic interpreter (an action of the interpreter menu)."""
    apply_interpreter_choice(project_root(context), "__auto__")


def migrate_legacy_pick(root):
    """Versions before 0.4 kept picks in interpreters.json: this project's
    becomes its `interpreter` setting, once (unless one is set)."""
    pick = legacy_picks().get(root)
    if not pick or not plugin.cap("settingsSet") or not plugin.cap("state"):
        return
    try:
        if plugin.project_state.get("legacy_pick_moved"):
            return
        plugin.project_state.set("legacy_pick_moved", True)
        if not configured_interpreter(root) and as_interpreter(pick, root):
            set_interpreter_setting(pick)
            forget_interpreters()
    except UserError as err:
        plugin.log(f"couldn't move the interpreter picked before: {err}")


@plugin.provide("variable.choices")
def on_interpreter_choices(params):
    return interpreter_choices(project_root(params.get("context") or {}))


@plugin.provide("variable")
def on_interpreter_value(params):
    try:
        return find_interpreter(project_root(params.get("context") or {}))[0]
    except UserError:
        return None


@plugin.on("variables/didChange")
def on_variables_changed(params):
    choice = (params.get("variables") or {}).get("interpreter")
    if choice is None:
        return

    def apply():
        try:
            # Chad wrote the pick to the project's settings already.
            apply_interpreter_choice(state["root"], choice, write=choice in PICK_MARKERS)
        except UserError as err:
            message(str(err), "error")
    threading.Thread(target=apply, daemon=True).start()


def tell_language_server(root, python):
    """Older Chads (no plugin variables): point basedpyright at the chosen
    virtual environment through its config file. With variables, the
    language server gets python.pythonPath from ${var:python.interpreter}."""
    if state["capabilities"].get("variables"):
        message(f"Python: using {python}")
        return
    venv = interpreter_venv(python)
    if not venv:
        message(f"Python: using {python}")
        return
    venv_path, venv_name = os.path.split(venv)
    rel = os.path.relpath(venv_path, root)
    rel = "." if rel == "." else rel.replace(os.sep, "/")
    path, config = pyright_config(root)
    if config is not None and config.get("venv") == venv_name and (config.get("venvPath") or ".") == rel:
        message(f"Python: using {venv}")
        return
    if path and config is None:  # a pyrightconfig.json we can't read: never overwrite it
        message(f'Python: using {venv}. For the language server, set "venvPath": "{rel}" and '
                f'"venv": "{venv_name}" in {os.path.basename(path)} (it could not be read)', "warning")
        return
    if path and path.endswith("pyrightconfig.json"):
        config = dict(config or {})
        config.update(venvPath=rel, venv=venv_name)
        write_new(path, json.dumps(config, indent=2) + "\n", open_it=False)
        message(f"Python: using {venv} (pyrightconfig.json updated)")
        return
    if path:  # [tool.basedpyright] / [tool.pyright] in pyproject.toml
        message(f'Python: using {venv}. For the language server, set venvPath = "{rel}" and '
                f'venv = "{venv_name}" in the [tool.basedpyright] table of pyproject.toml', "warning")
        return
    if confirm(f"Tell basedpyright to use {venv_name}? (writes pyrightconfig.json)",
               "Yes, write pyrightconfig.json", "No, only for runs and tests"):
        write_new(os.path.join(root, "pyrightconfig.json"),
                  json.dumps({"venvPath": rel, "venv": venv_name}, indent=2) + "\n", open_it=False)
        message(f"Python: using {venv} (pyrightconfig.json written)")
    else:
        message(f"Python: using {venv}")


# ================================================================ packages


def package_manager(root):
    chosen = setting("package_manager", "auto")
    if chosen != "auto":
        return chosen
    pyproject = pyproject_text(root)
    if (os.path.isfile(os.path.join(root, "poetry.lock")) or "[tool.poetry]" in pyproject) and shutil.which("poetry"):
        return "poetry"
    if (os.path.isfile(os.path.join(root, "uv.lock")) or "[tool.uv]" in pyproject) and shutil.which("uv"):
        return "uv"
    if shutil.which("uv") and (pyproject or not os.path.isfile(os.path.join(root, "requirements.txt"))):
        return "uv"
    return "pip"


def need_tool(name, hint=""):
    found = shutil.which(str(name))
    if not found:
        raise UserError(f"{name} not found" + (f". {hint}" if hint else ""))
    return found


def has_project_table(root):
    return re.search(r"^\[project\]", pyproject_text(root), re.MULTILINE) is not None


def after_env_change(_params):
    forget_interpreters()
    session_stop()


def cmd_create_venv(context, _args=None):
    root = project_root(context)
    target = os.path.join(root, ".venv")
    if os.path.exists(target):
        raise UserError(".venv already exists: Python: Select interpreter to use it")
    manager = package_manager(root)

    def done(params):
        forget_interpreters()
        session_stop()
        python = venv_python(target)
        if params.get("code") == 0 and python:
            # A pick of the project's elsewhere gives way to the new .venv
            # (without one, .venv is what's found).
            if configured_interpreter(root):
                try:
                    set_interpreter_setting(python)
                except UserError as err:
                    message(f"Python: couldn't keep .venv as the project's interpreter: {err}", "warning")
                forget_interpreters()
            tell_language_server(root, python)

    if manager == "uv":
        argv = [need_tool("uv", ""), "venv", ".venv"]
    elif manager == "poetry":
        argv = [need_tool("poetry", ""), "config", "virtualenvs.in-project", "true", "--local"]
        run_task("venv", "poetry install", argv, root, on_exit=lambda p: run_task(
            "venv", "poetry install", [shutil.which("poetry"), "install"], root, on_exit=done))
        return
    else:
        base = find_interpreter(root)[0]
        venv = interpreter_venv(base)
        if venv:  # a venv's python makes a venv of the same base
            base = shutil.which("python3") or shutil.which("python") or base
        argv = [base, "-m", "venv", ".venv"]
    run_task("venv", "create .venv", argv, root, on_exit=done)


def cmd_install(context, args=None):
    root = project_root(context)
    names = args if isinstance(args, str) and args else request(
        "ui/input", {"title": "Add package", "placeholder": "requests, 'django>=5', -e ., --dev pytest…"})
    if not names:
        return
    words = split_words(names)
    if not words:
        return
    run_task("packages", f"install {names}", install_argv(root, words), root, on_exit=after_env_change)


def install_argv(root, words, project=True):
    """Install `words` into the active interpreter. `project`: also record
    them in the project (uv add / poetry add) when it has a manifest."""
    manager = package_manager(root)
    python = find_interpreter(root)[0]
    if manager == "uv":
        uv = need_tool("uv", "")
        if project and has_project_table(root) and "-e" not in words and "-r" not in words:
            return [uv, "add"] + words
        return [uv, "pip", "install", "--python", python] + [w for w in words if w != "--dev"]
    if manager == "poetry" and project:
        words = ["--group=dev" if w == "--dev" else w for w in words]
        return [need_tool("poetry", ""), "add"] + words
    return [python, "-m", "pip", "install"] + [w for w in words if w != "--dev"]


def requirements_files(root):
    names = [n for n in safe_listdir(root) if re.match(r"^(dev-)?requirements([-_.][\w-]+)?\.(txt|in)$", n)]
    return [n for n in names if n.endswith(".txt")] or names


def cmd_sync(context, _args=None):
    root = project_root(context)
    manager = package_manager(root)
    python = find_interpreter(root)[0]
    reqs = requirements_files(root)
    pyproject = os.path.isfile(os.path.join(root, "pyproject.toml"))
    setup = os.path.isfile(os.path.join(root, "setup.py")) or os.path.isfile(os.path.join(root, "setup.cfg"))
    if manager == "poetry":
        argv = [need_tool("poetry", ""), "install"]
    elif manager == "uv" and (os.path.isfile(os.path.join(root, "uv.lock")) or has_project_table(root)):
        argv = [need_tool("uv", ""), "sync"]
    elif reqs:
        if len(reqs) > 1:
            picked = request("picker/open", {"title": "Install from", "items": [{"label": r, "value": r} for r in reqs]})
            if not picked:
                return
            reqs = [picked]
        argv = ([need_tool("uv", ""), "pip", "install", "--python", python] if manager == "uv"
                else [python, "-m", "pip", "install"]) + ["-r", reqs[0]]
    elif pyproject or setup:
        argv = ([need_tool("uv", ""), "pip", "install", "--python", python] if manager == "uv"
                else [python, "-m", "pip", "install"]) + ["-e", "."]
    else:
        raise UserError("No pyproject.toml, setup.py or requirements.txt in the project")
    if manager in ("pip", "uv") and not interpreter_venv(python) and argv[0] == python and not confirm(
            f"{python} is not in a virtual environment. Install into it anyway?",
            "Install anyway", "Cancel (Python: Create virtual environment)"):
        return
    run_task("packages", "install dependencies", argv, root, on_exit=after_env_change)


def cmd_list_packages(context, _args=None):
    root = project_root(context)
    python = find_interpreter(root)[0]
    manager = package_manager(root)
    if manager == "uv":
        argv = [need_tool("uv", ""), "pip", "list", "--python", python]
    elif manager == "poetry":
        argv = [need_tool("poetry", ""), "show"]
    else:
        argv = [python, "-m", "pip", "list"]
    run_task("packages", "installed packages", argv, root)


# ================================================================ tools (ruff, basedpyright, pytest)


def project_tool(root, python, name):
    """`name` from the interpreter's environment, the project's .venv, or PATH."""
    folders = [os.path.dirname(python)]
    for venv in (".venv", "venv"):
        folders.append(venv_bin(os.path.join(root, venv)))
    for folder in folders:
        path = os.path.join(folder, exe(name))
        if os.path.isfile(path):
            return path
    return shutil.which(str(name)) or chad_installed(CHAD_TOOL_IDS.get(name, name), name)


# The [[language_servers]] / [[debug_adapters]] ids whose installs hold a tool.
CHAD_TOOL_IDS = {"basedpyright": "basedpyright", "ruff": "ruff", "debugpy-adapter": "debugpy"}


def ruff_argv(root, python):
    ruff = project_tool(root, python, "ruff")
    if ruff:
        return [ruff]
    if module_available(python, "ruff"):
        return [python, "-m", "ruff"]
    raise UserError("Ruff not found: Python: Add package → ruff, or install it with uv tool install ruff / pipx install ruff")


def module_available(python, module):
    try:
        result = subprocess.run([python, "-c", f"import importlib.util,sys;sys.exit(importlib.util.find_spec('{module}') is None)"],
                                check=False, capture_output=True, timeout=10)
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def cmd_ruff_check(context, _args=None):
    root = project_root(context)
    python = find_interpreter(root)[0]
    save_all()
    run_task("ruff", "ruff check", ruff_argv(root, python) + ["check", "--output-format=concise", "--no-cache", "."], root,
             matcher="ruff")


def cmd_ruff_fix(context, _args=None):
    path = current_file(context)
    root = project_root(context)
    python = find_interpreter(root)[0]
    save_all()
    # Same key as Lint: what's left in this file replaces the last findings.
    run_task("ruff", "ruff check --fix", ruff_argv(root, python) + ["check", "--fix", "--output-format=concise", path], root,
             matcher="ruff")


def cmd_ruff_format(context, _args=None):
    root = project_root(context)
    python = find_interpreter(root)[0]
    save_all()
    # Its own key: formatting doesn't clear Lint's findings.
    run_task("ruff-format", "ruff format", ruff_argv(root, python) + ["format", "."], root)


def cmd_typecheck(context, _args=None):
    root = project_root(context)
    python = find_interpreter(root)[0]
    checker = project_tool(root, python, "basedpyright") or project_tool(root, python, "pyright")
    if not checker:
        raise UserError("basedpyright not found: Python: Add package → basedpyright (or uv tool install basedpyright)")
    save_all()
    run_task("typecheck", os.path.basename(checker), [checker, "--pythonpath", python], root, matcher="basedpyright")


def cmd_pytest(context, _args=None):
    root = project_root(context)
    python = find_interpreter(root)[0]
    if not module_available(python, "pytest"):
        raise UserError(f"pytest is not installed for {python}: Python: Add package → pytest")
    save_all()
    run_task("pytest", "pytest", [python, "-m", "pytest", "-q", "-p", "no:cacheprovider"], root, extra_env(root, python),
             matcher="$pytest")



# ================================================================ test discovery (tests/discover)
#
# The pytest runner's `[test_runners.discovery] program = true`: Chad asks
# `tests/discover` and gets each file's tests as pytest collects them
# (`bin/pytest_collect.py`, run with the project's interpreter): classes as
# groups, parametrized tests with their cases as children, lines from the
# file's syntax tree. Without pytest (or for a file pytest can't collect)
# the tests are found by name (`test*` functions, `Test*` classes), with a
# note.

COLLECT_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pytest_collect.py")
# Under Chad's 60 s for an answer.
COLLECT_TIMEOUT = 50
# Files looked through by name for the whole project (no pytest).
MAX_SCAN_FILES = 5000
SKIP_DIRS = {"node_modules", "__pycache__", "venv", "env", "site-packages", "build", "dist"}


def split_nodeid(nodeid):
    """A pytest node id's file and its names: `t.py::A::f[x::y]` gives
    (`t.py`, [`A`, `f[x::y]`]) (a parameter id may hold `::`)."""
    bracket = nodeid.find("[")
    head, params = (nodeid, "") if bracket < 0 else (nodeid[:bracket], nodeid[bracket:])
    parts = head.split("::")
    parts[-1] += params
    return parts[0], parts[1:]


def syntax_index(text):
    """Full name (`A::B::f`) -> (kind, 0-based line, 0-based end line) of
    the classes and functions of a module's text; {} if it doesn't parse."""
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return {}
    index = {}

    def walk(body, prefix):
        for node in body:
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                name = prefix + node.name
                end = getattr(node, "end_lineno", None) or node.lineno
                index.setdefault(name, ("class" if isinstance(node, ast.ClassDef) else "def", node.lineno - 1, end - 1))
                if isinstance(node, ast.ClassDef):
                    walk(node.body, name + "::")

    walk(tree.body, "")
    return index


def with_lines(node, index, key, line=None):
    found = index.get(key)
    if found:
        node["line"], node["endLine"] = found[1], found[2]
    elif isinstance(line, int):
        node["line"] = line
    return node


def tests_tree(items, index):
    """One file's pytest items as `tests/discover` tests: classes are
    groups, a parametrized test has its cases as children."""
    top = []
    nodes = {}
    for item in items:
        file_part, parts = split_nodeid(item["nodeid"])
        if not parts:
            continue
        siblings = top
        prefix = []
        for group in parts[:-1]:
            prefix.append(group)
            gid = "::".join(prefix)
            node = nodes.get(gid)
            if node is None:
                node = with_lines({"id": gid, "label": group, "kind": "group", "children": []}, index, gid)
                nodes[gid] = node
                siblings.append(node)
            siblings = node["children"]
        last = parts[-1]
        full = "::".join(parts)
        base = item.get("originalname") or last
        if last != base and last.startswith(base + "["):
            fid = "::".join(prefix + [base])
            fn = nodes.get(fid)
            if fn is None:
                fn = with_lines({"id": fid, "label": base, "kind": "test", "runId": file_part + "::" + fid, "children": []},
                                index, fid, item.get("line"))
                nodes[fid] = fn
                siblings.append(fn)
            fn["children"].append({"id": full, "label": last[len(base):], "kind": "test", "runId": item["nodeid"]})
        else:
            siblings.append(with_lines({"id": full, "label": last, "kind": "test", "runId": item["nodeid"]}, index, full, item.get("line")))
    return top


def tests_by_name(path, root, index=None):
    """Tests found without pytest: `test*` functions at the top and in
    `Test*` classes (without `__init__`), nested `Test*` classes."""
    if index is None:
        try:
            index = syntax_index(read_text(path))
        except OSError:
            return []
    rel = os.path.relpath(path, root).replace(os.sep, "/")
    names = sorted(index, key=lambda k: index[k][1])
    nodes = {}
    top = []
    for name in names:
        kind, line, end = index[name]
        parts = name.split("::")
        if any(not p.startswith("Test") for p in parts[:-1]):
            continue
        if kind == "class":
            if not parts[-1].startswith("Test") or (name + "::__init__") in index:
                continue
            node = {"id": name, "label": parts[-1], "kind": "group", "line": line, "endLine": end, "children": []}
        elif parts[-1].startswith("test"):
            node = {"id": name, "label": parts[-1], "kind": "test", "line": line, "endLine": end, "runId": rel + "::" + name}
        else:
            continue
        parent = "::".join(parts[:-1])
        if parent and parent not in nodes:
            continue  # inside a class that isn't a test class
        (nodes[parent]["children"] if parent else top).append(node)
        nodes[name] = node

    def has_tests(n):
        return n["kind"] == "test" or any(has_tests(c) for c in n.get("children", []))

    return [n for n in top if has_tests(n)]


def is_test_file(name):
    return name.endswith(".py") and (name.startswith("test_") or name.endswith("_test.py"))


def project_test_files(root):
    """Test files under root (by name), skipping hidden and virtual-env folders."""
    found = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS and not is_venv(os.path.join(folder, d)))
        for name in sorted(files):
            if is_test_file(name):
                found.append(os.path.join(folder, name))
                if len(found) >= MAX_SCAN_FILES:
                    return found, True
    return found, False


def run_collector(python, root, paths):
    """pytest_collect.py's JSON for `paths` (none: the whole project)."""
    import tempfile
    handle, out = tempfile.mkstemp(prefix="chad-pytest-collect-", suffix=".json")
    os.close(handle)
    env = dict(os.environ)
    env.update(extra_env(root, python))
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    proc = None
    try:
        proc = subprocess.Popen([python, COLLECT_SCRIPT, out] + list(paths), cwd=root, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **own_group())
        try:
            printed, _ = proc.communicate(timeout=COLLECT_TIMEOUT)
        except subprocess.TimeoutExpired:
            stop_process(proc)
            raise UserError(f"pytest took more than {COLLECT_TIMEOUT} s to collect the tests")
        try:
            with open(out, encoding="utf-8") as f:
                text = f.read()
            return json.loads(text) if text.strip() else None, printed.decode("utf-8", "replace")
        except (OSError, ValueError):
            return None, printed.decode("utf-8", "replace")
    except OSError as err:
        raise UserError(f"can't run {python}: {err}")
    finally:
        try:
            os.remove(out)
        except OSError:
            pass


def last_line(text):
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    return lines[-1] if lines else "unknown error"


def discover_tests(root, files=None):
    """The `tests/discover` answer for `files` (None: the whole project)."""
    root = os.path.realpath(root)
    python = find_interpreter(root)[0]
    paths = None
    if files is not None:
        paths = [os.path.realpath(f) for f in files if isinstance(f, str) and os.path.isfile(f)]
        if not paths:
            return {"files": []}
    data, printed = run_collector(python, root, paths or [])
    notes = []
    by_file = {}
    if data is None or data.get("error") == "no-pytest":
        why = (f"pytest isn't installed for {python}" if data else f"pytest couldn't run ({last_line(printed)})")
        notes.append(why + ": tests found by name only (Python: Add package → pytest)")
        if paths is None:
            paths, cut = project_test_files(root)
            if cut:
                notes.append(f"looked through the first {MAX_SCAN_FILES} test files only")
        for path in paths:
            tests = tests_by_name(path, root)
            if tests:
                by_file[path] = tests
        return {"files": [{"path": p, "tests": t} for p, t in sorted(by_file.items())], "notes": notes}
    items = {}
    for item in data.get("items") or []:
        if isinstance(item, dict) and isinstance(item.get("nodeid"), str) and isinstance(item.get("file"), str):
            items.setdefault(os.path.realpath(item["file"]), []).append(item)
    indexes = {}

    def index_of(path):
        if path not in indexes:
            try:
                indexes[path] = syntax_index(read_text(path)) if path.endswith(".py") else {}
            except OSError:
                indexes[path] = {}
        return indexes[path]

    for path, file_items in items.items():
        by_file[path] = tests_tree(file_items, index_of(path))
    # A file pytest couldn't collect (a syntax or import error): its tests
    # by name, and why.
    for err in data.get("errors") or []:
        path = os.path.realpath(err["file"]) if err.get("file") else None
        if path and os.path.isfile(path):
            rel = os.path.relpath(path, root)
            notes.append(f"pytest couldn't collect {rel}: {last_line(err.get('message'))}")
            if path not in by_file and path.endswith(".py"):
                tests = tests_by_name(path, root, index_of(path))
                if tests:
                    by_file[path] = tests
        else:
            notes.append(f"pytest couldn't collect the tests: {last_line(err.get('message'))}")
    if paths is not None:
        wanted = set(paths)
        by_file = {p: t for p, t in by_file.items() if p in wanted}
    result = {"files": [{"path": p, "tests": t} for p, t in sorted(by_file.items()) if t]}
    if notes:
        result["notes"] = notes
    return result


def tests_changed():
    """Tell Chad to look for tests again (the interpreter or pytest's
    configuration changed)."""
    if state["capabilities"].get("testDiscovery"):
        notify("tests/changed", {"runner": "pytest"})


# ================================================================ project files

PYPROJECT = """[project]
name = "{name}"
version = "0.1.0"
description = ""
readme = "README.md"
requires-python = ">={major}.{minor}"
dependencies = []

[dependency-groups]
dev = ["pytest", "ruff", "basedpyright"]

[tool.ruff]
line-length = 100
target-version = "py{major}{minor}"

[tool.ruff.lint]
select = ["E", "F", "W", "I", "UP", "B", "SIM"]

[tool.basedpyright]
typeCheckingMode = "standard"
venvPath = "."
venv = ".venv"

[tool.pytest.ini_options]
testpaths = ["tests"]
"""


def cmd_new_pyproject(context, _args=None):
    root = project_root(context)
    path = os.path.join(root, "pyproject.toml")
    if os.path.exists(path):
        request("editor/open", {"path": path})
        raise UserError("pyproject.toml already exists")
    version = python_version(find_interpreter(root)[0]).split(".")
    major, minor = (version + ["3", "12"])[:2] if len(version) >= 2 else ("3", "12")
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", os.path.basename(root)).strip("-").lower() or "app"
    write_new(path, PYPROJECT.format(name=name, major=major, minor=minor))


def traceback_target(args, root):
    """(path, 0-based line) of a traceback frame link's arguments
    (`[file, line]`): a relative file is the project's; None when it isn't
    a file (`<stdin>`, `<frozen …>`)."""
    if not isinstance(args, list) or len(args) < 2 or not isinstance(args[0], str):
        return None
    path = os.path.expanduser(args[0])
    if not os.path.isabs(path):
        path = os.path.join(root, path)
    try:
        line = max(0, int(str(args[1])) - 1)
    except ValueError:
        line = 0
    return (path, line) if os.path.isfile(path) else None


def cmd_open_traceback(context, args=None):
    """A click on `File "x.py", line 12` in a terminal (`[[terminal_links]]`)."""
    if not isinstance(args, list) or not args:
        raise UserError("Click a traceback's File \"…\", line … in a terminal")
    target = traceback_target(args, project_root(context))
    if not target:
        raise UserError(f"Not a file: {args[0]}")
    plugin.open_file(target[0], target[1], 0)


def cmd_info(context, _args=None):
    root = project_root(context)
    python, source = find_interpreter(root, use_cache=False)
    state["interpreters"][root] = (python, source)
    info = ["Python plugin " + VERSION, ""]
    try:
        result = subprocess.run([python, "-c", ("import sys,platform;print(sys.version.split()[0]);"
                                 "print(sys.prefix);print(platform.platform())")],
                                check=False, capture_output=True, text=True, timeout=10)
        version, prefix, plat = (result.stdout.strip().split("\n") + ["?", "?", "?"])[:3]
    except (OSError, subprocess.TimeoutExpired):
        version = prefix = plat = "?"
    info += [f"Interpreter   {python}", f"  from        {source}", f"  version     {version}",
             f"  prefix      {prefix}", f"  platform    {plat}",
             f"  venv        {interpreter_venv(python) or '(none: not a virtual environment)'}", ""]
    config, _ = pyright_config(root)
    info += [f"Project       {root}", f"  packages    {package_manager(root)}",
             f"  pyright cfg {config or '(none)'}", ""]
    info.append("Tools")
    for name in ("ruff", "basedpyright", "pyright", "pytest", "debugpy-adapter", "uv", "poetry"):
        info.append(f"  {name:<14}{project_tool(root, python, name) or '-'}")
    for module in ("pytest", "debugpy", "ipykernel"):
        info.append(f"  {module + ' (module)':<14}{'installed' if module_available(python, module) else '-'}")
    request("editor/openText", {"title": "Python info", "text": "\n".join(info) + "\n"})


# ================================================================ python-env service

# A requirement other plugins may ask for: a name, extras, version
# specifiers. No URLs, paths, markers or pip options.
_VERSION_SPEC = r"(?:~=|===|==|!=|<=|>=|<|>)\s*[A-Za-z0-9.*+!_-]+"
PACKAGE_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?"
                        r"(?:\[\s*[A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*\s*\])?"
                        r"(?:\s*" + _VERSION_SPEC + r"(?:\s*,\s*" + _VERSION_SPEC + r")*)?$")


def valid_package(name):
    return isinstance(name, str) and len(name) <= 200 and PACKAGE_RE.match(name) is not None


def service_call(msg_id, params):
    caller = params.get("caller")
    method = params.get("method")
    args = params.get("params")
    if args is None:
        args = {}
    if caller:
        state["callers"].add(caller)
    root = state["root"]
    try:
        if not isinstance(args, dict):
            respond_error(msg_id, -32602, "params must be an object")
        elif method == "getActive":
            respond(msg_id, env_info(root))
        elif method == "list":
            candidates = candidate_interpreters(root)
            versions = with_versions(candidates)
            respond(msg_id, {"interpreters": [
                {"python": p, "label": label, "detail": detail, "version": versions.get(p, "?")}
                for p, label, detail in candidates]})
        elif method == "select":
            chosen = cmd_select_interpreter({"projectRoot": root})
            respond(msg_id, {"python": chosen} if chosen else None)
        elif method == "install":
            packages = args.get("packages")
            if not isinstance(packages, list) or not packages or not all(valid_package(p) for p in packages):
                respond_error(msg_id, -32602, "install needs packages: a list of package names")
                return

            def finished(result):
                after_env_change(result)
                notify("service/notify", {"caller": caller, "service": "python-env", "method": "installFinished",
                                          "params": {"packages": packages, "code": result.get("code")}})

            run_task("packages", "install " + " ".join(packages), install_argv(root, packages, project=False),
                     root, on_exit=finished)
            respond(msg_id, {"started": True})
        else:
            respond_error(msg_id, -32601, f"python-env has no method {method!r}")
    except UserError as err:
        respond_error(msg_id, -32000, str(err))
    except Exception as err:  # noqa: BLE001
        print(f"python: service {method}: {err!r}", file=sys.stderr, flush=True)
        respond_error(msg_id, -32000, f"Python plugin error: {err}")


def task_def(task_id, label, group, argv, cwd, env=None, matcher=None, default=False):
    """A task for Chad's Tasks UI."""
    task = {"id": task_id, "label": label, "group": group, "default": default,
            "exec": {"path": argv[0], "args": argv[1:]}, "cwd": cwd, "env": env or {}}
    if matcher:
        task["problem_matcher"] = matcher
    return task


@plugin.provide("tasks")
def on_provide_tasks(params):
    """Run the file in front, pytest, Ruff check / format and the type
    checker with the project's interpreter, in Chad's Tasks UI."""
    context = params.get("context") or {}
    root = project_root(context)
    try:
        python = find_interpreter(root)[0]
    except UserError:
        return {"tasks": []}
    env = extra_env(root, python)
    tasks = []
    path = context.get("file")
    if path and path.endswith((".py", ".pyw")):
        argv = [python] + list_setting("interpreter_args") + [path] + list_setting("run_args")
        tasks.append(task_def("run", f"python {os.path.basename(path)}", "run", argv, run_cwd(path, root), env,
                              default=True))
    if module_available(python, "pytest"):
        tasks.append(task_def("pytest", "pytest", "test", [python, "-m", "pytest", "-q", "-p", "no:cacheprovider"],
                              root, env, "$pytest", default=True))
    try:
        ruff = ruff_argv(root, python)
        tasks.append(task_def("ruff", "ruff check", "build", ruff + ["check", "--output-format=concise", "--no-cache", "."],
                              root, matcher="ruff"))
        tasks.append(task_def("ruff_format", "ruff format", "other", ruff + ["format", "."], root))
    except UserError:
        pass
    checker = project_tool(root, python, "basedpyright") or project_tool(root, python, "pyright")
    if checker:
        tasks.append(task_def("typecheck", os.path.basename(checker), "build", [checker, "--pythonpath", python], root,
                              matcher="basedpyright"))
    return {"tasks": tasks}


COMMANDS = {
    "python.run": cmd_run,
    "python.run_in_terminal": cmd_run_in_terminal,
    "python.debug": cmd_debug,
    "python.run_args": cmd_run_args,
    "python.run_module": cmd_run_module,
    "python.repl_run_selection": cmd_repl_run_selection,
    "python.repl_run_file": cmd_repl_run_file,
    "python.repl_interrupt": cmd_repl_interrupt,
    "python.repl_restart": cmd_repl_restart,
    "python.create_venv": cmd_create_venv,
    "python.install": cmd_install,
    "python.sync": cmd_sync,
    "python.list_packages": cmd_list_packages,
    "python.ruff_check": cmd_ruff_check,
    "python.ruff_fix": cmd_ruff_fix,
    "python.ruff_format": cmd_ruff_format,
    "python.typecheck": cmd_typecheck,
    "python.pytest": cmd_pytest,
    "python.new_pyproject": cmd_new_pyproject,
    "python.version": cmd_info,
    "python.interpreter_path": cmd_interpreter_path,
    "python.interpreter_auto": cmd_interpreter_auto,
    "python.open_traceback": cmd_open_traceback,
}


plugin.commands.update(COMMANDS)


# Files that decide the interpreter, and pytest's configuration.
INTERPRETER_FILES = {"pyproject.toml", "pyrightconfig.json", ".python-version", "pyvenv.cfg"}
TEST_CONFIG_FILES = {"conftest.py", "pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg"}
def config_files_changed(paths, everything=False):
    """Interpreter or pytest configuration files changed (or, with
    `everything`, maybe any of them)."""
    names = {os.path.basename(p) for p in paths}
    if everything or names & INTERPRETER_FILES:
        forget_interpreters()
    # pytest's configuration: its tests may be others now.
    if everything or names & TEST_CONFIG_FILES:
        tests_changed()


@plugin.on_files
def on_files_changed(paths, overflow):
    """Saves (`document/didSave`) and `files/didChange`: watched files
    changed on disk, however (Chad 0.8.66, `[process] watch`); the
    watcher's echo of a save is skipped."""
    config_files_changed(paths, everything=overflow)


@plugin.on_initialize
def on_initialize(_params):
    migrate_legacy_pick(state["root"])
    refresh_env()


@plugin.on_settings
def on_settings(_settings):
    forget_interpreters()


@plugin.handle("provide/codeLens", thread=False)
def on_code_lens(params):
    try:
        return code_lenses(params)
    except Exception as err:  # noqa: BLE001
        print(f"python: code lens: {err!r}", file=sys.stderr, flush=True)
        return []


@plugin.handle("provide/tests")
def on_tests_discover(params):
    return discover_tests(params.get("root") or state["root"], params.get("files"))


plugin.handle("service/call", raw=True)(service_call)
plugin.on_debug_resolve(resolve_debug_configuration)


@plugin.on("service/ended")
def on_service_ended(params):
    state["callers"].discard(params.get("caller"))


@plugin.on_shutdown
def on_shutdown():
    session_stop()


def main():
    plugin.run()


if __name__ == "__main__":
    main()
