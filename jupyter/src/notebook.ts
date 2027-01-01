// A notebook file and the buffer text it becomes (document/read), and the
// way back (document/write): the text's cells are merged into the notebook
// read from the file, by cell id, so nothing the text doesn't show
// (outputs, metadata, attachments, nbformat fields) is lost. A text that
// didn't change writes the file back byte for byte.

import { randomBytes } from 'node:crypto';
import { CellFormat, commentFor } from './cells.ts';
import type { BufferCell, CellType } from './cells.ts';
import { NBFORMAT_STYLE, detectStyle, keysOf, parseJson, stringifyJson } from './json.ts';
import type { Json, JsonStyle } from './json.ts';

export type JsonObject = { [key: string]: Json };

/** What a code cell ran last: kept in the notebook on the next save. */
export interface CellOutputs {
  outputs: JsonObject[];
  executionCount: number | null;
}

/** A source value as text (nbformat stores lists of lines or one string). */
export function joinSource(v: Json | undefined): string {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : '')).join('');
  return typeof v === 'string' ? v : '';
}

/** Text as nbformat's list of lines, each with its `\n` (the last without). */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) {
      if (at < text.length) out.push(text.slice(at));
      return out;
    }
    out.push(text.slice(at, nl + 1));
    at = nl + 1;
  }
}

export function newCellId(): string {
  return randomBytes(6).toString('hex');
}

/** A short FNV-1a hash (hex). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/** Chad language id for a notebook's kernel language. */
export function languageOf(nb: JsonObject): string {
  const meta = (nb.metadata ?? {}) as JsonObject;
  const ks = (meta.kernelspec ?? {}) as JsonObject;
  const li = (meta.language_info ?? {}) as JsonObject;
  const lang = (typeof ks.language === 'string' && ks.language) || (typeof li.name === 'string' && li.name) || 'python';
  const l = lang.toLowerCase();
  const map: Record<string, string> = { 'c++': 'cpp', 'c#': 'csharp', 'f#': 'fsharp', 'wolfram language': 'wolfram' };
  return map[l] ?? l;
}

/** An empty nbformat 4.5 notebook. */
export function emptyNotebook(): JsonObject {
  return {
    cells: [],
    metadata: {
      kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
      language_info: { name: 'python' },
    },
    nbformat: 4,
    nbformat_minor: 5,
  };
}

/**
 * One notebook file and what the buffer made of it. Keeps the parsed JSON,
 * the file's exact content and style, and the cells' outputs.
 */
export class Notebook {
  /** The file content this model was read from or last wrote. */
  raw: string;
  /** The buffer text that corresponds to `raw`. */
  cleanText = '';
  readonly style: JsonStyle;
  readonly format: CellFormat;
  readonly languageId: string;
  /** Outputs and execution counts of code cells, by key. */
  readonly outputs = new Map<string, CellOutputs>();
  /** Something not in the text changed (outputs, kernelspec): write even if the text didn't. */
  dirty = false;
  #nb: JsonObject;
  /** The notebook's cells by key (their id, or a made-up key for notebooks without ids). */
  #cells = new Map<string, JsonObject>();
  /** Keys for buffer cells without a (unique) id: `"<id or ''>#<n>"` → key. */
  readonly #aliases = new Map<string, string>();
  readonly #hasIds: boolean;

