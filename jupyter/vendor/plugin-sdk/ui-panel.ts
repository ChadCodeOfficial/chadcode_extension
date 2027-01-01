// The program's side of a panel: what to send for a new tree (`Sender`),
// which events are too old (`Stale`), an open panel with its state
// (`Panel`), and those Chad opens by itself (`ServedPanel`, `ServedPanels`).

import { AsyncResource } from 'node:async_hooks';
import { UI_LIMITS, bytes, inside } from './ui-rules.ts';
import { clone, diff, same } from './ui-patch.ts';
import type { LoadMoreParams, MoreResult, PanelRevealParams, PanelVisibleParams, ToastAction, UiEvent, UiLoader, UiNode, UiOn, UiOp } from './ui.ts';

/**
 * Throw it in a handler to say what went wrong: `message` shows by the
 * control the user pressed, `fields` under single controls by their ids
 * (Chad 0.8.106, `eventResult`). Any other error thrown shows its message.
 */
export class PanelError extends Error {
  readonly fields: Record<string, string>;

  constructor(message = '', fields: Record<string, string> = {}) {
    super(message);
    this.name = 'PanelError';
    this.fields = fields;
  }
}

/** The stale-event rule: an event about node `id` from version `v` is dropped when a later version replaced, removed or retyped it. */
export class Stale {
  #history: [number, Set<string>][] = [];

  record(version: number, touched: Set<string>): void {
    this.#history.push([version, touched]);
    if (this.#history.length > 64) this.#history.shift();
  }

  isStale(v: number, id: string): boolean {
    if (this.#history.length === 64 && v + 1 < this.#history[0]![0]) return true;
    return this.#history.some(([at, ids]) => at > v && ids.has(id));
  }
}

const types = (ui: UiNode | undefined): Map<string, string> => {
  const out = new Map<string, string>();
  const go = (n: UiNode) => {
    if (typeof n.id === 'string' && !out.has(n.id)) out.set(n.id, n.type);
    inside(n).forEach(go);
  };
  if (ui) go(ui);
  return out;
};

export type Update = { kind: 'none' } | { kind: 'render'; version: number; ui: UiNode } | { kind: 'patch'; version: number; base: number; ops: UiOp[] };

/** The sending side: the last tree sent, its version, what each version replaced. */
export class Sender {
  #sent?: UiNode;
  #version = 0;
  #types = new Map<string, string>();
  #whole = false;
  readonly stale = new Stale();

  /** Opened with `ui` as version 0 (else Chad has nothing: the first is a render). */
  constructor(ui?: UiNode) {
    this.#sent = ui ? clone(ui) : undefined;
    this.#types = types(ui);
  }

  /** The panel was open already, at `version`: the count goes on (a Chad before 0.8.105 drops older ones) and the next message is whole. */
  reopened(version: number): void {
    this.#version = version;
    this.#whole = true;
  }

  get version(): number {
    return this.#version;
  }

