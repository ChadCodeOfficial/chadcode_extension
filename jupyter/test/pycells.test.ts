// `# %%` cells in .py files owned by this plugin (VS Code's Jupyter
// extension): code lenses, the cell commands, the "has cells" context, and
// converting notebooks to scripts and back.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Methods } from '../vendor/plugin-sdk/index.ts';
import { notebookToScript, scriptToNotebook } from '../src/convert.ts';
import { scriptLenses } from '../src/scripts.ts';
import { sleep, until } from './fake.ts';
import { SCRIPT, outputs, rig, rows } from './script-rig.ts';

const demo = readFileSync(new URL('./fixtures/demo.ipynb', import.meta.url), 'utf8');
const ran = (server: { kernel: { requests: any[] } }) => server.kernel.requests.filter((r) => r.header.msg_type === 'execute_request' && !r.content.silent).map((r) => r.content.code);
const ctx = (path: string, line: number, extra: object = {}) => ({ file: path, cursor: { line, col: 0 }, languageId: 'python', ...extra });

// ------------------------------------------------------------------ lenses

test('lenses: Run Cell | Run Above | Run Below on code cells; none on Markdown cells or code before the first marker', () => {
  const lenses = scriptLenses(SCRIPT.split('\n'));
  assert.deepEqual(
    lenses.map((l) => [l.line, l.title, l.command, (l.args as any)?.line]),
    [
      [2, 'Run Cell', 'jupyter.py.run_cell', 2],
      [2, 'Run Above', 'jupyter.py.run_above', 2],
      [2, 'Run Below', 'jupyter.py.run_below', 2],
      [8, 'Run Cell', 'jupyter.py.run_cell', 8],
      [8, 'Run Above', 'jupyter.py.run_above', 8],
      [8, 'Run Below', 'jupyter.py.run_below', 8],
    ],
  );
  // The first cell has nothing above it to run.
  assert.deepEqual(
    scriptLenses(['# %%', 'x = 1']).map((l) => l.title),
    ['Run Cell', 'Run Below'],
  );
  assert.deepEqual(scriptLenses(['x = 1', 'y = 2']), []);
});

test('lenses over the protocol: .py files only, from our copy or the text sent; no kernel; a setting turns them off', async () => {
  const { host, path, server } = await rig({ caps: {} });
  const lenses = (params: object) => host.request<any[]>(Methods.DocumentCodeLens, { path, languageId: 'python', ...params });
  assert.equal((await lenses({ version: 1 })).length, 6);
  assert.equal((await lenses({ text: '# %%\nx\n' })).length, 2);
  assert.deepEqual(await host.request<any[]>(Methods.DocumentCodeLens, { path: '/x/n.ipynb', languageId: 'python', text: '# %% id=a\nx' }), []);
  assert.equal(server.calls.length, 0);
  host.notify(Methods.SettingsDidChange, { settings: { cell_lenses: false } });
  await sleep(10);
  assert.deepEqual(await lenses({ version: 1 }), []);
  await host.shutdown();
});

// ------------------------------------------------------------------ commands

test('run above, run below, run all: in order, code cells only', async () => {
  const { host, path, server } = await rig();
  await host.execute('jupyter.py.run_above', { line: 8 }, ctx(path, 0));
  await until(() => ran(server).length === 2);
  assert.deepEqual(ran(server), ['import math', "print('one')"]);
  await host.execute('jupyter.py.run_below', undefined, ctx(path, 3));
  await until(() => ran(server).length === 4);
  assert.deepEqual(ran(server).slice(2), ["print('one')", '1 + 2']);
  await host.execute('jupyter.py.run_all', undefined, ctx(path, 0));
  await until(() => ran(server).length === 7);
  assert.deepEqual(ran(server).slice(4), ['import math', "print('one')", '1 + 2']);
  await outputs(host, path, (d) => d.length === 3 && rows(d).includes('3'));
  // A lens's line wins over the cursor.
  await host.execute('jupyter.py.run_cell', { line: 2 }, ctx(path, 9));
  await until(() => ran(server).length === 8);
  assert.equal(ran(server)[7], "print('one')");
  await host.shutdown();
});

