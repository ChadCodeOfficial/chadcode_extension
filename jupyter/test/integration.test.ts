// A real kernel: starts jupyter_server with $JUPYTER_PYTHON (a Python with
// jupyter_server and ipykernel), runs code, interrupts, stops the server.
// Skipped without JUPYTER_PYTHON:
//   python3 -m venv /tmp/chad-jupyter-venv
//   /tmp/chad-jupyter-venv/bin/pip install jupyter_server ipykernel
//   JUPYTER_PYTHON=/tmp/chad-jupyter-venv/bin/python node --test test/integration.test.ts
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { Plugin, TestHost } from '../vendor/plugin-sdk/index.ts';
import { installJupyter } from '../src/jupyter.ts';
import { OutputCollector, renderOutput } from '../src/outputs.ts';
import { spawn } from 'node:child_process';
import { LocalServer, ServerConnection } from '../src/server.ts';
import { defaultKernelDir } from '../src/pyenv.ts';
import { createServer } from 'node:net';

const python = process.env.JUPYTER_PYTHON;

test('a real kernel: 1+1, print, an error, interrupt', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'chad-jupyter-real-'));
  const server = await LocalServer.start(python!, root, { timeoutMs: 60_000 });
  // Never leave a server behind, even when the test runner gives up on us.
  const killer = setTimeout(() => server.kill(), 100_000);
  killer.unref();
  process.once('exit', () => server.kill());
  try {
    const conn = server.connection;
    const { specs, default: def } = await conn.kernelSpecs();
    assert.ok(specs.some((s) => s.name === def));
    const session = await conn.createSession('real.ipynb', def);
    const kernel = conn.kernel(session.kernel.id, session.id);
    await kernel.connect();
    await kernel.kernelInfo(30_000);

    const run = async (code: string) => {
      const c = new OutputCollector();
      const reply = await kernel.execute(code, { onIopub: (t, content) => c.handle(t, content) });
      return { reply, outputs: c.outputs };
    };
    const sum = await run('1+1');
    assert.equal(sum.reply.status, 'ok');
    assert.equal(sum.reply.executionCount, 1);
    assert.deepEqual(sum.outputs[0].data, { 'text/plain': ['2'] });

    const printed = await run("print('hello')\nprint('world')");
    assert.deepEqual(printed.outputs, [{ name: 'stdout', output_type: 'stream', text: ['hello\n', 'world\n'] }]);

    const err = await run('1/0');
    assert.equal(err.reply.status, 'error');
    assert.equal(err.outputs[0].output_type, 'error');
    const rows = renderOutput(err.outputs[0]);
    assert.ok(rows[0].kind === 'text' && rows[0].lines.some((l) => /ZeroDivisionError/.test(l.text) && !l.text.includes('\x1b')));

    // Right after an error ipykernel aborts what was sent meanwhile (stop_on_error).
    await new Promise((r) => setTimeout(r, 300));
    const long = run('import time\ntime.sleep(30)');
    await new Promise((r) => setTimeout(r, 1000));
    await conn.interrupt(session.kernel.id);
    const stopped = await long;
    assert.equal(stopped.reply.status, 'error');
    assert.equal((stopped.outputs.find((o) => o.output_type === 'error') as any)?.ename, 'KeyboardInterrupt');

    // The kernel still works after the interrupt; then a restart.
    assert.deepEqual(((await run('2*3')).outputs[0].data as any)['text/plain'], ['6']);
    await conn.restart(session.kernel.id);
    await kernel.kernelInfo(30_000);
    const after = await run('1+1');
    assert.equal(after.reply.executionCount, 1);
    kernel.close();
    await conn.deleteSession(session.id);
  } finally {
    clearTimeout(killer);
    await server.stop();
  }
  assert.equal(server.running, false);
});

