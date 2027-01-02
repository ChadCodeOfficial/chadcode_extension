// What a page may ask about its file, with real files and real ffmpeg.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTools } from '../src/ffmpeg.ts';
import { FileSession, MAX_READ } from '../src/session.ts';

const folder = mkdtempSync(join(tmpdir(), 'media-viewer-'));
const tools = await findTools();
const ready = Promise.resolve(tools);
const none = Promise.resolve(undefined);
const sound = join(folder, 'a #1 ünï.mp3');
writeFileSync(sound, '0123456789');
afterAll(() => rmSync(folder, { recursive: true }));

const text = (answer: any) => Buffer.from(answer.data, 'base64').toString();

describe('reading', () => {
  const session = new FileSession(sound, none);
  test('a part, cut at the end of the file', async () => {
    expect(text(await session.answer({ type: 'read', start: 2, end: 5 }))).toBe('234');
    expect(text(await session.answer({ type: 'read', start: 8, end: 500 }))).toBe('89');
  });
  test('wrong or too large parts are refused', async () => {
    for (const [start, end] of [[-1, 5], [5, 2], [0, MAX_READ + 1], [0.5, 3], ['0', 3], [0, NaN], [undefined, 4]]) {
      await expect(session.answer({ type: 'read', start, end })).rejects.toThrow();
    }
  });
  test('the page cannot name another file', async () => {
    expect(text(await session.answer({ type: 'read', start: 0, end: 3, path: '/etc/passwd' }))).toBe('012');
  });
  test('unknown questions are refused', async () => {
    for (const question of [{ type: 'delete' }, { type: 'constructor' }, {}]) await expect(session.answer(question)).rejects.toThrow();
  });
  test('a deleted file', async () => {
    await expect(new FileSession(join(folder, 'gone.mp3'), none).answer({ type: 'info' })).rejects.toThrow('no longer there');
  });
});

describe('files the browser surely plays', () => {
  test('do not wait for ffmpeg to be downloaded', async () => {
    const never = new Promise<undefined>(() => {});
    const info = await new FileSession(sound, never).answer({ type: 'info' });
    expect(info).toMatchObject({ name: 'a #1 ünï.mp3', kind: 'audio', size: 10, play: 'whole', hasVideo: false });
  });
  test('are looked into when the browser could not play them', async () => {
    const info = await new FileSession(sound, none).answer({ type: 'info', look: true });
    expect(info).toMatchObject({ canConvert: false, hasFfmpeg: false });
  });
});

