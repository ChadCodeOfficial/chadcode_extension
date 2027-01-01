// The notebook look, built from the buffer's cells: two decoration sets.
//
// "cells":   each marker line concealed; a chrome box per cell (title,
//            status, ▶ / toolbar buttons); Markdown and raw cells as
//            rendered regions while the cursor is outside them.
// "outputs": blocks under each code cell's last line: text rows,
//            pictures, live web panels for HTML; or one row when folded.
//
// Every item has an id, stable per cell (`chrome:<key>`, `out:<key>:<n>`…),
// so a run's status or output changes can go out as decorations/update.
//
// A Chad with `capabilities.chromeFeatures` gets icon buttons, a menu and
// `+ Code` / `+ Markdown` between the cells; an older one gets text buttons.
//
// Chad's limits per document: 10,000 decorations, 20,000 block rows (2,000
// before chromeFeatures; chrome headers, gaps and region rows count), 100 rows per text block, 40 per image
// block, 60 per surface block, 500 characters per row.

import type { BlockLine, ChromeButton, ChromeDecoration, Decoration, Role } from '../vendor/plugin-sdk/index.ts';
import type { BufferCell } from './cells.ts';
import type { CellOutputs } from './notebook.ts';
import { renderMarkdown } from './markdown.ts';
import { renderOutput } from './outputs.ts';
import type { Piece } from './outputs.ts';

export const MAX_BLOCK_ROWS = 20_000;
export const OLD_MAX_BLOCK_ROWS = 2000;
export const MAX_DECORATIONS = 10_000;
export const MAX_TEXT_BLOCK_ROWS = 100;
export const MAX_SURFACE_ROWS = 60;
/** Rows left for other plugins' blocks on the same document. */
const ROW_MARGIN = 40;

/** What an output shows, once HTML went to a panel (or fell back). */
type Shown = Exclude<Piece, { kind: 'html' }> | { kind: 'surface'; surface: string; rows: number };

export type RunState = 'queued' | 'running' | 'ok' | 'error' | 'aborted';

export interface CellRun {
  state: RunState;
  /** When it started running (ms). */
  started?: number;
  /** How long it ran (ms). */
  duration?: number;
}

export interface HtmlPanel {
  /** The web panel's surface id, once it's open. */
  surface?: string;
  rows: number;
}

export interface BuildInput {
  cells: BufferCell[];
  keys: string[];
  /** Lines of the buffer (to conceal a marker that is the last line by characters). */
  lineCount: number;
  /** Decoration kinds this Chad draws (`capabilities.decorations`). */
  kinds: ReadonlySet<string>;
  /** What its boxes can do (`capabilities.chromeFeatures`); none before Chad 0.8.108. */
  features?: ReadonlySet<string>;
  /** Picture formats it shows (`capabilities.imageFormats`). */
  formats?: ReadonlySet<string>;
  runs: ReadonlyMap<string, CellRun>;
  outputs: ReadonlyMap<string, CellOutputs>;
  folded: ReadonlySet<string>;
  /** "Python", "R"… */
  languageName: string;
  /** Text outputs longer than this are cut. */
  maxOutputLines?: number;
  /** The web panel for an HTML output (cell key, output index), if HTML goes to panels. */
  html?: (key: string, index: number, html: string) => HtmlPanel | undefined;
}

