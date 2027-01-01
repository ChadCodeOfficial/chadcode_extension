// Markdown rendering, output conversion and ANSI handling.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inline, renderMarkdown, wrap } from '../src/markdown.ts';
import { OutputCollector, imageRows, pngSize, renderOutput, settleLine, stripAnsi, storedData, textLines } from '../src/outputs.ts';
import { readFileSync } from 'node:fs';

const demo = JSON.parse(readFileSync(new URL('./fixtures/demo.ipynb', import.meta.url), 'utf8'));
const png = demo.cells[2].outputs[0].data['image/png'] as string;

test('markdown: headings, text, bullets, quotes, code, rules, tables', () => {
  const rows = renderMarkdown('# Title\n\nSome **bold** and `code` and [a link](http://x).\nSame paragraph.\n\n## Sub\n- one\n  - nested\n1. first\n- [x] done\n\n> quoted *text*\n\n```python\nx = 1\n```\n---\n| a | bb |\n|---|---|\n| 1 | 2 |');
  const t = rows.map((r) => `${r.role}:${r.text}`);
  assert.deepEqual(t, [
    'accent:TITLE',
    'text_ghost:═════',
    'undefined:',
    'text:Some bold and code and a link. Same paragraph.',
    'undefined:',
    'accent:Sub',
    'text_ghost:───',
    'text:• one',
    'text:  • nested',
    'text:1. first',
    'text:• ☑ done',
    'undefined:',
    'text_muted:│ quoted text',
    'undefined:',
    'text_soft:  x = 1',
    'text_ghost:────────────────────────────────────────',
    'label:a │ bb',
    'text_ghost:──┼───',
    'text:1 │ 2',
  ]);
});

test('markdown: wrapping, empty cells, row cap, inline html', () => {
  assert.deepEqual(wrap('aaa bbb ccc', 7), ['aaa bbb', 'ccc']);
  assert.deepEqual(renderMarkdown(''), [{ text: 'Empty Markdown cell', role: 'text_faint' }]);
  const many = renderMarkdown(Array.from({ length: 300 }, (_, i) => `- item ${i}`).join('\n'), { maxRows: 50 });
  assert.equal(many.length, 50);
  assert.equal(many[49].text, '… 251 more lines');
  assert.equal(inline('a<br>b <span>c</span> ![pic](x.png) &amp; ~~d~~'), 'a b c [image: pic] & d');
  const long = renderMarkdown('word '.repeat(200), { width: 40 });
  assert.ok(long.every((r) => r.text.length <= 40));
  assert.equal(renderMarkdown('Title\n====\ntext')[0].text, 'Title');
});

test('ANSI escapes, carriage returns and backspaces', () => {
  assert.equal(stripAnsi('\x1b[0;31mred\x1b[0m \x1b[38;5;241mgrey\x1b[39m \x1b]8;;http://x\x07link\x1b]8;;\x07'), 'red grey link');
  assert.equal(settleLine('10%\r20%\r30%'), '30%');
  assert.equal(settleLine('abc\rxy'), 'xyc');
  assert.equal(settleLine('ab\x08c'), 'ac');
  assert.deepEqual(textLines('a\tb\r\nc\n'), ['a   b', 'c']);
});

test('png size and image rows', () => {
  assert.deepEqual(pngSize(png), { width: 160, height: 90 });
  assert.equal(imageRows(png), 5);
  assert.equal(imageRows(png, { 'image/png': { height: 2000 } }), 40);
  assert.equal(pngSize('bm90IGEgcG5n'), null);
  assert.equal(imageRows('bm90IGEgcG5n'), 10);
});

test('outputs: stream, result, image, error, html, markdown, cuts', () => {
  const [stream, result] = demo.cells[1].outputs;
  assert.deepEqual(renderOutput(stream), [{ kind: 'text', lines: [{ text: 'hello from the kernel', role: 'text' }, { text: 'sum = 3', role: 'text' }] }]);
  assert.deepEqual(renderOutput(result), [{ kind: 'text', lines: [{ text: '3', role: 'text' }] }]);
  const [img] = renderOutput(demo.cells[2].outputs[0]);
  assert.equal(img.kind, 'image');
  assert.equal(img.kind === 'image' && img.rows, 5);
  const [err] = renderOutput(demo.cells[3].outputs[0]);
  assert.ok(err.kind === 'text' && err.lines.every((l) => l.role === 'danger' && !l.text.includes('\x1b')));
  assert.ok(err.kind === 'text' && err.lines.some((l) => l.text === 'ZeroDivisionError: division by zero'));
  const html = { output_type: 'display_data', data: { 'text/html': ['<table><tr><td>1</td></tr></table>'], 'text/plain': ['df'] }, metadata: {} };
  const [h] = renderOutput(html, { html: true });
  assert.equal(h.kind, 'html');
  assert.deepEqual(renderOutput(html), [{ kind: 'text', lines: [{ text: 'df', role: 'text' }] }]);
  assert.deepEqual(renderOutput({ output_type: 'display_data', data: { 'text/html': '<p>only</p><p>html</p>' } }), [{ kind: 'text', lines: [{ text: 'only', role: 'text' }, { text: 'html', role: 'text' }] }]);
  assert.equal((renderOutput({ output_type: 'display_data', data: { 'text/markdown': '# Hi' } })[0] as any).lines[0].text, 'HI');
  const long = renderOutput({ output_type: 'stream', name: 'stderr', text: Array.from({ length: 50 }, (_, i) => `l${i}\n`).join('') }, { maxLines: 10 });
  assert.equal((long[0] as any).lines.length, 10);
  assert.deepEqual((long[0] as any).lines[9], { text: '… 41 more lines', role: 'text_faint' });
  assert.equal((long[0] as any).lines[0].role, 'warning');
  const wide = renderOutput({ output_type: 'stream', name: 'stdout', text: 'x'.repeat(2000) });
  assert.equal([...(wide[0] as any).lines[0].text].length, 500);
});

