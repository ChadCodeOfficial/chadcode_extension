// The jupyter_server client and the kernel protocol, against a fake server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KernelConnection } from '../src/kernel.ts';
import { OutputCollector } from '../src/outputs.ts';
import { ServerConnection } from '../src/server.ts';
import { FakeKernel, FakeSocket, fakeServer } from './fake.ts';

test('REST: token header, kernelspecs, sessions, interrupt, restart; bad token', async () => {
  const s = fakeServer({ specs: { python3: { display_name: 'Python 3', language: 'python' }, ir: { display_name: 'R', language: 'R' } } });
  assert.deepEqual(await s.connection.status(), { version: '2.0.0' });
  const specs = await s.connection.kernelSpecs();
  assert.equal(specs.default, 'python3');
  assert.deepEqual(specs.specs[1], { name: 'ir', displayName: 'R', language: 'R' });
  const session = await s.connection.createSession('nb/a.ipynb', 'python3');
  assert.deepEqual(session.kernel, { id: 'k1', name: 'python3' });
  const post = s.calls.find((c) => c.method === 'POST')!;
  assert.deepEqual(post.body, { path: 'nb/a.ipynb', name: 'a.ipynb', type: 'notebook', kernel: { name: 'python3' } });
  assert.ok(s.calls.every((c) => c.auth === 'token tok'));
  await s.connection.interrupt('k1');
  await s.connection.restart('k1');
  await s.connection.deleteSession('s1');
  assert.deepEqual(
    s.calls.slice(-3).map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ['POST /api/kernels/k1/interrupt', 'POST /api/kernels/k1/restart', 'DELETE /api/sessions/s1'],
  );
  const bad = new ServerConnection('http://fake:8888/', 'wrong', { fetch: s.fetch });
  await assert.rejects(bad.status(), /refused the token/);
});

test('the channels URL carries the session and the token', () => {
  const s = new ServerConnection('https://hub.example/user/me/', 'a b', { fetch: async () => ({ ok: true, status: 200, text: async () => '' }) });
  const k = s.kernel('k9', 's9');
  assert.equal(k.url, 'wss://hub.example/user/me/api/kernels/k9/channels?session_id=s9&token=a+b');
});

test('execute: outputs, execution count, reply after idle', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  const statuses: string[] = [];
  conn.onStatus((s) => statuses.push(s));
  await conn.connect();
  const info = await conn.kernelInfo();
  assert.equal(info.language_info.name, 'python');
  const c = new OutputCollector();
  let count = 0;
  let started = false;
  const reply = await conn.execute("print('hi')\nprint('there')\n1+1", {
    onIopub: (t, content) => c.handle(t, content),
    onCount: (n) => (count = n),
    onStart: () => (started = true),
  });
  assert.deepEqual(reply, { status: 'ok', executionCount: 1 });
  assert.equal(count, 1);
  assert.ok(started);
  assert.deepEqual(c.outputs, [
    { name: 'stdout', output_type: 'stream', text: ['hi\n', 'there\n'] },
    { data: { 'text/plain': ['2'] }, execution_count: 1, metadata: {}, output_type: 'execute_result' },
  ]);
  const sent = kernel.requests.find((r) => r.header.msg_type === 'execute_request')!;
  assert.equal(sent.channel, 'shell');
  assert.equal(sent.header.version, '5.3');
  assert.equal(sent.header.session, conn.session);
  assert.equal(sent.content.stop_on_error, true);
  assert.ok(statuses.includes('busy') && statuses.at(-1) === 'idle');
});

test('execute: errors, queued executions in order, interrupt', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await conn.connect();
  const err = await conn.execute('1/0');
  assert.equal(err.status, 'error');
  assert.equal(err.ename, 'ZeroDivisionError');
  const order: number[] = [];
  await Promise.all([1, 2, 3].map((n) => conn.execute(`${n}`, { onCount: () => order.push(n) })));
  assert.deepEqual(order, [1, 2, 3]);
  const hanging = conn.execute('import time; time.sleep(100)');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(conn.busyCount, 1);
  kernel.interrupt();
  const r = await hanging;
  assert.equal(r.status, 'error');
  assert.equal(r.ename, 'KeyboardInterrupt');
});

test('silent execution with user_expressions', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await conn.connect();
  const r = await conn.execute('def f(): pass', { silent: true, userExpressions: { v: 'f()' } });
  assert.equal(r.userExpressions?.v.status, 'ok');
  const sent = kernel.requests.at(-1)!;
  assert.equal(sent.content.silent, true);
  assert.equal(sent.content.store_history, false);
});

test('a closed socket fails what waits; a failed connect rejects; abandon', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await conn.connect();
  const hanging = conn.execute('sleep');
  await new Promise((r) => setTimeout(r, 5));
  kernel.sockets[0].close();
  await assert.rejects(hanging, /closed/);
  assert.equal(conn.status, 'dead');
  const bad = new KernelConnection('ws://x?token=secret', (url) => new FakeSocket(url, kernel, true));
  await assert.rejects(bad.connect(), (e: Error) => /can't connect/.test(e.message) && !e.message.includes('secret'));
  const again = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await again.connect();
  const h = again.execute('sleep');
  again.abandon('the kernel restarted');
  await assert.rejects(h, /restarted/);
  again.close();
  await assert.rejects(again.execute('1'), /not connected/);
});

test('an aborted request (no idle of its own) still ends', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await conn.connect();
  const r = await conn.execute('ABORT');
  assert.equal(r.status, 'aborted');
});

test('a kernel that dies mid-run (the server restarts it) fails what runs, not later requests', async () => {
  const kernel = new FakeKernel();
  const conn = new KernelConnection('ws://x', (url) => new FakeSocket(url, kernel));
  await conn.connect();
  const dying = conn.execute('DIE');
  const result = await Promise.race([dying.then(() => 'resolved', (e: Error) => e.message), new Promise((r) => setTimeout(() => r('hung'), 500))]);
  assert.match(String(result), /kernel died/);
  // The restarted kernel works, outputs too (its iopub was nudged first).
  const c = new OutputCollector();
  const r = await conn.execute("print('after')", { onIopub: (t, content) => c.handle(t, content) });
  assert.equal(r.status, 'ok');
  assert.deepEqual(c.outputs, [{ name: 'stdout', output_type: 'stream', text: ['after\n'] }]);
});
