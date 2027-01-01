// The plugin as Chad sees it: the real program spawned (document/read →
// document/write), and the plugin in-process with a fake jupyter_server
// (decorations, running cells, editing cells, views, web panels).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Methods, Plugin, TestHost } from '../vendor/plugin-sdk/index.ts';
import { installJupyter } from '../src/jupyter.ts';
import type { Jupyter } from '../src/jupyter.ts';
import { ServerConnection } from '../src/server.ts';
import { chadBuffer, fakeServer, until } from './fake.ts';
import type { FakeServer } from './fake.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const demo = readFileSync(join(root, 'test/fixtures/demo.ipynb'), 'utf8');

function tempNotebook(content = demo): string {
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-'));
  const path = join(dir, 'demo.ipynb');
  writeFileSync(path, content);
  return path;
}

test('spawned program: document/read, then document/write gives the file back; edits merge', async () => {
  const path = tempNotebook();
  const host = TestHost.spawn(process.execPath, [join(root, 'bin/plugin.ts')], { cwd: root });
  try {
    await host.initialize({ projectRoot: root, capabilities: { documents: true, views: true } });
    const read = await host.readDocument(path, 'notebook');
    assert.equal(read.languageId, 'python');
    assert.match(read.text, /^# %% \[markdown\] id=a1b2c3d4\n# # Demo notebook/);
    const text = chadBuffer(read.text);
    const same = await host.writeDocument({ path, provider: 'notebook', text, languageId: 'python' });
    assert.equal(same.content, demo);
    const edited = await host.writeDocument({ path, provider: 'notebook', text: text.replace('1 / 0', '1 / 2'), languageId: 'python', version: 2 });
    assert.deepEqual(JSON.parse(edited.content!).cells[3].source, ['1 / 2']);
    // Invalid JSON: the read fails (Chad keeps the buffer empty and never writes it).
    const bad = tempNotebook('{ nope');
    await assert.rejects(host.readDocument(bad, 'notebook'), /line 1/);
  } finally {
    const code = await host.shutdown();
    assert.equal(code, 0, host.stderr);
  }
});

interface Rig {
  host: TestHost;
  plugin: Plugin;
  jupyter: Jupyter;
  server: FakeServer;
  path: string;
}

const colabStarts: Array<{ args: string[]; stopped: boolean }> = [];

async function rig(options: { html?: boolean; content?: string; noChrome?: boolean; caps?: Record<string, unknown>; opening?: Promise<void> } = {}): Promise<Rig> {
  const server = fakeServer();
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  const jupyter = installJupyter(plugin, {
    startLocal: async () => ({ connection: server.connection, stop: async () => {}, kill: () => {} }),
    startColab: async (_python, _root, args) => {
      const started = { args, stopped: false };
      colabStarts.push(started);
      return { connection: new ServerConnection('http://127.0.0.1:8899', 'colabsecret0123'), stop: async () => void (started.stopped = true), kill: () => {} };
    },
    connectRemote: (_url, token) => server.connect(token),
    debounceMs: 0,
    outputMs: 5,
  });
  const path = tempNotebook(options.content);
  const host = TestHost.inProcess(plugin, { projectRoot: join(path, '..') });
  if (options.html) {
    let n = 0;
    host.provideService('web-panel', async (method, params) => {
      if (method === 'open') {
        await options.opening;
        return { panel: `web${++n}`, url: `chad-plugin://jupyter/${params.page}` };
      }
      return null;
    });
  }
  await host.initialize({
    capabilities: {
      documents: true,
      views: true,
      ...(options.noChrome ? { decorations: ['highlight', 'text', 'sign', 'block'] } : {}),
      ...options.caps,
    },
  });
  const read = await host.readDocument(path, 'notebook');
  host.openDocument(path, chadBuffer(read.text), 'python');
  return { host, plugin, jupyter, server, path };
}

/** Set `set` as Chad holds it (sets and updates applied) at the current version (waits for one matching `check`). */
async function decorations(host: TestHost, path: string, set: string, check: (d: any[]) => boolean = () => true): Promise<any> {
  let seen: any;
  try {
    return await until(() => {
      const doc = host.document(path)!;
      seen = host.decorations(path, set);
      return seen && seen.version === doc.version && check(seen.decorations) ? seen : undefined;
    });
  } catch (e) {
    const brief = seen && { version: seen.version, now: host.document(path)?.version, statuses: seen.decorations.filter((d: any) => d.kind === 'chrome').map((d: any) => d.status?.text), blocks: seen.decorations.filter((d: any) => d.kind === 'block').map((d: any) => d.lines?.map((l: any) => l.text) ?? d.surface ?? 'image') };
    throw new Error(`${(e as Error).message}: last ${set} ${JSON.stringify(brief)}`);
  }
}

const statusOf = (d: any[], n: number) => (d.filter((x) => x.kind === 'chrome')[n] as any)?.status?.text;

test('decorations: both sets, stamped with the document version, follow edits', async () => {
  const { host, path } = await rig();
  const cells = await decorations(host, path, 'cells');
  assert.equal(cells.version, 1);
  assert.equal(cells.decorations.filter((d: any) => d.kind === 'chrome').length, 4);
  const outputs = await decorations(host, path, 'outputs');
  assert.equal(outputs.decorations.length, 3);
  // A new cell typed at the end: a fifth box, at version 2.
  const doc = host.document(path)!;
  const last = doc.text.split('\n').length - 1;
  const v = host.changeDocument(path, [{ range: { start: { line: last, col: 5 }, end: { line: last, col: 5 } }, text: '\n# %%\nx = 1' }]);
  const after = await decorations(host, path, 'cells', (d) => d.filter((x) => x.kind === 'chrome').length === 5);
  assert.equal(after.version, v);
  await host.shutdown();
});

test('without chrome support the cells degrade to titles', async () => {
  const { host, path } = await rig({ noChrome: true });
  const cells = await decorations(host, path, 'cells');
  assert.ok(cells.decorations.every((d: any) => d.kind === 'text'));
  await host.shutdown();
});

test('run a cell: the local server starts, outputs stream in, the count is saved on :w', async () => {
  const { host, path, server } = await rig();
  // Cursor in the second cell ("print('hello…')").
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  const done = await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  assert.match(statusOf(done.decorations, 1), /^\[1\] ✓ \d/);
  const outputs = await decorations(host, path, 'outputs', (d) => d[0]?.lines?.[0]?.text === 'hello from the kernel' && d[0].lines.length === 2);
  assert.equal(outputs.decorations[0].line, 11);
  const session = server.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/sessions'))!;
  assert.deepEqual(session.body.kernel, { name: 'python3' });
  assert.equal(session.body.path, 'demo.ipynb');
  // Status item.
  const status = host.notifications(Methods.UiStatus).map((m) => m.params);
  assert.ok(status.some((s) => /Python 3 \(ipykernel\): idle/.test(s.text ?? '')));
  // The buffer didn't change; saving writes the new count.
  const written = await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text });
  const nb = JSON.parse(written.content!);
  assert.equal(nb.cells[1].execution_count, 1);
  assert.equal(nb.cells[1].outputs[1].execution_count, 1);
  await host.shutdown();
});

