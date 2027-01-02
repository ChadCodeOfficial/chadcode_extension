// JSON-RPC 2.0 over a byte stream with LSP-style `Content-Length` framing.

import type { Readable, Writable } from 'node:stream';
import { ErrorCodes, currentName } from './protocol.ts';
import type { RequestId, RpcError } from './protocol.ts';

const SEPARATOR = Buffer.from('\r\n\r\n');

/** Frame one message: `Content-Length: <bytes>\r\n\r\n<json>`. */
export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

/**
 * Splits a byte stream into messages. Handles partial chunks and several
 * messages per chunk. A header block without `Content-Length` or a body
 * that isn't JSON goes to `onError` and is skipped.
 */
export class FrameDecoder {
  #buffer: Buffer = Buffer.alloc(0);
  readonly #onMessage: (message: unknown) => void;
  readonly #onError: (error: Error) => void;

  constructor(onMessage: (message: unknown) => void, onError: (error: Error) => void = () => {}) {
    this.#onMessage = onMessage;
    this.#onError = onError;
  }

  push(chunk: Buffer | Uint8Array | string): void {
    const data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
    this.#buffer = this.#buffer.length === 0 ? data : Buffer.concat([this.#buffer, data]);
    for (;;) {
      const end = this.#buffer.indexOf(SEPARATOR);
      if (end < 0) return;
      const header = this.#buffer.subarray(0, end).toString('latin1');
      const match = /^content-length:[ \t]*(\d+)[ \t]*$/im.exec(header);
      if (!match) {
        this.#buffer = this.#buffer.subarray(end + SEPARATOR.length);
        this.#onError(new Error(`framing error: no Content-Length in header ${JSON.stringify(header)}`));
        continue;
      }
      const length = Number(match[1]);
      const start = end + SEPARATOR.length;
      if (this.#buffer.length < start + length) return; // wait for the rest
      const body = this.#buffer.subarray(start, start + length).toString('utf8');
      this.#buffer = this.#buffer.subarray(start + length);
      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch (e) {
        this.#onError(new Error(`invalid JSON: ${(e as Error).message}`));
        continue;
      }
      this.#onMessage(message);
    }
  }
}

/** Throw it from a request handler to answer with a JSON-RPC error. */
export class PluginError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(message: string, code: number = ErrorCodes.CommandFailed, data?: unknown) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
    this.data = data;
  }
}

/** The peer answered a request with an error. */
export class RemoteError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: RpcError) {
    super(error.message);
    this.name = 'RemoteError';
    this.code = error.code;
    this.data = error.data;
  }
}

/** A request got no answer in time. */
export class TimeoutError extends Error {
  constructor(method: string, timeoutMs: number) {
    super(`${method}: no answer within ${timeoutMs} ms`);
    this.name = 'TimeoutError';
  }
}

/** The connection closed before an answer arrived. */
export class ConnectionClosedError extends Error {
  constructor(message = 'connection closed') {
    super(message);
    this.name = 'ConnectionClosedError';
  }
}

export interface RequestOptions {
  /** Reject after this many milliseconds. Don't set it for `ui/pick`, `ui/input`, `ui/pickColor`, `picker/open`. */
  timeoutMs?: number;
  /** Reject (with the signal's reason) when aborted. */
  signal?: AbortSignal;
}

export type RequestHandler = (params: any, signal: AbortSignal, id: RequestId) => unknown | Promise<unknown>;
export type NotificationHandler = (params: any) => void | Promise<void>;

export interface ConnectionOptions {
  /** Framing errors, bad JSON, handler failures in notifications. Default: stderr. */
  onError?: (error: Error) => void;
  /** Runs each handler of the peer's messages: `run` must be called once. */
  around?: <T>(params: unknown, run: () => T) => T;
}

interface Pending {
  method: string;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

/** A JSON-RPC peer over a Readable/Writable pair. */
export class Connection {
  readonly #output: Writable;
  readonly #around: <T>(params: unknown, run: () => T) => T;
  readonly #onError: (error: Error) => void;
  readonly #pending = new Map<number, Pending>();
  readonly #requestHandlers = new Map<string, RequestHandler>();
  readonly #notificationHandlers = new Map<string, NotificationHandler[]>();
  readonly #anyNotification: Array<(method: string, params: unknown) => void> = [];
  readonly #incoming = new Map<RequestId, AbortController>();
  readonly #closeListeners: Array<(error?: Error) => void> = [];
  #nextId = 1;
  #closed = false;

