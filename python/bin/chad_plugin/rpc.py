"""JSON-RPC 2.0 over a byte stream with Content-Length framing (LSP style).

Hardened reader: header names in any case, extra headers, bodies split
across writes or several in one, multi-byte UTF-8, and bodies that aren't
JSON objects (skipped, never fatal). Writes are serialized by a lock, so
any thread may send.
"""

import json
import sys
import threading

from .errors import RequestError

INVALID = {}  # a body that isn't a JSON object: skipped by the caller


def read_message(stream):
    """The next message from `stream` (binary): a dict, INVALID for a body
    that isn't one, or None at end of input (or a body cut short)."""
    length = None
    while True:
        line = stream.readline()
        if not line:
            return None
        line = line.strip()
        if not line:
            if length is not None:
                break
            continue
        name, _, value = line.decode("ascii", "replace").partition(":")
        if name.strip().lower() == "content-length":
            try:
                length = int(value.strip())
            except ValueError:
                length = None
            if length is not None and length < 0:
                length = None
    body = stream.read(length)
    if len(body) != length:
        return None
    try:
        message = json.loads(body.decode("utf-8"))
    except ValueError as err:
        print(f"bad message: {err}", file=sys.stderr, flush=True)
        return INVALID
    return message if isinstance(message, dict) else INVALID


def encode(message):
    body = json.dumps(message).encode("utf-8")
    return b"Content-Length: %d\r\n\r\n" % len(body) + body


class Connection:
    """Both directions of one JSON-RPC stream. `request` blocks the calling
    thread (never call it on the reading thread) until the answer comes,
    `timeout` passes, or the connection ends."""

    def __init__(self, stdin=None, stdout=None):
        self.stdin = stdin if stdin is not None else sys.stdin.buffer
        self.stdout = stdout if stdout is not None else sys.stdout.buffer
        self.write_lock = threading.Lock()
        self.pending = {}
        self.pending_lock = threading.Lock()
        self.next_id = 0
        self.closed = False

    def read(self):
        return read_message(self.stdin)

    def send(self, message):
        data = encode(message)
        with self.write_lock:
            try:
                self.stdout.write(data)
                self.stdout.flush()
            except (BrokenPipeError, OSError, ValueError):
                self.closed = True

    def notify(self, method, params=None):
        self.send({"jsonrpc": "2.0", "method": method, "params": params if params is not None else {}})

    def respond(self, msg_id, result):
        self.send({"jsonrpc": "2.0", "id": msg_id, "result": result})

    def respond_error(self, msg_id, code, message):
        self.send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}})

    def start_request(self, method, params):
        """Send a request without waiting; pass the slot to `wait`."""
        with self.pending_lock:
            self.next_id += 1
            msg_id = self.next_id
            slot = self.pending[msg_id] = {"done": threading.Event(), "reply": None, "method": method, "id": msg_id}
        self.send({"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params if params is not None else {}})
        return slot

    def wait(self, slot, timeout=None):
        """The result of a started request; RequestError on an error answer,
        a timeout (code -32001) or the connection ending."""
        if not slot["done"].wait(timeout):
            with self.pending_lock:
                self.pending.pop(slot["id"], None)
            raise RequestError(f"{slot['method']}: no answer in {timeout:g} s", -32001, slot["method"])
        reply = slot["reply"] or {"error": {"message": "Chad went away"}}
        if "error" in reply:
            error = reply["error"] if isinstance(reply["error"], dict) else {}
            raise RequestError(str(error.get("message") or f"{slot['method']} failed"), error.get("code"),
                               slot["method"], error.get("data"))
        return reply.get("result")

    def request(self, method, params=None, timeout=None):
        return self.wait(self.start_request(method, params), timeout)

    def on_response(self, message):
        """Hand an answer to the request waiting for it (unknown ids: ignored)."""
        msg_id = message.get("id")
        if not isinstance(msg_id, int) or isinstance(msg_id, bool):
            return
        with self.pending_lock:
            slot = self.pending.pop(msg_id, None)
        if slot:
            slot["reply"] = message
            slot["done"].set()

    def cancel_all(self):
        """The connection ended: every waiting request fails."""
        self.closed = True
        with self.pending_lock:
            slots = list(self.pending.values())
            self.pending.clear()
        for slot in slots:
            slot["done"].set()
