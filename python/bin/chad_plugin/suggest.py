"""Inline suggestions without the bookkeeping: write one function
`suggest(ctx, signal)`, and `on_suggest` turns its answer into the items
Chad takes, with cancellation, a cache and rate-limit backoff. The
TypeScript SDK's `onSuggest` and Rust's `suggest::on_suggest` behave the
same.

    from chad_plugin import Plugin, on_suggest

    plugin = Plugin("me", "0.1.0")

    def suggest(ctx, signal):
        return {"insert": ": "} if ctx.prefix.endswith("TODO") else None

    on_suggest(plugin, suggest)
    plugin.run()

`suggest` returns None (nothing) or a dict:

- `{"insert": text}`: ghost text at the cursor.
- `{"startLine", "endLine", "newText"}`: those lines (`endLine` not
  included) become `newText` (`""`: deleted). A final line break in
  `newText` is optional, except when the range takes in the file's last
  line: then it's taken as written.
- the same with `path` and `oldText`: a rewrite of another file.
  `oldText` is what it was made against: the whole file, or a part of it
  starting at line `oldLine` (a `recentFiles` entry's `text` and `line`).
  The lines count in the file.

Each takes `id`, `label` and `command` too. It runs on its own thread, so
it may block; check `signal.cancelled` around slow work."""

import hashlib
import json
import sys
import threading
import time
from collections import OrderedDict

from .plugin import spawn

INLINE_COMPLETION = "provide/inlineCompletion"

MAX_DIFF_LINES = 2000
MAX_DIFF_BYTES = 200000
MAX_EDITS = 50


class RateLimited(Exception):
    """Raise it (or any error with `retry_after_ms`) to stop automatic asks
    for that long."""

    def __init__(self, retry_after_ms, message="rate limited"):
        super().__init__(message)
        self.retry_after_ms = retry_after_ms


class Signal:
    """Set when the answer is no longer wanted: a newer request, or Chad's
    `$/cancelRequest`."""

    def __init__(self):
        self._event = threading.Event()
        self._lock = threading.Lock()
        self._callbacks = []

    @property
    def cancelled(self):
        return self._event.is_set()

    def wait(self, timeout=None):
        """Sleep until cancelled or `timeout` seconds (a debounce); True when
        cancelled."""
        return self._event.wait(timeout)

    def on_cancel(self, fn):
        """Run `fn()` when cancelled (at once if it already is): close a
        connection, stop a process."""
        with self._lock:
            if not self._event.is_set():
                self._callbacks.append(fn)
                return
        fn()

    def cancel(self):
        with self._lock:
            self._event.set()
            callbacks, self._callbacks = self._callbacks, []
        for fn in callbacks:
            try:
                fn()
            except Exception as err:  # noqa: BLE001 - a hook never stops the canceller
                print(f"cancel hook: {err!r}", file=sys.stderr, flush=True)


class SuggestContext:
    """What `suggest` is asked about. `position` is `{"line", "col"}`,
    counting characters."""

    def __init__(self, path, text, position, language_id="", version=0, trigger="typed", diagnostics=None,
                 recent_edits=None, recent_files=None):
        at = cursor_index(text, position)
        self.path = path
        self.language_id = language_id
        self.version = version
        self.position = position
        #: The whole text.
        self.text = text
        #: The text before the cursor, and after it.
        self.prefix = text[:at]
        self.suffix = text[at:]
        self.trigger = trigger
        self.diagnostics = diagnostics or []
        self.recent_edits = recent_edits or []
        self.recent_files = recent_files or []


def _split_lines(text):
    return [line[:-1] if line.endswith("\r") else line for line in text.split("\n")]


def cursor_index(text, position):
    """The index of the cursor in `text`, whose lines end in `\\n` or `\\r\\n`."""
    start = 0
    for _ in range(position["line"]):
        newline = text.find("\n", start)
        if newline < 0:
            return len(text)
        start = newline + 1
    end = text.find("\n", start)
    if end < 0:
        end = len(text)
    elif end > start and text[end - 1] == "\r":
        end -= 1
    return min(start + position["col"], end)


def _pos(line, col):
    return {"line": line, "col": col}


