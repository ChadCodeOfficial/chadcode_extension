// Test scripts (plan B3): the format of `chad plugin test --script <file>`
// and the Rust SDK's `FakeHost::run_script`, run here by `TestHost.runScript`.
//
// One step per line (`#` starts a comment line); paths relative to the
// project; lines and columns 1-based; in TEXT `\n`, `\t`, `\\`.
//
//   wait MS | timeout MS | edit PATH [TEXT] | type TEXT | cursor LINE COL
//   command ID [JSON] | request METHOD [JSON] | menu PLACE TITLE | answer TEXT
//   scm-change PATH… | scm-branch [DIR]
//   expect-request METHOD [JSON] | expect-notification METHOD [JSON]
//   expect-event METHOD [JSON] | expect-ghost TEXT
//   expect-refused METHOD [CODE] | expect-result JSON
//
// "Contains": an expected object's keys are there with matching values,
// arrays match item by item, other values are equal; a relative path
// matches the absolute path Chad sends for it.

/** How long an `expect-*` waits unless `timeout` says otherwise. */
export const SCRIPT_TIMEOUT_MS = 5_000;

export type ScriptStep =
  | { kind: 'wait'; ms: number }
  | { kind: 'timeout'; ms: number }
  | { kind: 'edit'; path: string; text?: string }
  | { kind: 'type'; text: string }
  | { kind: 'cursor'; line: number; col: number }
  | { kind: 'command'; id: string; args?: unknown }
  | { kind: 'request'; method: string; params?: unknown }
  | { kind: 'menu'; place: string; title: string }
  | { kind: 'answer'; text: string }
  | { kind: 'scm-change'; paths: string[] }
  | { kind: 'scm-branch'; dir?: string }
  | { kind: 'expect-request' | 'expect-notification' | 'expect-event'; method: string; params?: unknown }
  | { kind: 'expect-ghost'; text: string }
  | { kind: 'expect-refused'; method: string; code?: number }
  | { kind: 'expect-result'; value: unknown };

export interface ScriptLine {
  /** Its number among the steps (1-based). */
  step: number;
  /** The script's line (1-based). */
  line: number;
  text: string;
  what: ScriptStep;
}

export function unescapeScript(s: string): string {
  return s.replace(/\\(.)/g, (m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === '\\' ? '\\' : m));
}

function json(text: string): unknown {
  const t = text.trim();
  if (t === '') return undefined;
  try {
    return JSON.parse(t);
  } catch (e) {
    throw new Error(`not JSON (${(e as Error).message}): ${t}`);
  }
}

function number(what: string, s: string): number {
  const n = Number(s.trim());
  if (s.trim() === '' || !Number.isFinite(n)) throw new Error(`${what} must be a number, not ${JSON.stringify(s)}`);
  return n;
}

function methodAndJson(arg: string): { method: string; params?: unknown } {
  const t = arg.trim();
  const at = t.search(/\s/);
  const method = at < 0 ? t : t.slice(0, at);
  if (method === '') throw new Error('needs a method');
  const params = json(at < 0 ? '' : t.slice(at));
  return params === undefined ? { method } : { method, params };
}

