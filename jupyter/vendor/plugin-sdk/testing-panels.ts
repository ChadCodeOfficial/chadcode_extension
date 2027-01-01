// The test host's UI kit panels: Chad's own rules for a panel's messages, so
// a test fails where Chad would refuse a tree, draw an error in it or ignore
// part of it. As `fake_host_panels.rs` in the Rust SDK.

import { PluginError } from './connection.ts';
import type { RequestOptions } from './connection.ts';
import { ErrorCodes, Methods } from './protocol.ts';
import { UI_RULES } from './ui-rules.generated.ts';
import { UI_ACK_KINDS, UI_LIMITS, bytes, findNode, keyed, tooBig } from './ui-rules.ts';
import type { Refused } from './ui-rules.ts';
import { Held } from './ui-held.ts';
import type { EventResult, LoadMoreParams, MoreResult, PanelOpenParams, PanelVisibleParams, UiNode } from './ui.ts';

/** `capabilities.uiKit` of the test host: everything this SDK knows. */
export const UI_KIT = { version: 1, components: Object.keys(UI_RULES.components), places: ['tab', 'side', 'sidebar', 'bottom', 'settings', 'modal'], features: [...UI_RULES.features] };

/** A UI kit panel as the test host keeps it. */
export interface HostPanel {
  /** The `[[panels]]` id. */
  panel: string;
  key?: string;
  /** Where it shows (a tab, until the manifest is known). */
  place: string;
  /** What Chad shows: `tree.tree` and `tree.version`. */
  tree: Held;
  /** The window it's in, for a program every window shares. */
  window?: number;
  /** `panel/resync` sent. */
  resyncs: number;
  /** `panel/event`s sent (their `seq`). */
  events: number;
  /** Closed (`panel/close` or `closePanel`). */
  closed: boolean;
  /** What the program kept with it (`panel/setState`). */
  state?: unknown;
}

/** Each `[[panels]]` entry's id and place in a `plugin.toml`. */
export function panelsOfManifest(toml: string): { id: string; place: string }[] {
  const out: { id: string; place: string }[] = [];
  let inside = false;
  for (const line of toml.split('\n').map((l) => l.trim())) {
    if (line.startsWith('[')) {
      inside = /^\[\[\s*panels\s*\]\]/.test(line);
      if (inside) out.push({ id: '', place: 'tab' });
      continue;
    }
    const m = /^(id|place)\s*=\s*"([^"]*)"/.exec(line);
    if (!inside || !m) continue;
    if (m[1] === 'id') out.at(-1)!.id = m[2]!;
    else out.at(-1)!.place = m[2] === 'panel' ? 'bottom' : m[2]!;
  }
  return out;
}

/** What `TestHost` does about panels. */
export abstract class PanelHost {
  readonly #open = new Map<string, HostPanel>();
  /** `[[panels]]` ids and places (none: no manifest, any id is a tab). */
  #declared: { id: string; place: string }[] | undefined;
  /** The program answers events (`eventResult`). */
  #answers = false;
  /** Chad runs one program for every window. */
  #shared = false;

  abstract readonly projectRoot: string;
  abstract notify(method: string, params?: unknown): void;
  abstract request<T = unknown>(method: string, params?: unknown, options?: RequestOptions): Promise<T>;
  abstract waitFor<T = any>(method: string, predicate?: (params: T) => boolean, timeoutMs?: number): Promise<T>;

  /**
   * The plugin's panels: from now on another id is refused, and components are checked for the place
   * (`useManifest` calls it).
   */
  declarePanels(panels: { id: string; place: string }[]): void {
    this.#declared = panels;
  }

  /**
   * One program for every window (`scope = "app"`): `initialize` and every message about a panel name the window.
   * Before `initialize`.
   */
  setAppScope(): void {
    this.#shared = true;
  }

  /** @internal What `initialize`'s params gain. */
  protected panelParams(): { window?: number } {
    return this.#shared ? { window: 1 } : {};
  }

  /** @internal `initialize`'s answer says whether the program answers events. */
  protected panelsReady(answer: { handles?: { eventResult?: boolean } } | null): void {
    this.#answers = answer?.handles?.eventResult === true;
  }

  #place(panel: string): string {
    if (!this.#declared) return 'tab';
    const p = this.#declared.find((d) => d.id === panel);
    if (!p) throw new PluginError(`panel/open: no [[panels]] entry ${JSON.stringify(panel)} in plugin.toml`);
    return p.place;
  }

