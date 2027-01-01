"""Calling other plugins' services (Chad 0.8.84): the method names, the
error codes and what an error says. `Plugin.service_request`,
`service_list` and `service_notify` use them; typed clients made by
`chad plugin types --lang python` call `service_request`."""

#: Caller to Chad: call a service (the result is the provider's answer).
SERVICE_REQUEST = "service/request"
#: Caller to Chad: the services you can call.
SERVICE_LIST = "service/list"
#: Both ways: a message outside a call.
SERVICE_NOTIFY = "service/notify"
#: Chad to a provider: a caller's call.
SERVICE_CALL = "service/call"
#: Chad to either side: the other program ended.
SERVICE_ENDED = "service/ended"

#: No plugin you depend on provides the service here (reason in `data["reason"]`).
UNAVAILABLE = -32010
#: Chad gave up on the call (`timeout`, `ended`, `stopped`, `busy`, `tooLarge`).
FAILED = -32011
#: You cancelled the call.
CANCELLED = -32800
#: The params don't match the service's schema (checked in development).
INVALID_PARAMS = -32602


def service_error_reason(err):
    """Why Chad refused or gave up on a `service_request` (`missing`,
    `disabled`, `version`, `crashed`, `timeout`, `busy`...), or None for
    the provider's own errors and for Chads before 0.8.84."""
    if getattr(err, "code", None) not in (UNAVAILABLE, FAILED, INVALID_PARAMS):
        return None
    data = getattr(err, "data", None)
    reason = data.get("reason") if isinstance(data, dict) else None
    return reason if isinstance(reason, str) else None


def is_service_unavailable(err):
    """Whether an error from `service_request` means no provider is there
    (`-32010`): degrade, or tell the user."""
    return getattr(err, "code", None) == UNAVAILABLE
