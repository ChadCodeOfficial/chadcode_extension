"""Patch ops (`panel/patch`): what Chad does with them (`apply_ops`), and
how they are found from two trees (`diff_nodes`). As `ui/patch.rs` in the
Rust SDK; `sdk/fixtures/ui-cases.json` and `ui-diffs.json` hold them
together."""

import copy
import json
from typing import Any

from .ui_check import children_of, is_node, slot_nodes, slots

_FIXED = ("type", "id", "children")
_MISSING = object()


def same(a, b):
    """The same JSON (True isn't 1, as `==` has it)."""
    if a is b:
        return True
    if isinstance(a, dict):
        return isinstance(b, dict) and len(a) == len(b) and all(same(v, b.get(k, _MISSING)) for k, v in a.items())
    if isinstance(a, (list, tuple)):
        return isinstance(b, (list, tuple)) and len(a) == len(b) and all(map(same, a, b))
    return type(a) is type(b) and a == b


def _id(n):
    node_id = n.get("id")
    return node_id if isinstance(node_id, str) else None


class _Spot:
    """Where a node is: a child of `parent`, or in its prop `slot` (at `at` of a list)."""

    def __init__(self, node, parent=None, slot=None, at=None):
        self.node, self.parent, self.slot, self.at = node, parent, slot, at


def _index(root):
    """Each id's place, and the ids used more than once (their first place is kept)."""
    spots, twice = {}, set()

    def walk(spot):
        node_id = _id(spot.node)
        if node_id is not None:
            if node_id in spots:
                twice.add(node_id)
            else:
                spots[node_id] = spot
        for prop, at, held in slot_nodes(spot.node):
            walk(_Spot(held, spot.node, prop, at))
        for c in children_of(spot.node):
            if is_node(c):
                walk(_Spot(c, spot.node))

    walk(_Spot(root))
    return spots, twice


def _contains(n, target):
    return n is target or any(_contains(held, target) for _, _, held in slot_nodes(n)) or any(
        is_node(c) and _contains(c, target) for c in children_of(n))


def _child_list(n):
    kids = n.setdefault("children", [])
    if not isinstance(kids, list):
        raise ValueError("`children` isn't a list")  # noqa: TRY004 - an op that can't be applied
    return kids


def _place_of(kids, n):
    return next(i for i, c in enumerate(kids) if c is n)


def apply_ops(root, ops):
    """Apply `ops` in order to `root`, in place, by Chad's rules. ValueError on an op it can't
    apply (`root` may then be half changed): one that names a node that isn't there, or that
    would leave an id used twice."""
    spots, twice = _index(root)
    for i, op in enumerate(ops):
        kind = op.get("op")
        where = f"op {i} ({kind})"

        def find(node_id, spots=spots, where=where):
            if node_id not in spots:
                raise ValueError(f"{where}: no node {json.dumps(node_id)}")
            return spots[node_id]

        def new_node(where=where, op=op):
            if not is_node(op.get("node")):
                raise ValueError(f"{where}: `node` must be an object")
            return copy.deepcopy(op["node"])

        def put(kids, n, where=where, op=op):
            at = op.get("at")
            if not isinstance(at, int) or not 0 <= at <= len(kids):
                raise ValueError(f"{where}: `at` {at} is past the {len(kids)} children of {json.dumps(op['parent'])}")
            kids.insert(at, n)

        def take(spot, verb, where=where, op=op):
            """Out of its parent's children (one held by a prop goes with that)."""
            if spot.parent is None:
                raise ValueError(f"{where}: the root can't {verb}")
            if spot.slot is not None:
                raise ValueError(f"{where}: {json.dumps(op['id'])} is held by `{spot.slot}` (replace it, or set `{spot.slot}`)")
            kids = _child_list(spot.parent)
            del kids[_place_of(kids, spot.node)]

        structural = True
        if kind == "set":
            n = find(op["id"]).node
            props = op.get("props") or {}
            for key, value in props.items():
                if key in _FIXED:
                    raise ValueError(f"{where}: `{key}` can't be set (use replace, insert, remove or move)")
                if value is None:
                    n.pop(key, None)
                else:
                    n[key] = copy.deepcopy(value)
            structural = any(s["prop"] in props for s in slots(n.get("type")))
        elif kind == "replace":
            n, spot = new_node(), find(op["id"])
            if spot.parent is None:
                root.clear()
                root.update(n)
            elif spot.slot is None:
                spot.parent["children"][_place_of(spot.parent["children"], spot.node)] = n
            elif spot.at is None:
                spot.parent[spot.slot] = n
            else:
                spot.parent[spot.slot][spot.at] = n
        elif kind == "insert":
            put(_child_list(find(op["parent"]).node), new_node())
        elif kind == "remove":
            take(find(op["id"]), "be removed")
        elif kind == "move":
            spot, to = find(op["id"]), find(op["parent"])
            if _contains(spot.node, to.node):
                raise ValueError(f"{where}: {json.dumps(op['id'])} can't move into itself")
            take(spot, "move")
            put(_child_list(to.node), spot.node)
        else:
            raise ValueError(f"{where}: no such op")
        if structural:
            now, now_twice = _index(root)
            new = sorted(now_twice - twice)
            if new:
                raise ValueError(f"{where}: two nodes would have the id {json.dumps(new[0])}")
            spots, twice = now, now_twice