test('errors show as failed cells; Shift-Enter on the last cell makes a new one', async () => {
  const { host, path } = await rig();
  const lines = host.document(path)!.text.split('\n');
  await host.execute('jupyter.run_cell_next', undefined, { file: path, cursor: { line: lines.length - 1, col: 0 } });
  const failed = await decorations(host, path, 'cells', (d) => d.filter((x) => x.kind === 'chrome').length === 5 && /✗/.test(statusOf(d, 3) ?? ''));
  assert.equal(failed.decorations.filter((d: any) => d.kind === 'chrome')[3].role, 'danger');
  const text = host.document(path)!.text;
  assert.match(text, /1 \/ 0\n# %% id=[0-9a-f]+\n$/);
  const open = host.requests(Methods.EditorOpen).at(-1)!.params;
  assert.equal(open.line, text.split('\n').length - 1);
  const outputs = await decorations(host, path, 'outputs', (d) => d.some((b) => b.lines?.some((l: any) => l.text === 'ZeroDivisionError: division by zero')));
  assert.ok(outputs);
  // A problem on the failed cell (no frame in the traceback: its first line of code).
  const problems = host.diagnostics(path, 'jupyter-errors');
  assert.equal(problems.length, 1);
  assert.equal(text.split('\n')[problems[0].range.start.line], '1 / 0');
  assert.equal(problems[0].message, 'ZeroDivisionError: division by zero');
  await host.shutdown();
});

test('cell editing: insert above/below, move, toggle type, delete', async () => {
  const { host, path } = await rig();
  const ctx = (line: number) => ({ file: path, cursor: { line, col: 0 } });
  const text = () => host.document(path)!.text;
  const before = text();
  await host.execute('jupyter.insert_below', { type: 'markdown' }, ctx(15));
  assert.match(text(), /1 \/ 0\n# %% \[markdown\] id=\w+\n$/);
  await host.execute('jupyter.move_up', undefined, ctx(text().split('\n').length - 1));
  assert.match(text(), /# %% \[markdown\] id=\w+\n\n# %% id=a3b4c5d6\n1 \/ 0$/);
  await host.execute('jupyter.move_down', { cell: text().match(/\[markdown\] id=(\w+)\n\n/)![1] }, ctx(0));
  assert.match(text(), /1 \/ 0\n# %% \[markdown\] id=\w+\n$/);
  await host.execute('jupyter.delete_cell', undefined, ctx(text().split('\n').length - 1));
  assert.equal(text(), before);
  await host.execute('jupyter.toggle_markdown', undefined, ctx(16));
  assert.match(text(), /# %% \[markdown\] id=a3b4c5d6\n# 1 \/ 0$/);
  await host.execute('jupyter.toggle_markdown', undefined, ctx(16));
  assert.equal(text(), before);
  await host.execute('jupyter.insert_above', undefined, ctx(1));
  assert.match(text(), /^# %% id=\w+\n\n# %% \[markdown\] id=a1b2c3d4/);
  // Saved: a new empty code cell first, everything else as it was.
  const out = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: text() })).content!);
  assert.equal(out.cells.length, 5);
  assert.deepEqual(out.cells[0].source, []);
  assert.deepEqual(out.cells.slice(1), JSON.parse(demo).cells);
  await host.shutdown();
});

test('a dropped cell goes above the one it names, or last, in one edit', async () => {
  const { host, path } = await rig();
  const text = () => host.document(path)!.text;
  const before = text();
  const keys = () => [...text().matchAll(/^# %%.* id=(\w+)$/gm)].map((m) => m[1]);
  const [a, b, c, d] = keys();
  const ctx = { file: path, cursor: { line: 0, col: 0 } };
  const drop = (cell: string, before?: string | null) => host.execute('jupyter.move_to', { cell, before: before ? { cell: before } : null }, ctx);
  const opened = () => text().split('\n')[host.requests(Methods.EditorOpen).at(-1)!.params.line - 1];
  await drop(d, a);
  assert.deepEqual(keys(), [d, a, b, c]);
  assert.match(opened(), new RegExp(`id=${d}$`));
  await drop(d);
  assert.equal(text(), before);
  assert.match(opened(), new RegExp(`id=${d}$`));
  await drop(a, d);
  assert.deepEqual(keys(), [b, c, a, d]);
  await drop(a, b);
  assert.equal(text(), before);
  // Where it is, or with either cell gone: nothing.
  await drop(b, c);
  await drop(b, b);
  await drop('gone', a);
  await drop(a, 'gone');
  assert.equal(text(), before);
  await host.shutdown();
});

test('navigation: ]c and [c move between cells', async () => {
  const { host, path } = await rig();
  await host.execute('jupyter.next_cell', undefined, { file: path, cursor: { line: 2, col: 0 } });
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 9);
  await host.execute('jupyter.prev_cell', undefined, { file: path, cursor: { line: 10, col: 0 } });
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 9);
  await host.execute('jupyter.prev_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 1);
  await host.shutdown();
});

test('fold output, clear outputs (written on save), run all, interrupt, restart', async () => {
  const { host, path, server } = await rig();
  await host.execute('jupyter.fold_output', { cell: 'e5f6a7b8' }, { file: path, cursor: { line: 0, col: 0 } });
  await decorations(host, path, 'outputs', (d) => d[0]?.lines?.[0]?.text === '▸ 2 outputs folded');
  await host.execute('jupyter.fold_output', { cell: 'e5f6a7b8' }, { file: path, cursor: { line: 0, col: 0 } });
  await host.execute('jupyter.clear_outputs', undefined, { file: path, cursor: { line: 0, col: 0 } });
  await decorations(host, path, 'outputs', (d) => d.length === 0);
  const cleared = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text })).content!);
  assert.ok(cleared.cells.every((c: any) => c.cell_type !== 'code' || (c.outputs.length === 0 && c.execution_count === null)));
  await host.execute('jupyter.run_all', undefined, { file: path, cursor: { line: 0, col: 0 } });
  await decorations(host, path, 'cells', (d) => /\[3\] ✗/.test(statusOf(d, 3) ?? '') && /\[2\]/.test(statusOf(d, 2) ?? ''));
  // A long run, interrupted.
  const v = host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 5 } }, text: 'sleep(100)' }]);
  assert.ok(v > 1);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 16, col: 0 } });
  await decorations(host, path, 'cells', (d) => /running/.test(statusOf(d, 3) ?? ''));
  await host.execute('jupyter.interrupt', undefined, { file: path, cursor: { line: 16, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✗/.test(statusOf(d, 3) ?? ''));
  assert.equal(server.kernel.interrupted, 1);
  await host.execute('jupyter.restart', undefined, { file: path, cursor: { line: 0, col: 0 } });
  assert.equal(server.kernel.restarted, 1);
  await host.shutdown();
});

