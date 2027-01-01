"""Shell lines, child processes and finding tools.

`quote` makes the one shell line `task/run` takes from an argv, so no
argument can reach the shell as syntax: `sh -c` on macOS/Linux, `cmd /D /S
/C "<line>"` on Windows (C runtime quoting, then every cmd metacharacter
escaped with ^).
"""

import os
import re
import shlex
import shutil
import signal
import subprocess
from typing import TypedDict

from .errors import UserError

IS_WINDOWS = os.name == "nt"
EXE = ".exe" if IS_WINDOWS else ""
CMD_SPECIAL_RE = re.compile(r'([()%!^"<>&|])')
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")

# Where tools often are when Chad was started from the Dock (a short PATH).
EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", os.path.expanduser("~/.local/bin"),
               os.path.expanduser("~/.cargo/bin")]


def quote(argv, windows=None):
    """argv as one shell line for `task/run` (`sh -c` / `cmd /D /S /C`)."""
    windows = IS_WINDOWS if windows is None else windows
    if not windows:
        return " ".join(shlex.quote(a) for a in argv)
    if any("\n" in a or "\r" in a for a in argv):
        raise UserError("An argument has a line break: cmd can't pass it on Windows")
    # The C runtime's quoting for the program, then every cmd metacharacter
    # (quotes included, so cmd never sees a "…" region) escaped with ^.
    return CMD_SPECIAL_RE.sub(r"^\1", " ".join(crt_quote(a) for a in argv))


def crt_quote(arg):
    """One argument quoted for the Windows C runtime's argv splitting."""
    out = ['"']
    backslashes = 0
    for c in arg:
        if c == "\\":
            backslashes += 1
            continue
        if c == '"':
            out.append("\\" * (backslashes * 2 + 1) + '"')
        else:
            out.append("\\" * backslashes + c)
        backslashes = 0
    out.append("\\" * (backslashes * 2) + '"')
    return "".join(out)


def split_words(text, windows=None):
    """A shell-like line (a setting, an input) as words; UserError when it
    can't be read (an unclosed quote)."""
    windows = IS_WINDOWS if windows is None else windows
    try:
        return shlex.split(text, posix=not windows)
    except ValueError as err:  # No closing quotation
        raise UserError(f"Can't read {text!r}: {err}")


def display(argv):
    """argv for a `$ …` line in the output (POSIX quoting, for reading)."""
    return " ".join(shlex.quote(str(a)) for a in argv)


def strip_ansi(text):
    return ANSI_RE.sub("", text)


# ---------------------------------------------------------------- processes


class OwnGroup(TypedDict, total=False):
    """What own_group() returns: Popen keyword arguments."""
    creationflags: int
    start_new_session: bool


def own_group() -> OwnGroup:
    """Popen arguments that put a child (and what it starts) in its own
    process group, so stop_process ends all of it."""
    if IS_WINDOWS:
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


def stop_process(proc, grace=2.0):
    """End a child started with own_group() and everything it started:
    SIGTERM to the group, SIGKILL after `grace` seconds (Windows: taskkill
    /T /F). Waits for it, so it's no zombie."""
    if proc is None:
        return
    if IS_WINDOWS:
        if proc.poll() is None:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], check=False, capture_output=True)
    else:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass
    try:
        proc.wait(timeout=grace)
    except subprocess.TimeoutExpired:
        if not IS_WINDOWS:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
        proc.kill()
        try:
            proc.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            pass


def run_quiet(argv, cwd=None, env=None, timeout: float = 20, stdin_text=None):
    """Run a short command; (exit code, stdout, stderr) as text. A program
    that can't start is 127, a timeout 124 (its process group is ended)."""
    try:
        proc = subprocess.Popen(argv, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                                **own_group())
    except OSError as err:
        return 127, "", str(err)
    try:
        out, err = proc.communicate(stdin_text.encode("utf-8") if stdin_text is not None else None, timeout=timeout)
    except subprocess.TimeoutExpired:
        stop_process(proc, 1.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is None:
                continue
            try:
                stream.close()
            except OSError:
                pass
        return 124, "", f"{os.path.basename(str(argv[0]))} took longer than {timeout} s"
    return proc.returncode, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")


# ---------------------------------------------------------------- finding tools


def is_executable(path):
    return bool(path) and os.path.isfile(path) and os.access(path, os.X_OK)


def which(name, extra=(), path=None):
    """`name` on PATH, else in `extra` folders and the usual install folders
    (Homebrew, ~/.local/bin, ~/.cargo/bin). A path (with a separator) is
    returned when it is an executable file."""
    if not name:
        return None
    name = os.path.expanduser(name)
    if os.sep in name or (os.altsep and os.altsep in name):
        return name if is_executable(name) else None
    found = shutil.which(str(name), path=path)
    if found:
        return found
    for folder in list(extra) + EXTRA_PATHS:
        candidate = os.path.join(os.path.expanduser(folder), name + EXE)
        if is_executable(candidate):
            return candidate
    return None


def find_up(start, names, stop=None):
    """The nearest folder from `start` up (to `stop`, included) holding one
    of `names`; (folder, name) or (None, None)."""
    folder = os.path.abspath(start)
    stop = os.path.abspath(stop) if stop else None
    while True:
        for name in names:
            if os.path.exists(os.path.join(folder, name)):
                return folder, name
        parent = os.path.dirname(folder)
        if folder == stop or parent == folder:
            return None, None
        folder = parent


def is_inside(path, root):
    """`path` is `root` or under it (after resolving `..`; not symlinks)."""
    try:
        rel = os.path.relpath(os.path.abspath(path), os.path.abspath(root))
    except ValueError:  # another drive
        return False
    return rel == "." or not (rel == ".." or rel.startswith(".." + os.sep) or os.path.isabs(rel))
