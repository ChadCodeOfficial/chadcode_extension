// .py files with `# %%` cells: the jupyter-kernel service (what the Python
// plugin calls), the .py commands, outputs anchored to their cells through
// edits, and the Python plugin's python-env service (interpreter, list,
// install, changed) played by the test host.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Methods } from '../vendor/plugin-sdk/index.ts';
import type { TestHost } from '../vendor/plugin-sdk/index.ts';
import { interpreterSpecName } from '../src/pyenv.ts';
import { channelInput, placeOutputs, scriptCells, shiftLine } from '../src/scripts.ts';
import type { Anchor } from '../src/scripts.ts';
import { until } from './fake.ts';
import { SCRIPT, call, outputs, rig, rows } from './script-rig.ts';


// ------------------------------------------------------------------ pure

test('cells: markers, a code preamble, Markdown cells', () => {
  const cells = scriptCells(SCRIPT.split('\n'));
  assert.deepEqual(
    cells.map((c) => [c.marker, c.start, c.end, c.markdown]),
    [
      [-1, 0, 1, false],
      [2, 2, 4, false],
      [5, 5, 7, true],
      [8, 8, 11, false],
    ],
  );
  // Blank lines before the first marker are no cell.
  assert.equal(scriptCells(['', '# %%', 'x']).length, 1);
});

test('shiftLine: edits above move a line, edits below or on it keep it', () => {
  const at = (sl: number, sc: number, el: number, ec: number, text: string) => ({ range: { start: { line: sl, col: sc }, end: { line: el, col: ec } }, text });
  assert.equal(shiftLine(5, at(0, 0, 0, 0, 'a\nb\n')), 7); // two lines inserted above
  assert.equal(shiftLine(5, at(1, 0, 3, 0, '')), 3); // two lines deleted above
  assert.equal(shiftLine(5, at(5, 0, 5, 0, 'x\n')), 6); // a line inserted before it
  assert.equal(shiftLine(5, at(5, 4, 5, 4, '\nmore')), 5); // typing on it
  assert.equal(shiftLine(5, at(7, 0, 7, 0, 'x\n')), 5); // below
  assert.equal(shiftLine(5, at(4, 2, 5, 0, '')), 4); // joined with the line above
  assert.equal(shiftLine(5, at(3, 0, 6, 0, '')), 3); // deleted with others
  assert.equal(shiftLine(5, { text: 'all new' }), 5);
});

test('placeOutputs: under the last non-blank line; deleted cells and older runs of a cell drop', () => {
  const lines = SCRIPT.split('\n');
  const anchors = new Map<string, Anchor>([
    ['a', { line: 2, kind: 'cell', seq: 1 }],
    ['b', { line: 9, kind: 'cell', seq: 2 }], // not a cell's first line: its marker went
    ['c', { line: 8, kind: 'cell', seq: 3 }],
    ['d', { line: 8, kind: 'cell', seq: 0 }], // the same cell, older: loses
    ['l', { line: 6, kind: 'line', seq: 4 }],
  ]);
  const { lines: at, dropped } = placeOutputs(anchors, lines);
  assert.equal(at.get('a'), 3);
  assert.equal(at.get('c'), 9);
  assert.equal(at.get('l'), 6);
  assert.deepEqual(dropped.sort(), ['b', 'd']);
});

test('Output panel input echo', () => {
  assert.equal(channelInput('x = 1\nx\n', 3), '\nIn [3]: x = 1\n   ...: x\n');
});

// ------------------------------------------------------------------ service


test('runCell: answered once queued; outputs under the cell with a header; a re-run replaces them', async () => {
  const { host, path, server } = await rig();
  const r = await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  assert.deepEqual(r, { queued: true });
  const d = await outputs(host, path, (d) => /✓/.test(d[0]?.lines?.[0]?.text ?? ''));
  assert.equal(d[0].line, 3);
  assert.match(d[0].lines[0].text, /^▾ \[1\] ✓ \d/);
  assert.equal(d[0].lines[1].text, 'one');
  // The session is for the .py file, on a Python kernel.
  const session = server.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/sessions'))!;
  assert.equal(session.body.path, 'analysis.py');
  assert.deepEqual(session.body.kernel, { name: 'python3' });
  // The same cell again: one set of outputs, the new count.
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  const again = await outputs(host, path, (d) => /^▾ \[2\] ✓/.test(d[0]?.lines?.[0]?.text ?? ''));
  assert.equal(again.length, 1);
  // Another cell: its own outputs; a .py buffer is never marked modified.
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  const both = await outputs(host, path, (d) => d.length === 2 && rows(d).includes('3'));
  assert.deepEqual(
    both.map((b: any) => b.line),
    [3, 9],
  );
  assert.equal(host.isModified(path), false);
  assert.deepEqual(await call(host, 'status', { path }), { kernel: 'Python 3 (ipykernel)', state: 'idle' });
  await host.shutdown();
});

