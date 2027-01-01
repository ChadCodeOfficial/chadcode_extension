// Plain `.py` files with percent-format cells (`# %%`), run on a kernel
// like VS Code's Interactive mode: where cells are, where their outputs go,
// and how those places follow the user's edits.
//
//   # %%                 a cell starts here (also `#%%`, `# %% title`)
//   # %% [markdown]      a Markdown cell: never run
//
// Lines before the first marker form a cell of their own when they hold
// code. Outputs are anchored to their cell's first line (the marker); edits
// move the anchor (`shiftLine`), and each redraw puts the block under the
// cell's last non-blank line.

import { applyChange } from '../vendor/plugin-sdk/index.ts';
import type { CodeLens, Position, TextChange } from '../vendor/plugin-sdk/index.ts';
import type { JsonObject } from './notebook.ts';
import { joinSource } from './notebook.ts';
import { stripAnsi } from './outputs.ts';

const MARKER = /^#\s?%%/;
// As the Python plugin: `[markdown]` anywhere in the title, any case.
const MARKDOWN = /^#\s?%%.*\[\s*(markdown|md)\s*\]/i;

export interface ScriptCell {
  /** The marker line; -1 for code before the first marker. */
  marker: number;
  /** First line (the marker, or 0) and last line, inclusive. */
  start: number;
  end: number;
  markdown: boolean;
}

export function isMarker(line: string): boolean {
  return MARKER.test(line);
}

/** The cells of a script's lines. */
export function scriptCells(lines: string[]): ScriptCell[] {
  const cells: ScriptCell[] = [];
  const first = lines.findIndex(isMarker);
  const pre = first < 0 ? lines.length : first;
  if (lines.slice(0, pre).some((l) => l.trim() !== '')) cells.push({ marker: -1, start: 0, end: pre - 1, markdown: false });
  for (let i = first < 0 ? lines.length : first; i < lines.length; i++) {
    if (!isMarker(lines[i])) continue;
    if (cells.length && cells[cells.length - 1].marker >= 0) cells[cells.length - 1].end = i - 1;
    cells.push({ marker: i, start: i, end: lines.length - 1, markdown: MARKDOWN.test(lines[i]) });
  }
  return cells;
}

/** The cell holding `line`, or -1. */
export function scriptCellAt(cells: ScriptCell[], line: number): number {
  let found = -1;
  cells.forEach((c, i) => {
    if (line >= c.start && line <= c.end) found = i;
  });
  return found;
}

/** A cell's code (the lines after its marker, without the blank lines and `\r`s at its end). */
export function cellCode(lines: string[], cell: ScriptCell): string {
  const code = lines.slice(cell.marker >= 0 ? cell.marker + 1 : cell.start, cell.end + 1).map((l) => l.replace(/\r$/, ''));
  while (code.length && code[code.length - 1].trim() === '') code.pop();
  return code.join('\n');
}

/** The code cells of `which` relative to cell `index` (in file order): `above` excludes it, `below` includes it. */
export function cellsFor(cells: ScriptCell[], index: number, which: 'cell' | 'above' | 'below' | 'all'): ScriptCell[] {
  const picked = which === 'all' ? cells : which === 'above' ? cells.slice(0, Math.max(0, index)) : which === 'below' ? cells.slice(Math.max(0, index)) : index >= 0 ? [cells[index]] : [];
  return picked.filter((c) => !c.markdown);
}

/**
 * Code lenses on the markers of code cells: Run Cell | Run Above (when a
 * code cell is above) | Run Below. Markdown cells and code before the first
 * marker get none (as in VS Code). From the text alone.
 */
export function scriptLenses(lines: string[]): CodeLens[] {
  const lenses: CodeLens[] = [];
  let codeAbove = false;
  for (const c of scriptCells(lines)) {
    if (c.marker >= 0 && !c.markdown) {
      const args = { line: c.marker };
      lenses.push({ line: c.marker, title: 'Run Cell', command: 'jupyter.py.run_cell', args, tooltip: 'Run this cell on its Jupyter kernel' });
      if (codeAbove) lenses.push({ line: c.marker, title: 'Run Above', command: 'jupyter.py.run_above', args, tooltip: 'Run the cells above this one' });
      lenses.push({ line: c.marker, title: 'Run Below', command: 'jupyter.py.run_below', args, tooltip: 'Run this cell and those below' });
    }
    if (!c.markdown) codeAbove = true;
  }
  return lenses;
}

/** Whether a script has `# %%` cells. */
export function hasCells(text: string): boolean {
  return /^#\s?%%/m.test(text);
}

