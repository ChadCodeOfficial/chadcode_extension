// The video and audio page. A file the browser plays itself is loaded whole;
// any other is converted while it plays (stream.js).
import { ask, byId, hideNotice, openInApp, readFile, recall, remember, showNotice, showProblem } from './common.js';
import { streamConverted } from './stream.js';

const PLAY_ICON = 'M8 5l11 7-11 7z';
const PAUSE_ICON = 'M7 5h3v14H7zM14 5h3v14h-3z';
const SKIP_SECONDS = 10;
const ARROW_SECONDS = 5;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
/** The controls over a playing video go away after this long without the mouse. */
const IDLE_MS = 2500;

const media = byId('media');
const seek = byId('seek');
const stage = byId('stage');
let info;
let isConverted = false;
let isDragging = false;
let idleTimer;

const duration = () => info.duration ?? (Number.isFinite(media.duration) ? media.duration : 0);
const isRepeating = () => byId('repeat').getAttribute('aria-pressed') === 'true';

function clock(seconds) {
  const whole = Math.floor(seconds);
  const pad = (n) => String(n).padStart(2, '0');
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  return hours ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

async function playWhole(start) {
  const showLoaded = (bytes) => showNotice(`Loading… ${Math.round((100 * bytes) / info.size)}%`);
  const parts = await readFile(0, info.size, showLoaded);
  media.src = URL.createObjectURL(new Blob(parts, { type: info.mimeType }));
  media.currentTime = start;
}

function playConverted(start) {
  isConverted = true;
  streamConverted(media, info, start, showUnplayable);
}

function play() {
  // Rejected when the source changes meanwhile; real errors come as `error`.
  media.play().catch(() => {});
}

function togglePlay() {
  if (media.paused) play();
  else media.pause();
}

function seekTo(seconds) {
  media.currentTime = Math.min(Math.max(0, seconds), duration() || Infinity);
}

const percent = (part, whole) => `${whole ? Math.min(100, (100 * part) / whole) : 0}%`;

function drawPosition() {
  const shown = isDragging ? Number(seek.value) : media.currentTime;
  byId('position').textContent = clock(shown);
  byId('duration').textContent = duration() ? clock(duration()) : '–:––';
  seek.max = duration();
  seek.value = shown;
  seek.style.setProperty('--filled', percent(shown, duration()));
  seek.setAttribute('aria-valuetext', clock(shown));
}

function drawLoaded() {
  const end = media.buffered.length ? media.buffered.end(media.buffered.length - 1) : 0;
  seek.style.setProperty('--ready', percent(end, duration()));
}

function drawPlaying() {
  byId('play-icon').setAttribute('d', media.paused ? PLAY_ICON : PAUSE_ICON);
  byId('play').setAttribute('aria-label', media.paused ? 'Play' : 'Pause');
  byId('big-play').hidden = !media.paused;
  wakeControls();
}

function drawVolume() {
  const isSilent = media.muted || media.volume === 0;
  byId('mute').setAttribute('aria-pressed', media.muted);
  byId('sound-waves').setAttribute('visibility', isSilent ? 'hidden' : 'visible');
  byId('volume').value = media.muted ? 0 : media.volume;
  byId('volume').style.setProperty('--filled', percent(byId('volume').value, 1));
}

/** Shows the controls, and hides them again while a video plays. */
function wakeControls() {
  clearTimeout(idleTimer);
  stage.classList.remove('idle');
  idleTimer = setTimeout(() => {
    const isUsed = isDragging || byId('controls').matches(':hover, :has(:focus-visible)');
    stage.classList.toggle('idle', !media.paused && !isUsed);
  }, IDLE_MS);
}

function toggleMute() {
  media.muted = !media.muted;
}

function toggleRepeat() {
  byId('repeat').setAttribute('aria-pressed', !isRepeating());
}

function changeSpeed(step) {
  const next = (SPEEDS.indexOf(media.playbackRate) + step + SPEEDS.length) % SPEEDS.length;
  // Also the default: a new source starts with that.
  media.defaultPlaybackRate = media.playbackRate = SPEEDS[next];
  byId('speed').textContent = `${SPEEDS[next]}×`;
}

function onEnded() {
  remember('position', info.path, 0);
  if (!isRepeating()) return;
  seekTo(0);
  play();
}

/** The browser can't play it: convert it, if ffmpeg knows it. */
async function onError() {
  if (!isConverted) info = await ask('info', { look: true });
  if (!isConverted && info.canConvert) playConverted(0);
  else showUnplayable();
}

function showUnplayable() {
  byId('controls').hidden = true;
  showProblem(info.hasFfmpeg
    ? "This file can't be played: it may be damaged."
    : "This format needs ffmpeg, which couldn't be downloaded. Check your internet connection, then open the file again.");
}

function showHoverTime(event) {
  const { left, width } = seek.getBoundingClientRect();
  const part = Math.min(1, Math.max(0, (event.clientX - left) / width));
  byId('hover-time').hidden = false;
  byId('hover-time').style.left = `${part * 100}%`;
  byId('hover-time').textContent = clock(part * duration());
}

function onKey(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const actions = {
    ' ': togglePlay,
    k: togglePlay,
    j: () => seekTo(media.currentTime - SKIP_SECONDS),
    l: () => seekTo(media.currentTime + SKIP_SECONDS),
    ArrowLeft: () => seekTo(media.currentTime - ARROW_SECONDS),
    ArrowRight: () => seekTo(media.currentTime + ARROW_SECONDS),
    m: toggleMute,
    r: toggleRepeat,
  };
  const action = actions[event.key];
  // Space on a focused button presses it; arrows on the volume change that.
  const isForControl = (event.key === ' ' && event.target.tagName === 'BUTTON') || (event.key.startsWith('Arrow') && event.target === byId('volume'));
  if (!action || isForControl) return;
  event.preventDefault();
  wakeControls();
  action();
}

function listenToMedia() {
  const showBuffering = (isOn) => () => (byId('buffering').hidden = !isOn);
  const listeners = {
    timeupdate: [drawPosition, () => remember('position', info.path, media.currentTime)],
    loadedmetadata: [drawPosition],
    loadeddata: [hideNotice, drawLoaded],
    progress: [drawLoaded],
    seeking: [drawPosition],
    seeked: [drawLoaded],
    play: [drawPlaying],
    pause: [drawPlaying],
    waiting: [showBuffering(true)],
    playing: [showBuffering(false)],
    canplay: [showBuffering(false)],
    volumechange: [drawVolume],
    ended: [onEnded],
    error: [onError],
    click: [togglePlay],
  };
  for (const [name, actions] of Object.entries(listeners)) for (const action of actions) media.addEventListener(name, action);
}

function listenToControls() {
  const clicks = {
    play: togglePlay,
    'big-play': togglePlay,
    back: () => seekTo(media.currentTime - SKIP_SECONDS),
    ahead: () => seekTo(media.currentTime + SKIP_SECONDS),
    mute: toggleMute,
    repeat: toggleRepeat,
    speed: (event) => changeSpeed(event.shiftKey ? -1 : 1),
    open: openInApp,
  };
  for (const [id, action] of Object.entries(clicks)) byId(id).addEventListener('click', action);
  seek.addEventListener('input', () => {
    isDragging = true;
    drawPosition();
  });
  seek.addEventListener('change', () => {
    isDragging = false;
    seekTo(Number(seek.value));
  });
  seek.addEventListener('pointermove', showHoverTime);
  seek.addEventListener('pointerleave', () => (byId('hover-time').hidden = true));
  byId('volume').addEventListener('input', (event) => {
    media.muted = false;
    media.volume = Number(event.target.value);
  });
  stage.addEventListener('pointermove', wakeControls);
  document.addEventListener('keydown', onKey);
}

/** Title, artist and cover come when they're known: the song plays before. */
async function showSong() {
  byId('song').hidden = false;
  byId('title').textContent = info.name;
  const { title, artist, cover } = await ask('song');
  if (title) byId('title').textContent = title;
  byId('artist').textContent = artist ?? (title ? info.name : '');
  if (!cover) return;
  byId('cover-picture').src = `data:image/jpeg;base64,${cover}`;
  byId('cover-picture').hidden = false;
}

async function start() {
  byId('notice-open').addEventListener('click', openInApp);
  info = await ask('info');
  document.body.className = info.hasVideo ? 'video' : 'audio';
  listenToMedia();
  listenToControls();
  drawPlaying();
  drawVolume();
  byId('controls').hidden = false;
  if (!info.hasVideo) showSong().catch(() => {});
  const lastPosition = recall('position', info.path);
  if (info.play === 'whole') await playWhole(lastPosition);
  else playConverted(lastPosition);
}

start().catch((error) => showProblem(error.message));
