// Plays a file ffmpeg converts while it plays. The program converts one span
// (a minute) at a time; the next one is asked for when it's nearly needed.
import { ask } from './common.js';

/** Stop asking while this much is ready to play. */
const SECONDS_AHEAD = 30;
/** What was played longer ago is dropped: the browser's buffer is limited. */
const SECONDS_BEHIND = 20;

/** Streams into `media`, from `start` seconds on. `onError` hears what went wrong. */
export function streamConverted(media, info, start, onError) {
  const source = new MediaSource();
  let buffer;
  /** Counts seeks: an older run of `fill` stops when it changes. */
  let run = 0;

  const until = (target, event) => new Promise((resolve) => target.addEventListener(event, resolve, { once: true }));
  const isBuffered = (time) => ranges(media.buffered).some(([from, to]) => from <= time && time < to);
  const secondsAhead = () => ranges(media.buffered).reduce((ahead, [from, to]) => (from <= media.currentTime && media.currentTime <= to ? to - media.currentTime : ahead), 0);

  /** Changes the buffer once it's free, unless a seek made this run old. */
  async function change(isOld, action) {
    while (buffer.updating) await until(buffer, 'updateend');
    if (isOld()) return;
    action();
    while (buffer.updating) await until(buffer, 'updateend');
  }

  async function dropPlayed(isOld) {
    const old = media.currentTime - SECONDS_BEHIND;
    if (old > 0 && media.buffered.length && media.buffered.start(0) < old) await change(isOld, () => buffer.remove(0, old));
  }

  /** Converts and buffers span after span, from `time` to the end. */
  async function fill(time) {
    const mine = ++run;
    const isOld = () => mine !== run;
    await change(isOld, () => {
      // Played to the end: the source is closed until something changes.
      if (source.readyState === 'open') buffer.abort();
      buffer.remove(0, Infinity);
    });
    let from = time;
    while (!isOld() && from < (info.duration ?? Infinity)) {
      const { seconds } = await ask('convert', { start: from });
      if (isOld()) return;
      buffer.timestampOffset = from;
      const isEmpty = await appendSpan(isOld);
      if (isEmpty) break;
      from += seconds;
    }
    if (isOld()) return;
    if (!media.buffered.length && time === 0) throw new Error("ffmpeg can't convert this file");
    if (source.readyState === 'open') source.endOfStream();
  }

  /** True when the span had nothing in it: the file ended before. */
  async function appendSpan(isOld) {
    let isEmpty = true;
    while (!isOld()) {
      while (secondsAhead() > SECONDS_AHEAD && !isOld()) await until(media, 'timeupdate');
      if (isOld()) break;
      const { data, done } = await ask('next');
      if (isOld() || done) break;
      await change(isOld, () => buffer.appendBuffer(data));
      await dropPlayed(isOld);
      isEmpty = false;
    }
    return isEmpty;
  }

  const startFilling = (time) => fill(time).catch(onError);

  source.addEventListener('sourceopen', () => {
    buffer = source.addSourceBuffer(convertedType(info));
    if (info.duration) source.duration = info.duration;
    media.currentTime = start;
    startFilling(start);
  }, { once: true });
  media.addEventListener('seeking', () => {
    if (buffer && !isBuffered(media.currentTime) && media.currentTime !== start) startFilling(media.currentTime);
    start = undefined;
  });
  media.src = URL.createObjectURL(source);
}

function ranges(buffered) {
  return Array.from({ length: buffered.length }, (_, i) => [buffered.start(i), buffered.end(i)]);
}

/** What src/ffmpeg.ts makes. */
function convertedType({ hasVideo, hasAudio }) {
  const codecs = [hasVideo && 'vp09.00.41.08', hasAudio && 'opus'].filter(Boolean).join(',');
  return `${hasVideo ? 'video' : 'audio'}/mp4; codecs="${codecs}"`;
}
