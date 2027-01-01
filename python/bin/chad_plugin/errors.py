"""Errors a plugin program raises and catches."""


class UserError(Exception):
    """An error whose message is shown to the user (a command's error answer)."""

    def __init__(self, text, code=None):
        super().__init__(text)
        self.code = code


class RequestError(UserError):
    """An error answer to one of our requests to Chad (`code`, `method`,
    and `data` when Chad sent some: a service error's `reason`)."""

    def __init__(self, text, code=None, method=None, data=None):
        super().__init__(text, code)
        self.method = method
        self.data = data


class Cancelled(Exception):
    """The user cancelled (a picker, an input, a notification): stop quietly."""
