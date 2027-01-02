// Chad hands over a file (`surface/open`): show it on one of our pages in a
// tab of the Browser plugin, then close the empty tab Chad made for it.
// The page asks for the file's bytes with messages: { request, type, … },
// answered with { request, result } or { request, error }.
import { basename } from 'node:path';
import { isServiceUnavailable } from '../vendor/plugin-sdk/index.ts';
import type { Plugin } from '../vendor/plugin-sdk/index.ts';
import type { Tools } from './ffmpeg.ts';
import { kindOf } from './formats.ts';
import type { MediaKind } from './formats.ts';
import { openInApp } from './open-in-app.ts';
import { FileSession } from './session.ts';
import type { Question } from './session.ts';
import { prepareTools } from './tools.ts';

const WEB_PANEL = 'web-panel';
const PAGES: Record<MediaKind, string> = { video: 'web/player.html', audio: 'web/player.html', pdf: 'web/pdf.html' };
// Nerd Font glyphs for the tabs.
const ICONS: Record<MediaKind, string> = { video: '\uf03d', audio: '\uf001', pdf: '\uf1c1' };

interface OpenFile {
  path: string;
  session: FileSession;
}

export interface ViewerOptions {
  getTools?: () => Promise<Tools | undefined>;
  openInApp?: (path: string) => void;
}

export function installViewer(plugin: Plugin, options: ViewerOptions = {}): void {
  const openApp = options.openInApp ?? openInApp;
  const getTools = options.getTools ?? (() => prepareTools(plugin));
  let tools: Promise<Tools | undefined> | undefined;
  const filesByPanel = new Map<string, OpenFile>();
  /** A page may ask before Chad has told us which panel it is. */
  let opening: Promise<void> = Promise.resolve();

  /** Found or downloaded once; tried again with the next file when that failed. */
  function toolsNow(): Promise<Tools | undefined> {
    tools ??= getTools().then((found) => {
      if (!found) tools = undefined;
      return found;
    });
    return tools;
  }

  async function showFile(path: string): Promise<void> {
    const kind = kindOf(path);
    if (!kind) throw new Error(`Media Viewer doesn't open ${basename(path)}`);
    const { panel } = await plugin.serviceRequest<{ panel: string }>(WEB_PANEL, 'open', {
      page: PAGES[kind],
      title: basename(path),
      icon: ICONS[kind],
      // The same file again: its tab comes to the front.
      key: path,
    });
    if (!filesByPanel.has(panel)) filesByPanel.set(panel, { path, session: new FileSession(path, toolsNow()) });
  }

  async function openTab(surface: string, path: string | undefined): Promise<void> {
    try {
      if (path) await showFile(path);
    } catch (error) {
      plugin.message('error', isServiceUnavailable(error) ? 'Media Viewer needs the Browser plugin: install it or turn it on' : (error as Error).message);
    }
    plugin.notify('surface/close', { surface });
  }

  async function hearPage(panel: string, question: Question): Promise<void> {
    const file = filesByPanel.get(panel);
    if (!file) return;
    if (question.type === 'openInApp') return openApp(file.path);
    if (question.type === 'link') return openLink(question.url);
    const { request } = question;
    const reply = await file.session.answer(question).then((result) => ({ request, result }), (error: Error) => ({ request, error: error.message }));
    if (filesByPanel.has(panel)) plugin.serviceNotify(WEB_PANEL, 'post', { panel, message: reply });
  }

  function openLink(url: unknown): void {
    if (typeof url !== 'string' || !/^(https?:\/\/|mailto:)/i.test(url)) return;
    // Refused or failed: Chad has told the user.
    plugin.openExternal(url).catch(() => {});
  }

  function forget(panel: string): void {
    filesByPanel.get(panel)?.session.close();
    filesByPanel.delete(panel);
  }

  // Right after the install, so it's there before the first file.
  plugin.onInitialize(() => void toolsNow());

  plugin.onSurfaceOpen(({ surface, path }) => {
    const before = opening;
    opening = before.then(() => openTab(surface, path));
  });

  plugin.onServiceNotify(async ({ service, method, params }) => {
    if (service !== WEB_PANEL) return;
    const { panel, message } = params as { panel: string; message?: unknown };
    await opening;
    if (method === 'closed') forget(panel);
    // A hidden page was dropped: it starts again when shown.
    if (method === 'frozen') filesByPanel.get(panel)?.session.close();
    if (method === 'message' && typeof message === 'object' && message) await hearPage(panel, message as Question);
  });

  const forgetAll = () => [...filesByPanel.keys()].forEach(forget);
  // The Browser plugin stopped: every page is gone.
  plugin.onServiceEnded(forgetAll);
  plugin.onShutdown(forgetAll);
}