function step(cmd: string, arg: string): ScriptStep {
  const words = arg.split(/\s+/).filter((w) => w !== '');
  switch (cmd) {
    case 'wait':
    case 'timeout':
      return { kind: cmd, ms: number(cmd, arg) };
    case 'edit': {
      const at = arg.search(/\s/);
      if (arg === '') throw new Error('edit needs a path');
      return at < 0 ? { kind: 'edit', path: arg } : { kind: 'edit', path: arg.slice(0, at), text: unescapeScript(arg.slice(at + 1)) };
    }
    case 'type':
      return { kind: 'type', text: unescapeScript(arg) };
    case 'cursor': {
      if (words.length !== 2) throw new Error('cursor LINE COL');
      const [line, col] = [number('the line', words[0]!), number('the column', words[1]!)];
      if (line < 1 || col < 1) throw new Error('lines and columns start at 1');
      return { kind: 'cursor', line, col };
    }
    case 'command': {
      if (arg === '') throw new Error('command needs an id');
      const { method, params } = methodAndJson(arg);
      return params === undefined ? { kind: 'command', id: method } : { kind: 'command', id: method, args: params };
    }
    case 'request': {
      if (arg === '') throw new Error('needs a method');
      const { method, params } = methodAndJson(arg);
      return params === undefined ? { kind: 'request', method } : { kind: 'request', method, params };
    }
    case 'menu': {
      const at = arg.search(/\s/);
      if (at < 0 || arg.slice(at).trim() === '') throw new Error('menu PLACE TITLE');
      return { kind: 'menu', place: arg.slice(0, at), title: arg.slice(at).trim() };
    }
    case 'answer':
      return { kind: 'answer', text: unescapeScript(arg) };
    case 'scm-change':
      if (words.length === 0) throw new Error('scm-change needs at least one path');
      return { kind: 'scm-change', paths: words };
    case 'scm-branch':
      return arg === '' ? { kind: 'scm-branch' } : { kind: 'scm-branch', dir: arg };
    case 'expect-request':
    case 'expect-notification':
    case 'expect-event':
      return { kind: cmd, ...methodAndJson(arg) };
    case 'expect-ghost':
      if (arg === '') throw new Error('expect-ghost needs the text');
      return { kind: 'expect-ghost', text: unescapeScript(arg) };
    case 'expect-refused':
      if (words.length === 1) return { kind: 'expect-refused', method: words[0]! };
      if (words.length === 2) return { kind: 'expect-refused', method: words[0]!, code: number('the error code', words[1]!) };
      throw new Error('expect-refused METHOD [CODE]');
    case 'expect-result': {
      const value = json(arg);
      if (value === undefined) throw new Error('expect-result needs JSON');
      return { kind: 'expect-result', value };
    }
    default:
      throw new Error(`unknown step ${JSON.stringify(cmd)}`);
  }
}

/** Read a script; an error names the line. */
export function parseScript(text: string): ScriptLine[] {
  const out: ScriptLine[] = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (t === '' || t.startsWith('#')) return;
    const at = t.search(/\s/);
    const [cmd, arg] = at < 0 ? [t, ''] : [t.slice(0, at), t.slice(at).trim()];
    try {
      out.push({ step: out.length + 1, line: i + 1, text: t, what: step(cmd, arg) });
    } catch (e) {
      throw new Error(`line ${i + 1}: ${(e as Error).message}`);
    }
  });
  return out;
}

function samePath(actual: string, expected: string): boolean {
  const [a, e] = [actual.replaceAll('\\', '/'), expected.replaceAll('\\', '/')];
  const absolute = a.startsWith('/') || a[1] === ':';
  const relative = e !== '' && !e.startsWith('/') && e[1] !== ':';
  return absolute && relative && a.endsWith(e) && a.slice(0, a.length - e.length).endsWith('/');
}

/** Whether `actual` contains `expected` (see the top of this file). */
export function scriptContains(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && actual.every((x, i) => scriptContains(x, expected[i]));
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([k, v]) => (k in actual ? scriptContains((actual as Record<string, unknown>)[k], v) : v === null));
  }
  if (typeof actual === 'string' && typeof expected === 'string') return actual === expected || samePath(actual, expected);
  return actual === expected;
}

/** A failed step: its number, line, what was expected and what came. */
export class ScriptFailure extends Error {
  readonly line: ScriptLine;
  readonly expected: string;
  readonly got: string;

  constructor(line: ScriptLine, expected: string, got: string) {
    super(`step ${line.step} (line ${line.line}) failed: ${line.text}\n  expected: ${expected}\n  got: ${got}`);
    this.name = 'ScriptFailure';
    this.line = line;
    this.expected = expected;
    this.got = got;
  }
}