describe.skipIf(!tools)('with ffmpeg', () => {
  const film = join(folder, 'film.mp4');
  const clip = join(folder, 'clip.webm');
  const long = join(folder, 'long.mp4');
  beforeAll(async () => {
    await Promise.all([
      Bun.$`ffmpeg -loglevel error -f lavfi -i testsrc=d=4:s=320x180 -f lavfi -i sine=d=4 -c:v libx264 -pix_fmt yuv420p -c:a aac ${film}`,
      Bun.$`ffmpeg -loglevel error -f lavfi -i testsrc=d=1:s=320x180 -c:v libvpx-vp9 -deadline realtime ${clip}`,
      Bun.$`ffmpeg -loglevel error -f lavfi -i testsrc2=d=600:s=640x360:r=10 -c:v libx264 -preset ultrafast -pix_fmt yuv420p ${long}`,
    ]);
  }, 30_000);

  async function readAll(session: FileSession): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (;;) {
      const { data, done } = (await session.answer({ type: 'next' })) as { data: string; done: boolean };
      if (done) return Buffer.concat(parts);
      parts.push(Buffer.from(data, 'base64'));
      expect(parts.at(-1)!.length).toBeLessThanOrEqual(MAX_READ);
    }
  }

  test('H.264 is converted, VP9 is not', async () => {
    const info = await new FileSession(film, ready).answer({ type: 'info' });
    expect(info).toMatchObject({ play: 'converted', canConvert: true, hasVideo: true, hasAudio: true });
    expect((info as any).duration).toBeCloseTo(4, 0);
    expect(await new FileSession(clip, ready).answer({ type: 'info', look: true })).toMatchObject({ play: 'whole', hasAudio: false });
  });
  test('converted video starts where asked', async () => {
    const session = new FileSession(film, ready);
    await session.answer({ type: 'convert', start: 3 });
    const out = join(folder, 'out.mp4');
    await Bun.write(out, await readAll(session));
    const probe = await Bun.$`ffprobe -v error -show_entries stream=codec_name:packet=pts_time -of json ${out}`.json();
    expect(probe.streams.map((s: { codec_name: string }) => s.codec_name).sort()).toEqual(['opus', 'vp9']);
    expect(Math.max(...probe.packets.map((p: { pts_time: string }) => Number(p.pts_time)))).toBeLessThan(1.5);
  });
  test('a song has its title, artist and cover', async () => {
    const song = join(folder, 'song.mp3');
    await Bun.$`ffmpeg -loglevel error -f lavfi -i sine=d=1 -f lavfi -i color=red:s=900x900 -map 0 -map 1 -frames:v 1 -c:v mjpeg -disposition:v attached_pic -metadata title=Morning -metadata artist=Alice ${song}`;
    const details = (await new FileSession(song, ready).answer({ type: 'song' })) as any;
    expect(details).toMatchObject({ title: 'Morning', artist: 'Alice' });
    expect([...Buffer.from(details.cover, 'base64').subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect(await new FileSession(film, ready).answer({ type: 'song' })).toEqual({ title: undefined, artist: undefined, cover: undefined });
  });
  test('old phone sound (8 kHz) is converted to 48 kHz', async () => {
    const old = join(folder, 'old.3gp');
    await Bun.$`ffmpeg -loglevel error -f lavfi -i sine=d=1:r=8000 -c:a aac -ar 8000 ${old}`;
    const session = new FileSession(old, ready);
    await session.answer({ type: 'convert', start: 0 });
    const out = join(folder, 'old-out.mp4');
    await Bun.write(out, await readAll(session));
    expect(await Bun.$`ffprobe -v error -show_entries stream=sample_rate -of csv=p=0 ${out}`.text()).toContain('48000');
  });
  test('a camcorder film has its picture right where one jumps to', async () => {
    const camcorder = join(folder, 'camcorder.m2ts');
    await Bun.$`ffmpeg -loglevel error -f lavfi -i testsrc=d=6:s=320x180 -c:v libx264 -pix_fmt yuv420p -f mpegts ${camcorder}`;
    const session = new FileSession(camcorder, ready);
    await session.answer({ type: 'convert', start: 4 });
    const out = join(folder, 'camcorder.mp4');
    await Bun.write(out, await readAll(session));
    const frames = await Bun.$`ffprobe -v error -select_streams v -show_entries packet=pts_time -of csv=p=0 ${out}`.text();
    expect(frames.trim().split('\n').length).toBe(50);
  });
  test('a bad start is refused', async () => {
    for (const start of [-1, NaN, Infinity, '1;ls', undefined]) {
      await expect(new FileSession(film, ready).answer({ type: 'convert', start })).rejects.toThrow();
    }
  });
  test('a new start and closing both end the ffmpeg before', async () => {
    const session = new FileSession(long, ready);
    await session.answer({ type: 'convert', start: 0 });
    const first = session.ffmpeg!;
    await session.answer({ type: 'convert', start: 60 });
    await first.exited;
    const second = session.ffmpeg!;
    session.close();
    await second.exited;
    expect(session.ffmpeg).toBeUndefined();
  });
  test('converts one span only, so a paused film cannot fill the memory', async () => {
    const session = new FileSession(long, ready);
    const { seconds } = (await session.answer({ type: 'convert', start: 0 })) as { seconds: number };
    await session.ffmpeg!.exited;
    const out = join(folder, 'span.mp4');
    await Bun.write(out, await readAll(session));
    const last = await Bun.$`ffprobe -v error -show_entries packet=pts_time -of csv=p=0 ${out}`.text();
    const times = last.trim().split('\n').map(Number.parseFloat);
    expect(Math.max(...times)).toBeGreaterThan(seconds - 1);
    expect(Math.max(...times)).toBeLessThan(seconds + 0.1);
  }, 15_000);
  test('a playlist dressed as a video opens no other file', async () => {
    const trick = join(folder, 'trick.mp4');
    writeFileSync(trick, `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nfile:${film}\n#EXT-X-ENDLIST\n`);
    const session = new FileSession(trick, ready);
    await session.answer({ type: 'convert', start: 0 });
    expect((await readAll(session)).length).toBe(0);
  });
});
