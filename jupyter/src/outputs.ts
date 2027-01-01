// Cell outputs: kernel messages into nbformat outputs (as stored in the
// file), and nbformat outputs into what the editor shows (text rows,
// pictures, HTML for a web panel).

import type { BlockLine } from '../vendor/plugin-sdk/index.ts';
import type { JsonObject } from './notebook.ts';
import { joinSource, splitLines } from './notebook.ts';
import { clip, renderMarkdown } from './markdown.ts';

/** Take ANSI escapes (colors, cursor moves, OSC titles/links) out. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\x1b/g, '');
}

/** What a terminal would show for `\r` (progress bars) and `\b`: per line, the last rewrite. */
export function settleLine(line: string): string {
  let out = line;
  if (out.includes('\r')) {
    const parts = out.split('\r');
    // Each `\r` goes back to the start; later text overwrites earlier.
    let shown = '';
    for (const p of parts) shown = p + shown.slice(p.length);
    out = shown;
  }
  while (/[^\x08]\x08/.test(out)) out = out.replace(/[^\x08]\x08/, '');
  return out.replace(/\x08/g, '');
}

/** Text as display lines: ANSI out, `\r` settled, tabs expanded. */
export function textLines(text: string): string[] {
  const lines = stripAnsi(text).replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((l) => expandTabs(settleLine(l)));
}

function expandTabs(line: string): string {
  if (!line.includes('\t')) return line;
  let out = '';
  for (const ch of line) out += ch === '\t' ? ' '.repeat(4 - ([...out].length % 4)) : ch;
  return out;
}

/** A PNG's pixel size from its header, or null. */
export function pngSize(base64: string): { width: number; height: number } | null {
  try {
    const head = Buffer.from(base64.replace(/\s/g, '').slice(0, 48), 'base64');
    if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47 || head.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  } catch {
    return null;
  }
}

/** Rows an image takes: its height / 18 px, 1..40. A `metadata` height wins. */
export function imageRows(base64: string, metadata?: JsonObject): number {
  const meta = (metadata?.['image/png'] ?? {}) as JsonObject;
  const h = typeof meta.height === 'number' ? meta.height : pngSize(base64)?.height;
  if (!h) return 10;
  return rowsOf(h);
}

const MAX_IMAGE_ROWS = 40;

const rowsOf = (height: number): number => Math.max(1, Math.min(MAX_IMAGE_ROWS, Math.ceil(height / 18)));

/** The picture types Chad can show, in the order they are tried, and Chad's names for them. */
const PICTURES = [
  ['image/png', 'png'],
  ['image/svg+xml', 'svg'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
] as const;

/** Every Chad with block decorations shows PNG. */
const PNG_ONLY: ReadonlySet<string> = new Set(['png']);

/** The output's picture in the first type that Chad shows. */
function picture(data: JsonObject, metadata: JsonObject, formats: ReadonlySet<string>): Piece | undefined {
  for (const [type, format] of PICTURES) {
    if (!formats.has(format) || data[type] === undefined) continue;
    const raw = dataText(data[type]);
    if (raw.trim() === '') continue;
    const about = (metadata[type] ?? {}) as JsonObject;
    const behind = about.needs_background ?? metadata.needs_background;
    return {
      kind: 'image',
      data: format === 'svg' ? raw : raw.replace(/\s/g, ''),
      rows: format === 'png' ? imageRows(raw, metadata) : typeof about.height === 'number' ? rowsOf(about.height) : MAX_IMAGE_ROWS,
      isSized: typeof about.height === 'number' && about.height > 0,
      ...(behind === 'light' || behind === 'dark' ? { background: behind } : {}),
    };
  }
  return undefined;
}

/** A piece of what one output shows. */
export type Piece =
  | { kind: 'text'; lines: BlockLine[]; isError?: boolean }
  /** `rows`: at most this many. `isSized`: the kernel gave the height, so Chad must not take the picture's own. */
  | { kind: 'image'; data: string; rows: number; isSized: boolean; background?: 'light' | 'dark' }
  | { kind: 'html'; html: string; fallback: Piece[] };

export interface RenderOptions {
  /** Text outputs longer than this are cut ("… N more lines"). */
  maxLines?: number;
  /** Turn text/html into an `html` piece (a web panel can show it). */
  html?: boolean;
  /** Picture formats this Chad shows (`capabilities.imageFormats`). Default: PNG. */
  formats?: ReadonlySet<string>;
}

function dataText(v: unknown): string {
  return joinSource(v as never);
}

/** Rows for some text, cut at `max` lines. */
export function textPiece(text: string, role: BlockLine['role'], max: number): Piece {
  // Lines past the shown ones are only counted (a long run redraws often).
  let breaks = 0;
  let headEnd = -1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    breaks++;
    if (breaks === max - 1) headEnd = at + 1;
  }
  const total = breaks + 1 - (breaks > 0 && text.endsWith('\n') ? 1 : 0);
  const shown = total > max ? textLines(text.slice(0, headEnd)) : textLines(text);
  const rows: BlockLine[] = shown.map((l) => ({ text: clip(l), ...(role ? { role } : {}) }));
  if (total > max) rows.push({ text: `… ${total - shown.length} more lines`, role: 'text_faint' });
  return { kind: 'text', lines: rows };
}

