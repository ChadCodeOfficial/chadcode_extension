// Language helpers on `languageServer/request` (the server Chad already
// runs; only for open files). Positions in and out are in characters; a
// server without the feature gives empty lists.

import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Plugin } from './plugin.ts';
import type { Position, PositionEncoding, Range, Severity, TextEdit } from './protocol.ts';

export interface Location {
  path: string;
  range: Range;
}

export interface DocumentSymbol {
  name: string;
  /** LSP's `SymbolKind` number. */
  kind: number;
  /** The whole declaration. */
  range: Range;
  /** Its name. */
  selectionRange: Range;
  /** The symbol it's inside. */
  container?: string;
}

export interface ImportFix {
  title: string;
  kind: string;
  preferred: boolean;
  changes: Array<{ path: string; edits: TextEdit[] }>;
}

export interface FixDiagnostic {
  range: Range;
  message: string;
  severity?: Severity;
  source?: string;
  code?: string;
}

interface LspRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

const units = (ch: string, encoding: PositionEncoding): number => (encoding === 'utf-32' ? 1 : encoding === 'utf-16' ? ch.length : Buffer.byteLength(ch));

/** A character column as the server counts it, and back; unchanged without the line. */
function encodeColumn(line: string | undefined, col: number, encoding: PositionEncoding): number {
  if (line === undefined) return col;
  let out = 0;
  let n = 0;
  for (const ch of line) {
    if (n++ >= col) break;
    out += units(ch, encoding);
  }
  return out;
}

function decodeColumn(line: string | undefined, character: number, encoding: PositionEncoding): number {
  if (line === undefined) return character;
  let used = 0;
  let col = 0;
  for (const ch of line) {
    if (used >= character) break;
    used += units(ch, encoding);
    col++;
  }
  return col;
}

/** The largest closed file read for its columns. */
const MAX_READ = 5 * 1024 * 1024;

/** Actions asked about with `codeAction/resolve`, at most. */
const MAX_RESOLVES = 20;

async function readClosed(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_READ) return undefined;
    return (await readFile(path, 'utf8')).replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
}

/** The lines of a file, open or on disk, or undefined. */
async function linesOf(plugin: Plugin, path: string): Promise<string[] | undefined> {
  let text = plugin.documents.get(path)?.text;
  if (text === undefined) {
    try {
      text = (await plugin.document(path))?.text;
    } catch {
      // Not answered: the disk, below.
    }
    // Chad answers for open files only; servers point at others.
    text ??= await readClosed(path);
  }
  return text?.split('\n').map((l) => l.replace(/\r$/, ''));
}

/** Converts ranges of several files, reading each once. */
function converter(plugin: Plugin, encoding: PositionEncoding): (path: string, range: LspRange) => Promise<Range> {
  const files = new Map<string, Promise<string[] | undefined>>();
  return async (path, range) => {
    let lines = files.get(path);
    if (!lines) files.set(path, (lines = linesOf(plugin, path)));
    const all = await lines;
    const at = (p: LspRange['start']): Position => ({ line: p.line, col: decodeColumn(all?.[p.line], p.character, encoding) });
    return { start: at(range.start), end: at(range.end) };
  };
}

async function ask(plugin: Plugin, path: string, method: string, params: Record<string, unknown>, position?: Position) {
  try {
    // With `position`, Chad fills `textDocument` too.
    return await plugin.languageServerRequest({ path, method, params, ...(position ? { position } : {}) });
  } catch {
    return null;
  }
}

const pathOfUri = (uri: unknown): string | undefined => {
  try {
    return typeof uri === 'string' && uri.startsWith('file:') ? fileURLToPath(uri) : undefined;
  } catch {
    return undefined;
  }
};

async function locations(plugin: Plugin, path: string, method: string, params: Record<string, unknown>, position: Position): Promise<Location[]> {
  const reply = await ask(plugin, path, method, params, position);
  if (!reply?.result) return [];
  const convert = converter(plugin, reply.positionEncoding);
  const out: Location[] = [];
  for (const l of [reply.result].flat() as any[]) {
    const file = pathOfUri(l?.uri ?? l?.targetUri);
    const range: LspRange | undefined = l?.range ?? l?.targetSelectionRange;
    if (file && range) out.push({ path: file, range: await convert(file, range) });
  }
  return out;
}

/** Where the symbol at `position` is defined. */
export function definition(plugin: Plugin, path: string, position: Position): Promise<Location[]> {
  return locations(plugin, path, 'textDocument/definition', {}, position);
}

