// Inline suggestions without the bookkeeping: write one function
// `suggest(ctx, signal)`, and this turns its answer into the items Chad
// takes, with cancellation, a cache and rate-limit backoff.
//
// It imports only types (and `node:crypto`), so its type-stripped copy
// also runs in a plugin with no npm packages (`examples/plugins/next-edit`).

import { createHash } from 'node:crypto';
import type { Plugin } from './plugin.ts';
import type {
  DiagnosticItem,
  InlineCompletionItem,
  InlineCompletionList,
  InlineCompletionParams,
  InlineCompletionTrigger,
  Position,
  RecentEdit,
  RecentFile,
  TextEdit,
} from './protocol.ts';

/** What `suggest` is asked about. `position` counts characters (code points). */
export interface SuggestContext {
  path: string;
  languageId: string;
  version: number;
  position: Position;
  /** The whole text. */
  text: string;
  /** The text before the cursor. */
  prefix: string;
  /** The text after it. */
  suffix: string;
  trigger: InlineCompletionTrigger;
  diagnostics: DiagnosticItem[];
  recentEdits: RecentEdit[];
  recentFiles: RecentFile[];
}

interface Extras {
  /** Reported back by `edits/didShow` and `edits/didResolve`. */
  id?: string;
  /** Shown away from the cursor. */
  label?: string;
  /** One of your commands, run after it's accepted. */
  command?: { id: string; args?: unknown };
}

/**
 * Lines `startLine` up to (not including) `endLine` become `newText`
 * (`''`: deleted). A final line break in `newText` is optional, except
 * when the range takes in the file's last line: then it's taken as written.
 */
export interface LineRewrite extends Extras {
  startLine: number;
  endLine: number;
  newText: string;
}

/**
 * The same in another file. `oldText` is the text it was made against:
 * the whole file, or a part of it starting at line `oldLine` (a
 * `recentFiles` entry's `text` and `line`). `startLine` counts in the file.
 */
export interface FileRewrite extends LineRewrite {
  path: string;
  oldText: string;
  oldLine?: number;
}

/** `insert`: ghost text at the cursor. */
export type Suggestion = (Extras & { insert: string }) | LineRewrite | FileRewrite;

export type Suggest = (ctx: SuggestContext, signal: AbortSignal) => Suggestion | null | undefined | Promise<Suggestion | null | undefined>;

/** Throw it (or any error with `retryAfterMs`) to stop automatic asks for that long. */
export class RateLimited extends Error {
  retryAfterMs: number;
  constructor(retryAfterMs: number, message = 'rate limited') {
    super(message);
    this.name = 'RateLimited';
    this.retryAfterMs = retryAfterMs;
  }
}

export interface SuggestOptions {
  /** Answers kept, by text, cursor and context (default 50; 0: none). */
  cacheSize?: number;
  /** The clock, in milliseconds (tests). */
  now?: () => number;
}

export interface SuggesterHost {
  /** Chad takes changes to other files (`capabilities.inlineContext`). */
  otherFiles(): boolean;
  /** The followed document's text at `version`, for requests without `text`. */
  documentText?(path: string, version: number): string | undefined;
  log?(message: string): void;
}

const MAX_DIFF_LINES = 2_000;
const MAX_DIFF_BYTES = 200_000;
const MAX_EDITS = 50;

const splitLines = (text: string): string[] => text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));

/** UTF-16 index of `col` characters into `line`. */
function unitIndex(line: string, col: number): number {
  let i = 0;
  for (let n = 0; n < col && i < line.length; n++) i += line.codePointAt(i)! > 0xffff ? 2 : 1;
  return i;
}

function charCount(line: string): number {
  let n = 0;
  for (const _ of line) n++;
  return n;
}

/** UTF-16 index of the cursor in `text`, whose lines end in `\n` or `\r\n`. */
function cursorIndex(text: string, p: Position): number {
  let start = 0;
  for (let i = 0; i < p.line; i++) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) return text.length;
    start = nl + 1;
  }
  let end = text.indexOf('\n', start);
  if (end < 0) end = text.length;
  else if (end > start && text[end - 1] === '\r') end--;
  return start + unitIndex(text.slice(start, end), p.col);
}

interface Hunk {
  /** First old line, how many go, and what comes instead. */
  at: number;
  del: number;
  add: string[];
}

/** The changed runs between `a` and `b` (longest common subsequence). */
function diffLines(a: string[], b: string[], offset: number): Hunk[] {
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: Hunk[] = [];
  let open: Hunk | undefined;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = undefined;
      i++;
      j++;
      continue;
    }
    if (!open) out.push((open = { at: offset + i, del: 0, add: [] }));
    if (j >= b.length || (i < a.length && lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) {
      open.del++;
      i++;
    } else {
      open.add.push(b[j]!);
      j++;
    }
  }
  return out;
}

