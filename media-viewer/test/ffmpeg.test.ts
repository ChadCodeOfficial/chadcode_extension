import { expect, test } from 'bun:test';
import { convertArguments, readProbe, readSong } from '../src/ffmpeg.ts';

test('the file is an input named by protocol, never an option or a URL', () => {
  const args = convertArguments('/tmp/-i http:evil.mp4', 12.5);
  expect(args[args.indexOf('-i') + 1]).toBe('file:/tmp/-i http:evil.mp4');
  expect(args[args.indexOf('-ss') + 1]).toBe('12.5');
  expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
  expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('file');
  expect(args.at(-1)).toBe('pipe:1');
});

test('from the start there is no jump: files without an index land elsewhere', () => {
  expect(convertArguments('/a.flv', 0)).not.toContain('-ss');
});

test('sound is always made at 48 kHz, which the browser expects of Opus', () => {
  const args = convertArguments('/a.3gp', 0);
  expect(args[args.indexOf('-ar') + 1]).toBe('48000');
});

test('a song has its title and artist, however the file spells them', () => {
  expect(readSong('{"format":{"tags":{"TITLE":"Morning","Artist":"Alice"}},"streams":[]}')).toEqual({ title: 'Morning', artist: 'Alice' });
  expect(readSong('{"format":{},"streams":[{"tags":{"title":"In the stream"}}]}')).toEqual({ title: 'In the stream', artist: undefined });
  expect(readSong('{}')).toEqual({ title: undefined, artist: undefined });
});

test('reads ffprobe’s answer; cover art is not a video', () => {
  const probe = readProbe(JSON.stringify({
    format: { duration: '61.5' },
    streams: [
      { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
  }));
  expect(probe).toEqual({ duration: 61.5, videoCodec: undefined, audioCodec: 'aac' });
});

test('a file with no length has none', () => {
  expect(readProbe('{"format":{},"streams":[{"codec_type":"video","codec_name":"vp9"}]}').duration).toBeUndefined();
});
