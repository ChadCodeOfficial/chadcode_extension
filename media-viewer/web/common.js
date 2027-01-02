// What both pages share: asking the plugin's program (src/session.ts) about
// the file, text in place of the file, and remembering the place in it.

/** As MAX_READ in src/session.ts: the most one message may carry. */
const MAX_READ = 512 * 1024;

export const byId = (id) => document.getElementById(id);

const waiting = new Map();
let lastRequest = 0;

chad.onMessage(({ request, result, error }) => {
  const asked = waiting.get(request);
  waiting.delete(request);
  if (error) asked?.reject(new Error(error));
  else asked?.resolve(result);
});

/** Asks the program; the answer's `data` comes as bytes. */
export async function ask(type, details = {}) {
  const request = ++lastRequest;
  const answered = new Promise((resolve, reject) => waiting.set(request, { resolve, reject }));
  chad.postMessage({ request, type, ...details });
  const result = await answered;
  return 'data' in result ? { ...result, data: bytesOf(result.data) } : result;
}

function bytesOf(base64) {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

/** The file's bytes from `start` up to `end`, part by part. */
export async function readFile(start, end, onPart = () => {}) {
  const parts = [];
  for (let at = start; at < end; at += MAX_READ) {
    const { data } = await ask('read', { start: at, end: Math.min(at + MAX_READ, end) });
    parts.push(data);
    onPart(Math.min(at + MAX_READ, end) - start);
  }
  return parts;
}

export function openInApp() {
  chad.postMessage({ type: 'openInApp' });
}

export function openLink(url) {
  chad.postMessage({ type: 'link', url });
}

/** Text in the middle of the page while the file loads. */
export function showNotice(text) {
  byId('notice-text').textContent = text;
  byId('notice').hidden = false;
}

/** The file can't be shown: why, and a button for another app. */
export function showProblem(text) {
  showNotice(text);
  byId('notice-spinner').hidden = true;
  byId('notice-open').hidden = false;
}

export function hideNotice() {
  byId('notice').hidden = true;
}

/** Remembers a number for a file (where it was paused, the page read). */
export function remember(what, path, value) {
  localStorage.setItem(`${what}:${path}`, String(value));
}

export function recall(what, path) {
  return Number(localStorage.getItem(`${what}:${path}`)) || 0;
}
