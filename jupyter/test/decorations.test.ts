import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildDecorations, cellStatus, formatDuration } from '../src/decorations.ts';
import type { BuildInput, CellRun } from '../src/decorations.ts';
import { Notebook } from '../src/notebook.ts';

const demo = readFileSync(new URL('./fixtures/demo.ipynb', import.meta.url), 'utf8');
const ALL = new Set(['highlight', 'text', 'sign', 'block', 'conceal', 'region', 'chrome']);

function build(raw: string, over: Partial<BuildInput> = {}, edit: (t: string) => string = (t) => t) {
  const nb = new Notebook(raw);
  const text = edit(nb.text());
  const cells = nb.format.parse(text);
  const keys = nb.keys(cells);
  const input: BuildInput = { cells, keys, lineCount: text.split('\n').length, kinds: ALL, runs: new Map(), outputs: nb.outputs, folded: new Set(), languageName: 'Python', ...over };
  return { nb, keys, text, ...buildDecorations(input) };
}

test('markers are concealed as whole lines; every cell gets a chrome box', () => {
  const d = build(demo);
  const lines = d.text.split('\n');
  const conceals = d.cells.filter((x) => x.kind === 'conceal') as any[];
  assert.equal(conceals.length, 4);
  for (const c of conceals) {
    assert.match(lines[c.range.start.line], /^# %%/);
    assert.deepEqual(c.range.end, { line: c.range.start.line + 1, col: 0 });
  }
  const boxes = d.cells.filter((x) => x.kind === 'chrome') as any[];
  assert.deepEqual(
    boxes.map((b) => [b.start, b.end, b.title, b.status?.text]),
    [
      [0, 7, 'Markdown', undefined],
      [8, 11, 'Python', '[1]'],
      [12, 14, 'Python', '[2]'],
      [15, 16, 'Python', '[3]'],
    ],
  );
  assert.deepEqual(boxes[1].buttons.map((b: any) => [b.title, b.command, b.args]), [['▶', 'jupyter.run_cell', { cell: 'e5f6a7b8' }]]);
  assert.deepEqual(boxes[0].buttons, []);
  assert.deepEqual(boxes[1].toolbar.map((b: any) => b.title), ['+ Code', '+ Markdown', '↑', '↓', 'Delete', 'Fold output', 'Type']);
  assert.ok(boxes.every((b) => b.buttons.length + b.toolbar.length <= 12));
});

test('markdown cells are regions with rendered rows', () => {
  const d = build(demo);
  const regions = d.cells.filter((x) => x.kind === 'region') as any[];
  assert.equal(regions.length, 1);
  assert.equal(regions[0].start, 1);
  assert.equal(regions[0].end, 7);
  assert.deepEqual(regions[0].lines[0], { text: 'DEMO NOTEBOOK', role: 'accent' });
  assert.ok(regions[0].lines.some((l: any) => l.text === '• Markdown renders in place'));
});

test('outputs: text and image blocks under the last line of their cell', () => {
  const d = build(demo);
  const [text, image, error] = d.outputs as any[];
  assert.equal(text.line, 11);
  assert.deepEqual(text.lines.map((l: any) => l.text), ['hello from the kernel', 'sum = 3', '3']);
  assert.equal(image.line, 14);
  assert.equal(image.image.rows, 5);
  assert.match(image.image.data, /^iVBOR/);
  assert.equal(error.line, 16);
  assert.ok(error.lines.every((l: any) => l.role === 'danger'));
  assert.equal(d.rows, 4 + regionsRows(d) + 3 + 5 + error.lines.length);
});

function regionsRows(d: { cells: any[] }): number {
  return d.cells.filter((x) => x.kind === 'region').reduce((n, r) => n + r.lines.length, 0);
}

test('statuses: queued, running, done, failed', () => {
  assert.deepEqual(cellStatus(undefined, null), undefined);
  assert.deepEqual(cellStatus(undefined, 3), { text: '[3]', role: 'text_muted' });
  assert.deepEqual(cellStatus({ state: 'queued' }, 3), { text: '[*] queued', role: 'text_muted' });
  assert.deepEqual(cellStatus({ state: 'running' }, 3), { text: '[*] running…', role: 'accent' });
  assert.deepEqual(cellStatus({ state: 'ok', duration: 412 }, 4), { text: '[4] ✓ 0.4 s', role: 'success' });
  assert.deepEqual(cellStatus({ state: 'error', duration: 1500 }, 5), { text: '[5] ✗ 1.5 s', role: 'danger' });
  assert.equal(formatDuration(125_000), '2 m 5 s');
  const runs = new Map<string, CellRun>([['e5f6a7b8', { state: 'running' }], ['a3b4c5d6', { state: 'error', duration: 10 }]]);
  const d = build(demo, { runs });
  const boxes = d.cells.filter((x) => x.kind === 'chrome') as any[];
  assert.equal(boxes[1].buttons[0].command, 'jupyter.interrupt');
  assert.equal(boxes[3].role, 'danger');
});

test('folded outputs show one row', () => {
  const d = build(demo, { folded: new Set(['e5f6a7b8']) });
  const first = d.outputs[0] as any;
  assert.deepEqual(first.lines, [{ text: '▸ 2 outputs folded', role: 'text_faint' }]);
  const boxes = d.cells.filter((x) => x.kind === 'chrome') as any[];
  assert.ok(boxes[1].toolbar.some((b: any) => b.title === 'Unfold output'));
});

test('row limit: outputs stop before 2,000 block rows and say so; text blocks hold at most 100 rows', () => {
  const nb = new Notebook(demo);
  const outputs = new Map(nb.outputs);
  const big = Array.from({ length: 5000 }, (_, i) => `line ${i}\n`);
  for (const key of ['e5f6a7b8', 'c9d0e1f2', 'a3b4c5d6']) outputs.set(key, { outputs: Array.from({ length: 10 }, () => ({ output_type: 'stream', name: 'stdout', text: big })), executionCount: 1 });
  const d = build(demo, { outputs, maxOutputLines: 100 });
  const blocks = d.outputs as any[];
  assert.ok(blocks.every((b) => !b.lines || b.lines.length <= 100));
  const rows = blocks.reduce((n, b) => n + (b.lines?.length ?? b.image?.rows ?? b.rows ?? 0), 0) + 4 + regionsRows(d);
  assert.ok(rows <= 2000, `${rows} rows`);
  assert.ok(d.truncated);
  assert.match(blocks[blocks.length - 1].lines[0].text, /more output than Chad shows/);
});

test('html outputs: a surface block once the panel is open, the fallback before', () => {
  const nb = new Notebook(demo);
  const outputs = new Map(nb.outputs);
  outputs.set('e5f6a7b8', { outputs: [{ output_type: 'display_data', data: { 'text/html': '<table></table>', 'text/plain': 'df' }, metadata: {} }], executionCount: 1 });
  const asked: string[] = [];
  let open = false;
  const html = (key: string, index: number) => {
    asked.push(`${key}/${index}`);
    return open ? { surface: 'p1', rows: 90 } : undefined;
  };
  let d = build(demo, { outputs, html });
  assert.deepEqual((d.outputs[0] as any).lines, [{ text: 'df', role: 'text' }]);
  open = true;
  d = build(demo, { outputs, html });
  assert.deepEqual(d.outputs[0], { id: 'out:e5f6a7b8:0', kind: 'block', line: 11, surface: 'p1', rows: 60 });
  assert.deepEqual(asked, ['e5f6a7b8/0', 'e5f6a7b8/0']);
});

test('without chrome/region support: titles on the concealed markers; without conceal: end-of-line text', () => {
  const noChrome = build(demo, { kinds: new Set(['text', 'block', 'conceal']) });
  const c = noChrome.cells.filter((x) => x.kind === 'conceal') as any[];
  assert.equal(c[1].text, '── Python [1] ──');
  assert.ok(!noChrome.cells.some((x) => x.kind === 'chrome' || x.kind === 'region'));
  const old = build(demo, { kinds: new Set(['highlight', 'text', 'sign', 'block']) });
  assert.ok(old.cells.every((x) => x.kind === 'text'));
  assert.equal(old.outputs.length, 3);
});

test('a marker on the last line is concealed by characters; code before the first marker is a cell', () => {
  const d = build(demo, {}, (t) => `import os\n${t}\n# %% id=zzz`);
  const conceals = d.cells.filter((x) => x.kind === 'conceal') as any[];
  const last = conceals[conceals.length - 1];
  assert.equal(last.range.start.line, last.range.end.line);
  const boxes = d.cells.filter((x) => x.kind === 'chrome') as any[];
  assert.deepEqual([boxes[0].start, boxes[0].end, boxes[0].title], [0, 0, 'Python']);
  assert.equal(boxes.length, 6);
});

// ------------------------------------------- a Chad with chromeFeatures

const NEW = { features: new Set(['icons', 'menu', 'insert', 'quiet', 'busy', 'outputs']), formats: new Set(['png', 'jpeg', 'gif', 'webp', 'svg']) };
const withOutputs = (outputs: unknown[]): string => JSON.stringify({ cells: [{ cell_type: 'code', id: 'c1', metadata: {}, execution_count: 1, source: 'plot(1)', outputs }], metadata: {}, nbformat: 4, nbformat_minor: 5 });
const shown = (data: object, metadata: object = {}) => [{ output_type: 'display_data', data, metadata }];

test('new look: icons, a menu and buttons between the cells', () => {
  const d = build(demo, NEW);
  const boxes = d.cells.filter((x) => x.kind === 'chrome') as any[];
  assert.deepEqual(boxes[1].buttons.map((b: any) => [b.icon, b.command]), [['play', 'jupyter.run_cell']]);
  assert.deepEqual(boxes[1].toolbar.map((b: any) => b.icon), ['arrow_up', 'arrow_down', 'add', 'trash']);
  assert.deepEqual(boxes[1].menu.map((b: any) => b.title), ['Make it Markdown', 'Change type…', 'Run this and below', 'Fold output', 'Clear all outputs']);
  assert.deepEqual(boxes[0].menu.map((b: any) => b.title), ['Make it code', 'Change type…']);
  assert.deepEqual(boxes.map((b) => [b.quiet, b.insert_above.length, b.insert_below?.length]), [[true, 2, undefined], [undefined, 2, undefined], [undefined, 2, undefined], [undefined, 2, 2]]);
  const all = boxes.flatMap((b) => [...b.buttons, ...b.toolbar, ...b.menu, ...b.insert_above, ...(b.insert_below ?? [])].map((x) => x.args.cell === b.id.slice('chrome:'.length)));
  assert.ok(all.every(Boolean), 'each names its own cell');
});

test('new look: a spinner while it runs, an error is tinted', () => {
  const d = build(demo);
  const runs = new Map<string, CellRun>([[d.keys[1], { state: 'running' }]]);
  const boxes = build(demo, { ...NEW, runs }).cells.filter((x) => x.kind === 'chrome') as any[];
  assert.equal(boxes[1].status.busy, true);
  assert.equal(boxes[1].buttons[0].icon, 'stop');
  const old = build(demo, { runs }).cells.filter((x) => x.kind === 'chrome') as any[];
  assert.equal(old[1].status.busy, undefined);
  const mixed = withOutputs([{ output_type: 'stream', name: 'stdout', text: 'before' }, { output_type: 'error', ename: 'E', evalue: 'no', traceback: ['E: no'] }, { output_type: 'stream', name: 'stdout', text: 'after' }]);
  assert.deepEqual(build(mixed, NEW).outputs.map((o: any) => [o.role, o.lines[0].text]), [[undefined, 'before'], ['danger', 'E: no'], [undefined, 'after']]);
  assert.equal(build(mixed).outputs.length, 1);
});

test('new look: pictures of every format, in their own size', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
  const only = (data: object, metadata?: object) => build(withOutputs(shown(data, metadata)), NEW).outputs.map((o: any) => o.image ?? o.lines[0].text);
  // R sends plots as SVG or JPEG too; the file has an SVG as a list of lines.
  assert.deepEqual(only({ 'image/svg+xml': [svg.slice(0, 20), svg.slice(20)], 'text/plain': 'plot' }), [{ data: svg }]);
  for (const type of ['image/jpeg', 'image/gif', 'image/webp']) assert.deepEqual(only({ [type]: 'QUJD\nREVG', 'text/plain': 'plot' }), [{ data: 'QUJDREVG' }], type);
  assert.deepEqual(only({ 'image/png': 'QUJD', 'image/svg+xml': svg }), [{ data: 'QUJD' }]);
  assert.deepEqual(only({ 'image/png': 'QUJD', 'text/html': '<img>' }), [{ data: 'QUJD' }]);
  assert.deepEqual(only({ 'image/png': 'QUJD' }, { 'image/png': { height: 180, needs_background: 'light' } }), [{ data: 'QUJD', rows: 10, background: 'light' }]);
  assert.deepEqual(only({ 'application/pdf': 'QUJD', 'text/plain': 'plot' }), ['plot']);
  assert.deepEqual(only({ 'image/svg+xml': '', 'text/plain': 'plot' }), ['plot']);
  // An older Chad shows only PNG: the text instead.
  assert.deepEqual(build(withOutputs(shown({ 'image/jpeg': 'QUJD', 'text/plain': 'plot' }))).outputs.map((o: any) => o.lines[0].text), ['plot']);
});