/** What an `expect-*` waits for, in words. */
export function expectation(what: ScriptStep): string {
  const withParams = (p: unknown) => (p === undefined ? '' : ` with params containing ${JSON.stringify(p)}`);
  switch (what.kind) {
    case 'expect-request':
      return `a request ${what.method}${withParams(what.params)}`;
    case 'expect-notification':
      return `a notification ${what.method}${withParams(what.params)}`;
    case 'expect-event':
      return `Chad to send ${what.method}${withParams(what.params)}`;
    case 'expect-ghost':
      return `an inline suggestion containing ${JSON.stringify(what.text)}`;
    case 'expect-refused':
      return `${what.method} refused${what.code !== undefined ? ` with error ${what.code}` : ''}`;
    case 'expect-result':
      return `the last answer (command or request) to contain ${JSON.stringify(what.value)}`;
    default:
      return '';
  }
}

/** What came, for a failure: messages named `method`, else the last few. */
export function gotSummary(seen: { method: string; params: unknown }[], method: string): string {
  const short = (v: unknown) => (JSON.stringify(v) ?? 'null').slice(0, 300);
  const same = seen.filter((m) => m.method === method).map((m) => short(m.params));
  if (same.length) return `${method} with ${same.join('; ')}`;
  const last = seen.slice(-8).map((m) => `${m.method} ${short(m.params)}`);
  return last.length ? `no ${method}; the last messages: ${last.join(' | ')}` : 'nothing';
}

/** `(line, col)` 1-based → an offset in `text` (UTF-16 units; past the end: its end). */
export function offsetOf(text: string, line: number, col: number): number {
  let offset = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i + 1 === line) return offset + Math.min(col - 1, lines[i]!.length);
    offset += lines[i]!.length + 1;
  }
  return text.length;
}

/** An offset → `{ line, character }`, 0-based. */
export function positionOf(text: string, offset: number): { line: number; character: number } {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: before.length - (before.lastIndexOf('\n') + 1) };
}

// ------------------------------------------------------- permissions (E1)

/** The JSON-RPC error of a request refused for a missing permission (`data: { permission }`). */
export const PERMISSION_DENIED = -32012;

/** The permission Chad checks for `method` (undefined: none needed); Chad's own table. */
export function requiredPermission(method: string, params: any): string | undefined {
  switch (method) {
    case 'env/clipboardRead':
      return 'clipboard';
    case 'state/get':
    case 'state/set':
      return 'state';
    case 'secrets/get':
    case 'secrets/set':
    case 'secrets/delete':
    case 'secrets/prompt':
      return 'secrets';
    case 'auth/getSession':
    case 'auth/getAccounts':
    case 'auth/offerKey':
      return typeof params?.provider === 'string' && params.provider !== '' ? `accounts:${params.provider}` : undefined;
    case 'service/request':
      return typeof params?.service === 'string' && params.service !== '' ? `services:${params.service}` : undefined;
    case 'vfs/stat':
    case 'vfs/readDirectory':
    case 'vfs/readFile':
    case 'vfs/writeFile':
    case 'vfs/createDirectory':
    case 'vfs/rename':
    case 'vfs/delete':
    case 'editor/open': {
      const scheme = typeof params?.uri === 'string' ? /^([a-zA-Z][a-zA-Z0-9+.-]{1,31}):/.exec(params.uri)?.[1]?.toLowerCase() : undefined;
      return scheme && scheme !== 'file' ? `filesystem:${scheme}` : undefined;
    }
    default:
      return undefined;
  }
}

/** What a plugin's program may reach through Chad. */
export interface Permissions {
  /** Only what's listed (`min_chad` 0.8.84 or newer); otherwise `state`, `secrets` and services are allowed unlisted. */
  checked: boolean;
  /** Listed names (`[program] clipboard = "read"` counts as `clipboard`). */
  listed: string[];
  /** Its `[[file_systems]]` schemes (its own need no permission). */
  schemes?: string[];
}

