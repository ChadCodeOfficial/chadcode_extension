// A pretend jupyter_server for tests: a fetch for its REST API and a
// WebSocket whose kernel answers execute requests the way ipykernel does.

import type { WebSocketLike } from '../src/kernel.ts';
import type { FetchLike } from '../src/server.ts';
import { ServerConnection } from '../src/server.ts';

/** Chad keeps a buffer without its final line break: what `document/write` gets back. */
export function chadBuffer(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

type Msg = { channel: string; header: any; parent_header: any; content: any };

export class FakeKernel {
  count = 0;
  readonly requests: Msg[] = [];
  readonly sockets: FakeSocket[] = [];
  /** Executions waiting for an interrupt (code containing "sleep"). */
  #hanging: Array<() => void> = [];
  interrupted = 0;
  restarted = 0;
  /**
   * After a restart the server's iopub socket joins late (ZMQ): what the
   * kernel publishes is lost until a kernel_info request got through.
   */
  deaf = false;

  handle(ws: FakeSocket, msg: Msg): void {
    this.requests.push(msg);
    const send = (channel: string, type: string, content: unknown) =>
      (channel === 'iopub' && this.deaf) ||
      ws.deliver({ channel, header: { msg_id: `r${Math.random()}`, msg_type: type, session: 'k', username: 'k', date: '', version: '5.3' }, parent_header: msg.header, metadata: {}, content });
    const type = msg.header.msg_type;
    if (type === 'kernel_info_request') {
      send('iopub', 'status', { execution_state: 'busy' });
      send('shell', 'kernel_info_reply', { status: 'ok', language_info: { name: 'python' } });
      send('iopub', 'status', { execution_state: 'idle' });
      this.deaf = false;
      return;
    }
    if (type !== 'execute_request') return;
    const code: string = msg.content.code;
    send('iopub', 'status', { execution_state: 'busy' });
    if (msg.content.silent) {
      const expr: Record<string, any> = {};
      for (const k of Object.keys(msg.content.user_expressions ?? {})) {
        const b64 = Buffer.from(JSON.stringify([['x', 'int', '2', '']])).toString('base64');
        expr[k] = { status: 'ok', data: { 'text/plain': `'${b64}'` }, metadata: {} };
      }
      send('shell', 'execute_reply', { status: 'ok', execution_count: this.count, user_expressions: expr });
      send('iopub', 'status', { execution_state: 'idle' });
      return;
    }
    const n = ++this.count;
    send('iopub', 'execute_input', { code, execution_count: n });
    const finish = (status: 'ok' | 'error', extra: object = {}) => {
      send('shell', 'execute_reply', { status, execution_count: n, ...extra });
      send('iopub', 'status', { execution_state: 'idle' });
    };
    if (code.includes('DIE')) {
      // What jupyter_server says when the kernel process dies: its restarter
      // starts another one, announced with statuses no request is parent of.
      const status = (state: string) => ws.deliver({ channel: 'iopub', header: { msg_id: `s${Math.random()}`, msg_type: 'status', session: 'k', username: 'k', date: '', version: '5.3' }, parent_header: {}, metadata: {}, content: { execution_state: state } });
      this.count = 0;
      setTimeout(() => {
        status('restarting');
        status('starting');
        this.deaf = true;
      }, 5);
      return;
    }
    if (code.includes('ABORT')) {
      // What ipykernel does right after an error: a reply, and no idle of its own.
      send('shell', 'execute_reply', { status: 'aborted' });
      return;
    }
    if (code.includes('sleep')) {
      this.#hanging.push(() => {
        send('iopub', 'error', { ename: 'KeyboardInterrupt', evalue: '', traceback: ['\x1b[0;31mKeyboardInterrupt\x1b[0m'] });
        finish('error', { ename: 'KeyboardInterrupt', evalue: '' });
      });
      return;
    }
    for (const m of code.matchAll(/print\((['"])(.*?)\1\)/g)) send('iopub', 'stream', { name: 'stdout', text: `${m[2]}\n` });
    if (code.includes('raise_here')) {
      // IPython 8.5+: the cell's frame names its line ("Cell In[3], line 2").
      const line = code.split('\n').findIndex((l) => l.includes('raise_here')) + 1;
      const traceback = ['\x1b[0;31m----------\x1b[0m', `Cell \x1b[0;32mIn[${n}], line ${line}\x1b[0m\n----> ${line} raise_here()`, '\x1b[0;31mNameError\x1b[0m: name raise_here is not defined'];
      send('iopub', 'error', { ename: 'NameError', evalue: "name 'raise_here' is not defined", traceback });
      return finish('error', { ename: 'NameError', evalue: "name 'raise_here' is not defined" });
    }
    if (/1\s*\/\s*0/.test(code)) {
      send('iopub', 'error', { ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: ['\x1b[0;31mZeroDivisionError\x1b[0m: division by zero'] });
      return finish('error', { ename: 'ZeroDivisionError', evalue: 'division by zero' });
    }
    if (code.includes('html')) send('iopub', 'display_data', { data: { 'text/html': '<b>hi</b>', 'text/plain': 'hi' }, metadata: {} });
    const last = code.trim().split('\n').pop() ?? '';
    if (/^[\d+\- *]+$/.test(last)) send('iopub', 'execute_result', { data: { 'text/plain': String(eval(last)) }, metadata: {}, execution_count: n });
    finish('ok');
  }

  interrupt(): void {
    this.interrupted++;
    const h = this.#hanging;
    this.#hanging = [];
    for (const f of h) f();
  }
}

export class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly url: string;
  readonly #kernel: FakeKernel;

  constructor(url: string, kernel: FakeKernel, fail = false) {
    this.url = url;
    this.#kernel = kernel;
    kernel.sockets.push(this);
    setTimeout(() => {
      if (fail) return this.onerror?.({});
      this.readyState = 1;
      this.onopen?.({});
    }, 1);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('not open');
    const msg = JSON.parse(data);
    setTimeout(() => this.#kernel.handle(this, msg), 1);
  }

  deliver(msg: unknown): void {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(msg) });
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({}), 0);
  }
}

export interface FakeServer {
  kernel: FakeKernel;
  calls: Array<{ method: string; url: string; body?: any; auth?: string }>;
  fetch: FetchLike;
  connection: ServerConnection;
  /** A connection with another token (the server accepts only its own). */
  connect(token: string): ServerConnection;
}

/** A fake jupyter_server at http://fake:8888 with token "tok". */
export function fakeServer(options: { specs?: Record<string, { display_name: string; language: string }>; token?: string } = {}): FakeServer {
  const kernel = new FakeKernel();
  const calls: FakeServer['calls'] = [];
  const specs = options.specs ?? { python3: { display_name: 'Python 3 (ipykernel)', language: 'python' } };
  const token = options.token ?? 'tok';
  let sessions = 0;
  const fetch: FetchLike = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, auth: init.headers?.Authorization });
    const json = (status: number, v: unknown) => ({ ok: status < 400, status, statusText: '', text: async () => (v === undefined ? '' : JSON.stringify(v)) });
    if (init.headers?.Authorization !== `token ${token}`) return json(403, { message: 'Forbidden' });
    const path = new URL(url).pathname;
    if (path === '/api') return json(200, { version: '2.0.0' });
    if (path === '/api/kernelspecs') {
      return json(200, { default: Object.keys(specs)[0], kernelspecs: Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, { name, spec }])) });
    }
    if (path === '/api/sessions' && method === 'POST') {
      sessions++;
      return json(201, { id: `s${sessions}`, path: body.path, kernel: { id: `k${sessions}`, name: body.kernel?.name ?? 'python3' } });
    }
    let m = /^\/api\/sessions\/(\w+)$/.exec(path);
    if (m && method === 'DELETE') return json(204, undefined);
    if (m && method === 'PATCH' && !body.kernel) return json(200, { id: m[1], path: body.path, kernel: { id: `k${sessions}`, name: 'python3' } });
    if (m && method === 'PATCH') return json(200, { id: m[1], kernel: { id: `k${++sessions}`, name: body.kernel.name } });
    m = /^\/api\/kernels\/(\w+)\/(interrupt|restart)$/.exec(path);
    if (m) {
      if (m[2] === 'interrupt') setTimeout(() => kernel.interrupt(), 1);
      else {
        kernel.restarted++;
        kernel.count = 0;
      }
      return json(m[2] === 'interrupt' ? 204 : 200, m[2] === 'interrupt' ? undefined : { id: m[1] });
    }
    return json(404, { message: 'not found' });
  };
  const connect = (t: string) => new ServerConnection('http://fake:8888', t, { fetch, webSocket: (url) => new FakeSocket(url, kernel) });
  return { kernel, calls, fetch, connection: connect(token), connect };
}

/** Resolve after `ms`. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until `check()` is truthy (polling), or fail after `timeoutMs`. */
export async function until<T>(check: () => T | undefined | false, timeoutMs = 3000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}
