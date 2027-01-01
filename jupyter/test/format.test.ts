import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CellFormat, cellAt } from '../src/cells.ts';
import { NBFORMAT_STYLE, RawNumber, detectStyle, parseJson, stringifyJson } from '../src/json.ts';
import { Notebook, splitLines } from '../src/notebook.ts';
import { chadBuffer } from './fake.ts';

const demo = readFileSync(new URL('./fixtures/demo.ipynb', import.meta.url), 'utf8');

/** A notebook file as nbformat writes it. */
function nbFile(cells: object[], extra: object = {}, minor = 5): string {
  return stringifyJson({ cells, metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } }, nbformat: 4, nbformat_minor: minor, ...extra } as never);
}

const code = (id: string, source: string, outputs: object[] = [], count: number | null = null) => ({ cell_type: 'code', execution_count: count, id, metadata: {}, outputs, source: splitLines(source) });
const md = (id: string, source: string) => ({ cell_type: 'markdown', id, metadata: {}, source: splitLines(source) });

/** Read, let Chad hold it, write: the file content. */
function roundTrip(raw: string, edit: (text: string) => string = (t) => t): { nb: Notebook; out: string; text: string } {
  const nb = new Notebook(raw);
  const text = edit(chadBuffer(`${nb.text()}\n`));
  return { nb, out: nb.write(text), text };
}

test('an unchanged text writes the file back byte for byte', () => {
  assert.equal(roundTrip(demo).out, demo);
  // Also when something else forces a rewrite: the serializer reproduces nbformat's style.
  const nb = new Notebook(demo);
  nb.dirty = true;
  assert.equal(nb.write(nb.text()), demo);
});

test('the buffer text: percent markers with ids, markdown prefixed', () => {
  const nb = new Notebook(demo);
  const lines = nb.text().split('\n');
  assert.equal(lines[0], '# %% [markdown] id=a1b2c3d4');
  assert.equal(lines[1], '# # Demo notebook');
  assert.equal(lines[2], '#');
  assert.ok(lines.includes('# %% id=e5f6a7b8'));
  assert.ok(lines.includes("print('hello from the kernel')"));
  assert.equal(nb.languageId, 'python');
});

test('edits merge into the right cell and keep outputs, metadata and the rest', () => {
  const { out } = roundTrip(demo, (t) => t.replace('1 / 0', '2 / 1'));
  const before = JSON.parse(demo);
  const after = JSON.parse(out);
  assert.deepEqual(after.cells[3].source, ['2 / 1']);
  assert.deepEqual(after.cells[3].outputs, before.cells[3].outputs);
  after.cells[3].source = before.cells[3].source;
  assert.deepEqual(after, before);
  // Only that line changed in the file.
  const diff = out.split('\n').filter((l, i) => l !== demo.split('\n')[i]);
  assert.deepEqual(diff, ['    "2 / 1"']);
});

test('new cells get new ids; deleted cells take their outputs with them', () => {
  const raw = nbFile([code('aaaa', 'x = 1', [{ name: 'stdout', output_type: 'stream', text: ['hi\n'] }], 1), code('bbbb', 'y = 2', [], 2)]);
  const { out } = roundTrip(raw, (t) => `${t.replace(/# %% id=aaaa\nx = 1\n/, '')}\n# %%\nz = 3\n# %% [markdown]\n# Hello`);
  const nb = JSON.parse(out);
  assert.equal(nb.cells.length, 3);
  assert.equal(nb.cells[0].id, 'bbbb');
  assert.deepEqual(nb.cells[1].source, ['z = 3']);
  assert.match(nb.cells[1].id, /^[0-9a-f]{12}$/);
  assert.equal(nb.cells[1].execution_count, null);
  assert.deepEqual(nb.cells[1].outputs, []);
  assert.deepEqual(Object.keys(nb.cells[1]), ['cell_type', 'execution_count', 'id', 'metadata', 'outputs', 'source']);
  assert.deepEqual(nb.cells[2], { cell_type: 'markdown', id: nb.cells[2].id, metadata: {}, source: ['Hello'] });
  assert.ok(!out.includes('"hi\\n"'));
});

test('a duplicated cell (yac p) gets a new id; the original keeps its own and its outputs', () => {
  const raw = nbFile([code('aaaa', 'x = 1', [{ name: 'stdout', output_type: 'stream', text: ['hi\n'] }], 1)]);
  const nb = new Notebook(raw);
  const text = chadBuffer(`${nb.text()}\n`);
  const doubled = `${text}\n${text}`;
  const cells = nb.format.parse(doubled);
  const keys = nb.keys(cells);
  assert.equal(keys[0], 'aaaa');
  assert.notEqual(keys[1], 'aaaa');
  // The same buffer cell keeps its made-up key.
  assert.deepEqual(nb.keys(nb.format.parse(doubled)), keys);
  const out = JSON.parse(nb.write(doubled));
  assert.equal(out.cells.length, 2);
  assert.equal(out.cells[0].id, 'aaaa');
  assert.equal(out.cells[1].id, keys[1]);
  assert.equal(out.cells[0].outputs.length, 1);
  assert.equal(out.cells[1].outputs.length, 0);
  // Writing again: same ids, nothing new.
  assert.equal(nb.write(doubled), nb.raw);
});