test('variables view lists the kernel variables', async () => {
  const { host, path } = await rig();
  assert.deepEqual((await host.viewChildren('variables')).map((i) => i.label), ['No kernel running']);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  const items = await host.viewChildren('variables');
  assert.deepEqual(items.map((i) => [i.label, i.detail]), [['x', 'int  2']]);
  await host.shutdown();
});

test('HTML outputs go to a web panel in a block when the browser is there', async () => {
  const { host, path } = await rig({ html: true });
  const v = host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 5 } }, text: 'show_html()' }]);
  assert.ok(v);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 16, col: 0 } });
  const out = await decorations(host, path, 'outputs', (d) => d.some((b) => b.surface === 'web1'));
  const block = out.decorations.find((b: any) => b.surface);
  assert.equal(block.line, 16);
  const open = host.requests(Methods.ServiceRequest).find((r) => r.params.method === 'open')!;
  assert.deepEqual(open.params.params, { page: 'web/output.html', title: 'Output', place: 'block', focus: false });
  const post = host.notifications(Methods.ServiceNotify).find((n) => n.params.method === 'post')!;
  assert.deepEqual(post.params.params, { panel: 'web1', message: { html: '<b>hi</b>' } });
  // The page reports its height: the block takes the rows.
  host.notify(Methods.ServiceNotify, { provider: 'browser', service: 'web-panel', method: 'message', params: { panel: 'web1', message: { height: 90 } } });
  await decorations(host, path, 'outputs', (d) => d.some((b) => b.surface === 'web1' && b.rows === 6));
  await host.shutdown();
});