def _diff_lines(a, b, offset):
    """The changed runs between `a` and `b` (longest common subsequence), as
    [first old line, how many go, what comes instead]."""
    width = len(b) + 1
    lcs = [0] * ((len(a) + 1) * width)
    for i in range(len(a) - 1, -1, -1):
        for j in range(len(b) - 1, -1, -1):
            if a[i] == b[j]:
                lcs[i * width + j] = lcs[(i + 1) * width + j + 1] + 1
            else:
                lcs[i * width + j] = max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    out = []
    current = None
    i = j = 0
    while i < len(a) or j < len(b):
        if i < len(a) and j < len(b) and a[i] == b[j]:
            current = None
            i += 1
            j += 1
            continue
        if current is None:
            current = [offset + i, 0, []]
            out.append(current)
        if j >= len(b) or (i < len(a) and lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]):
            current[1] += 1
            i += 1
        else:
            current[2].append(b[j])
            j += 1
    return out


def _edit(start, end, text):
    return {"range": {"start": start, "end": end}, "text": text}


def _hunk_edit(old, at, gone, add):
    """The smallest edit for one hunk of `old`; its text has `\\n` line ends."""
    n = len(old)

    def end(line):
        return _pos(line, len(old[line]))

    if gone == 0:
        if at < n:
            return _edit(_pos(at, 0), _pos(at, 0), "\n".join(add) + "\n")
        return _edit(end(n - 1), end(n - 1), "\n" + "\n".join(add))
    if not add:
        if at + gone < n:
            return _edit(_pos(at, 0), _pos(at + gone, 0), "")
        return _edit(end(at - 1) if at > 0 else _pos(0, 0), end(n - 1), "")
    a = "\n".join(old[at:at + gone])
    b = "\n".join(add)
    p = 0
    while p < len(a) and p < len(b) and a[p] == b[p]:
        p += 1
    s = 0
    while s < len(a) - p and s < len(b) - p and a[len(a) - 1 - s] == b[len(b) - 1 - s]:
        s += 1

    def position(upto):
        head = a[:upto]
        newlines = head.count("\n")
        return _pos(at + newlines, len(head) - head.rfind("\n") - 1)

    return _edit(position(p), position(len(a) - s), b[p:len(b) - s])


def _size(lines):
    return len("\n".join(lines).encode("utf-8", "surrogatepass"))


def _rewrite(old, start_line, end_line, new_text):
    """The new lines of `old` after the rewrite, and the edits that make them."""
    n = len(old)
    start = max(0, min(start_line, n))
    end = max(start, min(end_line, n))
    if new_text == "":
        ins = []
    elif end == n:
        ins = _split_lines(new_text)
    else:
        if new_text.endswith("\n"):
            new_text = new_text[:-2] if new_text.endswith("\r\n") else new_text[:-1]
        ins = _split_lines(new_text)
    lines = old[:start] + ins + old[end:]
    removed = old[start:end]
    p = 0
    while p < len(removed) and p < len(ins) and removed[p] == ins[p]:
        p += 1
    s = 0
    while s < len(removed) - p and s < len(ins) - p and removed[len(removed) - 1 - s] == ins[len(ins) - 1 - s]:
        s += 1
    gone = removed[p:len(removed) - s]
    add = ins[p:len(ins) - s]
    if not gone and not add:
        return lines, []
    at = start + p
    hunks = [[at, len(gone), add]]
    if gone and add and max(len(gone), len(add)) <= MAX_DIFF_LINES and _size(gone) + _size(add) <= MAX_DIFF_BYTES:
        # Runs that keep their line count are edited line by line.
        hunks = []
        for h_at, h_gone, h_add in _diff_lines(gone, add, at):
            if h_gone == len(h_add):
                hunks.extend([h_at + i, 1, [line]] for i, line in enumerate(h_add))
            else:
                hunks.append([h_at, h_gone, h_add])
        if len(hunks) > MAX_EDITS:
            hunks = [[at, len(gone), add]]
    return lines, [_hunk_edit(old, *h) for h in hunks]


