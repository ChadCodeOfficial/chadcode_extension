// Cells as Vim text objects (`ic` / `ac`, `ij` / `aj`) and cell errors as problems on
// the failing line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Methods } from '../vendor/plugin-sdk/index.ts';
import { ERROR_SET, errorDiagnostics, errorLine } from '../src/errors.ts';
import { cellObject, scriptCellLines } from '../src/textobject.ts';
import { kernelTooltip } from '../src/jupyter.ts';
import { call, rig } from './script-rig.ts';
import { until } from './fake.ts';

test('errorLine: the last frame of this run’s cell, any IPython', () => {
  const tb = ['\x1b[0;31mZeroDivisionError\x1b[0m Traceback', 'Cell \x1b[0;32mIn[3], line 4\x1b[0m\n----> 4 f()', 'Cell \x1b[0;32mIn[2], line 2\x1b[0m, in f()', 'Cell In[3], line 2, in g()'];
  assert.equal(errorLine(tb, 3), 2);
  assert.equal(errorLine(tb, 2), 2);
  assert.equal(errorLine(tb, 9), undefined);
  assert.equal(errorLine(tb, null), 2);
  assert.equal(errorLine(['Input In [5], in <cell line: 7>()'], 5), 7);
  assert.equal(errorLine(['  Cell In[1], line 1\n    x = (\n        ^', 'SyntaxError: incomplete input'], 1), 1);
  assert.equal(errorLine(['KeyboardInterrupt'], 1), undefined);
});

test('errorDiagnostics: on the failing line, else the cell’s first; the plugin’s own errors are not problems', () => {
  const lines = ['# %%', 'x = 1', '  y = x / 0', '', '# %%', 'z'];
  const err = (traceback: string[]) => [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero', traceback }];
  const [d] = errorDiagnostics([{ codeStart: 1, codeEnd: 3, outputs: err(['Cell In[1], line 2']), executionCount: 1 }], lines);
  assert.deepEqual(d.range, { start: { line: 2, col: 2 }, end: { line: 2, col: 11 } });
  assert.equal(d.message, 'ZeroDivisionError: division by zero');
  assert.equal(d.severity, 'error');
  // Past the cell's end (edited since): its first line.
  assert.equal(errorDiagnostics([{ codeStart: 1, codeEnd: 3, outputs: err(['Cell In[1], line 9']), executionCount: 1 }], lines)[0].range.start.line, 1);
  assert.equal(errorDiagnostics([{ codeStart: 1, codeEnd: 3, outputs: err([]), executionCount: 1 }], lines)[0].range.start.line, 1);
  assert.deepEqual(errorDiagnostics([{ codeStart: 1, codeEnd: 3, outputs: [{ output_type: 'error', ename: 'Jupyter', evalue: 'died', traceback: [] }], executionCount: null }], lines), []);
  assert.deepEqual(errorDiagnostics([{ codeStart: 1, codeEnd: 3, outputs: [{ output_type: 'stream', text: 'hi' }], executionCount: 1 }], lines), []);
});

test('cellObject: ac is the marker and the cell, ic its code without trailing blanks; counts; code before the first marker', () => {
  const lines = ['import x', '', '# %% a', 'one', 'two', '', '# %% b', 'three'];
  const cells = [
    { marker: -1, code: 0, end: 1 },
    { marker: 2, code: 3, end: 5 },
    { marker: 6, code: 7, end: 7 },
  ];
  const r = (start: number, end: number) => ({ range: { start: { line: start, col: 0 }, end: { line: end, col: 0 } }, linewise: true });
  assert.deepEqual(cellObject(cells, lines, 4, false, 1), r(2, 6));
  assert.deepEqual(cellObject(cells, lines, 2, true, 1), r(3, 5));
  assert.deepEqual(cellObject(cells, lines, 3, false, 2), r(2, 8));
  assert.deepEqual(cellObject(cells, lines, 7, true, 5), r(7, 8));
  assert.deepEqual(cellObject(cells, lines, 1, false, 1), r(0, 2));
  assert.deepEqual(cellObject(cells, lines, 0, true, 1), r(0, 1));
  assert.equal(cellObject([], lines, 0, true, 1), null);
  assert.equal(cellObject([{ marker: 0, code: 1, end: 0 }], ['# %%'], 0, true, 1), null);
});

test('provide/textObject: ic / ac (and ij / aj) in a .py file, answered from memory within Vim’s budget', async () => {
  const { host, path } = await rig();
  const ask = (line: number, inner: boolean) => host.vim<any>(Methods.ProvideTextObject, { object: 'cell', path, languageId: 'python', version: 1, at: { line, col: 0 }, inner, count: 1 });
  // SCRIPT: 0 import math, 2 # %% first, 3 print('one'), 5 # %% [markdown], 8 #%% second, 9 1 + 2.
  assert.deepEqual((await ask(3, false))?.range, { start: { line: 2, col: 0 }, end: { line: 5, col: 0 } });
  assert.deepEqual((await ask(3, true))?.range, { start: { line: 3, col: 0 }, end: { line: 4, col: 0 } });
  assert.deepEqual((await ask(9, true))?.range, { start: { line: 9, col: 0 }, end: { line: 10, col: 0 } });
  assert.equal(await host.vim(Methods.ProvideTextObject, { object: 'cell', path: '/elsewhere.py', languageId: 'python', version: 1, at: { line: 0, col: 0 }, inner: true, count: 1 }), null);
  // The `j` alias is the same object.
  assert.deepEqual((await host.vim<any>(Methods.ProvideTextObject, { object: 'cell_j', path, languageId: 'python', version: 1, at: { line: 3, col: 0 }, inner: true, count: 1 }))?.range, { start: { line: 3, col: 0 }, end: { line: 4, col: 0 } });
  await host.shutdown();
});

test('scriptCellLines: none without a # %% marker, so ic stays Chad’s class object', () => {
  assert.deepEqual(scriptCellLines(['class A:', '    x = 1']), []);
  assert.deepEqual(scriptCellLines([]), []);
  assert.deepEqual(scriptCellLines(['import x', '# %%', 'y']), [
    { marker: -1, code: 0, end: 0 },
    { marker: 1, code: 2, end: 2 },
  ]);
});

test('a failed cell is a problem on its failing line until the cell runs again', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: "print('one')\nraise_here()", startLine: 2, endLine: 4 });
  const errs = await until(() => {
    const d = host.diagnostics(path, ERROR_SET);
    return d.length ? d : undefined;
  });
  // The cell's marker is line 2; its code's line 2 is buffer line 4.
  assert.equal(errs[0].range.start.line, 4);
  assert.match(errs[0].message, /^NameError: /);
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 4 });
  await until(() => (host.diagnostics(path, ERROR_SET).length === 0 ? true : undefined));
  await host.shutdown();
});

test('the kernel item’s tooltip is Markdown naming the kernel, its state, where and the menu', () => {
  const t = kernelTooltip('Python 3.12', 'python3', 'idle', 'this computer', 'a.ipynb');
  assert.match(t, /^\*\*Python 3\.12\*\* · idle/);
  assert.match(t, /Interrupt, Restart, Select kernel, Shut down/);
});
