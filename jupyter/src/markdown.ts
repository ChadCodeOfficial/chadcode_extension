// Markdown cells rendered into rows of text with theme roles, for a region
// decoration: headings in `accent`, text in `text`, quotes `text_muted`,
// code `text_soft`, bullets "• ", tables lined up. Inline markup is taken
// off (`**b**` → b, `[t](u)` → t). Not a full CommonMark renderer: enough
// to read a cell at a glance; the source shows when the cursor goes in.

import type { BlockLine } from '../vendor/plugin-sdk/index.ts';

export interface MarkdownOptions {
  /** Wrap paragraphs at this many characters. */
  width?: number;
  /** At most this many rows (the last says how many more). */
  maxRows?: number;
}

/** Inline markup to plain text. */
export function inline(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt) => `[image${alt ? `: ${alt}` : ''}]`)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)([^*_]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1$2')
    .replace(/(^|\W)_(?=\S)([^_]*?\S)_(?!\w)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Words of `text` in lines of at most `width` characters (long words stay whole). */
export function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line && [...line].length + 1 + [...w].length > width) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

function tableRows(rows: string[]): BlockLine[] {
  const split = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()));
  const cells = rows.map(split);
  const isRule = (r: string[]) => r.every((c) => /^:?-{1,}:?$/.test(c.replace(/\s/g, '')) && c !== '');
  const widths: number[] = [];
  for (const r of cells) if (!isRule(r)) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, [...c].length)));
  return cells.map((r, n) => {
    if (isRule(r)) return { text: widths.map((w) => '─'.repeat(w)).join('─┼─'), role: 'text_ghost' as const };
    const text = widths.map((w, i) => (r[i] ?? '').padEnd(w)).join(' │ ').trimEnd();
    return { text, role: n === 0 ? ('label' as const) : ('text' as const) };
  });
}

/** Rows for a Markdown cell's source. */
export function renderMarkdown(source: string, options: MarkdownOptions = {}): BlockLine[] {
  const width = options.width ?? 100;
  const maxRows = options.maxRows ?? 100;
  const out: BlockLine[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let paraIndent = '';
  const flush = () => {
    if (para.length === 0) return;
    for (const l of wrap(inline(para.join(' ')), width - paraIndent.length)) out.push({ text: paraIndent + l, role: 'text' });
    para = [];
    paraIndent = '';
  };
  const blank = () => {
    if (out.length > 0 && out[out.length - 1].text !== '') out.push({ text: '' });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^(\s*)(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const close = fence[2];
      const indent = '  ';
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(close)) {
        out.push({ text: indent + lines[i].replace(/\t/g, '    '), role: 'text_soft' });
        i++;
      }
      continue;
    }
    if (line.trim() === '') {
      flush();
      blank();
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      if (out.length > 0) blank();
      const text = inline(heading[2]);
      out.push({ text: heading[1].length === 1 ? text.toUpperCase() : text, role: 'accent' });
      if (heading[1].length <= 2) out.push({ text: (heading[1].length === 1 ? '═' : '─').repeat(Math.min(width, Math.max(3, [...text].length))), role: 'text_ghost' });
      continue;
    }
    // Setext headings: a line of === or --- under text.
    if (para.length > 0 && /^\s{0,3}(=+|-+)\s*$/.test(line)) {
      const text = inline(para.join(' '));
      para = [];
      out.push({ text, role: 'accent' });
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ text: '─'.repeat(Math.min(width, 40)), role: 'text_ghost' });
      continue;
    }
    const quote = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      for (const l of wrap(inline(quote[1]), width - 2)) out.push({ text: `│ ${l}`, role: 'text_muted' });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      i--;
      out.push(...tableRows(rows));
      continue;
    }
    const bullet = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const level = Math.floor(bullet[1].replace(/\t/g, '    ').length / 2);
      const mark = /\d/.test(bullet[2]) ? `${bullet[2]} ` : '• ';
      const task = /^\[([ xX])\]\s+(.*)$/.exec(bullet[3]);
      const body = task ? `${task[1] === ' ' ? '☐' : '☑'} ${task[2]}` : bullet[3];
      const pad = '  '.repeat(level);
      const wrapped = wrap(inline(body), width - pad.length - mark.length);
      wrapped.forEach((l, n) => out.push({ text: (n === 0 ? pad + mark : pad + ' '.repeat(mark.length)) + l, role: 'text' }));
      continue;
    }
    if (para.length === 0) paraIndent = '';
    para.push(line.trim());
  }
  flush();
  while (out.length > 0 && out[out.length - 1].text === '') out.pop();
  if (out.length === 0) return [{ text: 'Empty Markdown cell', role: 'text_faint' }];
  if (out.length > maxRows) {
    const more = out.length - (maxRows - 1);
    out.length = maxRows - 1;
    out.push({ text: `… ${more} more lines`, role: 'text_faint' });
  }
  return out.map((l) => ({ ...l, text: clip(l.text) }));
}

/** At most 500 characters (Chad's limit for a row). */
export function clip(text: string, max = 500): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}