def suggestion_item(ctx, suggestion):
    """The item Chad takes for `suggestion` (None: nothing to show). `ctx`
    needs `path`, `text`, `prefix` and `position`. Another file's change
    comes as `file`, whether or not Chad takes those."""
    extras = {k: suggestion[k] for k in ("id", "label", "command") if suggestion.get(k) is not None}
    if "insert" in suggestion:
        text = suggestion["insert"]
        return dict({"insertText": text}, **extras) if text else None
    other = suggestion.get("path") is not None and suggestion["path"] != ctx.path
    source = suggestion["oldText"] if other else ctx.text
    offset = (suggestion.get("oldLine") or 0) if other else 0
    old = _split_lines(source)
    lines, edits = _rewrite(old, suggestion["startLine"] - offset, suggestion["endLine"] - offset,
                            suggestion["newText"])
    before = "\n".join(old)
    after = "\n".join(lines)
    if not edits or before == after:
        return None

    def with_eol(text):
        return text.replace("\n", "\r\n") if "\r\n" in source else text

    if other:
        changes = []
        for e in edits:
            start, end = e["range"]["start"], e["range"]["end"]
            changes.append({
                "range": {"start": _pos(start["line"] + offset, start["col"]),
                          "end": _pos(end["line"] + offset, end["col"])},
                "text": with_eol(e["text"]),
                "expect": "\n".join(old[start["line"]:end["line"] + 1]),
            })
        return dict({"insertText": "", "file": {"path": suggestion["path"], "edits": changes}}, **extras)
    # Only new text right at the cursor: ghost text.
    head = ctx.prefix.replace("\r\n", "\n")
    tail = before[len(head):]
    if len(after) > len(before) and before.startswith(head) and after.startswith(head) and after.endswith(tail):
        return dict({"insertText": with_eol(after[len(head):len(after) - len(tail)])}, **extras)
    edits = [{"range": e["range"], "text": with_eol(e["text"])} for e in edits]
    return dict({"insertText": "", "edits": edits}, **extras)


def _trigger(context):
    return context.get("trigger") or ("invoked" if context.get("triggerKind") == "invoked" else "typed")


class Suggester:
    """The part of `on_suggest` that doesn't touch the connection: call
    `begin` in message order, then `answer` on any thread."""

    def __init__(self, suggest, cache_size=50, now=time.monotonic):
        self.suggest = suggest
        #: Answers kept, by text, cursor and context (0: none).
        self.cache_size = cache_size
        self.now = now
        self._lock = threading.Lock()
        self._cache = OrderedDict()
        #: The latest request's signal per file and kind (prefetch or not).
        self._running = {}
        self._logged = set()
        self._limited_until = 0.0

    def begin(self, params):
        """Cancels the older request for this file; the signal of this one."""
        signal = Signal()
        slot = (_trigger(params.get("context") or {}) == "prefetch", params.get("path"))
        with self._lock:
            old = self._running.get(slot)
            self._running[slot] = signal
        if old:
            old.cancel()
        return signal

    def answer(self, params, signal, followed=None, other_files=False, log=None):
        """The result of `provide/inlineCompletion`. `followed`: the
        document's text for a request without `text`. `other_files`: Chad
        takes changes to other files. `log` gets each distinct problem once."""
        if signal.cancelled:
            return None
        context = params.get("context") or {}
        trigger = _trigger(context)
        invoked = trigger == "invoked" or context.get("triggerKind") == "invoked"
        text = params.get("text")
        if text is None:
            text = followed
        if text is None:
            return None
        key = self._key(params, context, text)
        with self._lock:
            if not invoked:
                if key in self._cache:
                    self._cache.move_to_end(key)
                    return self._cache[key]
                if self.now() < self._limited_until:
                    return None
        ctx = SuggestContext(params.get("path"), text, params["position"], params.get("languageId", ""),
                             params.get("version", 0), trigger, context.get("diagnostics"),
                             context.get("recentEdits"), context.get("recentFiles"))

        def once(message):
            with self._lock:
                if message in self._logged or len(self._logged) >= 100:
                    return
                self._logged.add(message)
            if log:
                log(message)

        try:
            suggestion = self.suggest(ctx, signal)
            item = suggestion_item(ctx, suggestion) if suggestion and not signal.cancelled else None
        except Exception as err:  # noqa: BLE001 - reported once, never an error answer
            retry = getattr(err, "retry_after_ms", None)
            if isinstance(retry, (int, float)):
                with self._lock:
                    self._limited_until = self.now() + retry / 1000.0
            elif not signal.cancelled:
                once(f"suggest failed: {err}")
            return None
        if signal.cancelled:
            return None
        if item and "file" in item and not other_files:
            once("suggestions in other files are dropped: this Chad has no `inlineContext` (0.8.96)")
            item = None
        answer = {"items": [item]} if item else None
        if self.cache_size > 0:
            with self._lock:
                self._cache[key] = answer
                self._cache.move_to_end(key)
                while len(self._cache) > self.cache_size:
                    self._cache.popitem(last=False)
        return answer

    @staticmethod
    def _key(params, context, text):
        # What else the answer may rest on (not how long ago it was).
        seen = [
            context.get("diagnostics") or [],
            [[e.get("path"), e.get("line"), e.get("oldText"), e.get("newText")]
             for e in context.get("recentEdits") or []],
            [[f.get("path"), f.get("line"), f.get("text")] for f in context.get("recentFiles") or []],
        ]
        position = params.get("position") or {}
        head = [params.get("path"), params.get("languageId"), position.get("line"), position.get("col"), seen]
        digest = hashlib.sha1(json.dumps(head, sort_keys=True).encode("utf-8"))
        digest.update(text.encode("utf-8", "surrogatepass"))
        return digest.hexdigest()