test('a panel that opens after its output went is closed (a request: the browser takes only post as a notification)', async () => {
  let open!: () => void;
  const { host, path } = await rig({ html: true, opening: new Promise<void>((r) => (open = r)) });
  host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 5 } }, text: 'show_html()' }]);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 16, col: 0 } });
  await until(() => host.requests(Methods.ServiceRequest).some((r) => r.params.method === 'open') || undefined);
  await host.execute('jupyter.clear_outputs', undefined, { file: path, cursor: { line: 16, col: 0 } });
  open();
  await until(() => host.requests(Methods.ServiceRequest).find((r) => r.params.method === 'close' && r.params.params.panel === 'web1'));
  assert.ok(!host.notifications(Methods.ServiceNotify).some((n) => n.params.method === 'close'));
  await host.shutdown();
});

test('without the browser, HTML falls back to text', async () => {
  const { host, path } = await rig();
  host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 5 } }, text: 'show_html()' }]);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 16, col: 0 } });
  await decorations(host, path, 'outputs', (d) => d.some((b) => b.lines?.[0]?.text === 'hi'));
  await host.shutdown();
});

test('connect to a remote server: URL with token, kernels start there', async () => {
  const { host, path, server } = await rig();
  const answers = ['http://fake:8888/lab?token=tok'];
  host.answer(Methods.UiInput, () => answers.shift() ?? null);
  await host.execute('jupyter.connect');
  const msg = host.notifications(Methods.UiNotify).at(-1)!.params;
  assert.match(msg.text, /kernels now run on http:\/\/fake:8888/);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  assert.equal(server.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/sessions'))!.body.path, 'demo.ipynb');
  await host.shutdown();
});

test('select kernel: saved in the notebook metadata with the next write', async () => {
  const { host, path } = await rig();
  host.answer(Methods.PickerOpen, (p) => p.items[0].value);
  await host.execute('jupyter.select_kernel', undefined, { file: path, cursor: { line: 0, col: 0 } });
  const out = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text })).content!);
  assert.deepEqual(out.metadata.kernelspec, { display_name: 'Python 3 (ipykernel)', language: 'python', name: 'python3' });
  await host.shutdown();
});