def diff_nodes(old, new) -> Any:
    """The ops that turn `old` into `new`, or None when only a whole render can (the root
    itself changed, a node without an `id` did, an id is used twice, or a node moved in or out
    of a prop such as `control`)."""
    was, now = _homes(old), _homes(new)
    if was is None or now is None:
        return None
    # An id in a prop is changed with the prop's owner, so it can't also be
    # met on its own somewhere else.
    if any(node_id in now and now[node_id] != home for node_id, home in was.items()):
        return None
    diff = _Diff()
    return diff.ops if diff.node(diff.add(old, None), new) else None


def _homes(root):
    """Each id: None for a child, addressed on its own; for one held by a prop, the node that
    is changed with it (the prop's owner, or what that is in when it has no `id`). None when an
    id is used twice."""
    out = {}

    def walk(n, near, home):
        node_id = _id(n)
        if node_id is not None:
            if node_id in out:
                return False
            out[node_id] = home
            near = node_id
        return all(walk(held, near, near if home is None else home) for _, _, held in slot_nodes(n)) and all(
            walk(c, near, home) for c in children_of(n))

    return out if walk(root, "", None) else None


class _Sim:
    """A node of the old tree as it stands after the ops so far. `old` None: a new node, which
    holds its place and isn't looked at again."""

    def __init__(self, old, parent):
        self.old: Any = old
        self.parent: Any = parent
        self.kids: Any = []


class _Diff:
    """The new tree is walked in order while the old one is changed along, so each op is
    written for the tree Chad has at that moment: a node still somewhere else is moved, not
    made twice. False: the node must be replaced whole, by its parent."""

    def __init__(self):
        self.ops = []
        self.at = {}  # id -> where it is now (gone ones aren't here)

    def add(self, old, parent):
        me = _Sim(old, parent)
        if _id(old) is not None:
            self.at[_id(old)] = me
        me.kids = [self.add(c, me) for c in children_of(old)]
        return me

    def kill(self, n):
        """`n` and what's under it are gone."""
        if n.old is not None:
            self.at.pop(_id(n.old), None)
        for k in n.kids:
            self.kill(k)
        n.kids = []

    def detach(self, n):
        if n.parent is not None:
            n.parent.kids = [k for k in n.parent.kids if k is not n]
        n.parent = None

    def drop(self, node_id, n):
        self.ops.append({"op": "remove", "id": node_id})
        self.detach(n)
        self.kill(n)

    def clear(self, new):
        """`new` is about to be written whole: what it holds goes from where it still is."""
        n = self.at.get(_id(new)) if _id(new) is not None else None
        if n is not None:
            self.drop(_id(new), n)
        for c in children_of(new):
            self.clear(c)

    def replace(self, n, new):
        self.kill(n)
        for c in children_of(new):
            self.clear(c)
        self.ops.append({"op": "replace", "id": new["id"], "node": copy.deepcopy(new)})

    def node(self, n, new):
        """`n` -> `new`, which have the same id (or none)."""
        old = n.old
        if same(old, new):
            return True
        if old.get("type") != new.get("type"):
            return False
        props = {k: copy.deepcopy(v) for k, v in new.items() if k != "children" and not same(old.get(k, _MISSING), v)}
        props.update((k, None) for k in old if k != "children" and k not in new)
        if props:
            if _id(new) is None or any(k in _FIXED for k in props):
                return False
            self.ops.append({"op": "set", "id": new["id"], "props": props})
        return self.children(n, new)

    def children(self, n, new):
        was, want, parent = children_of(n.old), children_of(new), _id(new)
        if same(was, want):
            return True
        if parent is None:
            # Without an id the parent can't be addressed: only changes inside
            # children that have ids, in the same shape.
            if len(n.kids) != len(want) or any(
                    _id(k.old) != _id(c) or k.old.get("type") != c.get("type") for k, c in zip(n.kids, want)):
                return False
            for k, c in zip(list(n.kids), want):
                if not self.node(k, c):
                    if _id(c) is None:
                        return False
                    self.replace(k, c)
            return True
        # Children without an id are matched by their order among the others
        # without one, and can't move or go.
        if [c.get("type") for c in was if _id(c) is None] != [c.get("type") for c in want if _id(c) is None]:
            return False
        wanted = {_id(c) for c in want}
        for k in list(n.kids):
            node_id = _id(k.old) if k.old is not None else None
            if node_id is not None and node_id not in wanted:
                self.drop(node_id, k)
        for at, c in enumerate(want):
            node_id = _id(c)
            if node_id is None:
                # The next id-less one must already be here.
                here = n.kids[at] if at < len(n.kids) else None
                if here is None or here.old is None or _id(here.old) is not None or not self.node(here, c):
                    return False
                continue
            k = self.at.get(node_id)
            if k is None:
                for inner in children_of(c):
                    self.clear(inner)
                self.ops.append({"op": "insert", "parent": parent, "at": at, "node": copy.deepcopy(c)})
                n.kids.insert(at, _Sim(None, n))
                continue
            if at >= len(n.kids) or n.kids[at] is not k:
                self.ops.append({"op": "move", "id": node_id, "parent": parent, "at": at})
                self.detach(k)
                k.parent = n
                n.kids.insert(at, k)
            if not self.node(k, c):
                self.replace(k, c)
        return True
