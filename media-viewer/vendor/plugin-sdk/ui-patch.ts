// Patch ops (`panel/patch`): what Chad does with them (`applyOps`), and how
// they are found from two trees (`diff`). As `ui/patch.rs` in the Rust SDK;
// `sdk/fixtures/ui-cases.json` and `ui-diffs.json` hold them together.

import { childrenOf, isNode, slotNodes, slots } from './ui-rules.ts';
import type { UiNode, UiOp } from './ui.ts';

export const clone = <T>(v: T): T => structuredClone(v);

/** The same JSON (key order doesn't count; `undefined` is absent). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return Object.keys(x).every((k) => same(x[k], y[k])) && Object.keys(y).every((k) => y[k] === undefined || x[k] !== undefined);
}

const FIXED = ['type', 'id', 'children'];
const idOf = (n: UiNode): string | undefined => (typeof n.id === 'string' ? n.id : undefined);

/** Where a node is: a child of `parent`, or in its prop. */
interface Spot {
  node: UiNode;
  parent?: UiNode;
  slot?: { prop: string; at?: number };
}

interface Index {
  at: Map<string, Spot>;
  /** Ids used more than once (the first place is kept). */
  twice: Set<string>;
}

function index(root: UiNode): Index {
  const out: Index = { at: new Map(), twice: new Set() };
  const walk = (s: Spot) => {
    const id = idOf(s.node);
    if (id !== undefined) {
      if (out.at.has(id)) out.twice.add(id);
      else out.at.set(id, s);
    }
    for (const { prop, at, node } of slotNodes(s.node)) walk({ node, parent: s.node, slot: { prop, at } });
    for (const c of childrenOf(s.node)) if (isNode(c)) walk({ node: c, parent: s.node });
  };
  walk({ node: root });
  return out;
}

const contains = (n: UiNode, target: UiNode): boolean => n === target || slotNodes(n).some((s) => contains(s.node, target)) || childrenOf(n).some((c) => isNode(c) && contains(c, target));

function childList(n: UiNode): UiNode[] {
  if (n.children !== undefined && !Array.isArray(n.children)) throw new Error("`children` isn't a list");
  return (n.children ??= []);
}

/**
 * Apply `ops` in order to `root`, in place, by Chad's rules. Throws on an op
 * it can't apply (`root` may then be half changed): one that names a node
 * that isn't there, or that would leave an id used twice.
 */
export function applyOps(root: UiNode, ops: UiOp[]): void {
  let ix = index(root);
  ops.forEach((op, i) => {
    const fail = (why: string): never => {
      throw new Error(`op ${i} (${op.op}): ${why}`);
    };
    const find = (id: string): Spot => ix.at.get(id) ?? fail(`no node ${JSON.stringify(id)}`);
    const node = (n: unknown): UiNode => (isNode(n) ? clone(n) : fail('`node` must be an object'));
    const put = (list: UiNode[], at: number, n: UiNode, parent: string) => {
      if (!(Number.isInteger(at) && at >= 0 && at <= list.length)) fail(`\`at\` ${at} is past the ${list.length} children of ${JSON.stringify(parent)}`);
      list.splice(at, 0, n);
    };
    // Out of its parent's children (one held by a prop goes with that).
    const take = (id: string, { node: n, parent, slot }: Spot, verb: string) => {
      if (!parent) return fail(`the root can't ${verb}`);
      if (slot) return fail(`${JSON.stringify(id)} is held by \`${slot.prop}\` (replace it, or set \`${slot.prop}\`)`);
      const list = childList(parent);
      list.splice(list.indexOf(n), 1);
    };
    let structural = true;
    switch (op.op) {
      case 'set': {
        const { node: n } = find(op.id);
        for (const [k, v] of Object.entries(op.props ?? {})) {
          if (FIXED.includes(k)) fail(`\`${k}\` can't be set (use replace, insert, remove or move)`);
          if (v === null) delete n[k];
          else n[k] = clone(v);
        }
        structural = slots(n.type).some((s) => Object.hasOwn(op.props ?? {}, s.prop));
        break;
      }
      case 'replace': {
        const next = node(op.node);
        const { node: n, parent, slot } = find(op.id);
        if (!parent) {
          for (const k of Object.keys(root)) delete root[k];
          Object.assign(root, next);
        } else if (slot) {
          if (slot.at === undefined) parent[slot.prop] = next;
          else (parent[slot.prop] as UiNode[])[slot.at] = next;
        } else {
          parent.children![parent.children!.indexOf(n)] = next;
        }
        break;
      }
      case 'insert':
        put(childList(find(op.parent).node), op.at, node(op.node), op.parent);
        break;
      case 'remove':
        take(op.id, find(op.id), 'be removed');
        break;
      case 'move': {
        const [from, to] = [find(op.id), find(op.parent)];
        if (contains(from.node, to.node)) fail(`${JSON.stringify(op.id)} can't move into itself`);
        take(op.id, from, 'move');
        put(childList(to.node), op.at, from.node, op.parent);
        break;
      }
      default:
        fail('no such op');
    }
    if (structural) {
      const now = index(root);
      const id = [...now.twice].filter((x) => !ix.twice.has(x)).sort()[0];
      if (id !== undefined) fail(`two nodes would have the id ${JSON.stringify(id)}`);
      ix = now;
    }
  });
}

/**
 * The ops that turn `old` into `next`, or `undefined` when only a whole
 * render can (the root itself changed, a node without an `id` did, an id is
 * used twice, or a node moved in or out of a prop such as `control`).
 */
