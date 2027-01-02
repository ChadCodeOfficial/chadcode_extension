// Downloads ffmpeg the first time, when the computer has none that fits.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Download {
  url: string;
  /** Of the file at `url`: a program, gzipped. */
  sha256: string;
}

const RELEASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';

function pair(platform: string, ffmpeg: string, ffprobe: string): { ffmpeg: Download; ffprobe: Download } {
  return {
    ffmpeg: { url: `${RELEASE}/ffmpeg-${platform}.gz`, sha256: ffmpeg },
    ffprobe: { url: `${RELEASE}/ffprobe-${platform}.gz`, sha256: ffprobe },
  };
}

/** By `process.platform` and `process.arch`; the sums GitHub publishes. */
export const DOWNLOADS: Record<string, { ffmpeg: Download; ffprobe: Download }> = {
  'darwin-arm64': pair('darwin-arm64', '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa', 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be'),
  'darwin-x64': pair('darwin-x64', '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106', 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186'),
  'linux-x64': pair('linux-x64', 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa', '25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067'),
  'linux-arm64': pair('linux-arm64', '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0', '2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8'),
  'win32-x64': pair('win32-x64', '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77', 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d'),
};

/** Puts the program at `target`, unless it's there. `onBytes` hears how many more arrived. */
export async function install(download: Download, target: string, onBytes: (count: number) => void, signal: AbortSignal): Promise<void> {
  if (existsSync(target)) return;
  const response = await fetch(download.url, { signal });
  if (!response.ok) throw new Error(`${download.url}: ${response.status}`);
  const parts: Uint8Array[] = [];
  for await (const part of response.body!) {
    parts.push(part);
    onBytes(part.length);
  }
  const packed = Buffer.concat(parts);
  if (new Bun.CryptoHasher('sha256').update(packed).digest('hex') !== download.sha256) throw new Error(`${download.url}: wrong checksum`);
  await writeProgram(target, Bun.gunzipSync(packed));
}

/** Beside `target`, then renamed: another window never runs half a program. */
async function writeProgram(target: string, program: Uint8Array): Promise<void> {
  mkdirSync(dirname(target), { recursive: true });
  const unfinished = `${target}-${process.pid}`;
  try {
    await Bun.write(unfinished, program);
    chmodSync(unfinished, 0o755);
    renameSync(unfinished, target);
  } catch (error) {
    rmSync(unfinished, { force: true });
    // Windows: another window was first, and runs it already.
    if (!existsSync(target)) throw error;
  }
}
