// What Chad refuses in a tree, and which props hold nodes: the limits and
// the catalogue of components (`ui-rules.generated.ts`), used by the diff,
// the patches and the test host. As `ui/rules.rs` in the Rust SDK.

import { Buffer } from 'node:buffer';
import { UI_RULES } from './ui-rules.generated.ts';
import type { UiNode } from './ui.ts';

interface Slot {
  prop: string;
  /** A list of nodes (else one node). */
  many: boolean;
}

interface Component {
  props: string[];
  children: boolean;
  slots?: Slot[];
  /** The places it isn't drawn in. */
  notIn?: string[];
}

const COMPONENTS = UI_RULES.components as unknown as Record<string, Component>;
const COMMON: readonly string[] = UI_RULES.common;

export const UI_LIMITS = { ...UI_RULES.limits, page: 500, rows: 100_000 };

/** The kinds of event Chad waits for an answer to (`UiEvent.ack`). */
export const UI_ACK_KINDS: readonly string[] = UI_RULES.ackKinds;

export const isNode = (v: unknown): v is UiNode => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Several instances with different `key`s can be open in `place`; the others have one slot, so `key` is ignored there. */
export function keyed(place: string): boolean {
  return (UI_RULES.keyedPlaces as readonly string[]).includes(place);
}

/** The props of a `type` that hold nodes besides `children` (a `field`'s `control`, a `toolbar`'s `items`). */
export function slots(type: unknown): readonly Slot[] {
  return (typeof type === 'string' && Object.hasOwn(COMPONENTS, type) && COMPONENTS[type]!.slots) || [];
}

/** The nodes in `n`'s own props, with where each is. (An `item`'s `buttons` may be given in a row's shape: those aren't nodes.) */
export function slotNodes(n: UiNode): { prop: string; at?: number; node: UiNode }[] {
  const out: { prop: string; at?: number; node: UiNode }[] = [];
  for (const { prop, many } of slots(n.type)) {
    const held = n[prop];
    if (!many && isNode(held)) out.push({ prop, node: held });
    if (many && Array.isArray(held)) held.forEach((node, at) => isNode(node) && (prop !== 'buttons' || node.type) && out.push({ prop, at, node }));
  }
  return out;
}

/** `n`'s children (`[]`: none). */
export const childrenOf = (n: UiNode): UiNode[] => (Array.isArray(n.children) ? n.children : []);

/** Every node directly inside `n`: those in its props, then its children. */
export function inside(n: UiNode): UiNode[] {
  return [...slotNodes(n).map((s) => s.node), ...childrenOf(n).filter(isNode)];
}

/** Node `id` in tree `n`. */
export function findNode(n: UiNode | undefined, id: string): UiNode | undefined {
  if (!n || n.id === id) return n;
  for (const c of inside(n)) {
    const got = findNode(c, id);
    if (got) return got;
  }
  return undefined;
}

/** Why Chad refused an update (`panel/refused`'s `reason`, `limit`, `got`, `message`). */
export class Refused extends Error {
  readonly reason: string;
  readonly limit?: number;
  readonly got?: number;

  constructor(reason: string, message: string, limit?: number, got?: number) {
    super(message);
    this.name = 'Refused';
    this.reason = reason;
    if (limit !== undefined) this.limit = limit;
    if (got !== undefined) this.got = got;
  }
}

const L = UI_RULES.limits;
const count = (n: number) => n.toLocaleString('en-US');
const kb = (n: number) => Math.floor(n / 1024);
export const bytes = (v: unknown): number => Buffer.byteLength(typeof v === 'string' ? v : (JSON.stringify(v) ?? ''));

export const unreadable = (why: string) => new Refused('unreadable', `a message Chad can't read: ${why}`);
export const tooBig = (n: number) => new Refused('tooBig', `a message of ${kb(n)} KB, the limit is ${kb(L.messageBytes)} KB`, L.messageBytes, n);

/** How many rows a list, table or tree gives (nested ones too): each counts as a node. */
function rows(n: UiNode): number {
  const all = (v: unknown): number => 1 + (isNode(v) && Array.isArray(v.children) ? v.children.reduce((s, c) => s + all(c), 0) : 0);
  return [n.items, n.rows].flatMap((v) => (Array.isArray(v) ? v : [])).reduce<number>((s, v) => s + all(v), 0);
}

