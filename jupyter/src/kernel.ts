// A Jupyter kernel over jupyter_server's WebSocket
// (`/api/kernels/{id}/channels`): JSON messages with `channel`, `header`,
// `parent_header`, `metadata`, `content` (message protocol 5.3). The
// WebSocket is injected, so tests use a fake one.

import { randomUUID } from 'node:crypto';

/** The parts of a WebSocket this uses (the global WebSocket fits). */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export const defaultWebSocket: WebSocketFactory = (url) => new (globalThis as any).WebSocket(url) as WebSocketLike;

export interface KernelMessage {
  channel: 'shell' | 'iopub' | 'stdin' | 'control';
  header: { msg_id: string; msg_type: string; session: string; username: string; date: string; version: string };
  parent_header: { msg_id?: string; msg_type?: string } | Record<string, never>;
  metadata: Record<string, unknown>;
  content: any;
  buffers?: unknown[];
}

export type KernelStatus = 'connecting' | 'starting' | 'idle' | 'busy' | 'restarting' | 'dead' | 'disconnected';

export interface ExecuteOptions {
  silent?: boolean;
  storeHistory?: boolean;
  userExpressions?: Record<string, string>;
  stopOnError?: boolean;
  /** iopub messages of this execution (stream, display_data, error, clear_output…). */
  onIopub?: (msgType: string, content: any) => void;
  /** The execution count, as soon as the kernel says it (execute_input). */
  onCount?: (count: number) => void;
  /** The kernel started on it (status busy). */
  onStart?: () => void;
}

export interface ExecuteReply {
  status: 'ok' | 'error' | 'aborted';
  executionCount: number | null;
  ename?: string;
  evalue?: string;
  userExpressions?: Record<string, any>;
}

interface Pending {
  replied?: any;
  idle: boolean;
  options: ExecuteOptions | undefined;
  resolve: (msg: any) => void;
  reject: (e: Error) => void;
  kind: 'execute' | 'request';
}

/** An execution ended because the kernel process died (`running`: it died running this one). */
export class KernelDied extends Error {
  readonly running: boolean;

  constructor(message: string, running: boolean) {
    super(message);
    this.running = running;
  }
}

/** One kernel's channels. */
export class KernelConnection {
  readonly url: string;
  readonly session = randomUUID();
  status: KernelStatus = 'connecting';
  #ws: WebSocketLike | undefined;
  readonly #factory: WebSocketFactory;
  readonly #pending = new Map<string, Pending>();
  readonly #statusListeners = new Set<(s: KernelStatus) => void>();
  #closed = false;
  /** The kernel (re)started: iopub may not be joined yet (see `#nudge`). */
  #fresh = false;
  /** Executions wait for this (the last nudge) before they're sent. */
  #gate: Promise<void> | undefined;
  /** kernel_info requests of a nudge, waiting to be seen on iopub. */
  readonly #nudges = new Map<string, () => void>();

  constructor(url: string, factory: WebSocketFactory = defaultWebSocket) {
    this.url = url;
    this.#factory = factory;
  }

  onStatus(listener: (s: KernelStatus) => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  #setStatus(s: KernelStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const l of [...this.#statusListeners]) l(s);
  }

