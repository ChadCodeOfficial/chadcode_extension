import { describe, expect, test } from 'bun:test';
import { EXTENSIONS, kindOf, playsDirectly } from '../src/formats.ts';

describe('kindOf', () => {
  test('knows videos, audio and PDFs by extension, in any case', () => {
    expect(kindOf('/a/My Film.MP4')).toBe('video');
    expect(kindOf('/a/song.m4a')).toBe('audio');
    expect(kindOf('/a/paper.Pdf')).toBe('pdf');
  });
  test('refuses everything else', () => {
    expect(kindOf('/a/notes.txt')).toBeUndefined();
    expect(kindOf('/a/mp4')).toBeUndefined();
  });
});

test('Chad opens exactly the files the program knows', async () => {
  const manifest = Bun.TOML.parse(await Bun.file(`${import.meta.dir}/../plugin.toml`).text()) as { surfaces: { files: string[] }[] };
  expect(manifest.surfaces[0]!.files.toSorted()).toEqual(Object.values(EXTENSIONS).flat().map((extension) => `*${extension}`).toSorted());
});

test('source code is never taken for video', () => {
  for (const name of ['app.ts', 'app.mts', 'board.dts']) expect(kindOf(name)).toBeUndefined();
});

describe('playsDirectly', () => {
  const probed = (videoCodec?: string, audioCodec?: string) => ({ duration: 1, videoCodec, audioCodec });
  test('formats the browser decodes', () => {
    expect(playsDirectly('a.webm', probed('vp9', 'opus'))).toBe(true);
    expect(playsDirectly('a.mp4', probed('av1', undefined))).toBe(true);
    expect(playsDirectly('a.mp3', probed(undefined, 'mp3'))).toBe(true);
  });
  test('H.264, HEVC and AAC need converting', () => {
    expect(playsDirectly('a.mp4', probed('h264', 'aac'))).toBe(false);
    expect(playsDirectly('a.mp4', probed('av1', 'aac'))).toBe(false);
    expect(playsDirectly('a.m4a', probed(undefined, 'aac'))).toBe(false);
  });
  test('a container the browser cannot open needs converting, whatever is in it', () => {
    expect(playsDirectly('a.avi', probed('vp9', 'mp3'))).toBe(false);
  });
});
