// Virtual files (Chad 0.8.84; docs/plugins/guides/virtual-files.md): serve
// a scheme's files (`[[file_systems]]` in plugin.toml) with
// `serveFileSystem`, or use any scheme's through Chad with `vfs(plugin)`
// (another plugin's or a built-in scheme needs `filesystem:<scheme>`).

import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';

import { PluginError } from './connection.ts';
import { ErrorCodes, Methods } from './protocol.ts';
import type { FsDirectory, FsErrorKind, FsExpect, FsStat } from './protocol.generated.ts';
import type { Plugin } from './plugin.ts';

export type { FsChange, FsDirectory, FsEntry, FsErrorData, FsErrorKind, FsExpect, FsFileType, FsStat } from './protocol.generated.ts';

/** Contents up to this go inline; bigger ones through the spool file Chad gives. */
export const INLINE_MAX = 4 * 1024 * 1024;

/** Throw it from a provider method: Chad shows the message with its kind. */
export function fsError(kind: FsErrorKind, message: string, uri?: string): PluginError {
  return new PluginError(message, ErrorCodes.FileSystem, { kind, uri });
}

/** The kind of a `-32015` error (from `vfs.*` or your own `fsError`); `undefined` for others. */
export function fileSystemErrorKind(error: unknown): FsErrorKind | undefined {
  const e = error as { code?: number; data?: { kind?: FsErrorKind } };
  return e?.code === ErrorCodes.FileSystem ? e.data?.kind : undefined;
}

/** Whether `error` is a file-system error (of `kind`, when given). */
export function isFileSystemError(error: unknown, kind?: FsErrorKind): boolean {
  const k = fileSystemErrorKind(error);
  return k !== undefined && (kind === undefined || k === kind);
}

/** A write Chad asks for. */
export interface WriteRequest {
  uri: string;
  bytes: Uint8Array;
  /** It may not exist yet (else `notFound`). */
  create: boolean;
  /** It may exist (else `exists`). */
  overwrite: boolean;
  /** Only over this version (else `changed`, with `conditional_writes = true`). */
  expect?: FsExpect | null;
}

/** A scheme's files. What you leave out answers `unsupported`. */
export interface FileSystemProvider {
  stat(uri: string): FsStat | Promise<FsStat>;
  readFile(uri: string): { bytes: Uint8Array; stat: FsStat } | Promise<{ bytes: Uint8Array; stat: FsStat }>;
  readDirectory?(uri: string, cursor?: string | null): FsDirectory | Promise<FsDirectory>;
  /** The new stat. Leave the old content readable when it fails. */
  writeFile?(w: WriteRequest): FsStat | Promise<FsStat>;
  createDirectory?(uri: string): void | Promise<void>;
  rename?(uri: string, newUri: string, overwrite: boolean): void | Promise<void>;
  delete?(uri: string, recursive: boolean): void | Promise<void>;
  copy?(uri: string, newUri: string, overwrite: boolean): void | Promise<void>;
  /** Send `fs/didChange` for `uri` (below it with `recursive`) until `unwatch(id)` (`watch = true`). */
  watch?(id: number, uri: string, recursive: boolean): void | Promise<void>;
  unwatch?(id: number): void | Promise<void>;
}

/** `fs/readFile`'s answer: inline base64, or written to `spool` when big. */
export function answerBytes(bytes: Uint8Array, stat: FsStat, spool?: string | null): unknown {
  if (spool && bytes.length > INLINE_MAX) {
    writeFileSync(spool, bytes);
    return { spooled: true, stat };
  }
  return { data: Buffer.from(bytes).toString('base64'), stat };
}

/** The bytes of a write or a `vfs/readFile` answer: `data`, `text` or a `spool` file. */
export function bytesOf(v: { data?: string | null; text?: string | null; spool?: string | null }): Uint8Array {
  if (typeof v.data === 'string') return Buffer.from(v.data, 'base64');
  if (typeof v.text === 'string') return Buffer.from(v.text, 'utf8');
  if (typeof v.spool === 'string') return readFileSync(v.spool);
  return new Uint8Array();
}

const unsupported = (what: string, uri: string): never => {
  throw fsError('unsupported', `${uri}: ${what} isn't supported`, uri);
};

