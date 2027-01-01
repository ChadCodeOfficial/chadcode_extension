// The plugin: notebooks as text (document/read, document/write), their look
// (decorations), kernels (jupyter_server), commands, the status item and
// the Variables view. Everything notebook-specific lives here; Chad only
// provides general primitives.
//
// It also owns `# %%` cells of plain .py files, as VS Code's Jupyter
// extension: lenses, the `.py` commands, outputs inline (and service
// `jupyter-kernel` for other plugins), notebook ⇄ script conversion; it
// starts kernels with the Python plugin's interpreter (service
// `python-env`) when that's installed.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { relative, isAbsolute, basename, delimiter, join } from 'node:path';
import { ErrorCodes, Methods, PluginError, charLength, isServiceUnavailable, log } from '../vendor/plugin-sdk/index.ts';
import type { CommandContext, Decoration, Diagnostic, PickItem, Plugin, ServiceCallParams, TextEdit, TreeItem } from '../vendor/plugin-sdk/index.ts';
import { cellAt } from './cells.ts';
import { COLAB_DOCKER, COLAB_HOSTED_WHY, COLAB_SERVER_ARGS, SERVERS_SECRET, parseServerUrl, tokenSecretName } from './connect.ts';
import type { BufferCell, CellType } from './cells.ts';
import { buildDecorations, buildScriptOutputs } from './decorations.ts';
import { ERROR_SET, errorDiagnostics } from './errors.ts';
import { cellObject, scriptCellLines } from './textobject.ts';
// Made from the browser's schema: `chad plugin types ../browser --service web-panel --out src/web-panel.ts`.
import { WEB_PANEL_SERVICE, webPanel } from './web-panel.ts';
import type { CellRun, HtmlPanel } from './decorations.ts';
import { KernelDied } from './kernel.ts';
import type { KernelConnection, KernelStatus } from './kernel.ts';
import { Notebook } from './notebook.ts';
import type { CellOutputs } from './notebook.ts';
import { PYTHON_ENV, defaultKernelDir, missingModules, pythonEnv, pythonLabel, writeInterpreterSpec } from './pyenv.ts';
import type { ActivePython, Interpreter } from './pyenv.ts';
import { cellCode, cellKey, cellsFor, channelInput, channelText, followChanges, hasCells, placeOutputs, scriptCellAt, scriptCells, scriptLenses, shiftLine } from './scripts.ts';
import { notebookCells, notebookToScript, scriptToNotebook } from './convert.ts';
import type { Anchor } from './scripts.ts';
import { OutputCollector } from './outputs.ts';
import { LocalServer, ServerConnection, TokenRefused } from './server.ts';
import type { KernelSpec, SessionInfo } from './server.ts';

/** A jupyter_server this plugin started. */
export interface StartedServer {
  connection: ServerConnection;
  stop(): Promise<void>;
  kill(): void;
}

export interface JupyterOptions {
  /** Start the local server (tests replace it). */
  startLocal?: (python: string, root: string, signal?: AbortSignal) => Promise<StartedServer>;
  /** Start a local runtime for Colab with `args` (tests replace it). */
  startColab?: (python: string, root: string, args: string[]) => Promise<StartedServer>;
  /** Make a connection to a remote server (tests replace it). */
  connectRemote?: (url: string, token: string) => ServerConnection;
  /** Wait after a change before redrawing (ms). */
  debounceMs?: number;
  /** Coalesce streaming outputs (ms). */
  outputMs?: number;
  /**
   * The modules `python` lacks (null: it doesn't run). Default: asks
   * Python, except when `startLocal` is replaced (tests), where nothing
   * is missing.
   */
  missingModules?: (python: string, modules: string[]) => Promise<string[] | null>;
  /** Where kernelspecs for interpreters go (default: a temporary folder). */
  kernelDir?: string;
  /** How long a closed `.py` file that's gone from disk waits for its new path (a rename) before its kernel stops (ms). */
  renameWindowMs?: number;
}

/** A `.py` file with runs: its outputs and where they are anchored. */
interface Script {
  outputs: Map<string, CellOutputs>;
  anchors: Map<string, Anchor>;
  seq: number;
  /** The text the anchors are in (to follow whole-buffer replaces); unknown while closed. */
  text?: string;
  /** Service calls in the order they came (each waits for the one before to be queued). */
  queue: Promise<unknown>;
  /** Outputs of cells that were deleted, newest last: an undo brings them back. */
  graves: Grave[];
}

/** A deleted cell's outputs, kept a while. */
interface Grave {
  key: string;
  /** The cell's text (`cellKey`). */
  text: string;
  /** Where it was (moved by edits). */
  line: number;
  seq: number;
  out: CellOutputs;
  run: CellRun | undefined;
  folded: boolean;
  at: number;
}

/** Deleted cells' outputs kept per file, and for how long. */
const MAX_GRAVES = 20;
const GRAVE_MS = 10 * 60_000;
/** How far from where it was a cell may come back. */
const GRAVE_LINES = 20;

/** More listeners of a run: the Output panel. */
interface ExecExtra {
  onIopub?: (type: string, content: any) => void;
  onCount?: (n: number) => void;
  /** The kernel died while this ran. */
  onDied?: (message: string) => void;
}

/** A kernel the user chose for a file: a server kernelspec or an interpreter. */
interface KernelChoice {
  spec?: string;
  python?: string;
  label?: string;
}

/** A decoration set as last sent: whole (`json`) and by item id. */
interface SentSet {
  version: number;
  json: string;
  ids: string[];
  items: Map<string, string>;
}

interface View {
  runs: Map<string, CellRun>;
  folded: Set<string>;
  collectors: Map<string, OutputCollector>;
  timer?: ReturnType<typeof setTimeout>;
  sent: Record<string, SentSet | undefined>;
  /** `editor/markModified` sent since the last save. */
  marked?: boolean;
  /** The cell errors last published (JSON), to send only changes. */
  errors?: string;
}

interface NbKernel {
  server: ServerConnection;
  session: SessionInfo;
  conn: KernelConnection;
  spec: KernelSpec;
}

interface Panel extends HtmlPanel {
  path: string;
  html: string;
  opening?: Promise<void>;
}

const STATUS_ID = 'jupyter.kernel';
const COLAB_STATUS_ID = 'jupyter.colab';
/** The kernel's item keeps its place over the Colab runtime's. */
const KERNEL_PRIORITY = 50;

/** The kernel item's tooltip (Markdown). */
export function kernelTooltip(display: string, name: string, state: string, where: string, file: string): string {
  return `**${display}** · ${state}\n\nKernel \`${name}\` on ${where}, for \`${file}\`.\n\nClick: Interrupt, Restart, Select kernel, Shut down.`;
}
const CELL_MODE = 'cell_mode';
/** The .py file in front has `# %%` cells (Shift+Enter / Ctrl+Enter run them). */
const PY_CELLS = 'py_cells';
const VARIABLES_VIEW = 'variables';
const KERNEL_SERVICE = 'jupyter-kernel';
const SERVER_MODULES = ['jupyter_server', 'ipykernel'];

/** Python that lists the user's variables, base64 JSON (so the repr is plain). */
const VARIABLES_HELPER = `def _chad_vars():
    import base64 as _b, json as _j
    _skip = {'In', 'Out', 'exit', 'quit', 'get_ipython', 'open'}
    _out = []
    for _k, _v in list(globals().items()):
        if _k.startswith('_') or _k in _skip:
            continue
        _t = type(_v).__name__
        if _t in ('module', 'function', 'builtin_function_or_method', 'type', 'method'):
            continue
        try:
            _r = repr(_v)
        except Exception as _e:
            _r = '<repr failed: %s>' % _e
        _r = ' '.join(_r.split())
        if len(_r) > 200:
            _r = _r[:197] + '...'
        _sz = ''
        try:
            if hasattr(_v, 'shape'):
                _sz = 'x'.join(str(_d) for _d in _v.shape)
            elif hasattr(_v, '__len__') and not isinstance(_v, str):
                _sz = str(len(_v))
        except Exception:
            pass
        _out.append([_k, _t, _r, _sz])
    return _b.b64encode(_j.dumps(_out[:500]).encode()).decode()`;

export function languageName(id: string): string {
  const names: Record<string, string> = { python: 'Python', r: 'R', julia: 'Julia', scala: 'Scala', javascript: 'JavaScript', typescript: 'TypeScript', cpp: 'C++', csharp: 'C#', fsharp: 'F#', sql: 'SQL', bash: 'Bash', rust: 'Rust', go: 'Go', ruby: 'Ruby', haskell: 'Haskell', lua: 'Lua', matlab: 'MATLAB', octave: 'Octave' };
  return names[id] ?? (id ? id[0].toUpperCase() + id.slice(1) : 'Code');
}

export class Jupyter {
  readonly plugin: Plugin;
  readonly notebooks = new Map<string, Notebook>();
  readonly views = new Map<string, View>();
  readonly kernels = new Map<string, Promise<NbKernel>>();
  readonly panels = new Map<string, Panel>();
  /** `.py` files with runs (kernels, outputs). */
  readonly scripts = new Map<string, Script>();
  /** Kernels chosen with Select kernel, per file. */
  readonly #choices = new Map<string, KernelChoice>();
  readonly #options: JupyterOptions;
  /** The Python plugin's interpreter, as it last said. */
  #active: ActivePython | undefined;
  /** No Python plugin here. */
  #noPythonEnv = false;
  /** The Python the local server runs with. */
  #localPython: string | undefined;
  /** Installs through python-env waiting for `installFinished`. */
  #installs: Array<{ packages: string[]; done: (code: number) => void; fail: (e: Error) => void }> = [];
  /** Interpreters checked (or being made ready) for modules. */
  readonly #ready = new Map<string, Promise<void>>();
  #server: Promise<ServerConnection> | undefined;
  #local: { connection: ServerConnection; stop(): Promise<void>; kill(): void } | undefined;
  #remote: { url: string; token: string } | undefined;
  /** The local runtime Colab's UI connects to, while it runs. */
  #colab: StartedServer | undefined;
  /** The notebook in cell mode (Standard key style), if any. */
  #cellMode: string | undefined;
  /** The cell copied or cut last in cell mode, for a paste in any notebook here. */
  #copied: { type: CellType; source: string; key: string } | undefined;
  #htmlUnavailable = false;
  #variablesVisible = false;
  /** Where to send (in-flight) work of a renamed `.py` file: old path → new. */
  readonly #renamed = new Map<string, string>();
  /** `.py` files whose file went away on close: their text, until a rename's new path opens. */
  readonly #orphans = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>();
  /** Kernelspecs were written to the kernel folder (removed at the end). */
  #wroteSpecs = false;
  /** The notebook used last (status item, Variables view). */
  current: string | undefined;
  /** The file in front (editor/didChangeActive). */
  #front: string | undefined;
  /** What `py_cells` was last set to. */
  #pyCells = false;

  constructor(plugin: Plugin, options: JupyterOptions = {}) {
    this.plugin = plugin;
    this.#options = options;
    this.#install();
  }

  // ------------------------------------------------------------ settings

