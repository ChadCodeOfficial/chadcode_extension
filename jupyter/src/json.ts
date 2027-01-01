// JSON that writes back the way it was read: numbers keep their spelling
// (`1.0` stays `1.0`), object keys keep their order (also keys like "1",
// which plain JS objects would move first), and the output matches the
// writer's style (nbformat: indent 1, `": "`, non-ASCII as is, trailing
// newline). Notebooks written by Jupyter come back byte for byte.

/** A number whose spelling JS wouldn't keep (`1.0`, `1e5`, huge integers). */
export class RawNumber {
  readonly raw: string;
  constructor(raw: string) {
    this.raw = raw;
  }
  valueOf(): number {
    return Number(this.raw);
  }
  toJSON(): number {
    return Number(this.raw);
  }
}

/** Key order of objects whose keys plain objects would reorder. */
const ORDER = Symbol('order');

export type Json = null | boolean | number | string | RawNumber | Json[] | { [key: string]: Json };

export interface JsonStyle {
  /** Indent unit (`" "`), or null for one line. */
  indent: string | null;
  /** Between key and value: `": "` or `":"`. */
  colon: string;
  /** Between items on one line (compact style): `", "` or `","`. */
  comma: string;
  /** `\uXXXX` for non-ASCII characters. */
  ensureAscii: boolean;
  /** Line break used in the file. */
  eol: '\n' | '\r\n';
  /** The file ends with a line break. */
  finalNewline: boolean;
}

/** nbformat's own style: `json.dumps(nb, sort_keys=True, indent=1, ensure_ascii=False) + "\n"`. */
export const NBFORMAT_STYLE: JsonStyle = { indent: ' ', colon: ': ', comma: ',', ensureAscii: false, eol: '\n', finalNewline: true };

const INDEX_KEY = /^(0|[1-9][0-9]*)$/;

/** Parse JSON; throws a SyntaxError with the position on bad input. */
export function parseJson(text: string): Json {
  let i = 0;
  const fail = (what: string): never => {
    const before = text.slice(0, i);
    const line = before.split('\n').length;
    const col = i - before.lastIndexOf('\n');
    throw new SyntaxError(`${what} at line ${line}, column ${col}`);
  };
  const ws = () => {
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };
  const value = (): Json => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const obj: Record<string, Json> = {};
      const keys: string[] = [];
      let reorders = false;
      ws();
      if (text[i] === '}') {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected a key');
        const key = string();
        ws();
        if (text[i] !== ':') fail('expected ":"');
        i++;
        const v = value();
        if (!(key in obj)) keys.push(key);
        if (INDEX_KEY.test(key)) reorders = true;
        obj[key] = v;
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          break;
        }
        fail('expected "," or "}"');
      }
      if (reorders) Object.defineProperty(obj, ORDER, { value: keys, enumerable: false, writable: true });
      return obj;
    }
    if (c === '[') {
      i++;
      const arr: Json[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(value());
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          break;
        }
        fail('expected "," or "]"');
      }
      return arr;
    }
    if (c === '"') return string();
    if (text.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (text.startsWith('null', i)) {
      i += 4;
      return null;
    }
    const m = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 400));
    if (!m) return fail(i >= text.length ? 'unexpected end' : `unexpected ${JSON.stringify(text[i])}`);
    i += m[0].length;
    const n = Number(m[0]);
    return String(n) === m[0] ? n : new RawNumber(m[0]);
  };
  const string = (): string => {
    // Find the closing quote, then let JSON.parse decode the escapes.
    const start = i;
    i++;
    for (;;) {
      const q = text.indexOf('"', i);
      if (q < 0) fail('unterminated string');
      let back = 0;
      for (let k = q - 1; text[k] === '\\'; k--) back++;
      i = q + 1;
      if (back % 2 === 0) break;
    }
    try {
      return JSON.parse(text.slice(start, i)) as string;
    } catch {
      i = start;
      return fail('bad string');
    }
  };
  const v = value();
  ws();
  if (i < text.length) fail('unexpected text after the JSON');
  return v;
}