test('commands outside a notebook say so', async () => {
  const { host } = await rig();
  await host.execute('jupyter.run_cell', undefined, { file: '/elsewhere/x.py', cursor: { line: 0, col: 0 } });
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /not in a notebook/);
  await host.shutdown();
});

test('a restarted program writes from the file on disk: outputs and metadata survive', async () => {
  const path = tempNotebook();
  const first = new Plugin({ name: 'jupyter', version: '0' });
  installJupyter(first);
  const h1 = TestHost.inProcess(first, { projectRoot: join(path, '..') });
  await h1.initialize({ capabilities: { documents: true } });
  const text = chadBuffer((await h1.readDocument(path, 'notebook')).text);
  await h1.shutdown();
  // A new program: no document/read, straight to a write of an edited buffer.
  const second = new Plugin({ name: 'jupyter', version: '0' });
  installJupyter(second);
  const h2 = TestHost.inProcess(second, { projectRoot: join(path, '..') });
  await h2.initialize({ capabilities: { documents: true } });
  const out = await h2.writeDocument({ path, provider: 'notebook', text: text.replace('1 / 0', '1 / 3') });
  const before = JSON.parse(demo);
  const after = JSON.parse(out.content!);
  assert.deepEqual(after.cells[3].source, ['1 / 3']);
  after.cells[3].source = before.cells[3].source;
  assert.deepEqual(after, before);
  await h2.shutdown();
});

// ── Saving outputs, partial updates, cell mode, tokens, Colab ─────────────

test('outputs mark the buffer modified (saved by :w); a save clears it; later outputs mark it again', async () => {
  const { host, path } = await rig();
  assert.equal(host.isModified(path), false);
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  assert.equal(host.isModified(path), true);
  assert.equal(host.requests(Methods.EditorMarkModified)[0]!.params.path, path);
  // :w — Chad writes, then says it's saved.
  const first = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text })).content!);
  assert.equal(first.cells[1].execution_count, 1);
  host.saveDocument(path);
  await until(() => !host.isModified(path));
  // A second run after the save: modified again, and the new count is written.
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /^\[2\] ✓/.test(statusOf(d, 1) ?? ''));
  await until(() => host.isModified(path));
  const second = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text })).content!);
  assert.equal(second.cells[1].execution_count, 2);
  // Clearing outputs marks it too.
  host.saveDocument(path);
  await host.execute('jupyter.clear_outputs', undefined, { file: path, cursor: { line: 0, col: 0 } });
  await until(() => host.isModified(path));
  await host.shutdown();
});

