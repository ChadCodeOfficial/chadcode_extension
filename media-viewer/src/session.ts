// One open file: answers what its page asks. The page never names a file,
// so it can only reach its own.
import { basename } from 'node:path';
import { SPAN_SECONDS, coverOf, probeFile, songOf, startConversion } from './ffmpeg.ts';
import type { Conversion, Tools } from './ffmpeg.ts';
import { kindOf, playsDirectly, surelyPlays } from './formats.ts';

/** A message holds at most 1 MB of JSON, and base64 adds a third. */
export const MAX_READ = 512 * 1024;
/** Larger files are converted as they play instead of being loaded whole. */
const MAX_WHOLE_FILE = 64 * 1024 * 1024;

/** As it came from the page: nothing in it is checked yet. */
export type Question = Record<string, unknown>;

export class FileSession {
  /** Converting now, for the page's player. */
  ffmpeg: Conversion | undefined;
  readonly #path: string;
  readonly #tools: Promise<Tools | undefined>;
  #converted: ReadableStreamDefaultReader<Uint8Array> | undefined;
  /** Converted, but too much for the last message. */
  #leftover: Uint8Array = new Uint8Array();

  /** `tools`: undefined when there's no ffmpeg; it may still be downloading. */
  constructor(path: string, tools: Promise<Tools | undefined>) {
    this.#path = path;
    this.#tools = tools;
  }

  async answer(question: Question): Promise<object> {
    switch (question.type) {
      case 'info': return this.#info(question.look === true);
      case 'song': return this.#song();
      case 'read': return this.#read(question.start, question.end);
      case 'convert': return this.#convert(question.start);
      case 'next': return this.#nextConverted();
      default: throw new Error('Unknown question');
    }
  }

  close(): void {
    this.ffmpeg?.kill('SIGKILL');
    this.ffmpeg = undefined;
    this.#converted = undefined;
    this.#leftover = new Uint8Array();
  }

  /** What the file is and how to play it. `look`: also when it surely plays as it is. */
  async #info(look: boolean): Promise<object> {
    const file = Bun.file(this.#path);
    if (!(await file.exists())) throw new Error('The file is no longer there');
    const kind = kindOf(this.#path);
    const isSmall = file.size <= MAX_WHOLE_FILE;
    const about = { name: basename(this.#path), path: this.#path, kind, size: file.size, mimeType: file.type };
    if (kind === 'pdf' || (!look && isSmall && surelyPlays(this.#path))) return { ...about, play: 'whole', hasVideo: kind === 'video' };

    const tools = await this.#tools;
    const probe = tools && (await probeFile(tools, this.#path));
    return {
      ...about,
      // Without ffprobe's answer the browser just tries.
      play: !probe || (isSmall && playsDirectly(this.#path, probe)) ? 'whole' : 'converted',
      duration: probe?.duration,
      hasVideo: probe ? probe.videoCodec !== undefined : kind === 'video',
      hasAudio: probe?.audioCodec !== undefined,
      canConvert: probe !== undefined,
      hasFfmpeg: tools !== undefined,
    };
  }

  /** What a song's file says about it, for show. */
  async #song(): Promise<object> {
    const tools = await this.#tools;
    if (!tools || kindOf(this.#path) !== 'audio') return { title: undefined, artist: undefined, cover: undefined };
    const [song, cover] = await Promise.all([songOf(tools, this.#path), coverOf(tools, this.#path)]);
    const fitsMessage = cover.length > 0 && cover.length <= MAX_READ;
    return { ...song, cover: fitsMessage ? toBase64(cover) : undefined };
  }

  /** Bytes from `start` up to (not including) `end`. */
  async #read(start: unknown, end: unknown): Promise<object> {
    if (!isWhole(start) || !isWhole(end) || end < start || end - start > MAX_READ) throw new Error('Not a part of the file');
    return { data: toBase64(await Bun.file(this.#path).slice(start, end).bytes()) };
  }

  /** Converts one span from `start` seconds on; `next` gives it piece by piece. */
  async #convert(start: unknown): Promise<object> {
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) throw new Error('Not a time');
    const tools = await this.#tools;
    if (!tools) throw new Error('There is no ffmpeg');
    this.close();
    this.ffmpeg = startConversion(tools, this.#path, start);
    this.#converted = this.ffmpeg.stdout.getReader();
    return { seconds: SPAN_SECONDS };
  }

  async #nextConverted(): Promise<object> {
    if (!this.#converted) throw new Error('Nothing is being converted');
    if (this.#leftover.length === 0) {
      const { value, done } = await this.#converted.read();
      if (done) return { data: '', done: true };
      this.#leftover = value;
    }
    const piece = this.#leftover.subarray(0, MAX_READ);
    this.#leftover = this.#leftover.subarray(MAX_READ);
    return { data: toBase64(piece), done: false };
  }
}

function isWhole(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}