/** Keys of an object in their original order. */
export function keysOf(obj: Record<string, Json>): string[] {
  const order = (obj as Record<symbol, unknown>)[ORDER] as string[] | undefined;
  if (!order) return Object.keys(obj);
  const live = new Set(Object.keys(obj));
  const kept = order.filter((k) => live.has(k));
  for (const k of Object.keys(obj)) if (!kept.includes(k)) kept.push(k);
  return kept;
}

/** Work out how a JSON file was written. */
export function detectStyle(text: string): JsonStyle {
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n';
  const finalNewline = /\n$/.test(text);
  const body = text.replace(/\r?\n$/, '');
  let indent: string | null = null;
  const m = /^[{[][ \t]*\r?\n([ \t]+)\S/.exec(body);
  if (m) indent = m[1];
  else if (/\n/.test(body)) indent = ' ';
  const colonMatch = /"(?:[^"\\]|\\.)*"([ \t]*):([ \t]*)/.exec(body);
  const colon = colonMatch ? `${colonMatch[1]}:${colonMatch[2]}` : ': ';
  const commaMatch = indent === null ? /[\]}"0-9el],( ?)["{[0-9tfn-]/.exec(body) : null;
  const comma = commaMatch ? `,${commaMatch[1]}` : ',';
  // Escaped non-ASCII and no raw non-ASCII: written with ensure_ascii.
  // biome-ignore lint: control characters are the point
  const rawNonAscii = /[^\x00-\x7f]/.test(body);
  const escaped = /\\u(00[89a-fA-F][0-9a-fA-F]|0[1-9a-fA-F][0-9a-fA-F]{2}|[1-9a-fA-F][0-9a-fA-F]{3})/.test(body);
  return { indent, colon, comma, ensureAscii: escaped && !rawNonAscii, eol, finalNewline };
}

function quote(s: string, ensureAscii: boolean): string {
  const q = JSON.stringify(s);
  if (!ensureAscii) return q;
  // biome-ignore lint: non-ASCII range
  return q.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Serialize `value` in `style` (the file's whole text, final newline included). */
export function stringifyJson(value: Json, style: JsonStyle = NBFORMAT_STYLE): string {
  const out: string[] = [];
  const write = (v: Json, depth: number): void => {
    if (v === null) out.push('null');
    else if (typeof v === 'boolean') out.push(v ? 'true' : 'false');
    else if (typeof v === 'number') out.push(Number.isFinite(v) ? String(v) : 'null');
    else if (typeof v === 'string') out.push(quote(v, style.ensureAscii));
    else if (v instanceof RawNumber) out.push(v.raw);
    else if (Array.isArray(v)) {
      if (v.length === 0) return void out.push('[]');
      out.push('[');
      v.forEach((item, n) => {
        if (n > 0) out.push(style.indent === null ? style.comma : ',');
        if (style.indent !== null) out.push(style.eol, style.indent.repeat(depth + 1));
        write(item, depth + 1);
      });
      if (style.indent !== null) out.push(style.eol, style.indent.repeat(depth));
      out.push(']');
    } else {
      const keys = keysOf(v).filter((k) => v[k] !== undefined);
      if (keys.length === 0) return void out.push('{}');
      out.push('{');
      keys.forEach((k, n) => {
        if (n > 0) out.push(style.indent === null ? style.comma : ',');
        if (style.indent !== null) out.push(style.eol, style.indent.repeat(depth + 1));
        out.push(quote(k, style.ensureAscii), style.colon);
        write(v[k], depth + 1);
      });
      if (style.indent !== null) out.push(style.eol, style.indent.repeat(depth));
      out.push('}');
    }
  };
  write(value, 0);
  if (style.finalNewline) out.push(style.eol);
  return out.join('');
}