/** The line outputs go under: the cell's last non-blank line (its marker when it has none). */
export function outputLine(lines: string[], cell: ScriptCell): number {
  for (let l = cell.end; l > cell.start; l--) if ((lines[l] ?? '').trim() !== '') return l;
  return cell.start;
}

/** Where `line` is after `change` (a change's range is in the text before it). */
export function shiftLine(line: number, change: TextChange): number {
  if (!change.range) return line;
  const { start, end } = change.range;
  const s = Math.min(start.line, end.line);
  const e = Math.max(start.line, end.line);
  const added = (change.text.match(/\n/g) ?? []).length;
  if (line > e) return line + added - (e - s);
  if (line < s) return line;
  // Text inserted at the very start of the line pushes it down.
  if (s === e && line === s) return start.col === 0 && end.col === 0 ? line + added : line;
  // The change ends on this line: what's left of it follows the new text.
  if (line === e) return s + added;
  // The line was (partly) removed: it's where the change starts.
  return s;
}

/** Whether `change` replaced the start of `line` (the line is gone or now starts with other text). */
function lineStartReplaced(line: number, change: TextChange): boolean {
  if (!change.range) return true;
  const [a, b] = ordered(change.range.start, change.range.end);
  const startsBefore = a.line < line || (a.line === line && a.col === 0);
  const endsAfter = b.line > line || (b.line === line && b.col > 0);
  return startsBefore && endsAfter;
}

function ordered(a: Position, b: Position): [Position, Position] {
  return a.line < b.line || (a.line === b.line && a.col <= b.col) ? [a, b] : [b, a];
}

/** A cell's text for matching: marker and code, trailing blanks off. */
export function cellKey(lines: string[], c: ScriptCell): string {
  const body = lines.slice(c.start, c.end + 1).map((l) => l.replace(/\s+$/, ''));
  while (body.length && body[body.length - 1] === '') body.pop();
  return `${c.marker < 0 ? '\u0000' : ''}${body.join('\n')}`;
}

/** A marker for matching: its words (a formatter respaces `#%%` to `# %%`). */
function markerKey(lines: string[], c: ScriptCell): string {
  return c.marker < 0 ? '\u0000' : lines[c.marker].replace(/\s+/g, '').toLowerCase();
}

/** Pairs [i, j] of a longest common subsequence of `a` and `b`. */
function lcs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];
  const w = m + 1;
  const t = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) out.push([i++, j++]);
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * Which new cell each old cell became: the same text first, then the same
 * marker, then (between those) by position when both sides have as many.
 */
function alignCells(a: number[], b: number[], keys: Array<[string[], string[]]>, level = 0): Array<[number, number]> {
  if (a.length === 0 || b.length === 0) return [];
  if (level === keys.length) return a.length === b.length ? a.map((x, i) => [x, b[i]]) : [];
  const [ka, kb] = keys[level];
  const pairs = lcs(
    a.map((i) => ka[i]),
    b.map((j) => kb[j]),
  );
  const out: Array<[number, number]> = [];
  let pi = -1;
  let pj = -1;
  for (const [i, j] of [...pairs, [a.length, b.length] as [number, number]]) {
    out.push(...alignCells(a.slice(pi + 1, i), b.slice(pj + 1, j), keys, level + 1));
    if (i < a.length) out.push([a[i], b[j]]);
    pi = i;
    pj = j;
  }
  return out;
}

/**
 * Move cell anchors through `changes` (in order, from the text `before`);
 * returns the text after them. Edits around a marker shift it as
 * `shiftLine` does; a change that replaces the marker's line (a formatter,
 * a checkout, a paste over the cell) finds the cell again in the new text
 * by its text or its marker, else the anchor is gone (-1). Line anchors
 * just shift.
 */
