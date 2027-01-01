"""Plugin helpers for Chad 0.8.84's editor, renderer, terminal and agent
hooks (the TypeScript and Rust SDKs' `onMotion`, `proposeEdits`,
`onBeforeTool`...). Mixed into `Plugin`; each is a thin wrapper over
`handle` / `on` / `request` / `notify` with the protocol's method name.

Answering handlers run on a worker thread by default (`thread=False`:
on the loop thread, for answers that must come within 100 ms and need
nothing from Chad)."""

from typing import Any, Callable


class HooksMixin:
    """`provide/*`, `edits/*`, `agent*` and `terminal/command*` helpers."""

    # What `Plugin` gives (defined there).
    _listeners: "dict[str, list[Any]]"

    def handle(self, method, thread=True, raw=False) -> "Callable[[Any], Any]":
        raise NotImplementedError

    def request(self, method, params=None, timeout=None) -> Any:
        raise NotImplementedError

    def notify(self, method, params=None) -> None:
        raise NotImplementedError

    # ------------------------------------------------------------ Vim

    def on_motion(self, fn, thread=True):
        """`fn(params) -> MotionAnswer or None` for your program-answered `[[motions]]`
        (`provide/motion`; Chad 0.8.84). Typing waits: answer within 100 ms."""
        self.handle("provide/motion", thread)(fn)
        return fn

    def on_text_object(self, fn, thread=True):
        """`fn(params) -> TextObjectAnswer or None` for your `[[text_objects]]`
        (`provide/textObject`; within 100 ms)."""
        self.handle("provide/textObject", thread)(fn)
        return fn

    def on_operator(self, fn, thread=True):
        """`fn(params) -> OperatorAnswer or None` for your `[[operators]]`
        (`provide/operator`; within 100 ms). None or no edits: nothing changes."""
        self.handle("provide/operator", thread)(fn)
        return fn

    def registers(self, get=None, set=None):
        """`editor/registers`: write `set` ({"a": {"text": ..., "kind": "char"}}, `A`-`Z` append), then read
        `get` (a list of names; all of `a`-`z` without it). Named registers only."""
        params = {}
        if get is not None:
            params["get"] = list(get)
        if set is not None:
            params["set"] = dict(set)
        return self.request("editor/registers", params)

    # ------------------------------------------------------------ renderers and terminal

    def on_render(self, fn, thread=True):
        """`fn(params) -> RenderAnswer or None` for your `[[renderers]]` (`provide/render`,
        within 5 s). None: the plain code block."""
        self.handle("provide/render", thread)(fn)
        return fn

    def on_link(self, fn, thread=True):
        """`fn(params) -> LinkTarget or None` for your `[[renderers]] links` schemes
        (`provide/link`, within 3 s)."""
        self.handle("provide/link", thread)(fn)
        return fn

    def on_terminal_links(self, fn, thread=True):
        """`fn(params) -> [TerminalLink] or None` for `[[terminal_links]] program = true`
        (`provide/terminalLinks`, within 2 s; cached by the line's text)."""
        self.handle("provide/terminalLinks", thread)(fn)
        return fn

    def on_command_started(self, fn):
        """`fn(params)` for `terminal/commandStarted` (needs `subscribe = { terminal = true }`)."""
        self._listeners.setdefault("terminal/commandStarted", []).append(lambda p: fn({**p, "dropped": p.get("dropped") or 0}))
        return fn

    def on_command_finished(self, fn):
        """`fn(params)` for `terminal/commandFinished`: the exit code and how long it ran."""
        self._listeners.setdefault("terminal/commandFinished", []).append(lambda p: fn({**p, "dropped": p.get("dropped") or 0}))
        return fn

    # ------------------------------------------------------------ edit proposals

    def propose_edits(self, proposal):
        """`edits/propose`: a change to an open file for the user to accept or reject
        (needs `edit_proposals = true` in `[program]`). Returns whether it's shown,
        queued, or why not; how it ends comes to `on_proposal_resolved`."""
        return self.request("edits/propose", proposal)

    def withdraw_edits(self, ids=None, group=None, all=False):
        """`edits/withdraw`: your proposals named by `ids`, in `group`, or `all` of them
        vanish, without a result."""
        if all:
            params = {"all": True}
        elif group is not None:
            params = {"group": group}
        else:
            params = {"ids": list(ids or [])}
        self.notify("edits/withdraw", params)

    def on_suggestion_shown(self, fn):
        """`fn(params)` for `edits/didShow`: an inline completion item with an `id` shows
        (`{"id", "path"?, "as"}`; needs `inline.feedback` in `[program]`)."""
        self._listeners.setdefault("edits/didShow", []).append(fn)
        return fn

    def on_proposal_resolved(self, fn):
        """`fn(params)` for `edits/didResolve`: how one of your proposals ended."""
        self._listeners.setdefault("edits/didResolve", []).append(fn)
        return fn

    # ------------------------------------------------------------ agents

    def on_agent_command(self, fn, thread=True):
        """`fn(params) -> {"prompt": ...} | {"handled": True}` for your `program = true`
        `[[agent_commands]]` (`agentCommands/run`). `handled`: done here, nothing is
        sent to the agent."""
        self.handle("agentCommands/run", thread)(fn)
        return fn

    def on_agent_context(self, choices, resolve, thread=True):
        """Your `[[agent_context]]` sources: `choices(params) -> [choice]` answers
        `provide/agentContext` as the user types (at most 50); `resolve(params)` the
        picked one's content (`agentContext/resolve`). Choices may be `ui.row_item`s
        with an `icon`, `chips` and a `group` for the phone's picker, which takes
        200; `preview` in `resolve`'s params: only the user reads it, before
        choosing it (Chad 0.8.106)."""
        self.handle("provide/agentContext", thread)(lambda p: {"items": choices(p) or []})
        self.handle("agentContext/resolve", thread)(resolve)

    def on_before_tool(self, fn, thread=True):
        """`fn(params) -> verdict or None` for `agent/beforeTool` (needs
        `subscribe = { agent_tools = true }` and the `agent-hooks` permission). Answer
        within 2 s, or it counts as `ask`; None is `ask` too."""
        self.handle("agent/beforeTool", thread)(fn)
        return fn

    def on_after_tool(self, fn):
        """`fn(params)` for `agent/afterTool`: a tool step ended (read-only)."""
        self._listeners.setdefault("agent/afterTool", []).append(fn)
        return fn
