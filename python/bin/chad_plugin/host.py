"""Small helpers over Chad's stores: the plugin's key/value state, secrets
and accounts (Chad 0.8.84), and the menu entry shape of `menus/set`. They
are reached as `plugin.project_state`, `plugin.global_state`,
`plugin.secrets` and `plugin.auth`; each call asks Chad and waits (worker
threads only)."""

#: `auth/getSession` refused for now: Chad asks the user (`data["reason"]`).
ACCOUNTS_ERROR = -32014


class StateStore:
    """One scope of `state/get` / `state/set`: a value per key, at most 1 MB
    in all. `plugin.project_state` (this project) and `plugin.global_state`
    (every project)."""

    def __init__(self, plugin, scope):
        self.plugin = plugin
        self.scope = scope

    def get(self, key, default=None):
        """What's stored under `key`, or `default` when there's nothing."""
        value = self.plugin.request("state/get", {"key": key, "scope": self.scope})
        return default if value is None else value

    def set(self, key, value):
        """Keep `value` under `key` (None removes it)."""
        self.plugin.request("state/set", {"key": key, "value": value, "scope": self.scope})

    def delete(self, key):
        """Forget `key` (fine when there's nothing)."""
        self.set(key, None)


class Secrets:
    """Secrets (API keys, tokens) Chad keeps for this plugin in an owner-only
    folder (`plugin.secrets`). Names: 1-64 of `A-Z a-z 0-9 _ . -`; values up to 64 KiB."""

    def __init__(self, plugin):
        self.plugin = plugin

    def get(self, name):
        """The saved value, or None."""
        reply = self.plugin.request("secrets/get", {"name": name})
        return reply.get("value") if isinstance(reply, dict) else None

    def set(self, name, value):
        self.plugin.request("secrets/set", {"name": name, "value": value})

    def delete(self, name):
        """Forget it (fine when there's none)."""
        self.plugin.request("secrets/delete", {"name": name})

    def prompt(self, name, title=None, purpose=None, save=None):
        """Ask the user in a masked field; saved under `name` unless `save=False`. None: cancelled."""
        params = {"name": name}
        if title is not None:
            params["title"] = title
        if purpose is not None:
            params["purpose"] = purpose
        if save is not None:
            params["save"] = save
        reply = self.plugin.request("secrets/prompt", params)
        return reply.get("value") if isinstance(reply, dict) else None


class Auth:
    """Accounts (`plugin.auth`): a token for an account the user signed in to
    in Chad and allowed you (the `accounts:<provider>` permission). Keep
    tokens in memory only and ask again rather than storing them."""

    def __init__(self, plugin):
        self.plugin = plugin

    def get_session(self, provider, scopes=(), mode=None, reason=None, account=None, refresh=None):
        """A session covering `scopes` (`accessToken`, `account`, ...), or None (`mode="silent"`,
        the default: not allowed yet). With `mode="ask"` a request that needs the user raises
        `RequestError` with code -32014 (`accounts_reason(err)`: `needsConsent` / `needsSignIn`)
        while Chad asks. `refresh=True` when the service answered 401."""
        params = {"provider": provider, "scopes": list(scopes)}
        for key, value in (("mode", mode), ("reason", reason), ("account", account), ("refresh", refresh)):
            if value is not None:
                params[key] = value
        return self.plugin.request("auth/getSession", params)

    def get_accounts(self, provider):
        """The accounts of `provider` the user allowed you (never tokens)."""
        return self.plugin.request("auth/getAccounts", {"provider": provider}) or []

    def offer_key(self, provider, key, label=None):
        """Offer the key you kept for a key provider to Chad; True when it took it (delete your copy)."""
        params = {"provider": provider, "key": key}
        if label is not None:
            params["label"] = label
        reply = self.plugin.request("auth/offerKey", params)
        return isinstance(reply, dict) and reply.get("accepted") is True

    def on_did_change_sessions(self, fn):
        """`fn({"provider", "added", "removed", "changed"})` when sessions changed: drop removed
        ids, ask again for changed ones."""
        def normal(params):
            fn({"provider": params.get("provider") or "", "added": params.get("added") or [],
                "removed": params.get("removed") or [], "changed": params.get("changed") or []})
        self.plugin._listeners.setdefault("auth/didChangeSessions", []).append(normal)
        return fn

    # Your own `[[auth_providers]] kind = "program"` provider (Chad 0.8.84).

    def on_sign_in(self, fn):
        """`fn(params) -> tokens` answers `provide/authSignIn` (10 minutes): run the sign-in,
        call `show_sign_in` for what the user must open or enter, and return the tokens
        (`accessToken`, `refreshToken`, `expiresIn`, `account`...). Chad keeps them in its
        vault. Raise `UserError("cancelled")` / `UserError("denied")` to end it. Never log tokens."""
        self.plugin.handle("provide/authSignIn")(fn)
        return fn

    def on_refresh(self, fn):
        """`fn(params) -> tokens` renews a grant with its refresh token within 30 s
        (`provide/authRefresh`); raising marks the account "needs sign-in"."""
        self.plugin.handle("provide/authRefresh")(fn)
        return fn

    def on_sign_out(self, fn):
        """`fn(params)` when the user signed out (`provide/authSignOut`): revoke what you can
        (Chad deleted the tokens already and doesn't wait)."""
        def answer(params):
            fn(params)
        self.plugin.handle("provide/authSignOut")(answer)
        return fn

    def show_sign_in(self, provider, url, code=None, message=None):
        """During `on_sign_in` for your `provider`: Chad's sign-in card shows `url` (https),
        `code` large and `message` (one line) quoted."""
        params = {"provider": provider, "url": url}
        for key, value in (("code", code), ("message", message)):
            if value is not None:
                params[key] = value
        self.plugin.request("auth/showSignIn", params)


def accounts_reason(error):
    """Why `auth.get_session` was refused (`needsConsent` / `needsSignIn`), or None for another error."""
    if getattr(error, "code", None) != ACCOUNTS_ERROR:
        return None
    data = getattr(error, "data", None)
    reason = data.get("reason") if isinstance(data, dict) else None
    return reason if isinstance(reason, str) else None


def menu_entry(title=None, command=None, id=None, args=None, checked=None, enabled=None, group=None,
               keys=None, danger=None, separator=None, submenu=None, ui=None):
    """One entry of a `menus/set` section (fields left None are left out).
    `command`: one of your command ids; `submenu`: one level of entries;
    `ui`: a UI kit tree drawn as the row; `separator=True` for a line."""
    entry = {"id": id, "title": title, "command": command, "args": args, "checked": checked, "enabled": enabled,
             "group": group, "keys": keys, "danger": danger, "separator": separator, "submenu": submenu, "ui": ui}
    return {k: v for k, v in entry.items() if v is not None}