  #add(p: Pick<HostPanel, 'panel' | 'place' | 'key' | 'window' | 'state'>): string {
    const handle = `p${this.#open.size + 1}`;
    this.#open.set(handle, { ...p, tree: new Held(), resyncs: 0, events: 0, closed: false });
    return handle;
  }

  /** @internal `panel/open`: a new handle (`p1`, `p2`…), or the open one with the same panel and key. */
  protected openPanel(params: PanelOpenParams & { window?: number }): { handle: string; window?: number } {
    if (typeof params?.panel !== 'string' || params.panel === '') throw new PluginError('panel/open needs `panel`', ErrorCodes.InvalidParams);
    const place = this.#place(params.panel);
    // One slot: the key means nothing there.
    const key = keyed(place) ? params.key : undefined;
    const window = this.#shared ? (params.window ?? 1) : undefined;
    const size = bytes(params.ui);
    if (size > UI_LIMITS.messageBytes) throw new PluginError(`panel/open: ${tooBig(size).message}`);
    const open = [...this.#open].filter(([, p]) => !p.closed);
    let handle = open.find(([, p]) => p.panel === params.panel && p.key === key && p.window === window)?.[0];
    if (!handle && open.length >= UI_LIMITS.panels) throw new PluginError(`panel/open: ${UI_LIMITS.panels} panels are open already; close one first`);
    handle ??= this.#add({ panel: params.panel, key, place, window });
    const p = this.#open.get(handle)!;
    if (params.state !== undefined) p.state = params.state;
    if (params.ui) {
      const took = p.tree.start(params.ui, place);
      if (took.kind === 'refused') this.#refused(handle, 0, took.refused);
    }
    return { handle, ...(window !== undefined ? { window } : {}) };
  }

  #refused(handle: string, version: number, { reason, limit, got, message }: Refused): void {
    this.#about(handle, Methods.PanelRefused, { version, reason, ...(limit !== undefined ? { limit } : {}), ...(got !== undefined ? { got } : {}), message });
  }

  /** Tell the program `method` about panel `handle` (and its window). */
  #about(handle: string, method: string, params: object): void {
    const window = this.#open.get(handle)?.window;
    this.notify(method, { ...params, handle, ...(window !== undefined ? { window } : {}) });
  }

  /** @internal The program's `panel/*` notifications, by Chad's rules. */
  protected panelMessage(method: string, params: any): void {
    const p = this.#open.get(params?.handle);
    if (!p || p.closed) return;
    if (method === Methods.PanelClose) p.closed = true;
    if (method === Methods.PanelSetState) p.state = params.state;
    if (method !== Methods.PanelRender && method !== Methods.PanelPatch) return;
    const took = p.tree.take(method, params, p.place);
    const refused = took.kind === 'refused' || took.kind === 'unreadable' ? took.refused : undefined;
    if (refused) this.#refused(params.handle, Number.isInteger(params.version) ? params.version : 0, refused);
    // A patch Chad lost is made up for by a whole tree.
    if (took.kind === 'resync' || (method === Methods.PanelPatch && (took.kind === 'unreadable' || refused?.reason === 'tooBig'))) {
      p.resyncs += 1;
      this.#about(params.handle, Methods.PanelResync, { version: p.tree.version });
    }
  }

  /**
   * The tree panel `handle` shows. Throws when Chad refused its last update, or would draw part of it as an error
   * or ignore it; `panelProblems` first says a test expects them.
   */
  panel(handle: string): UiNode | undefined {
    const p = this.#open.get(handle);
    if (p?.tree.problems.length) throw new Error(`panel ${JSON.stringify(handle)}, as Chad sees its last update: ${p.tree.problems.join('; ')}`);
    return p?.tree.tree;
  }

  /**
   * What Chad has against panel `handle`'s last update (why it was refused, a repeated id, an unknown component or
   * prop). Asking takes them, so the test goes on.
   */
  panelProblems(handle: string): string[] {
    return this.#open.get(handle)?.tree.problems.splice(0) ?? [];
  }

  /** Everything about panel `handle`. */
  panelState(handle: string): HostPanel | undefined {
    return this.#open.get(handle);
  }

  /** Node `id` of panel `handle`'s tree. */
  panelNode(handle: string, id: string): UiNode | undefined {
    return findNode(this.panel(handle), id);
  }

  /**
   * The user did `kind` to node `id` of panel `handle`, on the tree it shows now (`panel/event`); `version` for one
   * that crossed a re-render. Its `seq`, for `eventResult`.
   */
  panelEvent(handle: string, kind: string, id: string, value?: unknown, version?: number): number {
    const p = this.#open.get(handle);
    if (!p) return 0;
    p.events += 1;
    this.#about(handle, Methods.PanelEvent, {
      version: version ?? p.tree.version,
      seq: p.events,
      id,
      kind,
      root: this.projectRoot,
      ...(value === undefined ? {} : { value }),
      ...(this.#answers && UI_ACK_KINDS.includes(kind) ? { ack: true } : {}),
    });
    return p.events;
  }

  /** The program's answer to event `seq` of panel `handle` (`panel/eventResult`), waiting for it. */
  eventResult(handle: string, seq: number): Promise<EventResult> {
    return this.waitFor<EventResult>(Methods.PanelEventResult, (r) => r?.handle === handle && r.seq === seq);
  }

  /** Node `id`, which the user must be able to use. */
  #usable(handle: string, id: string): void {
    const n = this.panelNode(handle, id);
    if (!n) throw new Error(`panel ${JSON.stringify(handle)} shows no node ${JSON.stringify(id)}`);
    if ((n.disabled !== undefined && n.disabled !== false && n.disabled !== null) || n.busy === true) throw new Error(`${JSON.stringify(id)} is disabled or busy: Chad sends nothing for it`);
  }

  /** Button `id` pressed. Its `seq` (see `eventResult`). */
  click(handle: string, id: string): number {
    this.#usable(handle, id);
    return this.panelEvent(handle, 'click', id);
  }

  /** Control `id` changed to `value` (typing: what Chad sends after the pause). */
  change(handle: string, id: string, value: unknown): number {
    this.#usable(handle, id);
    return this.panelEvent(handle, 'change', id, value);
  }

  /** Input or form `id` submitted with `value`. */
  submit(handle: string, id: string, value: unknown): number {
    this.#usable(handle, id);
    return this.panelEvent(handle, 'submit', id, value);
  }

  /** Chad asks panel `handle` for rows of paged node `id` (`panel/loadMore`). */
  loadMore(handle: string, id: string, offset: number, count: number, parent?: string): Promise<MoreResult> {
    const window = this.#open.get(handle)?.window;
    const q: LoadMoreParams = { handle, id, offset, count, ...(parent !== undefined ? { parent } : {}), ...(window !== undefined ? { window } : {}) };
    return this.request(Methods.PanelLoadMore, q);
  }

  #show(v: Omit<PanelVisibleParams, 'handle' | 'visible'>): string {
    const window = this.#shared ? (v.window ?? 1) : undefined;
    const handle = this.#add({ panel: v.panel, key: v.key, place: this.#place(v.panel), window, state: v.state });
    this.#about(handle, Methods.PanelVisible, { ...v, visible: true });
    return handle;
  }

  /**
   * Chad shows `[[panels]]` entry `panel` by itself (side, bottom, a tab's command): a new handle and
   * `panel/visible`. `window`: in that window of a program every window shares (`setAppScope`).
   */
  showPanel(panel: string, window?: number): string {
    return this.#show({ panel, window });
  }

  /** Chad was restarted and shows a tab it brought back, with the `key` and `state` kept with it (`restored`). */
  restorePanel(panel: string, key?: string, state?: unknown): string {
    return this.#show({ panel, key, state, restored: true });
  }

  /** The program was restarted: panel `handle` (with its `key`) is shown to the new one. */
  showPanelAgain(handle: string): void {
    const p = this.#open.get(handle);
    if (p) this.#about(handle, Methods.PanelVisible, { panel: p.panel, key: p.key, state: p.state, visible: true });
  }

  /** The user closed panel `handle` (`panel/didClose` `user`). */
  closePanel(handle: string): void {
    const p = this.#open.get(handle);
    if (p) p.closed = true;
    this.#about(handle, Methods.PanelDidClose, { reason: 'user' });
  }

  /** Chad lost track: `panel/resync`. */
  resyncPanel(handle: string): void {
    this.#about(handle, Methods.PanelResync, { version: this.#open.get(handle)?.tree.version ?? 0 });
  }

  /** @internal Problems nobody asked about: a test must not pass over them. */
  protected unreadProblems(): string | undefined {
    for (const [handle, p] of this.#open) if (p.tree.problems.length) return `panel ${JSON.stringify(handle)} (${p.panel}), as Chad sees its last update: ${p.tree.problems.join('; ')} (\`panelProblems\` says a test expects it)`;
    return undefined;
  }
}