/** Answer Chad's `fs/*` requests for your `[[file_systems]]` scheme(s) with `provider`. */
export function serveFileSystem(plugin: Plugin, provider: FileSystemProvider): void {
  plugin.onRequest(Methods.FsStat, (p) => provider.stat(p.uri));
  plugin.onRequest(Methods.FsReadDirectory, (p) => (provider.readDirectory ? provider.readDirectory(p.uri, p.cursor) : unsupported('listing', p.uri)));
  plugin.onRequest(Methods.FsReadFile, async (p) => {
    const { bytes, stat } = await provider.readFile(p.uri);
    return answerBytes(bytes, stat, p.spool);
  });
  plugin.onRequest(Methods.FsWriteFile, async (p) => {
    if (!provider.writeFile) return unsupported('writing', p.uri);
    return { stat: await provider.writeFile({ uri: p.uri, bytes: bytesOf(p), create: !!p.create, overwrite: !!p.overwrite, expect: p.expect }) };
  });
  const nothing = (f: (() => void | Promise<void>) | undefined, what: string, uri: string) => async () => {
    if (!f) return unsupported(what, uri);
    await f();
    return null;
  };
  plugin.onRequest(Methods.FsCreateDirectory, (p) => nothing(provider.createDirectory && (() => provider.createDirectory!(p.uri)), 'making folders', p.uri)());
  plugin.onRequest(Methods.FsRename, (p) => nothing(provider.rename && (() => provider.rename!(p.uri, p.newUri, !!p.overwrite)), 'renaming', p.uri)());
  plugin.onRequest(Methods.FsDelete, (p) => nothing(provider.delete && (() => provider.delete!(p.uri, !!p.recursive)), 'deleting', p.uri)());
  plugin.onRequest(Methods.FsCopy, (p) => nothing(provider.copy && (() => provider.copy!(p.uri, p.newUri, !!p.overwrite)), 'copying', p.uri)());
  plugin.onRequest(Methods.FsWatch, async (p) => {
    await provider.watch?.(p.id, p.uri, !!p.recursive);
    return null;
  });
  plugin.onRequest(Methods.FsUnwatch, async (p) => {
    await provider.unwatch?.(p.id);
    return null;
  });
}

/** `fs/didChange` sent for a burst at once (gathered for 50 ms). */
export class FsChanges {
  readonly #plugin: Plugin;
  #queued: { uri: string; type: 'created' | 'changed' | 'deleted' }[] = [];

  constructor(plugin: Plugin) {
    this.#plugin = plugin;
  }

  push(uri: string, type: 'created' | 'changed' | 'deleted'): void {
    this.#queued.push({ uri, type });
    if (this.#queued.length > 1) return;
    setTimeout(() => {
      const changes = this.#queued;
      this.#queued = [];
      if (changes.length) this.#plugin.notify(Methods.FsDidChange, { changes });
    }, 50);
  }
}

/** Files of any scheme through Chad (`vfs/*`). Errors are `-32015` (`fileSystemErrorKind`) or `-32012` (no permission). */
export function vfs(plugin: Plugin) {
  return {
    stat: (uri: string) => plugin.request<FsStat>(Methods.VfsStat, { uri }),
    readFile: async (uri: string): Promise<{ bytes: Uint8Array; stat: FsStat }> => {
      const v = await plugin.request<{ data?: string; spool?: string; stat: FsStat }>(Methods.VfsReadFile, { uri });
      return { bytes: bytesOf(v), stat: v.stat };
    },
    writeFile: async (uri: string, bytes: Uint8Array, options: { create?: boolean; overwrite?: boolean; expect?: FsExpect } = {}): Promise<FsStat> => {
      const v = await plugin.request<{ stat: FsStat }>(Methods.VfsWriteFile, { uri, data: Buffer.from(bytes).toString('base64'), create: options.create ?? true, overwrite: options.overwrite ?? true, expect: options.expect });
      return v.stat;
    },
    readDirectory: (uri: string, cursor?: string) => plugin.request<FsDirectory>(Methods.VfsReadDirectory, { uri, cursor }),
    createDirectory: (uri: string) => plugin.request<null>(Methods.VfsCreateDirectory, { uri }),
    rename: (uri: string, newUri: string, overwrite = false) => plugin.request<null>(Methods.VfsRename, { uri, newUri, overwrite }),
    delete: (uri: string, recursive = false) => plugin.request<null>(Methods.VfsDelete, { uri, recursive }),
  };
}