test('a run sends decorations/update with stable per-cell ids, not the whole set', async () => {
  const { host, path } = await rig();
  const full = await decorations(host, path, 'cells');
  const ids = full.decorations.map((d: any) => d.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique in the set');
  assert.ok(ids.includes('chrome:e5f6a7b8') && ids.includes('marker:e5f6a7b8'));
  const sets = host.notifications(Methods.DecorationsSet).length;
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  await decorations(host, path, 'outputs', (d) => d.some((b) => b.lines?.[0]?.text === 'hello from the kernel'));
  const updates = host.notifications(Methods.DecorationsUpdate).map((m) => m.params);
  const cellUpdates = updates.filter((u) => u.set === 'cells');
  // (A cell that ends at once may go straight to done.)
  assert.ok(cellUpdates.length >= 1, 'its state went out as updates');
  for (const u of cellUpdates) assert.deepEqual(u.decorations.map((d: any) => d.id), ['chrome:e5f6a7b8']);
  assert.ok(updates.some((u) => u.set === 'outputs'));
  for (const u of updates) assert.equal(u.version, host.document(path)!.version);
  assert.equal(host.notifications(Methods.DecorationsSet).filter((m) => m.params.set === 'cells').length, sets === 0 ? 0 : 1, 'no new full cells set');
  // A text edit (structure may change): a full set again.
  const v = host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 0 } }, text: '# x\n' }]);
  await until(() => host.notifications(Methods.DecorationsSet).some((m) => m.params.set === 'cells' && m.params.version === v));
  await host.shutdown();
});

test('without decorationUpdates, whole sets go out and carry no ids', async () => {
  const { host, path } = await rig({ caps: { decorationUpdates: false, markModified: false } });
  await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
  await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
  assert.equal(host.notifications(Methods.DecorationsUpdate).length, 0);
  assert.equal(host.requests(Methods.EditorMarkModified).length, 0);
  for (const m of host.notifications(Methods.DecorationsSet)) assert.ok(m.params.decorations.every((d: any) => d.id === undefined));
  await host.shutdown();
});

test('cell mode: Esc turns the context on; a / b / dd / j / k act on cells; Enter or leaving the notebook turns it off', async () => {
  const { host, path } = await rig();
  const ctx = (line: number) => ({ file: path, cursor: { line, col: 0 } });
  const text = () => host.document(path)!.text;
  await host.execute('jupyter.cell_mode', undefined, ctx(9));
  await until(() => host.context('cell_mode'));
  const cells = () => text().split('\n').filter((l) => l.startsWith('# %%')).length;
  await host.execute('jupyter.cell_mode_below', undefined, ctx(9));
  assert.equal(cells(), 5);
  await host.execute('jupyter.cell_mode_delete', undefined, ctx(host.requests(Methods.EditorOpen).at(-1)!.params.line));
  assert.equal(cells(), 4);
  await host.execute('jupyter.cell_mode_above', undefined, ctx(9));
  assert.equal(cells(), 5);
  await host.execute('jupyter.cell_mode_delete', undefined, ctx(host.requests(Methods.EditorOpen).at(-1)!.params.line));
  // k from inside a cell goes to the previous cell, not this one's start.
  await host.execute('jupyter.cell_mode_prev', undefined, ctx(10));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 1);
  await host.execute('jupyter.cell_mode_next', undefined, ctx(1));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 9);
  assert.equal(host.context('cell_mode'), true, 'still in cell mode');
  const before = text();
  await host.execute('jupyter.cell_mode_to_code', undefined, ctx(9));
  assert.equal(text(), before, 'it is code already');
  await host.execute('jupyter.cell_mode_to_text', undefined, ctx(9));
  assert.match(text().split('\n')[8]!, /^# %% \[markdown\]/);
  await host.execute('jupyter.cell_mode_to_code', undefined, ctx(9));
  assert.equal(text(), before);
  // Copied and pasted: the same text, a key of its own. Cut and pasted: itself.
  const cursor = () => host.requests(Methods.EditorOpen).at(-1)!.params.line;
  const keys = () => text().split('\n').filter((l) => l.startsWith('# %%')).map((l) => l.replace(/.*id=/, ''));
  const source = text().split('\n')[9]!;
  const old = keys();
  await host.execute('jupyter.cell_mode_copy', undefined, ctx(9));
  assert.equal(text(), before);
  await host.execute('jupyter.cell_mode_paste_below', undefined, ctx(9));
  assert.equal(new Set(keys()).size, old.length + 1);
  assert.equal(text().split('\n')[cursor()], source);
  await host.execute('jupyter.cell_mode_cut', undefined, ctx(cursor()));
  assert.deepEqual(keys(), old);
  assert.equal(text(), before);
  await host.execute('jupyter.cell_mode_cut', undefined, ctx(9));
  assert.equal(keys().length, old.length - 1);
  await host.execute('jupyter.cell_mode_paste_above', undefined, ctx(9));
  assert.equal(text(), before, 'where it was, as it was');
  await host.execute('jupyter.cell_mode_move_up', undefined, ctx(9));
  assert.notEqual(text(), before);
  await host.execute('jupyter.cell_mode_move_down', undefined, ctx(host.requests(Methods.EditorOpen).at(-1)!.params.line));
  assert.equal(text(), before);
  assert.equal(host.context('cell_mode'), true);
  await host.execute('jupyter.cell_mode_edit');
  await until(() => !host.context('cell_mode'));
  // Another editor in front ends it.
  await host.execute('jupyter.cell_mode', undefined, ctx(9));
  await until(() => host.context('cell_mode'));
  host.activeEditor({ path, languageId: 'python', version: host.document(path)!.version });
  host.activeEditor({ path: '/elsewhere/x.py', languageId: 'python', version: 1 });
  await until(() => !host.context('cell_mode'));
  await host.shutdown();
});

