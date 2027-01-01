"""Language helpers on `languageServer/request` (the server Chad already
runs; only for open files). Positions in and out are `{"line", "col"}` in
characters; a server without the feature gives empty lists. They wait for
Chad: not on the loop thread (`on_suggest` already runs on its own)."""

import os
import pathlib
from urllib.parse import unquote, urlsplit

from .errors import RequestError

#: LSP's DiagnosticSeverity numbers.
SEVERITY = {"error": 1, "warning": 2, "info": 3, "hint": 4}

FIX_KINDS = ("quickfix", "source.addMissingImports")

#: The largest closed file read for its columns.
MAX_READ = 5 * 1024 * 1024

#: Actions asked about with `codeAction/resolve`, at most.
MAX_RESOLVES = 20


def file_uri(path):
    """A file's `file:` URI, as language servers name it."""
    return pathlib.Path(path).as_uri()


def path_of_uri(uri):
    """The path of a `file:` URI, or None."""
    if not isinstance(uri, str) or not uri.startswith("file://"):
        return None
    parts = urlsplit(uri)
    # `#` and `?` belong to the name when a server leaves them unescaped.
    path = parts.path + ("?" + parts.query if parts.query else "") + ("#" + parts.fragment if parts.fragment else "")
    try:
        path = unquote(path, errors="strict")
    except UnicodeDecodeError:
        return None
    # `/C:/dir` is a Windows drive; a host is a network share.
    if len(path) > 2 and path[0] == "/" and path[2] == ":" and path[1].isalpha():
        return path[1:]
    if parts.netloc and parts.netloc != "localhost":
        return f"//{parts.netloc}{path}"
    return path


def _units(char, encoding):
    if encoding == "utf-32":
        return 1
    if encoding == "utf-8":
        return len(char.encode("utf-8", "surrogatepass"))
    return 2 if ord(char) > 0xFFFF else 1


def _encode(line, col, encoding):
    """A character column as the server counts it; unchanged without the line."""
    if line is None:
        return col
    return sum(_units(c, encoding) for c in line[:col])


def _decode(line, character, encoding):
    if line is None:
        return character
    used = col = 0
    for c in line:
        if used >= character:
            break
        used += _units(c, encoding)
        col += 1
    return col


def _read_closed(path):
    try:
        if not os.path.isfile(path) or os.path.getsize(path) > MAX_READ:
            return None
        with open(path, encoding="utf-8-sig", newline="") as handle:
            return handle.read()
    except (OSError, UnicodeDecodeError):
        return None


class _Files:
    """Lines of files (open, or on disk), read once each."""

    def __init__(self, plugin):
        self.plugin = plugin
        self.read = {}

    def lines(self, path):
        if path not in self.read:
            try:
                doc = self.plugin.request("editor/document", {"path": path})
            except RequestError:
                doc = None
            text = doc.get("text") if isinstance(doc, dict) else None
            # Chad answers for open files only; servers point at others.
            if text is None:
                text = _read_closed(path)
            self.read[path] = None if text is None else [
                line[:-1] if line.endswith("\r") else line for line in text.split("\n")]
        return self.read[path]

    def range(self, path, span, encoding):
        """An LSP range of `path` in characters, or None."""
        if not isinstance(span, dict):
            return None
        lines = self.lines(path)
        out = {}
        for end in ("start", "end"):
            p = span.get(end)
            if not isinstance(p, dict) or not isinstance(p.get("line"), int) or not isinstance(p.get("character"), int):
                return None
            line = lines[p["line"]] if lines and 0 <= p["line"] < len(lines) else None
            out[end] = {"line": p["line"], "col": _decode(line, p["character"], encoding)}
        return out


def _ask(plugin, path, method, params, position=None):
    """(result, the server's position encoding), or None."""
    body = {"path": path, "method": method, "params": params}
    # With `position`, Chad fills `textDocument` too (None is refused).
    if position is not None:
        body["position"] = position
    try:
        reply = plugin.request("languageServer/request", body)
    except RequestError:
        return None
    if not isinstance(reply, dict):
        return None
    return reply.get("result"), reply.get("positionEncoding") or "utf-16"


def _locations(plugin, path, method, params, position):
    reply = _ask(plugin, path, method, params, position)
    if not reply or not reply[0]:
        return []
    result, encoding = reply
    files = _Files(plugin)
    out = []
    for item in result if isinstance(result, list) else [result]:
        if not isinstance(item, dict):
            continue
        found = path_of_uri(item.get("uri") or item.get("targetUri"))
        span = item.get("range") or item.get("targetSelectionRange")
        span = files.range(found, span, encoding) if found else None
        if span:
            out.append({"path": found, "range": span})
    return out