  /** The `python` setting when set (it wins over the Python plugin). */
  get #pythonSetting(): string | undefined {
    const p = this.plugin.settings.python;
    return typeof p === 'string' && p.trim() ? p.trim() : undefined;
  }

  /**
   * The Python for the local server and new kernels: the setting, else the
   * Python plugin's interpreter (Python: Select interpreter), else python3.
   * `fromEnv`: it's the Python plugin's (it can install into it).
   */
  async resolvePython(): Promise<{ python: string; label: string; fromEnv: boolean }> {
    const set = this.#pythonSetting;
    if (set) return { python: set, label: set, fromEnv: false };
    // Asked once; `changed` keeps it current (service/ended forgets it).
    // Unavailable answers at once, so a Python plugin installed later counts.
    try {
      if (!this.#active) this.#active = await pythonEnv(this.plugin).getActive({});
      this.#noPythonEnv = false;
      if (this.#active?.python) return { python: this.#active.python, label: pythonLabel(this.#active), fromEnv: true };
    } catch (e) {
      if (isServiceUnavailable(e)) this.#noPythonEnv = true;
      else log('python-env getActive:', (e as Error).message);
    }
    return { python: 'python3', label: 'python3', fromEnv: false };
  }

  get #maxLines(): number {
    const n = this.plugin.settings.max_output_lines;
    return typeof n === 'number' && n >= 3 ? Math.min(100, n) : 30;
  }

  get #kinds(): Set<string> {
    return new Set(this.plugin.hostCapabilities.decorations ?? ['highlight', 'text', 'sign', 'block']);
  }

  /** What this Chad's boxes and blocks can do. */
  get #look(): { kinds: Set<string>; features: Set<string>; formats: Set<string> } {
    const { chromeFeatures, imageFormats } = this.plugin.hostCapabilities;
    return { kinds: this.#kinds, features: new Set(chromeFeatures), formats: new Set(imageFormats ?? ['png']) };
  }

  get #canHtml(): boolean {
    const caps = this.plugin.hostCapabilities;
    return this.plugin.settings.html_outputs !== false && !this.#htmlUnavailable && !!caps.services && !!caps.surfacePlaces?.includes('block');
  }

  // ------------------------------------------------------------ wiring

  #install(): void {
    const p = this.plugin;
    p.onDocumentRead(async ({ path }) => {
      let raw = '';
      try {
        raw = await readFile(path, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      const nb = new Notebook(raw);
      this.notebooks.set(path, nb);
      const view = this.#view(path);
      view.runs.clear();
      view.sent = {};
      // Chad gives the text back to document/write exactly as read.
      return { text: nb.text(), languageId: nb.languageId };
    });
    p.onDocumentWrite(({ path, source, text }) => {
      // Without a model (the program restarted since the read): the file on disk is
      // what the buffer was read from (Chad doesn't write over a changed file).
      const nb = this.notebooks.get(source) ?? this.model(source) ?? new Notebook('');
      const content = nb.write(text);
      this.notebooks.set(path, nb);
      const v = this.views.get(source);
      if (v) v.marked = false;
      return { content };
    });
    p.onDidOpen(({ path }) => {
      this.#opened(path);
      const script = this.scripts.get(path);
      if (script) script.text = this.plugin.documents.get(path)?.text;
      this.#schedule(path, 0);
    });
    p.onDidSave(({ path }) => {
      const v = this.views.get(path);
      if (v) v.marked = false;
    });
    // A click in the text starts editing there, as in VS Code.
    p.onSelectionChange(({ path, kind }) => {
      if (kind === 'mouse' && path === this.#cellMode) this.leaveCellMode();
    });
    p.onActiveEditor(({ path }) => {
      this.#front = path;
      this.#updatePyCells();
      if (this.#cellMode !== undefined && path !== this.#cellMode) this.leaveCellMode();
      // The Variables view and the status item follow the file in front when it has a kernel.
      const k = path ? this.kernels.get(path) : undefined;
      if (path && k && path !== this.current) {
        this.current = path;
        k.then((kernel) => this.#showKernel(path, kernel.spec, kernel.conn.status)).catch(() => {});
        if (this.#variablesVisible) this.plugin.refreshView(VARIABLES_VIEW);
      }
    });
    p.documents.onDidChange(({ path, changes, text }) => {
      // Every Python file is followed; only those with outputs do any work.
      const script = this.scripts.get(path);
      if (script) {
        if (script.text !== undefined) followChanges(script.anchors.values(), script.text, changes);
        else for (const c of changes) for (const a of script.anchors.values()) a.line = shiftLine(a.line, c);
        for (const c of changes) for (const g of script.graves) g.line = shiftLine(g.line, c);
        script.text = text;
      }
      this.#schedule(path);
      if (path === this.#front) this.#updatePyCells();
    });
    p.onDidClose(({ path }) => void this.#closed(path));

    p.onServiceNotify((n) => {
      if (n.service === PYTHON_ENV) this.#pythonEnvEvent(n.method, n.params);
      else this.#webPanelEvent(n.method, n.params);
    });
    p.onServiceEnded((e) => {
      if (e.service === PYTHON_ENV) {
        this.#active = undefined;
        for (const w of this.#installs.splice(0)) w.fail(new Error('the Python plugin stopped before the install finished'));
        return;
      }
      if (e.service !== WEB_PANEL_SERVICE) return;
      for (const panel of this.panels.values()) panel.surface = undefined;
      this.panels.clear();
      for (const path of this.views.keys()) this.#schedule(path, 0);
    });

    p.onViewChildren(VARIABLES_VIEW, (parent) => (parent ? [] : this.#variables()));
    p.onViewVisible(({ view, visible }) => {
      if (view === VARIABLES_VIEW) this.#variablesVisible = visible;
    });

    const cmd = (id: string, run: (args: any, ctx: CommandContext) => unknown) =>
      p.command(id, async (args, ctx) => {
        try {
          // From a menu (`[[menus]]`): act on the file it was on.
          return await run(args, ctx.resource ? { ...ctx, file: ctx.resource } : ctx);
        } catch (e) {
          log(`${id}:`, e as Error);
          p.message('error', `Jupyter: ${(e as Error).message}`);
          return null;
        }
      });
    cmd('jupyter.run_cell', (a, c) => this.runAt(c, a, 'stay'));
    cmd('jupyter.run_cell_next', (a, c) => this.runAt(c, a, 'next'));
    cmd('jupyter.run_cell_insert', (a, c) => this.runAt(c, a, 'insert'));
    cmd('jupyter.run_all', (_a, c) => this.runRange(c, 'all'));
    cmd('jupyter.run_above', (a, c) => this.runRange(c, 'above', a));
    cmd('jupyter.run_below', (a, c) => this.runRange(c, 'below', a));
    cmd('jupyter.interrupt', async (_a, c) => void (await this.interrupt(this.#file(c))));
    cmd('jupyter.restart', async (_a, c) => void (await this.restart(this.#file(c), false)));
    cmd('jupyter.shutdown', async (_a, c) => void (await this.shutdownKernel(this.#file(c), true)));
    cmd('jupyter.restart_run_all', async (_a, c) => void (await this.restart(this.#file(c), true)));
    cmd('jupyter.clear_outputs', (_a, c) => this.clearOutputs(this.#file(c)));
    cmd('jupyter.select_kernel', async (_a, c) => void (await this.selectKernel(c.file && (this.model(c.file) || isScript(c.file)) ? c.file : this.current)));
    cmd('jupyter.next_cell', (a, c) => this.goCell(c, a, 1));
    cmd('jupyter.prev_cell', (a, c) => this.goCell(c, a, -1));
    cmd('jupyter.insert_below', (a, c) => this.insertCell(c, a, 'below'));
    cmd('jupyter.insert_above', (a, c) => this.insertCell(c, a, 'above'));
    cmd('jupyter.delete_cell', (a, c) => this.deleteCell(c, a));
    cmd('jupyter.move_up', (a, c) => this.moveCell(c, a, -1));
    cmd('jupyter.move_down', (a, c) => this.moveCell(c, a, 1));
    cmd('jupyter.move_to', (a, c) => this.moveCellTo(c, a));
    cmd('jupyter.toggle_markdown', (a, c) => this.toggleType(c, a));
    cmd('jupyter.change_type', (a, c) => this.changeType(c, a));
    cmd('jupyter.fold_output', (a, c) => this.foldOutput(c, a));
    cmd('jupyter.cell_mode', (_a, c) => this.enterCellMode(c));
    cmd('jupyter.cell_mode_edit', () => this.leaveCellMode());
    cmd('jupyter.cell_mode_above', (a, c) => this.insertCell(c, a, 'above'));
    cmd('jupyter.cell_mode_below', (a, c) => this.insertCell(c, a, 'below'));
    cmd('jupyter.cell_mode_delete', (a, c) => this.deleteCell(c, a));
    cmd('jupyter.cell_mode_copy', (a, c) => this.copyCell(c, a));
    cmd('jupyter.cell_mode_cut', (a, c) => (this.copyCell(c, a), this.deleteCell(c, a)));
    cmd('jupyter.cell_mode_paste_below', (a, c) => this.pasteCell(c, a, 'below'));
    cmd('jupyter.cell_mode_paste_above', (a, c) => this.pasteCell(c, a, 'above'));
    cmd('jupyter.cell_mode_to_text', (a, c) => this.#setType(c, a, () => 'markdown'));
    cmd('jupyter.cell_mode_to_code', (a, c) => this.#setType(c, a, () => 'code'));
    cmd('jupyter.cell_mode_move_up', (a, c) => this.moveCell(c, a, -1));
    cmd('jupyter.cell_mode_move_down', (a, c) => this.moveCell(c, a, 1));
    cmd('jupyter.cell_mode_fold', (a, c) => this.foldOutput(c, a));
    cmd('jupyter.cell_mode_next', (a, c) => this.goCell(c, a, 1));
    cmd('jupyter.cell_mode_prev', (a, c) => this.goCell(c, a, -1, true));
    cmd('jupyter.connect', (a) => this.connectRemote(a));
    cmd('jupyter.connect_colab', () => this.connectColab());
    cmd('jupyter.forget_token', () => this.forgetToken());
    cmd('jupyter.use_local', () => this.useLocal());
    cmd('jupyter.variables_refresh', () => this.plugin.refreshView(VARIABLES_VIEW));
    // `.py` files with `# %%` cells (VS Code's Interactive mode, outputs inline).
    cmd('jupyter.py.run_cell', (a, c) => this.runCellsAt(c, a, 'cell'));
    cmd('jupyter.py.run_cell_advance', (a, c) => this.runCellsAt(c, a, 'cell', true));
    cmd('jupyter.py.run_above', (a, c) => this.runCellsAt(c, a, 'above'));
    cmd('jupyter.py.run_below', (a, c) => this.runCellsAt(c, a, 'below'));
    cmd('jupyter.py.run_all', (a, c) => this.runCellsAt(c, a, 'all'));
    cmd('jupyter.py.next_cell', (_a, c) => this.goScriptCell(c, 1));
    cmd('jupyter.py.prev_cell', (_a, c) => this.goScriptCell(c, -1));
    cmd('jupyter.py.insert_below', (_a, c) => this.insertScriptCell(c));
    cmd('jupyter.export_python', (_a, c) => this.exportPython(c));
    cmd('jupyter.import_python', (_a, c) => this.importPython(c));
    p.onCodeLens(({ path, text }) => {
      if (!isScript(path) || this.plugin.settings.cell_lenses === false) return [];
      const t = text ?? this.plugin.documents.get(path)?.text;
      return t === undefined ? [] : scriptLenses(t.split('\n'));
    });
    // `ic` / `ac` (and `ij` / `aj`): a cell, in notebooks and .py files with
    // `# %%` markers (from the text Chad sent last). Null elsewhere, so `ic`
    // stays Chad's class object in a plain .py file.
    p.onTextObject(({ path, at, inner, count }) => {
      if (!path) return null;
      const text = this.plugin.documents.get(path)?.text;
      if (text === undefined) return null;
      const lines = text.split('\n');
      const nb = this.notebooks.get(path);
      if (nb) return cellObject(nb.format.parse(text).map((c) => ({ marker: c.marker, code: c.start, end: c.end })), lines, at.line, inner, count);
      return cellObject(scriptCellLines(lines), lines, at.line, inner, count);
    });
    cmd('jupyter.py.run_selection', (_a, c) => this.runSelection(c));
    cmd('jupyter.py.interrupt', async (_a, c) => void (await this.interrupt(this.#script(c))));
    cmd('jupyter.py.restart', async (_a, c) => void (await this.restart(this.#script(c), false)));
    cmd('jupyter.py.clear_outputs', (_a, c) => this.clearOutputs(this.#script(c)));
    cmd('jupyter.py.select_kernel', async (_a, c) => void (await this.selectKernel(this.#script(c))));
    cmd('jupyter.py.shutdown', async (_a, c) => void (await this.shutdownKernel(this.#script(c), true)));
    cmd('jupyter.py.fold_output', (_a, c) => this.foldScriptOutput(c));

    p.service(KERNEL_SERVICE, (call) => this.#kernelService(call));

    p.onShutdown(() => this.shutdown());
    process.once('exit', this.#onExit);
  }

  /** The program ends without a shutdown: stop what it started, at once. */
  readonly #onExit = (): void => {
    this.#local?.kill();
    this.#colab?.kill();
    this.#removeKernelDir();
  };

  /** Our kernelspecs go with the program. */
  #removeKernelDir(): void {
    if (!this.#wroteSpecs) return;
    try {
      rmSync(this.#kernelDir, { recursive: true, force: true });
    } catch (e) {
      log(`can't remove ${this.#kernelDir}:`, (e as Error).message);
    }
  }

  /** The model of a notebook; read from disk when the program started after Chad read it. */
  model(path: string): Notebook | undefined {
    const have = this.notebooks.get(path);
    if (have || !path.toLowerCase().endsWith('.ipynb')) return have;
    try {
      const nb = new Notebook(readFileSync(path, 'utf8'));
      this.notebooks.set(path, nb);
      return nb;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log(`can't read ${path}:`, (e as Error).message);
      return undefined;
    }
  }

  #view(path: string): View {
    let v = this.views.get(path);
    if (!v) {
      v = { runs: new Map(), folded: new Set(), collectors: new Map(), sent: {} };
      this.views.set(path, v);
    }
    return v;
  }

  #file(ctx: CommandContext): string {
    const path = ctx.file && this.model(ctx.file) ? ctx.file : undefined;
    if (!path) throw new Error('not in a notebook');
    this.current = path;
    return path;
  }

  // ------------------------------------------------------------ drawing

  #schedule(path: string, ms = this.#options.debounceMs ?? 30): void {
    if (!this.scripts.has(path) && !this.model(path)) return;
    const v = this.#view(path);
    clearTimeout(v.timer);
    v.timer = setTimeout(() => this.render(path), ms);
  }

  /** The buffer's cells and their keys, from Chad's text. */
  cells(path: string): { cells: BufferCell[]; keys: string[]; version: number; text: string } | undefined {
    const doc = this.plugin.documents.get(path);
    const nb = this.notebooks.get(path);
    if (!doc || !nb) return undefined;
    const cells = nb.format.parse(doc.text);
    return { cells, keys: nb.keys(cells), version: doc.version, text: doc.text };
  }

  /** Send both decoration sets (those that changed). */
  render(path: string): void {
    if (this.scripts.has(path)) return this.#renderScript(path);
    const nb = this.notebooks.get(path);
    const at = this.cells(path);
    if (!nb || !at) return;
    const v = this.#view(path);
    clearTimeout(v.timer);
    v.timer = undefined;
    const used = new Set<string>();
    const built = buildDecorations({
      cells: at.cells,
      keys: at.keys,
      lineCount: at.text.split('\n').length,
      ...this.#look,
      runs: v.runs,
      outputs: nb.outputs,
      folded: v.folded,
      languageName: languageName(nb.languageId),
      maxOutputLines: this.#maxLines,
      ...(this.#canHtml ? { html: (key: string, index: number, html: string) => this.#panel(path, key, index, html, used) } : {}),
    });
    // Panels no longer shown go.
    for (const [id, panel] of this.panels) {
      if (panel.path === path && !used.has(id)) this.#closePanel(id);
    }
    this.#send(path, at.version, 'cells', built.cells);
    this.#send(path, at.version, 'outputs', built.outputs);
    const failed = at.cells.flatMap((cell, i) => {
      const out = nb.outputs.get(at.keys[i]);
      return out && v.runs.get(at.keys[i])?.state === 'error' ? [{ codeStart: cell.start, codeEnd: cell.end, outputs: out.outputs, executionCount: out.executionCount }] : [];
    });
    this.#publishErrors(path, at.version, errorDiagnostics(failed, at.text.split('\n')));
  }

  /** The problems of this session's failed runs (cleared when the cell runs again or its outputs go). */
  #publishErrors(path: string, version: number, diagnostics: Diagnostic[]): void {
    const v = this.#view(path);
    const json = JSON.stringify(diagnostics);
    if (json === (v.errors ?? '[]')) return;
    v.errors = json;
    this.plugin.publishDiagnostics(path, version, diagnostics, ERROR_SET);
  }

  /**
   * Send a set if it changed: as `decorations/update` (only the items that
   * changed) when Chad has it, the text didn't change since the last send
   * and no cell's items were reordered; else the whole set.
   */
  #send(path: string, version: number, set: string, decorations: Decoration[]): void {
    const v = this.#view(path);
    const prev = v.sent[set];
    if (!this.plugin.hostCapabilities.decorationUpdates) {
      const plain = decorations.map(({ id: _id, ...d }) => d as Decoration);
      const json = JSON.stringify(plain);
      if (json === prev?.json) return;
      this.plugin.setDecorations(path, version, set, plain);
      v.sent[set] = { version, json, ids: [], items: new Map() };
      return;
    }
    const items = new Map(decorations.map((d) => [d.id!, JSON.stringify(d)]));
    const ids = decorations.map((d) => d.id!);
    const json = JSON.stringify(decorations);
    if (json === prev?.json) return;
    v.sent[set] = { version, json, ids, items };
    if (prev && prev.version === version && sameOrder(prev.ids, ids)) {
      const changed = decorations.filter((d) => prev.items.get(d.id!) !== items.get(d.id!));
      const remove = prev.ids.filter((id) => !items.has(id));
      this.plugin.updateDecorations(path, version, set, { decorations: changed, remove });
      return;
    }
    this.plugin.setDecorations(path, version, set, decorations);
  }

  /** Outputs, execution counts or metadata changed: saved with the next :w, so the buffer is modified. */
  #modified(path: string): void {
    const nb = this.notebooks.get(path);
    // A .py file's outputs aren't part of it.
    if (!nb) return;
    nb.dirty = true;
    const v = this.#view(path);
    if (v.marked || !this.plugin.hostCapabilities.markModified || !this.plugin.documents.get(path)) return;
    v.marked = true;
    this.plugin.markModified(path).then(
      (r) => {
        if (!r.applied) v.marked = false;
      },
      (e) => {
        v.marked = false;
        log('markModified:', (e as Error).message);
      },
    );
  }

  /** A cell that ends at once goes from one result to the next: it shows as running, without its old output, only when it takes a moment. */
  #runBegan(at: string): void {
    const v = this.#view(this.#follow(at));
    if (!v.timer) v.timer = setTimeout(() => this.render(this.#follow(at)), this.#options.outputMs ?? 100);
  }

  #outputsChanged(at: string): void {
    const path = this.#follow(at);
    this.#modified(path);
    const v = this.#view(path);
    if (v.timer) return;
    v.timer = setTimeout(() => this.render(path), this.#options.outputMs ?? 100);
  }

  // ------------------------------------------------------------ web panels

  #panel(path: string, key: string, index: number, html: string, used: Set<string>): HtmlPanel | undefined {
    const id = `${path}\u0000${key}\u0000${index}`;
    used.add(id);
    const panel = this.panels.get(id);
    if (panel) {
      if (panel.html !== html && panel.surface) {
        panel.html = html;
        this.plugin.serviceNotify(WEB_PANEL_SERVICE, 'post', { panel: panel.surface, message: { html } });
      }
      return panel;
    }
    if (this.panels.size >= 24) return undefined;
    const fresh: Panel = { path, html, rows: Math.min(30, Math.max(4, (html.match(/<tr/gi)?.length ?? 6) + 2)) };
    this.panels.set(id, fresh);
    fresh.opening = (async () => {
      try {
        const r = await webPanel(this.plugin).open({ page: 'web/output.html', title: 'Output', place: 'block', focus: false });
        // Its output went meanwhile. A request: the browser takes only `post` as a notification.
        if (!this.panels.has(id)) {
          webPanel(this.plugin).close({ panel: r.panel }).catch(() => {});
          return;
        }
        fresh.surface = r.panel;
        this.plugin.serviceNotify(WEB_PANEL_SERVICE, 'post', { panel: r.panel, message: { html: fresh.html } });
        this.#schedule(path, 0);
      } catch (e) {
        this.panels.delete(id);
        if (isServiceUnavailable(e)) this.#htmlUnavailable = true;
        else log('web panel:', e as Error);
        this.#schedule(path, 0);
      }
    })();
    return undefined;
  }

  #closePanel(id: string): void {
    const panel = this.panels.get(id);
    this.panels.delete(id);
    if (panel?.surface) webPanel(this.plugin).close({ panel: panel.surface }).catch(() => {});
  }

  #webPanelEvent(method: string, params: any): void {
    const surface = params?.panel;
    const entry = [...this.panels.entries()].find(([, p]) => p.surface && p.surface === surface);
    if (!entry) return;
    const [id, panel] = entry;
    if (method === 'message' && typeof params.message?.height === 'number') {
      const rows = Math.max(2, Math.min(60, Math.ceil(params.message.height / 18) + 1));
      if (rows !== panel.rows) {
        panel.rows = rows;
        this.#schedule(panel.path, 0);
      }
    } else if (method === 'ready') {
      this.plugin.serviceNotify(WEB_PANEL_SERVICE, 'post', { panel: surface, message: { html: panel.html } });
    } else if (method === 'closed') {
      this.panels.delete(id);
      this.#schedule(panel.path, 0);
    }
  }

  // ------------------------------------------------------------ python-env

  /** The Python plugin's notifications: another interpreter, an install that ended. */
  #pythonEnvEvent(method: string, params: any): void {
    if (method === 'changed' && typeof params?.python === 'string') {
      const before = this.#active?.python;
      this.#active = params as ActivePython;
      if (before === params.python || this.#pythonSetting) return;
      // As VS Code: running kernels keep their interpreter; new ones use this.
      if (this.kernels.size > 0 || this.#local) {
        this.plugin.message('info', `Jupyter: new kernels will use ${pythonLabel(params)}; running kernels keep theirs until restarted`);
      }
    } else if (method === 'installFinished') {
      const packages: string[] = Array.isArray(params?.packages) ? params.packages : [];
      const code = typeof params?.code === 'number' ? params.code : 1;
      // Only an install of ours: the same packages.
      const same = (w: { packages: string[] }) => w.packages.length === packages.length && w.packages.every((p) => packages.includes(p));
      const i = this.#installs.findIndex(same);
      if (i < 0) return;
      const [w] = this.#installs.splice(i, 1);
      w.done(code);
    }
  }

  /**
   * Make sure `python` has `modules`: when it's the Python plugin's
   * interpreter, offer to install what's missing there (a visible task);
   * else fail with what to run.
   */
  #ensureModules(python: string, modules: string[], canInstall: boolean): Promise<void> {
    const key = `${python}\u0000${modules.join(',')}`;
    const have = this.#ready.get(key);
    if (have) return have;
    const p = this.#checkModules(python, modules, canInstall);
    this.#ready.set(key, p);
    p.catch(() => this.#ready.delete(key));
    return p;
  }

  async #checkModules(python: string, modules: string[], canInstall: boolean): Promise<void> {
    const check = this.#options.missingModules ?? (this.#options.startLocal ? async () => [] : missingModules);
    const missing = await check(python, modules);
    if (missing === null) throw new Error(`can't run ${python}: choose another interpreter (Python: Select interpreter) or set the Jupyter plugin's Python setting`);
    if (missing.length === 0) return;
    const what = missing.join(' and ');
    const manual = `${what} ${missing.length === 1 ? "isn't" : "aren't"} installed for ${python}: run \`${python} -m pip install ${missing.join(' ')}\`, or set the plugin's Python setting`;
    if (!canInstall || this.#noPythonEnv) throw new Error(manual);
    const choice = this.plugin.hostCapabilities.notify
      ? await this.plugin.showMessage('warning', `Jupyter needs **${what}** in \`${python}\`.`, [{ title: 'Install', value: 'install', primary: true }, { title: 'Not now', value: 'cancel' }], {
          detail: "Installed with the project's package manager, as a task (Python plugin).",
        })
      : await this.plugin.pick(`Jupyter needs ${what} in ${python}`, [
          { label: `Install ${what}`, detail: "With the project's package manager, as a task (Python plugin)", value: 'install' },
          { label: 'Cancel', value: 'cancel' },
        ]);
    if (choice !== 'install') throw new Error(manual);
    this.#status({ text: `Jupyter: installing ${what}…`, spinner: true });
    try {
      const finished = new Promise<number>((done, fail) => this.#installs.push({ packages: missing, done, fail }));
      try {
        await pythonEnv(this.plugin).install({ packages: missing });
      } catch (e) {
        this.#installs = this.#installs.filter((w) => w.packages !== missing);
        throw e;
      }
      const code = await finished;
      if (code !== 0) throw new Error(`installing ${what} failed (exit code ${code}): see the task's output`);
    } finally {
      this.#status(null);
    }
    const still = await check(python, modules);
    if (still && still.length) throw new Error(manual);
  }

  // ------------------------------------------------------------ servers

  /** The server kernels run on: the remote one, or the local one (started now if needed). */
  server(): Promise<ServerConnection> {
    if (this.#server) return this.#server;
    const remote = this.#remote;
    this.#server = (async () => {
      if (remote) {
        const conn = this.#options.connectRemote?.(remote.url, remote.token) ?? new ServerConnection(remote.url, remote.token);
        await conn.status();
        return conn;
      }
      const py = await this.resolvePython();
      await this.#ensureModules(py.python, SERVER_MODULES, py.fromEnv);
      const dir = this.#kernelDir;
      const env = { JUPYTER_PATH: [dir, process.env.JUPYTER_PATH].filter(Boolean).join(delimiter) };
      const start =
        this.#options.startLocal ??
        ((python: string, root: string, signal?: AbortSignal) => LocalServer.start(python, root, { env, signal, onLog: (l) => log(`[jupyter_server] ${l}`) }));
      // A progress card with Cancel where Chad has one, else the status item.
      const local = this.plugin.hostCapabilities.progress
        ? await this.plugin.withProgress({ title: 'Starting the Jupyter server', message: py.python, cancellable: true, location: 'notification' }, (_p, signal) =>
            start(py.python, this.plugin.projectRoot, signal),
          )
        : (this.#status({ text: 'Jupyter: starting server…', spinner: true }), await start(py.python, this.plugin.projectRoot));
      this.#local = local;
      this.#localPython = py.python;
      return local.connection;
    })();
    this.#server.catch(() => {
      this.#server = undefined;
      this.#status(null);
    });
    return this.#server;
  }

  /** A connection to a remote server (tests make fake ones). */
  #makeRemote(base: string, token: string): ServerConnection {
    return this.#options.connectRemote?.(base, token) ?? new ServerConnection(base, token);
  }

  /** Run kernels on a remote jupyter_server: a URL (with `?token=…` or not), the token from the secret store or asked for. */
  async connectRemote(args?: { url?: string }): Promise<void> {
    const url = typeof args?.url === 'string' ? args.url : await this.plugin.input('Jupyter server URL', { placeholder: 'https://host:8888/?token=…', value: this.#remote?.url ?? '' });
    if (!url) return;
    const { base, token } = parseServerUrl(url);
    const conn = await this.#login(base, token);
    if (!conn) return;
    await this.#dropKernels();
    this.#remote = { url: base, token: conn.token };
    this.#server = Promise.resolve(conn);
    await this.#stopLocal();
    this.plugin.message('info', `Jupyter: kernels now run on ${base}`);
  }

  /**
   * A connection the server accepts. Tries the URL's token, else the saved
   * one, else none; when the server refuses, asks (masked) and saves what
   * worked. Undefined: the user cancelled.
   */
  async #login(base: string, given: string): Promise<ServerConnection | undefined> {
    const name = tokenSecretName(base);
    const store = !!this.plugin.hostCapabilities.secrets;
    let token = given;
    let saved = false;
    if (!token && store) {
      token = (await this.plugin.secrets.get(name)) ?? '';
      saved = token !== '';
    }
    for (let attempt = 0; ; attempt++) {
      const conn = this.#makeRemote(base, token);
      try {
        await conn.status();
        await conn.kernelSpecs(); // GET /api answers without a token; this doesn't
        if (store && token && !saved) await this.#saveToken(base, name, token);
        return conn;
      } catch (e) {
        if (!(e instanceof TokenRefused) || attempt >= 3) throw e;
        const typed = await this.#askToken(base, name, token !== '');
        if (typed === null) return undefined;
        token = typed;
        saved = false;
      }
    }
  }

  #askToken(base: string, name: string, refused: boolean): Promise<string | null> {
    const host = new URL(base).host;
    const title = refused ? `${host} refused the token: enter it again` : `Token or password for ${host}`;
    if (this.plugin.hostCapabilities.secrets) {
      return this.plugin.secrets.prompt(name, {
        title,
        purpose: "The Jupyter server's token. Chad keeps it in its secret store for this server only (Jupyter: Forget a saved server token removes it).",
        save: false, // saved once the server accepts it
      });
    }
    return this.plugin.input(title, { secret: true, placeholder: 'token' });
  }

  async #savedServers(): Promise<string[]> {
    try {
      const list = JSON.parse((await this.plugin.secrets.get(SERVERS_SECRET)) ?? '[]');
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  async #saveToken(base: string, name: string, token: string): Promise<void> {
    try {
      await this.plugin.secrets.set(name, token);
      const list = await this.#savedServers();
      if (!list.includes(base)) await this.plugin.secrets.set(SERVERS_SECRET, JSON.stringify([...list, base]));
    } catch (e) {
      // Chad's errors never contain the value.
      this.plugin.message('warning', `Jupyter: couldn't save the token (${(e as Error).message}); you'll be asked again next time`);
    }
  }

  /** Remove a server's saved token from the secret store. */
  async forgetToken(): Promise<void> {
    if (!this.plugin.hostCapabilities.secrets) return void this.plugin.message('info', "Jupyter: this Chad has no secret store, so no tokens are saved");
    const list = await this.#savedServers();
    if (list.length === 0) return void this.plugin.message('info', 'Jupyter: no server tokens are saved');
    const base = (await this.plugin.pick(
      'Forget the saved token of',
      list.map((b) => ({ label: new URL(b).host, detail: b, value: b })),
    )) as string | null;
    if (!base) return;
    await this.plugin.secrets.delete(tokenSecretName(base));
    await this.plugin.secrets.set(SERVERS_SECRET, JSON.stringify(list.filter((b) => b !== base)));
    this.plugin.message('info', `Jupyter: forgot the token for ${new URL(base).host}`);
  }

  // ------------------------------------------------------------ Google Colab

  /** What works with Colab, offered as choices (see connect.ts for the sources). */
  async connectColab(): Promise<void> {
    const running = this.#colab;
    const items = [
      ...(running
        ? [
            { label: 'Show the local runtime URL again', detail: 'Paste it in Colab: Connect ▸ Connect to a local runtime', value: 'show' },
            { label: 'Stop the local runtime for Colab', detail: running.connection.baseUrl, value: 'stop' },
          ]
        : [{ label: 'Let Colab use this computer (local runtime)', detail: 'Starts a Jupyter server here that colab.research.google.com connects to; Colab runs its notebook on this machine', value: 'local' }]),
      { label: "Colab's runtime image in Docker, used from Chad", detail: `Run ${COLAB_DOCKER}, then paste the URL it prints`, value: 'docker' },
      { label: 'A Jupyter server you run (a VM, SSH port forwarding)', detail: "Its URL and token; the token is kept in Chad's secret store", value: 'remote' },
      { label: "Colab's hosted runtimes (free, Pro, Enterprise)", detail: "Not available from Chad: see why", value: 'hosted' },
    ];
    const choice = (await this.plugin.pick('Google Colab', items)) as string | null;
    switch (choice) {
      case 'local':
        return this.#startColab();
      case 'show':
        return this.#showColabUrl();
      case 'stop':
        await this.#stopColab();
        return void this.plugin.message('info', 'Jupyter: the local runtime for Colab stopped');
      case 'docker': {
        const url = await this.plugin.input('URL the container printed', { placeholder: 'http://127.0.0.1:9000/?token=…' });
        if (url) await this.connectRemote({ url });
        return;
      }
      case 'remote':
        return this.connectRemote();
      case 'hosted':
        return void this.plugin.message('warning', `Jupyter: ${COLAB_HOSTED_WHY}`);
    }
  }

  async #startColab(): Promise<void> {
    const sure = await this.plugin.pick('Colab will run code on this computer', [
      { label: 'Start the local runtime', detail: 'Code in the Colab notebooks you connect can read, write and delete files here, as you. Connect only notebooks you trust.', value: 'start' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (sure !== 'start') return;
    this.plugin.status(COLAB_STATUS_ID, { text: 'Colab runtime: starting…', spinner: true, icon: '', priority: 10 });
    try {
      const start = this.#options.startColab ?? ((python: string, root: string, args: string[]) => LocalServer.start(python, root, { extraArgs: args, onLog: (l) => log(`[colab runtime] ${l}`) }));
      const py = await this.resolvePython();
      await this.#ensureModules(py.python, SERVER_MODULES, py.fromEnv);
      this.#colab = await start(py.python, this.plugin.projectRoot, COLAB_SERVER_ARGS);
    } catch (e) {
      this.plugin.status(COLAB_STATUS_ID, null);
      throw e;
    }
    this.plugin.status(COLAB_STATUS_ID, { text: 'Colab runtime', icon: '', tooltip: `A local runtime for Colab on ${new URL(this.#colab.connection.baseUrl).host}. Click to show its URL or stop it.`, command: 'jupyter.connect_colab', priority: 10 });
    await this.#showColabUrl();
  }

  /** The URL (with its token) to paste into Colab: shown in a field to copy, never logged. */
  async #showColabUrl(): Promise<void> {
    const c = this.#colab?.connection;
    if (!c) return;
    const url = `${c.baseUrl}/?token=${encodeURIComponent(c.token)}`;
    await this.plugin.input('Copy this into Colab: Connect ▸ Connect to a local runtime', { value: url });
  }

  async #stopColab(): Promise<void> {
    const c = this.#colab;
    this.#colab = undefined;
    if (!c) return;
    this.plugin.status(COLAB_STATUS_ID, null);
    await c.stop();
  }

  // ------------------------------------------------------------ cell mode

  /** Standard key style: plain keys act on cells (a, b, dd, j, k) until Enter. */
  enterCellMode(ctx: CommandContext): void {
    this.#cellMode = this.#file(ctx);
    this.plugin.setContext(CELL_MODE, true);
  }

  leaveCellMode(): void {
    if (this.#cellMode === undefined) return;
    this.#cellMode = undefined;
    this.plugin.setContext(CELL_MODE, false);
  }

  async useLocal(): Promise<void> {
    if (!this.#remote) return void this.plugin.message('info', 'Jupyter: already using the local server');
    await this.#dropKernels();
    this.#remote = undefined;
    this.#server = undefined;
    this.plugin.message('info', 'Jupyter: kernels run on a local server again (started on the next run)');
  }

  async #stopLocal(): Promise<void> {
    const local = this.#local;
    this.#local = undefined;
    this.#localPython = undefined;
    await local?.stop();
  }

  async #dropKernels(): Promise<void> {
    const all = [...this.kernels.entries()];
    this.kernels.clear();
    await Promise.all(all.map(([path, k]) => this.#endKernel(path, k)));
    this.#status(null);
  }

  async #endKernel(path: string, k: Promise<NbKernel>): Promise<void> {
    try {
      const kernel = await k;
      kernel.conn.close();
      await kernel.server.deleteSession(kernel.session.id);
    } catch {}
    const v = this.views.get(path);
    if (v) {
      for (const [key, run] of v.runs) if (run.state === 'running' || run.state === 'queued') v.runs.set(key, { state: 'aborted' });
      this.#schedule(path, 0);
    }
  }

  async shutdown(): Promise<void> {
    process.removeListener('exit', this.#onExit);
    const remote = !!this.#remote;
    if (remote) await Promise.race([this.#dropKernels(), new Promise((r) => setTimeout(r, 3000))]);
    else for (const k of this.kernels.values()) k.then((x) => x.conn.close()).catch(() => {});
    await Promise.all([this.#stopLocal(), this.#stopColab()]);
    // After the server: its kernels were started from these specs.
    this.#removeKernelDir();
  }

  async #closed(path: string): Promise<void> {
    const v = this.views.get(path);
    if (v) {
      clearTimeout(v.timer);
      v.timer = undefined;
    }
    const script = this.scripts.get(path);
    if (!v && !script && !this.notebooks.has(path)) return;
    for (const [id, p] of this.panels) if (p.path === path) this.#closePanel(id);
    // Its cell errors go with its outputs (a renamed file's come back with them).
    if (v?.errors && v.errors !== '[]') {
      this.plugin.publishDiagnostics(path, undefined, [], ERROR_SET);
      v.errors = undefined;
    }
    if (script) {
      // Gone from disk: renamed or moved (its new path opens next), or deleted.
      if (script.text !== undefined && !existsSync(path)) {
        if (v) v.sent = {};
        const timer = setTimeout(() => void this.#dropOrphan(path), this.#options.renameWindowMs ?? 3000);
        timer.unref?.();
        this.#orphans.set(path, { text: script.text, timer });
        return;
      }
      // As in VS Code, a .py file's kernel stays until Chad closes or it's
      // restarted or shut down; its outputs were the buffer's decorations.
      this.views.delete(path);
      script.outputs.clear();
      script.anchors.clear();
      script.graves = [];
      script.text = undefined;
      return;
    }
    this.views.delete(path);
    const k = this.kernels.get(path);
    this.kernels.delete(path);
    this.notebooks.delete(path);
    this.#choices.delete(path);
    if (this.#cellMode === path) this.leaveCellMode();
    if (k) await this.#endKernel(path, k);
    if (this.current === path) {
      this.current = undefined;
      this.#status(null);
    }
  }

  /** A file opened: the new path of a renamed `.py` file takes its kernel and outputs. */
  #opened(path: string): void {
    const back = this.#orphans.get(path);
    if (back) {
      // The rename was undone.
      clearTimeout(back.timer);
      this.#orphans.delete(path);
      return;
    }
    this.#renamed.delete(path);
    if (!isScript(path) || this.scripts.has(path) || this.kernels.has(path)) return;
    const text = this.plugin.documents.get(path)?.text;
    if (text === undefined) return;
    const same = (t: string) => t.replace(/\n$/, '') === text.replace(/\n$/, '');
    const old = [...this.#orphans.entries()].find(([, o]) => same(o.text))?.[0];
    if (old) this.#move(old, path, text);
  }

  /** Give `from`'s kernel, outputs and choices to `to` (the file was renamed). */
  #move(from: string, to: string, text: string): void {
    const orphan = this.#orphans.get(from);
    if (orphan) clearTimeout(orphan.timer);
    this.#orphans.delete(from);
    const rekey = <T>(m: Map<string, T>) => {
      if (!m.has(from)) return;
      m.set(to, m.get(from)!);
      m.delete(from);
    };
    rekey(this.scripts);
    rekey(this.views);
    rekey(this.kernels);
    rekey(this.#choices);
    const script = this.scripts.get(to);
    if (script) script.text = text;
    const v = this.views.get(to);
    if (v) v.sent = {};
    this.#renamed.set(from, to);
    for (const [old, target] of this.#renamed) if (target === from) this.#renamed.set(old, to);
    if (this.current === from) this.current = to;
    // The server's session follows (its kernel's notebook path); best effort.
    this.kernels
      .get(to)
      ?.then((k) => k.server.renameSession(k.session.id, this.#sessionPath(to)))
      .catch((e) => log('rename session:', (e as Error).message));
    this.#schedule(to, 0);
  }

  /** A gone `.py` file whose new path never opened: its kernel stops. */
  async #dropOrphan(path: string): Promise<void> {
    if (!this.#orphans.delete(path)) return;
    this.views.delete(path);
    this.scripts.delete(path);
    this.#choices.delete(path);
    await this.shutdownKernel(path);
  }

  /** Where work for `path` goes now (it may have been renamed since it started). */
  #follow(path: string): string {
    return this.#renamed.get(path) ?? path;
  }

  // ------------------------------------------------------------ kernels

  #status(item: { text: string; spinner?: boolean; tooltip?: string; short?: string } | null): void {
    if (item === null) return this.plugin.status(STATUS_ID, null);
    // A click opens the kernel menu (Interrupt, Restart, Select kernel, Shut down: [[menus]] place = "status").
    this.plugin.status(STATUS_ID, { ...item, icon: '\uf02d', command: 'jupyter.select_kernel', menu: true, priority: KERNEL_PRIORITY });
  }

  #showKernel(at: string, spec: KernelSpec, state: KernelStatus): void {
    const path = this.#follow(at);
    if (this.current && this.current !== path) return;
    const where = this.#remote ? new URL(this.#remote.url).host : 'this computer';
    this.#status({
      text: `${spec.displayName}: ${state}`,
      short: spec.displayName,
      spinner: state === 'busy' || state === 'starting' || state === 'restarting',
      tooltip: kernelTooltip(spec.displayName, spec.name, state, where, basename(path)),
    });
  }

  /** The notebook's (or .py file's) kernel, started (and the server too) if needed. */
  kernel(path: string): Promise<NbKernel> {
    const have = this.kernels.get(path);
    if (have) return have;
    const nb = this.notebooks.get(path);
    if (!nb && !this.scripts.has(path)) return Promise.reject(new Error('not a notebook'));
    const k = (async () => {
      const server = await this.server();
      const spec = await this.#specFor(path, server);
      this.#showKernel(path, spec, 'starting');
      const session = await server.createSession(this.#sessionPath(path), spec.name);
      return this.#attach(path, server, session, spec);
    })();
    this.kernels.set(path, k);
    k.catch(() => {
      if (this.kernels.get(path) === k) this.kernels.delete(path);
      this.#status(null);
    });
    return k;
  }

  get #kernelDir(): string {
    return this.#options.kernelDir ?? defaultKernelDir();
  }

  /**
   * The kernel a file starts: the one chosen with Select kernel; else, on
   * the local server, the Python plugin's interpreter when the server runs
   * another Python (it changed since); else the notebook's kernelspec, the
   * server's default (a Python one for .py files).
   */
  async #specFor(path: string, server: ServerConnection): Promise<KernelSpec> {
    const choice = this.#choices.get(path);
    const local = !this.#remote;
    if (choice?.python && local) return this.#interpreterSpec(choice.python, choice.label ?? choice.python, false);
    const { default: def, specs } = await server.kernelSpecs();
    const nb = this.notebooks.get(path);
    const want = choice?.spec ?? nb?.kernelName();
    if (local && (!want || want === 'python3') && this.#localPython) {
      const py = await this.resolvePython();
      if (py.python !== this.#localPython) return this.#interpreterSpec(py.python, py.label, py.fromEnv);
    }
    if (specs.length === 0) throw new Error('the Jupyter server has no kernels: install one (pip install ipykernel)');
    const python = (s: KernelSpec) => s.language.toLowerCase() === 'python';
    const spec = specs.find((s) => s.name === want) ?? (nb ? undefined : (specs.find((s) => s.name === def && python(s)) ?? specs.find(python))) ?? specs.find((s) => s.name === def) ?? specs[0];
    if (want && spec.name !== want) this.plugin.message('warning', `Jupyter: no kernel "${want}" on the server; using ${spec.displayName}`);
    return spec;
  }

  /** A kernelspec on the local server that runs ipykernel with `python` (offering to install ipykernel). */
  async #interpreterSpec(python: string, label: string, fromEnv: boolean): Promise<KernelSpec> {
    await this.#ensureModules(python, ['ipykernel'], fromEnv || python === this.#active?.python);
    this.#wroteSpecs = true;
    const name = writeInterpreterSpec(this.#kernelDir, python, label);
    return { name, displayName: label, language: 'python' };
  }

  async #attach(path: string, server: ServerConnection, session: SessionInfo, spec: KernelSpec): Promise<NbKernel> {
    const conn = server.kernel(session.kernel.id, session.id);
    conn.onStatus((s) => {
      this.#showKernel(path, spec, s);
      if (s === 'dead') this.plugin.message('error', `Jupyter: the ${spec.displayName} kernel died`);
    });
    await conn.connect();
    // The kernel answers kernel_info once it's up.
    for (let i = 0; ; i++) {
      try {
        await conn.kernelInfo(i === 0 ? 10_000 : 20_000);
        break;
      } catch (e) {
        if (i >= 2) throw new Error(`the ${spec.displayName} kernel doesn't answer: ${(e as Error).message}`);
      }
    }
    this.#showKernel(path, spec, conn.status === 'busy' ? 'busy' : 'idle');
    return { server, session, conn, spec };
  }

  #sessionPath(path: string): string {
    const rel = relative(this.plugin.projectRoot, path);
    if (!this.#remote && rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split('\\').join('/');
    // jupyter_server gives a path's existing session (and kernel) to a new
    // one: files with one name in different folders need their own paths.
    const name = basename(path);
    const twin = [...this.kernels.keys()].some((other) => other !== path && basename(other) === name);
    return twin ? `${createHash('sha1').update(path).digest('hex').slice(0, 8)}-${name}` : name;
  }

  /** Run code cells (by index); the commands answer at once, outputs stream in. */
  async run(path: string, indices: number[]): Promise<void> {
    const nb = this.notebooks.get(path);
    const at = this.cells(path);
    if (!nb || !at) return;
    this.current = path;
    const v = this.#view(path);
    const todo = indices.map((i) => ({ cell: at.cells[i], key: at.keys[i] })).filter((x) => x.cell && x.cell.type === 'code' && x.cell.source.trim() !== '');
    if (todo.length === 0) return;
    for (const { key } of todo) v.runs.set(key, { state: 'queued' });
    this.#runBegan(path);
    let kernel: NbKernel;
    try {
      kernel = await this.kernel(path);
    } catch (e) {
      for (const { key } of todo) v.runs.delete(key);
      this.render(path);
      throw e;
    }
    const runs = todo.map(({ cell, key }) => {
      const out: CellOutputs = { outputs: [], executionCount: null };
      nb.outputs.set(key, out);
      this.#modified(path);
      return this.#execute(path, kernel, cell.source, key, out);
    });
    void Promise.allSettled(runs).then(() => this.#refreshVariables(path));
  }

  #refreshVariables(at: string): void {
    const path = this.#follow(at);
    if (this.#variablesVisible && this.current === path) this.plugin.refreshView(VARIABLES_VIEW);
  }

  /**
   * Run `code` on `kernel` as the cell `key` of `path`: its outputs go into
   * `out` as they come (redrawn), its state into the file's runs. `onIopub`
   * also sees each message (the Output panel), `onCount` the count.
   */
  #execute(path: string, kernel: NbKernel, code: string, key: string, out: CellOutputs, extra: ExecExtra = {}): Promise<void> {
    const v = this.#view(path);
    const collector = new OutputCollector(out.outputs);
    v.collectors.set(key, collector);
    const started = Date.now();
    const run: CellRun = { state: 'queued' };
    v.runs.set(key, run);
    return kernel.conn
      .execute(code, {
        onStart: () => {
          run.state = 'running';
          run.started = Date.now();
          this.#runBegan(path);
        },
        onCount: (n) => {
          out.executionCount = n;
          extra.onCount?.(n);
        },
        onIopub: (type, content) => {
          extra.onIopub?.(type, content);
          if (type === 'update_display_data') {
            for (const c of v.collectors.values()) c.update(content);
            return this.#outputsChanged(path);
          }
          if (collector.handle(type, content)) this.#outputsChanged(path);
        },
      })
      .then(
        (reply) => {
          if (reply.executionCount !== null) out.executionCount = reply.executionCount;
          if (v.runs.get(key) === run) v.runs.set(key, { state: reply.status, duration: Date.now() - (run.started ?? started) });
        },
        (e) => {
          if (v.runs.get(key) === run) v.runs.set(key, { state: 'aborted' });
          log('execute:', (e as Error).message);
          // Said once, by the run it died on (it may not have said it started).
          if (e instanceof KernelDied && e.running) {
            this.plugin.message('error', `Jupyter: ${e.message}`);
            extra.onDied?.(e.message);
          }
        },
      )
      .finally(() => {
        if (v.collectors.get(key) === collector) v.collectors.delete(key);
        this.#outputsChanged(path);
      });
  }

  #noKernel(path: string): void {
    this.plugin.message('info', `Jupyter: no kernel is running for this ${this.notebooks.has(path) ? 'notebook' : 'file'}`);
  }

  async interrupt(path: string, quiet = false): Promise<boolean> {
    // A kernel that is starting: interrupted once up; one that failed to start: none.
    const kernel = await this.kernels.get(path)?.catch(() => undefined);
    if (!kernel) {
      if (!quiet) this.#noKernel(path);
      return false;
    }
    await kernel.server.interrupt(kernel.session.kernel.id);
    return true;
  }

  async restart(path: string, runAll: boolean, quiet = false): Promise<boolean> {
    // A kernel that failed to start counts as none.
    const kernel = await this.kernels.get(path)?.catch(() => undefined);
    if (kernel) {
      const v = this.#view(path);
      for (const [key, run] of v.runs) if (run.state === 'queued' || run.state === 'running') v.runs.set(key, { state: 'aborted' });
      // A .py file on the default kernel picks up another interpreter (Python: Select interpreter) here.
      const next = this.scripts.has(path) && !this.#choices.has(path) ? await this.#specFor(path, kernel.server).catch(() => undefined) : undefined;
      if (next && next.name !== kernel.spec.name) {
        await this.#switchKernel(path, next);
      } else {
        kernel.conn.abandon('the kernel restarted');
        this.#showKernel(path, kernel.spec, 'restarting');
        await kernel.server.restart(kernel.session.kernel.id);
        if (!kernel.conn.connected) await kernel.conn.connect();
        await kernel.conn.kernelInfo(30_000).catch(() => {});
        this.#showKernel(path, kernel.spec, 'idle');
      }
      this.render(path);
    }
    if (runAll) {
      const at = this.cells(path);
      if (at) await this.run(path, at.cells.map((_, i) => i));
    } else if (!kernel && !quiet) this.#noKernel(path);
    return !!kernel;
  }

  /** Stop a file's kernel (its outputs stay). */
  async shutdownKernel(path: string, tell = false): Promise<boolean> {
    const k = this.kernels.get(path);
    if (!k) {
      if (tell) this.#noKernel(path);
      return false;
    }
    this.kernels.delete(path);
    await this.#endKernel(path, k);
    if (this.current === path) this.#status(null);
    if (tell) this.plugin.message('info', 'Jupyter: the kernel was shut down');
    return true;
  }

  clearOutputs(path: string): void {
    const script = this.scripts.get(path);
    const v = this.#view(path);
    if (script) {
      for (const key of [...script.outputs.keys()]) {
        const run = v.runs.get(key);
        if (run?.state === 'running' || run?.state === 'queued') continue;
        script.outputs.delete(key);
        script.anchors.delete(key);
        v.runs.delete(key);
        v.folded.delete(key);
      }
      script.graves = [];
      return this.render(path);
    }
    const nb = this.notebooks.get(path);
    if (!nb) return;
    for (const o of nb.outputs.values()) {
      o.outputs.length = 0;
      o.executionCount = null;
    }
    this.#modified(path);
    for (const [key, run] of v.runs) if (run.state !== 'running' && run.state !== 'queued') v.runs.delete(key);
    this.render(path);
  }

  /**
   * Choose a file's kernel: the server's kernelspecs and, on the local
   * server, the Python plugin's interpreters (VS Code's "Python
   * Environments"). A running kernel is replaced.
   */
  async selectKernel(path: string | undefined): Promise<KernelSpec | undefined> {
    const server = await this.server();
    const { specs } = await server.kernelSpecs();
    const nb = path ? this.notebooks.get(path) : undefined;
    const running = path ? await this.kernels.get(path)?.catch(() => undefined) : undefined;
    const choice = path ? this.#choices.get(path) : undefined;
    const now = running?.spec.name ?? choice?.spec ?? nb?.kernelName();
    const items: PickItem[] = specs.map((s) => ({ label: s.displayName, detail: `${s.name}${s.name === now ? ' (current)' : ''}`, value: `spec:${s.name}` }));
    if (!this.#remote) {
      for (const i of await this.#interpreters()) {
        const current = choice?.python === i.python ? ' (current)' : '';
        items.push({ label: i.label, detail: `Python environment · ${i.detail ?? i.python}${current}`, value: `py:${i.python}` });
      }
    }
    const pick = (await this.plugin.pick('Select kernel', items)) as string | null;
    if (!pick || !path || (!nb && !isScript(path) && !this.scripts.has(path))) return undefined;
    let spec: KernelSpec;
    if (pick.startsWith('py:')) {
      const python = pick.slice(3);
      const label = items.find((i) => i.value === pick)?.label ?? python;
      this.#choices.set(path, { python, label });
      spec = await this.#interpreterSpec(python, label, python === this.#active?.python);
      nb?.setKernelspec({ name: 'python3', display_name: label, language: 'python' });
    } else {
      spec = specs.find((s) => `spec:${s.name}` === pick)!;
      this.#choices.set(path, { spec: spec.name });
      nb?.setKernelspec({ name: spec.name, display_name: spec.displayName, language: spec.language });
    }
    if (nb) this.#modified(path);
    if (this.kernels.has(path)) await this.#switchKernel(path, spec);
    this.plugin.message('info', `Jupyter: ${spec.displayName}${nb ? ' (saved in the notebook with :w)' : ''}`);
    this.render(path);
    return spec;
  }

  /** The Python plugin's interpreters ([] without it). */
  async #interpreters(): Promise<Interpreter[]> {
    try {
      const r = await pythonEnv(this.plugin).list({});
      return (r?.interpreters ?? []).filter((i) => typeof i?.python === 'string');
    } catch (e) {
      if (!isServiceUnavailable(e)) log('python-env list:', (e as Error).message);
      return [];
    }
  }

  /** Give a running session another kernel. */
  async #switchKernel(path: string, spec: KernelSpec): Promise<void> {
    const old = await this.kernels.get(path)?.catch(() => undefined);
    this.kernels.delete(path);
    if (!old) return;
    old.conn.close();
    const next = (async () => {
      const session = await old.server.changeKernel(old.session.id, spec.name);
      return this.#attach(path, old.server, session, spec);
    })();
    this.kernels.set(path, next);
    next.catch(() => this.kernels.delete(path));
    await next;
  }

  // ------------------------------------------------------------ cells

  /** The notebook and cell a command is about: `args.cell` (a key) or the cursor's cell. */
  #target(ctx: CommandContext, args: any): { path: string; nb: Notebook; at: NonNullable<ReturnType<Jupyter['cells']>>; index: number; lines: string[] } {
    const path = this.#file(ctx);
    const nb = this.notebooks.get(path)!;
    const at = this.cells(path);
    if (!at) throw new Error('the notebook is still opening');
    let index = typeof args?.cell === 'string' ? at.keys.indexOf(args.cell) : -1;
    if (index < 0) index = cellAt(at.cells, ctx.cursor?.line ?? 0);
    return { path, nb, at, index, lines: at.text.split('\n') };
  }

  async runAt(ctx: CommandContext, args: any, then: 'stay' | 'next' | 'insert'): Promise<void> {
    // A cell added to type in: cell mode ends.
    if (then === 'insert') this.leaveCellMode();
    const t = this.#target(ctx, args);
    if (t.index < 0) {
      if (then !== 'stay') await this.insertCell(ctx, args, 'below');
      return;
    }
    const running = this.run(t.path, [t.index]);
    running.catch((e) => this.plugin.message('error', `Jupyter: ${(e as Error).message}`));
    if (then === 'stay') return;
    const next = then === 'next' ? t.at.cells[t.index + 1] : undefined;
    if (next) await this.plugin.openFile(t.path, next.start, 0);
    else await this.insertCell(ctx, { cell: t.at.keys[t.index], type: 'code' }, 'below');
  }

  async runRange(ctx: CommandContext, which: 'all' | 'above' | 'below', args?: any): Promise<void> {
    const path = this.#file(ctx);
    const at = this.cells(path);
    if (!at) return;
    // A box's menu names its cell: the cursor may be in another one.
    const named = typeof args?.cell === 'string' ? at.keys.indexOf(args.cell) : -1;
    const here = named >= 0 ? named : cellAt(at.cells, ctx.cursor?.line ?? 0);
    const all = at.cells.map((_, i) => i);
    const pick = which === 'all' ? all : which === 'above' ? all.filter((i) => i < Math.max(0, here)) : all.filter((i) => i >= Math.max(0, here));
    await this.run(path, pick);
  }

  /** Go to the next / previous cell; `strict`: always another cell (cell mode), else `[c` in a cell goes to its start first. */
  async goCell(ctx: CommandContext, args: any, dir: 1 | -1, strict = false): Promise<void> {
    const t = this.#target(ctx, args);
    const line = ctx.cursor?.line ?? 0;
    let i = t.index + dir;
    if (!strict && dir < 0 && t.index >= 0 && line > t.at.cells[t.index].start) i = t.index;
    if (dir > 0 && t.index < 0) i = 0;
    const cell = t.at.cells[i];
    if (cell) await this.plugin.openFile(t.path, cell.start, 0);
  }

  /** Apply edits against the version they were made for; on a stale version compute again once. */
  async #edit(path: string, make: () => { edits: TextEdit[]; version: number; cursor?: number } | undefined): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const plan = make();
      if (!plan) return;
      const r = await this.plugin.applyEdit(path, plan.version, plan.edits);
      if (r.applied) {
        if (plan.cursor !== undefined) await this.plugin.openFile(path, plan.cursor, 0);
        return;
      }
      if (r.reason !== 'stale') throw new Error(`can't edit the notebook (${r.reason})`);
      await new Promise((res) => setTimeout(res, 80));
    }
    throw new Error('the notebook changed meanwhile: try again');
  }

  copyCell(ctx: CommandContext, args: any): void {
    const { at, index } = this.#target(ctx, args);
    const cell = at.cells[index];
    if (cell) this.#copied = { type: cell.type, source: cell.source, key: at.keys[index] };
  }

  async pasteCell(ctx: CommandContext, args: any, where: 'above' | 'below'): Promise<void> {
    if (this.#copied) await this.insertCell(ctx, args, where, this.#copied);
  }

  /** A new cell: empty, or a copied one (a cut one comes back as itself). */
  async insertCell(ctx: CommandContext, args: any, where: 'above' | 'below', copied?: { type: CellType; source: string; key: string }): Promise<void> {
    const path = this.#file(ctx);
    const type: CellType = copied ? copied.type : args?.type === 'markdown' ? 'markdown' : args?.type === 'raw' ? 'raw' : 'code';
    await this.#edit(path, () => {
      const t = this.#target(ctx, args);
      const key = copied && !t.at.keys.includes(copied.key) ? copied.key : newKey(t.at.keys);
      const text = copied && copied.source !== '' ? t.nb.format.cellText(type, key, copied.source) : `${t.nb.format.marker(type, key)}\n`;
      const cell = t.at.cells[t.index];
      if (!cell) {
        if (t.at.cells.length === 0 && t.lines.every((l) => l.trim() === '')) {
          return { version: t.at.version, edits: [{ range: { start: { line: 0, col: 0 }, end: { line: t.lines.length - 1, col: charLength(t.lines[t.lines.length - 1]) } }, text }], cursor: 1 };
        }
        const first = t.at.cells[0];
        const line = first ? (first.marker >= 0 ? first.marker : first.start) : 0;
        return { version: t.at.version, edits: [{ range: { start: { line, col: 0 }, end: { line, col: 0 } }, text: `${text}\n` }], cursor: line + 1 };
      }
      if (where === 'below') {
        const end = { line: cell.end, col: charLength(t.lines[cell.end] ?? '') };
        return { version: t.at.version, edits: [{ range: { start: end, end }, text: `\n${text}` }], cursor: cell.end + 2 };
      }
      const line = cell.marker >= 0 ? cell.marker : cell.start;
      return { version: t.at.version, edits: [{ range: { start: { line, col: 0 }, end: { line, col: 0 } }, text: `${text}\n` }], cursor: line + 1 };
    });
  }

  async deleteCell(ctx: CommandContext, args: any): Promise<void> {
    const path = this.#file(ctx);
    await this.#edit(path, () => {
      const t = this.#target(ctx, args);
      const cell = t.at.cells[t.index];
      if (!cell) return undefined;
      const first = cell.marker >= 0 ? cell.marker : cell.start;
      const last = t.lines.length - 1;
      let range;
      if (cell.end < last) range = { start: { line: first, col: 0 }, end: { line: cell.end + 1, col: 0 } };
      else if (first > 0) range = { start: { line: first - 1, col: charLength(t.lines[first - 1]) }, end: { line: last, col: charLength(t.lines[last]) } };
      else range = { start: { line: 0, col: 0 }, end: { line: last, col: charLength(t.lines[last]) } };
      const next = t.at.cells[t.index + 1];
      const cursor = next ? next.start - (cell.end - first + 1) : Math.max(0, first - 1);
      return { version: t.at.version, edits: [{ range, text: '' }], cursor: Math.max(0, cursor) };
    });
  }

  /** A cell's text with a normalized marker (its key on it). */
  #cellText(t: { nb: Notebook; lines: string[] }, cell: BufferCell, key: string): string {
    const body = cell.start > cell.marker ? t.lines.slice(cell.start, cell.end + 1) : [''];
    return [t.nb.format.marker(cell.type, key), ...body].join('\n');
  }

  moveCell(ctx: CommandContext, args: any, dir: 1 | -1): Promise<void> {
    return this.#moveTo(ctx, args, (from) => from + dir);
  }

  /** A dropped cell: above the cell `args.before` names, else last. */
  moveCellTo(ctx: CommandContext, args: any): Promise<void> {
    return this.#moveTo(ctx, args, (from, keys) => {
      if (!args?.before) return keys.length - 1;
      const before = keys.indexOf(args.before.cell);
      // Deleted meanwhile: it stays.
      if (before < 0) return from;
      return before > from ? before - 1 : before;
    });
  }

  /** Move a cell to the index `where` gives, as one edit of the cells from there to it. */
  async #moveTo(ctx: CommandContext, args: any, where: (from: number, keys: readonly string[]) => number): Promise<void> {
    const path = this.#file(ctx);
    await this.#edit(path, () => {
      const t = this.#target(ctx, args);
      const { cells, keys } = t.at;
      const from = t.index;
      // A cell named by its key, gone meanwhile: not the one at the cursor.
      if (from < 0 || (typeof args?.cell === 'string' && keys[from] !== args.cell)) return undefined;
      const to = where(from, keys);
      if (to === from || to < 0 || to >= cells.length) return undefined;
      const [first, last] = from < to ? [from, to] : [to, from];
      const texts = cells.slice(first, last + 1).map((cell, i) => this.#cellText(t, cell, keys[first + i]));
      texts.splice(to - first, 0, ...texts.splice(from - first, 1));
      const start = cells[first].marker >= 0 ? cells[first].marker : cells[first].start;
      const end = cells[last].end;
      const range = { start: { line: start, col: 0 }, end: { line: end, col: charLength(t.lines[end] ?? '') } };
      const above = texts.slice(0, to - first).reduce((sum, text) => sum + text.split('\n').length, 0);
      // The cursor goes on the moved cell's first source line.
      return { version: t.at.version, edits: [{ range, text: texts.join('\n') }], cursor: start + above + 1 };
    });
  }

  async #setType(ctx: CommandContext, args: any, type: (now: CellType) => CellType): Promise<void> {
    const path = this.#file(ctx);
    await this.#edit(path, () => {
      const t = this.#target(ctx, args);
      const cell = t.at.cells[t.index];
      if (!cell) return undefined;
      const to = type(cell.type);
      if (to === cell.type) return undefined;
      const first = cell.marker >= 0 ? cell.marker : cell.start;
      const text = t.nb.format.cellText(to, t.at.keys[t.index], cell.source);
      const range = { start: { line: first, col: 0 }, end: { line: cell.end, col: charLength(t.lines[cell.end] ?? '') } };
      return { version: t.at.version, edits: [{ range, text }], cursor: first + 1 };
    });
  }

  toggleType(ctx: CommandContext, args: any): Promise<void> {
    return this.#setType(ctx, args, (now) => (now === 'code' ? 'markdown' : 'code'));
  }

  async changeType(ctx: CommandContext, args: any): Promise<void> {
    const to = (await this.plugin.pick('Cell type', [
      { label: 'Code', value: 'code' },
      { label: 'Markdown', value: 'markdown' },
      { label: 'Raw', value: 'raw' },
    ])) as CellType | null;
    if (to) await this.#setType(ctx, args, () => to);
  }

  foldOutput(ctx: CommandContext, args: any): void {
    const t = this.#target(ctx, args);
    const key = t.at.keys[t.index];
    if (key === undefined) return;
    const v = this.#view(t.path);
    if (v.folded.has(key)) v.folded.delete(key);
    else v.folded.add(key);
    this.render(t.path);
  }

  // ------------------------------------------------------------ .py files

  /** The .py file a command is about. */
  #script(ctx: CommandContext): string {
    if (!ctx.file || !isScript(ctx.file)) throw new Error('not in a Python file');
    this.current = ctx.file;
    return ctx.file;
  }

  /** The state of a .py file with runs (made on first use). */
  #scriptState(path: string): Script {
    let s = this.scripts.get(path);
    if (!s) {
      s = { outputs: new Map(), anchors: new Map(), seq: 0, queue: Promise.resolve(), graves: [] };
      this.scripts.set(path, s);
    }
    return s;
  }

  /** Our copy of an open file: asked for when this program started after the file opened. */
  async #document(path: string): Promise<{ text: string; version: number } | undefined> {
    const have = this.plugin.documents.get(path);
    if (have) return have;
    const doc = await this.plugin.document(path).catch(() => null);
    if (!doc) return undefined;
    if (!this.plugin.documents.get(path)) {
      this.plugin.documents.handle(Methods.DocumentDidOpen, { path, languageId: doc.languageId, version: doc.version, text: doc.text });
    }
    return this.plugin.documents.get(path);
  }

  /** Jupyter: Run cell (interactive): the `# %%` cell at the cursor. */
  runCellAt(ctx: CommandContext): Promise<void> {
    return this.runCellsAt(ctx, undefined, 'cell');
  }

  /**
   * Run the cell at `args.line` (a lens) or the cursor, the code cells
   * above it, it and those below, or all; `advance`: then the cursor goes
   * to the next code cell (a new cell at the end, as VS Code).
   */
  async runCellsAt(ctx: CommandContext, args: any, which: 'cell' | 'above' | 'below' | 'all', advance = false): Promise<void> {
    const path = this.#script(ctx);
    const doc = await this.#document(path);
    if (!doc) throw new Error('the file is not open');
    const lines = doc.text.split('\n');
    const cells = scriptCells(lines);
    const line = Number.isSafeInteger(args?.line) && args.line >= 0 ? args.line : (ctx.cursor?.line ?? 0);
    const index = scriptCellAt(cells, line);
    if (which === 'cell') {
      const cell = cells[index];
      if (!cell) return void this.plugin.message('info', 'Jupyter: no cell here (cells start with # %%)');
      if (cell.markdown) {
        if (!advance) return void this.plugin.message('info', 'Jupyter: a Markdown cell is not run');
      } else await this.runCell({ path, code: cellCode(lines, cell), startLine: cell.start, endLine: cell.end + 1 });
      if (advance) await this.#advance(path, doc.text, cells, index);
      return;
    }
    const todo = cellsFor(cells, index, which).filter((c) => cellCode(lines, c).trim() !== '');
    if (todo.length === 0) return void this.plugin.message('info', `Jupyter: no cells ${which === 'all' ? 'to run' : which}`);
    for (const c of todo) await this.runCell({ path, code: cellCode(lines, c), startLine: c.start, endLine: c.end + 1 });
  }

  /** The cursor to the code of the cell after `index`; at the last one, a new cell. */
  async #advance(path: string, text: string, cells: ReturnType<typeof scriptCells>, index: number): Promise<void> {
    const next = cells.slice(index + 1).find((c) => !c.markdown);
    if (next) return void (await this.plugin.openFile(path, next.marker + 1, 0));
    await this.#appendCell(path, text);
  }

  /** Add `# %%` (and a line for code) at the end of the file; the cursor goes there. */
  async #appendCell(path: string, text: string): Promise<void> {
    const lines = text.split('\n');
    const last = lines.length - 1;
    const insert = `${text.endsWith('\n') || text === '' ? '' : '\n'}${text === '' ? '' : '\n'}# %%\n`;
    const version = (await this.#document(path))?.version;
    const r = await this.plugin.applyEdit(path, version, [{ range: { start: { line: last, col: charLength(lines[last]) }, end: { line: last, col: charLength(lines[last]) } }, text: insert }]);
    if (!r.applied) throw new Error(`can't add a cell (${r.reason})`);
    const after = this.plugin.documents.get(path)?.text ?? text + insert;
    await this.plugin.openFile(path, after.split('\n').length - 1, 0);
  }

  /** Jupyter: Go to next / previous cell (.py): the cursor to that cell's code. */
  async goScriptCell(ctx: CommandContext, dir: 1 | -1): Promise<void> {
    const path = this.#script(ctx);
    const doc = await this.#document(path);
    if (!doc) throw new Error('the file is not open');
    const cells = scriptCells(doc.text.split('\n'));
    const line = ctx.cursor?.line ?? 0;
    const here = scriptCellAt(cells, line);
    const to = cells[here < 0 ? (dir > 0 ? 0 : -1) : here + dir];
    if (!to) return;
    await this.plugin.openFile(path, to.marker >= 0 ? to.marker + 1 : to.start, 0);
  }

  /** Jupyter: Insert cell below (.py): `# %%` after the cell at the cursor. */
  async insertScriptCell(ctx: CommandContext): Promise<void> {
    const path = this.#script(ctx);
    const doc = await this.#document(path);
    if (!doc) throw new Error('the file is not open');
    const lines = doc.text.split('\n');
    const cells = scriptCells(lines);
    const cell = cells[scriptCellAt(cells, ctx.cursor?.line ?? 0)];
    const at = cell ? cell.end + 1 : lines.length;
    if (at >= lines.length) return this.#appendCell(path, doc.text);
    const r = await this.plugin.applyEdit(path, doc.version, [{ range: { start: { line: at, col: 0 }, end: { line: at, col: 0 } }, text: '# %%\n\n\n' }]);
    if (!r.applied) throw new Error(`can't add a cell (${r.reason})`);
    await this.plugin.openFile(path, at + 1, 0);
  }

  /** `py_cells`: the file in front is a .py file with `# %%` cells. */
  #updatePyCells(): void {
    const path = this.#front;
    const text = path && isScript(path) ? this.plugin.documents.get(path)?.text : undefined;
    const on = text !== undefined && hasCells(text);
    if (on === this.#pyCells) return;
    this.#pyCells = on;
    this.plugin.setContext(PY_CELLS, on);
  }

  // ------------------------------------------------------------ conversion

  /** Jupyter: Export notebook as Python script: the open notebook (its buffer), else one picked. */
  async exportPython(ctx: CommandContext): Promise<void> {
    let from = ctx.file && ctx.file.toLowerCase().endsWith('.ipynb') ? ctx.file : undefined;
    from ??= await this.#pickFile('Export which notebook as a Python script?', (p) => p.toLowerCase().endsWith('.ipynb'));
    if (!from) return;
    const nb = this.model(from);
    const doc = this.plugin.documents.get(from);
    // Unsaved edits too: the buffer's cells when the notebook is open.
    const cells = nb && doc ? nb.format.parse(doc.text).map((c) => ({ type: c.type, source: c.source })) : notebookCells(await readFile(from, 'utf8'));
    if (nb && nb.languageId !== 'python') throw new Error(`${basename(from)} is a ${languageName(nb.languageId)} notebook: only Python notebooks become .py scripts`);
    const to = from.replace(/\.ipynb$/i, '.py');
    if (!(await this.#mayWrite(to))) return;
    await writeFile(to, notebookToScript(cells), 'utf8');
    await this.plugin.openFile(to);
  }

  /** Jupyter: Import Python script as notebook: the open .py file (its buffer), else one with cells picked. */
  async importPython(ctx: CommandContext): Promise<void> {
    let from = ctx.file && isScript(ctx.file) ? ctx.file : undefined;
    from ??= await this.#pickFile('Import which Python script as a notebook?', (p, text) => isScript(p) && hasCells(text()));
    if (!from) return;
    const text = this.plugin.documents.get(from)?.text ?? (await readFile(from, 'utf8'));
    const to = from.replace(/\.pyw?$/i, '.ipynb');
    if (!(await this.#mayWrite(to))) return;
    await writeFile(to, scriptToNotebook(text), 'utf8');
    await this.plugin.openFile(to);
  }

  /** Ask before replacing a file that exists. */
  async #mayWrite(path: string): Promise<boolean> {
    if (!existsSync(path)) return true;
    const choice = await this.plugin.pick(`${basename(path)} exists: replace it?`, [
      { label: `Replace ${basename(path)}`, value: 'replace' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    return choice === 'replace';
  }

  /** A project file chosen in a picker (folders like .git, node_modules, venvs skipped). */
  async #pickFile(title: string, wanted: (path: string, text: () => string) => boolean): Promise<string | undefined> {
    const root = this.plugin.projectRoot;
    const found: string[] = [];
    const skip = new Set(['node_modules', '__pycache__', 'venv', 'site-packages', 'dist', 'build', 'target']);
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 8 || found.length >= 500) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const at = join(dir, e.name);
        if (e.isDirectory()) {
          if (!e.name.startsWith('.') && !skip.has(e.name)) await walk(at, depth + 1);
        } else if (e.isFile() && wanted(at, () => this.plugin.documents.get(at)?.text ?? readHead(at))) found.push(at);
      }
    };
    await walk(root, 0);
    if (found.length === 0) {
      this.plugin.message('info', `Jupyter: no files to choose from in ${root}`);
      return undefined;
    }
    const picked = await this.plugin.pick(
      title,
      found.map((p) => ({ label: relative(root, p), value: p })),
    );
    return typeof picked === 'string' ? picked : undefined;
  }

  /** Jupyter: Run selection or line (interactive). */
  async runSelection(ctx: CommandContext): Promise<void> {
    const path = this.#script(ctx);
    const line = ctx.cursor?.line ?? 0;
    let code = ctx.selection ?? '';
    if (!code.trim()) {
      const doc = await this.#document(path);
      code = doc?.text.split('\n')[line] ?? '';
    }
    if (!code.trim()) return;
    await this.runCode({ path, code: dedent(code), line });
  }

  foldScriptOutput(ctx: CommandContext): void {
    const path = this.#script(ctx);
    const s = this.scripts.get(path);
    const doc = this.plugin.documents.get(path);
    if (!s || !doc) return;
    const lines = doc.text.split('\n');
    const cells = scriptCells(lines);
    const line = ctx.cursor?.line ?? 0;
    const i = scriptCellAt(cells, line);
    const placed = placeOutputs(s.anchors, lines).lines;
    // The cell's outputs, else the nearest line output above the cursor.
    let key = [...s.anchors.entries()].find(([k, a]) => a.kind === 'cell' && i >= 0 && a.line === cells[i].start && placed.has(k))?.[0];
    key ??= [...s.anchors.entries()].filter(([k, a]) => a.kind === 'line' && a.line <= line && placed.has(k)).sort((a, b) => b[1].line - a[1].line)[0]?.[0];
    if (!key) return;
    const v = this.#view(path);
    if (v.folded.has(key)) v.folded.delete(key);
    else v.folded.add(key);
    this.render(path);
  }

  /**
   * Run a cell of a .py file: answered once queued; the outputs show under
   * the cell as they come, replacing the cell's earlier ones.
   */
  runCell(p: { path: string; code: string; startLine: number; endLine?: number; title?: string }): Promise<{ queued: true }> {
    return this.#inOrder(p.path, async () => {
      const { path } = p;
      const s = this.#scriptState(path);
      this.current = path;
      const doc = await this.#document(path);
      let start = p.startLine;
      let kind: Anchor['kind'] = 'cell';
      if (doc) {
        // Anchored to the cell's first line in our copy of the text.
        const lines = doc.text.split('\n');
        lineInRange('startLine', start, lines);
        if (p.endLine !== undefined && p.endLine > lines.length) throw new PluginError(`\`endLine\`: past the file's end (${lines.length} lines)`, ErrorCodes.InvalidParams);
        s.text = doc.text;
        const cells = scriptCells(lines);
        const at = scriptCellAt(cells, start);
        // No cell there (blank lines before the first marker): under that line.
        if (at >= 0) start = cells[at].start;
        else kind = 'line';
        placeOutputs(s.anchors, lines);
      }
      // The same cell run before: its outputs are replaced.
      let key = [...s.anchors.entries()].find(([, a]) => a.kind === kind && a.line === start)?.[0];
      const old = key ? this.#view(path).runs.get(key) : undefined;
      if (!key || old?.state === 'running' || old?.state === 'queued') key = `c${++s.seq}`;
      s.anchors.set(key, { line: start, kind, seq: ++s.seq });
      const out: CellOutputs = { outputs: [], executionCount: null };
      s.outputs.set(key, out);
      this.#start(path, key, p.code, out);
      return { queued: true as const };
    });
  }

  /** Run `job` after the file's earlier calls were queued (they may wait for its text). */
  #inOrder<T>(path: string, job: () => Promise<T>): Promise<T> {
    const s = this.#scriptState(path);
    const run = s.queue.then(job);
    s.queue = run.catch(() => {});
    return run;
  }

  /**
   * Run code (a selection, a line, the file) in a .py file's kernel: its
   * outputs go to the Output panel channel "Jupyter: <file>", and also
   * under `line` when given.
   */
  runCode(p: { path: string; code: string; line?: number }): Promise<{ queued: true }> {
    return this.#inOrder(p.path, () => this.#runCode(p));
  }

  async #runCode(p: { path: string; code: string; line?: number }): Promise<{ queued: true }> {
    const { path } = p;
    const s = this.#scriptState(path);
    this.current = path;
    const channel = `Jupyter: ${basename(path)}`;
    let key = `r${++s.seq}`;
    const out: CellOutputs = { outputs: [], executionCount: null };
    const doc = typeof p.line === 'number' ? await this.#document(path) : undefined;
    if (typeof p.line === 'number' && doc) {
      lineInRange('line', p.line, doc.text.split('\n'));
      s.text = doc.text;
      // One output per line: a run on the same line replaces it.
      const same = [...s.anchors.entries()].find(([k, a]) => a.kind === 'line' && a.line === p.line && !['running', 'queued'].includes(this.#view(path).runs.get(k)?.state ?? ''));
      if (same) key = same[0];
      s.anchors.set(key, { line: p.line, kind: 'line', seq: ++s.seq });
      s.outputs.set(key, out);
    }
    this.plugin.output.show(channel, false);
    let count: number | null = null;
    this.#start(path, key, p.code, out, {
      onCount: (n) => {
        count = n;
        this.plugin.output.append(channel, channelInput(p.code, n), 'info');
      },
      onIopub: (type, content) => {
        const t = channelText(type, content, count);
        if (t && t.text) this.plugin.output.append(channel, t.text, t.kind);
      },
    });
    return { queued: true };
  }

  /** Start a run on the file's kernel (started first if needed); a kernel that can't start shows its error under the run. */
  #start(path: string, key: string, code: string, out: CellOutputs, extra: ExecExtra = {}): void {
    const v = this.#view(path);
    v.runs.set(key, { state: 'queued' });
    this.render(path);
    this.kernel(path).then(
      (kernel) => {
        void this.#execute(path, kernel, code, key, out, { ...extra, onDied: (msg) => out.outputs.push({ output_type: 'error', ename: 'Jupyter', evalue: msg, traceback: [`Jupyter: ${msg} while this ran`] }) }).then(() => {
          // A run shown nowhere (runCode without a line) keeps no state.
          if (!this.scripts.get(this.#follow(path))?.outputs.has(key) && v.runs.get(key)?.state !== 'running') v.runs.delete(key);
          this.#refreshVariables(path);
        });
      },
      (e) => {
        const msg = (e as Error).message;
        v.runs.set(key, { state: 'aborted' });
        out.outputs.push({ output_type: 'error', ename: 'Jupyter', evalue: msg, traceback: [`Jupyter: ${msg}`] });
        this.render(this.#follow(path));
        this.plugin.message('error', `Jupyter: ${msg}`);
      },
    );
  }

  /** Draw a .py file's outputs (the "outputs" set). */
  #renderScript(path: string): void {
    const s = this.scripts.get(path);
    const doc = this.plugin.documents.get(path);
    const v = this.#view(path);
    clearTimeout(v.timer);
    v.timer = undefined;
    if (!s || !doc) return;
    const lines = doc.text.split('\n');
    let { lines: placed, dropped } = placeOutputs(s.anchors, lines);
    const now = Date.now();
    for (const key of dropped) {
      const run = v.runs.get(key);
      if (run?.state === 'running' || run?.state === 'queued') continue;
      // Kept a while: an undo (or the cell pasted back) brings them back.
      const a = s.anchors.get(key);
      const out = s.outputs.get(key);
      if (a?.kind === 'cell' && a.text !== undefined && out) {
        s.graves.push({ key, text: a.text, line: Math.max(0, a.line), seq: a.seq, out, run, folded: v.folded.has(key), at: now });
      }
      s.anchors.delete(key);
      s.outputs.delete(key);
      v.runs.delete(key);
      v.folded.delete(key);
    }
    if (this.#raise(s, v, lines, now)) placed = placeOutputs(s.anchors, lines).lines;
    const used = new Set<string>();
    const entries = [...placed].flatMap(([key, line]) => {
      const out = s.outputs.get(key);
      return out ? [{ key, line, out, run: v.runs.get(key), folded: v.folded.has(key) }] : [];
    });
    const decorations = buildScriptOutputs({
      entries,
      ...this.#look,
      maxOutputLines: this.#maxLines,
      ...(this.#canHtml ? { html: (key: string, index: number, html: string) => this.#panel(path, key, index, html, used) } : {}),
    });
    for (const [id, panel] of this.panels) {
      if (panel.path === path && !used.has(id)) this.#closePanel(id);
    }
    this.#send(path, doc.version, 'outputs', decorations);
    const cells = scriptCells(lines);
    const failed = [...placed.keys()].flatMap((key) => {
      const a = s.anchors.get(key);
      const out = s.outputs.get(key);
      const cell = a?.kind === 'cell' ? cells.find((c) => c.start === a.line) : undefined;
      return cell && out && v.runs.get(key)?.state === 'error' ? [{ codeStart: cell.marker >= 0 ? cell.marker + 1 : cell.start, codeEnd: cell.end, outputs: out.outputs, executionCount: out.executionCount }] : [];
    });
    this.#publishErrors(path, doc.version, errorDiagnostics(failed, lines));
  }

  /**
   * Bring back the outputs of deleted cells whose text is there again near
   * where they were (undo, redo, a paste); forget old ones. True when some
   * came back.
   */
  #raise(s: Script, v: View, lines: string[], now: number): boolean {
    s.graves = s.graves.filter((g) => now - g.at < GRAVE_MS).slice(-MAX_GRAVES);
    if (s.graves.length === 0) return false;
    const owned = new Set([...s.anchors.values()].filter((a) => a.kind === 'cell').map((a) => a.line));
    let raised = false;
    for (const cell of scriptCells(lines)) {
      if (owned.has(cell.start)) continue;
      const text = cellKey(lines, cell);
      // The newest of the nearest.
      let best = -1;
      s.graves.forEach((g, i) => {
        const d = Math.abs(g.line - cell.start);
        if (g.text === text && d <= GRAVE_LINES && (best < 0 || d <= Math.abs(s.graves[best].line - cell.start))) best = i;
      });
      if (best < 0) continue;
      const [g] = s.graves.splice(best, 1);
      s.anchors.set(g.key, { line: cell.start, kind: 'cell', seq: g.seq, text });
      s.outputs.set(g.key, g.out);
      if (g.run) v.runs.set(g.key, g.run);
      if (g.folded) v.folded.add(g.key);
      owned.add(cell.start);
      raised = true;
    }
    return raised;
  }

  /** `status`: the file's kernel and what it's doing. */
  async scriptStatus(path: string): Promise<{ kernel: string | null; state: string; python?: string }> {
    const k = this.kernels.get(path);
    if (!k) return { kernel: null, state: 'none' };
    const kernel = await Promise.race([k, new Promise<undefined>((r) => setTimeout(() => r(undefined), 50))]).catch(() => undefined);
    if (!kernel) return { kernel: null, state: 'starting' };
    const choice = this.#choices.get(path);
    return { kernel: kernel.spec.displayName, state: kernel.conn.status, ...(choice?.python ? { python: choice.python } : {}) };
  }

  /** Service `jupyter-kernel`: kernels for `# %%` scripts, for other plugins. */
  async #kernelService(call: ServiceCallParams): Promise<unknown> {
    const p = (call.params ?? {}) as Record<string, any>;
    const path = p.path;
    if (typeof path !== 'string' || !isAbsolute(path)) throw new PluginError('`path`: the absolute path of a .py file', ErrorCodes.InvalidParams);
    if (path.toLowerCase().endsWith('.ipynb')) throw new PluginError('notebooks run their own cells: use the Jupyter commands in the notebook', ErrorCodes.InvalidParams);
    if (!isScript(path)) throw new PluginError('`path`: a .py file', ErrorCodes.InvalidParams);
    const code = () => {
      if (typeof p.code !== 'string') throw new PluginError('`code`: the code to run', ErrorCodes.InvalidParams);
      return p.code as string;
    };
    // 0-based line numbers; a missing optional one is fine.
    const line = (name: string, optional: boolean): number | undefined => {
      const v = p[name];
      if (v === undefined || v === null) {
        if (optional) return undefined;
      } else if (Number.isSafeInteger(v) && v >= 0) return v;
      throw new PluginError(`\`${name}\`: a line number (0-based)`, ErrorCodes.InvalidParams);
    };
    switch (call.method) {
      case 'runCell': {
        const startLine = line('startLine', false)!;
        const endLine = line('endLine', true);
        if (endLine !== undefined && endLine < startLine) throw new PluginError('`endLine`: before `startLine`', ErrorCodes.InvalidParams);
        return this.runCell({ path, code: code(), startLine, ...(endLine !== undefined ? { endLine } : {}), ...(typeof p.title === 'string' ? { title: p.title } : {}) });
      }
      case 'runCode': {
        const at = line('line', true);
        return this.runCode({ path, code: code(), ...(at !== undefined ? { line: at } : {}) });
      }
      case 'interrupt':
        return { interrupted: await this.interrupt(path, true) };
      case 'restart':
        return { restarted: await this.restart(path, false, true) };
      case 'clearOutputs':
        this.clearOutputs(path);
        return { cleared: true };
      case 'shutdown':
        return { shutdown: await this.shutdownKernel(path) };
      case 'selectKernel': {
        this.#scriptState(path);
        const spec = await this.selectKernel(path);
        return spec ? { kernel: spec.displayName } : null;
      }
      case 'status':
        return this.scriptStatus(path);
      default:
        throw new PluginError(`jupyter-kernel has no method ${call.method}`, ErrorCodes.MethodNotFound);
    }
  }

  // ------------------------------------------------------------ variables

  async #variables(): Promise<TreeItem[]> {
    const path = this.current;
    const k = path ? this.kernels.get(path) : undefined;
    if (!path || !k) return [{ id: 'none', label: 'No kernel running', detail: 'run a cell first', role: 'text_muted' }];
    const kernel = await k;
    if (kernel.spec.language && kernel.spec.language.toLowerCase() !== 'python') {
      return [{ id: 'none', label: `Variables need a Python kernel (this is ${kernel.spec.displayName})`, role: 'text_muted' }];
    }
    const r = await kernel.conn.execute(VARIABLES_HELPER, { silent: true, storeHistory: false, userExpressions: { vars: '_chad_vars()' }, stopOnError: false });
    const v = r.userExpressions?.vars;
    if (!v || v.status !== 'ok') return [{ id: 'error', label: `Couldn't list variables: ${v?.evalue ?? r.evalue ?? 'no answer'}`, role: 'danger' }];
    const b64 = String(v.data?.['text/plain'] ?? '').replace(/^['"]|['"]$/g, '');
    const rows = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as [string, string, string, string][];
    if (rows.length === 0) return [{ id: 'empty', label: 'No variables yet', role: 'text_muted' }];
    return rows.map(([name, type, repr, size]) => ({ id: name, label: name, detail: `${type}${size ? ` (${size})` : ''}  ${repr}`, tooltip: `${name}: ${type}\n${repr}` }));
  }
}

/** Each cell's ids (`<kind>:<cell>…`) are the same, in the same order, or all new or all gone: an update keeps the order. */
function sameOrder(before: string[], after: string[]): boolean {
  const group = (ids: string[]) => {
    const m = new Map<string, string[]>();
    for (const id of ids) {
      const cell = id.split(':')[1] ?? '';
      m.set(cell, [...(m.get(cell) ?? []), id]);
    }
    return m;
  };
  const a = group(before);
  const b = group(after);
  for (const [cell, ids] of b) {
    const old = a.get(cell);
    if (old && old.join('\n') !== ids.join('\n')) return false;
  }
  return true;
}

/** The first 256 KB of a file ('' when it can't be read): enough to see `# %%`. */
function readHead(path: string): string {
  try {
    return readFileSync(path, 'utf8').slice(0, 256 * 1024);
  } catch {
    return '';
  }
}

/** Fail unless `line` is a line of `lines`. */
function lineInRange(name: string, line: number, lines: string[]): void {
  if (line >= lines.length) throw new PluginError(`\`${name}\`: past the file's end (${lines.length} lines)`, ErrorCodes.InvalidParams);
}

/** A plain Python file (not a notebook). */
function isScript(path: string): boolean {
  return /\.pyw?$/i.test(path);
}

/** Take the common indentation off (a selection inside a block). */
function dedent(code: string): string {
  const lines = code.split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return cut ? lines.map((l) => l.slice(cut)).join('\n') : code;
}

function newKey(taken: string[]): string {
  const have = new Set(taken);
  for (;;) {
    const k = Math.random().toString(16).slice(2, 14);
    if (k.length >= 8 && !have.has(k)) return k;
  }
}

/** Install the plugin's handlers on `plugin`. */
export function installJupyter(plugin: Plugin, options: JupyterOptions = {}): Jupyter {
  return new Jupyter(plugin, options);
}