test('collector: streams merge, clear_output(wait), update_display_data, stored form', () => {
  const c = new OutputCollector();
  c.handle('stream', { name: 'stdout', text: 'a\n' });
  c.handle('stream', { name: 'stdout', text: 'b' });
  c.handle('stream', { name: 'stderr', text: 'e\n' });
  assert.deepEqual(c.outputs, [
    { name: 'stdout', output_type: 'stream', text: ['a\n', 'b'] },
    { name: 'stderr', output_type: 'stream', text: ['e\n'] },
  ]);
  assert.equal(c.handle('clear_output', { wait: true }), false);
  assert.equal(c.outputs.length, 2);
  c.handle('display_data', { data: { 'text/plain': 'one\ntwo', 'image/png': 'AAAA' }, metadata: {}, transient: { display_id: 'd1' } });
  assert.equal(c.outputs.length, 1);
  assert.deepEqual(c.outputs[0], { data: { 'image/png': 'AAAA', 'text/plain': ['one\n', 'two'] }, metadata: {}, output_type: 'display_data' });
  assert.ok(c.handle('update_display_data', { data: { 'text/plain': 'three' }, metadata: {}, transient: { display_id: 'd1' } }));
  assert.deepEqual(c.outputs[0].data, { 'text/plain': ['three'] });
  c.handle('execute_result', { data: { 'text/plain': '3' }, metadata: {}, execution_count: 4 });
  assert.deepEqual(Object.keys(c.outputs[1]), ['data', 'execution_count', 'metadata', 'output_type']);
  c.handle('error', { ename: 'E', evalue: 'v', traceback: ['t'] });
  assert.deepEqual(c.outputs[2], { ename: 'E', evalue: 'v', output_type: 'error', traceback: ['t'] });
  c.handle('clear_output', { wait: false });
  assert.equal(c.outputs.length, 0);
  assert.deepEqual(storedData({ 'application/json': { a: 1 }, 'text/html': '<b>\n</b>' }), { 'application/json': { a: 1 }, 'text/html': ['<b>\n', '</b>'] });
});

test('streams: many small writes merge in linear time, into the same lines as one write', () => {
  const c = new OutputCollector();
  const pieces: string[] = [];
  for (let i = 0; i < 20_000; i++) pieces.push(i % 3 === 0 ? `part ${i} ` : `line ${i}\n`);
  const t = Date.now();
  for (const text of pieces) c.handle('stream', { name: 'stdout', text });
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  const one = new OutputCollector();
  one.handle('stream', { name: 'stdout', text: pieces.join('') });
  assert.deepEqual(c.outputs, one.outputs);
  // A stored output (text as one string) keeps merging.
  const stored = new OutputCollector([{ name: 'stdout', output_type: 'stream', text: 'a\nb' }]);
  stored.handle('stream', { name: 'stdout', text: 'c\nd\n' });
  assert.deepEqual(stored.outputs[0].text, ['a\n', 'bc\n', 'd\n']);
});

test('a huge stream renders only what it shows (a run redraws it often)', () => {
  const big = Array.from({ length: 1_000_000 }, (_, i) => `step ${i} \x1b[32mok\x1b[0m\r\n`).join('');
  const t = Date.now();
  const [piece] = renderOutput({ output_type: 'stream', name: 'stdout', text: big } as any, { maxLines: 30 });
  assert.ok(Date.now() - t < 40, `${Date.now() - t} ms`);
  assert.ok(piece.kind === 'text');
  assert.equal(piece.lines.length, 30);
  assert.equal(piece.lines[0].text, 'step 0 ok');
  assert.equal(piece.lines[29].text, '… 999971 more lines');
  // Around the limit: the same as rendering every line.
  for (const text of ['a\nb\nc', 'a\nb\nc\n', 'a\nb\nc\nd', 'a\nb\nc\nd\n', 'a\r\nb\r\nc\r\nd\r\ne', '\n\n\n\n', 'x']) {
    const lines = textLines(text);
    const want = lines.length > 3 ? [...lines.slice(0, 2), `… ${lines.length - 2} more lines`] : lines;
    const [p] = renderOutput({ output_type: 'stream', name: 'stdout', text } as any, { maxLines: 3 });
    assert.deepEqual(p.kind === 'text' && p.lines.map((l) => l.text), want, JSON.stringify(text));
  }
});
