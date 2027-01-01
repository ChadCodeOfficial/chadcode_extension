// Notebooks to percent-format scripts and back (VS Code's "Export to Python
// script" / "Import Jupyter notebook"), as jupytext writes them:
//
//   # %% [markdown]
//   # # Title
//   #
//   # Some text
//
//   # %%
//   x = 1
//
// Outputs, execution counts and cell metadata stay behind in the notebook.

import { CellFormat } from './cells.ts';
import type { CellType } from './cells.ts';
import { Notebook } from './notebook.ts';
import { scriptCells } from './scripts.ts';

const FORMAT = new CellFormat('#');
/** A code line the script reader would take for a marker (`# %%`, `#%%`, `## %%`…): one more `#`. */
const LOOKS_LIKE_MARKER = /^#+\s?%%/;
const ESCAPED = /^##+\s?%%/;

export interface PlainCell {
  type: CellType;
  source: string;
}

/** The cells of a notebook file's content (throws when it isn't one). */
export function notebookCells(raw: string): PlainCell[] {
  const nb = new Notebook(raw);
  return nb.format.parse(nb.text()).map((c) => ({ type: c.type, source: c.source }));
}

/** A percent-format script of `cells` (or of a notebook file's content). */
export function notebookToScript(from: string | PlainCell[]): string {
  const cells = typeof from === 'string' ? notebookCells(from) : from;
  const blocks = cells.map((c) => {
    const source = c.source.replace(/\r\n?/g, '\n');
    if (c.type === 'code') {
      const lines = source === '' ? [] : source.split('\n').map((l) => (LOOKS_LIKE_MARKER.test(l) ? `#${l}` : l));
      return ['# %%', ...lines].join('\n');
    }
    return [`# %% [${c.type}]`, ...source.split('\n').map((l) => (l === '' ? '#' : `# ${l}`))].join('\n');
  });
  return `${blocks.join('\n\n')}\n`;
}

/** The cells of a percent-format script (`\r\n` or `\n`). */
export function scriptCellsOf(text: string): PlainCell[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return scriptCells(lines).map((c) => {
    const raw = c.marker >= 0 && /\[\s*raw\s*\]/i.test(lines[c.marker]);
    const body = lines.slice(c.marker >= 0 ? c.marker + 1 : c.start, c.end + 1);
    // The blank lines between cells aren't part of them.
    while (body.length && body[body.length - 1].trim() === '') body.pop();
    while (body.length && body[0].trim() === '') body.shift();
    if (c.markdown || raw) {
      const source = body.map((l) => (l === '#' ? '' : l.startsWith('# ') ? l.slice(2) : l.startsWith('#') ? l.slice(1) : l)).join('\n');
      return { type: raw ? 'raw' : 'markdown', source };
    }
    return { type: 'code', source: body.map((l) => (ESCAPED.test(l) ? l.slice(1) : l)).join('\n') };
  });
}

/** A new notebook (nbformat 4.5, a Python 3 kernel) with a script's cells. */
export function scriptToNotebook(text: string): string {
  const nb = new Notebook('');
  const buffer = scriptCellsOf(text)
    .map((c) => FORMAT.cellText(c.type, undefined, c.source))
    .join('\n');
  return nb.write(buffer);
}