test('run cell and advance: the cursor goes to the next code; at the last cell a new one is added', async () => {
  const { host, path, server } = await rig();
  await host.execute('jupyter.py.run_cell_advance', undefined, ctx(path, 3));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 9);
  await host.execute('jupyter.py.run_cell_advance', undefined, ctx(path, 9));
  await until(() => ran(server).length === 2);
  assert.equal(host.document(path)!.text, `${SCRIPT}\n# %%\n`);
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 13);
  await host.shutdown();
});

test('go to next / previous cell, insert cell below', async () => {
  const { host, path } = await rig();
  await host.execute('jupyter.py.next_cell', undefined, ctx(path, 0));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 3);
  await host.execute('jupyter.py.next_cell', undefined, ctx(path, 3));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 6);
  await host.execute('jupyter.py.prev_cell', undefined, ctx(path, 9));
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 6);
  await host.execute('jupyter.py.insert_below', undefined, ctx(path, 3));
  const lines = host.document(path)!.text.split('\n');
  assert.deepEqual(lines.slice(2, 8), ['# %% first', "print('one')", '', '# %%', '', '']);
  assert.equal(lines[8], '# %% [markdown]');
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.line, 6);
  await host.execute('jupyter.py.next_cell', undefined, { file: '/x/a.md', cursor: { line: 0, col: 0 } });
  assert.match(host.notifications(Methods.UiNotify).at(-1)!.params.text, /not in a Python file/);
  await host.shutdown();
});

test('the has-cells context follows the .py file in front and its markers', async () => {
  const { host, path } = await rig();
  host.activeEditor({ path, languageId: 'python', version: 1 });
  await until(() => host.context('py_cells'));
  host.changeDocument(path, [{ text: 'x = 1\n' }]);
  await until(() => !host.context('py_cells'));
  host.changeDocument(path, [{ text: '#%%\nx = 1\n' }]);
  await until(() => host.context('py_cells'));
  host.activeEditor({ path: '/x/notes.md', languageId: 'markdown', version: 1 });
  await until(() => !host.context('py_cells'));
  await host.shutdown();
});

// ------------------------------------------------------------------ conversion

