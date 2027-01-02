// The plugin as Chad sees it, with a pretend Browser plugin.
import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Plugin, TestHost } from '../vendor/plugin-sdk/index.ts';
import { installViewer } from '../src/viewer.ts';

const folder = mkdtempSync(join(tmpdir(), 'media-viewer-'));
const pdf = join(folder, 'paper & co.pdf');
writeFileSync(pdf, '%PDF-1.4');

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
}

async function start(options: { browser?: boolean } = {}) {
  const openedApps: string[] = [];
  const plugin = new Plugin({ name: 'media-viewer', version: '0.0.0' });
  installViewer(plugin, { getTools: async () => undefined, openInApp: (path) => void openedApps.push(path) });
  const host = TestHost.inProcess(plugin, { projectRoot: folder });
  await host.useManifest(join(import.meta.dir, '../plugin.toml'));
  const calls: { method: string; params: any }[] = [];
  if (options.browser !== false) {
    host.provideService('web-panel', async (method: string, params: any) => {
      calls.push({ method, params });
      return method === 'open' ? { panel: 'web1', url: 'chad-plugin://media-viewer/' } : null;
    });
  }
  host.answer('env/openExternal', () => true);
  await host.initialize();
  const fromPage = (method: string, params: object) =>
    host.notify('service/notify', { provider: 'browser', service: 'web-panel', method, params: { panel: 'web1', ...params } });
  return { host, calls, openedApps, fromPage };
}

test('a file opens as a page, and its own empty tab closes after', async () => {
  const { host, calls } = await start();
  host.notify('surface/open', { surface: 'f1', kind: 'viewer', path: pdf });
  await until(() => host.notifications('surface/close').length === 1);
  expect(host.notifications('surface/close')[0]!.params).toEqual({ surface: 'f1' });
  expect(calls[0]!.params).toMatchObject({ page: 'web/pdf.html', title: 'paper & co.pdf', key: pdf });
  await host.shutdown();
});

const answers = (host: TestHost) => host.notifications('service/notify').map((n) => n.params.params.message);

test('the page asks and gets answers, even before the tab is ready', async () => {
  const { host, fromPage } = await start();
  host.notify('surface/open', { surface: 'f1', kind: 'viewer', path: pdf });
  fromPage('message', { message: { request: 1, type: 'read', start: 0, end: 4 } });
  fromPage('message', { message: { request: 2, type: 'nonsense' } });
  await until(() => answers(host).length === 2);
  expect(answers(host)).toContainEqual({ request: 1, result: { data: Buffer.from('%PDF').toString('base64') } });
  expect(answers(host).find((a) => a.request === 2).error).toBeString();
  await host.shutdown();
});

test('a closed page gets no more answers', async () => {
  const { host, fromPage } = await start();
  host.notify('surface/open', { surface: 'f1', kind: 'viewer', path: pdf });
  await until(() => host.notifications('surface/close').length === 1);
  fromPage('closed', {});
  fromPage('message', { message: { request: 1, type: 'info' } });
  await Bun.sleep(50);
  expect(answers(host)).toEqual([]);
  await host.shutdown();
});

test('the page can open its own file in an app, and web links only', async () => {
  const { host, openedApps, fromPage } = await start();
  host.notify('surface/open', { surface: 'f1', kind: 'viewer', path: pdf });
  await until(() => host.notifications('surface/close').length === 1);
  fromPage('message', { message: { type: 'openInApp', path: '/etc/passwd' } });
  fromPage('message', { message: { type: 'link', url: 'file:///etc/passwd' } });
  fromPage('message', { message: { type: 'link', url: 'https://example.com/' } });
  fromPage('message', { message: null });
  await until(() => host.requests('env/openExternal').length > 0);
  expect(openedApps).toEqual([pdf]);
  expect(host.requests('env/openExternal').map((r) => r.params.url)).toEqual(['https://example.com/']);
  await host.shutdown();
});

test('without the Browser plugin the user hears what to do', async () => {
  const { host } = await start({ browser: false });
  host.notify('surface/open', { surface: 'f1', kind: 'viewer', path: pdf });
  await until(() => host.notifications('surface/close').length === 1);
  expect(JSON.stringify(host.received())).toContain('Browser plugin');
  await host.shutdown();
});
