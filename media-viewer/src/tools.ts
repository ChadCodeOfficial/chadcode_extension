// The ffmpeg the plugin uses: the computer's own, else one it downloads.
import { join } from 'node:path';
import type { Plugin } from '../vendor/plugin-sdk/index.ts';
import { findTools } from './ffmpeg.ts';
import type { Tools } from './ffmpeg.ts';
import { DOWNLOADS, install } from './install.ts';

/** Both downloads together, about; for the percentage only. */
const ABOUT_BYTES: Record<string, number> = { 'darwin-arm64': 38.5e6, 'darwin-x64': 50.5e6, 'linux-x64': 58.6e6, 'linux-arm64': 51e6, 'win32-x64': 59.1e6 };
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** Undefined when there's none and it couldn't be downloaded (the user is told why). */
export async function prepareTools(plugin: Plugin): Promise<Tools | undefined> {
  const own = await findTools();
  if (own) return own;
  try {
    return await downloadTools(plugin);
  } catch (error) {
    plugin.message('warning', `Media Viewer couldn't download ffmpeg, which MP4 and some other formats need: ${(error as Error).message}`);
    return undefined;
  }
}

async function downloadTools(plugin: Plugin): Promise<Tools> {
  const platform = `${process.platform}-${process.arch}`;
  const downloads = DOWNLOADS[platform];
  if (!downloads) throw new Error(`there is none for ${platform}`);
  const folder = join(plugin.dataDir(), 'ffmpeg-6.1.1');
  const ending = process.platform === 'win32' ? '.exe' : '';
  const tools: Tools = { ffmpeg: join(folder, `ffmpeg${ending}`), ffprobe: join(folder, `ffprobe${ending}`) };
  const isInstalled = (await Bun.file(tools.ffmpeg).exists()) && (await Bun.file(tools.ffprobe).exists());
  if (isInstalled) return tools;
  return plugin.withProgress({ title: 'Media Viewer: getting ffmpeg', cancellable: true }, async (progress, cancelled) => {
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
    let bytes = 0;
    let shown = 0;
    const onBytes = (count: number) => {
      bytes += count;
      const percent = Math.min(99, Math.floor((100 * bytes) / ABOUT_BYTES[platform]!));
      if (percent > shown) progress.report({ percent: (shown = percent) });
    };
    await Promise.all([install(downloads.ffmpeg, tools.ffmpeg, onBytes, signal), install(downloads.ffprobe, tools.ffprobe, onBytes, signal)]);
    return tools;
  });
}