export function followChanges(anchors: Iterable<Anchor>, before: string, changes: TextChange[]): string {
  const all = [...anchors];
  let text = before;
  for (const change of changes) {
    const next = applyChange(text, change);
    const hit = all.filter((a) => a.kind === 'cell' && a.line >= 0 && lineStartReplaced(a.line, change));
    // The lines the change replaced, before and after.
    let s = 0;
    let e = 0;
    if (change.range) [{ line: s }, { line: e }] = ordered(change.range.start, change.range.end);
    const moved = new Map<number, number>();
    if (hit.length) {
      const oldLines = text.split('\n');
      const newLines = next.split('\n');
      if (!change.range) e = oldLines.length - 1;
      const added = change.range ? (change.text.match(/\n/g) ?? []).length : newLines.length - 1;
      const oldCells = scriptCells(oldLines);
      const newCells = scriptCells(newLines);
      const a = oldCells.map((_, i) => i).filter((i) => oldCells[i].start >= s && oldCells[i].start <= e);
      const b = newCells.map((_, j) => j).filter((j) => newCells[j].start >= s && newCells[j].start <= s + added);
      const keys: Array<[string[], string[]]> = [
        [oldCells.map((c) => cellKey(oldLines, c)), newCells.map((c) => cellKey(newLines, c))],
        [oldCells.map((c) => markerKey(oldLines, c)), newCells.map((c) => markerKey(newLines, c))],
      ];
      for (const [i, j] of alignCells(a, b, keys)) moved.set(oldCells[i].start, newCells[j].start);
      // The cell's text as it was, for an undo to find it again.
      for (const anchor of hit) {
        const c = oldCells.find((c) => c.start === anchor.line);
        if (c) anchor.text = cellKey(oldLines, c);
      }
    }
    for (const a of all) {
      if (a.line < 0) continue;
      if (!hit.includes(a)) a.line = shiftLine(a.line, change);
      else if (moved.has(a.line)) a.line = moved.get(a.line)!;
      // An edit of the marker line alone (retyped): it stays where it was.
      else a.line = change.range && s === e ? shiftLine(a.line, change) : -1;
    }
    text = next;
  }
  return text;
}

export interface Anchor {
  /** The cell's first line (`cell`), or the line itself (`line`). */
  line: number;
  kind: 'cell' | 'line';
  /** Order of runs: a newer one wins when two land on one cell. */
  seq: number;
  /** The cell's text (`cellKey`) when last seen: what an undo must bring back. */
  text?: string;
}

/**
 * Where each anchor's outputs go now. A cell anchor is its cell's first
 * line; one that isn't any more (the marker was deleted or edited away),
 * or that lost to a newer run of the same cell, is listed in `dropped`.
 */
export function placeOutputs(anchors: Map<string, Anchor>, lines: string[]): { lines: Map<string, number>; dropped: string[] } {
  const cells = scriptCells(lines);
  const out = new Map<string, number>();
  const dropped: string[] = [];
  const owner = new Map<number, string>();
  const last = Math.max(0, lines.length - 1);
  const sorted = [...anchors.entries()].sort((a, b) => b[1].seq - a[1].seq);
  for (const [key, a] of sorted) {
    if (a.line < 0 && a.kind === 'cell') {
      dropped.push(key);
      continue;
    }
    const line = Math.max(0, Math.min(a.line, last));
    if (a.kind === 'line') {
      a.line = line;
      out.set(key, line);
      continue;
    }
    // Edits keep a cell's anchor on its marker; elsewhere, the marker went.
    const i = cells.findIndex((c) => c.start === line);
    if (i < 0 || owner.has(i)) {
      dropped.push(key);
      continue;
    }
    owner.set(i, key);
    a.line = cells[i].start;
    a.text = cellKey(lines, cells[i]);
    out.set(key, outputLine(lines, cells[i]));
  }
  return { lines: out, dropped };
}

/** Text for the Output panel from one kernel output message (stream, result, display, error). */
export function channelText(msgType: string, content: any, count: number | null): { text: string; kind: 'stdout' | 'stderr' | 'error' } | undefined {
  switch (msgType) {
    case 'stream':
      return { text: String(content?.text ?? ''), kind: content?.name === 'stderr' ? 'stderr' : 'stdout' };
    case 'error': {
      const tb = Array.isArray(content?.traceback) ? content.traceback.join('\n') : `${content?.ename}: ${content?.evalue}`;
      return { text: `${stripAnsi(tb)}\n`, kind: 'error' };
    }
    case 'execute_result':
    case 'display_data': {
      const data = (content?.data ?? {}) as JsonObject;
      const plain = data['text/plain'] !== undefined ? joinSource(data['text/plain'] as never) : `[${Object.keys(data).join(', ')}]`;
      const prefix = msgType === 'execute_result' ? `Out[${count ?? ' '}]: ` : '';
      return { text: `${prefix}${plain}\n`, kind: 'stdout' };
    }
    default:
      return undefined;
  }
}

/** `In [n]: code` for the Output panel. */
export function channelInput(code: string, count: number | string): string {
  const head = `In [${count}]: `;
  const pad = `${' '.repeat(Math.max(0, head.length - 5))}...: `;
  return `\n${code
    .replace(/\s+$/, '')
    .split('\n')
    .map((l, i) => (i === 0 ? head : pad) + l)
    .join('\n')}\n`;
}
