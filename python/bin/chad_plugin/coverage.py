"""Line coverage: LCOV reports read and written, gcov's text output read.

Coverage here is {path: {line (1-based): hits}}; branches are left to the
tools (Chad reads BRDA records itself from a report it loads).
"""

import os
import re


def parse_lcov(text, root=None):
    """An LCOV report -> {path: {line: hits}} (paths absolute under `root`)."""
    files = {}
    current = None
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("SF:"):
            path = line[3:]
            if root and not os.path.isabs(path):
                path = os.path.normpath(os.path.join(root, path))
            current = files.setdefault(path, {})
        elif line.startswith("DA:") and current is not None:
            parts = line[3:].split(",")
            try:
                number, hits = int(parts[0]), int(float(parts[1]))
            except (IndexError, ValueError):
                continue
            current[number] = current.get(number, 0) + max(hits, 0)
        elif line == "end_of_record":
            current = None
    return files


def merge(*reports):
    """Add coverage maps together."""
    total = {}
    for report in reports:
        for path, lines in report.items():
            into = total.setdefault(path, {})
            for number, hits in lines.items():
                into[number] = into.get(number, 0) + hits
    return total


def write_lcov(files, test_name=""):
    """{path: {line: hits}} -> LCOV text."""
    out = []
    for path in sorted(files):
        lines = files[path]
        out.append(f"TN:{test_name}")
        out.append(f"SF:{path}")
        for number in sorted(lines):
            out.append(f"DA:{number},{lines[number]}")
        out.append(f"LH:{sum(1 for h in lines.values() if h > 0)}")
        out.append(f"LF:{len(lines)}")
        out.append("end_of_record")
    return "\n".join(out) + ("\n" if out else "")


def to_lines(lines):
    """{line: hits} -> (covered, uncovered) 0-based, for coverage/publish."""
    covered = sorted(n - 1 for n, h in lines.items() if h > 0)
    uncovered = sorted(n - 1 for n, h in lines.items() if h <= 0)
    return covered, uncovered


def parse_gcov_all(text, bases=()):
    """gcov's output for several sources (`gcov -t`: one after another, each
    starting at its `0:Source:` line) -> {source: {line: hits}}. A relative
    source is looked for under each of `bases` (the first where it exists,
    else the first base)."""
    files = {}
    chunk = []

    def flush():
        if not chunk:
            return
        source, lines = parse_gcov("\n".join(chunk))
        if source:
            if not os.path.isabs(source) and bases:
                found = [os.path.normpath(os.path.join(b, source)) for b in bases]
                source = next((f for f in found if os.path.isfile(f)), found[0])
            into = files.setdefault(source, {})
            for number, hits in lines.items():
                into[number] = into.get(number, 0) + hits

    for raw in text.splitlines():
        m = GCOV_LINE_RE.match(raw)
        if m and int(m.group(2)) == 0 and raw[m.end():].startswith("Source:"):
            flush()
            chunk = []
        chunk.append(raw)
    flush()
    return files


GCOV_LINE_RE = re.compile(r"^\s*([^:]+):\s*(\d+):")


def parse_gcov(text, base=None):
    """A `.gcov` file (gcc's gcov, or llvm-cov gcov) -> (source, {line: hits}).
    `     3:   12:` ran 3 times, `#####:`/`=====:` never, `-:` isn't code;
    `5*` (some blocks not run) counts as 5. The source comes from the
    `0:Source:` line, made absolute under `base`."""
    source = None
    lines = {}
    for raw in text.splitlines():
        m = GCOV_LINE_RE.match(raw)
        if not m:
            continue
        count, number = m.group(1).strip(), int(m.group(2))
        if number == 0:
            rest = raw[m.end():]
            if rest.startswith("Source:"):
                source = rest[len("Source:"):].strip()
                if base and not os.path.isabs(source):
                    source = os.path.normpath(os.path.join(base, source))
            continue
        if count == "-":
            continue
        if count in ("#####", "=====", "$$$$$", "%%%%%"):
            lines[number] = lines.get(number, 0)
            continue
        try:
            lines[number] = lines.get(number, 0) + int(count.rstrip("*"))
        except ValueError:
            continue
    return source, lines
