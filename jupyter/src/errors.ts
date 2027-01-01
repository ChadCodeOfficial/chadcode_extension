// A cell's error as a problem on the line that failed: the traceback names
// the cell's frames ("Cell In[3], line 5" since IPython 8.5, "Input In [3],
// in <cell line: 5>()" in 8.0–8.4) and the last one of this run's cell is
// where it broke. Shown with `diagnostics/publish` (a red squiggle, the
// Problems list) until the cell runs again or its outputs are cleared.

import type { Diagnostic } from '../vendor/plugin-sdk/index.ts';
import type { JsonObject } from './notebook.ts';
import { stripAnsi } from './outputs.ts';

/** The set the errors are published in. */
export const ERROR_SET = 'jupyter-errors';

const FRAME = /(?:Cell In\s*\[(\d+)\],\s*line (\d+)|Input In \[(\d+)\],\s*in <cell line: (\d+)>)/g;

/**
 * The line (1-based, in the cell's code) where a run with execution count
 * `count` failed, from its traceback: the last frame in that cell. Without a
 * count (the kernel didn't say), the last frame of any cell. Undefined when
 * no frame is in the cell (an error inside a library called from another
 * cell's function, a kernel that died).
 */
export function errorLine(traceback: string[], count: number | null): number | undefined {
  let found: number | undefined;
  for (const part of traceback) {
    for (const m of stripAnsi(part).matchAll(FRAME)) {
      const n = Number(m[1] ?? m[3]);
      const line = Number(m[2] ?? m[4]);
      if ((count === null || n === count) && line >= 1) found = line;
    }
  }
  return found;
}

/** A run of a cell: its outputs and the buffer lines of its code (inclusive). */
export interface ErrorRun {
  codeStart: number;
  codeEnd: number;
  outputs: JsonObject[];
  executionCount: number | null;
}

/**
 * The problems of failed runs, on the failing line of `lines` (the
 * buffer). A traceback that names no line of the cell (or one past its
 * end: the cell was edited since) puts it on the cell's first line.
 */
export function errorDiagnostics(runs: ErrorRun[], lines: string[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const run of runs) {
    const error = run.outputs.find((o) => o.output_type === 'error');
    if (!error || error.ename === 'Jupyter') continue;
    const traceback = Array.isArray(error.traceback) ? (error.traceback as unknown[]).map(String) : [];
    const at = errorLine(traceback, run.executionCount);
    const inCell = at !== undefined && run.codeStart + at - 1 <= run.codeEnd;
    const line = inCell ? run.codeStart + at - 1 : run.codeStart;
    if (line < 0 || line >= lines.length) continue;
    const text = lines[line].replace(/\r$/, '');
    const col = text.length - text.trimStart().length;
    const ename = String(error.ename ?? 'Error');
    const evalue = String(error.evalue ?? '');
    out.push({
      range: { start: { line, col }, end: { line, col: text.length } },
      severity: 'error',
      message: evalue ? `${ename}: ${evalue}` : ename,
      source: 'Jupyter',
      code: ename,
    });
  }
  return out;
}