test('markdown prefixing round trips any line, also ones that look like markers', () => {
  const src = '# Title\n\n#no space\n  indented\n%% not a marker\n# %% in markdown\n';
  const f = new CellFormat('#');
  const lines = f.encode('markdown', src);
  assert.deepEqual(lines, ['# # Title', '#', '# #no space', '#   indented', '## %% not a marker', '# # %% in markdown', '#']);
  assert.equal(f.decode('markdown', lines), src);
  const codeSrc = '# %% looks like a marker\n## %% too\nx = 1';
  const enc = f.encode('code', codeSrc);
  assert.deepEqual(enc, ['## %% looks like a marker', '### %% too', 'x = 1']);
  assert.equal(f.decode('code', enc), codeSrc);
  // A whole notebook with such cells: one cell each, byte-identical round trip.
  const raw = nbFile([md('m1', src), code('c1', codeSrc)]);
  const nb = new Notebook(raw);
  assert.equal(nb.format.parse(nb.text()).length, 2);
  assert.equal(roundTrip(raw).out, raw);
  nb.dirty = true;
  assert.equal(nb.write(nb.text()), raw);
});

test('markdown lines typed without the prefix are kept as they are', () => {
  const raw = nbFile([md('m1', 'one')]);
  const out = JSON.parse(roundTrip(raw, (t) => `${t}\ntwo, no prefix\n# three`).out);
  assert.deepEqual(out.cells[0].source, ['one\n', 'two, no prefix\n', 'three']);
});

test('raw cells', () => {
  const raw = nbFile([{ cell_type: 'raw', id: 'r1', metadata: { format: 'text/latex' }, source: ['\\section{A}\n', '\n', 'b'] }]);
  const nb = new Notebook(raw);
  assert.equal(nb.text(), '# %% [raw] id=r1\n# \\section{A}\n#\n# b');
  assert.equal(roundTrip(raw).out, raw);
  const out = JSON.parse(roundTrip(raw, (t) => t.replace('# b', '# c')).out);
  assert.deepEqual(out.cells[0], { cell_type: 'raw', id: 'r1', metadata: { format: 'text/latex' }, source: ['\\section{A}\n', '\n', 'c'] });
});

test('empty cells, trailing newlines and an empty notebook survive', () => {
  const raw = nbFile([code('a', ''), code('b', 'x\n'), md('c', '')]);
  const nb = new Notebook(raw);
  const cells = nb.format.parse(nb.text());
  assert.equal(cells.length, 3);
  assert.equal(cells[0].start, 1);
  assert.equal(cells[1].source, 'x\n');
  assert.equal(roundTrip(raw).out, raw);
  nb.dirty = true;
  assert.equal(nb.write(chadBuffer(`${nb.text()}\n`)), raw);
  const empty = nbFile([]);
  assert.equal(new Notebook(empty).text(), '');
  assert.equal(roundTrip(empty).out, empty);
  // Typing into an empty notebook makes a code cell.
  assert.deepEqual(JSON.parse(roundTrip(empty, () => 'print(1)').out).cells[0].source, ['print(1)']);
});

test('CRLF files, unicode and emoji', () => {
  const lf = nbFile([md('m', 'Ünïcödé — 日本語 🎉🧪'), code('c', 'print("😀")\ns = "\u2028"')], { metadata: { title: 'naïve ☃' } });
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.equal(roundTrip(crlf).out, crlf);
  const { out } = roundTrip(crlf, (t) => t.replace('😀', '🙂'));
  assert.ok(out.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(out));
  assert.match(out, /print\(\\"🙂\\"\)/);
  assert.ok(out.includes('日本語 🎉🧪'));
  // Emoji in a cell: columns count code points (cellAt is line-based).
  const nb = new Notebook(lf);
  const cells = nb.format.parse(nb.text());
  assert.equal(cellAt(cells, 1), 0);
  assert.equal(cellAt(cells, 3), 1);
});

test('sources with CRLF inside strings compare equal after Chad normalizes them', () => {
  const raw = nbFile([code('c', 'a\r\nb')]);
  const nb = new Notebook(raw);
  const text = nb.text().replace(/\r\n/g, '\n');
  nb.dirty = true;
  assert.equal(nb.write(text), raw);
});