/** Where the symbol at `position` is used. */
export function references(plugin: Plugin, path: string, position: Position, options: { includeDeclaration?: boolean } = {}): Promise<Location[]> {
  return locations(plugin, path, 'textDocument/references', { context: { includeDeclaration: options.includeDeclaration ?? false } }, position);
}

/** The symbols of a file, outer ones before those inside them. */
export async function documentSymbols(plugin: Plugin, path: string): Promise<DocumentSymbol[]> {
  const reply = await ask(plugin, path, 'textDocument/documentSymbol', {}, { line: 0, col: 0 });
  if (!Array.isArray(reply?.result)) return [];
  const convert = converter(plugin, reply.positionEncoding);
  const out: DocumentSymbol[] = [];
  const add = async (s: any, container: string | undefined): Promise<void> => {
    const range: LspRange | undefined = s?.range ?? s?.location?.range;
    if (!range || typeof s.name !== 'string') return;
    const owner = container ?? (s.containerName || undefined);
    const symbol: DocumentSymbol = { name: s.name, kind: s.kind, range: await convert(path, range), selectionRange: await convert(path, s.selectionRange ?? range) };
    if (owner !== undefined) symbol.container = owner;
    out.push(symbol);
    for (const child of s.children ?? []) await add(child, s.name);
  };
  for (const s of reply.result as unknown[]) await add(s, undefined);
  return out;
}

const SEVERITY: Record<Severity, number> = { error: 1, warning: 2, info: 3, hint: 4 };

/**
 * The server's import fixes for `range`: its `quickfix` and
 * `source.addMissingImports` code actions with an edit, asking for the edit
 * (`codeAction/resolve`) where the server holds it back. Pass the problems
 * there (`ctx.diagnostics`); most servers need them.
 */
export async function importFixes(plugin: Plugin, path: string, range: Range, diagnostics: FixDiagnostic[] = []): Promise<ImportFix[]> {
  const lines = await linesOf(plugin, path);
  const request = (encoding: PositionEncoding) => {
    const at = (p: Position) => ({ line: p.line, character: encodeColumn(lines?.[p.line], p.col, encoding) });
    const lsp = (r: Range) => ({ start: at(r.start), end: at(r.end) });
    const list = diagnostics.map((d) => ({ range: lsp(d.range), message: d.message, severity: SEVERITY[d.severity ?? 'error'], source: d.source, code: d.code }));
    return ask(plugin, path, 'textDocument/codeAction', { range: lsp(range), context: { diagnostics: list, only: ['quickfix', 'source.addMissingImports'] } }, range.start);
  };
  // LSP's default; asked again when the server counts another way.
  let reply = await request('utf-16');
  if (reply && reply.positionEncoding !== 'utf-16') reply = await request(reply.positionEncoding);
  if (!reply || !Array.isArray(reply.result)) return [];
  const convert = converter(plugin, reply.positionEncoding);
  const out: ImportFix[] = [];
  let resolves = 0;
  for (const action of reply.result as any[]) {
    const kind: unknown = action?.kind;
    if (typeof kind !== 'string' || action.disabled || !['quickfix', 'source.addMissingImports'].some((k) => kind === k || kind.startsWith(`${k}.`))) continue;
    let edit = action.edit;
    // rust-analyzer: only `data`. A bare command has neither.
    if (!edit && (action.data !== undefined || !action.command) && resolves < MAX_RESOLVES) {
      resolves++;
      edit = ((await ask(plugin, path, 'codeAction/resolve', action))?.result as any)?.edit;
    }
    if (!edit) continue;
    const files: Array<[unknown, any[]]> = edit.documentChanges
      ? // Creating, renaming and deleting files isn't a text edit: those actions are left out.
        edit.documentChanges.map((c: any) => [c.textDocument?.uri, c.edits])
      : Object.entries(edit.changes ?? {});
    const changes: ImportFix['changes'] = [];
    for (const [uri, edits] of files) {
      const file = pathOfUri(uri);
      if (!file || !Array.isArray(edits)) break;
      const converted: TextEdit[] = [];
      for (const e of edits) converted.push({ range: await convert(file, e.range), text: e.newText });
      changes.push({ path: file, edits: converted });
    }
    if (changes.length && changes.length === files.length) out.push({ title: action.title, kind, preferred: action.isPreferred === true, changes });
  }
  return out;
}

/** A file's `file:` URI, as language servers name it. */
export function fileUri(path: string): string {
  return pathToFileURL(path).href;
}
