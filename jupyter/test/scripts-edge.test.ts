// Edge cases of `.py` files with `# %%` cells: anchoring through edits
// (whole-buffer replaces, deleted cells), the jupyter-kernel service's
// params, kernels that die or never start, concurrent first runs, the
// Python plugin's installs, and cleanup at shutdown.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ErrorCodes, Methods } from '../vendor/plugin-sdk/index.ts';
import { interpreterSpecName } from '../src/pyenv.ts';
import { isMarker, scriptCells } from '../src/scripts.ts';
import { sleep, until } from './fake.ts';
import { SCRIPT, call, outputs, rig, rows } from './script-rig.ts';

const header = (d: any[], line: number) => d.find((b: any) => b.line === line)?.lines?.[0]?.text ?? '';

// ------------------------------------------------------------------ anchoring

test('deleting a whole cell (its marker to the next marker) drops its outputs, never moves them to the next cell', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => rows(d).includes('one'));
  // Lines 2..4 go: line 2 is now the Markdown cell's marker.
  host.changeDocument(path, [{ range: { start: { line: 2, col: 0 }, end: { line: 5, col: 0 } }, text: '' }]);
  await outputs(host, path, (d) => d.length === 0);
  await host.shutdown();
});

test('a whole-buffer replace (format on save, git checkout) keeps outputs on their cells', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => d.length === 2 && rows(d).includes('3') && rows(d).includes('one'));
  // A formatter: two blank lines after the imports, `1 + 2` respaced; sent as the whole text.
  const formatted = ['import math', '', '', '# %% first', "print('one')", '', '', '# %% [markdown]', '# Notes', '', '', '#%% second', '1+2', ''].join('\n');
  host.changeDocument(path, [{ text: formatted }]);
  let d = await outputs(host, path, (d) => d.length === 2 && d[0].line === 4 && d[1].line === 12);
  assert.ok(rows([d[0]]).includes('one'));
  assert.ok(rows([d[1]]).includes('3'));
  // The same as a range over everything.
  const lines = formatted.split('\n');
  const back = SCRIPT;
  host.changeDocument(path, [{ range: { start: { line: 0, col: 0 }, end: { line: lines.length - 1, col: lines.at(-1)!.length } }, text: back }]);
  d = await outputs(host, path, (d) => d.length === 2 && d[0].line === 3 && d[1].line === 9);
  // A checkout that removed the first cell: only the second's outputs stay.
  const checkout = ['import math', '', '#%% second', '1 + 2', ''].join('\n');
  host.changeDocument(path, [{ text: checkout }]);
  d = await outputs(host, path, (d) => d.length === 1 && d[0].line === 3);
  assert.ok(rows(d).includes('3'));
  await host.shutdown();
});

test('editing the marker text keeps the outputs; editing the marker away drops them; a marker typed inside splits the cell', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  // `#%% second` → `#%% second cell`.
  host.changeDocument(path, [{ range: { start: { line: 8, col: 10 }, end: { line: 8, col: 10 } }, text: ' cell' }]);
  await sleep(20);
  assert.equal((await outputs(host, path, (d) => d.length === 1))[0].line, 9);
  // A new marker typed after the code: the block stays under the first half.
  host.changeDocument(path, [{ range: { start: { line: 10, col: 0 }, end: { line: 10, col: 0 } }, text: '# %% new\nx = 1' }]);
  await sleep(20);
  assert.equal((await outputs(host, path, (d) => d.length === 1))[0].line, 9);
  // Undo of that (the range it made, removed).
  host.changeDocument(path, [{ range: { start: { line: 10, col: 0 }, end: { line: 11, col: 5 } }, text: '' }]);
  await sleep(20);
  assert.equal((await outputs(host, path, (d) => d.length === 1))[0].line, 9);
  // `#%%` deleted from the marker: not a cell any more.
  host.changeDocument(path, [{ range: { start: { line: 8, col: 0 }, end: { line: 8, col: 3 } }, text: '' }]);
  await outputs(host, path, (d) => d.length === 0);
  await host.shutdown();
});