test('outputs follow edits above and inside the cell; deleting the cell drops them', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  // Two lines typed at the top.
  host.changeDocument(path, [{ range: { start: { line: 0, col: 0 }, end: { line: 0, col: 0 } }, text: 'a = 1\nb = 2\n' }]);
  let d = await outputs(host, path, (d) => d[0]?.line === 11);
  // A line added inside the cell, after its code: the block goes under it.
  host.changeDocument(path, [{ range: { start: { line: 11, col: 5 }, end: { line: 11, col: 5 } }, text: '\nc = 3' }]);
  d = await outputs(host, path, (d) => d[0]?.line === 12);
  assert.equal(d.length, 1);
  // The cell (marker and code) deleted: its outputs go.
  host.changeDocument(path, [{ range: { start: { line: 10, col: 0 }, end: { line: 13, col: 0 } }, text: '' }]);
  await outputs(host, path, (d) => d.length === 0);
  await host.shutdown();
});

test('runCode: Output panel channel, and inline at `line`; errors render like notebook errors', async () => {
  const { host, path } = await rig();
  assert.deepEqual(await call(host, 'runCode', { path, code: "print('sel')" }), { queued: true });
  await host.waitFor(Methods.OutputAppend, (p: any) => p.text === 'sel\n');
  const appended = host.notifications(Methods.OutputAppend).map((m) => m.params);
  assert.ok(appended.every((p: any) => p.channel === 'Jupyter: analysis.py'));
  assert.ok(appended.some((p: any) => p.text.includes("In [1]: print('sel')")));
  assert.ok(host.notifications(Methods.OutputShow).length >= 1);
  // Nothing inline without a line.
  assert.equal((host.decorations(path, 'outputs')?.decorations ?? []).length, 0);
  await call(host, 'runCode', { path, code: '1 / 0', line: 9 });
  const d = await outputs(host, path, (d) => rows(d).some((t: string) => t.startsWith('ZeroDivisionError')));
  assert.equal(d[0].line, 9);
  assert.match(d[0].lines[0].text, /✗/);
  assert.equal(d[0].lines[0].role, 'danger');
  await host.waitFor(Methods.OutputAppend, (p: any) => p.kind === 'error' && /ZeroDivisionError/.test(p.text));
  await host.shutdown();
});

test('interrupt, restart, clearOutputs, shutdown, status; bad calls fail cleanly', async () => {
  const { host, path, server } = await rig();
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  assert.deepEqual(await call(host, 'interrupt', { path }), { interrupted: false });
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => /running/.test(d[0]?.lines?.[0]?.text ?? ''));
  assert.deepEqual(await call(host, 'interrupt', { path }), { interrupted: true });
  await outputs(host, path, (d) => rows(d).some((t: string) => /KeyboardInterrupt/.test(t)));
  assert.deepEqual(await call(host, 'restart', { path }), { restarted: true });
  assert.equal(server.kernel.restarted, 1);
  assert.deepEqual(await call(host, 'clearOutputs', { path }), { cleared: true });
  await outputs(host, path, (d) => d.length === 0);
  assert.deepEqual(await call(host, 'shutdown', { path }), { shutdown: true });
  assert.ok(server.calls.some((c) => c.method === 'DELETE' && /\/api\/sessions\//.test(c.url)));
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  await assert.rejects(call(host, 'runCell', { path: 'relative.py', code: 'x', startLine: 0 }), /absolute path/);
  await assert.rejects(call(host, 'runCell', { path: '/a/b.ipynb', code: 'x', startLine: 0 }), /notebooks/);
  await assert.rejects(call(host, 'nope', { path }), /no method nope/);
  await host.shutdown();
});

test('a file the program never saw: its text is asked for; closing keeps the kernel', async () => {
  const { host, path, server } = await rig({ open: false });
  // Chad has it open, but the program started later.
  host.answer(Methods.EditorDocument, (p: any) => (p.path === path ? { text: SCRIPT, languageId: 'python', version: 4, positionEncoding: 'utf-16' } : null));
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  const set = await until(() => {
    const s = host.decorations(path, 'outputs');
    return s && s.decorations.some((d: any) => rows([d]).includes('one')) ? s : undefined;
  });
  assert.equal(set.version, 4);
  host.closeDocument(path);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!server.calls.some((c) => c.method === 'DELETE'));
  assert.notEqual((await call(host, 'status', { path })).kernel, null);
  await host.shutdown();
});