/** The smallest edit for one hunk of `old`; `text` has `\n` line ends. */
function hunkEdit(old: string[], { at, del, add }: Hunk): TextEdit {
  const n = old.length;
  const end = (line: number): Position => ({ line, col: charCount(old[line]!) });
  const start = (line: number): Position => ({ line, col: 0 });
  if (del === 0) {
    const p = at < n ? start(at) : end(n - 1);
    return { range: { start: p, end: p }, text: at < n ? `${add.join('\n')}\n` : `\n${add.join('\n')}` };
  }
  if (add.length === 0) {
    if (at + del < n) return { range: { start: start(at), end: start(at + del) }, text: '' };
    return { range: { start: at > 0 ? end(at - 1) : start(0), end: end(n - 1) }, text: '' };
  }
  const a = Array.from(old.slice(at, at + del).join('\n'));
  const b = Array.from(add.join('\n'));
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const position = (upTo: number): Position => {
    let line = at;
    let col = 0;
    for (let i = 0; i < upTo; i++) {
      if (a[i] === '\n') {
        line++;
        col = 0;
      } else col++;
    }
    return { line, col };
  };
  return { range: { start: position(p), end: position(a.length - s) }, text: b.slice(p, b.length - s).join('') };
}

/** The new lines of `old` after the rewrite, and the edits that make them. */
function rewrite(old: string[], startLine: number, endLine: number, newText: string): { lines: string[]; edits: TextEdit[] } {
  const n = old.length;
  const start = Math.max(0, Math.min(startLine, n));
  const stop = Math.max(start, Math.min(endLine, n));
  const ins = newText === '' ? [] : (stop === n ? newText : newText.replace(/\r?\n$/, '')).split(/\r?\n/);
  const lines = old.slice(0, start).concat(ins, old.slice(stop));
  const removed = old.slice(start, stop);
  let p = 0;
  while (p < removed.length && p < ins.length && removed[p] === ins[p]) p++;
  let s = 0;
  while (s < removed.length - p && s < ins.length - p && removed[removed.length - 1 - s] === ins[ins.length - 1 - s]) s++;
  const gone = removed.slice(p, removed.length - s);
  const add = ins.slice(p, ins.length - s);
  if (gone.length === 0 && add.length === 0) return { lines, edits: [] };
  const at = start + p;
  const block: Hunk = { at, del: gone.length, add };
  const size = () => Buffer.byteLength(gone.join('\n')) + Buffer.byteLength(add.join('\n'));
  let hunks = [block];
  if (gone.length && add.length && Math.max(gone.length, add.length) <= MAX_DIFF_LINES && size() <= MAX_DIFF_BYTES) {
    // Runs that keep their line count are edited line by line.
    hunks = diffLines(gone, add, at).flatMap((h) => (h.del === h.add.length ? h.add.map((line, i) => ({ at: h.at + i, del: 1, add: [line] })) : [h]));
    if (hunks.length > MAX_EDITS) hunks = [block];
  }
  return { lines, edits: hunks.map((h) => hunkEdit(old, h)) };
}

/**
 * The item Chad takes for `suggestion` (null: nothing to show). Another
 * file's change comes as `file`, whether or not Chad takes those.
 */
export function suggestionItem(ctx: Pick<SuggestContext, 'path' | 'text' | 'prefix' | 'position'>, suggestion: Suggestion): InlineCompletionItem | null {
  const extras: Partial<InlineCompletionItem> = {};
  if (suggestion.id !== undefined) extras.id = suggestion.id;
  if (suggestion.label !== undefined) extras.label = suggestion.label;
  if (suggestion.command !== undefined) extras.command = suggestion.command;
  if ('insert' in suggestion) return suggestion.insert ? { insertText: suggestion.insert, ...extras } : null;
  const other = 'path' in suggestion && suggestion.path !== ctx.path ? (suggestion as FileRewrite) : undefined;
  const source = other ? other.oldText : ctx.text;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const offset = other?.oldLine ?? 0;
  const old = splitLines(source);
  const { lines, edits } = rewrite(old, suggestion.startLine - offset, suggestion.endLine - offset, suggestion.newText);
  const before = old.join('\n');
  const after = lines.join('\n');
  if (edits.length === 0 || before === after) return null;
  const withEol = (t: string) => (eol === '\n' ? t : t.replaceAll('\n', eol));
  if (other) {
    const file = edits.map((e) => ({
      range: { start: { line: e.range.start.line + offset, col: e.range.start.col }, end: { line: e.range.end.line + offset, col: e.range.end.col } },
      text: withEol(e.text),
      expect: old.slice(e.range.start.line, e.range.end.line + 1).join('\n'),
    }));
    return { insertText: '', file: { path: other.path, edits: file }, ...extras };
  }
  // Only new text right at the cursor: ghost text.
  const head = ctx.prefix.replaceAll('\r\n', '\n');
  const tail = before.slice(head.length);
  if (after.length > before.length && before.startsWith(head) && after.startsWith(head) && after.endsWith(tail)) {
    return { insertText: withEol(after.slice(head.length, after.length - tail.length)), ...extras };
  }
  return { insertText: '', edits: edits.map((e) => ({ range: e.range, text: withEol(e.text) })), ...extras };
}