test('outputs that arrive after their cell was deleted are not shown anywhere', async () => {
  const { host, path, server } = await rig();
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => /running/.test(d[0]?.lines?.[0]?.text ?? ''));
  host.changeDocument(path, [{ range: { start: { line: 5, col: 0 }, end: { line: 11, col: 0 } }, text: '' }]);
  await outputs(host, path, (d) => d.length === 0);
  server.kernel.interrupt();
  await sleep(50);
  assert.equal(host.decorations(path, 'outputs')!.decorations.length, 0);
  await host.shutdown();
});

test('CRLF text: markers and Markdown cells are found', () => {
  const lines = '# %% a\r\nx = 1\r\n# %% [markdown]\r\n# hi\r\n'.split('\n');
  assert.deepEqual(
    scriptCells(lines).map((c) => [c.start, c.end, c.markdown]),
    [
      [0, 1, false],
      [2, 4, true],
    ],
  );
});

test('Markdown cells as the Python plugin sees them: any case, spaces in the brackets', () => {
  assert.ok(isMarker('#%%'));
  for (const m of ['# %% [Markdown]', '# %%[ markdown ]', '# %% notes [MARKDOWN]']) assert.equal(scriptCells([m, 'text'])[0].markdown, true, m);
  assert.equal(scriptCells(['# %% [raw]', 'x'])[0].markdown, false);
});

test('many cells, many edits: placing stays fast', async () => {
  const text = Array.from({ length: 2000 }, (_, i) => `# %% cell ${i}\nx${i} = ${i}\n`).join('');
  const { host, path } = await rig();
  host.changeDocument(path, [{ text }]);
  for (let i = 0; i < 30; i++) await call(host, 'runCell', { path, code: `x${i * 60}`, startLine: i * 120, endLine: i * 120 + 2 });
  await outputs(host, path, (d) => d.length === 30 && d.every((b: any) => /✓/.test(b.lines?.[0]?.text ?? '')));
  const t = Date.now();
  for (let i = 0; i < 300; i++) host.changeDocument(path, [{ range: { start: { line: 0, col: 0 }, end: { line: 0, col: 0 } }, text: '\n' }]);
  await outputs(host, path, (d) => d.length === 30 && d[0].line === 301);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
  await host.shutdown();
});

// ------------------------------------------------------------------ service params

test('bad params: lines out of range or not whole numbers, endLine before startLine, code not a string', async () => {
  const { host, path } = await rig();
  const bad = async (method: string, params: unknown, re: RegExp) =>
    assert.rejects(call(host, method, params), (e: any) => {
      assert.equal(e.code, ErrorCodes.InvalidParams, e.message);
      assert.match(e.message, re);
      return true;
    });
  await bad('runCell', { path, code: 'x', startLine: -1 }, /startLine/);
  await bad('runCell', { path, code: 'x', startLine: 2.5 }, /startLine/);
  await bad('runCell', { path, code: 'x', startLine: 99 }, /startLine/);
  await bad('runCell', { path, code: 'x', startLine: 8, endLine: 3 }, /endLine/);
  await bad('runCell', { path, code: 7, startLine: 2 }, /code/);
  await bad('runCode', { path, code: 'x', line: -3 }, /line/);
  await bad('runCode', { path, code: 'x', line: 1e9 }, /line/);
  await bad('runCode', { path, code: null }, /code/);
  await bad('status', null, /path/);
  await bad('status', { path: '/x/notes.txt' }, /\.py/);
  await assert.rejects(call(host, 'nope', { path }), (e: any) => e.code === ErrorCodes.MethodNotFound);
  // Nothing started for any of them.
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  await host.shutdown();
});

test('a run on a line no cell holds (blank lines before the first marker) still shows its outputs', async () => {
  const { host, path } = await rig();
  const text = ['', '', '# %%', '1 + 2', ''].join('\n');
  host.changeDocument(path, [{ text }]);
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 0, endLine: 1 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  await host.shutdown();
});