test('a killed plugin program leaves no server behind', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'chad-jupyter-orphan-'));
  const server = new URL('../src/server.ts', import.meta.url).href;
  const script = `import { LocalServer } from ${JSON.stringify(server)};
const s = await LocalServer.start(${JSON.stringify(python)}, ${JSON.stringify(root)});
console.log(JSON.stringify({ url: s.connection.baseUrl, token: s.connection.token }));
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('\n')) resolve(out.trim());
    });
    child.on('exit', () => reject(new Error('the program ended first')));
  });
  const { url, token } = JSON.parse(line);
  const conn = new ServerConnection(url, token);
  await conn.status();
  child.kill('SIGKILL');
  const end = Date.now() + 20_000;
  let gone = false;
  while (!gone && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 300));
    gone = await conn.status(1000).then(() => false, () => true);
  }
  assert.ok(gone, 'the server still answers after its program was killed');
});

test('the plugin end to end on a real kernel: run, outputs, variables, save, shutdown', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-e2e-'));
  const path = join(dir, 'e2e.ipynb');
  writeFileSync(path, readFileSync(new URL('./fixtures/demo.ipynb', import.meta.url)));
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  installJupyter(plugin, { debounceMs: 0, outputMs: 20 });
  const host = TestHost.inProcess(plugin, { projectRoot: dir });
  try {
    await host.initialize({ projectRoot: dir, settings: { python }, capabilities: { documents: true, views: true, decorations: ['highlight', 'text', 'sign', 'block', 'conceal', 'region', 'chrome'] } });
    const read = await host.readDocument(path, 'notebook');
    host.openDocument(path, read.text.replace(/\n$/, ''), 'python');
    // Second cell: print + 1 + 2.
    await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 9, col: 0 } });
    const outputs = await host.waitFor('decorations/set', (p: any) => p.set === 'outputs' && p.decorations[0]?.lines?.map((l: any) => l.text).join('|') === 'hello from the kernel|sum = 3|3', 60_000);
    assert.equal(outputs.decorations[0].line, 11);
    // Statuses come as decorations/update: read the set as Chad holds it.
    const status = async (n: number, re: RegExp, ms: number) => {
      const end = Date.now() + ms;
      while (!re.test(((host.decorations(path, 'cells')?.decorations ?? []).filter((d: any) => d.kind === 'chrome')[n] as any)?.status?.text ?? '')) {
        if (Date.now() > end) throw new Error(`cell ${n} never matched ${re}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    await status(1, /\[1\] ✓/, 10_000);
    host.changeDocument(path, [{ range: { start: { line: 16, col: 0 }, end: { line: 16, col: 5 } }, text: 'answer = [1, 2, 3]' }]);
    await host.execute('jupyter.run_cell', undefined, { file: path, cursor: { line: 16, col: 0 } });
    await status(3, /\[2\] ✓/, 30_000);
    const vars = await host.viewChildren('variables');
    const answer = vars.find((v) => v.label === 'answer');
    assert.equal(answer?.detail, 'list (3)  [1, 2, 3]');
    const saved = JSON.parse((await host.writeDocument({ path, provider: 'notebook', text: host.document(path)!.text })).content!);
    assert.equal(saved.cells[1].execution_count, 1);
    assert.deepEqual(saved.cells[3].source, ['answer = [1, 2, 3]']);
    assert.equal(saved.cells[3].execution_count, 2);
    assert.deepEqual(saved.cells[3].outputs, []);
  } finally {
    await host.shutdown();
  }
  // The plugin's shutdown stopped the server it started.
  await new Promise((r) => setTimeout(r, 500));
});