test('ensure_ascii files stay escaped, numbers keep their spelling, keys keep their order', () => {
  const raw = '{\n  "nbformat": 4,\n  "nbformat_minor": 2,\n  "metadata": {"x": 1.0, "y": 1e-7, "2": "b", "1": "a", "z": 12345678901234567890},\n  "cells": [\n    {\n      "cell_type": "markdown",\n      "metadata": {},\n      "source": "caf\\u00e9"\n    }\n  ]\n}';
  const style = detectStyle(raw);
  assert.equal(style.indent, '  ');
  assert.equal(style.ensureAscii, true);
  assert.equal(style.finalNewline, false);
  const v = parseJson(raw) as any;
  assert.ok(v.metadata.x instanceof RawNumber);
  const nb = new Notebook(raw);
  assert.equal(nb.text().split('\n')[1], '# café');
  const out = nb.write(nb.text().replace('café', 'cafés'));
  assert.ok(out.includes('"source": "caf\\u00e9s"'));
  assert.ok(out.includes('"x": 1.0'));
  assert.ok(out.includes('"y": 1e-7'));
  assert.ok(out.includes('12345678901234567890'));
  assert.ok(out.indexOf('"2"') < out.indexOf('"1"'));
  // No ids in a 4.2 notebook: none are added.
  assert.ok(!out.includes('"id"'));
  assert.ok(!out.endsWith('\n'));
});

test('a notebook without cell ids gets keys on the markers only', () => {
  const raw = nbFile([{ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: ['a'] }], {}, 4);
  const nb = new Notebook(raw);
  assert.match(nb.text(), /^# %% id=c0[0-9a-f]{4}\na$/);
  assert.equal(roundTrip(raw).out, raw);
  const out = nb.write(`${nb.text()}\n# %%\nb`);
  assert.ok(!out.includes('"id"'));
  assert.equal(JSON.parse(out).cells.length, 2);
});

test('changing a cell type keeps its id and metadata', () => {
  const raw = nbFile([code('c', '# x', [{ name: 'stdout', output_type: 'stream', text: ['o'] }], 4)]);
  const nb = new Notebook(raw);
  const out = JSON.parse(nb.write('# %% [markdown] id=c\n# # x'));
  assert.deepEqual(out.cells[0], { cell_type: 'markdown', id: 'c', metadata: {}, source: ['# x'] });
});

test('non-python kernels: language id and comment character', () => {
  const r = nbFile([code('c', 'x <- 1')], { metadata: { kernelspec: { display_name: 'R', language: 'R', name: 'ir' } } });
  const nbR = new Notebook(r);
  assert.equal(nbR.languageId, 'r');
  assert.equal(nbR.text(), '# %% id=c\nx <- 1');
  const scala = nbFile([md('m', 'hi'), code('c', 'val x = 1')], { metadata: { language_info: { name: 'scala' } } });
  const nbS = new Notebook(scala);
  assert.equal(nbS.languageId, 'scala');
  assert.equal(nbS.text(), '// %% [markdown] id=m\n// hi\n// %% id=c\nval x = 1');
  assert.equal(roundTrip(scala).out, scala);
});

test('invalid JSON or a non-notebook throws; an empty file is a new notebook', () => {
  assert.throws(() => new Notebook('{"cells": ['), /line 1/);
  assert.throws(() => new Notebook('[1, 2]'), /not a notebook/);
  assert.throws(() => new Notebook('{"cells": 3}'), /not a notebook/);
  const nb = new Notebook('');
  assert.equal(nb.text(), '');
  const out = JSON.parse(nb.write('print(1)'));
  assert.equal(out.nbformat, 4);
  assert.equal(out.cells[0].cell_type, 'code');
  assert.equal(stringifyJson(out, NBFORMAT_STYLE).endsWith('}\n'), true);
});

test('outputs added by a kernel are written on the next save', () => {
  const raw = nbFile([code('aaaa', 'print(1)')]);
  const nb = new Notebook(raw);
  const o = nb.outputs.get('aaaa')!;
  o.outputs.push({ name: 'stdout', output_type: 'stream', text: ['1\n'] });
  o.executionCount = 7;
  nb.dirty = true;
  const out = JSON.parse(nb.write(nb.text()));
  assert.equal(out.cells[0].execution_count, 7);
  assert.deepEqual(out.cells[0].outputs, [{ name: 'stdout', output_type: 'stream', text: ['1\n'] }]);
});

test('made-up keys are the same every time a notebook is read', () => {
  const raw = nbFile([{ cell_type: 'code', execution_count: 1, metadata: {}, outputs: [], source: ['a'] }, { cell_type: 'code', execution_count: 1, metadata: {}, outputs: [], source: ['a'] }], {}, 4);
  const a = new Notebook(raw).text();
  assert.equal(new Notebook(raw).text(), a);
  const keys = [...a.matchAll(/id=(\S+)/g)].map((m) => m[1]);
  assert.equal(new Set(keys).size, 2);
});
