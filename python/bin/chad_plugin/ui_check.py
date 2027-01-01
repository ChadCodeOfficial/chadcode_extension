"""What Chad refuses in a tree, and which props hold nodes: the limits and
the catalogue of components (`ui_rules.py`), used by the diff, the patches
and the fake host. As `ui/rules.rs` in the Rust SDK."""

import json

from .ui_rules import RULES

LIMITS = RULES["limits"]
UI_LIMITS = {**LIMITS, "page": 500, "rows": 100_000}

#: The kinds of event Chad waits for an answer to (an event's `ack`).
ACK_KINDS = tuple(RULES["ackKinds"])

_COMPONENTS = RULES["components"]
_COMMON = frozenset(RULES["common"])


def is_node(value):
    return isinstance(value, dict)


def text_of(value):
    """`value` as the JSON Chad reads."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def byte_size(value):
    return len((value if isinstance(value, str) else text_of(value)).encode("utf-8", "surrogatepass"))


def keyed(place):
    """Several instances with different `key`s can be open in `place`; the others have one
    slot, so `key` is ignored there."""
    return place in RULES["keyedPlaces"]


def _component(kind):
    return _COMPONENTS.get(kind) if isinstance(kind, str) else None


def slots(kind):
    """The props of a `kind` that hold nodes besides `children` (a `field`'s `control`, a
    `toolbar`'s `items`)."""
    return (_component(kind) or {}).get("slots") or ()


def slot_nodes(n):
    """The nodes in `n`'s own props: (prop, place in its list or None, node). (An `item`'s
    `buttons` may be given in a row's shape: those aren't nodes.)"""
    out = []
    for slot in slots(n.get("type")):
        held = n.get(slot["prop"])
        if slot["many"]:
            if isinstance(held, (list, tuple)):
                out.extend((slot["prop"], i, h) for i, h in enumerate(held)
                           if is_node(h) and (slot["prop"] != "buttons" or h.get("type")))
        elif is_node(held):
            out.append((slot["prop"], None, held))
    return out


def children_of(n):
    kids = n.get("children")
    return kids if isinstance(kids, (list, tuple)) else ()


def inside(n):
    """Every node directly inside `n`: those in its props, then its children."""
    return [held for _, _, held in slot_nodes(n)] + [c for c in children_of(n) if is_node(c)]


def find_node(n, node_id):
    """Node `node_id` in tree `n` (None: not there)."""
    if n is None or n.get("id") == node_id:
        return n
    for c in inside(n):
        got = find_node(c, node_id)
        if got is not None:
            return got
    return None


class Refused(Exception):
    """Why Chad refused an update (`panel/refused`'s `reason`, `limit`, `got`, `message`)."""

    def __init__(self, reason, message, limit=None, got=None):
        super().__init__(message)
        self.reason = reason
        self.message = message
        self.limit = limit
        self.got = got


def unreadable(why):
    return Refused("unreadable", f"a message Chad can't read: {why}")


def too_big(size):
    limit = LIMITS["messageBytes"]
    return Refused("tooBig", f"a message of {size // 1024} KB, the limit is {limit // 1024} KB", limit, size)


def _rows(n):
    """How many rows a list, table or tree gives (nested ones too): each counts as a node."""
    def count(row):
        return 1 + (sum(count(c) for c in row["children"])
                    if is_node(row) and isinstance(row.get("children"), (list, tuple)) else 0)
    return sum(count(r) for key in ("items", "rows") if isinstance(n.get(key), (list, tuple)) for r in n[key])


def _measure(root):
    """Count nodes and depth first: a refusal says the real numbers."""
    nodes, stack = 0, [(root, 1)]
    while stack:
        n, depth = stack.pop()
        if depth > LIMITS["depth"]:
            raise Refused("depth", f"nested deeper than {LIMITS['depth']} levels", LIMITS["depth"])
        nodes += 1
        stack.extend((c, depth + 1) for c in inside(n))
        if is_node(n.get("fallback")):
            stack.append((n["fallback"], depth))
        if n.get("type") in ("list", "table", "tree", "details", "breadcrumbs"):
            nodes += _rows(n)
        elif n.get("type") == "canvas":
            _canvas_limits(n)
    if nodes > LIMITS["nodes"]:
        raise Refused("nodes", f"{nodes:,} components, the limit is {LIMITS['nodes']:,}", LIMITS["nodes"], nodes)


def _canvas_limits(n):
    name = f"canvas “{n['id']}”" if isinstance(n.get("id"), str) else "a canvas"
    all_commands = n.get("commands")
    commands, images = 0, 0
    stack = [(c, 1) for c in all_commands] if isinstance(all_commands, (list, tuple)) else []
    while stack:
        c, depth = stack.pop()
        commands += 1
        if not is_node(c):
            continue
        images += "image" in c
        if isinstance(c.get("group"), (list, tuple)) and depth <= LIMITS["groupDepth"]:
            stack.extend((k, depth + 1) for k in c["group"])
    for what, got, limit in (("commands", commands, LIMITS["canvasCommands"]), ("images", images, LIMITS["canvasImages"])):
        if got > limit:
            raise Refused("canvas", f"{name} has {got:,} {what}, the limit is {limit:,}", limit, got)
    size, limit = byte_size(all_commands) if all_commands is not None else 0, LIMITS["canvasBytes"]
    if size > limit:
        raise Refused("canvas", f"{name} has {size // 1024} KB of commands, the limit is {limit // 1024} KB", limit, size)


def check_tree(tree, place="tab"):
    """What Chad does with `tree` in `place`: refused whole (raises `Refused`), or drawn with
    the problems returned (a repeated id, an unknown component or prop, a component not drawn
    there)."""
    if not is_node(tree) or not isinstance(tree.get("type"), str):
        raise Refused("unreadable", "the tree isn't a node (an object with a `type`)")
    _measure(tree)
    ids, out = set(), []

    def go(n, root):
        if not is_node(n):
            out.append("a child that isn't a node (an object)")
            return
        kind = n.get("type")
        spec = _component(kind)
        if spec is None:
            # One newer than this SDK may have what to draw instead.
            if is_node(n.get("fallback")):
                go(n["fallback"], root)
                return
            out.append(f"unknown component `{kind}`" if isinstance(kind, str) else "a node without `type`")
            return
        node_id = n.get("id")
        if isinstance(node_id, str):
            if node_id in ids:
                out.append(f"two nodes have the id {json.dumps(node_id)}")
                return
            ids.add(node_id)
        if place in spec.get("notIn", ()) or (kind == "page" and not root):
            out.append(f"`{kind}` isn't available in a {place} panel")
            return
        control = any(s["prop"] == "control" for s in spec.get("slots", ()))
        for key, value in n.items():
            limit = LIMITS["markdown"] if (kind, key) == ("markdown", "text") else LIMITS["text"]
            if isinstance(value, str) and byte_size(value) > limit:
                size = byte_size(value)
                raise Refused("text", f"`{kind}` `{key}` is {size // 1024} KB, the limit is {limit // 1024} KB", limit, size)
            if key not in spec["props"] and key not in _COMMON:
                out.append(f"`{kind}` has no prop `{key}`")
            elif key == "children" and not spec["children"] and not control:
                out.append(f"`{kind}` takes no children")
        own = [held for _, _, held in slot_nodes(n)]
        if kind == "toolbar":
            out.extend(f"a `toolbar` can't hold a `{o.get('type')}`" for o in own if o.get("type") not in RULES["toolbarItems"])
        # A `control`'s `children` are only its other spelling.
        kids = children_of(n)[:0 if own else 1] if control else children_of(n) if spec["children"] else ()
        for c in [*own, *kids]:
            go(c, False)

    go(tree, True)
    return out