const CANCELLED = Symbol('cancelled');

/**
 * The handler of `provide/inlineCompletion` around `suggest`. A newer
 * request for the same file, or `signal` (`$/cancelRequest`), aborts it.
 * `onSuggest` wires it to a `Plugin`.
 */
export function createSuggester(suggest: Suggest, host: SuggesterHost, options: SuggestOptions = {}): (params: InlineCompletionParams, signal?: AbortSignal) => Promise<InlineCompletionList | null> {
  const size = options.cacheSize ?? 50;
  const now = options.now ?? Date.now;
  const log = host.log ?? ((m: string) => void process.stderr.write(`${m}\n`));
  const cache = new Map<string, InlineCompletionList | null>();
  const running = new Map<string, AbortController>();
  const logged = new Set<string>();
  const once = (message: string) => {
    if (logged.has(message) || logged.size >= 100) return;
    logged.add(message);
    log(message);
  };
  let limitedUntil = 0;

  return async (params, signal) => {
    if (signal?.aborted) return null;
    const context = params.context;
    const trigger = context.trigger ?? (context.triggerKind === 'invoked' ? 'invoked' : 'typed');
    const invoked = trigger === 'invoked' || context.triggerKind === 'invoked';
    // A prefetch and the request in front don't cancel each other's kind.
    const slot = `${trigger === 'prefetch' ? 'p' : 'r'}${params.path}`;
    running.get(slot)?.abort();
    running.delete(slot);
    const text = params.text ?? host.documentText?.(params.path, params.version);
    if (text === undefined) return null;
    // What else the answer may rest on (not how long ago it was).
    const seen = [context.diagnostics, context.recentEdits?.map((e) => [e.path, e.line, e.oldText, e.newText]), context.recentFiles?.map((f) => [f.path, f.line, f.text])];
    const key = createHash('sha1').update(JSON.stringify([params.path, params.languageId, params.position.line, params.position.col, seen])).update(text).digest('base64');
    if (!invoked && cache.has(key)) {
      const hit = cache.get(key)!;
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    if (!invoked && now() < limitedUntil) return null;
    const at = cursorIndex(text, params.position);
    const ctx: SuggestContext = {
      path: params.path,
      languageId: params.languageId,
      version: params.version,
      position: params.position,
      text,
      prefix: text.slice(0, at),
      suffix: text.slice(at),
      trigger,
      diagnostics: context.diagnostics ?? [],
      recentEdits: context.recentEdits ?? [],
      recentFiles: context.recentFiles ?? [],
    };
    const own = new AbortController();
    running.set(slot, own);
    const cancel = () => own.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const cancelled = new Promise<typeof CANCELLED>((resolve) => own.signal.addEventListener('abort', () => resolve(CANCELLED), { once: true }));
    try {
      const answer = await Promise.race([(async () => suggest(ctx, own.signal))(), cancelled]);
      if (answer === CANCELLED || own.signal.aborted) return null;
      let item = answer ? suggestionItem(ctx, answer) : null;
      if (item?.file && !host.otherFiles()) {
        once('suggestions in other files are dropped: this Chad has no `inlineContext` (0.8.96)');
        item = null;
      }
      const result = item ? { items: [item] } : null;
      if (size > 0) {
        cache.delete(key);
        cache.set(key, result);
        if (cache.size > size) cache.delete(cache.keys().next().value!);
      }
      return result;
    } catch (e) {
      const retry = (e as { retryAfterMs?: unknown } | null)?.retryAfterMs;
      if (typeof retry === 'number') limitedUntil = now() + retry;
      else if (!own.signal.aborted) once(`suggest failed: ${(e as Error)?.message ?? String(e)}`);
      return null;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (running.get(slot) === own) running.delete(slot);
    }
  };
}

/** Give inline suggestions from one function (`[program] inline_completion` / an `inlineCompletion` provider). */
export function onSuggest(plugin: Plugin, suggest: Suggest, options: SuggestOptions = {}): void {
  const answer = createSuggester(
    suggest,
    {
      otherFiles: () => !!plugin.hostCapabilities.inlineContext,
      documentText: (path, version) => {
        const doc = plugin.documents.get(path);
        return doc?.version === version ? doc.text : undefined;
      },
    },
    options,
  );
  plugin.onRequest('provide/inlineCompletion', (params: InlineCompletionParams, signal) => answer(params, signal));
}