def definition(plugin, path, position):
    """Where the symbol at `position` is defined: `{"path", "range"}` list."""
    return _locations(plugin, str(path), "textDocument/definition", {}, position)


def references(plugin, path, position, include_declaration=False):
    """Where the symbol at `position` is used: `{"path", "range"}` list."""
    context = {"includeDeclaration": include_declaration}
    return _locations(plugin, str(path), "textDocument/references", {"context": context}, position)


def document_symbols(plugin, path):
    """The symbols of a file, outer ones before those inside them: `{"name",
    "kind" (LSP's SymbolKind), "range" (the whole declaration),
    "selectionRange" (its name), "container"?}`."""
    path = str(path)
    reply = _ask(plugin, path, "textDocument/documentSymbol", {}, {"line": 0, "col": 0})
    result, encoding = reply or (None, "utf-16")
    if not isinstance(result, list):
        return []
    files = _Files(plugin)
    out = []

    def add(symbol, container):
        if not isinstance(symbol, dict) or not isinstance(symbol.get("name"), str):
            return
        span = files.range(path, symbol.get("range") or (symbol.get("location") or {}).get("range"), encoding)
        if not span:
            return
        found = {"name": symbol["name"], "kind": symbol.get("kind") or 0, "range": span,
                 "selectionRange": files.range(path, symbol.get("selectionRange"), encoding) or span}
        owner = container or symbol.get("containerName")
        if owner:
            found["container"] = owner
        out.append(found)
        for child in symbol.get("children") or []:
            add(child, symbol["name"])

    for symbol in result:
        add(symbol, None)
    return out


def import_fixes(plugin, path, span, diagnostics=()):
    """The server's import fixes for `span`: its `quickfix` and
    `source.addMissingImports` code actions with an edit (asked for with
    `codeAction/resolve` where the server holds it back), as `{"title",
    "kind", "preferred", "changes": [{"path", "edits"}]}`. Pass the
    problems there (`ctx.diagnostics`); most servers need them."""
    path = str(path)
    files = _Files(plugin)
    lines = files.lines(path)

    def request(encoding):
        def at(p):
            line = lines[p["line"]] if lines and p["line"] < len(lines) else None
            return {"line": p["line"], "character": _encode(line, p["col"], encoding)}

        def lsp(r):
            return {"start": at(r["start"]), "end": at(r["end"])}

        listed = []
        for d in diagnostics:
            entry = {"range": lsp(d["range"]), "message": d["message"],
                     "severity": SEVERITY.get(d.get("severity") or "error", 1)}
            for key in ("source", "code"):
                if d.get(key) is not None:
                    entry[key] = d[key]
            listed.append(entry)
        params = {"range": lsp(span), "context": {"diagnostics": listed, "only": list(FIX_KINDS)}}
        return _ask(plugin, path, "textDocument/codeAction", params, span["start"])

    # LSP's default; asked again when the server counts another way.
    reply = request("utf-16")
    if reply and reply[1] != "utf-16":
        reply = request(reply[1])
    result, encoding = reply or (None, "utf-16")
    if not isinstance(result, list):
        return []
    out = []
    resolves = 0
    for action in result:
        if not isinstance(action, dict) or action.get("disabled"):
            continue
        kind = action.get("kind")
        if not isinstance(kind, str) or not any(kind == k or kind.startswith(k + ".") for k in FIX_KINDS):
            continue
        edit = action.get("edit")
        # rust-analyzer: only `data`. A bare command has neither.
        if edit is None and ("data" in action or not action.get("command")) and resolves < MAX_RESOLVES:
            resolves += 1
            resolved = _ask(plugin, path, "codeAction/resolve", action)
            edit = resolved[0].get("edit") if resolved and isinstance(resolved[0], dict) else None
        if not isinstance(edit, dict):
            continue
        changes = _changes(files, edit, encoding)
        if changes:
            out.append({"title": action.get("title") or "", "kind": kind,
                        "preferred": action.get("isPreferred") is True, "changes": changes})
    return out


def _changes(files, edit, encoding):
    """A WorkspaceEdit's text edits per file, or None when not all of it is
    text edits (creating, renaming and deleting files is left out)."""
    documents = edit.get("documentChanges")
    if documents is not None:
        of_files = [((c.get("textDocument") or {}).get("uri"), c.get("edits")) for c in documents]
    else:
        of_files = list((edit.get("changes") or {}).items())
    changes = []
    for uri, edits in of_files:
        path = path_of_uri(uri)
        if not path or not isinstance(edits, list):
            return None
        converted = []
        for e in edits:
            span = files.range(path, e.get("range"), encoding)
            if not span or not isinstance(e.get("newText"), str):
                return None
            converted.append({"range": span, "text": e["newText"]})
        changes.append({"path": path, "edits": converted})
    return changes or None