  constructor(input: Readable, output: Writable, options: ConnectionOptions = {}) {
    this.#output = output;
    this.#onError = options.onError ?? ((e) => process.stderr.write(`[plugin-sdk] ${e.message}\n`));
    this.#around = options.around ?? ((_, run) => run());
    const decoder = new FrameDecoder((m) => this.#dispatch(m), (e) => this.#onError(e));
    input.on('data', (chunk: Buffer | string) => decoder.push(chunk));
    input.on('end', () => this.close());
    input.on('close', () => this.close());
    input.on('error', (e: Error) => this.close(e));
    output.on('error', (e: Error) => this.close(e));
    this.onNotification('$/cancelRequest', (params) => {
      this.#incoming.get(params?.id)?.abort();
    });
    // Answered in order with Chad's other messages: Chad notices within
    // seconds when the program stops handling them (a busy event loop).
    this.onNotification('$/ping', (params) => {
      this.notify('$/pong', { seq: params?.seq ?? null });
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Called once when the input ends or a stream fails. */
  onClose(listener: (error?: Error) => void): void {
    if (this.#closed) listener();
    else this.#closeListeners.push(listener);
  }

  /** Answer requests for `method`: return the result, or throw (a `PluginError` picks the code). */
  onRequest(method: string, handler: RequestHandler): void {
    this.#requestHandlers.set(currentName(method), handler);
  }

  /** Handle notifications for `method` (several handlers run in order). */
  onNotification(method: string, handler: NotificationHandler): void {
    const list = this.#notificationHandlers.get(currentName(method)) ?? [];
    list.push(handler);
    this.#notificationHandlers.set(currentName(method), list);
  }

  /** Observe every incoming notification (also those with no handler), before the handlers run. */
  onAnyNotification(listener: (method: string, params: unknown) => void): void {
    this.#anyNotification.push(listener);
  }

  /** Send a request and wait for its answer. Rejects with `RemoteError` on an error answer. */
  request<T = unknown>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.#closed) return Promise.reject(new ConnectionClosedError());
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const onAbort = () => {
        this.#pending.delete(id);
        cleanup();
        reject(options.signal?.reason instanceof Error ? options.signal.reason : new Error(`${method}: aborted`));
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.#pending.delete(id);
          cleanup();
          reject(new TimeoutError(method, options.timeoutMs!));
        }, options.timeoutMs);
      }
      if (options.signal) {
        if (options.signal.aborted) return reject(new Error(`${method}: aborted`));
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      this.#pending.set(id, { method, resolve, reject, cleanup });
      this.#send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.#closed) return;
    this.#send({ jsonrpc: '2.0', method, params });
  }

  /** Reject pending requests and stop sending. Idempotent. */
  close(error?: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      pending.cleanup();
      pending.reject(new ConnectionClosedError());
    }
    this.#pending.clear();
    for (const controller of this.#incoming.values()) controller.abort();
    this.#incoming.clear();
    for (const listener of this.#closeListeners.splice(0)) listener(error);
  }

  #send(message: unknown): void {
    if (this.#closed) return;
    try {
      this.#output.write(encodeMessage(message));
    } catch (e) {
      this.close(e as Error);
    }
  }

  #dispatch(raw: unknown): void {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      this.#onError(new Error('ignored a message that is not an object'));
      return;
    }
    const message = raw as { id?: RequestId | null; method?: unknown; params?: unknown; result?: unknown; error?: RpcError };
    const hasId = message.id !== undefined && message.id !== null;
    if (typeof message.method === 'string') {
      if (hasId) void this.#handleRequest(message.id as RequestId, message.method, message.params);
      else this.#handleNotification(message.method, message.params);
    } else if (hasId) {
      this.#handleResponse(message.id as RequestId, message);
    } else {
      this.#onError(new Error('ignored a message without method and id'));
    }
  }

  #handleResponse(id: RequestId, message: { result?: unknown; error?: RpcError }): void {
    if (typeof id !== 'number') return;
    const pending = this.#pending.get(id);
    if (!pending) return; // timed out or unknown
    this.#pending.delete(id);
    pending.cleanup();
    if (message.error) pending.reject(new RemoteError(message.error));
    else pending.resolve(message.result ?? null);
  }

  #handleNotification(method: string, params: unknown): void {
    method = currentName(method);
    for (const listener of this.#anyNotification) listener(method, params);
    for (const handler of this.#notificationHandlers.get(method) ?? []) {
      try {
        const result = this.#around(params, () => handler(params));
        if (result instanceof Promise) {
          result.catch((e) => this.#onError(new Error(`${method}: ${(e as Error)?.message ?? e}`)));
        }
      } catch (e) {
        this.#onError(new Error(`${method}: ${(e as Error)?.message ?? e}`));
      }
    }
  }

  async #handleRequest(id: RequestId, method: string, params: unknown): Promise<void> {
    method = currentName(method);
    const handler = this.#requestHandlers.get(method);
    if (!handler) {
      this.#send({ jsonrpc: '2.0', id, error: { code: ErrorCodes.MethodNotFound, message: `Unknown method ${method}` } });
      return;
    }
    const controller = new AbortController();
    this.#incoming.set(id, controller);
    try {
      const result = await this.#around(params, () => handler(params, controller.signal, id));
      this.#send({ jsonrpc: '2.0', id, result: result === undefined ? null : result });
    } catch (e) {
      const error: RpcError =
        e instanceof PluginError
          ? { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) }
          : { code: ErrorCodes.CommandFailed, message: (e as Error)?.message ?? String(e) };
      this.#send({ jsonrpc: '2.0', id, error });
    } finally {
      this.#incoming.delete(id);
    }
  }
}
