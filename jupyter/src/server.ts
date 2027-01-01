// jupyter_server: its REST API (kernelspecs, sessions, kernels) and the
// local server this plugin starts on first use. A remote server (a URL and
// a token: JupyterHub, Colab-style runtimes, a server on another machine)
// is the same client with another address.

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { KernelConnection, defaultWebSocket } from './kernel.ts';
import type { WebSocketFactory } from './kernel.ts';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
}>;

export interface KernelSpec {
  name: string;
  displayName: string;
  language: string;
}

export interface SessionInfo {
  id: string;
  kernel: { id: string; name: string };
}

/** The server refused the token (HTTP 401 / 403). */
export class TokenRefused extends Error {}

/** Hide tokens in text that may reach a log (`?token=…`, `Authorization: token …`). */
export function redactTokens(text: string): string {
  return text.replace(/([?&#]token=)[^&\s'"]+/gi, '$1…').replace(/(authorization["']?\s*[:=]\s*["']?token\s+)[^\s"']+/gi, '$1…');
}

/** A jupyter_server reached over HTTP(S). */
export class ServerConnection {
  readonly baseUrl: string;
  readonly token: string;
  readonly #fetch: FetchLike;
  readonly #ws: WebSocketFactory;

  constructor(baseUrl: string, token: string, options: { fetch?: FetchLike; webSocket?: WebSocketFactory } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.#ws = options.webSocket ?? defaultWebSocket;
  }

  async #call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.token) headers.Authorization = `token ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this.#fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let why = text;
      try {
        why = JSON.parse(text).message ?? text;
      } catch {}
      if (res.status === 403 || res.status === 401) throw new TokenRefused(`the Jupyter server refused the token (${res.status})`);
      throw new Error(`${method} ${path}: ${res.status} ${res.statusText ?? ''} ${why}`.trim());
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  /** The server answers (its version). */
  async status(timeoutMs = 5000): Promise<{ version?: string }> {
    return this.#call('GET', '/api', undefined, timeoutMs);
  }

  async kernelSpecs(): Promise<{ default: string; specs: KernelSpec[] }> {
    const r = await this.#call<{ default: string; kernelspecs: Record<string, any> }>('GET', '/api/kernelspecs');
    const specs = Object.values(r.kernelspecs ?? {}).map((k: any) => ({
      name: String(k.name),
      displayName: String(k.spec?.display_name ?? k.name),
      language: String(k.spec?.language ?? ''),
    }));
    return { default: r.default, specs };
  }

  /** A session (with its kernel) for a notebook path. */
  createSession(path: string, kernelName: string | undefined): Promise<SessionInfo> {
    return this.#call('POST', '/api/sessions', { path, name: path.split('/').pop() ?? path, type: 'notebook', kernel: kernelName ? { name: kernelName } : {} });
  }

  /** Change a session's kernel (a new kernel starts). */
  changeKernel(sessionId: string, kernelName: string): Promise<SessionInfo> {
    return this.#call('PATCH', `/api/sessions/${sessionId}`, { kernel: { name: kernelName } });
  }

  /** Give a session another path (its file was renamed); the kernel stays. */
  async renameSession(sessionId: string, path: string): Promise<void> {
    await this.#call('PATCH', `/api/sessions/${sessionId}`, { path, name: path.split('/').pop() ?? path });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.#call('DELETE', `/api/sessions/${sessionId}`, undefined, 10_000);
  }

  async interrupt(kernelId: string): Promise<void> {
    await this.#call('POST', `/api/kernels/${kernelId}/interrupt`);
  }

  async restart(kernelId: string): Promise<void> {
    await this.#call('POST', `/api/kernels/${kernelId}/restart`, undefined, 60_000);
  }

  /** The channels of a kernel (not connected yet). */
  kernel(kernelId: string, sessionId: string): KernelConnection {
    const ws = this.baseUrl.replace(/^http/, 'ws');
    const q = new URLSearchParams({ session_id: sessionId });
    if (this.token) q.set('token', this.token);
    return new KernelConnection(`${ws}/api/kernels/${kernelId}/channels?${q}`, this.#ws);
  }
}

/**
 * Runs jupyter_server, and stops it (SIGTERM: it shuts its kernels down)
 * when its stdin closes, which happens when the plugin program ends in any
 * way, so a killed program leaves no server behind.
 */
export const BOOT = [
  'import os, signal, sys, threading',
  'def _chad_watch():',
  '    try:',
  '        while os.read(0, 4096):',
  '            pass',
  '    except OSError:',
  '        pass',
  '    os.kill(os.getpid(), signal.SIGTERM)',
  'threading.Thread(target=_chad_watch, daemon=True).start()',
  'from jupyter_server.serverapp import main',
  'sys.exit(main())',
].join('\n');

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

export interface StartOptions {
  timeoutMs?: number;
  onLog?: (line: string) => void;
  fetch?: FetchLike;
  webSocket?: WebSocketFactory;
  extraArgs?: string[];
  env?: Record<string, string>;
  /** The port to try first (default: a free one). */
  port?: number;
  /** Aborted: stop waiting, stop the server, fail with `Cancelled`. */
  signal?: AbortSignal;
}

/** The server couldn't bind its port. */
class PortTaken extends Error {}

/** Starting was cancelled (the progress card's Cancel). */
export class Cancelled extends Error {}

/** A jupyter_server this plugin started (in its own process group), stopped with the plugin. */
export class LocalServer {
  readonly connection: ServerConnection;
  readonly #child: ChildProcess;
  #log = '';
  #exited = false;

  private constructor(child: ChildProcess, connection: ServerConnection) {
    this.#child = child;
    this.connection = connection;
    child.on('exit', () => (this.#exited = true));
    const keep = (d: Buffer) => {
      this.#log = (this.#log + d.toString('utf8')).slice(-8000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
  }

  /** What the server printed lately (for error messages). */
  get log(): string {
    return this.#log;
  }

  get running(): boolean {
    return !this.#exited;
  }

  /**
   * Start `python -m jupyter_server` for `root` on a free port with a random
   * token, and wait until it answers.
   */
  static async start(python: string, root: string, options: StartOptions = {}): Promise<LocalServer> {
    // The free port can be taken before the server binds it: another one then.
    for (let attempt = 0; ; attempt++) {
      try {
        return await LocalServer.#start(python, root, attempt === 0 ? options : { ...options, port: undefined });
      } catch (e) {
        if (!(e instanceof PortTaken) || attempt >= 2) throw e;
      }
    }
  }

  static async #start(python: string, root: string, options: StartOptions): Promise<LocalServer> {
    const port = options.port ?? (await freePort());
    const token = randomBytes(24).toString('hex');
    const args = [
      '-c',
      BOOT,
      '--no-browser',
      `--port=${port}`,
      '--ServerApp.port_retries=0',
      '--ServerApp.ip=127.0.0.1',
      `--ServerApp.token=${token}`,
      `--ServerApp.root_dir=${root}`,
      '--ServerApp.open_browser=False',
      ...(options.extraArgs ?? []),
    ];
    // stdin stays open: when this program ends (even killed), the server sees EOF and stops.
    const child = spawn(python, args, { cwd: root, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...options.env, PYTHONUNBUFFERED: '1' } });
    child.stdin?.on('error', () => {});
    const failed = new Promise<never>((_, reject) => {
      child.on('error', (e) => reject(new Error(`can't start ${python}: ${e.message}`)));
      child.on('exit', (code) => reject(new Error(`jupyter_server exited (${code})`)));
    });
    failed.catch(() => {});
    const server = new LocalServer(child, new ServerConnection(`http://127.0.0.1:${port}`, token, options));
    if (options.onLog) {
      child.stderr?.on('data', (d: Buffer) => {
        // jupyter_server prints its URL with the token: never let it reach the log.
        for (const l of d.toString('utf8').split('\n')) if (l.trim()) options.onLog?.(redactTokens(l));
      });
    }
    const deadline = Date.now() + (options.timeoutMs ?? 60_000);
    const cancelled = new Promise<never>((_, reject) => {
      const stop = () => reject(new Cancelled('starting the Jupyter server was cancelled'));
      if (options.signal?.aborted) stop();
      else options.signal?.addEventListener('abort', stop, { once: true });
    });
    cancelled.catch(() => {});
    try {
      for (;;) {
        if (Date.now() > deadline) throw new Error('jupyter_server did not start in time');
        const ok = await Promise.race([
          server.connection.status(2000).then(
            () => true,
            () => false,
          ),
          failed,
          cancelled,
        ]);
        if (ok) return server;
        await Promise.race([new Promise((r) => setTimeout(r, 250)), failed, cancelled]);
      }
    } catch (e) {
      await server.stop();
      if (e instanceof Cancelled) throw e;
      const log = server.log;
      if (/No module named '?jupyter_server/.test(log)) {
        throw new Error(`jupyter_server isn't installed for ${python}: run \`${python} -m pip install jupyter_server ipykernel\`, or set the plugin's Python setting`);
      }
      const last = redactTokens(log.trim().split('\n').slice(-3).join(' | '));
      if (new RegExp(`port ${port} is (already in use|not available)`).test(log)) throw new PortTaken(`port ${port} is in use`);
      throw new Error(`${(e as Error).message}${last ? `: ${last}` : ''}`);
    }
  }

  /** Stop the server and its kernels (the whole process group). */
  async stop(): Promise<void> {
    if (this.#exited || this.#child.pid === undefined) return;
    const pid = this.#child.pid;
    const signal = (s: NodeJS.Signals) => {
      try {
        process.kill(-pid, s);
      } catch {
        try {
          this.#child.kill(s);
        } catch {}
      }
    };
    signal('SIGTERM');
    const exited = new Promise<void>((r) => this.#child.once('exit', () => r()));
    const timer = new Promise<void>((r) => setTimeout(r, 3000));
    await Promise.race([exited, timer]);
    if (!this.#exited) signal('SIGKILL');
  }

  /** Stop at once (process exit path: no waiting). */
  kill(): void {
    if (this.#exited || this.#child.pid === undefined) return;
    try {
      process.kill(-this.#child.pid, 'SIGKILL');
    } catch {
      try {
        this.#child.kill('SIGKILL');
      } catch {}
    }
  }
}
