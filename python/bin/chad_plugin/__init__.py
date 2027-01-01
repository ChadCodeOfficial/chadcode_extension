"""Chad plugin SDK for Python programs (standard library only, Python 3.8+).

    from chad_plugin import Plugin, UserError

    plugin = Plugin("hello", "0.1.0", channel="Hello")

    @plugin.command("hello.say")
    def say(context, args):
        plugin.message("Hello from " + plugin.project_root(context))

    plugin.run()

See README.md for each helper. Vendored into plugins as bin/chad_plugin/:
re-copy with chad-code's scripts/vendor-python-sdk.sh, don't edit the copy.
"""

from .charts import CHART_BOX, bar_chart, line_chart
from .colors import (
    BUSY,
    COLORS_DOCUMENT,
    COLORS_PALETTE,
    COLORS_PRESENTATIONS,
    PICK_COLOR,
    color_to_hex,
    hex_to_color,
)
from .errors import Cancelled, RequestError, UserError
from .host import ACCOUNTS_ERROR, Auth, Secrets, StateStore, accounts_reason, menu_entry
from .language import definition, document_symbols, file_uri, import_fixes, references
from .plugin import Plugin, Progress, spawn
from .rpc import INVALID, Connection, read_message
from .services import (
    SERVICE_CALL,
    SERVICE_ENDED,
    SERVICE_LIST,
    SERVICE_NOTIFY,
    SERVICE_REQUEST,
    is_service_unavailable,
    service_error_reason,
)
from .shell import (
    EXE,
    IS_WINDOWS,
    crt_quote,
    display,
    find_up,
    is_inside,
    own_group,
    quote,
    run_quiet,
    split_words,
    stop_process,
    strip_ansi,
    which,
)
from .suggest import (
    RateLimited,
    Signal,
    SuggestContext,
    Suggester,
    on_suggest,
    suggestion_item,
)
from .ui import (
    LATER,
    Panel,
    PanelError,
    ServedPanel,
    ServedPanels,
    apply_ops,
    check_tree,
    diff_nodes,
    draw,
    node,
    ui,
)

__version__ = "0.1.0"

__all__ = [
    "ACCOUNTS_ERROR",
    "BUSY",
    "CHART_BOX",
    "COLORS_DOCUMENT",
    "COLORS_PALETTE",
    "COLORS_PRESENTATIONS",
    "EXE",
    "INVALID",
    "IS_WINDOWS",
    "LATER",
    "PICK_COLOR",
    "SERVICE_CALL",
    "SERVICE_ENDED",
    "SERVICE_LIST",
    "SERVICE_NOTIFY",
    "SERVICE_REQUEST",
    "Auth",
    "Cancelled",
    "Connection",
    "Panel",
    "PanelError",
    "Plugin",
    "Progress",
    "RateLimited",
    "RequestError",
    "Secrets",
    "ServedPanel",
    "ServedPanels",
    "Signal",
    "StateStore",
    "SuggestContext",
    "Suggester",
    "UserError",
    "accounts_reason",
    "apply_ops",
    "bar_chart",
    "check_tree",
    "color_to_hex",
    "crt_quote",
    "definition",
    "diff_nodes",
    "display",
    "document_symbols",
    "draw",
    "file_uri",
    "find_up",
    "hex_to_color",
    "import_fixes",
    "is_inside",
    "is_service_unavailable",
    "line_chart",
    "menu_entry",
    "node",
    "on_suggest",
    "own_group",
    "quote",
    "read_message",
    "references",
    "run_quiet",
    "service_error_reason",
    "spawn",
    "split_words",
    "stop_process",
    "strip_ansi",
    "suggestion_item",
    "ui",
    "which",
]
