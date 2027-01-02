import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOWNLOADS, install } from '../src/install.ts';

const folder = mkdtempSync(join(tmpdir(), 'media-viewer-'));
const packed = Bun.gzipSync(Buffer.from('#!/bin/sh\necho works\n'));
const sha256 = new Bun.CryptoHasher('sha256').update(packed).digest('hex');
let requests = 0;
const web = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: (request) => (requests++, request.url.endsWith('/gone') ? new Response(null, { status: 404 }) : new Response(packed)),
});
afterAll(() => {
  web.stop(true);
  rmSync(folder, { recursive: true });
});
const url = `http://127.0.0.1:${web.port}/tool.gz`;
const noSignal = new AbortController().signal;

test('downloads, checks and unpacks a program, once', async () => {
  const target = join(folder, 'deep/er/tool');
  let bytes = 0;
  await install({ url, sha256 }, target, (count) => (bytes += count), noSignal);
  await install({ url, sha256 }, target, () => {}, noSignal);
  expect(requests).toBe(1);
  expect(bytes).toBe(packed.length);
  expect(statSync(target).mode & 0o100).toBe(0o100);
  expect(await Bun.file(target).text()).toContain('echo works');
});

test('anything else than expected is refused and leaves nothing', async () => {
  const target = join(folder, 'bad/tool');
  await expect(install({ url, sha256: '0'.repeat(64) }, target, () => {}, noSignal)).rejects.toThrow('checksum');
  await expect(install({ url: `http://127.0.0.1:${web.port}/gone`, sha256 }, target, () => {}, noSignal)).rejects.toThrow('404');
  await expect(install({ url, sha256 }, target, () => {}, AbortSignal.abort())).rejects.toThrow();
  expect(existsSync(target) || (existsSync(join(folder, 'bad')) && readdirSync(join(folder, 'bad')).length > 0)).toBe(false);
});

test('every platform Chad runs on has pinned downloads', () => {
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']) {
    for (const tool of ['ffmpeg', 'ffprobe'] as const) {
      const download = DOWNLOADS[platform]![tool];
      expect(download.url).toStartWith('https://github.com/');
      expect(download.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  }
});