test("a .py file on a real kernel: the Python plugin's interpreter, cells inline, another interpreter after changed", { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-py-e2e-'));
  const path = join(dir, 'cells.py');
  const text = ['# %%', 'import sys', 'print(sys.executable)', '', '# %%', '1 / 0', ''].join('\n');
  writeFileSync(path, text);
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  installJupyter(plugin, { debounceMs: 0, outputMs: 20 });
  const host = TestHost.inProcess(plugin, { projectRoot: dir });
  // The venv's `python3` is another path to the same Python: a second interpreter.
  let active = { python: python!, version: '3', venv: null as string | null };
  host.provideService('python-env', (method) => (method === 'getActive' ? active : method === 'list' ? { interpreters: [] } : null));
  const call = (method: string, params: unknown) => host.request<any>('service/call', { caller: 'python', service: 'jupyter-kernel', method, params, callerDir: dir }, { timeoutMs: 60_000 });
  const rows = () => (host.decorations(path, 'outputs')?.decorations ?? []).flatMap((d: any) => (d.lines ?? []).map((l: any) => l.text));
  // sys.executable: the path it was started by, with the folder's links resolved.
  const exe = (p: string) => join(realpathSync(dirname(p)), basename(p));
  const until = async (check: () => boolean, what: string) => {
    const end = Date.now() + 60_000;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}: ${JSON.stringify(rows())}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  try {
    await host.initialize({ projectRoot: dir, capabilities: { documents: true, views: true } });
    host.openDocument(path, text, 'python');
    assert.deepEqual(await call('runCell', { path, code: 'import sys\nprint(sys.executable)', startLine: 0, endLine: 3 }), { queued: true });
    await until(() => rows().includes(exe(python!)), 'the first cell');
    await call('runCell', { path, code: '1 / 0', startLine: 4, endLine: 6 });
    await until(() => rows().some((t: string) => /ZeroDivisionError/.test(t)), 'the error');
    const blocks = host.decorations(path, 'outputs')!.decorations as any[];
    assert.deepEqual(blocks.map((b) => b.line), [2, 5]);
    // The Python plugin switches interpreter: the next restart uses it, through a kernelspec of ours.
    active = { python: `${python}3`, version: '3', venv: null };
    host.notify('service/notify', { provider: 'python', service: 'python-env', method: 'changed', params: active });
    await call('restart', { path });
    await call('runCell', { path, code: 'import sys\nprint(sys.executable)', startLine: 0, endLine: 3 });
    await until(() => rows().includes(exe(`${python}3`)), 'the cell on the other interpreter');
    assert.match((await call('status', { path })).kernel, /Python 3/);
  } finally {
    await host.shutdown();
  }
});

test('a .py file on a real kernel: edge cases (spaces and unicode in the interpreter path, input(), \\r and ANSI, a dying kernel, cleanup)', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-py-edge-'));
  // The venv under a path with a space and a non-ASCII letter (a link to it: same venv).
  const venv = dirname(dirname(python!));
  const odd = join(dir, 'my envs ü');
  symlinkSync(venv, odd);
  const oddPython = join(odd, 'bin', basename(python!));
  const path = join(dir, 'edge cells.py');
  const text = ['# %%', 'import os', 'print(os.getpid())', '', '# %%', 'input("name? ")', '', '# %%', "print('\\x1b[31mred\\x1b[0m')", "print('10%\\r50%\\r100%')", '', '# %%', 'import os; os._exit(1)', ''].join('\n');
  writeFileSync(path, text);
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  installJupyter(plugin, { debounceMs: 0, outputMs: 20 });
  const host = TestHost.inProcess(plugin, { projectRoot: dir });
  let active = { python: oddPython, version: '3', venv: odd as string | null };
  host.provideService('python-env', (method) => (method === 'getActive' ? active : method === 'list' ? { interpreters: [] } : null));
  const call = (method: string, params: unknown) => host.request<any>('service/call', { caller: 'python', service: 'jupyter-kernel', method, params, callerDir: dir }, { timeoutMs: 60_000 });
  const blocks = () => (host.decorations(path, 'outputs')?.decorations ?? []) as any[];
  const rowsAt = (line: number) => blocks().filter((d) => d.line === line).flatMap((d) => (d.lines ?? []).map((l: any) => l.text));
  const until = async (check: () => boolean, what: string, ms = 60_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}: ${JSON.stringify(blocks().map((b) => [b.line, b.lines?.map((l: any) => l.text)]))}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const pids: number[] = [];
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await host.initialize({ projectRoot: dir, capabilities: { documents: true, views: true } });
    host.openDocument(path, text, 'python');
    const run = (startLine: number, code: string) => call('runCell', { path, code, startLine });
    await run(0, 'import os\nprint(os.getpid())');
    await until(() => /^\d+$/.test(rowsAt(2)[1] ?? ''), 'the pid');
    pids.push(Number(rowsAt(2)[1]));
    // input(): the kernel says it can't read stdin, at once.
    await run(4, 'input("name? ")');
    await until(() => rowsAt(5).some((t) => /StdinNotImplementedError/.test(t)), 'input()', 20_000);
    await run(7, "print('\\x1b[31mred\\x1b[0m')\nprint('10%\\r50%\\r100%')");
    await until(() => rowsAt(9).includes('red') && rowsAt(9).includes('100%'), 'ANSI and \\r');
    // The kernel dies: the run ends with an error; jupyter_server restarts the kernel.
    await run(11, 'import os; os._exit(1)');
    await until(() => rowsAt(12).some((t) => /kernel died/.test(t)), 'the dead kernel', 30_000);
    await run(0, 'import os\nprint(os.getpid())');
    await until(() => /^\d+$/.test(rowsAt(2)[1] ?? '') && Number(rowsAt(2)[1]) !== pids[0], 'a run after the restart', 60_000);
    pids.push(Number(rowsAt(2)[1]));
    // Another interpreter: a kernelspec of ours in the temporary folder.
    active = { python: python!, version: '3', venv: venv };
    host.notify('service/notify', { provider: 'python', service: 'python-env', method: 'changed', params: active });
    await call('restart', { path });
    await run(0, 'import os\nprint(os.getpid())');
    await until(() => /^\d+$/.test(rowsAt(2)[1] ?? '') && !pids.includes(Number(rowsAt(2)[1])), 'the kernel on the other interpreter');
    pids.push(Number(rowsAt(2)[1]));
    assert.ok(existsSync(defaultKernelDir()));
  } finally {
    await host.shutdown();
  }
  // No kernels, no kernelspec folder left.
  const end = Date.now() + 15_000;
  while (pids.some(alive) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(pids.filter(alive), []);
  assert.ok(!existsSync(defaultKernelDir()));
});