function version(v: string): number[] {
  const parts = v.trim().split(/[-+]/)[0]!.split('.').map((p) => Number.parseInt(p, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** Read `[plugin] permissions`, `min_chad` and `[program]` / `[process] clipboard = "read"` from a `plugin.toml`'s text. */
export function permissionsOfManifest(toml: string): Permissions {
  const out: Permissions = { checked: false, listed: [] };
  let section = '';
  const lines = toml.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.split('#')[0]!.trim();
    if (line.startsWith('[')) {
      section = line.replace(/[[\]\s]/g, '');
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (section === 'plugin' && key === 'min_chad') {
      const [a, b] = [version(value.replace(/"/g, '')), version('0.8.84')];
      out.checked = a[0]! !== b[0]! ? a[0]! > b[0]! : a[1]! !== b[1]! ? a[1]! > b[1]! : a[2]! >= b[2]!;
    } else if (section === 'plugin' && key === 'permissions') {
      while (!value.includes(']') && i + 1 < lines.length) value += lines[++i]!.split('#')[0];
      out.listed.push(...value.replace(/[[\]\s"]/g, '').split(',').filter((p) => p !== ''));
    } else if ((section === 'program' || section === 'process') && key === 'clipboard' && value.replace(/"/g, '') === 'read') {
      out.listed.push('clipboard');
    } else if (section === 'file_systems' && key === 'scheme') {
      (out.schemes ??= []).push(value.replace(/"/g, ''));
    }
  }
  return out;
}

/** Whether a request needing `permission` is allowed. */
export function permissionAllows(p: Permissions, permission: string): boolean {
  // Checked for every manifest (new in 0.8.84); a provider's own schemes are free.
  if (permission.startsWith('filesystem:')) {
    return (p.schemes ?? []).includes(permission.slice('filesystem:'.length)) || p.listed.includes(permission) || p.listed.includes('filesystem:*');
  }
  return p.listed.includes(permission) || (!p.checked && (permission === 'state' || permission === 'secrets' || permission.startsWith('services:')));
}

// ---------------------------------------------------------------- runner

/** What a script needs of the test host (`TestHost` has it). */
export interface ScriptHost {
  readonly projectRoot: string;
  notify(method: string, params?: unknown): void;
  request<T = unknown>(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<T>;
  answer(method: string, handler: (params: any) => unknown): void;
  /** What the program sent, oldest first: notifications and requests (`request: true`). */
  received(): { method: string; params: unknown; request: boolean }[];
  /** Notifications sent to the program, oldest first. */
  sent(): { method: string; params: unknown }[];
  /** The program's requests answered with an error, oldest first. */
  refusals(): { method: string; code: number }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function language(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  const known: Record<string, string> = { rs: 'rust', py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', go: 'go', c: 'c', h: 'c', cpp: 'cpp', java: 'java', lua: 'lua', md: 'markdown', json: 'json', toml: 'toml' };
  return path.includes('.') ? (known[ext] ?? 'text') : 'text';
}

/** Run a script against the program (initialized already); throws a `ScriptFailure` at the first step that fails. Resolves with the number of steps. */
export async function runScript(host: ScriptHost, text: string): Promise<number> {
  const lines = parseScript(text);
  const root = host.projectRoot.replace(/\/$/, '');
  const abs = (p: string) => (p.startsWith('/') || p[1] === ':' ? p : `${root}/${p}`);
  const answers: string[] = [];
  const pick = (params: any) => {
    const a = answers.shift();
    if (a === undefined) return null;
    const item = (params?.items ?? []).find((i: any) => i?.label === a || i?.value === a);
    return item === undefined ? null : (item.value ?? item);
  };
  host.answer('picker/open', pick);
  host.answer('ui/pick', pick);
  host.answer('ui/input', () => answers.shift() ?? null);
  const docs = new Map<string, { text: string; version: number; languageId: string; cursor: number }>();
  let active: string | undefined;
  let timeout = SCRIPT_TIMEOUT_MS;
  let result: { ok: true; value: unknown } | { ok: false; error: string } | undefined;
  let pending: Promise<void> | undefined;
  const ghosts: string[][] = [];
  let usedGhosts = 0;
  const usedReceived = new Set<number>();
  const usedSent = new Set<number>();
  const usedRefusals = new Set<number>();
  const until = async (found: () => boolean): Promise<boolean> => {
    const end = Date.now() + timeout;
    for (;;) {
      if (found()) return true;
      if (Date.now() >= end) return false;
      await sleep(10);
    }
  };
  const context = () => {
    const doc = active === undefined ? undefined : docs.get(active);
    if (!doc) return { projectRoot: root, file: null, cursor: null, languageId: null, word: null, selection: null, surface: null };
    const p = positionOf(doc.text, doc.cursor);
    return { projectRoot: root, file: active, cursor: { line: p.line, col: p.character }, languageId: doc.languageId, word: null, selection: null, surface: null };
  };
  const selection = (path: string) => {
    const doc = docs.get(path)!;
    const at = positionOf(doc.text, doc.cursor);
    host.notify('editor/didChangeSelection', { path, version: doc.version, selections: [{ anchor: at, active: at }], kind: 'keyboard', mode: 'insert' });
  };
  const run = (command: string, args: unknown, ctx: object) => ask('commands/execute', { command, ...(args !== undefined ? { args } : {}), context: ctx });
  // Chad asks the program `method` (a command, or a `request` step); its answer is what `expect-result` checks.
  const ask = async (method: string, params: unknown) => {
    result = undefined;
    pending = host.request(method, params ?? null, { timeoutMs: 60_000 }).then(
      (value) => void (result = { ok: true, value }),
      (e: Error) => void (result = { ok: false, error: e.message }),
    );
    await until(() => result !== undefined);
  };
  for (const line of lines) {
    const fail = (expected: string, got: string) => new ScriptFailure(line, expected, got);
    const w = line.what;
    switch (w.kind) {
      case 'wait':
        await sleep(w.ms);
        break;
      case 'timeout':
        timeout = w.ms;
        break;
      case 'edit': {
        const path = abs(w.path);
        let text = w.text;
        if (text === undefined) {
          const fs = await import('node:fs');
          text = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : '';
        }
        const languageId = language(path);
        docs.set(path, { text, version: 1, languageId, cursor: text.length });
        host.notify('document/didOpen', { path, languageId, version: 1, text });
        host.notify('editor/didChangeActive', { path, languageId, version: 1 });
        active = path;
        selection(path);
        break;
      }
      case 'type':
      case 'cursor': {
        const doc = active === undefined ? undefined : docs.get(active);
        if (!doc || active === undefined) throw fail('a file open (an `edit` step first)', 'no file open');
        if (w.kind === 'cursor') {
          doc.cursor = offsetOf(doc.text, w.line, w.col);
          selection(active);
          break;
        }
        doc.text = doc.text.slice(0, doc.cursor) + w.text + doc.text.slice(doc.cursor);
        doc.cursor += w.text.length;
        doc.version++;
        host.notify('document/didChange', { path: active, languageId: doc.languageId, version: doc.version, text: doc.text });
        selection(active);
        const p = positionOf(doc.text, doc.cursor);
        const slot: string[] = [];
        ghosts.push(slot);
        host
          .request<any>('provide/inlineCompletion', { path: active, languageId: doc.languageId, version: doc.version, position: { line: p.line, col: p.character }, context: { triggerKind: 'automatic' }, text: doc.text }, { timeoutMs: 60_000 })
          .then((r) => {
            const items = Array.isArray(r) ? r : (r?.items ?? []);
            for (const i of items) if (typeof i?.insertText === 'string') slot.push(i.insertText);
            slot.push('');
          })
          .catch(() => slot.push(''));
        break;
      }
      case 'command':
        await run(w.id, w.args, context());
        break;
      case 'request':
        await ask(w.method, w.params);
        break;
      case 'menu': {
        const sections = host.received().filter((m) => m.method === 'menus/set' && (m.params as any)?.place === w.place).map((m) => (m.params as any).items);
        const find = (items: any): any => (Array.isArray(items) ? items.reduce((hit: any, e: any) => hit ?? (e?.title === w.title && typeof e.command === 'string' ? e : find(e?.submenu)), undefined) : undefined);
        const entry = sections.reverse().reduce((hit: any, s: any) => hit ?? find(s), undefined);
        if (!entry) {
          const have = (sections[0] ?? []).map((e: any) => JSON.stringify(e?.title));
          throw fail(`an entry ${JSON.stringify(w.title)} in menu ${w.place} (the test host knows menus/set sections only)`, have.length ? `entries ${have.join(', ')}` : 'no entries');
        }
        const ctx = context();
        await run(entry.command, entry.args, { ...ctx, resource: ctx.file ?? root });
        break;
      }
      case 'answer':
        answers.push(w.text);
        break;
      case 'scm-change':
        host.notify('scm/didChange', { paths: w.paths.map(abs), roots: [], all: false });
        break;
      case 'scm-branch':
        host.notify('scm/didChange', { paths: [], roots: [w.dir === undefined ? root : abs(w.dir)], all: false });
        break;
      case 'expect-request':
      case 'expect-notification': {
        const request = w.kind === 'expect-request';
        const ok = await until(() => {
          const i = host.received().findIndex((m, i) => !usedReceived.has(i) && m.method === w.method && m.request === request && (w.params === undefined || scriptContains(m.params, w.params)));
          if (i >= 0) usedReceived.add(i);
          return i >= 0;
        });
        if (!ok) throw fail(expectation(w), gotSummary(host.received(), w.method));
        break;
      }
      case 'expect-event': {
        const ok = await until(() => {
          const i = host.sent().findIndex((m, i) => !usedSent.has(i) && m.method === w.method && (w.params === undefined || scriptContains(m.params, w.params)));
          if (i >= 0) usedSent.add(i);
          return i >= 0;
        });
        if (!ok) throw fail(expectation(w), gotSummary(host.sent(), w.method));
        break;
      }
      case 'expect-ghost': {
        const ok = await until(() => {
          const i = ghosts.slice(usedGhosts).findIndex((g) => g.some((t) => t.includes(w.text)));
          if (i >= 0) usedGhosts += i + 1;
          return i >= 0;
        });
        if (!ok) {
          const got = ghosts.flat().filter((t) => t !== '');
          throw fail(expectation(w), got.length ? `suggestions ${JSON.stringify(got)}` : 'no inline suggestions');
        }
        break;
      }
      case 'expect-refused': {
        const ok = await until(() => {
          const i = host.refusals().findIndex((r, i) => !usedRefusals.has(i) && r.method === w.method && (w.code === undefined || r.code === w.code));
          if (i >= 0) usedRefusals.add(i);
          return i >= 0;
        });
        if (!ok) {
          const got = host.refusals().map((r) => `${r.method} ${r.code}`);
          throw fail(expectation(w), got.length ? `refusals: ${got.join(', ')}` : 'no refusal');
        }
        break;
      }
      case 'expect-result': {
        if (pending === undefined) throw fail(expectation(w), 'no command or request ran');
        await until(() => result !== undefined);
        if (result === undefined) throw fail(expectation(w), 'no answer came');
        if (!result.ok) throw fail(expectation(w), `an error: ${result.error}`);
        if (!scriptContains(result.value, w.value)) throw fail(expectation(w), JSON.stringify(result.value) ?? 'null');
        break;
      }
    }
  }
  return lines.length;
}