test('.py commands: run the cell at the cursor, skip Markdown cells, fold, clear', async () => {
  const { host, path } = await rig();
  const ctx = (line: number) => ({ file: path, cursor: { line, col: 0 }, languageId: 'python' });
  await host.execute('jupyter.py.run_cell', undefined, ctx(9));
  await outputs(host, path, (d) => rows(d).includes('3'));
  await host.execute('jupyter.py.run_cell', undefined, ctx(6));
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /Markdown cell/);
  // The code before the first marker is a cell too.
  await host.execute('jupyter.py.run_cell', undefined, ctx(0));
  await outputs(host, path, (d) => d.length === 2 && d.some((b: any) => b.line === 0));
  await host.execute('jupyter.py.fold_output', undefined, ctx(10));
  await outputs(host, path, (d) => d.some((b: any) => /^▸ \[\d\] ✓ .* · 1 output folded$/.test(b.lines?.[0]?.text ?? '')));
  await host.execute('jupyter.py.run_selection', undefined, { ...ctx(3), selection: "    print('one')" });
  await outputs(host, path, (d) => d.some((b: any) => b.line === 3 && rows([b]).includes('one')));
  await host.execute('jupyter.py.clear_outputs', undefined, ctx(0));
  await outputs(host, path, (d) => d.length === 0);
  await host.execute('jupyter.py.run_cell', undefined, { file: '/x/notes.md', cursor: { line: 0, col: 0 } });
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /not in a Python file/);
  await host.shutdown();
});

test('the Variables view shows the kernel of the .py file in front', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  host.activeEditor({ path, languageId: 'python', version: 1 });
  const items = await host.viewChildren('variables');
  assert.equal(items[0].label, 'x');
  await host.shutdown();
});

// ------------------------------------------------------------------ python-env

test("python-env: the server starts with the Python plugin's interpreter; a changed one starts new kernels", async () => {
  const calls: string[] = [];
  let active = { python: '/proj/.venv/bin/python', source: 'venv', venv: '/proj/.venv', version: '3.12.1', root: '/proj' };
  const { host, path, server, starts } = await rig({
    pyenv: (method) => {
      calls.push(method);
      if (method === 'getActive') return active;
      if (method === 'list') return { interpreters: [{ python: '/usr/bin/python3', label: 'Python 3.9 (system)', detail: '/usr/bin/python3', version: '3.9' }] };
      throw new Error(`unexpected ${method}`);
    },
  });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  assert.deepEqual(starts, ['/proj/.venv/bin/python']);
  // The user picks another interpreter in the Python plugin.
  active = { python: '/proj/other/bin/python', source: 'picked', venv: '/proj/other', version: '3.13.0', root: '/proj' };
  host.notify(Methods.ServiceNotify, { provider: 'python', service: 'python-env', method: 'changed', params: active });
  const msg = await host.waitFor(Methods.UiNotify, (p: any) => /new kernels will use Python 3\.13\.0 \(other\)/.test(p.text));
  assert.ok(msg);
  // A restart of the .py file's kernel switches it (the server keeps running).
  await call(host, 'restart', { path });
  const patch = server.calls.find((c) => c.method === 'PATCH')!;
  assert.equal(patch.body.kernel.name, interpreterSpecName('/proj/other/bin/python'));
  assert.equal(starts.length, 1);
  assert.match((await call(host, 'status', { path })).kernel, /Python 3\.13\.0 \(other\)/);
  await host.shutdown();
});