/** Everything the plugin wrote to stderr (its log) while `run` ran. */
async function capturingLog(run: () => Promise<void>): Promise<string> {
  let out = '';
  const write = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (chunk: any, ...rest: any[]) => {
    out += String(chunk);
    return write(chunk, ...rest);
  };
  try {
    await run();
  } finally {
    (process.stderr as any).write = write;
  }
  return out;
}

/** What the user can see that isn't a prompt: messages, Output, status items. */
function visible(host: TestHost): string {
  return JSON.stringify([Methods.UiNotify, Methods.OutputAppend, Methods.UiStatus, Methods.UiToolbar].flatMap((m) => host.notifications(m).map((n) => n.params)));
}

test('remote token: asked masked when refused, saved per server as a secret, reused, never shown or logged', async () => {
  const { host, path, server } = await rig();
  const log = await capturingLog(async () => {
    host.answer(Methods.UiInput, () => 'http://fake:8888/lab');
    host.onSecretPrompt = () => 'tok';
    await host.execute('jupyter.connect');
    assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /kernels now run on http:\/\/fake:8888/);
    const prompt = host.requests(Methods.SecretsPrompt)[0]!.params;
    assert.equal(prompt.name, 'token.fake_8888');
    assert.equal(prompt.save, false, 'saved only once the server accepts it');
    assert.equal(host.secrets.get('token.fake_8888'), 'tok');
    assert.deepEqual(JSON.parse(host.secrets.get('servers')!), ['http://fake:8888']);
    await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
    await decorations(host, path, 'cells', (d) => /✓/.test(statusOf(d, 1) ?? ''));
    assert.ok(server.calls.filter((c) => c.url.endsWith('/api/sessions')).every((c) => c.auth === 'token tok'));
    // Connecting again uses the saved token: no prompt.
    await host.execute('jupyter.connect');
    assert.equal(host.requests(Methods.SecretsPrompt).length, 1);
  });
  assert.ok(!visible(host).includes('tok"') && !visible(host).includes('tok '), 'the token is in no message, Output or status');
  assert.ok(!/\btok\b/.test(log), 'nor in the log');
  for (const r of host.requests(Methods.UiInput)) assert.ok(!String(r.params.value ?? '').includes('tok'), 'nor prefilled in a field');
  await host.shutdown();
});