class _Documents:
    """The text of the documents Chad has us follow (`document_changes`)."""

    def __init__(self):
        self.docs = {}  # path -> (version, text)

    def opened(self, params):
        if isinstance(params.get("version"), int) and isinstance(params.get("text"), str):
            self.docs[params.get("path")] = (params["version"], params["text"])

    def changed(self, params):
        changes = params.get("changes")
        if not isinstance(changes, list):
            return
        text = self.docs.get(params.get("path"), (0, ""))[1]
        for change in changes:
            span = change.get("range")
            if not span:
                text = change["text"]
                continue
            # A change's lines end at `\n` only; a `\r` is a character.
            a, b = _offset(text, span["start"]), _offset(text, span["end"])
            text = text[:min(a, b)] + change["text"] + text[max(a, b):]
        self.docs[params.get("path")] = (params.get("version"), text)

    def closed(self, params):
        self.docs.pop(params.get("path"), None)

    def text(self, path, version):
        doc = self.docs.get(path)
        return doc[1] if doc and doc[0] == version else None


def _offset(text, position):
    start = 0
    for _ in range(position["line"]):
        newline = text.find("\n", start)
        if newline < 0:
            return len(text)
        start = newline + 1
    end = text.find("\n", start)
    return min(start + position["col"], len(text) if end < 0 else end)


def on_suggest(plugin, suggest, cache_size=50):
    """Give inline suggestions from one function (`[process]
    inline_completion` / an `inlineCompletion` provider)."""
    suggester = Suggester(suggest, cache_size)
    documents = _Documents()
    waiting = {}  # request id -> signal
    plugin.result_capabilities["cancelRequest"] = True
    plugin.on("document/didOpen")(documents.opened)
    plugin.on("document/didChange")(documents.changed)
    plugin.on("document/didClose")(documents.closed)

    @plugin.on("$/cancelRequest")
    def cancel(params):
        signal = waiting.get(params.get("id"))
        if signal:
            signal.cancel()

    # Read on the loop thread (in order), answered on a thread of its own.
    @plugin.handle(INLINE_COMPLETION, thread=False, raw=True)
    def provide(msg_id, params):
        followed = documents.text(params.get("path"), params.get("version"))
        signal = waiting[msg_id] = suggester.begin(params)
        other_files = plugin.cap("inlineContext")

        def work():
            answer = None
            try:
                answer = suggester.answer(params, signal, followed, other_files, plugin.log)
            except Exception as err:  # noqa: BLE001 - a malformed request still gets its answer
                plugin.log(f"suggest failed: {err!r}")
            finally:
                waiting.pop(msg_id, None)
                plugin.respond(msg_id, answer)

        spawn(work)

    return suggester