/** What one nbformat output shows. */
export function renderOutput(output: JsonObject, options: RenderOptions = {}): Piece[] {
  const max = options.maxLines ?? 30;
  switch (output.output_type) {
    case 'stream': {
      const text = dataText(output.text);
      if (text === '') return [];
      return [textPiece(text, output.name === 'stderr' ? 'warning' : 'text', max)];
    }
    case 'error': {
      const tb = Array.isArray(output.traceback) ? (output.traceback as string[]).join('\n') : '';
      const text = tb || `${output.ename ?? 'Error'}: ${output.evalue ?? ''}`;
      return [{ ...textPiece(text, 'danger', Math.max(max, 40)), isError: true } as Piece];
    }
    case 'execute_result':
    case 'display_data':
    case 'update_display_data': {
      const data = (output.data ?? {}) as JsonObject;
      const metadata = (output.metadata ?? {}) as JsonObject;
      const image = picture(data, metadata, options.formats ?? PNG_ONLY);
      const plain = (): Piece[] => {
        if (image) return [image];
        if (data['text/plain'] !== undefined) return [textPiece(dataText(data['text/plain']), 'text', max)];
        if (data['text/markdown'] !== undefined) return [{ kind: 'text', lines: renderMarkdown(dataText(data['text/markdown']), { maxRows: max }) }];
        const types = Object.keys(data);
        return types.length ? [{ kind: 'text', lines: [{ text: `[output: ${types.join(', ')}]`, role: 'text_faint' }] }] : [];
      };
      const widget = data['application/vnd.jupyter.widget-view+json'];
      if (widget !== undefined && data['text/plain'] === undefined) {
        return [{ kind: 'text', lines: [{ text: '[widget: needs a widget manager; see the README]', role: 'text_faint' }] }];
      }
      if (options.html && typeof data['text/html'] !== 'undefined' && !image) {
        return [{ kind: 'html', html: dataText(data['text/html']), fallback: plain() }];
      }
      if (typeof data['text/html'] !== 'undefined' && data['text/plain'] === undefined && !image) {
        return [textPiece(htmlToText(dataText(data['text/html'])), 'text', max)];
      }
      return plain();
    }
    default:
      return [];
  }
}

/** A rough text version of HTML (when there's no text/plain and no browser). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|tr|h\d|li|table|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ------------------------------------------------------- from the kernel

const TEXT_MIME = /^text\/|^application\/(javascript|x-latex)$|^image\/svg\+xml$/;

/** Kernel `data` into nbformat's stored form (text types as lists of lines). */
export function storedData(data: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const k of Object.keys(data).sort()) {
    const v = data[k];
    out[k] = typeof v === 'string' && TEXT_MIME.test(k) ? splitLines(v) : v;
  }
  return out;
}

/**
 * A cell's outputs while it runs: applies iopub messages the way Jupyter
 * does (streams merge, `clear_output(wait=True)` clears at the next output,
 * displays update by `display_id`).
 */
export class OutputCollector {
  readonly outputs: JsonObject[];
  #clearPending = false;
  /** display_id → indexes in `outputs`. */
  readonly displays = new Map<string, number[]>();

  constructor(outputs: JsonObject[] = []) {
    this.outputs = outputs;
  }

  /** Apply one iopub message (`msg_type`, `content`). True when the outputs changed. */
  handle(msgType: string, content: any): boolean {
    switch (msgType) {
      case 'clear_output':
        if (content?.wait) {
          this.#clearPending = true;
          return false;
        }
        this.#clear();
        return true;
      case 'stream': {
        this.#beforeOutput();
        const last = this.outputs[this.outputs.length - 1];
        const name = content?.name === 'stderr' ? 'stderr' : 'stdout';
        const text = String(content?.text ?? '');
        if (last && last.output_type === 'stream' && last.name === name) {
          // Only the open last line is re-split: a loop of prints stays linear.
          const lines = Array.isArray(last.text) ? (last.text as string[]) : splitLines(joinSource(last.text));
          const open = lines.length && !lines[lines.length - 1].endsWith('\n') ? lines.pop()! : '';
          for (const l of splitLines(open + text)) lines.push(l);
          last.text = lines;
        } else {
          this.outputs.push({ name, output_type: 'stream', text: splitLines(text) });
        }
        return true;
      }
      case 'display_data':
      case 'execute_result': {
        this.#beforeOutput();
        const out: JsonObject = { data: storedData(content?.data ?? {}) };
        if (msgType === 'execute_result') out.execution_count = typeof content?.execution_count === 'number' ? content.execution_count : null;
        out.metadata = content?.metadata ?? {};
        out.output_type = msgType;
        this.outputs.push(out);
        const id = content?.transient?.display_id;
        if (typeof id === 'string') this.displays.set(id, [...(this.displays.get(id) ?? []), this.outputs.length - 1]);
        return true;
      }
      case 'update_display_data':
        return this.update(content);
      case 'error': {
        this.#beforeOutput();
        this.outputs.push({
          ename: String(content?.ename ?? 'Error'),
          evalue: String(content?.evalue ?? ''),
          output_type: 'error',
          traceback: Array.isArray(content?.traceback) ? content.traceback.map(String) : [],
        });
        return true;
      }
      default:
        return false;
    }
  }

  /** `update_display_data`: replace the outputs shown with its display_id. */
  update(content: any): boolean {
    const id = content?.transient?.display_id;
    const at = typeof id === 'string' ? this.displays.get(id) : undefined;
    if (!at) return false;
    for (const i of at) {
      const o = this.outputs[i];
      if (!o) continue;
      o.data = storedData(content?.data ?? {});
      o.metadata = content?.metadata ?? {};
    }
    return true;
  }

  #beforeOutput(): void {
    if (this.#clearPending) this.#clear();
  }

  #clear(): void {
    this.#clearPending = false;
    this.outputs.length = 0;
    this.displays.clear();
  }
}
