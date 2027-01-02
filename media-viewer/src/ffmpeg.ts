// ffmpeg: what's in a file (ffprobe), and turning formats the browser can't
// play into VP9 and Opus while they play.
import { jumpsRoughly } from './formats.ts';
import type { Probe } from './formats.ts';

export interface Tools {
  ffmpeg: string;
  ffprobe: string;
}

/**
 * How much is converted at once. Bun keeps everything ffmpeg writes in
 * memory, read or not: a span keeps a paused film small.
 */
export const SPAN_SECONDS = 60;
/** Where a jump is rough, it goes this much earlier; the extra is thrown away. */
const LEAD_IN_SECONDS = 10;
const PROBE_TIMEOUT_MS = 15_000;
/** Apps started from the Dock may not have these on PATH. */
const USUAL_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
/**
 * Only real media formats: a playlist renamed to .mp4 could make ffmpeg read
 * other files. And only local files: nothing in a file can reach the network.
 */
const FORMATS = 'mov,mp4,m4a,3gp,matroska,webm,avi,mpeg,mpegts,mpegvideo,asf,flv,mp3,wav,flac,ogg,aac,aiff,ac3,eac3,caf,amr';
const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', FORMATS];

/** The computer's own ffmpeg, if it can make what the player needs. */
export async function findTools(): Promise<Tools | undefined> {
  const PATH = [process.env.PATH ?? '', ...USUAL_FOLDERS].join(process.platform === 'win32' ? ';' : ':');
  const ffmpeg = Bun.which('ffmpeg', { PATH });
  const ffprobe = Bun.which('ffprobe', { PATH });
  if (!ffmpeg || !ffprobe) return undefined;
  const encoders = await Bun.$`${ffmpeg} -v error -encoders`.nothrow().quiet().text();
  return encoders.includes('libvpx-vp9') && encoders.includes('libopus') ? { ffmpeg, ffprobe } : undefined;
}

export function readProbe(json: string): Probe {
  const { format, streams = [] } = JSON.parse(json);
  const isCoverArt = (stream: any) => stream.disposition?.attached_pic === 1;
  const codecOf = (type: string) => streams.find((s: any) => s.codec_type === type && !isCoverArt(s))?.codec_name;
  return { duration: Number(format?.duration) || undefined, videoCodec: codecOf('video'), audioCodec: codecOf('audio') };
}

export interface Song {
  title?: string;
  artist?: string;
}

/** Formats keep tags on the file or on its sound, as "title" or "TITLE". */
export function readSong(json: string): Song {
  const { format, streams = [] } = JSON.parse(json);
  const tags = [format, ...streams].flatMap((part: any) => Object.entries(part?.tags ?? {}));
  const tagOf = (name: string) => tags.find(([key]) => key.toLowerCase() === name)?.[1] as string | undefined;
  return { title: tagOf('title'), artist: tagOf('artist') };
}

/** Undefined when ffprobe can't read the file. */
export async function probeFile(tools: Tools, path: string): Promise<Probe | undefined> {
  const json = await askFfprobe(tools, path);
  return json === undefined ? undefined : readProbe(json);
}

export async function songOf(tools: Tools, path: string): Promise<Song> {
  return readSong((await askFfprobe(tools, path)) ?? '{}');
}

/** The cover picture in a song, as a JPEG; empty when it has none. */
export async function coverOf(tools: Tools, path: string): Promise<Uint8Array> {
  const command = [tools.ffmpeg, '-v', 'error', '-nostdin', ...SAFE_INPUT, '-i', `file:${path}`,
    '-map', '0:v:0', '-frames:v', '1', '-vf', "scale='min(600,iw)':-2", '-f', 'mjpeg', 'pipe:1'];
  const ffmpeg = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: PROBE_TIMEOUT_MS });
  return new Response(ffmpeg.stdout).bytes();
}

async function askFfprobe(tools: Tools, path: string): Promise<string | undefined> {
  const command = [tools.ffprobe, '-v', 'error', ...SAFE_INPUT, '-show_format', '-show_streams', '-of', 'json', `file:${path}`];
  const ffprobe = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: PROBE_TIMEOUT_MS });
  const json = await new Response(ffprobe.stdout).text();
  return (await ffprobe.exited) === 0 ? json : undefined;
}

export function convertArguments(path: string, startSeconds: number): string[] {
  const jump = jumpsRoughly(path) ? Math.max(0, startSeconds - LEAD_IN_SECONDS) : startSeconds;
  const extra = startSeconds - jump;
  return [
    '-v', 'error', '-nostdin',
    ...SAFE_INPUT,
    // No jump to 0: in a file without an index it lands somewhere else.
    ...(jump > 0 ? ['-ss', String(jump)] : []),
    '-i', `file:${path}`,
    ...(extra > 0 ? ['-ss', String(extra)] : []),
    '-t', String(SPAN_SECONDS),
    // The first video (not cover art) and the first sound, if there are any.
    '-map', '0:V:0?', '-map', '0:a:0?',
    // At most 1920 wide, so 4K converts faster than it plays.
    '-vf', "scale='min(1920,iw)':-2", '-pix_fmt', 'yuv420p',
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-b:v', '6M',
    '-c:a', 'libopus', '-b:a', '160k', '-ar', '48000', '-ac', '2',
    // In half-second fragments, so it plays while it's written. Not WebM:
    // ffmpeg writes its Opus 7 ms late there, out of order with the video,
    // which the browser refuses.
    '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof', '-frag_duration', '500000', 'pipe:1',
  ];
}

export type Conversion = ReturnType<typeof startConversion>;

/** ffmpeg writing one span as MP4 to its stdout. */
export function startConversion(tools: Tools, path: string, startSeconds: number) {
  return Bun.spawn([tools.ffmpeg, ...convertArguments(path, startSeconds)], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
}