  /** Open the WebSocket. Rejects if it can't (or `timeoutMs` passes). */
  connect(timeoutMs = 20_000): Promise<void> {
    this.#closed = false;
    this.#setStatus('connecting');
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.#factory(this.url);
      this.#ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {}
        reject(new Error('the kernel did not answer in time'));
      }, timeoutMs);
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#setStatus('idle');
        resolve();
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`can't connect to the kernel at ${this.url.replace(/token=[^&]*/, 'token=…')}`));
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error('the kernel connection closed'));
        }
        if (this.#ws !== ws) return;
        this.#setStatus(this.#closed ? 'disconnected' : 'dead');
        this.#failAll(new Error('the kernel connection closed'));
      };
      ws.onmessage = (ev) => this.#receive(ev.data);
    });
  }

  /** Close the WebSocket (the kernel keeps running). */
  close(): void {
    this.#closed = true;
    const ws = this.#ws;
    this.#ws = undefined;
    this.#failAll(new Error('the kernel connection was closed'));
    this.#setStatus('disconnected');
    try {
      ws?.close();
    } catch {}
  }

  get connected(): boolean {
    return this.#ws !== undefined && this.#ws.readyState === 1;
  }

  /** Give up on every execution waiting for an answer (a restart drops them). */
  abandon(reason: string): void {
    this.#fresh = true;
    this.#failAll(new Error(reason));
  }

  /**
   * After a (re)start the server's iopub socket to the kernel joins late,
   * and what the kernel publishes meanwhile is lost (ZMQ "slow joiner"):
   * send kernel_info requests until one is seen on iopub, as JupyterLab
   * does. Gives up after a few tries (the run still goes).
   */
  async #nudge(): Promise<void> {
    for (let i = 0; i < 20 && this.connected; i++) {
      const msg = this.#message('shell', 'kernel_info_request', {});
      const id = msg.header.msg_id;
      const seen = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), Math.min(1000, 100 * 2 ** i));
        timer.unref?.();
        this.#nudges.set(id, () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      try {
        this.#send(msg);
      } catch {
        this.#nudges.delete(id);
        return;
      }
      const ok = await seen;
      this.#nudges.delete(id);
      if (ok) return;
    }
  }

  #failAll(e: Error): void {
    for (const [id, p] of this.#pending) {
      this.#pending.delete(id);
      p.reject(e);
    }
  }

  #message(channel: KernelMessage['channel'], msgType: string, content: unknown): KernelMessage {
    return {
      channel,
      header: { msg_id: randomUUID(), msg_type: msgType, session: this.session, username: 'chad', date: new Date().toISOString(), version: '5.3' },
      parent_header: {},
      metadata: {},
      content,
      buffers: [],
    };
  }

  #send(msg: KernelMessage): void {
    if (!this.#ws || this.#ws.readyState !== 1) throw new Error('the kernel is not connected');
    this.#ws.send(JSON.stringify(msg));
  }

  #receive(data: unknown): void {
    if (typeof data !== 'string') return; // binary frames: buffers of comm messages, unused
    let msg: KernelMessage;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const type = msg.header?.msg_type;
    const parent = (msg.parent_header as { msg_id?: string })?.msg_id;
    if (msg.channel === 'iopub' && type === 'status') {
      const state = msg.content?.execution_state;
      if (state === 'busy' || state === 'idle' || state === 'starting' || state === 'restarting' || state === 'dead') this.#setStatus(state);
      // The kernel process died (jupyter_server restarts it, or gives up):
      // what it was running never gets a reply.
      if (state === 'restarting' || state === 'dead') {
        this.#fresh = true;
        const why = state === 'dead' ? 'the kernel died' : 'the kernel died and was restarted';
        // The kernel runs requests in order: the first one waiting is the one it died on.
        let first = true;
        for (const [id, p] of this.#pending) {
          if (p.kind !== 'execute') continue;
          this.#pending.delete(id);
          p.reject(new KernelDied(why, first));
          first = false;
        }
      }
    }
    if (!parent) return;
    if (msg.channel === 'iopub') this.#nudges.get(parent)?.();
    const p = this.#pending.get(parent);
    if (!p) return;
    if (msg.channel === 'iopub') {
      if (type === 'status') {
        if (msg.content?.execution_state === 'busy') p.options?.onStart?.();
        if (msg.content?.execution_state === 'idle') {
          p.idle = true;
          this.#maybeDone(parent, p);
        }
      } else if (type === 'execute_input') {
        if (typeof msg.content?.execution_count === 'number') p.options?.onCount?.(msg.content.execution_count);
      } else {
        p.options?.onIopub?.(type, msg.content);
      }
    } else if (msg.channel === 'shell' || msg.channel === 'control') {
      p.replied = msg.content ?? {};
      // Aborted requests (after an error with stop_on_error) get no idle of
      // their own from ipykernel; nor do plain requests need one.
      if (p.kind === 'request' || p.replied.status === 'aborted') p.idle = true;
      else {
        // Outputs trail the reply only briefly: don't wait for an idle that never comes.
        const timer = setTimeout(() => {
          p.idle = true;
          this.#maybeDone(parent, p);
        }, 2000);
        timer.unref?.();
      }
      this.#maybeDone(parent, p);
    }
  }

  #maybeDone(id: string, p: Pending): void {
    // An execution is done when the reply came and iopub went idle (outputs can trail the reply).
    if (p.replied === undefined || !p.idle) return;
    this.#pending.delete(id);
    p.resolve(p.replied);
  }

  /** Run code. Resolves when the kernel finished it (outputs delivered). */
  execute(code: string, options: ExecuteOptions = {}): Promise<ExecuteReply> {
    const msg = this.#message('shell', 'execute_request', {
      code,
      silent: options.silent ?? false,
      store_history: options.storeHistory ?? !options.silent,
      user_expressions: options.userExpressions ?? {},
      allow_stdin: false,
      stop_on_error: options.stopOnError ?? true,
    });
    return new Promise<ExecuteReply>((resolve, reject) => {
      this.#pending.set(msg.header.msg_id, {
        idle: false,
        options,
        kind: 'execute',
        reject,
        resolve: (c) =>
          resolve({
            status: c.status === 'error' ? 'error' : c.status === 'aborted' ? 'aborted' : 'ok',
            executionCount: typeof c.execution_count === 'number' ? c.execution_count : null,
            ...(c.ename !== undefined ? { ename: c.ename, evalue: c.evalue } : {}),
            ...(c.user_expressions ? { userExpressions: c.user_expressions } : {}),
          }),
      });
      const send = () => {
        if (!this.#pending.has(msg.header.msg_id)) return; // failed meanwhile
        try {
          this.#send(msg);
        } catch (e) {
          this.#pending.delete(msg.header.msg_id);
          reject(e as Error);
        }
      };
      if (this.#fresh && this.connected) {
        this.#fresh = false;
        this.#gate = (this.#gate ?? Promise.resolve()).then(() => this.#nudge());
      }
      // Once there was a nudge, every send queues behind the last one (in order).
      if (this.#gate) void this.#gate.then(send);
      else send();
    });
  }

  /** A shell request with a reply (kernel_info_request, complete_request, inspect_request…). */
  request(msgType: string, content: unknown = {}, timeoutMs = 15_000): Promise<any> {
    const msg = this.#message('shell', msgType, content);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(msg.header.msg_id);
        reject(new Error(`${msgType}: no answer from the kernel`));
      }, timeoutMs);
      this.#pending.set(msg.header.msg_id, {
        idle: false,
        options: undefined,
        kind: 'request',
        resolve: (c) => {
          clearTimeout(timer);
          resolve(c);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.#send(msg);
      } catch (e) {
        clearTimeout(timer);
        this.#pending.delete(msg.header.msg_id);
        reject(e as Error);
      }
    });
  }

  kernelInfo(timeoutMs?: number): Promise<any> {
    return this.request('kernel_info_request', {}, timeoutMs);
  }

  /** Executions waiting for an answer (after an interrupt they end as errors or aborts). */
  get busyCount(): number {
    let n = 0;
    for (const p of this.#pending.values()) if (p.kind === 'execute') n++;
    return n;
  }
}