export function diff(old: UiNode, next: UiNode): UiOp[] | undefined {
  const [was, now] = [homes(old), homes(next)];
  if (!was || !now) return undefined;
  // An id in a prop is changed with the prop's owner, so it can't also be
  // met on its own somewhere else.
  for (const [id, h] of was) if (now.has(id) && now.get(id) !== h) return undefined;
  const d = new Diff();
  return d.node(d.add(old), next) ? d.ops : undefined;
}

/**
 * Each id in `v`: `undefined` for a child, addressed on its own; for one
 * held by a prop, the node that is changed with it (the prop's owner, or
 * what that is in when it has no `id`). Nothing when an id is used twice.
 */
function homes(v: UiNode): Map<string, string | undefined> | undefined {
  const out = new Map<string, string | undefined>();
  const walk = (n: UiNode, near: string, home: string | undefined): boolean => {
    const me = idOf(n);
    if (me !== undefined) {
      if (out.has(me)) return false;
      out.set(me, home);
      near = me;
    }
    return slotNodes(n).every((s) => walk(s.node, near, home ?? near)) && childrenOf(n).every((c) => walk(c, near, home));
  };
  return walk(v, '', undefined) ? out : undefined;
}

/** A node of the old tree as it stands after the ops so far. */
interface Sim {
  /** Nothing: a new node, which holds its place and isn't looked at again. */
  old?: UiNode;
  kids: Sim[];
  parent?: Sim;
}

/**
 * The new tree is walked in order while the old one is changed along, so
 * each op is written for the tree Chad has at that moment: a node still
 * somewhere else is moved, not made twice. `false`: the node must be
 * replaced whole, by its parent.
 */
class Diff {
  readonly ops: UiOp[] = [];
  /** Where each id is now (gone ones aren't here). */
  readonly #at = new Map<string, Sim>();

  add(old: UiNode, parent?: Sim): Sim {
    const me: Sim = { old, kids: [], parent };
    const id = idOf(old);
    if (id !== undefined) this.#at.set(id, me);
    me.kids = childrenOf(old).map((c) => this.add(c, me));
    return me;
  }

  /** `n` and what's under it are gone. */
  #kill(n: Sim): void {
    const id = n.old && idOf(n.old);
    if (id !== undefined) this.#at.delete(id);
    for (const k of n.kids.splice(0)) this.#kill(k);
  }

  #detach(n: Sim): void {
    const list = n.parent?.kids;
    if (list) list.splice(list.indexOf(n), 1);
    n.parent = undefined;
  }

  #drop(id: string, n: Sim): void {
    this.ops.push({ op: 'remove', id });
    this.#detach(n);
    this.#kill(n);
  }

  /** `next` is about to be written whole: what it holds goes from where it still is. */
  #clear(next: UiNode): void {
    const id = idOf(next);
    const n = id === undefined ? undefined : this.#at.get(id);
    if (n) this.#drop(id!, n);
    for (const c of childrenOf(next)) this.#clear(c);
  }

  #replace(n: Sim, next: UiNode): void {
    this.#kill(n);
    for (const c of childrenOf(next)) this.#clear(c);
    this.ops.push({ op: 'replace', id: next.id!, node: clone(next) });
  }

  /** `n` → `next`, which have the same id (or none). */
  node(n: Sim, next: UiNode): boolean {
    const old = n.old!;
    if (same(old, next)) return true;
    if (old.type !== next.type) return false;
    const props: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (k !== 'children' && !same(old[k], next[k])) props[k] = next[k] === undefined ? null : clone(next[k]);
    }
    const changed = Object.keys(props);
    if (changed.length > 0) {
      if (idOf(next) === undefined || changed.some((k) => FIXED.includes(k))) return false;
      this.ops.push({ op: 'set', id: next.id!, props });
    }
    return this.#children(n, next);
  }

  #children(n: Sim, next: UiNode): boolean {
    const [was, want] = [childrenOf(n.old!), childrenOf(next)];
    if (same(was, want)) return true;
    const parent = idOf(next);
    if (parent === undefined) {
      // Without an id the parent can't be addressed: only changes inside
      // children that have ids, in the same shape.
      const now = [...n.kids];
      if (now.length !== want.length || !now.every((o, i) => idOf(o.old!) === idOf(want[i]!) && o.old!.type === want[i]!.type)) return false;
      for (const [i, o] of now.entries()) {
        if (this.node(o, want[i]!)) continue;
        if (idOf(want[i]!) === undefined) return false;
        this.#replace(o, want[i]!);
      }
      return true;
    }
    // Children without an id are matched by their order among the others
    // without one, and can't move or go.
    const anon = (list: UiNode[]) => list.filter((c) => idOf(c) === undefined).map((c) => c.type);
    if (!same(anon(was), anon(want))) return false;
    const wanted = new Set(want.map(idOf));
    for (const k of [...n.kids]) {
      const id = k.old && idOf(k.old);
      if (id !== undefined && !wanted.has(id)) this.#drop(id, k);
    }
    for (const [at, c] of want.entries()) {
      const id = idOf(c);
      if (id === undefined) {
        // The next id-less one must already be here.
        const here = n.kids[at];
        if (!here?.old || idOf(here.old) !== undefined || !this.node(here, c)) return false;
        continue;
      }
      const o = this.#at.get(id);
      if (!o) {
        for (const k of childrenOf(c)) this.#clear(k);
        this.ops.push({ op: 'insert', parent, at, node: clone(c) });
        n.kids.splice(at, 0, { kids: [], parent: n });
        continue;
      }
      if (n.kids[at] !== o) {
        this.ops.push({ op: 'move', id, parent, at });
        this.#detach(o);
        o.parent = n;
        n.kids.splice(at, 0, o);
      }
      if (!this.node(o, c)) this.#replace(o, c);
    }
    return true;
  }
}