/** Count nodes and depth first: a refusal says the real numbers. */
function measure(root: UiNode): void {
  let nodes = 0;
  const stack: [UiNode, number][] = [[root, 1]];
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [n, depth] = top;
    if (depth > L.depth) throw new Refused('depth', `nested deeper than ${L.depth} levels`, L.depth);
    nodes += 1;
    for (const c of inside(n)) stack.push([c, depth + 1]);
    if (isNode(n.fallback)) stack.push([n.fallback, depth]);
    if (['list', 'table', 'tree', 'details', 'breadcrumbs'].includes(n.type)) nodes += rows(n);
    if (n.type === 'canvas') canvasLimits(n);
  }
  if (nodes > L.nodes) throw new Refused('nodes', `${count(nodes)} components, the limit is ${count(L.nodes)}`, L.nodes, nodes);
}

function canvasLimits(n: UiNode): void {
  const name = typeof n.id === 'string' ? `canvas “${n.id}”` : 'a canvas';
  const over = (what: string, got: number, max: number) => {
    if (got > max) throw new Refused('canvas', `${name} has ${what === 'KB' ? `${kb(got)} KB of commands` : `${count(got)} ${what}`}, the limit is ${what === 'KB' ? `${kb(max)} KB` : count(max)}`, max, got);
  };
  let [commands, images] = [0, 0];
  const stack: [unknown, number][] = (Array.isArray(n.commands) ? n.commands : []).map((c) => [c, 1]);
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [c, depth] = top;
    commands += 1;
    if (!isNode(c)) continue;
    if (c.image !== undefined) images += 1;
    if (Array.isArray(c.group) && depth <= L.groupDepth) for (const k of c.group) stack.push([k, depth + 1]);
  }
  over('commands', commands, L.canvasCommands);
  over('images', images, L.canvasImages);
  over('KB', n.commands === undefined ? 0 : bytes(n.commands), L.canvasBytes);
}

/**
 * What Chad does with tree `v` in `place`: refused whole (throws
 * {@link Refused}), or drawn with these problems (a repeated id, an unknown
 * component or prop, a component not drawn there).
 */
export function checkTree(v: unknown, place = 'tab'): string[] {
  if (!isNode(v) || typeof v.type !== 'string') throw new Refused('unreadable', "the tree isn't a node (an object with a `type`)");
  measure(v);
  const ids = new Set<string>();
  const out: string[] = [];
  const go = (n: unknown, root: boolean): void => {
    if (!isNode(n)) return void out.push("a child that isn't a node (an object)");
    const type = n.type as unknown;
    const spec = typeof type === 'string' && Object.hasOwn(COMPONENTS, type) ? COMPONENTS[type]! : undefined;
    if (!spec) {
      // One newer than this SDK may have what to draw instead.
      if (isNode(n.fallback)) return go(n.fallback, root);
      return void out.push(typeof type === 'string' ? `unknown component \`${type}\`` : 'a node without `type`');
    }
    if (typeof n.id === 'string') {
      if (ids.has(n.id)) return void out.push(`two nodes have the id ${JSON.stringify(n.id)}`);
      ids.add(n.id);
    }
    if (spec.notIn?.includes(place) || (type === 'page' && !root)) return void out.push(`\`${type}\` isn't available in a ${place} panel`);
    const control = spec.slots?.some((s) => s.prop === 'control') ?? false;
    for (const [k, val] of Object.entries(n)) {
      if (val === undefined) continue;
      const max = type === 'markdown' && k === 'text' ? L.markdown : L.text;
      if (typeof val === 'string' && bytes(val) > max) throw new Refused('text', `\`${type}\` \`${k}\` is ${kb(bytes(val))} KB, the limit is ${kb(max)} KB`, max, bytes(val));
      if (!spec.props.includes(k) && !COMMON.includes(k)) out.push(`\`${type}\` has no prop \`${k}\``);
      else if (k === 'children' && !spec.children && !control) out.push(`\`${type}\` takes no children`);
    }
    const own = slotNodes(n).map((s) => s.node);
    if (type === 'toolbar') for (const o of own) if (!(UI_RULES.toolbarItems as readonly string[]).includes(o.type)) out.push(`a \`toolbar\` can't hold a \`${o.type}\``);
    // A `control`'s `children` are only its other spelling.
    const kids = control ? childrenOf(n).slice(0, own.length ? 0 : 1) : spec.children ? childrenOf(n) : [];
    for (const c of [...own, ...kids]) go(c, false);
  };
  go(v, true);
  return out;
}
