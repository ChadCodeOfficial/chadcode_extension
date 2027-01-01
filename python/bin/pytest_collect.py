"""Collect pytest's tests (``pytest --collect-only -q``) and write them as
JSON to the file named by the first argument. Run with the project's
interpreter, in the project folder; the other arguments are the paths to
collect (none: what pytest collects by default).

Writes ``{"pytest": version, "items": [...], "errors": [...]}``; each item
``{"nodeid", "file", "line", "name", "originalname"}`` (``line`` 0-based, or
null), each error ``{"nodeid", "file", "message"}``. Without pytest:
``{"error": "no-pytest"}``. Standard library and pytest only; Python 3.8+.
"""

import importlib
import json
import os
import sys


def main():
    out = sys.argv[1]
    paths = sys.argv[2:]
    try:
        # Imported by name: pytest is the project's, not ours to resolve.
        pytest = importlib.import_module("pytest")
    except ImportError:
        with open(out, "w", encoding="utf-8") as handle:
            json.dump({"error": "no-pytest"}, handle)
        return 0

    class Collector:
        def __init__(self):
            self.items = []
            self.errors = []

        def pytest_collection_modifyitems(self, items):
            for item in items:
                path = getattr(item, "path", None) or getattr(item, "fspath", "")
                try:
                    line = item.location[1]
                except Exception:  # noqa: BLE001 - a plugin's odd item
                    line = None
                self.items.append({
                    "nodeid": item.nodeid,
                    "file": os.path.abspath(str(path)),
                    "line": line if isinstance(line, int) else None,
                    "name": item.name,
                    "originalname": getattr(item, "originalname", None) or item.name,
                })

        def pytest_collectreport(self, report):
            if report.failed:
                path = getattr(report, "fspath", "") or report.nodeid.split("::")[0]
                self.errors.append({
                    "nodeid": report.nodeid,
                    "file": os.path.abspath(str(path)) if path else None,
                    "message": str(report.longrepr)[-4000:],
                })

    collector = Collector()
    args = ["--collect-only", "-q", "-p", "no:cacheprovider", "--color=no"] + paths
    try:
        code = pytest.main(args, plugins=[collector])
    except SystemExit as stop:  # a conftest calling sys.exit
        code = stop.code
    with open(out, "w", encoding="utf-8") as handle:
        json.dump({"pytest": getattr(pytest, "__version__", "?"), "code": int(code) if isinstance(code, int) else None,
                   "items": collector.items, "errors": collector.errors}, handle)
    return 0


if __name__ == "__main__":
    sys.exit(main())
