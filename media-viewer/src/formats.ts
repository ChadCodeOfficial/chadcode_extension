// Which files the viewer opens, and which of them the browser plays itself.
import { extname } from 'node:path';

export type MediaKind = 'video' | 'audio' | 'pdf';

/** What ffprobe says about a file. */
export interface Probe {
  /** Seconds; undefined when the file doesn't say. */
  duration?: number;
  videoCodec?: string;
  audioCodec?: string;
}

// The same list as plugin.toml's `files`. Not .ts, .mts and .dts: source code.
export const EXTENSIONS: Record<MediaKind, string[]> = {
  video: ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.3gp', '.wmv', '.flv', '.ogv', '.vob', '.m2ts'],
  audio: ['.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.aif', '.aiff', '.wma', '.m4b', '.mka', '.mp2', '.ac3', '.eac3', '.caf', '.amr'],
  pdf: ['.pdf'],
};

// The Browser plugin's Chromium has no H.264, HEVC or AAC.
const BROWSER_CONTAINERS = ['.mp4', '.m4v', '.mov', '.webm', '.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus'];
/** Hardly ever with anything else in them: no need to look before playing. */
const SURELY_PLAY = ['.webm', '.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus'];
const BROWSER_VIDEO_CODECS = ['vp8', 'vp9', 'av1'];
const BROWSER_AUDIO_CODECS = ['mp3', 'opus', 'vorbis', 'flac', 'pcm_u8', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le'];

function extensionOf(path: string): string {
  return extname(path).toLowerCase();
}

export function kindOf(path: string): MediaKind | undefined {
  const extension = extensionOf(path);
  return (Object.keys(EXTENSIONS) as MediaKind[]).find((kind) => EXTENSIONS[kind].includes(extension));
}

/** Files without an index: a jump may land after the picture it needs. */
export function jumpsRoughly(path: string): boolean {
  return ['.mpg', '.mpeg', '.vob', '.m2ts'].includes(extensionOf(path));
}

export function surelyPlays(path: string): boolean {
  return SURELY_PLAY.includes(extensionOf(path));
}

export function playsDirectly(path: string, probe: Probe): boolean {
  const videoPlays = !probe.videoCodec || BROWSER_VIDEO_CODECS.includes(probe.videoCodec);
  const audioPlays = !probe.audioCodec || BROWSER_AUDIO_CODECS.includes(probe.audioCodec);
  return BROWSER_CONTAINERS.includes(extensionOf(path)) && videoPlays && audioPlays;
}