test('concurrent calls run in the order they came, also while the file is fetched', async () => {
  const { host, path, server } = await rig({ open: false });
  let first = true;
  host.answer(Methods.EditorDocument, async () => {
    if (first) {
      first = false;
      await sleep(40);
    }
    return { text: SCRIPT, languageId: 'python', version: 1, positionEncoding: 'utf-16' };
  });
  await Promise.all([call(host, 'runCell', { path, code: "print('A')", startLine: 2, endLine: 5 }), call(host, 'runCell', { path, code: "print('B')", startLine: 8, endLine: 12 })]);
  await outputs(host, path, (d) => rows(d).includes('A') && rows(d).includes('B'));
  const order = server.kernel.requests.filter((r) => r.header.msg_type === 'execute_request' && !r.content.silent).map((r) => r.content.code);
  assert.deepEqual(order, ["print('A')", "print('B')"]);
  await host.shutdown();
});

test('re-run while still running: one block, queued then replaced; the older run is hidden', async () => {
  const { host, path, server } = await rig();
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => /running/.test(header(d, 3)));
  await call(host, 'runCell', { path, code: "print('again')", startLine: 2, endLine: 5 });
  const d = await outputs(host, path, (d) => rows(d).includes('again'));
  assert.equal(d.filter((b: any) => /^▾/.test(b.lines?.[0]?.text ?? '')).length, 1);
  server.kernel.interrupt();
  await sleep(30);
  const after = host.decorations(path, 'outputs')!.decorations as any[];
  assert.ok(!rows(after).some((t: string) => /KeyboardInterrupt/.test(t)));
  await host.shutdown();
});

// ------------------------------------------------------------------ kernel lifecycle

test('a kernel that dies mid-run: the run ends with an error, the next one runs', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: 'DIE', startLine: 2, endLine: 5 });
  const d = await outputs(host, path, (d) => rows(d).some((t: string) => /kernel died/.test(t)));
  assert.doesNotMatch(header(d, 3), /running|queued/);
  await host.waitFor(Methods.UiNotify, (p: any) => /kernel died/.test(p.text));
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  await host.shutdown();
});

test('interrupt, restart, status while the kernel is starting and when it failed to start', async () => {
  const { host, path } = await rig({
    startLocal: async () => {
      await sleep(30);
      throw new Error('boom');
    },
  });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  assert.deepEqual(await call(host, 'interrupt', { path }), { interrupted: false });
  assert.deepEqual(await call(host, 'restart', { path }), { restarted: false });
  await outputs(host, path, (d) => rows(d).some((t: string) => /boom/.test(t)));
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  assert.deepEqual(await call(host, 'interrupt', { path }), { interrupted: false });
  await host.shutdown();
});

test('restart during a run ends it; shutdown then run again starts a new kernel', async () => {
  const { host, path, server } = await rig();
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => /running/.test(header(d, 3)));
  assert.deepEqual(await call(host, 'restart', { path }), { restarted: true });
  await outputs(host, path, (d) => /not run/.test(header(d, 3)));
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => /^▾ \[1\] ✓/.test(header(d, 9)));
  assert.deepEqual(await call(host, 'shutdown', { path }), { shutdown: true });
  assert.deepEqual(await call(host, 'shutdown', { path }), { shutdown: false });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await until(() => server.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/sessions')).length === 2);
  await host.shutdown();
});

test('first runs of two files at once start one server; files outside the project with one name get their own sessions', async () => {
  const { host, path, server, starts } = await rig({
    startLocal: async (_python, server) => {
      await sleep(20);
      return { connection: server.connection, stop: async () => {}, kill: () => {} };
    },
  });
  const out = mkdtempSync(join(tmpdir(), 'chad-jupyter-out-'));
  const paths = [join(out, 'a', 'util.py'), join(out, 'b', 'util.py')];
  for (const p of paths) {
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, '# %%\n1 + 2\n');
    host.openDocument(p, '# %%\n1 + 2\n', 'python');
  }
  await Promise.all([path, ...paths].map((p) => call(host, 'runCell', { path: p, code: '1 + 2', startLine: 0, endLine: 2 })));
  for (const p of paths) await outputs(host, p, (d) => rows(d).includes('3'));
  assert.equal(starts.length, 1);
  const sessions = server.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/sessions')).map((c) => c.body.path);
  assert.equal(sessions.length, 3);
  assert.equal(new Set(sessions).size, 3, `sessions: ${sessions}`);
  await host.shutdown();
});