const NB = {
  cells: [
    { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Title ✓\r\n', '\r\n', 'Some *text*'] },
    { cell_type: 'code', id: 'c1', execution_count: 3, metadata: {}, outputs: [{ output_type: 'stream', name: 'stdout', text: ['big output\n'] }], source: ['x = "héllo"\n', '# %% not a marker\n', 'print(x)'] },
    { cell_type: 'raw', id: 'r1', metadata: {}, source: 'raw text' },
    { cell_type: 'code', id: 'c2', execution_count: null, metadata: {}, outputs: [], source: [] },
  ],
  metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
  nbformat: 4,
  nbformat_minor: 5,
};

const PY = ['# %% [markdown]', '# # Title ✓', '#', '# Some *text*', '', '# %%', 'x = "héllo"', '## %% not a marker', 'print(x)', '', '# %% [raw]', '# raw text', '', '# %%', ''].join('\n');

test('notebook → script: percent cells, Markdown and raw commented, markers in code escaped, outputs dropped, CRLF and unicode', () => {
  assert.equal(notebookToScript(JSON.stringify(NB)), PY);
});

test('script → notebook: cells back, with CRLF, titles, `#%%`, code before the first marker; a round trip keeps sources', () => {
  const nb = JSON.parse(scriptToNotebook(PY));
  assert.equal(nb.nbformat, 4);
  assert.equal(nb.metadata.kernelspec.name, 'python3');
  const plain = (c: any) => [c.cell_type, Array.isArray(c.source) ? c.source.join('') : c.source];
  assert.deepEqual(nb.cells.map(plain), [
    ['markdown', '# Title ✓\n\nSome *text*'],
    ['code', 'x = "héllo"\n# %% not a marker\nprint(x)'],
    ['raw', 'raw text'],
    ['code', ''],
  ]);
  assert.ok(nb.cells.every((c: any) => typeof c.id === 'string' && (c.cell_type !== 'code' || (Array.isArray(c.outputs) && c.execution_count === null))));
  const crlf = JSON.parse(scriptToNotebook('import os\r\n\r\n#%% load data\r\ndf = 1\r\n\r\n# %% [MarkDown]\r\n# Notes\r\n'));
  assert.deepEqual(crlf.cells.map(plain), [
    ['code', 'import os'],
    ['code', 'df = 1'],
    ['markdown', 'Notes'],
  ]);
});

test('export / import commands: from the open file, ask before replacing, open the result', async () => {
  const { host, dir } = await rig();
  const nbPath = join(dir, 'demo.ipynb');
  writeFileSync(nbPath, demo);
  const read = await host.readDocument(nbPath, 'notebook');
  host.openDocument(nbPath, read.text.replace(/\n$/, '').replace('1 / 0', '1 / 2'), 'python');
  let answer: string | null = 'replace';
  const asked: string[] = [];
  host.answer(Methods.PickerOpen, (p: any) => (asked.push(p.title), answer));
  await host.execute('jupyter.export_python', undefined, { file: nbPath, cursor: { line: 0, col: 0 } });
  const pyPath = join(dir, 'demo.py');
  const py = readFileSync(pyPath, 'utf8');
  // The buffer (unsaved edits too), not the file.
  assert.match(py, /^# %% \[markdown\]\n# # Demo notebook/);
  assert.match(py, /\n# %%\n1 \/ 2\n/);
  assert.doesNotMatch(py, /id=/);
  assert.equal(asked.length, 0);
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.path, pyPath);
  // Again: the file is there; cancelled, it stays.
  writeFileSync(pyPath, 'keep me');
  answer = null;
  await host.execute('jupyter.export_python', undefined, { file: nbPath, cursor: { line: 0, col: 0 } });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /demo\.py exists/);
  assert.equal(readFileSync(pyPath, 'utf8'), 'keep me');
  // Import a script from the open .py file.
  const script = join(dir, 'analysis.py');
  const target = join(dir, 'analysis.ipynb');
  answer = 'replace';
  await host.execute('jupyter.import_python', undefined, ctx(script, 0));
  const nb = JSON.parse(readFileSync(target, 'utf8'));
  assert.deepEqual(
    nb.cells.map((c: any) => c.cell_type),
    ['code', 'code', 'markdown', 'code'],
  );
  assert.equal(host.requests(Methods.EditorOpen).at(-1)!.params.path, target);
  await host.shutdown();
});

test('export / import from elsewhere: a picker of the project files; none: a message', async () => {
  const { host, dir } = await rig();
  writeFileSync(join(dir, 'demo.ipynb'), demo);
  let titles: string[] = [];
  host.answer(Methods.PickerOpen, (p: any) => {
    titles = p.items.map((i: any) => i.label);
    return p.items[0]?.value ?? null;
  });
  await host.execute('jupyter.export_python', undefined, { file: join(dir, 'notes.md'), cursor: { line: 0, col: 0 } });
  assert.deepEqual(titles, ['demo.ipynb']);
  assert.ok(existsSync(join(dir, 'demo.py')));
  // Only scripts with cells are offered for import.
  writeFileSync(join(dir, 'plain.py'), 'x = 1\n');
  await host.execute('jupyter.import_python', undefined, { cursor: { line: 0, col: 0 } });
  assert.deepEqual(titles.sort(), ['analysis.py', 'demo.py']);
  await host.shutdown();
});