export interface BuiltDecorations {
  cells: Decoration[];
  outputs: Decoration[];
  /** Block rows used (headers, regions, outputs). */
  rows: number;
  /** Some outputs were left out (row limit). */
  truncated: boolean;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)} m ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`;
}

/** The chrome status of a code cell. */
export function cellStatus(run: CellRun | undefined, count: number | null | undefined): { text: string; role: Role } | undefined {
  const n = count === null || count === undefined ? '' : `[${count}] `;
  switch (run?.state) {
    case 'queued':
      return { text: '[*] queued', role: 'text_muted' };
    case 'running':
      return { text: '[*] running…', role: 'accent' };
    case 'ok':
      return { text: `${n}✓ ${formatDuration(run.duration ?? 0)}`, role: 'success' };
    case 'error':
      return { text: `${n}✗ ${formatDuration(run.duration ?? 0)}`, role: 'danger' };
    case 'aborted':
      return { text: '✗ not run', role: 'warning' };
    default:
      return n ? { text: n.trim(), role: 'text_muted' } : undefined;
  }
}

const TITLES = { markdown: 'Markdown', raw: 'Raw' } as const;

/** What one cell's box is made of. */
interface BoxParts {
  cell: BufferCell;
  key: string;
  isBusy: boolean;
  isFolded: boolean;
  hasOutput: boolean;
  isLast: boolean;
}

/** The buttons of a box for a Chad with all of `chromeFeatures`. */
function iconBar({ cell, key, isBusy, isFolded, hasOutput, isLast }: BoxParts): Partial<ChromeDecoration> {
  const args = { cell: key };
  const isCode = cell.type === 'code';
  const icon = (name: string, title: string, command: string, more: object = {}): ChromeButton => ({ icon: name, title, command: `jupyter.${command}`, args: { ...args, ...more } });
  const entry = (title: string, command: string): ChromeButton => ({ title, command: `jupyter.${command}`, args });
  const add = (where: 'above' | 'below'): ChromeButton[] => [
    { title: '+ Code', command: `jupyter.insert_${where}`, args: { ...args, type: 'code' }, tooltip: 'Add a code cell here' },
    { title: '+ Markdown', command: `jupyter.insert_${where}`, args: { ...args, type: 'markdown' }, tooltip: 'Add a Markdown cell here' },
  ];
  const menu = [
    ...(cell.type === 'raw' ? [] : [entry(isCode ? 'Make it Markdown' : 'Make it code', 'toggle_markdown')]),
    entry('Change type…', 'change_type'),
    ...(isCode ? [{ ...entry('Run this and below', 'run_below'), separator: true }] : []),
    ...(isCode && hasOutput ? [entry(isFolded ? 'Unfold output' : 'Fold output', 'fold_output'), entry('Clear all outputs', 'clear_outputs')] : []),
  ];
  return {
    buttons: !isCode ? [] : [isBusy ? icon('stop', 'Interrupt the kernel', 'interrupt') : icon('play', 'Run cell', 'run_cell')],
    toolbar: [
      icon('arrow_up', 'Move cell up', 'move_up'),
      icon('arrow_down', 'Move cell down', 'move_down'),
      icon('add', 'Add a code cell below', 'insert_below', { type: 'code' }),
      icon('trash', 'Delete cell', 'delete_cell'),
    ],
    menu,
    insert_above: add('above'),
    ...(isLast ? { insert_below: add('below') } : {}),
    drag: { command: 'jupyter.move_to', args },
    ...(cell.type === 'markdown' ? { quiet: true } : {}),
  };
}

/** The buttons of a box for an older Chad: only text. */
function textBar({ cell, key, isBusy, isFolded }: BoxParts): Partial<ChromeDecoration> {
  const arg = { cell: key };
  const isCode = cell.type === 'code';
  return {
    buttons: !isCode
      ? []
      : [isBusy ? { title: '■', command: 'jupyter.interrupt', args: arg, tooltip: 'Interrupt the kernel' } : { title: '▶', command: 'jupyter.run_cell', args: arg, tooltip: 'Run cell (Ctrl-Enter)' }],
    toolbar: [
      { title: '+ Code', command: 'jupyter.insert_below', args: { ...arg, type: 'code' }, tooltip: 'Insert a code cell below' },
      { title: '+ Markdown', command: 'jupyter.insert_below', args: { ...arg, type: 'markdown' }, tooltip: 'Insert a Markdown cell below' },
      { title: '↑', command: 'jupyter.move_up', args: arg, tooltip: 'Move cell up' },
      { title: '↓', command: 'jupyter.move_down', args: arg, tooltip: 'Move cell down' },
      { title: 'Delete', command: 'jupyter.delete_cell', args: arg, tooltip: 'Delete cell' },
      ...(isCode ? [{ title: isFolded ? 'Unfold output' : 'Fold output', command: 'jupyter.fold_output', args: arg, tooltip: 'Fold or unfold the output' }] : []),
      { title: 'Type', command: 'jupyter.change_type', args: arg, tooltip: 'Code, Markdown or raw' },
    ],
  };
}

const NEW_LOOK = ['icons', 'menu', 'insert', 'quiet', 'busy', 'outputs'];

/** Both decoration sets for a notebook buffer. */
export function buildDecorations(input: BuildInput): BuiltDecorations {
  const { cells: list, keys, kinds } = input;
  const cells: Decoration[] = [];
  const outputs: Decoration[] = [];
  let rows = 0;
  const chrome = kinds.has('chrome');
  const conceal = kinds.has('conceal');
  const region = kinds.has('region');
  const block = kinds.has('block');
  const isNew = NEW_LOOK.every((feature) => input.features?.has(feature));
  const maxRows = (isNew ? MAX_BLOCK_ROWS : OLD_MAX_BLOCK_ROWS) - ROW_MARGIN - 1;

  list.forEach((c, i) => {
    const key = keys[i];
    const out = input.outputs.get(key);
    const run = input.runs.get(key);
    const title = c.type === 'code' ? input.languageName : TITLES[c.type];
    const status = c.type === 'code' ? cellStatus(run, out?.executionCount) : undefined;
    const busy = run?.state === 'running' || run?.state === 'queued';
    // The marker line.
    if (c.marker >= 0) {
      const whole = c.marker + 1 < input.lineCount;
      const range = whole
        ? { start: { line: c.marker, col: 0 }, end: { line: c.marker + 1, col: 0 } }
        : { start: { line: c.marker, col: 0 }, end: { line: c.marker, col: 10_000 } };
      if (conceal && chrome) cells.push({ id: `marker:${key}`, kind: 'conceal', range });
      else if (conceal) {
        // No boxes: the concealed marker shows a title row instead.
        cells.push({ id: `marker:${key}`, kind: 'conceal', range, text: `── ${title}${status ? ` ${status.text}` : ''} ──`, role: status?.role === 'danger' ? 'danger' : 'text_faint' });
        if (whole) rows++;
      } else {
        cells.push({ id: `marker:${key}`, kind: 'text', line: c.marker, text: `${title}${status ? ` ${status.text}` : ''}`, role: 'text_faint' });
      }
    }
    if (chrome) {
      const parts = { cell: c, key, isBusy: busy, isFolded: input.folded.has(key), hasOutput: !!out?.outputs.length, isLast: i === list.length - 1 };
      cells.push({
        id: `chrome:${key}`,
        kind: 'chrome',
        start: c.marker >= 0 ? c.marker : c.start,
        end: c.end,
        title,
        ...(status ? { status: isNew && busy ? { ...status, busy: true } : status } : {}),
        ...(run?.state === 'error' ? { role: 'danger' as Role } : {}),
        ...(isNew ? iconBar(parts) : textBar(parts)),
      });
      rows += !isNew ? 1 : parts.isLast ? 3 : 2;
    }
    if (region && c.type !== 'code' && c.start > c.marker) {
      const lines: BlockLine[] =
        c.type === 'markdown'
          ? renderMarkdown(c.source)
          : c.source === ''
            ? [{ text: 'Empty raw cell', role: 'text_faint' }]
            : c.source.split('\n').slice(0, 100).map((l) => ({ text: l, role: 'text_soft' as Role }));
      cells.push({ id: `region:${key}`, kind: 'region', start: c.start, end: c.end, lines });
      rows += lines.length;
    }
  });

  // One row kept for saying that outputs were left out.
  const st: OutputState = { outputs, budget: maxRows - rows, truncated: false, maxLines: input.maxOutputLines ?? 30, html: input.html, isNew, formats: input.formats };
  if (block) {
    for (let i = 0; i < list.length && !st.truncated; i++) {
      const c = list[i];
      const key = keys[i];
      const out = input.outputs.get(key);
      if (c.type !== 'code' || !out || out.outputs.length === 0) continue;
      cellOutputs(st, key, c.end, out, input.folded.has(key));
    }
  }
  const budget = st.budget;
  const truncated = st.truncated;
  if (cells.length > MAX_DECORATIONS) cells.length = MAX_DECORATIONS;
  if (outputs.length > MAX_DECORATIONS - Math.min(cells.length, MAX_DECORATIONS)) outputs.length = Math.max(0, MAX_DECORATIONS - cells.length);
  return { cells, outputs, rows: maxRows - budget + (truncated ? 1 : 0), truncated };
}

/** Where output blocks are being collected, and the rows left. */
interface OutputState {
  outputs: Decoration[];
  budget: number;
  truncated: boolean;
  maxLines: number;
  /** Chad gives pictures their own height and tints errors. */
  isNew: boolean;
  formats?: ReadonlySet<string>;
  html?: (key: string, index: number, html: string) => HtmlPanel | undefined;
}

/**
 * The blocks of one cell's outputs under `line`: text rows, images, web
 * panels; one row when folded. `header` (a `.py` cell's status) is the
 * first row, also when there are no outputs (yet).
 */
function cellOutputs(st: OutputState, key: string, line: number, out: CellOutputs, folded: boolean, header?: BlockLine): void {
  let seq = 0;
  const id = () => `out:${key}:${seq++}`;
  if (folded) {
    if (st.budget < 1) {
      st.truncated = true;
      return;
    }
    const n = out.outputs.length;
    const what = `${n} output${n === 1 ? '' : 's'} folded`;
    st.outputs.push({ id: id(), kind: 'block', line, lines: [header ? { ...header, text: `▸ ${header.text.replace(/^▾ /, '')} · ${what}` } : { text: `▸ ${what}`, role: 'text_faint' }] });
    st.budget--;
    return;
  }
  const pieces: Shown[] = [];
  out.outputs.forEach((o, n) => {
    for (const p of renderOutput(o, { maxLines: st.maxLines, html: !!st.html, formats: st.formats })) {
      if (p.kind !== 'html') pieces.push(p);
      else {
        const panel = st.html?.(key, n, p.html);
        if (panel?.surface) pieces.push({ kind: 'surface', surface: panel.surface, rows: panel.rows });
        else pieces.push(...(p.fallback as Shown[]));
      }
    }
  });
  // Consecutive text goes in one block (at most 100 rows each).
  let text: BlockLine[] = header ? [header] : [];
  let isError = false;
  const flushText = () => {
    while (text.length > 0 && !st.truncated) {
      const rows = Math.min(text.length, MAX_TEXT_BLOCK_ROWS, st.budget);
      if (rows <= 0) {
        st.truncated = true;
        break;
      }
      st.outputs.push({ id: id(), kind: 'block', line, lines: text.slice(0, rows), ...(isError ? { role: 'danger' as Role } : {}) });
      st.budget -= rows;
      text = text.slice(rows);
    }
    text = [];
  };
  for (const p of pieces) {
    if (st.truncated) break;
    const isNext = st.isNew && p.kind === 'text' && p.isError === true;
    if (isNext !== isError) {
      flushText();
      isError = isNext;
    }
    if (p.kind === 'text') text.push(...p.lines);
    else if (p.kind === 'image') {
      flushText();
      if (st.budget < p.rows) {
        st.truncated = true;
        break;
      }
      st.outputs.push({ id: id(), kind: 'block', line, image: { data: p.data, ...(st.isNew && !p.isSized ? {} : { rows: p.rows }), ...(st.isNew && p.background ? { background: p.background } : {}) } });
      st.budget -= p.rows;
    } else {
      flushText();
      const r = Math.max(1, Math.min(MAX_SURFACE_ROWS, p.rows));
      if (st.budget < r) {
        st.truncated = true;
        break;
      }
      st.outputs.push({ id: id(), kind: 'block', line, surface: p.surface, rows: r });
      st.budget -= r;
    }
  }
  flushText();
  if (st.truncated) {
    st.outputs.push({ id: `out:${key}:more`, kind: 'block', line, lines: [{ text: '… more output than Chad shows in one document (fold or clear some outputs)', role: 'warning' }] });
  }
}

/** One run's outputs in a `.py` file. */
export interface ScriptOutput {
  key: string;
  /** The line the block goes under. */
  line: number;
  out: CellOutputs;
  run: CellRun | undefined;
  folded: boolean;
}

/** The header row of a `.py` cell's outputs: `▾ [3] ✓ 0.4 s`. */
export function scriptHeader(run: CellRun | undefined, count: number | null | undefined): BlockLine {
  const status = cellStatus(run, count);
  return { text: `▾ ${status?.text ?? 'Jupyter'}`, role: status?.role === 'text_muted' ? 'text_faint' : (status?.role ?? 'text_faint') };
}

/**
 * The "outputs" set of a `.py` file: a header row (count, state, time) and
 * the outputs, rendered as in notebooks, under each run cell. Without
 * block decorations: the status as text at the end of the line.
 */
export function buildScriptOutputs(input: { entries: ScriptOutput[]; kinds: ReadonlySet<string>; features?: ReadonlySet<string>; formats?: ReadonlySet<string>; maxOutputLines?: number; html?: (key: string, index: number, html: string) => HtmlPanel | undefined }): Decoration[] {
  const outputs: Decoration[] = [];
  if (!input.kinds.has('block')) {
    for (const e of input.entries) {
      const status = cellStatus(e.run, e.out.executionCount);
      if (status) outputs.push({ id: `out:${e.key}:0`, kind: 'text', line: e.line, text: status.text, role: status.role });
    }
    return outputs;
  }
  const isNew = NEW_LOOK.every((feature) => input.features?.has(feature));
  const st: OutputState = { outputs, budget: (isNew ? MAX_BLOCK_ROWS : OLD_MAX_BLOCK_ROWS) - ROW_MARGIN - 1, truncated: false, maxLines: input.maxOutputLines ?? 30, html: input.html, isNew, formats: input.formats };
  const entries = [...input.entries].sort((a, b) => a.line - b.line);
  for (const e of entries) {
    if (st.truncated) break;
    cellOutputs(st, e.key, e.line, e.out, e.folded, scriptHeader(e.run, e.out.executionCount));
  }
  if (outputs.length > MAX_DECORATIONS) outputs.length = MAX_DECORATIONS;
  return outputs;
}