test('a saved token the server refuses is asked again; a URL token is saved; forget removes it', async () => {
  const { host } = await rig();
  host.secrets.set('token.fake_8888', 'old-token');
  host.secrets.set('servers', JSON.stringify(['http://fake:8888']));
  host.answer(Methods.UiInput, () => 'http://fake:8888/');
  host.onSecretPrompt = () => 'tok';
  await host.execute('jupyter.connect');
  assert.match(host.requests(Methods.SecretsPrompt)[0]!.params.title, /refused/);
  assert.equal(host.secrets.get('token.fake_8888'), 'tok');
  // Cancelling the prompt connects nothing.
  host.secrets.set('token.fake_8888', 'wrong');
  host.onSecretPrompt = () => null;
  host.clear();
  await host.execute('jupyter.connect');
  assert.equal(host.notifications(Methods.UiNotify).length, 0);
  // A token in the URL is saved without asking.
  host.secrets.delete('token.fake_8888');
  host.answer(Methods.UiInput, () => 'http://fake:8888/?token=tok');
  await host.execute('jupyter.connect');
  assert.equal(host.secrets.get('token.fake_8888'), 'tok');
  // Forget.
  host.answer(Methods.PickerOpen, (p) => p.items[0].value);
  await host.execute('jupyter.forget_token');
  assert.equal(host.secrets.has('token.fake_8888'), false);
  assert.deepEqual(JSON.parse(host.secrets.get('servers')!), []);
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /forgot the token for fake:8888/);
  await host.shutdown();
});

test('without a secret store the token is asked in a masked field and not saved', async () => {
  const { host } = await rig({ caps: { secrets: false } });
  const answers = ['http://fake:8888/', 'tok'];
  host.answer(Methods.UiInput, () => answers.shift() ?? null);
  await host.execute('jupyter.connect');
  const asks = host.requests(Methods.UiInput).map((r) => r.params);
  assert.equal(asks[1].secret, true);
  assert.equal(host.requests(Methods.SecretsSet).length + host.requests(Methods.SecretsGet).length, 0);
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /kernels now run on/);
  await host.shutdown();
});

test('Google Colab: hosted runtimes explained, a local runtime started with the documented options, Docker runtime by URL', async () => {
  const { host } = await rig();
  const picks: string[] = [];
  host.answer(Methods.PickerOpen, (p) => {
    const want = picks.shift();
    return p.items.find((i: any) => i.value === want)?.value ?? null;
  });
  // Hosted Colab: not available, and why.
  picks.push('hosted');
  await host.execute('jupyter.connect_colab');
  const why = host.notifications(Methods.UiNotify).at(-1)!.params;
  assert.equal(why.level, 'warning');
  assert.match(why.text, /no API/);
  // A local runtime: confirmed first, then started with Colab's origin allowed, the URL shown to copy.
  const before = colabStarts.length;
  picks.push('local', 'cancel');
  await host.execute('jupyter.connect_colab');
  assert.equal(colabStarts.length, before, 'cancelled: nothing started');
  picks.push('local', 'start');
  const log = await capturingLog(() => host.execute('jupyter.connect_colab') as Promise<any>);
  const started = colabStarts.at(-1)!;
  assert.ok(started.args.includes('--ServerApp.allow_origin=https://colab.research.google.com'));
  assert.ok(started.args.includes('--ServerApp.allow_credentials=True'));
  const shown = host.requests(Methods.UiInput).at(-1)!.params;
  assert.equal(shown.value, 'http://127.0.0.1:8899/?token=colabsecret0123');
  assert.match(shown.title, /Connect to a local runtime/);
  assert.ok(!visible(host).includes('colabsecret0123') && !log.includes('colabsecret0123'), 'the URL token is only in the field to copy');
  assert.ok(host.notifications(Methods.UiStatus).some((n) => n.params.id === 'jupyter.colab' && n.params.text === 'Colab runtime'));
  // Stop it.
  picks.push('stop');
  await host.execute('jupyter.connect_colab');
  assert.equal(started.stopped, true);
  assert.deepEqual(host.notifications(Methods.UiStatus).at(-1)!.params, { id: 'jupyter.colab', text: null });
  // Colab's runtime image in Docker: its printed URL connects like any server.
  picks.push('docker');
  host.answer(Methods.UiInput, () => 'http://fake:8888/?token=tok');
  await host.execute('jupyter.connect_colab');
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /kernels now run on http:\/\/fake:8888/);
  await host.shutdown();
});

test('package.json and plugin.toml give the same version (the program reports package.json’s)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const toml = readFileSync(new URL('../plugin.toml', import.meta.url), 'utf8');
  assert.equal(toml.match(/^version = "([^"]+)"/m)?.[1], pkg.version);
});