test('a port taken between choosing it and the server binding it: another port', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'chad-jupyter-port-'));
  const taken = createServer();
  await new Promise<void>((r) => taken.listen(0, '127.0.0.1', () => r()));
  const port = (taken.address() as { port: number }).port;
  let server: LocalServer | undefined;
  try {
    server = await LocalServer.start(python!, root, { port, timeoutMs: 60_000 });
    assert.notEqual(new URL(server.connection.baseUrl).port, String(port));
    await server.connection.status();
  } finally {
    await server?.stop();
    taken.close();
  }
});

test('a renamed .py file keeps its real kernel (the session follows the file)', { skip: !python && 'set JUPYTER_PYTHON to run it', timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-py-rename-'));
  const path = join(dir, 'before.py');
  const moved = join(dir, 'after.py');
  const text = ['# %%', 'import os', 'print(os.getpid())', ''].join('\n');
  writeFileSync(path, text);
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  installJupyter(plugin, { debounceMs: 0, outputMs: 20 });
  const host = TestHost.inProcess(plugin, { projectRoot: dir });
  const call = (method: string, params: unknown) => host.request<any>('service/call', { caller: 'python', service: 'jupyter-kernel', method, params, callerDir: dir }, { timeoutMs: 60_000 });
  const pid = (p: string) => (host.decorations(p, 'outputs')?.decorations ?? []).flatMap((d: any) => (d.lines ?? []).map((l: any) => l.text)).find((t: string) => /^\d+$/.test(t));
  const until = async (check: () => unknown, what: string) => {
    const end = Date.now() + 60_000;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  try {
    await host.initialize({ projectRoot: dir, settings: { python }, capabilities: { documents: true, views: true } });
    host.openDocument(path, text, 'python');
    await call('runCell', { path, code: 'import os\nprint(os.getpid())', startLine: 0 });
    await until(() => pid(path), 'the pid');
    const first = pid(path);
    renameSync(path, moved);
    host.closeDocument(path);
    host.openDocument(moved, text, 'python');
    await until(() => pid(moved) === first, 'the outputs at the new path');
    await call('runCell', { path: moved, code: 'import os\nprint(os.getpid())\nprint(1)', startLine: 0 });
    await until(() => (host.decorations(moved, 'outputs')?.decorations ?? []).some((d: any) => (d.lines ?? []).some((l: any) => l.text === '1')), 'the run at the new path');
    assert.equal(pid(moved), first);
  } finally {
    await host.shutdown();
  }
});