test('closing a file while its cell runs: later outputs go nowhere; reopened, it runs again', async () => {
  const { host, path, server } = await rig();
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => /running/.test(header(d, 3)));
  host.closeDocument(path);
  server.kernel.interrupt();
  await sleep(30);
  host.openDocument(path, SCRIPT, 'python');
  await sleep(30);
  assert.equal((host.decorations(path, 'outputs')?.decorations ?? []).filter((d: any) => rows([d]).some((t: string) => /KeyboardInterrupt/.test(t))).length, 0);
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  await host.shutdown();
});

test('HTML outputs without the browser plugin: their text', async () => {
  const { host, path } = await rig({ caps: { services: true, surfacePlaces: ['block'] } });
  await call(host, 'runCell', { path, code: "html", startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => rows(d).includes('hi'));
  await host.shutdown();
});

// ------------------------------------------------------------------ python-env

test('python-env: an install of other packages finishing is not ours; a failed install says so', async () => {
  let host!: Awaited<ReturnType<typeof rig>>['host'];
  let installed = false;
  const r = await rig({
    missing: async (_p, modules) => (installed ? [] : modules),
    pyenv: (method) => (method === 'getActive' ? { python: '/proj/.venv/bin/python', version: '3.12' } : method === 'install' ? { started: true } : null),
    // An older Chad: offered with a pick.
    caps: { notify: false, progress: false },
  });
  host = r.host;
  host.answer(Methods.PickerOpen, () => 'install');
  const finished = (packages: string[], code: unknown) => host.notify(Methods.ServiceNotify, { provider: 'python', service: 'python-env', method: 'installFinished', params: { packages, code } });
  await call(host, 'runCell', { path: r.path, code: '1 + 2', startLine: 8, endLine: 12 });
  await until(() => host.requests(Methods.ServiceRequest).some((m: any) => m.params.method === 'install'));
  finished(['numpy'], 1);
  await sleep(30);
  assert.ok(!rows(host.decorations(r.path, 'outputs')?.decorations ?? []).some((t: string) => /failed/.test(t)));
  installed = true;
  finished(['jupyter_server', 'ipykernel'], 0);
  await outputs(host, r.path, (d) => rows(d).includes('3'));
  await host.shutdown();
});

test('python-env: a failed install, a cancelled offer, the Python plugin ending mid-install', async () => {
  const { host, path } = await rig({
    missing: async (_p, modules) => modules,
    pyenv: (method) => (method === 'getActive' ? { python: '/proj/.venv/bin/python', version: '3.12' } : method === 'install' ? { started: true } : null),
    // An older Chad: offered with a pick.
    caps: { notify: false, progress: false },
  });
  let answer: string | null = 'install';
  host.answer(Methods.PickerOpen, () => answer);
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await until(() => host.requests(Methods.ServiceRequest).filter((m: any) => m.params.method === 'install').length === 1);
  host.notify(Methods.ServiceNotify, { provider: 'python', service: 'python-env', method: 'installFinished', params: { packages: ['jupyter_server', 'ipykernel'], code: null } });
  await outputs(host, path, (d) => rows(d).some((t: string) => /installing jupyter_server and ipykernel failed/.test(t)));
  answer = null;
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).some((t: string) => /aren't installed for \/proj\/\.venv\/bin\/python/.test(t)));
  answer = 'install';
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await until(() => host.requests(Methods.ServiceRequest).filter((m: any) => m.params.method === 'install').length === 2);
  host.notify(Methods.ServiceEnded, { provider: 'python', service: 'python-env' });
  await outputs(host, path, (d) => rows(d).some((t: string) => /Python plugin stopped/.test(t)));
  await host.shutdown();
});

test('python-env: an error answer falls back to python3; the python setting wins without asking', async () => {
  const a = await rig({
    pyenv: () => {
      throw new Error('broken');
    },
  });
  await call(a.host, 'runCell', { path: a.path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(a.host, a.path, (d) => rows(d).includes('3'));
  assert.deepEqual(a.starts, ['python3']);
  await a.host.shutdown();
  const asked: string[] = [];
  const b = await rig({ settings: { python: '/opt/my python/bin/pythön' }, pyenv: (m) => (asked.push(m), { python: '/venv/bin/python' }) });
  await call(b.host, 'runCell', { path: b.path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(b.host, b.path, (d) => rows(d).includes('3'));
  assert.deepEqual(b.starts, ['/opt/my python/bin/pythön']);
  assert.ok(!asked.includes('getActive'));
  await b.host.shutdown();
});

// ------------------------------------------------------------------ cleanup

test('shutdown removes the kernelspec folder and its exit hook', async () => {
  const before = process.listenerCount('exit');
  const { host, path, dir } = await rig({
    pyenv: (method) => (method === 'getActive' ? { python: 'python3' } : method === 'list' ? { interpreters: [{ python: '/envs/x y/bin/python', label: 'X' }] } : null),
  });
  host.answer(Methods.PickerOpen, (p: any) => p.items.find((i: any) => String(i.value).startsWith('py:'))?.value ?? null);
  assert.deepEqual(await call(host, 'selectKernel', { path }), { kernel: 'X' });
  const spec = join(dir, 'kernels', 'kernels', interpreterSpecName('/envs/x y/bin/python'), 'kernel.json');
  assert.ok(existsSync(spec));
  assert.equal(process.listenerCount('exit'), before + 1);
  await host.shutdown();
  assert.ok(!existsSync(join(dir, 'kernels')));
  assert.equal(process.listenerCount('exit'), before);
});

test('.py commands: a file without markers is one cell; a blank line between cells runs the cell above; an empty file runs nothing', async () => {
  const { host, path, server } = await rig();
  const ctx = (line: number) => ({ file: path, cursor: { line, col: 0 }, languageId: 'python' });
  // Line 4 is the blank line after the first cell's code.
  await host.execute('jupyter.py.run_cell', undefined, ctx(4));
  await outputs(host, path, (d) => d.length === 1 && d[0].line === 3 && rows(d).includes('one'));
  host.changeDocument(path, [{ text: "x = 1\nprint('plain')\n" }]);
  await host.execute('jupyter.py.run_cell', undefined, ctx(0));
  await outputs(host, path, (d) => d.some((b: any) => b.line === 1 && rows([b]).includes('plain')));
  host.changeDocument(path, [{ text: '' }]);
  const before = server.kernel.requests.length;
  await host.execute('jupyter.py.run_cell', undefined, ctx(0));
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /no cell here/);
  assert.equal(server.kernel.requests.length, before);
  await host.shutdown();
});

// ------------------------------------------------------------------ undo

const ins = (line: number, text: string) => ({ range: { start: { line, col: 0 }, end: { line, col: 0 } }, text });
const del = (from: number, to: number) => ({ range: { start: { line: from, col: 0 }, end: { line: to, col: 0 } }, text: '' });

test('undo of a deleted cell brings its outputs back; redo and undo again; another text does not', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  for (let i = 0; i < 2; i++) {
    host.changeDocument(path, [del(8, 10)]);
    await outputs(host, path, (d) => d.length === 0);
    host.changeDocument(path, [ins(8, '#%% second\n1 + 2\n')]);
    const d = await outputs(host, path, (d) => d.length === 1 && d[0].line === 9);
    assert.ok(rows(d).includes('3'));
  }
  // The cell's text differs: not its outputs.
  host.changeDocument(path, [del(8, 10)]);
  await outputs(host, path, (d) => d.length === 0);
  host.changeDocument(path, [ins(8, '#%% second\n1 + 3\n')]);
  await sleep(40);
  assert.equal(host.decorations(path, 'outputs')!.decorations.length, 0);
  await host.shutdown();
});

test('undo of a whole-buffer replace and of a marker edited away bring outputs back', async () => {
  const { host, path } = await rig();
  await call(host, 'runCell', { path, code: "print('one')", startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => rows(d).includes('one'));
  host.changeDocument(path, [{ text: ['import math', '', '#%% second', '1 + 2', ''].join('\n') }]);
  await outputs(host, path, (d) => d.length === 0);
  host.changeDocument(path, [{ text: SCRIPT }]);
  await outputs(host, path, (d) => d.length === 1 && d[0].line === 3 && rows(d).includes('one'));
  // `# %%` deleted from the marker, then typed back.
  host.changeDocument(path, [{ range: { start: { line: 2, col: 0 }, end: { line: 2, col: 4 } }, text: '' }]);
  await outputs(host, path, (d) => d.length === 0);
  host.changeDocument(path, [{ range: { start: { line: 2, col: 0 }, end: { line: 2, col: 0 } }, text: '# %%' }]);
  await outputs(host, path, (d) => d.length === 1 && rows(d).includes('one'));
  // Cleared outputs stay cleared.
  await call(host, 'clearOutputs', { path });
  host.changeDocument(path, [del(2, 5)]);
  host.changeDocument(path, [ins(2, "# %% first\nprint('one')\n\n")]);
  await sleep(40);
  assert.equal(host.decorations(path, 'outputs')!.decorations.length, 0);
  await host.shutdown();
});

// ------------------------------------------------------------------ rename

test('a renamed .py file keeps its kernel and outputs (a run going on too)', async () => {
  const { host, path, dir, server } = await rig({ options: { renameWindowMs: 500 } });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  await call(host, 'runCell', { path, code: 'sleep(10)', startLine: 2, endLine: 5 });
  await outputs(host, path, (d) => /running/.test(header(d, 3)));
  const moved = join(dir, 'sub', 'renamed.py');
  mkdirSync(join(dir, 'sub'));
  renameSync(path, moved);
  host.closeDocument(path);
  host.openDocument(moved, SCRIPT, 'python');
  await outputs(host, moved, (d) => d.length === 2 && rows(d).includes('3'));
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  assert.equal((await call(host, 'status', { path: moved })).kernel, 'Python 3 (ipykernel)');
  server.kernel.interrupt();
  await outputs(host, moved, (d) => rows(d).some((t: string) => /KeyboardInterrupt/.test(t)));
  await sleep(600);
  assert.ok(!server.calls.some((c) => c.method === 'DELETE'));
  const patch = server.calls.find((c) => c.method === 'PATCH');
  assert.equal(patch?.body.path, 'sub/renamed.py');
  await call(host, 'runCell', { path: moved, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, moved, (d) => /^▾ \[3\] ✓/.test(header(d, 9)));
  await host.shutdown();
});

test('a deleted .py file (or one renamed to another kind of file) shuts its kernel down; a closed one keeps it', async () => {
  const { host, path, dir, server } = await rig({ options: { renameWindowMs: 50 } });
  await call(host, 'runCell', { path, code: '1 + 2', startLine: 8, endLine: 12 });
  await outputs(host, path, (d) => rows(d).includes('3'));
  host.closeDocument(path);
  await sleep(100);
  assert.ok(!server.calls.some((c) => c.method === 'DELETE'));
  host.openDocument(path, SCRIPT, 'python');
  const txt = join(dir, 'analysis.txt');
  renameSync(path, txt);
  host.closeDocument(path);
  host.openDocument(txt, SCRIPT, 'python');
  await until(() => server.calls.some((c) => c.method === 'DELETE'));
  assert.deepEqual(await call(host, 'status', { path }), { kernel: null, state: 'none' });
  await host.shutdown();
});