  /** Parse a notebook file. Throws on invalid JSON or a file that isn't a notebook. */
  constructor(raw: string) {
    this.raw = raw;
    if (raw.trim() === '') {
      this.#nb = emptyNotebook();
      this.style = NBFORMAT_STYLE;
    } else {
      const parsed = parseJson(raw.replace(/^﻿/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a notebook: the file is not a JSON object');
      const nb = parsed as JsonObject;
      if (nb.cells !== undefined && !Array.isArray(nb.cells)) throw new Error('not a notebook: "cells" is not a list');
      if (typeof nb.nbformat === 'number' && nb.nbformat < 4) throw new Error(`nbformat ${nb.nbformat} notebooks aren't supported (open and save it in Jupyter first)`);
      this.#nb = nb;
      this.style = detectStyle(raw);
    }
    const nb = this.#nb;
    const minor = typeof nb.nbformat_minor === 'number' ? nb.nbformat_minor : 0;
    const cells = (nb.cells ?? []) as JsonObject[];
    this.#hasIds = minor >= 5 || cells.some((c) => typeof c?.id === 'string');
    this.languageId = languageOf(nb);
    this.format = new CellFormat(commentFor(this.languageId));
    const seen = new Set<string>();
    const texts: string[] = [];
    cells.forEach((cell, n) => {
      if (!cell || typeof cell !== 'object') throw new Error(`not a notebook: cell ${n + 1} is not an object`);
      let key = typeof cell.id === 'string' && VALID_ID.test(cell.id) ? cell.id : '';
      if (!key || seen.has(key)) {
        // Made from the cell's place and text, so a program that restarted finds the same keys.
        const base = `c${n}${hash(joinSource(cell.source))}`;
        key = base;
        for (let k = 1; seen.has(key); k++) key = `${base}${k}`;
      }
      seen.add(key);
      this.#cells.set(key, cell);
      const type = cellTypeOf(cell);
      if (type === 'code') {
        this.outputs.set(key, {
          outputs: Array.isArray(cell.outputs) ? (cell.outputs as JsonObject[]) : [],
          executionCount: typeof cell.execution_count === 'number' ? cell.execution_count : null,
        });
      }
      texts.push(this.format.cellText(type, key, joinSource(cell.source)));
    });
    this.cleanText = texts.join('\n');
  }

  /** The notebook JSON (live: don't keep it across writes). */
  get json(): JsonObject {
    return this.#nb;
  }

  /** The buffer text (`document/read`'s `text`). */
  text(): string {
    return this.cleanText;
  }

  /** The kernelspec name the notebook asks for, if any. */
  kernelName(): string | undefined {
    const ks = ((this.#nb.metadata ?? {}) as JsonObject).kernelspec as JsonObject | undefined;
    return typeof ks?.name === 'string' ? ks.name : undefined;
  }

  setKernelspec(spec: { name: string; display_name: string; language: string }): void {
    const meta = (this.#nb.metadata ??= {}) as JsonObject;
    meta.kernelspec = { display_name: spec.display_name, language: spec.language, name: spec.name };
    this.dirty = true;
  }

  /**
   * The key of each buffer cell: its id the first time it appears, else a
   * key made up once and kept for that cell (`dac`/`p` duplicates, markers
   * typed without an id).
   */
  keys(cells: BufferCell[]): string[] {
    const seen = new Set<string>();
    const count = new Map<string, number>();
    return cells.map((c) => {
      const id = c.id && VALID_ID.test(c.id) ? c.id : '';
      if (id && !seen.has(id)) {
        seen.add(id);
        return id;
      }
      const n = count.get(id) ?? 0;
      count.set(id, n + 1);
      const alias = `${id}#${n}`;
      let key = this.#aliases.get(alias);
      if (!key || seen.has(key)) {
        do key = newCellId();
        while (seen.has(key) || this.#cells.has(key));
        this.#aliases.set(alias, key);
      }
      seen.add(key);
      return key;
    });
  }

  /** The type of the notebook cell `key` (undefined: a cell not saved yet). */
  cellType(key: string): CellType | undefined {
    const cell = this.#cells.get(key);
    return cell ? cellTypeOf(cell) : undefined;
  }

  /**
   * The file content for buffer `text` (`document/write`). Also makes it
   * this model's state: the file as written.
   */
  write(text: string): string {
    const norm = (s: string) => s.replace(/\r\n/g, '\n');
    if (norm(text) === norm(this.cleanText) && !this.dirty) return this.raw;
    const parsed = this.format.parse(text);
    const keys = this.keys(parsed);
    const cells: JsonObject[] = [];
    const next = new Map<string, JsonObject>();
    const source = (text: string, like: Json | undefined): Json => (typeof like === 'string' ? text : splitLines(text));
    const listStyle = !((this.#nb.cells ?? []) as JsonObject[]).some((c) => typeof c.source === 'string');
    parsed.forEach((bc, n) => {
      const key = keys[n];
      const old = this.#cells.get(key);
      let cell: JsonObject;
      if (old) {
        cell = old;
        if (norm(joinSource(old.source)) !== norm(bc.source)) cell.source = source(bc.source, old.source);
        if (cellTypeOf(old) !== bc.type) convert(cell, bc.type);
      } else {
        cell = newCell(bc.type, this.#hasIds ? key : undefined, listStyle ? splitLines(bc.source) : bc.source);
      }
      if (bc.type === 'code') {
        const out = this.outputs.get(key);
        if (out) {
          cell.outputs = out.outputs;
          cell.execution_count = out.executionCount;
        } else {
          cell.outputs ??= [];
          if (cell.execution_count === undefined) cell.execution_count = null;
        }
      }
      next.set(key, cell);
      cells.push(cell);
    });
    this.#nb.cells = cells;
    // Outputs of deleted cells go with them.
    for (const key of [...this.outputs.keys()]) if (!next.has(key)) this.outputs.delete(key);
    this.#cells = next;
    const content = stringifyJson(this.#nb, this.style);
    this.raw = content;
    this.cleanText = norm(text);
    this.dirty = false;
    return content;
  }
}

export function cellTypeOf(cell: JsonObject): CellType {
  return cell.cell_type === 'markdown' ? 'markdown' : cell.cell_type === 'raw' ? 'raw' : 'code';
}

/** A new cell, keys in nbformat's (sorted) order. */
export function newCell(type: CellType, id: string | undefined, source: Json): JsonObject {
  const cell: JsonObject = { cell_type: type };
  if (type === 'code') cell.execution_count = null;
  if (id) cell.id = id;
  cell.metadata = {};
  if (type === 'code') cell.outputs = [];
  cell.source = source;
  return cell;
}

/** Change a cell's type in place, keeping its id, metadata and source. */
function convert(cell: JsonObject, type: CellType): void {
  const keys = keysOf(cell);
  const was = { ...cell };
  for (const k of keys) delete cell[k];
  const want: JsonObject = { ...was, cell_type: type };
  if (type === 'code') {
    want.execution_count = null;
    want.outputs = [];
    delete want.attachments;
  } else {
    delete want.execution_count;
    delete want.outputs;
  }
  for (const k of Object.keys(want).sort()) cell[k] = want[k];
}
