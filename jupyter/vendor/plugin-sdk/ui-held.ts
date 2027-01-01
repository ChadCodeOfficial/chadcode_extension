// Chad's side of a panel's updates, for the test host: the version rules
// (`Receiver`), and what it refuses or draws as an error (`Held`). As
// `ui/receive.rs` and `ui/held.rs` in the Rust SDK.

import { UI_LIMITS, Refused, bytes, checkTree, isNode, tooBig, unreadable } from './ui-rules.ts';
import { applyOps, clone } from './ui-patch.ts';
import type { UiNode, UiOp } from './ui.ts';

/** What became of a message ({@link Receiver}). */
export type Taken = { kind: 'new' } | { kind: 'ignored'; why: string } | { kind: 'resync'; why: string };

/** The receiving side (Chad's version rules; the test host uses it). */
export class Receiver {
  tree?: UiNode;
  version = 0;
  #needRender = false;
  #asked = false;

  constructor(ui?: UiNode) {
    this.tree = ui;
  }

  /** `panel/open` with a tree: the program starts (again) from `ui` as version 0. */
  open(ui: UiNode): void {
    this.tree = ui;
    this.version = 0;
    this.#needRender = false;
    this.#asked = false;
  }

  render(version: number, ui: unknown): Taken {
    if (version <= this.version && this.tree !== undefined) return { kind: 'ignored', why: `render ${version} isn't newer than ${this.version}` };
    if (!isNode(ui)) return { kind: 'ignored', why: `render ${version}: \`ui\` must be a node` };
    this.tree = ui;
    this.version = version;
    this.#needRender = false;
    this.#asked = false;
    return { kind: 'new' };
  }

  patch(version: number, base: number, ops: UiOp[]): Taken {
    if (version <= this.version) return { kind: 'ignored', why: `patch ${version} isn't newer than ${this.version}` };
    let why: string;
    if (this.#needRender) why = 'waiting for a whole render';
    else if (base !== this.version || this.tree === undefined) why = `patch ${version} is on version ${base}, Chad has ${this.version}`;
    else {
      const next = clone(this.tree);
      try {
        applyOps(next, ops);
        this.tree = next;
        this.version = version;
        return { kind: 'new' };
      } catch (e) {
        why = `patch ${version}: ${(e as Error).message}`;
      }
    }
    this.#needRender = true;
    if (this.#asked) return { kind: 'ignored', why };
    this.#asked = true;
    return { kind: 'resync', why };
  }

  /** An update was lost and `panel/resync` already sent: patches wait for the render. */
  lost(): void {
    this.#needRender = true;
    this.#asked = true;
  }

  /** The tree taken can't be shown: back to `lastGood`; the next patch asks for a render. */
  refuse(lastGood: UiNode | undefined): void {
    this.tree = lastGood;
    this.#needRender = true;
    this.#asked = false;
  }
}

/** What became of an update: `unreadable` and `refused` were answered with `panel/refused`. */
export type Took = { kind: 'shown' } | { kind: 'ignored' | 'resync'; why: string } | { kind: 'refused' | 'unreadable'; refused: Refused };

const nat = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/** Why Chad can't read an update (nothing: it can). */
function misread(method: string, p: any): string | undefined {
  if (!isNode(p) || typeof p.handle !== 'string') return 'missing field `handle`';
  if (!nat(p.version)) return 'missing field `version`';
  if (method === 'panel/render') return isNode(p.ui) ? undefined : '`ui` must be a node (an object)';
  if (!nat(p.base)) return 'missing field `base`';
  if (!Array.isArray(p.ops)) return 'missing field `ops`';
  for (const op of p.ops) {
    const text = (...keys: string[]) => keys.every((k) => typeof op[k] === 'string');
    const ok = isNode(op) && (
      op.op === 'set' ? text('id') && isNode(op.props)
      : op.op === 'replace' ? text('id') && op.node !== undefined
      : op.op === 'insert' ? text('parent') && nat(op.at) && op.node !== undefined
      : op.op === 'remove' ? text('id')
      : op.op === 'move' ? text('id', 'parent') && nat(op.at)
      : false);
    if (!ok) return `an op it doesn't know: ${JSON.stringify(op)?.slice(0, 200)}`;
  }
  return undefined;
}

/** A panel in the test host: the tree Chad would show. */
export class Held extends Receiver {
  /** Why the last update wasn't shown, or what in the tree Chad would draw as an error or ignore: a test fails on them. */
  problems: string[] = [];

  /** `panel/open` with a tree. */
  start(ui: UiNode, place = 'tab'): Took {
    const good = this.tree;
    this.open(ui);
    return this.#check(good, place);
  }

  /** Take `panel/render` or `panel/patch`. */
  take(method: string, params: any, place = 'tab'): Took {
    const size = bytes(params);
    const why = misread(method, params);
    if (size > UI_LIMITS.messageBytes || why !== undefined) {
      // A lost patch is made up for by a render, asked for now; a render
      // that can't be read would only come again the same.
      if (method === 'panel/patch') this.lost();
      else this.refuse(this.tree);
      const refused = size > UI_LIMITS.messageBytes ? tooBig(size) : unreadable(why!);
      this.problems = [refused.message];
      return { kind: refused.reason === 'unreadable' ? 'unreadable' : 'refused', refused };
    }
    const good = this.tree;
    const taken = method === 'panel/render' ? this.render(params.version, params.ui) : this.patch(params.version, params.base, params.ops);
    return taken.kind === 'new' ? this.#check(good, place) : taken;
  }

  #check(good: UiNode | undefined, place: string): Took {
    try {
      this.problems = checkTree(this.tree, place);
      return { kind: 'shown' };
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      this.refuse(good);
      this.problems = [e.message];
      return { kind: 'refused', refused: e };
    }
  }
}