  /** The next message for `ui`: a patch when it's under half the tree's size, else a render. */
  next(ui: UiNode): Update {
    if (this.#sent && !this.#whole && same(this.#sent, ui)) return { kind: 'none' };
    let ops = this.#sent && !this.#whole ? diff(this.#sent, ui) : undefined;
    if (ops && bytes(ops) >= Math.floor(bytes(ui) / 2)) ops = undefined;
    const nt = types(ui);
    const touched = new Set([...this.#types].filter(([id, t]) => nt.get(id) !== t).map(([id]) => id));
    for (const op of ops ?? []) if (op.op === 'replace') touched.add(op.id);
    const base = this.#version;
    this.#version += 1;
    this.stale.record(this.#version, touched);
    this.#types = nt;
    this.#sent = clone(ui);
    this.#whole = false;
    return ops ? { kind: 'patch', version: this.#version, base, ops } : { kind: 'render', version: this.#version, ui: clone(ui) };
  }

  /** `panel/resync`: the next message is a whole render. */
  resync(): void {
    this.#whole = true;
  }
}

/** How a panel sends (the plugin's connection). */
export type PanelSend = (method: string, params: unknown) => void;

/**
 * An event handler: changes the state (or returns a new one), and the panel
 * sends what changed. Throw ({@link PanelError}, or any error) to say it
 * didn't work. It may be async: the control shows as busy until the promise
 * settles (30 s at most), what it changed before its first `await` is sent
 * at once, and a state it returns replaces the one there is then.
 */
export type UiHandler<S> = (state: S, e: UiEvent) => S | void | Promise<S | void>;

type Told<S> = S | void | Promise<S | void>;

/** Handlers by node id and kind (`undefined` matching any), and row loaders by node id. */
class Handlers<S> {
  readonly #list: [string | undefined, string | undefined, UiHandler<S>][] = [];
  readonly loaders = new Map<string | undefined, UiLoader<S>>();

  add(id: string | undefined, kind: string | undefined, h: UiHandler<S>): void {
    this.#list.push([id, kind, h]);
  }

  /** Those for `e`: in the order they were added, the catch-alls last. */
  of(e: UiEvent): UiHandler<S>[] {
    const hit = this.#list.filter(([id, kind]) => (id === undefined || id === e.id) && (kind === undefined || kind === e.kind));
    const any = ([id, kind]: (typeof hit)[number]) => id === undefined && kind === undefined;
    return [...hit.filter((h) => !any(h)), ...hit.filter(any)].map(([, , h]) => h);
  }
}

/** The registering methods {@link Panel}, {@link ServedPanel} and {@link ServedPanels} share. */
class Hears<S> {
  /** @internal */
  readonly handlers: Handlers<S>;

  constructor(handlers = new Handlers<S>()) {
    this.handlers = handlers;
  }

  /** Run `f` when button `id` is pressed; the state it changes is sent. */
  onClick(id: string, f: (state: S) => Told<S>): this {
    this.handlers.add(id, 'click', (s) => f(s));
    return this;
  }

  /** Run `f` with control `id`'s new value. */
  onChange(id: string, f: (state: S, value: unknown) => Told<S>): this {
    this.handlers.add(id, 'change', (s, e) => f(s, e.value ?? null));
    return this;
  }

  /** Run `f` when input or form `id` is submitted (an input's text, a form's `{ id: value }`). */
  onSubmit(id: string, f: (state: S, value: unknown) => Told<S>): this {
    this.handlers.add(id, 'submit', (s, e) => f(s, e.value ?? null));
    return this;
  }

  /** Run `f` for every event (after the specific handlers). */
  onEvent(f: UiHandler<S>): this {
    this.handlers.add(undefined, undefined, f);
    return this;
  }

  /** Answer `panel/loadMore` for paged node `id` (no `id`: for every node without its own). */
  onLoadMore(id: string | undefined, f: UiLoader<S>): this {
    this.handlers.loaders.set(id, f);
    return this;
  }
}

/** One state, and every open panel that draws it. */
class Shared<S> {
  state: S;
  readonly view: (s: S, on: UiOn) => UiNode;
  readonly handlers: Handlers<S>;
  readonly #open = new Set<Panel<S>>();
  /** Being opened: its state must not be made again meanwhile. */
  opening = 0;

  constructor(state: S, view: (s: S, on: UiOn) => UiNode, handlers: Handlers<S>) {
    this.state = state;
    this.view = view;
    this.handlers = handlers;
  }

  attach(p: Panel<S>): void {
    this.#open.add(p);
  }

  /** The panels open now (closed ones are let go of). */
  panels(): Panel<S>[] {
    for (const p of this.#open) if (p.closed) this.#open.delete(p);
    return [...this.#open];
  }

  set(next: S | ((s: S) => S | void)): void {
    const r = typeof next === 'function' ? (next as (s: S) => S | void)(this.state) : next;
    if (r !== undefined) this.state = r;
    this.redraw();
  }

  redraw(): void {
    for (const p of this.panels()) p.flush();
  }
}

// Mistakes in the program rather than something it says to the user.
const BUGS = [TypeError, ReferenceError, RangeError, SyntaxError];

/** What `panel/eventResult` says of an error a handler threw. */
function said(e: unknown): { error?: string; fields?: Record<string, string> } {
  if (e instanceof PanelError) return { ...(e.message ? { error: e.message } : {}), ...(Object.keys(e.fields).length ? { fields: e.fields } : {}) };
  const text = e instanceof Error ? e.message : String(e);
  const bug = BUGS.some((B) => e instanceof B);
  // The user sees the message; where it came from is for the plugin's log.
  if (bug) process.stderr.write(`${(e as Error).stack ?? text}\n`);
  return { error: bug || !text ? `The plugin hit an error: ${text || 'unknown'}` : text };
}

/**
 * An open panel: your state and the view that draws it. {@link set}
 * changes the state and sends what changed, at most 30 times a second
 * (the newest state wins).
 */
export class Panel<S> extends Hears<S> {
  readonly handle: string;
  /** @internal */
  window: number | undefined;
  /** Where it shows: on the phone, for the instance a panel with `companion_layout = true` has there (Chad 0.8.106). */
  readonly on: UiOn;
  readonly #shared: Shared<S>;
  readonly #sender: Sender;
  readonly #send: PanelSend;
  #times: number[] = [];
  #timer?: ReturnType<typeof setTimeout>;
  #closed = false;
  #dropped = 0;
  /** Messages about the tree to come (`panel/reveal` of a row a handler just added): sent after it. */
  #after: (() => void)[] = [];

  /**
   * `first`: the tree Chad has (from `panel/open`); without it the first message is a whole render.
   * `was`: the version an earlier panel of this handle got to. `window`: the one it's in, in a
   * program that serves several.
   */
  constructor(handle: string, state: S, view: (s: S, on: UiOn) => UiNode, send: PanelSend, first?: UiNode, was?: number, window?: number, on?: UiOn);
  /** @internal */
  constructor(handle: string, state: Shared<S>, view: undefined, send: PanelSend, first?: UiNode, was?: number, window?: number, on?: UiOn);
  constructor(handle: string, state: S | Shared<S>, view: ((s: S, on: UiOn) => UiNode) | undefined, send: PanelSend, first?: UiNode, was?: number, window?: number, on: UiOn = 'computer') {
    const shared = view ? new Shared<S>(state as S, view, new Handlers<S>()) : (state as Shared<S>);
    super(shared.handlers);
    this.handle = handle;
    this.window = window;
    this.on = on;
    this.#shared = shared;
    this.#send = send;
    this.#sender = new Sender(first);
    // The handle was another panel's, at version `was`.
    if (was !== undefined) this.#sender.reopened(was);
    shared.attach(this);
    this.flush();
  }

  get state(): S {
    return this.#shared.state;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Change the state (a new value, or a function of the old one) and send what changed. */
  set(next: S | ((s: S) => S | void)): void {
    this.#shared.set(next);
  }

  /** Whether an event about `id` from the tree of `version` is stale (handlers never see stale events). */
  isStale(version: number, id: string): boolean {
    return this.#sender.stale.isStale(version, id);
  }

  /** A `panel/loadMore` from Chad: the node's loader's rows (at most `count`). */
  async loadMore(p: LoadMoreParams): Promise<MoreResult> {
    const f = this.handlers.loaders.get(p.id) ?? this.handlers.loaders.get(undefined);
    if (!f) throw new Error(`no rows for ${JSON.stringify(p.id)}: give the panel onLoadMore`);
    const r = await f(this.state, p);
    return { ...r, items: r.items.slice(0, Math.min(p.count, UI_LIMITS.page)) };
  }

  /** Events dropped as stale so far. */
  get dropped(): number {
    return this.#dropped;
  }

  /**
   * A `panel/event` from Chad: stale ones dropped, else the handlers run, what they changed is sent, and Chad
   * gets its answer.
   */
  async dispatch(e: UiEvent): Promise<void> {
    if (this.#closed) return;
    const hs = this.isStale(e.version, e.id) ? ((this.#dropped += 1), []) : this.handlers.of(e);
    let out: { error?: string; fields?: Record<string, string> } = {};
    const add = (err: unknown) => {
      // Several handlers: the first error is shown.
      const o = said(err);
      out = { ...o, ...out, ...(o.fields || out.fields ? { fields: { ...o.fields, ...out.fields } } : {}) };
    };
    const take = (r: S | void) => {
      if (r !== undefined) this.#shared.state = r;
    };
    const later: Promise<S | void>[] = [];
    for (const h of hs) {
      try {
        const r = h(this.state, e);
        if (r instanceof Promise) later.push(r);
        else take(r);
      } catch (err) {
        add(err);
      }
    }
    const redraw = () => {
      try {
        this.#shared.redraw();
      } catch (err) {
        add(err);
      }
    };
    if (hs.length > 0) redraw();
    if (later.length > 0) {
      for (const r of await Promise.allSettled(later)) {
        if (r.status === 'fulfilled') take(r.value);
        else add(r.reason);
      }
      redraw();
    }
    if (e.ack) this.#tell('panel/eventResult', { seq: e.seq, ...out });
    // An older Chad doesn't wait for answers: a notification says it.
    else if (out.error || out.fields) this.#send('ui/notify', { level: 'error', text: out.error ?? Object.values(out.fields!)[0], transient: true });
  }

  /** Send `method` with this panel's handle, and the window that shows it. */
  #tell(method: string, params: Record<string, unknown>): void {
    this.#send(method, { handle: this.handle, ...params, ...(this.window !== undefined ? { window: this.window } : {}) });
  }

  /** Send `method` once the tree of the state as it is now is out (in a handler: as it leaves it). */
  #tellAfter(method: string, params: Record<string, unknown>): void {
    if (this.#closed) return;
    // Bound: it stays about the tap (`origin`) it was said for.
    this.#after.push(AsyncResource.bind(() => this.#tell(method, params)));
    queueMicrotask(() => this.#later());
  }

  /** {@link flush} where nobody hears a view that throws. */
  #later(): void {
    try {
      this.flush();
    } catch (e) {
      said(e);
    }
  }

  /** Send the view of the state now, or as soon as the rate allows. */
  flush(): void {
    if (this.#closed || this.#timer) return;
    const now = Date.now();
    this.#times = this.#times.filter((t) => now - t < 1000);
    if (this.#times.length >= UI_LIMITS.updatesPerSecond) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.#later();
      }, 1000 - (now - this.#times[0]!));
      return;
    }
    const u = this.#sender.next(this.#shared.view(this.state, this.on));
    if (u.kind !== 'none') this.#times.push(now);
    if (u.kind === 'render') this.#tell('panel/render', { version: u.version, ui: u.ui });
    else if (u.kind === 'patch') this.#tell('panel/patch', { version: u.version, base: u.base, ops: u.ops });
    for (const tell of this.#after.splice(0)) tell();
  }

  /** `panel/resync` came: a whole render next. */
  resync(): void {
    this.#sender.resync();
    this.flush();
  }

  /** @internal `panel/refused` came: the next update is a whole render. */
  refused(): void {
    this.#sender.resync();
  }

  /** Scroll to a node or a row, after what you just changed is shown. Chad 0.8.106 (`reveal`). */
  reveal(to: Omit<PanelRevealParams, 'handle'>): void {
    this.#tellAfter('panel/reveal', { ...to });
  }

  /**
   * The rows of paged node `id` (or only `parent`'s children) are out of date: Chad asks for those on screen
   * again. Chad 0.8.106 (`invalidate`).
   */
  invalidate(id: string, parent?: string): void {
    this.#tellAfter('panel/invalidate', { id, ...(parent !== undefined ? { parent } : {}) });
  }

  /**
   * A short message about what the user just did here. `action`: a button whose press arrives as an event with
   * that id and kind `click`. Chad 0.8.106 (`toast`).
   */
  toast(text: string, options: { action?: ToastAction; timeoutMs?: number } = {}): void {
    if (!this.#closed) this.#tell('panel/toast', { text, ...options });
  }

  /**
   * Keep `state` (64 KB of JSON) with this tab for after a restart: it comes back in `panel/visible`'s `state`.
   * What the panel draws is changed with {@link set}. Chad 0.8.106 (`restore`).
   */
  setState(state: unknown): void {
    if (!this.#closed) this.#tell('panel/setState', { state });
  }

  /** Closed by the user or Chad (`panel/didClose`): nothing more is sent. */
  markClosed(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** @internal Another panel takes the handle over: nothing more is sent. The version it got to. */
  retire(): number {
    this.markClosed();
    return this.#sender.version;
  }

  /** `panel/close`. */
  close(): void {
    if (this.#closed) return;
    this.markClosed();
    this.#tell('panel/close', {});
  }
}

/**
 * A `[[panels]]` entry Chad opens by itself, served from one state: every open instance (one per window) draws
 * it, and {@link set} redraws them all. From `plugin.servePanel`.
 */
export class ServedPanel<S> extends Hears<S> {
  /** @internal */
  readonly shared: Shared<S>;

  /** @internal */
  constructor(shared: Shared<S>) {
    super(shared.handlers);
    this.shared = shared;
  }

  get state(): S {
    return this.shared.state;
  }

  /** Change the state and redraw every open instance. */
  set(next: S | ((s: S) => S | void)): void {
    this.shared.set(next);
  }

  /** The instances open now, one per window. */
  panels(): Panel<S>[] {
    return this.shared.panels();
  }

  /** Handles of the instances open now. */
  handles(): string[] {
    return this.panels().map((p) => p.handle);
  }

  /** @internal */
  attach(v: PanelVisibleParams, send: PanelSend): Panel<S> {
    return new Panel<S>(v.handle, this.shared, undefined, send, undefined, undefined, v.window, v.on ?? 'computer');
  }
}

/** @internal */
export function serving<S>(state: S, view: (s: S, on: UiOn) => UiNode): ServedPanel<S> {
  return new ServedPanel<S>(new Shared<S>(state, view, new Handlers<S>()));
}

/**
 * A `[[panels]]` entry with a tab per `key` ("PR #12"), served from one state each: made when Chad shows a key's
 * tab (from its command, back after a restart, or after your program restarted) or when you open one
 * (`plugin.openServed`). From `plugin.servePanels`.
 */
export class ServedPanels<S> extends Hears<S> {
  readonly panel: string;
  readonly #make: (key: string, kept: unknown) => S;
  readonly #view: (s: S, on: UiOn) => UiNode;
  readonly #keys = new Map<string, ServedPanel<S>>();

  /** @internal */
  constructor(panel: string, make: (key: string, kept: unknown) => S, view: (s: S, on: UiOn) => UiNode) {
    super();
    this.panel = panel;
    this.#make = make;
    this.#view = view;
  }

  /** @internal The state of `key`, made if its tab isn't open. */
  of(key: string, kept: unknown): ServedPanel<S> {
    // A closed tab's state goes.
    for (const [k, s] of this.#keys) if (s.shared.opening === 0 && s.panels().length === 0) this.#keys.delete(k);
    let s = this.#keys.get(key);
    if (!s) {
      s = new ServedPanel<S>(new Shared<S>(this.#make(key, kept), this.#view, this.handlers));
      this.#keys.set(key, s);
    }
    return s;
  }

  /** @internal */
  attach(v: PanelVisibleParams, send: PanelSend): Panel<S> {
    return this.of(v.key ?? '', v.state).attach(v, send);
  }

  /** The keys whose tabs are open. */
  keys(): string[] {
    return [...this.#keys].filter(([, s]) => s.panels().length > 0).map(([k]) => k);
  }

  /** The tab of `key`, if it's open (its state, and its instances in each window). */
  get(key: string): ServedPanel<S> | undefined {
    const s = this.#keys.get(key);
    return s && s.panels().length > 0 ? s : undefined;
  }

  /** Change the state of every open tab. */
  updateAll(f: (state: S) => S | void): void {
    for (const s of this.#keys.values()) s.set(f);
  }
}

/** @internal What the runtime needs of any panel to pass Chad's messages on. */
export type AnyPanel = Pick<Panel<any>, 'handle' | 'window' | 'resync' | 'refused' | 'retire' | 'markClosed' | 'dispatch' | 'loadMore'>;

/**
 * @internal The open panels. A handle alone doesn't name one: before 0.8.106 each window counted its own, so a
 * program they share met two `u1`.
 */
export class OpenPanels {
  readonly #open = new Map<string, AnyPanel>();
  /** Chad runs one program for every window (only its messages name their window). */
  many = false;

  static #name(window: unknown, handle: string): string {
    return `${typeof window === 'number' ? window : ''} ${handle}`;
  }

  /** The panel `params` are about. One opened before its window was known gets it here. */
  of(params: { handle?: unknown; window?: unknown } | undefined): AnyPanel | undefined {
    if (typeof params?.handle !== 'string') return undefined;
    const { handle, window } = params as { handle: string; window?: unknown };
    const found = this.#open.get(OpenPanels.#name(window, handle));
    if (found) return found;
    if (typeof window !== 'number') return [...this.#open.values()].find((p) => p.handle === handle);
    const p = this.#open.get(OpenPanels.#name(undefined, handle));
    if (!p) return undefined;
    this.#open.delete(OpenPanels.#name(undefined, handle));
    p.window = window;
    this.put(p);
    return p;
  }

  put(p: AnyPanel): void {
    this.#open.set(OpenPanels.#name(p.window, p.handle), p);
  }

  remove(params: { handle?: unknown; window?: unknown } | undefined): AnyPanel | undefined {
    const p = this.of(params);
    if (p) this.#open.delete(OpenPanels.#name(p.window, p.handle));
    return p;
  }
}
