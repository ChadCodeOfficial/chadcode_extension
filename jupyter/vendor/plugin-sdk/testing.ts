// A small test host for plugin authors: it plays Chad's side of the
// protocol against a plugin program (spawned, or in-process).

import { spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import type { ColorInformation, ColorPresentation, ColorPresentationsParams, DocumentColorsParams, PaletteParams } from './protocol.ts';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { Connection, PluginError } from './connection.ts';
import type { RequestOptions } from './connection.ts';
import { applyChange, applyEdits, offsetAt } from './documents.ts';
import type { Plugin } from './plugin.ts';
import { PanelHost, UI_KIT, panelsOfManifest } from './testing-panels.ts';
import { PERMISSION_DENIED, permissionAllows, permissionsOfManifest, requiredPermission, runScript } from './script.ts';
import type { Permissions } from './script.ts';
import type { PanelOpenParams } from './ui.ts';
import { CHROME_FEATURES, DECORATION_KINDS, EDIT_PROPOSAL_LIMITS, ErrorCodes, IMAGE_FORMATS, LINK_DEADLINE_MS, RENDER_DEADLINE_MS, TERMINAL_LINE_MAX, TERMINAL_LINKS_DEADLINE_MS, MAX_SECRET_BYTES, Methods, PROTOCOL_VERSION, SECRET_NAME, VIM_DEADLINE_MS, contextValueIsOn } from './protocol.ts';
import type { AccountEntry, AuthSession, GetSessionParams, CommandFinishedParams, LinkTarget, RegisterValue, RegistersAnswer, RegistersParams, RenderAnswer, RenderParams, TerminalLink } from './protocol.ts';
import type {
  FileDecoration,
  FilesDecorateParams,
  ContextValue,
  ActiveEditorParams,
  DidChangeSelectionParams,
  DidChangeVisibleRangesParams,
  FileChange,
  RevealParams,
  Selection,
  SelectionResult,
  SetSelectionParams,
  ApplyEditParams,
  Decoration,
  Diagnostic,
  Fix,
  HoverParams,
  HoverSection,
  HoverContents,
  InlineCompletionList,
  InlineCompletionParams,
  InlineCompletionContext,
  DidShowParams,
  Position,
  PublishDiagnosticsParams,
  WorkspaceEdit,
  WorkspaceEditResult,
  MarkModifiedParams,
  MarkModifiedResult,
  SecretsPromptParams,
  NotifyParams,
  ProgressBeginParams,
  UpdateDecorationsParams,
  VariablesSetParams,
  TerminalCreateParams,
  TerminalSendParams,
  SetDecorationsParams,
  ApplyEditResult,
  CommandContext,
  InitializeParams,
  InitializeResult,
  TextChange,
  TextEdit,
  ReadDocumentResult,
  WriteDocumentResult,
  TreeItem,
  ViewChildrenResult,
  CoverageLines,
  CoverageLoadParams,
  TestsDiscoverParams,
  TestsDiscoverResult,
  DebugBreakpoint,
  DebugBreakpointList,
  DebugBreakpointSession,
  DebugConfiguration,
  DebugConsoleParams,
  DebugCustomRequestParams,
  DebugResolveConfigurationParams,
  DebugSetBreakpointsParams,
  DebugSetBreakpointsResult,
  EditProposal,
  ProposeAnswer,
  ProposalResolvedParams,
} from './protocol.ts';

export interface RecordedMessage {
  method: string;
  params: any;
}

export type Answerer = (params: any) => unknown | Promise<unknown>;

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

interface HostDocument {
  version: number;
  text: string;
  languageId: string;
}

/** Requests a plugin sends to Chad, which the host answers by default. */
const PLUGIN_REQUESTS: string[] = [
  Methods.VfsStat,
  Methods.VfsReadDirectory,
  Methods.VfsReadFile,
  Methods.VfsWriteFile,
  Methods.VfsCreateDirectory,
  Methods.VfsRename,
  Methods.VfsDelete,
  Methods.StateGet,
  Methods.StateSet,
  Methods.CommandsExecute,
  Methods.UiNotify,
  Methods.UiInput,
  Methods.UiPickColor,
  Methods.UiOpenFile,
  Methods.PickerOpen,
  Methods.EditorOpen,
  Methods.EditorOpenText,
  Methods.EditorPeek,
  Methods.EditorSaveAll,
  Methods.EditorDocument,
  Methods.EditorApplyEdit,
  Methods.WorkspaceApplyEdit,
  Methods.EditorMarkModified,
  Methods.EditorSetSelection,
  Methods.EditorReveal,
  Methods.FilesWatch,
  Methods.FilesUnwatch,
  Methods.SecretsGet,
  Methods.AuthGetSession,
  Methods.AuthGetAccounts,
  Methods.AuthOfferKey,
  Methods.SecretsSet,
  Methods.SecretsDelete,
  Methods.SecretsPrompt,
  Methods.LanguageServerRequest,
  Methods.LanguageServerNotify,
  Methods.DebugStart,
  Methods.DebugCustomRequest,
  Methods.DebugBreakpoints,
  Methods.DebugSetBreakpoints,
  Methods.DebugConsole,
  Methods.SurfaceCreate,
  Methods.SurfaceMenu,
  Methods.ServiceRequest,
  Methods.ServiceList,
  Methods.TerminalCreate,
  Methods.TerminalSend,
  Methods.TerminalShow,
  Methods.TerminalClose,
  Methods.TerminalList,
  Methods.EditsPropose,
  Methods.PanelOpen,
  Methods.EditorRegisters,
  Methods.ScmStatus,
  Methods.ScmDiff,
  Methods.ScmLog,
  Methods.AgentStart,
  Methods.AgentOpen,
  Methods.ClipboardRead,
  Methods.TaskRun,
  Methods.WorkspaceRequestTrust,
];

/** A request Chad refuses in a restricted folder (`-32013`), as Chad's table does; `undefined`: allowed. */
export function restrictedRefusal(method: string, params: any, projectRoot: string): { what: string; sentence: string } | undefined {
  const inside = (p: string) => {
    const abs = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : `${projectRoot}/${p}`;
    return abs === projectRoot || abs.startsWith(`${projectRoot}/`) || abs.startsWith(`${projectRoot}\\`);
  };
  switch (method) {
    case Methods.TaskRun:
      return { what: 'tasks', sentence: "Tasks don't run in a restricted folder." };
    case Methods.DebugStart:
      return { what: 'debugging', sentence: "Debugging doesn't run in a restricted folder." };
    case 'tests/run':
      return { what: 'tests', sentence: "Tests don't run in a restricted folder." };
    case Methods.TerminalCreate: {
      const program = Array.isArray(params?.command) ? params.command[0] : undefined;
      const cwd = typeof params?.cwd === 'string' ? params.cwd : '';
      const byPath = typeof program === 'string' && /[\\/]/.test(program) && inside(program.startsWith('/') ? program : `${cwd ? `${cwd}/` : ''}${program}`);
      const env = (params?.env ?? {}) as Record<string, string>;
      const onPath = Object.entries(env).some(([k, v]) => k.toUpperCase().endsWith('PATH') && String(v).split(/[:;]/).some((d) => d !== '' && inside(d)));
      return byPath || onPath ? { what: 'terminal', sentence: "A program from this folder doesn't run in a restricted folder." } : undefined;
    }
    case Methods.SettingsSet:
      return params?.scope === 'project' ? { what: 'settings', sentence: "Project settings aren't written in a restricted folder." } : undefined;
    default:
      return undefined;
  }
}

export type { HostPanel } from './testing-panels.ts';

/** A terminal the plugin opened (`terminal/create`), as the test host keeps it: nothing runs. */
export interface HostTerminal {
  params: TerminalCreateParams;
  /** Every `terminal/send`, in order. */
  sent: TerminalSendParams[];
}

/** A decoration set as Chad holds it after `decorations/set` and `decorations/update`. */
export interface HostDecorationSet {
  version?: number;
  decorations: Decoration[];
}

/** A pretend provider for `TestHost.provideService`: `(method, params)` → its answer (throw to fail). */
export type ServiceAnswerer = (method: string, params: any) => unknown | Promise<unknown>;

/**
 * Chad's side of the conversation. Create it with `TestHost.spawn(...)`
 * (a real program) or `TestHost.inProcess(plugin)` (a `Plugin` object on
 * in-memory streams), then `initialize()`, drive it, and `shutdown()`.
 */
export class TestHost extends PanelHost {
  readonly connection: Connection;
  /** Plugin to host requests are answered by these (override with `answer`). */
  // (Chad's own requests: `request`, or the helpers below.)
  readonly #answers = new Map<string, Answerer>();
  readonly #notifications: RecordedMessage[] = [];
  readonly #requests: RecordedMessage[] = [];
  /** Everything the program sent, in order (`request`: a request). */
  readonly #received: (RecordedMessage & { request: boolean })[] = [];
  readonly #sent: RecordedMessage[] = [];
  readonly #refusals: { method: string; code: number }[] = [];
  #permissions: Permissions | undefined;
  #vfs = new Map<string, Uint8Array>();
  readonly #waiters = new Set<() => void>();
  readonly #documents = new Map<string, HostDocument>();
  readonly #services = new Map<string, ServiceAnswerer>();
  readonly #exited: Promise<number | null>;
  readonly #close: () => void;
  readonly #kill: () => void;
  #stderr = '';
  #projectRoot: string;

  /**
   * The project's folder is trusted (`initialize`'s `project.trusted`).
   * Set it to false before `initialize` to test a restricted folder: the
   * host then refuses `task/run`, `debug/start`, `tests/run`, a project
   * `terminal/create` and project `settings/set` with `-32013`, as Chad
   * does. `grantTrust()` trusts it while the program runs.
   */
  trusted = true;
  /** The user's answer to `workspace/requestTrust` (default: stays restricted). */
  onTrustRequest: (reason: string) => boolean | Promise<boolean> = () => false;
  /** When the plugin applies an edit, send it back as `document/didChange`, as Chad does. Default true. */
  echoEdits = true;
  /** Accounts the user signed in to and allowed the plugin (`auth/*` answer from it; `signIn`, `signOut`). */
  readonly accounts: AuthSession[] = [];
  /** The plugin's secrets (`secrets/*` read and write it). Fill it to pretend some are saved. */
  readonly secrets = new Map<string, string>();
  /** What the user types when the plugin calls `secrets/prompt`: a string, or null to cancel (the default). */
  onSecretPrompt: (params: SecretsPromptParams) => string | null | Promise<string | null> = () => null;
  /**
   * Files that aren't open, as text (absolute path → content): what
   * `workspace/applyEdit` changes, creates, renames and deletes when they
   * aren't open documents. Fill it to pretend files exist.
   */
  readonly files = new Map<string, string>();
  /** The user's answer when a `workspace/applyEdit` touches files that aren't open (Chad asks): true applies (the default). */
  onWorkspaceEditQuestion: (edit: WorkspaceEdit) => boolean | Promise<boolean> = () => true;
  /** The user's answer to a `ui/notify`: an action's title (its answer is sent), or null to dismiss (the default). */
  onNotify: (params: NotifyParams) => string | null | Promise<string | null> = () => null;
  readonly #progress = new Map<string, ProgressBeginParams>();
  readonly #contexts = new Map<string, ContextValue>();
  readonly #variables = new Map<string, string>();
  readonly #terminals = new Map<string, HostTerminal>();
  #breakpoints: DebugBreakpoint[] = [];
  readonly #debugConsole: DebugConsoleParams[] = [];
  /** The adapter's answer to `debug/customRequest` (throw for its error). Default: there's no debug session. */
  onDebugRequest: (params: DebugCustomRequestParams) => unknown | Promise<unknown> = () => {
    throw new PluginError('no debug session', ErrorCodes.CommandFailed);
  };
  readonly #modified = new Set<string>();
  /** `files/watch` ids → patterns. */
  readonly #watches = new Map<string, string[]>();
  /** The file editor in front (`activeEditor`), for `editor/setSelection` and `editor/reveal`. */
  #activePath: string | undefined;
  /** What `editor/setSelection` set last, and what `editor/reveal` showed. */
  #selections: Selection[] | undefined;
  readonly #revealed: RevealParams[] = [];
  readonly #decorationSets = new Map<string, HostDecorationSet>();
  readonly #diagnosticSets = new Map<string, Diagnostic[]>();
  /** `files/decorate` sets → path → mark, as Chad keeps them. */
  readonly #fileDecorations = new Map<string, Map<string, FileDecoration>>();
  readonly #coverage = new Map<string, CoverageLines>();
  readonly #coverageLoads: CoverageLoadParams[] = [];
  /** The plugin's live edit proposals, oldest first (as Chad shows them). */
  readonly #proposals: EditProposal[] = [];

  private constructor(
    connection: Connection,
    exited: Promise<number | null>,
    close: () => void,
    kill: () => void,
    projectRoot: string,
  ) {
    super();
    this.connection = connection;
    this.#exited = exited;
    this.#close = close;
    this.#kill = kill;
    this.#projectRoot = projectRoot;
    connection.onAnyNotification((method, params) => {
      this.#track(method, params);
      this.#notifications.push({ method, params });
      this.#received.push({ method, params, request: false });
      for (const wake of [...this.#waiters]) wake();
    });
    for (const method of PLUGIN_REQUESTS) this.#serve(method);
  }

  /** Start a plugin program as Chad would (stdin/stdout pipes, stderr collected). */
  static spawn(command: string, args: string[] = [], options: SpawnOptions = {}): TestHost {
    const cwd = options.cwd ?? process.cwd();
    const child: ChildProcess = spawn(command, args, {
      cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise<number | null>((resolve) => {
      child.on('exit', (code) => resolve(code));
      child.on('error', () => resolve(null));
    });
    const host = new TestHost(
      new Connection(child.stdout!, child.stdin!, { onError: () => {} }),
      exited,
      () => child.stdin!.end(),
      () => child.kill('SIGKILL'),
      cwd,
    );
    child.stderr!.on('data', (d: Buffer) => (host.#stderr += d.toString('utf8')));
    return host;
  }

  /** Run a `Plugin` (created with `listen: false`, or not yet listening) on in-memory streams. */
  static inProcess(plugin: Plugin, options: { projectRoot?: string } = {}): TestHost {
    const toPlugin = new PassThrough();
    const fromPlugin = new PassThrough();
    let finish!: (code: number | null) => void;
    const exited = new Promise<number | null>((resolve) => (finish = resolve));
    plugin.exit = (code) => finish(code);
    plugin.listen(toPlugin, fromPlugin);
    return new TestHost(
      new Connection(fromPlugin, toPlugin, { onError: () => {} }),
      exited,
      () => toPlugin.end(),
      () => finish(null),
      options.projectRoot ?? process.cwd(),
    );
  }

  /** What the program wrote to stderr (spawned programs only). */
  get stderr(): string {
    return this.#stderr;
  }

  /** Resolves with the exit code once the program exits (null: killed or failed to start). */
  get exited(): Promise<number | null> {
    return this.#exited;
  }

  // ------------------------------------------------------- Chad to plugin

  /** Send `initialize` with sensible defaults (all Phase 1 host capabilities on). */
  async initialize(params: Partial<InitializeParams> = {}): Promise<InitializeResult> {
    this.#projectRoot = params.projectRoot ?? this.#projectRoot;
    const full: InitializeParams = {
      protocolVersion: PROTOCOL_VERSION,
      chadVersion: '0.8.46',
      pluginDir: process.cwd(),
      projectRoot: this.#projectRoot,
      settings: {},
      project: { root: params.projectRoot ?? this.#projectRoot, trusted: this.trusted },
      ...this.panelParams(),
      ...params,
      capabilities: {
        uiKit: UI_KIT,
        workspaceTrust: { version: 1 },
        accounts: { version: 1, providers: [{ id: 'github', label: 'GitHub', kind: 'oauth' }] },
        cancelRequest: true,
        documentFilter: true,
        documentChanges: true,
        applyEdit: true,
        decorations: [...DECORATION_KINDS],
        chromeFeatures: [...CHROME_FEATURES],
        imageFormats: [...IMAGE_FORMATS],
        diagnostics: true,
        services: true,
        theme: true,
        surfacePlaces: ['tab', 'block', 'panel'],
        secrets: true,
        markModified: true,
        decorationUpdates: true,
        notify: true,
        progress: true,
        testParse: true,
        testDiscovery: true,
        coverage: true,
        debug: true,
        tasks: true,
        problemMatchers: ['$gcc', '$tsc', '$tsc-watch', '$eslint-stylish', '$python', '$pytest', '$rustc'],
        workspaceEdit: true,
        hoverSections: true,
        inlineCompletion: true,
        diagnosticFixes: true,
        fileWatch: true,
        fileDecorations: true,
        editorSelection: true,
        contextValues: true,
        keymapWhen: true,
        menus: ['editor', 'explorer', 'tab', 'editor_title', 'view_title', 'view_item', 'status', 'inline', 'scm_title', 'scm_file', 'scm_commit'],
        dynamicMenus: true,
        settingsSet: true,
        statusFeatures: ['priority', 'align', 'short', 'menu', 'markdownTooltip'],
        diagnosticsRead: true,
        clipboard: true,
        openExternal: true,
        insertSnippet: true,
        locale: true,
        editProposals: { version: 1 },
        inlineCompletionRanges: 'anywhere',
        inlineContext: { version: 1 },
        vimExtensions: true,
        registers: true,
        keyLayers: true,
        renderers: true,
        terminalLinks: true,
        terminalEvents: true,
        terminalProfiles: true,
        fileNesting: true,
        templates: true,
        agentBlocks: true,
        agentStart: true,
        scm: true,
        ...params.capabilities,
      },
    };
    const answer = await this.request<InitializeResult>(Methods.Initialize, full, { timeoutMs: 10_000 });
    this.panelsReady(answer);
    return answer;
  }

  /** Send `command/execute`. `context` fields you leave out are null. */
  execute(command: string, args?: unknown, context: Partial<CommandContext> = {}, options?: RequestOptions): Promise<unknown> {
    const full: CommandContext = {
      projectRoot: this.#projectRoot,
      file: null,
      cursor: null,
      languageId: null,
      word: null,
      selection: null,
      surface: null,
      ...context,
    };
    return this.request(Methods.CommandExecute, { command, ...(args !== undefined ? { args } : {}), context: full }, options);
  }

  /** Send a notification to the plugin (`document/didOpen`, `settings/didChange`, ...). */
  notify(method: string, params?: unknown): void {
    this.#sent.push({ method, params });
    this.connection.notify(method, params);
  }

  /** Send a request to the plugin. */
  request<T = unknown>(method: string, params?: unknown, options: RequestOptions = { timeoutMs: 10_000 }): Promise<T> {
    return this.connection.request<T>(method, params, options);
  }

  /** Open a document as Chad does for a `document_changes` program: version 1, with its text. */
  /** Ask a text provider for a file's text, as Chad does when the file opens (`document/read`). */
  readDocument(path: string, provider: string): Promise<ReadDocumentResult> {
    return this.request(Methods.DocumentRead, { path, provider });
  }

  /** Ask a text provider for the file content of `text`, as Chad does on `:w` (`document/write`). */
  writeDocument(params: { path: string; provider: string; text: string; languageId?: string; version?: number; source?: string }): Promise<WriteDocumentResult> {
    const { path, provider, text, languageId = 'text', version = 1, source = path } = params;
    return this.request(Methods.DocumentWrite, { path, source, provider, text, languageId, version });
  }

  /** A tree view's rows under `parent`, as Chad asks when it's shown (`view/children`). */
  async viewChildren(view: string, parent?: string): Promise<TreeItem[]> {
    return (await this.viewAnswer(view, parent)).items;
  }

  /** The whole `view/children` answer: the rows and, for an empty top level, its `welcome`. */
  viewAnswer(view: string, parent?: string): Promise<ViewChildrenResult> {
    return this.request<ViewChildrenResult>(Methods.ViewChildren, { view, ...(parent !== undefined ? { parent } : {}) });
  }

  /** Ask a `[test_runners.discovery] program = true` runner's tests, as Chad does (`tests/discover`; no `files`: the whole project). */
  discoverTests(params: { runner: string; files?: string[]; root?: string; reason?: TestsDiscoverParams['reason'] }): Promise<TestsDiscoverResult> {
    const full: TestsDiscoverParams = { runner: params.runner, root: params.root ?? this.#projectRoot, reason: params.reason ?? (params.files ? 'open' : 'project'), ...(params.files ? { files: params.files } : {}) };
    return this.request<TestsDiscoverResult>(Methods.TestsDiscover, full);
  }

  /** The user ticks (or clears) a row's checkbox, as Chad says it (`view/didCheck`). */
  checkViewItem(view: string, item: string, checked: boolean): void {
    this.notify(Methods.ViewDidCheck, { view, item, checked });
  }

  openDocument(path: string, text: string, languageId = 'text'): number {
    this.#documents.set(path, { version: 1, text, languageId });
    this.notify(Methods.DocumentDidOpen, { path, languageId, version: 1, text });
    return 1;
  }

  /** Edit the host's copy and send `document/didChange`; returns the new version. */
  changeDocument(path: string, changes: TextChange[]): number {
    const doc = this.#documents.get(path);
    if (!doc) throw new Error(`document not open: ${path}`);
    for (const c of changes) doc.text = applyChange(doc.text, c);
    doc.version++;
    this.notify(Methods.DocumentDidChange, { path, languageId: doc.languageId, version: doc.version, changes });
    return doc.version;
  }

  saveDocument(path: string): void {
    const doc = this.#documents.get(path);
    if (!doc) throw new Error(`document not open: ${path}`);
    this.#modified.delete(path);
    this.notify(Methods.DocumentDidSave, { path, languageId: doc.languageId, version: doc.version });
  }

  closeDocument(path: string): void {
    this.#documents.delete(path);
    this.#modified.delete(path);
    this.notify(Methods.DocumentDidClose, { path });
  }

  /** The host's copy of an open document (what Chad's buffer would hold). */
  document(path: string): HostDocument | undefined {
    const doc = this.#documents.get(path);
    return doc && { ...doc };
  }

  /** Tell the plugin which file editor is in front (`editor/didChangeActive`); `{}`: none of its documents. */
  activeEditor(params: ActiveEditorParams = {}): void {
    this.#activePath = params.path;
    this.notify(Methods.EditorDidChangeActive, params);
  }

  /** Files the plugin watches changed (`files/didChange`); `'overflow'`: too many to list. */
  filesChanged(changes: FileChange[] | 'overflow'): void {
    this.notify(Methods.FilesDidChange, changes === 'overflow' ? { changes: [], overflow: true } : { changes });
  }

  /** The selections in the file editor in front changed (`editor/didChangeSelection`); also makes `path` the file in front. */
  selectionChanged(params: DidChangeSelectionParams): void {
    this.#activePath = params.path;
    this.notify(Methods.EditorDidChangeSelection, params);
  }

  /** The lines shown changed (`editor/didChangeVisibleRanges`). */
  visibleRangesChanged(params: DidChangeVisibleRangesParams): void {
    this.notify(Methods.EditorDidChangeVisibleRanges, params);
  }

  /** `window/didOpen`, for `scope = "app"` programs. */
  windowOpen(window: number, root: string): void {
    this.notify(Methods.WindowDidOpen, { window, root });
  }

  /** `window/didClose`, for `scope = "app"` programs. */
  windowClose(window: number): void {
    this.notify(Methods.WindowDidClose, { window });
  }

  // ------------------------------------------------------- plugin to Chad

  /** Whether a context key the plugin set with `context/set` is on (its own id, without the plugin prefix): a value that isn't null, false, 0 or "". */
  context(key: string): boolean {
    return contextValueIsOn(this.#contexts.get(key));
  }

  /** The value the plugin gave a context key (`context/set`); undefined when it never did, null once turned off. */
  contextValue(key: string): ContextValue | undefined {
    return this.#contexts.get(key);
  }

  /** The plugin's progress `token` as shown now (begin merged with its reports), or undefined once ended. */
  progress(token: string): ProgressBeginParams | undefined {
    return this.#progress.get(token);
  }

  /** Press Cancel on the plugin's progress `token`, as the user would (`ui/progress/cancel`). */
  cancelProgress(token: string): void {
    this.notify(Methods.UiProgressCancel, { token });
  }

  /** A variable the plugin set with `variables/set` (its own name, without the plugin prefix). */
  variable(name: string): string | undefined {
    return this.#variables.get(name);
  }

  /** The plugin's open terminal `key` (`terminal/create`) and what it sent it; nothing really runs. */
  terminal(key: string): HostTerminal | undefined {
    return this.#terminals.get(key);
  }

  /** End the plugin's terminal `key` as Chad would: its program exited with `code`, or (`closed`) the user closed it. */
  endTerminal(key: string, end: { code?: number; closed?: boolean } = {}): void {
    if (!this.#terminals.delete(key)) return;
    this.notify(Methods.TerminalExited, { key, ...(end.code !== undefined ? { code: end.code } : {}), ...(end.closed ? { closed: true } : {}) });
  }

  /** The breakpoints as Chad keeps them after the plugin's `debug/setBreakpoints` (fill it with `setBreakpoints` to pretend the user set some). */
  breakpoints(): DebugBreakpoint[] {
    return this.#breakpoints.map((b) => {
      const copy: DebugBreakpoint = { ...b };
      if (b.sessions) copy.sessions = b.sessions.map((s) => ({ ...s }));
      return copy;
    });
  }

  /**
   * Pretend one debug session's adapter answered for the breakpoint at `path`
   * (as stored: absolute) and 0-based `line`, as Chad reports it: each
   * session's answer in `sessions`, and the combined `verified` (any session
   * bound it), `actualLine` (the first session that bound it) and `message`
   * (the first session's, when none bound it). A later answer of the same
   * session replaces its own. `notify`: send `debug/breakpointsChanged` too.
   * Returns false when there's no such breakpoint.
   */
  breakpointStatus(path: string, line: number, status: DebugBreakpointSession, notify = false): boolean {
    const b = this.#breakpoints.find((x) => x.path === path && x.line === line);
    if (!b) return false;
    const sessions = (b.sessions ?? []).filter((s) => s.session !== status.session);
    sessions.push({ ...status });
    sessions.sort((a, z) => a.session - z.session);
    b.sessions = sessions;
    combineBreakpoint(b);
    if (notify) this.notify(Methods.DebugBreakpointsChanged, this.#breakpointList());
    return true;
  }

  /** Pretend debug session `session` ended: its answers go, as in Chad. `notify`: send `debug/breakpointsChanged` too. */
  debugSessionEnded(session: number, notify = false): void {
    for (const b of this.#breakpoints) {
      if (!b.sessions) continue;
      b.sessions = b.sessions.filter((s) => s.session !== session);
      combineBreakpoint(b);
    }
    if (notify) this.notify(Methods.DebugBreakpointsChanged, this.#breakpointList());
  }

  /** Set the breakpoints, as the user would; `notify`: send `debug/breakpointsChanged` too. */
  setBreakpoints(breakpoints: DebugBreakpoint[], notify = false): void {
    this.#breakpoints = breakpoints.map((b) => ({ enabled: true, ...b }));
    if (notify) this.notify(Methods.DebugBreakpointsChanged, this.#breakpointList());
  }

  /** What the plugin wrote into the debug console (`debug/console`), oldest first. */
  debugConsole(): DebugConsoleParams[] {
    return [...this.#debugConsole];
  }

  /** Ask the plugin to fill in a configuration, as Chad does before launching a `resolve = true` adapter's. */
  resolveDebugConfiguration(adapter: string, configuration: DebugConfiguration, file?: string): Promise<DebugConfiguration | null> {
    const params: DebugResolveConfigurationParams = { adapter, configuration, root: this.#projectRoot, ...(file !== undefined ? { file } : {}) };
    return this.request(Methods.DebugResolveConfiguration, params);
  }

  #breakpointList(): DebugBreakpointList {
    return { breakpoints: this.breakpoints(), functionBreakpoints: [] };
  }

  #setBreakpoints(params: DebugSetBreakpointsParams): DebugSetBreakpointsResult {
    const failed: { path: string; line: number; error: string }[] = [];
    const abs = (p: string) => (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : `${this.#projectRoot.replace(/\/$/, '')}/${p}`);
    let removed = 0;
    for (const r of params?.remove ?? []) {
      if (typeof r?.path !== 'string' || r.path.trim() === '') { failed.push({ path: String(r?.path ?? ''), line: r?.line ?? 0, error: 'no path' }); continue; }
      const before = this.#breakpoints.length;
      this.#breakpoints = this.#breakpoints.filter((b) => !(b.path === abs(r.path) && (b.line === r.line || b.actualLine === r.line)));
      if (this.#breakpoints.length !== before) removed++;
    }
    let added = 0;
    for (const a of params?.add ?? []) {
      if (typeof a?.path !== 'string' || a.path.trim() === '') { failed.push({ path: String(a?.path ?? ''), line: a?.line ?? 0, error: 'no path' }); continue; }
      const path = abs(a.path);
      this.#breakpoints = this.#breakpoints.filter((b) => !(b.path === path && b.line === a.line));
      const b: DebugBreakpoint = { path, line: a.line, enabled: a.enabled ?? true };
      if (a.condition) b.condition = a.condition;
      if (a.hitCondition) b.hitCondition = a.hitCondition;
      if (a.logMessage) b.logMessage = a.logMessage;
      this.#breakpoints.push(b);
      added++;
    }
    return { added, removed, ...(failed.length ? { failed } : {}) };
  }

  /** The line coverage the plugin published for `path` (`coverage/publish`), as shown; undefined: none or cleared. */
  coverage(path: string): CoverageLines | undefined {
    return this.#coverage.get(path);
  }

  /** The named registers (`editor/registers`), as the plugin left them. */
  readonly registers = new Map<string, RegisterValue>();

  #registersRequest(params: RegistersParams): RegistersAnswer {
    const named = (n: string, set: boolean) => /^[a-z]$/.test(n) || (set && /^[A-Z]$/.test(n));
    const bad = (params?.get ?? []).find((n) => !named(n, false)) ?? Object.keys(params?.set ?? {}).find((n) => !named(n, true));
    if (bad !== undefined) {
      throw new PluginError(`register ${JSON.stringify(bad)}: only the named registers a-z (A-Z to append); the clipboard is env/clipboardRead and env/clipboardWrite`, ErrorCodes.InvalidParams);
    }
    for (const [name, value] of Object.entries(params?.set ?? {})) {
      const lower = name.toLowerCase();
      const old = this.registers.get(lower);
      if (name !== lower && old) {
        const sep = old.kind === 'line' || value.kind === 'line' ? '\n' : '';
        this.registers.set(lower, { text: old.text + sep + value.text, kind: old.kind });
      } else {
        this.registers.set(lower, { ...value });
      }
    }
    const names = params?.get ?? 'abcdefghijklmnopqrstuvwxyz'.split('');
    const registers: Record<string, RegisterValue> = {};
    for (const n of names) {
      const v = this.registers.get(n);
      if (v) registers[n] = v;
    }
    return { registers };
  }

  /**
   * Ask a Vim request (`provide/motion`, `provide/operator`, `provide/textObject`) as Chad does: an answer
   * later than 100 ms rejects (Chad would have cancelled it). Resolves to the answer, `null` included.
   */
  async vim<T>(method: string, params: unknown): Promise<T | null> {
    const started = performance.now();
    const answer = await this.request<T | null>(method, params, { timeoutMs: 5_000 });
    const took = performance.now() - started;
    if (took > VIM_DEADLINE_MS) throw new Error(`${method} took ${Math.round(took)} ms: Chad cancels after ${VIM_DEADLINE_MS} ms`);
    return answer;
  }

  /** The plugin's edit proposals shown now (`edits/propose`, minus withdrawn and resolved ones), oldest first. */
  proposals(): EditProposal[] {
    return [...this.#proposals];
  }

  /** The user accepts proposal `id`: `edits/didResolve` `accepted` (version + 1); false when there's none. */
  acceptProposal(id: string): boolean {
    return this.#resolve(id, { outcome: 'accepted' });
  }

  /** The user rejects proposal `id`: `edits/didResolve` `rejected`. */
  rejectProposal(id: string): boolean {
    return this.#resolve(id, { outcome: 'rejected' });
  }

  /** The user types elsewhere: `typing` proposals expire (`typedOver`); `document` ones stay. */
  typeElsewhere(): void {
    for (const p of this.#proposals.filter((p) => p.lifetime === 'typing')) this.#resolve(p.id, { outcome: 'expired', reason: 'typedOver' });
  }

  #resolve(id: string, how: Pick<ProposalResolvedParams, 'outcome' | 'reason'>): boolean {
    const i = this.#proposals.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [p] = this.#proposals.splice(i, 1);
    const version = how.outcome === 'accepted' ? { version: p!.version + 1 } : {};
    this.notify(Methods.EditsDidResolve, { id, path: p!.path, ...how, ...version } satisfies ProposalResolvedParams);
    return true;
  }

  #propose(p: EditProposal): ProposeAnswer {
    const invalid = (message: string): ProposeAnswer => ({ shown: false, reason: 'invalid', message: `edits/propose: ${message}` });
    if (typeof p?.id !== 'string' || p.id === '' || typeof p.path !== 'string' || typeof p.version !== 'number' || !Array.isArray(p.edits)) return invalid('needs id, path, version and edits');
    const L = EDIT_PROPOSAL_LIMITS;
    if (p.edits.length === 0 || p.edits.length > L.edits) return invalid(`edits: 1 to ${L.edits}, got ${p.edits.length}`);
    const total = p.edits.reduce((n, e) => n + Buffer.byteLength(e.text ?? ''), 0);
    if (p.edits.some((e) => Buffer.byteLength(e.text ?? '') > L.editText) || total > L.proposalText) return invalid('over the size caps');
    const key = (q: { line: number; col: number }) => q.line * 1e9 + q.col;
    const spans = p.edits.map((e) => [key(e.range.start), key(e.range.end)] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (spans.some(([a, b]) => b < a)) return invalid('a range ends before it starts');
    const same = (a: readonly [number, number], b: readonly [number, number]) => a[0] === a[1] && a[0] === b[0] && a[1] === b[1];
    if (spans.some((s, i) => i > 0 && (spans[i - 1]![1] > s[0] || same(spans[i - 1]!, s)))) return invalid('edits overlap');
    const i = this.#proposals.findIndex((q) => q.id === p.id);
    if (i >= 0) this.#proposals[i] = p;
    else this.#proposals.push(p);
    return { shown: true };
  }

  /** The reports the plugin asked Chad to read (`coverage/load`), oldest first. */
  coverageLoads(): CoverageLoadParams[] {
    return [...this.#coverageLoads];
  }

  /** The plugin's `files/watch`es now (id → patterns). */
  watches(): Map<string, string[]> {
    return new Map(this.#watches);
  }

  /** The selections the plugin set last (`editor/setSelection`), if any. */
  selections(): Selection[] | undefined {
    return this.#selections && [...this.#selections];
  }

  /** Every `editor/reveal` the plugin made, in order. */
  revealed(): RevealParams[] {
    return [...this.#revealed];
  }

  /** Whether the plugin marked `path` modified (`editor/markModified`) since it was last saved. */
  isModified(path: string): boolean {
    return this.#modified.has(path);
  }

  /** The plugin's file marks (`files/decorate`) in set `set`, path → mark, as Chad keeps them (merged, replaced, cleared). Relative paths are kept as sent. */
  fileDecorations(set: string): Map<string, FileDecoration> {
    return new Map(this.#fileDecorations.get(set) ?? []);
  }

  /** The plugin's diagnostics set `set` (default `default`) on `path`, as last published. */
  diagnostics(path: string, set = 'default'): Diagnostic[] {
    return [...(this.#diagnosticSets.get(`${path}\u0000${set}`) ?? [])];
  }

  /** Ask `provide/render` as Chad does (dark theme, 640 px unless given); the answer or null (Chad 0.8.84). */
  render(params: Partial<RenderParams> & { renderer: string; source: string }): Promise<RenderAnswer | null> {
    const full: RenderParams = { kind: 'fence', lang: '', theme: 'dark', width: 640, ...params };
    return this.request(Methods.ProvideRender, full, { timeoutMs: RENDER_DEADLINE_MS });
  }

  /** Ask `provide/link` as Chad does for a click on `url` in `path`'s folder (Chad 0.8.84). */
  link(renderer: string, url: string, path = '/'): Promise<LinkTarget | null> {
    const scheme = url.split(':', 1)[0] ?? '';
    return this.request(Methods.ProvideLink, { renderer, url, scheme, path }, { timeoutMs: LINK_DEADLINE_MS });
  }

  /** Ask `provide/terminalLinks` as Chad does (the line cut at 4,000 characters); the links or null (Chad 0.8.84). */
  terminalLinks(provider: string, line: string, cwd?: string): Promise<TerminalLink[] | null> {
    const cut = [...line].slice(0, TERMINAL_LINE_MAX).join('');
    return this.request(Methods.ProvideTerminalLinks, { provider, line: cut, ...(cwd ? { cwd } : {}) }, { timeoutMs: TERMINAL_LINKS_DEADLINE_MS });
  }

  /** Ask the plugin `colors/document` (its `[[colors]]`), within Chad's 5 s (Chad 0.8.86). */
  documentColors(params: DocumentColorsParams): Promise<ColorInformation[] | null> {
    return this.request(Methods.ColorsDocument, params, { timeoutMs: 5_000 });
  }

  /** Ask the plugin `colors/presentations`, within Chad's 2 s. */
  colorPresentations(params: ColorPresentationsParams): Promise<ColorPresentation[] | null> {
    return this.request(Methods.ColorsPresentations, params, { timeoutMs: 2_000 });
  }

  /** Ask the plugin `colors/palette` for a dynamic `[[palettes]]` id, within Chad's 500 ms. */
  palette(params: PaletteParams): Promise<string[] | null> {
    return this.request(Methods.ColorsPalette, params, { timeoutMs: 500 });
  }

  #termSeq = 0;

  /** A command ran in terminal `terminal`, as shell integration reports it: `terminal/commandStarted` then `terminal/commandFinished` (Chad 0.8.84). */
  commandRan(cmd: string, exit: number, options: { terminal?: number; cwd?: string; durationMs?: number } = {}): void {
    const base = { terminal: options.terminal ?? 1, cmd, ...(options.cwd ? { cwd: options.cwd } : {}), dropped: 0 };
    this.notify(Methods.TerminalCommandStarted, { seq: ++this.#termSeq, ...base });
    const done: CommandFinishedParams = { seq: ++this.#termSeq, ...base, exit, ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}) };
    this.notify(Methods.TerminalCommandFinished, done);
  }

  /**
   * Ask for a hover as Chad does. Without `hover`: a section of the plugin's own (`[process] hover_provide`),
   * answered as a `HoverSection` or null. With `hover`: a rewrite of a server's hover (`[process] hover`).
   */
  hover(path: string, cursor: Position, options: { languageId?: string; version?: number; hover?: { contents: HoverContents } } = {}): Promise<HoverSection | HoverContents | null> {
    const params: HoverParams = {
      path,
      languageId: options.languageId ?? this.#documents.get(path)?.languageId ?? 'text',
      cursor,
      version: options.version ?? this.#documents.get(path)?.version ?? 0,
      ...(options.hover ? { hover: options.hover, positionEncoding: 'utf-16' as const } : {}),
    };
    return this.request(Methods.DocumentHover, params, { timeoutMs: 3_000 });
  }

  /**
   * Ask for inline completions at `position` as Chad does when typing pauses (`invoked`: as when the user asks).
   * Sends the document's text unless `synced` (a program that follows the document has this version). Resolves to
   * the answer's items (empty for null).
   */
  async inlineCompletion(
    path: string,
    position: Position,
    options: { languageId?: string; version?: number; invoked?: boolean; synced?: boolean; text?: string } & Omit<InlineCompletionContext, 'triggerKind'> = {},
  ): Promise<InlineCompletionList['items']> {
    const doc = this.#documents.get(path);
    const params: InlineCompletionParams = {
      path,
      languageId: options.languageId ?? doc?.languageId ?? 'text',
      version: options.version ?? doc?.version ?? 0,
      position,
      context: {
        triggerKind: options.invoked ? 'invoked' : 'automatic',
        ...(options.trigger ? { trigger: options.trigger } : {}),
        ...(options.diagnostics ? { diagnostics: options.diagnostics } : {}),
        ...(options.recentEdits ? { recentEdits: options.recentEdits } : {}),
        ...(options.recentFiles ? { recentFiles: options.recentFiles } : {}),
      },
      ...(options.synced ? {} : { text: options.text ?? doc?.text ?? '' }),
    };
    const r = await this.request<InlineCompletionList | InlineCompletionList['items'] | null>(Methods.DocumentInlineCompletion, params, { timeoutMs: 5_000 });
    return r === null ? [] : Array.isArray(r) ? r : r.items;
  }

  /** An inline item shows, as Chad says it with `[program] inline.feedback` (`edits/didShow`). */
  suggestionShown(params: DidShowParams): void {
    this.notify(Methods.EditsDidShow, params);
  }

  /**
   * Pick a diagnostic's fix as the user would: its edits of `path` and its workspace edit applied to this host's
   * documents and files (all or nothing, as `workspace/applyEdit`), then its command run. Returns the edit's result.
   */
  async applyFix(path: string, fix: Fix): Promise<WorkspaceEditResult> {
    const changes = [...(fix.workspaceEdit?.changes ?? [])];
    if (fix.edits?.length) {
      const edits: TextEdit[] = fix.edits.map((e) => ({ range: e.range, text: e.text ?? (e as { newText?: string }).newText ?? '' }));
      const own = changes.find((c) => c.path === path);
      if (own) own.edits = [...own.edits, ...edits];
      else changes.unshift({ path, edits });
    }
    let result: WorkspaceEditResult = { applied: true };
    if (changes.length || fix.workspaceEdit?.files?.length) {
      result = await this.#applyWorkspaceEdit({ label: fix.workspaceEdit?.label || fix.title, changes, files: fix.workspaceEdit?.files });
    }
    if (result.applied && fix.command) await this.execute(fix.command.id, fix.command.args, { file: path });
    return result;
  }

  /** The plugin's decoration set `set` on `path`, with every `decorations/update` applied, as Chad would draw it. */
  decorations(path: string, set: string): HostDecorationSet | undefined {
    const s = this.#decorationSets.get(`${path}\u0000${set}`);
    return s && { ...(s.version !== undefined ? { version: s.version } : {}), decorations: [...s.decorations] };
  }

  /**
   * Answer the plugin's `service/request`s for `service` as its provider
   * would. Services nobody provides answer `-32010` (service unavailable),
   * as Chad does without the provider.
   */
  provideService(service: string, answer: ServiceAnswerer): void {
    this.#services.set(service, answer);
  }

  /** Answer a request the plugin sends (return the result; throw to answer with an error). */
  answer(method: string, handler: Answerer): void {
    if (!PLUGIN_REQUESTS.includes(method) && !this.#answers.has(method)) this.#serve(method);
    this.#answers.set(method, handler);
  }

  /** Notifications the plugin sent so far, oldest first (optionally only `method`). */
  notifications(method?: string): RecordedMessage[] {
    return this.#notifications.filter((m) => method === undefined || m.method === method);
  }

  /** Requests the plugin sent so far. */
  requests(method?: string): RecordedMessage[] {
    return this.#requests.filter((m) => method === undefined || m.method === method);
  }

  /** Forget the recorded notifications and requests (so `waitFor` only sees new ones). */
  clear(): void {
    this.#notifications.length = 0;
    this.#requests.length = 0;
    this.#received.length = 0;
    this.#sent.length = 0;
    this.#refusals.length = 0;
  }

  /** The project folder (`initialize`'s `projectRoot`). */
  get projectRoot(): string {
    return this.#projectRoot;
  }

  /** Everything the program sent, oldest first (`request`: it was a request). */
  received(): (RecordedMessage & { request: boolean })[] {
    return [...this.#received];
  }

  /** Notifications this host sent the program, oldest first. */
  sent(method?: string): RecordedMessage[] {
    return this.#sent.filter((m) => method === undefined || m.method === method);
  }

  /** The program's requests answered with an error (a refused permission is -32012), oldest first. */
  refusals(): { method: string; code: number }[] {
    return [...this.#refusals];
  }

  /** Check permissions as Chad does from now on (until then, and by default, every request is allowed). */
  setPermissions(permissions: Permissions): void {
    this.#permissions = { checked: permissions.checked, listed: [...permissions.listed], schemes: [...(permissions.schemes ?? [])] };
  }

  /**
   * {@link setPermissions} from the plugin's `plugin.toml` (`[plugin] permissions`, `min_chad`, `clipboard = "read"`),
   * and {@link declarePanels} from its `[[panels]]`.
   */
  async useManifest(path: string): Promise<void> {
    const { readFileSync } = await import('node:fs');
    const toml = readFileSync(path, 'utf8');
    this.setPermissions(permissionsOfManifest(toml));
    this.declarePanels(panelsOfManifest(toml));
  }

  /**
   * Run a test script (the format of `chad plugin test --script`; see `script.ts`) against the program, initialized
   * already. Resolves with the number of steps; rejects with a `ScriptFailure` naming the step, what was expected
   * and what came.
   */
  runScript(text: string): Promise<number> {
    return runScript(this, text);
  }

  /**
   * Resolve with the params of the first recorded or future notification
   * `method` that satisfies `predicate`. Rejects after `timeoutMs` (default 5000).
   */
  waitFor<T = any>(method: string, predicate?: (params: T) => boolean, timeoutMs = 5000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const check = (): boolean => {
        const hit = this.#notifications.find((m) => m.method === method && (!predicate || predicate(m.params)));
        if (!hit) return false;
        cleanup();
        resolve(hit.params as T);
        return true;
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out after ${timeoutMs} ms waiting for ${method}`));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.#waiters.delete(check);
      };
      if (!check()) this.#waiters.add(check);
    });
  }

  /**
   * `shutdown`, `exit`, close stdin; kill the program after 2 s. Resolves with the exit code. Rejects when a panel's
   * last update had problems no test asked about (`panelProblems`).
   */
  async shutdown(): Promise<number | null> {
    const unread = this.unreadProblems();
    try {
      await this.request(Methods.Shutdown, null, { timeoutMs: 2000 });
    } catch {
      // the program may already be gone
    }
    this.notify(Methods.Exit, null);
    this.#close();
    const timer = setTimeout(() => this.#kill(), 2000);
    try {
      const code = await this.#exited;
      if (unread) throw new Error(unread);
      return code;
    } finally {
      clearTimeout(timer);
    }
  }

  // --------------------------------------------------------------- internals

  #track(method: string, params: any): void {
    if (method.startsWith('panel/')) {
      this.panelMessage(method, params);
    } else if (method === Methods.EditsWithdraw) {
      const gone = (p: EditProposal) => params?.all === true || (Array.isArray(params?.ids) && params.ids.includes(p.id)) || (typeof params?.group === 'string' && p.group === params.group);
      for (let i = this.#proposals.length - 1; i >= 0; i--) if (gone(this.#proposals[i]!)) this.#proposals.splice(i, 1);
    } else if (method === Methods.CoveragePublish) {
      if (typeof params?.path === 'string') {
        if (params.lines) this.#coverage.set(params.path, params.lines);
        else this.#coverage.delete(params.path);
      }
    } else if (method === Methods.CoverageLoad) {
      if (typeof params?.file === 'string') this.#coverageLoads.push({ ...params });
    } else if (method === Methods.ContextSet) {
      if (typeof params?.key === 'string') this.#contexts.set(params.key, params.value ?? null);
    } else if (method === Methods.UiProgressBegin) {
      if (typeof params?.token === 'string') this.#progress.set(params.token, { ...params });
    } else if (method === Methods.UiProgressReport) {
      const p = this.#progress.get(params?.token);
      if (p) {
        if (params.message !== undefined) p.message = params.message;
        if (params.percent !== undefined) p.percent = Math.max(0, Math.min(100, params.percent));
      }
    } else if (method === Methods.UiProgressEnd) {
      this.#progress.delete(params?.token);
    } else if (method === Methods.VariablesSet) {
      for (const [name, value] of Object.entries((params as VariablesSetParams)?.variables ?? {})) {
        if (typeof value === 'string') this.#variables.set(name, value);
        else if (value === null) this.#variables.delete(name);
      }
    } else if (method === Methods.DiagnosticsPublish) {
      const p = params as PublishDiagnosticsParams;
      const key = `${p.path}\u0000${p.set || 'default'}`;
      if (p.diagnostics?.length) this.#diagnosticSets.set(key, [...p.diagnostics]);
      else this.#diagnosticSets.delete(key);
    } else if (method === Methods.FilesDecorate) {
      const p = params as FilesDecorateParams;
      const marks = p.replace ? new Map<string, FileDecoration>() : new Map(this.#fileDecorations.get(p.set) ?? []);
      for (const d of p.decorations ?? []) {
        const removal = !d.badge && d.role === undefined && !d.tooltip && !d.propagate && !d.strike && !d.faded;
        if (removal) marks.delete(d.path);
        else marks.set(d.path, { ...d, ...(d.badge !== undefined ? { badge: [...d.badge].slice(0, 2).join('') } : {}) });
      }
      if (marks.size) this.#fileDecorations.set(p.set, marks);
      else this.#fileDecorations.delete(p.set);
    } else if (method === Methods.DecorationsSet) {
      const p = params as SetDecorationsParams;
      this.#decorationSets.set(`${p.path}\u0000${p.set}`, { ...(p.version !== undefined ? { version: p.version } : {}), decorations: [...(p.decorations ?? [])] });
    } else if (method === Methods.DecorationsUpdate) {
      const p = params as UpdateDecorationsParams;
      const key = `${p.path}\u0000${p.set}`;
      const s = this.#decorationSets.get(key) ?? { decorations: [] };
      const gone = new Set(p.remove ?? []);
      const items = s.decorations.filter((d) => d.id === undefined || !gone.has(d.id));
      for (const d of p.decorations ?? []) {
        const at = d.id === undefined ? -1 : items.findIndex((x) => x.id === d.id);
        if (at >= 0) items[at] = d;
        else items.push(d);
      }
      this.#decorationSets.set(key, { ...(p.version !== undefined ? { version: p.version } : s.version !== undefined ? { version: s.version } : {}), decorations: items });
    }
  }

  #secretName(name: unknown): string {
    if (typeof name !== 'string' || !SECRET_NAME.test(name)) {
      throw new PluginError(`bad secret name ${JSON.stringify(name)}: 1-64 of A-Z a-z 0-9 _ . -`, ErrorCodes.InvalidParams);
    }
    return name;
  }

  #secretValue(value: unknown): string {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES) {
      throw new PluginError(`a secret is a string of at most ${MAX_SECRET_BYTES} bytes`, ErrorCodes.InvalidParams);
    }
    return value;
  }

  /** `editor/setSelection` / `editor/reveal` on a file that isn't the one in front. */
  #notActive(path: string | undefined): SelectionResult | undefined {
    if (this.#activePath === undefined || (path !== undefined && path !== this.#activePath)) return { applied: false, reason: 'notActive' };
    return undefined;
  }

  #setSelection(params: SetSelectionParams): SelectionResult {
    if (!Array.isArray(params?.selections) || params.selections.length === 0) {
      throw new PluginError('editor/setSelection: `selections` is empty', ErrorCodes.InvalidParams);
    }
    const refused = this.#notActive(params.path);
    if (refused) return refused;
    const version = this.#documents.get(this.#activePath!)?.version;
    if (params.version !== undefined && version !== undefined && params.version !== version) return { applied: false, version, reason: 'stale' };
    this.#selections = params.selections.map((s) => ({ anchor: { ...s.anchor }, active: { ...s.active } }));
    return { applied: true, version };
  }

  #markModified(params: MarkModifiedParams): MarkModifiedResult {
    const doc = this.#documents.get(params?.path);
    if (!doc) return { applied: false, reason: 'notOpen' };
    if (params.version !== undefined && params.version !== doc.version) return { applied: false, reason: 'stale' };
    this.#modified.add(params.path);
    return { applied: true };
  }

  async #promptSecret(params: SecretsPromptParams): Promise<{ value: string } | null> {
    const name = this.#secretName(params?.name);
    const value = await this.onSecretPrompt(params);
    if (value === null) return null;
    if (params.save !== false) this.secrets.set(name, this.#secretValue(value));
    return { value };
  }

  async #notify(params: NotifyParams): Promise<unknown> {
    if (typeof params?.text !== 'string' || params.text.trim() === '') throw new PluginError('invalid params: `text` is empty', ErrorCodes.InvalidParams);
    if ((params.actions?.length ?? 0) > 8) throw new PluginError('invalid params: more than 8 actions', ErrorCodes.InvalidParams);
    const title = await this.onNotify(params);
    if (title === null) return null;
    const action = params.actions?.find((a) => a.title === title);
    return action ? (action.value ?? action.title) : null;
  }

  #serve(method: string): void {
    this.connection.onRequest(method, async (params) => {
      this.#requests.push({ method, params });
      this.#received.push({ method, params, request: true });
      for (const wake of [...this.#waiters]) wake();
      try {
        const need = requiredPermission(method, params);
        if (need !== undefined && this.#permissions !== undefined && !permissionAllows(this.#permissions, need)) {
          throw new PluginError(`${method} needs the ${JSON.stringify(need)} permission: add it to [plugin] permissions in plugin.toml`, PERMISSION_DENIED, { permission: need });
        }
        const refusal = this.trusted ? undefined : restrictedRefusal(method, params, this.#projectRoot);
        if (refusal) throw new PluginError(refusal.sentence, ErrorCodes.Restricted, { reason: 'restricted', what: refusal.what });
        const custom = this.#answers.get(method);
        if (custom) return await custom(params);
        return await this.#defaultAnswer(method, params);
      } catch (e) {
        this.#refusals.push({ method, code: e instanceof PluginError ? e.code : typeof (e as { code?: unknown })?.code === 'number' ? (e as { code: number }).code : ErrorCodes.CommandFailed });
        throw e;
      }
    });
  }

  /**
   * The user signed in to `label` on `provider` with `scopes` and allowed
   * the plugin: `auth/getSession` answers it (the smallest covering one)
   * and the program hears `auth/didChangeSessions`. Returns the session id.
   * The `[[accounts]]` ceiling isn't checked here (Chad and `chad plugin
   * check` do).
   */
  signIn(provider: string, label: string, scopes: string[], accessToken: string): string {
    const id = `fake-session-${this.accounts.length + 1}`;
    this.accounts.push({ id, provider, account: { id: `${provider}:${label}`, label }, scopes: [...scopes], accessToken, tokenType: 'bearer' });
    this.notify(Methods.AuthDidChangeSessions, { provider, added: [id], removed: [], changed: [] });
    return id;
  }

  /** The user signed out of `label` (or removed the plugin's access): `removed`. */
  signOut(provider: string, label: string): void {
    const gone = this.accounts.filter((s) => s.provider === provider && s.account.label === label);
    for (const s of gone) this.accounts.splice(this.accounts.indexOf(s), 1);
    if (gone.length > 0) this.notify(Methods.AuthDidChangeSessions, { provider, added: [], removed: gone.map((s) => s.id), changed: [] });
  }

  #getSession(p: GetSessionParams): AuthSession | null {
    const want = p?.scopes ?? [];
    const found = this.accounts
      .filter((s) => s.provider === p?.provider && (p.account === undefined || p.account === s.account.id) && want.every((w) => s.scopes.includes(w)))
      .sort((a, b) => a.scopes.length - b.scopes.length)[0];
    if (found && p.mode !== 'new') return found;
    if ((p?.mode ?? 'silent') === 'silent') return null;
    throw new PluginError(`no ${p.provider} account in the test host covers it (TestHost.signIn) [reason: needsSignIn]`, ErrorCodes.Accounts, { reason: 'needsSignIn' });
  }

  /** `auth/offerKey`: the user saves it (a session of the provider, as in Chad); `handle` it to test "keep it". */
  #offerKey(p: { provider?: string; key?: string; label?: string }): { accepted: boolean } {
    const key = (p?.key ?? '').trim();
    if (!p?.provider || key === '') throw new PluginError('auth/offerKey: a provider and a key', ErrorCodes.InvalidParams);
    this.signIn(p.provider, p.label ?? `${p.provider} key`, [], key);
    return { accepted: true };
  }

  #getAccounts(provider: string): AccountEntry[] {
    const out: AccountEntry[] = [];
    for (const s of this.accounts) {
      if (s.provider === provider && !out.some((a) => a.id === s.account.id)) out.push({ id: s.account.id, label: s.account.label, needsSignIn: false });
    }
    return out;
  }

  /** The user trusts the folder while the program runs: `workspace/didChangeTrust { trusted: true }`, as Chad sends it. */
  grantTrust(): void {
    this.trusted = true;
    this.notify(Methods.WorkspaceDidChangeTrust, { trusted: true });
  }

  #trustAsked = false;

  async #requestTrust(params: { reason?: string }): Promise<{ trusted: boolean }> {
    // Once per session, as Chad: later calls answer the current state.
    if (this.trusted || this.#trustAsked) return { trusted: this.trusted };
    this.#trustAsked = true;
    if (await this.onTrustRequest(params?.reason ?? '')) this.trusted = true;
    return { trusted: this.trusted };
  }

  /** `uri` holds `bytes` (what `vfs/readFile` answers). */
  putVirtual(uri: string, bytes: Uint8Array | string): void {
    this.#vfs.set(uri, typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes));
  }

  /** What `uri` holds now (after the program's `vfs/writeFile`). */
  virtualFile(uri: string): Uint8Array | undefined {
    return this.#vfs.get(uri);
  }

  #vfsAnswer(method: string, p: any): unknown {
    const uri: string = p?.uri ?? '';
    const err = (kind: string, message: string) => new PluginError(message, ErrorCodes.FileSystem, { kind, uri });
    const stat = (b: Uint8Array) => ({ type: 'file', size: b.length, mtime: 1, etag: String(b.length) });
    const file = this.#vfs.get(uri);
    switch (method) {
      case Methods.VfsStat:
        if (file) return stat(file);
        if ([...this.#vfs.keys()].some((k) => k.startsWith(`${uri.replace(/\/$/, '')}/`))) return { type: 'directory' };
        throw err('notFound', `${uri} doesn't exist`);
      case Methods.VfsReadFile:
        if (!file) throw err('notFound', `${uri} doesn't exist`);
        return { data: Buffer.from(file).toString('base64'), stat: stat(file) };
      case Methods.VfsWriteFile: {
        if (!file && !p.create) throw err('notFound', `${uri} doesn't exist`);
        if (file && !p.overwrite) throw err('exists', `${uri} exists`);
        const bytes = typeof p.data === 'string' ? Buffer.from(p.data, 'base64') : Buffer.from(p.text ?? '', 'utf8');
        this.#vfs.set(uri, bytes);
        return { stat: stat(bytes) };
      }
      case Methods.VfsDelete:
        if (!this.#vfs.delete(uri)) throw err('notFound', `${uri} doesn't exist`);
        return null;
      case Methods.VfsRename:
        if (!file) throw err('notFound', `${uri} doesn't exist`);
        this.#vfs.delete(uri);
        this.#vfs.set(p.newUri, file);
        return null;
      case Methods.VfsReadDirectory: {
        const prefix = `${uri.replace(/\/$/, '')}/`;
        const names = new Map<string, string>();
        for (const k of this.#vfs.keys()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          const slash = rest.indexOf('/');
          names.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'directory');
        }
        return { entries: [...names].map(([name, type]) => ({ name, type })) };
      }
      default:
        return null;
    }
  }

  #defaultAnswer(method: string, params: any): unknown {
    if (method.startsWith('vfs/')) return this.#vfsAnswer(method, params);
    switch (method) {
      case Methods.WorkspaceRequestTrust:
        return this.#requestTrust(params);
      case Methods.AuthGetSession:
        return this.#getSession(params as GetSessionParams);
      case Methods.AuthGetAccounts:
        return this.#getAccounts(params?.provider);
      case Methods.AuthOfferKey:
        return this.#offerKey(params);
      case Methods.EditsPropose:
        return this.#propose(params as EditProposal);
      case Methods.PanelOpen:
        return this.openPanel(params as PanelOpenParams);
      case Methods.EditorRegisters:
        return this.#registersRequest(params as RegistersParams);
      case Methods.EditorDocument: {
        const doc = this.#documents.get(params?.path);
        return doc ? { ...doc, positionEncoding: 'utf-16' } : null;
      }
      case Methods.EditorApplyEdit:
        return this.#applyEdit(params as ApplyEditParams);
      case Methods.WorkspaceApplyEdit:
        return this.#applyWorkspaceEdit(params as WorkspaceEdit);
      case Methods.EditorMarkModified:
        return this.#markModified(params as MarkModifiedParams);
      case Methods.FilesWatch: {
        const p = params as { id?: unknown; globs?: unknown };
        if (typeof p?.id !== 'string' || p.id === '' || !Array.isArray(p.globs) || !p.globs.every((g) => typeof g === 'string' && g.replace(/^glob:/, '').trim() !== '')) {
          throw new PluginError('files/watch needs `id` and `globs` (patterns)', ErrorCodes.InvalidParams);
        }
        this.#watches.set(p.id, p.globs as string[]);
        return null;
      }
      case Methods.FilesUnwatch:
        this.#watches.delete(params?.id);
        return null;
      case Methods.EditorSetSelection:
        return this.#setSelection(params as SetSelectionParams);
      case Methods.EditorReveal: {
        const p = params as RevealParams;
        const refused = this.#notActive(p?.path);
        if (refused) return refused;
        this.#revealed.push(p);
        return { applied: true, version: this.#documents.get(p.path)?.version };
      }
      case Methods.SecretsGet:
        return { value: this.secrets.get(this.#secretName(params?.name)) ?? null };
      case Methods.SecretsSet:
        this.secrets.set(this.#secretName(params?.name), this.#secretValue(params?.value));
        return null;
      case Methods.SecretsDelete:
        this.secrets.delete(this.#secretName(params?.name));
        return null;
      case Methods.SecretsPrompt:
        return this.#promptSecret(params as SecretsPromptParams);
      case Methods.SurfaceCreate:
        return { surface: `s${this.requests(Methods.SurfaceCreate).length}` };
      case Methods.UiNotify:
        return this.#notify(params as NotifyParams);
      case Methods.SurfaceMenu:
        return { id: null };
      case Methods.TerminalCreate: {
        const p = params as TerminalCreateParams;
        if (typeof p?.key !== 'string' || p.key.trim() === '') throw new PluginError('terminal/create needs `key`', ErrorCodes.InvalidParams);
        if (this.#terminals.has(p.key) && !p.restart) return { key: p.key, reused: true };
        this.#terminals.set(p.key, { params: p, sent: [] });
        return { key: p.key };
      }
      case Methods.TerminalSend: {
        const t = this.#terminals.get(params?.key);
        if (!t) throw new PluginError(`no terminal ${JSON.stringify(params?.key)} of yours is open`, ErrorCodes.CommandFailed);
        t.sent.push(params as TerminalSendParams);
        return { sent: true };
      }
      case Methods.TerminalShow:
        return { shown: this.#terminals.has(params?.key) };
      case Methods.TerminalClose:
        return { closed: this.#terminals.delete(params?.key) };
      case Methods.TerminalList:
        return { terminals: [...this.#terminals].map(([key, t]) => ({ key, title: t.params.title ?? t.params.command?.[0] ?? 'shell' })) };
      case Methods.ServiceRequest: {
        const provider = this.#services.get(params?.service);
        if (!provider) {
          throw new PluginError(`service unavailable: no plugin provides ${params?.service} here`, ErrorCodes.ServiceUnavailable, {
            service: params?.service,
            missing: [],
            required: false,
            reason: 'notProvided',
          });
        }
        return provider(params.method, params.params);
      }
      case Methods.ServiceList:
        return { services: [...this.#services.keys()].map((service) => ({ service, provider: 'test', running: true, callable: true })) };
      case Methods.ScmStatus:
        return { detached: false, ahead: 0, behind: 0, files: [], total: 0, capped: false, repositories: [] };
      case Methods.ScmDiff:
        return { path: params?.path, staged: params?.staged === true, diff: '', binary: false, truncated: false };
      case Methods.AgentStart:
        return { thread: 'thread-1', provider: 'fake' };
      case Methods.AgentOpen:
        return null;
      case Methods.ScmLog:
        return { commits: [], capped: false };
      case Methods.DebugCustomRequest:
        if (typeof params?.command !== 'string' || params.command.trim() === '') throw new PluginError('debug/customRequest needs `command`', ErrorCodes.InvalidParams);
        return this.onDebugRequest(params as DebugCustomRequestParams);
      case Methods.DebugBreakpoints:
        return this.#breakpointList();
      case Methods.DebugSetBreakpoints:
        return this.#setBreakpoints(params as DebugSetBreakpointsParams);
      case Methods.DebugConsole:
        if (typeof params?.text !== 'string') throw new PluginError('debug/console needs `text`', ErrorCodes.InvalidParams);
        this.#debugConsole.push(params as DebugConsoleParams);
        return null;
      case Methods.LanguageServerRequest: {
        const error = new Error('No language server is attached to this document') as Error & { code: number };
        error.code = ErrorCodes.CommandFailed;
        throw error;
      }
      default:
        return null; // ui/pick, ui/input, ui/pickColor, picker/open, editor/open*, ... : as if cancelled
    }
  }

  /** `workspace/applyEdit` as Chad does it, on the open documents and {@link files}: all checked first, nothing applied unless all fits. */
  async #applyWorkspaceEdit(edit: WorkspaceEdit): Promise<WorkspaceEditResult> {
    const fail = (reason: string, message: string, path?: string): WorkspaceEditResult => ({ applied: false, failed: { reason, message, ...(path ? { path } : {}) } });
    // The files as the operations leave them (open documents count as there).
    const files = new Map(this.files);
    const exists = (p: string) => files.has(p) || this.#documents.has(p);
    const renames: [string, string][] = [];
    for (const op of edit.files ?? []) {
      const dirty = (p: string) => this.#modified.has(p);
      if (op.op === 'create') {
        if (exists(op.path) && !op.overwrite) {
          if (op.ignoreIfExists) continue;
          return fail('exists', `${op.path} exists`, op.path);
        }
        if (dirty(op.path)) return fail('unsaved', `${op.path} has unsaved changes`, op.path);
        files.set(op.path, '');
      } else if (op.op === 'rename') {
        if (!exists(op.path)) return fail('missing', `${op.path} isn't there`, op.path);
        if (dirty(op.path)) return fail('unsaved', `${op.path} has unsaved changes`, op.path);
        if (exists(op.newPath) && !op.overwrite) {
          if (op.ignoreIfExists) continue;
          return fail('exists', `${op.newPath} exists`, op.newPath);
        }
        files.set(op.newPath, files.get(op.path) ?? this.#documents.get(op.path)?.text ?? '');
        files.delete(op.path);
        renames.push([op.path, op.newPath]);
      } else {
        if (!exists(op.path)) {
          if (op.ignoreIfMissing) continue;
          return fail('missing', `${op.path} isn't there`, op.path);
        }
        if (dirty(op.path)) return fail('unsaved', `${op.path} has unsaved changes`, op.path);
        files.delete(op.path);
      }
    }
    const docOf = (p: string) => this.#documents.get(renames.find(([, to]) => to === p)?.[0] ?? p);
    const edits = new Map<string, TextEdit[]>();
    for (const c of edit.changes ?? []) {
      const doc = docOf(c.path);
      if (doc) {
        if (c.version !== undefined && c.version !== doc.version) return fail('stale', `${c.path} changed since`, c.path);
      } else if (c.version !== undefined) {
        return fail('stale', `${c.path} isn't open`, c.path);
      } else if (!files.has(c.path)) {
        return fail('missing', `${c.path} isn't there`, c.path);
      }
      edits.set(c.path, [...(edits.get(c.path) ?? []), ...c.edits]);
    }
    const asks = (edit.files?.length ?? 0) > 0 || [...edits.keys()].some((p) => !docOf(p));
    if (asks && !(await this.onWorkspaceEditQuestion(edit))) return fail('declined', "the user didn't apply it");
    for (const [path, list] of edits) {
      if (docOf(path)) this.#applyEdit({ path: renames.find(([, to]) => to === path)?.[0] ?? path, edits: list });
      else files.set(path, applyEdits(files.get(path) ?? '', list));
    }
    for (const [from, to] of renames) {
      const doc = this.#documents.get(from);
      if (doc) {
        this.#documents.delete(from);
        this.#documents.set(to, doc);
        files.delete(to);
      }
    }
    this.files.clear();
    for (const [p, t] of files) if (!this.#documents.has(p)) this.files.set(p, t);
    return { applied: true };
  }

  #applyEdit(params: ApplyEditParams): ApplyEditResult {
    const doc = this.#documents.get(params.path);
    if (!doc) return { applied: true, version: (params.version ?? 0) + 1 };
    if (params.version !== undefined && params.version !== doc.version) {
      return { applied: false, version: doc.version, reason: 'stale' };
    }
    const before = doc.text;
    doc.text = applyEdits(before, params.edits);
    doc.version++;
    if (this.echoEdits) {
      // Last edit first, so every change's positions are still valid when it applies.
      const changes: TextChange[] = [...params.edits]
        .sort((a, b) => offsetAt(before, b.range.start) - offsetAt(before, a.range.start))
        .map((e) => ({ range: e.range, text: e.text }));
      this.notify(Methods.DocumentDidChange, { path: params.path, languageId: doc.languageId, version: doc.version, changes });
    }
    return { applied: true, version: doc.version };
  }
}

/** A breakpoint's combined fields from its per-session answers, as Chad reports them. */
function combineBreakpoint(b: DebugBreakpoint): void {
  const sessions = b.sessions ?? [];
  delete b.verified;
  delete b.actualLine;
  delete b.message;
  if (sessions.length === 0) {
    delete b.sessions;
    return;
  }
  const bound = sessions.find((s) => s.verified);
  b.verified = bound !== undefined;
  if (bound?.actualLine !== undefined) b.actualLine = bound.actualLine;
  if (!bound && sessions[0]!.message !== undefined) b.message = sessions[0]!.message;
}
