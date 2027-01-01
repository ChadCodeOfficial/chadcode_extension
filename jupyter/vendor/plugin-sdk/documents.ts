// A program's copy of the documents it follows (`[process] document_changes = true`).

import { Methods } from './protocol.ts';
import type { DidChangeParams, DidOpenParams, Position, TextChange, TextEdit } from './protocol.ts';

/**
 * UTF-16 index of `p` in `text` (lines split at `\n`). Columns count code
 * points; positions past a line's end or the last line clamp to them.
 */
export function offsetAt(text: string, p: Position): number {
  let start = 0;
  for (let i = 0; i < p.line; i++) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) return text.length;
    start = nl + 1;
  }
  let lineEnd = text.indexOf('\n', start);
  if (lineEnd < 0) lineEnd = text.length;
  let index = start;
  for (let col = 0; col < p.col && index < lineEnd; col++) {
    const code = text.charCodeAt(index);
    const isPair = code >= 0xd800 && code <= 0xdbff && index + 1 < lineEnd;
    index += isPair && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
  }
  return index;
}

/** The position (line, code point column) of a UTF-16 index in `text`. */
export function positionAt(text: string, offset: number): Position {
  const end = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  for (;;) {
    const nl = text.indexOf('\n', lineStart);
    if (nl < 0 || nl >= end) break;
    line++;
    lineStart = nl + 1;
  }
  let col = 0;
  for (let i = lineStart; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i++;
    col++;
  }
  return { line, col };
}

/** Number of code points in `text`. */
export function charLength(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** Apply one change to `text`: a range is replaced; no range means the whole text. */
export function applyChange(text: string, change: TextChange): string {
  if (!change.range) return change.text;
  const a = offsetAt(text, change.range.start);
  const b = offsetAt(text, change.range.end);
  return text.slice(0, Math.min(a, b)) + change.text + text.slice(Math.max(a, b));
}

/** Apply non-overlapping edits that all refer to the same (original) text. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  const spans = edits
    .map((e) => {
      const a = offsetAt(text, e.range.start);
      const b = offsetAt(text, e.range.end);
      return { a: Math.min(a, b), b: Math.max(a, b), text: e.text };
    })
    .sort((x, y) => y.a - x.a || y.b - x.b);
  let out = text;
  for (const s of spans) out = out.slice(0, s.a) + s.text + out.slice(s.b);
  return out;
}

export interface OpenDocument {
  version: number;
  text: string;
  languageId: string;
}

export interface DocumentChangeEvent {
  path: string;
  version: number;
  text: string;
  languageId: string;
  changes: TextChange[];
}

/**
 * Mirrors documents from `document/didOpen`, `didChange` and `didClose`.
 * Needs `[process] document_changes = true` in the manifest; `Plugin`
 * feeds it for you (`plugin.documents`).
 */
export class Documents {
  readonly #docs = new Map<string, OpenDocument>();
  readonly #changeListeners = new Set<(event: DocumentChangeEvent) => void>();

  /** Handle a notification. True when it was a document one this keeps. */
  handle(method: string, params: unknown): boolean {
    const p = params as Record<string, unknown> | null;
    if (!p || typeof p.path !== 'string') return false;
    switch (method) {
      case Methods.DocumentDidOpen: {
        const open = p as unknown as DidOpenParams;
        if (typeof open.version !== 'number' || typeof open.text !== 'string') return false;
        this.#docs.set(open.path, { version: open.version, text: open.text, languageId: open.languageId });
        return true;
      }
      case Methods.DocumentDidChange: {
        const change = p as unknown as DidChangeParams;
        if (!Array.isArray(change.changes)) return false;
        const doc = this.#docs.get(change.path) ?? { version: 0, text: '', languageId: change.languageId };
        for (const c of change.changes) doc.text = applyChange(doc.text, c);
        doc.version = change.version;
        this.#docs.set(change.path, doc);
        for (const listener of [...this.#changeListeners]) {
          listener({ path: change.path, version: doc.version, text: doc.text, languageId: doc.languageId, changes: change.changes });
        }
        return true;
      }
      case Methods.DocumentDidClose:
        return this.#docs.delete(p.path);
      default:
        return false;
    }
  }

  /** The open document's version, text and language, or undefined. */
  get(path: string): OpenDocument | undefined {
    const doc = this.#docs.get(path);
    return doc && { ...doc };
  }

  has(path: string): boolean {
    return this.#docs.has(path);
  }

  paths(): string[] {
    return [...this.#docs.keys()];
  }

  /** Called after every `document/didChange` has been applied. Returns a function that unsubscribes. */
  onDidChange(listener: (event: DocumentChangeEvent) => void): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }
}