test('select kernel lists the Python environments; picking one runs ipykernel with it', async () => {
  const { host, path, server } = await rig({
    pyenv: (method) => {
      if (method === 'getActive') return { python: 'python3', version: '3.12' };
      if (method === 'list') return { interpreters: [{ python: '/envs/ds/bin/python', label: 'Python 3.11 (ds)', detail: '/envs/ds/bin/python', version: '3.11' }] };
      return null;
    },
  });
  let items: any[] = [];
  host.answer(Methods.PickerOpen, (p: any) => {
    items = p.items;
    return p.items.find((i: any) => String(i.value).startsWith('py:'))?.value ?? null;
  });
  assert.deepEqual(await call(host, 'selectKernel', { path }), { kernel: 'Python 3.11 (ds)' });
  assert.deepEqual(
    items.map((i) => i.label),
    ['Python 3 (ipykernel)', 'Python 3.11 (ds)'],
  );
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  const name = interpreterSpecName('/envs/ds/bin/python');
  const session = server.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/sessions'))!;
  assert.equal(session.body.kernel.name, name);
  const kernelJson = JSON.parse(readFileSync(join(path, '..', 'kernels', 'kernels', name, 'kernel.json'), 'utf8'));
  assert.deepEqual(kernelJson.argv.slice(0, 3), ['/envs/ds/bin/python', '-m', 'ipykernel_launcher']);
  await host.shutdown();
});

test('python-env: missing jupyter_server / ipykernel are installed through the Python plugin', async () => {
  let installed = false;
  const installs: any[] = [];
  let host!: TestHost;
  const r = await rig({
    // An older Chad: offered with a pick.
    caps: { notify: false, progress: false },
    missing: async (_python, modules) => (installed ? [] : modules),
    pyenv: (method, params) => {
      if (method === 'getActive') return { python: '/proj/.venv/bin/python', venv: '/proj/.venv', version: '3.12' };
      if (method === 'install') {
        installs.push(params);
        setTimeout(() => {
          installed = true;
          host.notify(Methods.ServiceNotify, { provider: 'python', service: 'python-env', method: 'installFinished', params: { packages: params.packages, code: 0 } });
        }, 10);
        return { started: true };
      }
      return null;
    },
  });
  host = r.host;
  host.answer(Methods.PickerOpen, (p: any) => (/needs jupyter_server and ipykernel/.test(p.title) ? 'install' : null));
  await call(host, 'runCell', { path: r.path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, r.path, (d) => rows(d).includes('3'));
  assert.deepEqual(installs, [{ packages: ['jupyter_server', 'ipykernel'] }]);
  await host.shutdown();
});

test('Chad 0.8.66: the install is offered with a notification; the server starts under a progress card', async () => {
  let installed = false;
  let host!: TestHost;
  const r = await rig({
    caps: { notify: true, progress: true },
    missing: async (_python, modules) => (installed ? [] : modules),
    pyenv: (method, params) => {
      if (method === 'getActive') return { python: '/proj/.venv/bin/python', venv: '/proj/.venv', version: '3.12' };
      if (method === 'install') {
        setTimeout(() => {
          installed = true;
          host.notify(Methods.ServiceNotify, { provider: 'python', service: 'python-env', method: 'installFinished', params: { packages: params.packages, code: 0 } });
        }, 10);
        return { started: true };
      }
      return null;
    },
  });
  host = r.host;
  host.answer(Methods.UiNotify, (p: any) => (/needs \*\*jupyter_server and ipykernel\*\*/.test(p.text) ? 'install' : null));
  await call(host, 'runCell', { path: r.path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, r.path, (d) => rows(d).includes('3'));
  assert.equal(host.requests(Methods.PickerOpen).length, 0);
  assert.deepEqual(host.requests(Methods.UiNotify)[0].params.actions.map((a: any) => a.title), ['Install', 'Not now']);
  const begin = host.notifications(Methods.UiProgressBegin)[0]?.params as any;
  assert.equal(begin?.title, 'Starting the Jupyter server');
  assert.equal(begin.cancellable, true);
  assert.ok(host.notifications(Methods.UiProgressEnd).some((m: any) => m.params.token === begin.token));
  await host.shutdown();
});

test('without the Python plugin a missing module says what to run; the run shows the error', async () => {
  const { host, path } = await rig({ missing: async () => ['ipykernel'] });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  const d = await outputs(host, path, (d) => rows(d).some((t: string) => /ipykernel isn't installed for python3/.test(t)));
  assert.match(d[0].lines[0].text, /not run/);
  assert.equal(host.requests(Methods.PickerOpen).length, 0);
  await host.shutdown();
});
