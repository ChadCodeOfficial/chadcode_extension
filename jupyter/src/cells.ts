// The buffer's text: a notebook as one Python-looking file, cells separated
// by jupytext "percent" marker lines, so language servers see valid code.
//
//   # %% id=4f1c2a          a code cell; its source follows as is
//   # %% [markdown] id=9b   a Markdown cell; each line is "# " + the line ("#" when empty)
//   # %% [raw] id=77        a raw cell, written like Markdown
//
// `#` is the kernel language's comment (`//` for Scala, ...). Source lines
// that would look like markers (`# %%`, `## %%` ...) get one more comment
// character; reading takes it off again. Every cell has at least one line
// after its marker (an empty source is one empty line), so the cursor has
// somewhere to be while the marker is concealed.

export type CellType = 'code' | 'markdown' | 'raw';

/** A cell as found in the buffer. Lines are 0-based buffer lines. */
export interface BufferCell {
  type: CellType;
  /** The id written on the marker, if any. */
  id: string | undefined;
  /** The marker line; -1 for code before the first marker. */
  marker: number;
  /** First and last line of the cell's source (`start > end` never: at least one line). */
  start: number;
  end: number;
  /** The decoded source. */
  source: string;
}

/** Comment prefix for a kernel language (what jupytext uses). */
export function commentFor(language: string | undefined): string {
  const l = (language ?? '').toLowerCase();
  if (['scala', 'java', 'javascript', 'typescript', 'c', 'c++', 'cpp', 'csharp', 'c#', 'rust', 'go', 'kotlin', 'swift', 'dart', 'groovy', 'fsharp', 'f#'].includes(l)) return '//';
  if (['lua', 'haskell', 'sql', 'ada'].includes(l)) return '--';
  if (['matlab', 'octave', 'wolfram language', 'mathematica', 'tex', 'latex', 'erlang', 'prolog'].includes(l)) return '%';
  return '#';
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class CellFormat {
  readonly comment: string;
  readonly #marker: RegExp;
  readonly #looksLikeMarker: RegExp;
  readonly #escaped: RegExp;

  constructor(comment = '#') {
    this.comment = comment;
    const c = escapeRe(comment);
    this.#marker = new RegExp(`^${c} %%(?:[ \\t]+\\[(markdown|md|raw)\\])?((?:[ \\t].*)?)$`);
    // A line the reader would take for a marker (or for an escaped one).
    this.#looksLikeMarker = new RegExp(`^(?:${c})+ %%`);
    this.#escaped = new RegExp(`^${c}(?:${c})+ %%`);
  }

  /** The marker line for a cell. */
  marker(type: CellType, id: string | undefined): string {
    const kind = type === 'code' ? '' : ` [${type}]`;
    return `${this.comment} %%${kind}${id ? ` id=${id}` : ''}`;
  }

  /** Parse a marker line: its cell type and id, or null if it isn't one. */
  parseMarker(line: string): { type: CellType; id: string | undefined } | null {
    const m = this.#marker.exec(line.replace(/\r$/, ''));
    if (!m) return null;
    const type: CellType = m[1] === 'raw' ? 'raw' : m[1] ? 'markdown' : 'code';
    const id = /(?:^|\s)id=(\S+)/.exec(m[2] ?? '')?.[1];
    return { type, id };
  }

  /** The buffer lines of a cell's source. */
  encode(type: CellType, source: string): string[] {
    return source.split('\n').map((line) => {
      let out = line;
      if (type !== 'code') out = line === '' ? this.comment : `${this.comment} ${line}`;
      return this.#looksLikeMarker.test(out) ? this.comment + out : out;
    });
  }

  /** A cell's source from its buffer lines. */
  decode(type: CellType, lines: string[]): string {
    const c = this.comment;
    return lines
      .map((line) => {
        let out = this.#escaped.test(line) ? line.slice(c.length) : line;
        if (type !== 'code') {
          if (out === c) out = '';
          else if (out.startsWith(`${c} `)) out = out.slice(c.length + 1);
        }
        return out;
      })
      .join('\n');
  }

  /** A cell's whole text in the buffer: marker and source lines. */
  cellText(type: CellType, id: string | undefined, source: string): string {
    return [this.marker(type, id), ...this.encode(type, source)].join('\n');
  }

  /** The cells of a buffer's text. */
  parse(text: string): BufferCell[] {
    const lines = text.split('\n');
    const cells: BufferCell[] = [];
    let current: { type: CellType; id: string | undefined; marker: number } | null = null;
    const close = (until: number) => {
      if (current) {
        const start = current.marker + 1;
        const body = lines.slice(start, until);
        // The marker is the last line: an empty cell without a line of its own.
        const empty = until <= start;
        cells.push({ ...current, start: empty ? current.marker : start, end: empty ? current.marker : until - 1, source: this.decode(current.type, body) });
      } else if (until > 0) {
        const body = lines.slice(0, until);
        if (body.some((l) => l.trim() !== '')) {
          cells.push({ type: 'code', id: undefined, marker: -1, start: 0, end: until - 1, source: body.join('\n') });
        }
      }
    };
    lines.forEach((line, n) => {
      const m = this.parseMarker(line);
      if (!m) return;
      close(n);
      current = { ...m, marker: n };
    });
    close(lines.length);
    return cells;
  }
}

/** The cell that holds `line` (a marker belongs to its cell), or undefined. */
export function cellAt(cells: BufferCell[], line: number): number {
  let found = -1;
  cells.forEach((c, i) => {
    const first = c.marker >= 0 ? c.marker : c.start;
    if (line >= first) found = i;
  });
  return found;
}
