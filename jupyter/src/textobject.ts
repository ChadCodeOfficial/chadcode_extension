// `ic` / `ac` (`[[text_objects]]` "cell", and `ij` / `aj` "cell_j"): a cell
// of a notebook buffer or a `.py` file with `# %%` markers, as whole lines.
// `ac` is the marker and the cell; `ic` its code, without the blank lines
// at its end. A count takes that many cells from the cursor's. Answered
// from the text Chad sent last (within Vim's 100 ms, without asking Chad
// anything). No cell (a `.py` file without markers): null, and Chad's
// class object answers `ic` / `ac` there.

import type { TextObjectAnswer } from '../vendor/plugin-sdk/index.ts';
import { scriptCells } from './scripts.ts';

/** A cell's lines: its marker (-1: none, code before the first marker), its first line of code and its last line. */
export interface CellLines {
  marker: number;
  code: number;
  end: number;
}

export function cellObject(cells: CellLines[], lines: string[], line: number, inner: boolean, count: number): TextObjectAnswer | null {
  const i = cells.findIndex((c) => line >= (c.marker >= 0 ? c.marker : c.code) && line <= c.end);
  if (i < 0) return null;
  const first = cells[i];
  const last = cells[Math.min(cells.length - 1, i + Math.max(1, count) - 1)];
  const start = inner || first.marker < 0 ? first.code : first.marker;
  let end = last.end;
  if (inner) {
    while (end > start && (lines[end] ?? '').trim() === '') end--;
    if (start > last.end) return null;
  }
  return { range: { start: { line: start, col: 0 }, end: { line: end + 1, col: 0 } }, linewise: true };
}

/** A `.py` file's cells as [`CellLines`]; none without a `# %%` marker. */
export function scriptCellLines(lines: string[]): CellLines[] {
  const cells = scriptCells(lines);
  if (!cells.some((c) => c.marker >= 0)) return [];
  return cells.map((c) => ({ marker: c.marker, code: c.marker >= 0 ? c.marker + 1 : c.start, end: c.end }));
}
