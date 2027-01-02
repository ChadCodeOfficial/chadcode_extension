// The plugin runtime: initialize/shutdown handling and typed helpers for
// everything a plugin program says to Chad.

import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { Connection, PluginError, RemoteError } from './connection.ts';
import type { RequestOptions } from './connection.ts';
import { Documents } from './documents.ts';
import { API, ErrorCodes, Methods, provideMethod } from './protocol.ts';
import { OpenPanels, ServedPanels, Panel, serving } from './ui-panel.ts';
import type { ServedPanel } from './ui-panel.ts';
import type { LoadMoreParams, PanelDidCloseParams, PanelOpenParams, PanelRefusedParams, PanelSetTitleParams, PanelVisibleParams, UiEvent, UiNode, UiOn } from './ui.ts';
import type {
  AgentAfterToolParams,
  AgentBeforeToolParams,
  AgentCommandAnswer,
  AgentCommandRunParams,
  AgentContextChoice,
  AgentContextContent,
  AgentContextQueryParams,
  AgentContextResolveParams,
  AgentToolVerdict,
  ContextValue,
  ActiveEditorParams,
  DidChangeSelectionParams,
  DidChangeVisibleRangesParams,
  FilesDidChangeParams,
  FileDecoration,
  Range,
  RevealAt,
  SelectionResult,
  SetSelectionParams,
  ApplyEditParams,
  ApplyEditResult,
  WorkspaceEdit,
  WorkspaceEditResult,
  CancelRequestParams,
  CodeLens,
  CodeLensParams,
  CommandContext,
  CommandExecuteParams,
  Decoration,
  DebugStartParams,
  DebugBreakpointList,
  DebugConfiguration,
  DebugConsoleParams,
  DebugCustomRequestParams,
  DebugDidStartParams,
  DebugDidTerminateParams,
  DebugEventParams,
  DebugResolveConfigurationParams,
  DebugSetBreakpointsParams,
  DebugSetBreakpointsResult,
  DebugStoppedParams,
  DidCloseParams,
  DidOpenParams,
  DidSaveParams,
  Diagnostic,
  EditorDocumentResult,
  EditorOpenPickerParams,
  PeekPlace,
  HostCapabilities,
  HoverContents,
  InlineCompletionItem,
  InlineCompletionList,
  EditProposal,
  ProposeAnswer,
  MotionParams,
  MotionAnswer,
  OperatorParams,
  RenderParams,
  TerminalLinksParams,
  TerminalLink,
  CommandStartedParams,
  CommandFinishedParams,
  RenderAnswer,
  LinkParams,
  LinkTarget,
  OperatorAnswer,
  TextObjectParams,
  TextObjectAnswer,
  RegistersParams,
  RegistersAnswer,
  ProposalResolvedParams,
  DidShowParams,
  WithdrawEditsParams,
  InlineCompletionParams,
  HoverParams,
  HoverSection,
  InitializeParams,
  InitializeResult,
  InputParams,
  LanguageServerRequestParams,
  LanguageServerRequestResult,
  MessageLevel,
  NotifyAction,
  NotifyParams,
  ProgressBeginParams,
  OpenFileParams,
  OpenFileResult,
  OutputKind,
  PickItem,
  PickerItem,
  PickerItemsParams,
  PickerOpenParams,
  PickerPreview,
  PickerPreviewParams,
  PickerQueryParams,
  PickerResult,
  ServiceCallParams,
  ServiceEndedParams,
  ServiceNotifyParams,
  ServiceRequestParams,
  ServiceErrorReason,
  ServiceList,
  ServiceListParams,
  StatusItem,
  MenuEntry,
  SurfaceCreateParams,
  SurfaceCreateResult,
  ThemeParams,
  TextEdit,
  ToolCallParams,
  ToolContext,
  ToolContent,
  ToolResult,
  ToolbarButton,
  ReadDocumentParams,
  ReadDocumentResult,
  TestParseParams,
  TestsDiscoverParams,
  TestsDiscoverResult,
  TestsChangedParams,
  CoveragePublishParams,
  CoverageLoadParams,
  CoverageLines,
  LanguageServerNotifyParams,
  LanguageServerMessage,
  LanguageServerClientCommand,
  TestParseResult,
  WriteDocumentParams,
  WriteDocumentResult,
  SurfaceOpenParams,
  SurfaceSaveParams,
  SurfaceUpdateParams,
  ViewChildrenParams,
  ViewChildrenResult,
  ViewDidCheckParams,
  ViewUpdateParams,
  DiagnosticsGetParams,
  DiagnosticsGetResult,
  DiagnosticsDidChangeParams,
  ScmDidChange,
  ScmDiff,
  ScmLog,
  ScmLogParams,
  AgentStartParams,
  AgentStarted,
  ColorInformation,
  ColorPresentation,
  ColorPresentationsParams,
  DocumentColorsParams,
  PaletteParams,
  PickColorParams,
  PickColorResult,
  ScmStatus,
  InsertSnippetParams,
  LocaleInfo,
  TreeItem,
  ViewVisibleParams,
  MarkModifiedResult,
  TaskExitedParams,
  TaskInfo,
  TaskRunParams,
  TaskRunResult,
  TerminalCreateParams,
  TerminalCreateResult,
  TerminalExitedParams,
  TerminalInfo,
  TerminalSendParams,
  SecretsGetResult,
  SecretsPromptParams,
  SecretsPromptResult,
  AccountEntry,
  AccountsReason,
  AuthSession,
  DidChangeSessionsParams,
  GetSessionParams,
  ProvideRefreshParams,
  ProvideSignInParams,
  ProvideSignOutParams,
  ProvidedTokens,
  ShowSignInParams,
  UpdateDecorationsParams,
  WindowDidCloseParams,
  WindowDidOpenParams,
  WindowDidChangeFocusParams,
} from './protocol.ts';

/** Write a log line to stderr (Chad shows it in the Output channel `plugin:<id>`). Never stdout. */
export function log(...parts: unknown[]): void {
  const text = parts.map((p) => (typeof p === 'string' ? p : p instanceof Error ? (p.stack ?? p.message) : JSON.stringify(p))).join(' ');
  process.stderr.write(`${text}\n`);
}

/** Whether an error means Chad refused a request outside your `[plugin] permissions` (`-32012`; Chad 0.8.84). */
export function isPermissionDenied(error: unknown): boolean {
  return error instanceof RemoteError && error.code === ErrorCodes.PermissionDenied;
}

/** Whether an error means Chad refused it because the project is a restricted folder (`-32013`; Chad 0.8.84): the message is the sentence to show. */
export function isRestricted(error: unknown): boolean {
  return error instanceof RemoteError && error.code === ErrorCodes.Restricted;
}

/**
 * Why `auth.getSession` gave no session (`-32014`'s `data.reason`, Chad
 * 0.8.84), or undefined for another error. `needsConsent` / `needsSignIn`:
 * Chad is asking the user; ask again after `auth.onDidChangeSessions`.
 */
export function accountsReason(error: unknown): AccountsReason | undefined {
  if (!(error instanceof RemoteError) || error.code !== ErrorCodes.Accounts) return undefined;
  return (error.data as { reason?: AccountsReason } | undefined)?.reason;
}

/**
 * Why Chad refused or gave up on a `serviceRequest` (`data.reason`, Chad
 * 0.8.84): `missing`, `disabled`, `version`, `crashed`, `timeout`, `busy`…;
 * `undefined` for the provider's own errors and older Chads.
 */
export function serviceErrorReason(error: unknown): ServiceErrorReason | undefined {
  if (!(error instanceof RemoteError) || (error.code !== ErrorCodes.ServiceUnavailable && error.code !== ErrorCodes.ServiceFailed && error.code !== ErrorCodes.InvalidParams)) return undefined;
  const reason = (error.data as { reason?: unknown } | undefined)?.reason;
  return typeof reason === 'string' ? (reason as ServiceErrorReason) : undefined;
}

/** Whether an error from `serviceRequest` means no provider is there (`-32010`): degrade, or tell the user. */
export function isServiceUnavailable(error: unknown): boolean {
  return error instanceof RemoteError && error.code === ErrorCodes.ServiceUnavailable;
}

/** A text-only tool result. */
export function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] };
}

/** A failed tool result; the agent reads the text and tries something else. */
export function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** An image content block from PNG bytes. */
export function pngContent(bytes: Uint8Array): ToolContent {
  return { type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: 'image/png' };
}

/** A key/value store over `state/get` / `state/set` (`Plugin.projectState`, `Plugin.globalState`). */
export interface StateStore {
  /** The value under `key`, or undefined when nothing is stored. */
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Keep `value` under `key` (`null` or `undefined` removes it). */
  set(key: string, value: unknown): Promise<void>;
  /** Forget `key`. */
  delete(key: string): Promise<void>;
}

function stateStore(plugin: Plugin, scope: 'project' | 'global'): StateStore {
  return {
    get: async <T>(key: string) => (await plugin.stateGet<T>(key, scope)) ?? undefined,
    set: (key, value) => plugin.stateSet(key, value ?? null, scope),
    delete: (key) => plugin.stateSet(key, null, scope),
  };
}

/** What the code running now is about: what Chad's message it handles was about. */
interface About {
  window?: number;
  /** The tap on a phone it comes from. */
  origin?: string;
}

/** What may carry the `origin` it comes from (Chad 0.8.106). */
const ORIGIN_METHODS: ReadonlySet<string> = new Set(['panel/open', 'picker/open', 'ui/input', 'ui/notify', 'editor/open', 'editor/openText', 'commands/execute', 'agent/open', 'secrets/prompt', 'panel/toast', 'panel/reveal']);

const ABOUT = new AsyncLocalStorage<About>();

const about = (params: unknown): About => {
  const { window, origin } = (params ?? {}) as { window?: unknown; origin?: unknown };
  return { ...(typeof window === 'number' ? { window } : {}), ...(typeof origin === 'string' ? { origin } : {}) };
};

export interface PluginOptions {
  /** Reported in the `initialize` result. */
  name: string;
  version: string;
  /** Called for errors that have no caller to tell (bad JSON, notification handlers). Default: stderr. */
  onError?: (error: Error) => void;
}

export type CommandHandler = (args: unknown, context: CommandContext, signal: AbortSignal) => unknown | Promise<unknown>;
export type ToolHandler = (
  args: any,
  context: ToolContext,
  signal: AbortSignal,
) => string | ToolResult | void | Promise<string | ToolResult | void>;
export type CodeLensHandler = (params: CodeLensParams, signal: AbortSignal) => CodeLens[] | null | Promise<CodeLens[] | null>;
export type InlineCompletionHandler = (
  params: InlineCompletionParams,
  signal: AbortSignal,
) => InlineCompletionItem[] | InlineCompletionList | string | null | Promise<InlineCompletionItem[] | InlineCompletionList | string | null>;
export type HoverHandler = (params: HoverParams, signal: AbortSignal) => HoverContents | null | Promise<HoverContents | null>;
export type HoverSectionHandler = (params: HoverParams, signal: AbortSignal) => HoverSection | string | null | Promise<HoverSection | string | null>;
export type PickerQueryHandler = (params: PickerQueryParams, signal: AbortSignal) => PickerItem[] | null | Promise<PickerItem[] | null>;
export type PickerPreviewHandler = (params: PickerPreviewParams, signal: AbortSignal) => PickerPreview | null | Promise<PickerPreview | null>;
/** Answers one service's `service/call`s: `call.method` says what to do; `call.caller` is set by Chad. */
export type ServiceHandler = (call: ServiceCallParams, signal: AbortSignal) => unknown | Promise<unknown>;

/** A floating toolbar's contents (`null` to hide it): UI kit toolbar items
 * (`ui.button(id, { icon, tooltip, command, iconRole, keys })`, `ui.separator()`,
 * chips, keys, spacers, progress). Buttons need a `command`. Chad 0.8.84. */
export interface ToolbarSpec {
  title?: string;
  items: ToolbarButton[];
}

/**
 * A plugin program. Create it, register handlers, then `listen()` (or use
 * `createPlugin`, which listens on stdin/stdout for you).
 */
export class Plugin {
  readonly name: string;
  readonly version: string;
  /** Mirror of the documents Chad sends text for (`[process] document_changes = true`). */
  readonly documents = new Documents();
  /** Everything from `initialize` (set once Chad has initialized us). */
  projectRoot = process.cwd();
  pluginDir = process.env.CHAD_PLUGIN_DIR ?? '';
  #dataDir = process.env.CHAD_PLUGIN_DATA ?? '';
  chadVersion = '';
  settings: Record<string, unknown> = {};
  hostCapabilities: HostCapabilities = {};
  /**
   * The project's folder is trusted (`initialize`'s `project.trusted`, Chad
   * 0.8.84; older Chads: always). In a restricted folder only
   * `untrusted = "full"` programs run: run nothing the project provides
   * (its venv, scripts, build files) while this is false.
   */
  trusted = true;
  /** `[process] scope = "app"` programs: the window from `initialize` (undefined otherwise). */
  window: number | undefined;
  /** The file editor in front, from `editor/didChangeActive` (`[process] active_editor = true`). */
  activeEditor: ActiveEditorParams | undefined;
  /** Called to end the process (`exit`, stdin closed). Replace it in tests. */
  exit: (code: number) => void = (code) => process.exit(code);

  readonly #options: PluginOptions;
  #conn: Connection | undefined;
  readonly #commands = new Map<string, CommandHandler>();
  readonly #tools = new Map<string, ToolHandler>();
  readonly #pickerQueries = new Map<string, PickerQueryHandler>();
  /** Progress shown by `withProgress`, by token: aborted on `ui/progress/cancel`. */
  readonly #progress = new Map<string, AbortController>();
  #progressNext = 0;
  readonly #pickerPreviews = new Map<string, PickerPreviewHandler>();
  readonly #services = new Map<string, ServiceHandler>();
  readonly #serviceNotifyListeners: Array<(p: ServiceNotifyParams) => void> = [];
  readonly #serviceEndedListeners: Array<(p: ServiceEndedParams) => void> = [];
  readonly #themeListeners: Array<(p: ThemeParams) => void> = [];
  readonly #trustListeners: Array<(trusted: boolean) => void> = [];
  readonly #sessionListeners: Array<(change: DidChangeSessionsParams) => void> = [];
  readonly #views = new Map<string, (parent: string | undefined, signal: AbortSignal) => TreeItem[] | ViewChildrenResult | Promise<TreeItem[] | ViewChildrenResult>>();
  /** Chad's theme, once it sent one (after `onTheme`). */
  theme: ThemeParams | undefined;
  readonly #cleanups: Array<() => void | Promise<void>> = [];
  readonly #settingsListeners: Array<(settings: Record<string, unknown>) => void> = [];
  readonly #openListeners: Array<(p: DidOpenParams) => void> = [];
  readonly #saveListeners: Array<(p: DidSaveParams) => void> = [];
  readonly #closeListeners: Array<(p: DidCloseParams) => void> = [];
  readonly #activeListeners: Array<(p: ActiveEditorParams) => void> = [];
  readonly #initListeners: Array<(p: InitializeParams) => void | Promise<void>> = [];
  readonly #installers: Array<(conn: Connection) => void> = [];
  #quitting = false;
  // `document/hover`: a rewrite (with `hover`) or a section of your own.
  #hoverRewrite: HoverHandler | undefined;
  #hoverSection: HoverSectionHandler | undefined;
  #cleaned: Promise<void> | undefined;
  #ready: { promise: Promise<InitializeParams>; resolve: (p: InitializeParams) => void };

  constructor(options: PluginOptions) {
    this.#options = options;
    this.name = options.name;
    this.version = options.version;
    let resolve!: (p: InitializeParams) => void;
    const promise = new Promise<InitializeParams>((r) => (resolve = r));
    this.#ready = { promise, resolve };
  }

  /** Resolves when Chad has sent `initialize`. */
  get ready(): Promise<InitializeParams> {
    return this.#ready.promise;
  }

  /** The raw connection (after `listen`). */
  get connection(): Connection {
    if (!this.#conn) throw new Error('call listen() first');
    return this.#conn;
  }

  /** Start talking to Chad over `input`/`output` (default: stdin/stdout). */
  listen(input: Readable = process.stdin, output: Writable = process.stdout): this {
    if (this.#conn) throw new Error('already listening');
    const conn = new Connection(input, output, { onError: this.#options.onError ?? ((e) => log(`${this.name}: ${e.message}`)), around: (params, run) => ABOUT.run(about(params), run) });
    this.#conn = conn;
    for (const install of this.#installers) install(conn);

    conn.onRequest(Methods.Initialize, async (params: InitializeParams) => {
      this.projectRoot = params?.projectRoot ?? this.projectRoot;
      this.pluginDir = params?.pluginDir ?? this.pluginDir;
      this.#dataDir = params?.plugin?.data || this.#dataDir;
      this.chadVersion = params?.chadVersion ?? '';
      this.settings = params?.settings ?? {};
      this.hostCapabilities = params?.capabilities ?? {};
      this.window = params?.window;
      this.#panels.many = typeof params?.window === 'number';
      this.trusted = params?.project?.trusted ?? true;
      for (const l of this.#initListeners) await l(params);
      this.#ready.resolve(params);
      const capabilities = { cancelRequest: true, ping: true, eventResult: true, origin: true, ...(this.#themeListeners.length > 0 ? { theme: true } : {}) };
      const result: InitializeResult = { name: this.name, version: this.version, api: API, handles: capabilities, capabilities };
      return result;
    });
    conn.onRequest(Methods.Shutdown, async () => {
      await this.#runCleanups();
      return null;
    });
    conn.onNotification(Methods.Exit, () => void this.#quit());
    conn.onNotification(Methods.UiProgressCancel, (p: { token?: string }) => {
      if (typeof p?.token === 'string') this.#progress.get(p.token)?.abort();
    });
    conn.onClose(() => void this.#quit());
    conn.onNotification(Methods.SettingsDidChange, (p: { settings?: Record<string, unknown> }) => {
      this.settings = p?.settings ?? {};
      for (const l of this.#settingsListeners) l(this.settings);
    });
    conn.onRequest(Methods.CommandExecute, async (p: CommandExecuteParams, signal) => {
      const handler = this.#commands.get(p?.command);
      if (!handler) throw new PluginError(`Unknown command ${p?.command}`);
      return handler(p.args, p.context, signal);
    });
    conn.onRequest(Methods.ToolsCall, async (p: ToolCallParams, signal): Promise<ToolResult> => {
      const handler = this.#tools.get(p?.name);
      if (!handler) return errorResult(`Unknown tool ${p?.name}`);
      try {
        const result = await handler(p.arguments, p.context, signal);
        if (result === undefined) return textResult('ok');
        return typeof result === 'string' ? textResult(result) : result;
      } catch (e) {
        log(`tool ${p.name}:`, e as Error);
        return errorResult((e as Error)?.message ?? String(e));
      }
    });
    conn.onRequest(Methods.PickerQuery, async (p: PickerQueryParams, signal) => {
      const handler = this.#pickerQueries.get(p?.id);
      return handler ? handler(p, signal) : null;
    });
    conn.onRequest(Methods.PickerPreview, async (p: PickerPreviewParams, signal) => {
      const handler = this.#pickerPreviews.get(p?.id);
      return handler ? handler(p, signal) : null;
    });

    conn.onRequest(Methods.ServiceCall, async (p: ServiceCallParams, signal) => {
      const handler = this.#services.get(p?.service);
      if (!handler) throw new PluginError(`${this.name} doesn't provide ${p?.service}`, ErrorCodes.MethodNotFound);
      return handler(p, signal);
    });
    conn.onNotification(Methods.ServiceNotify, (p: ServiceNotifyParams) => this.#serviceNotifyListeners.forEach((l) => l(p)));
    conn.onNotification(Methods.ServiceEnded, (p: ServiceEndedParams) => this.#serviceEndedListeners.forEach((l) => l(p)));
    conn.onNotification(Methods.AuthDidChangeSessions, (p: DidChangeSessionsParams) => {
      this.#sessionListeners.forEach((l) => l({ provider: p?.provider ?? '', added: p?.added ?? [], removed: p?.removed ?? [], changed: p?.changed ?? [] }));
    });
    conn.onNotification(Methods.WorkspaceDidChangeTrust, (p: { trusted?: boolean }) => {
      this.trusted = p?.trusted ?? true;
      this.#trustListeners.forEach((l) => l(this.trusted));
    });
    conn.onNotification(Methods.ThemeDidChange, (p: ThemeParams) => {
      this.theme = p;
      this.#themeListeners.forEach((l) => l(p));
    });

    for (const method of [Methods.DocumentDidOpen, Methods.DocumentDidChange, Methods.DocumentDidClose]) {
      conn.onNotification(method, (p) => void this.documents.handle(method, p));
    }
    conn.onNotification(Methods.EditorDidChangeActive, (p: ActiveEditorParams) => {
      this.activeEditor = p ?? {};
      this.#activeListeners.forEach((l) => l(this.activeEditor!));
    });
    conn.onNotification(Methods.DocumentDidOpen, (p) => this.#openListeners.forEach((l) => l(p)));
    conn.onNotification(Methods.DocumentDidSave, (p) => this.#saveListeners.forEach((l) => l(p)));
    conn.onNotification(Methods.DocumentDidClose, (p) => this.#closeListeners.forEach((l) => l(p)));
    return this;
  }

  // ------------------------------------------------------------ raw access

  /** Registers on the connection now, or when `listen` creates it. */
  #install(install: (conn: Connection) => void): void {
    this.#installers.push(install);
    if (this.#conn) install(this.#conn);
  }

  /** Send a request to Chad. Prefer the typed helpers below. */
  request<T = unknown>(method: string, params?: unknown, options?: RequestOptions): Promise<T> {
    return this.connection.request<T>(method, this.#outgoing(method, params, true), options);
  }

  /** Send a notification to Chad. */
  notify(method: string, params?: unknown): void {
    this.connection.notify(method, this.#outgoing(method, params, false));
  }

  /**
   * Everything this program sends goes through here: the one place that adds fields of the SDK's own to `params`.
   * In a program shared by every window that is `window`: of the panel a message names, or for a request what the
   * code sending it is about (a notification says nothing else: a status belongs to no window). And `origin`: the
   * tap on a phone this code works for, on what opens or asks something.
   */
  #outgoing(method: string, params: unknown, request: boolean): unknown {
    const { origin } = ABOUT.getStore() ?? {};
    if (origin !== undefined && ORIGIN_METHODS.has(method) && typeof (params ?? {}) === 'object' && !Array.isArray(params)) params = { origin, ...(params as object | undefined) };
    const p = (params ?? {}) as { handle?: unknown; window?: unknown };
    if (!this.#panels.many || typeof p !== 'object' || Array.isArray(p) || (p.window !== undefined && p.window !== null)) return params;
    const window = typeof p.handle === 'string' ? this.#panels.of(p)?.window : request ? ABOUT.getStore()?.window : undefined;
    return window === undefined ? params : { ...p, window };
  }

  /**
   * The tap on a phone the code running now works for, if any: opaque, for {@link withOrigin}. What a handler, a
   * command and anything they await open or ask goes to that phone by itself; a queue of your own needs this
   * (Chad 0.8.106).
   */
  get origin(): string | undefined {
    return ABOUT.getStore()?.origin;
  }

  /** Run `f` for the phone `origin` names: what it opens or asks shows there; `undefined`: on the computer (Chad 0.8.106). */
  withOrigin<T>(origin: string | undefined, f: () => T): T {
    const { window } = ABOUT.getStore() ?? {};
    return ABOUT.run(about({ window, origin }), f);
  }

  /** Answer a request Chad sends (the typed `onCodeLens` etc. use this). */
  onRequest(method: string, handler: (params: any, signal: AbortSignal) => unknown | Promise<unknown>): void {
    this.#install((c) => c.onRequest(method, handler));
  }

  /** Handle a notification from Chad. */
  onNotification(method: string, handler: (params: any) => void | Promise<void>): void {
    this.#install((c) => c.onNotification(method, handler));
  }

  /**
   * Answer `provide/<kind>` (a `[[providers]]` kind: `'variable'`, `'tasks'`,
   * `'debug.configurations'`…). `params.provider` says which (`{ kind, for? }`),
   * `params.context` where. Return `null` for "nothing from me".
   */
  provide(kind: string, handler: (params: any, signal: AbortSignal) => unknown | Promise<unknown>): void {
    this.onRequest(provideMethod(kind), handler);
  }

  /** `provider/changed`: answers of `kind` (for `forId`, or all) are stale. */
  providerChanged(kind: string, forId?: string): void {
    this.notify(Methods.ProviderChanged, { kind, ...(forId !== undefined ? { for: forId } : {}) });
  }

  /**
   * The plugin's own data folder (caches, downloads, a profile:
   * `initialize`'s `plugin.data`, else `CHAD_PLUGIN_DATA`), created if
   * missing. It survives updates of the plugin; `pluginDir` doesn't.
   */
  dataDir(): string {
    if (!this.#dataDir) throw new PluginError("Chad didn't say where this plugin's data goes (CHAD_PLUGIN_DATA)");
    mkdirSync(this.#dataDir, { recursive: true });
    return this.#dataDir;
  }

  /** This project's key/value store over `state/*` (any JSON; at most 1 MB per plugin and scope). */
  readonly projectState: StateStore = stateStore(this, 'project');
  /** The same for every project. */
  readonly globalState: StateStore = stateStore(this, 'global');

  /** `state/get`: what's stored under `key` (`null`: nothing), this project's or `global`. */
  stateGet<T = unknown>(key: string, scope: 'project' | 'global' = 'project'): Promise<T | null> {
    return this.request<T | null>(Methods.StateGet, { key, scope });
  }

  /** `state/set`: keep `value` under `key` (`null` removes; at most 1 MB per scope). */
  async stateSet(key: string, value: unknown, scope: 'project' | 'global' = 'project'): Promise<void> {
    await this.request(Methods.StateSet, { key, value, scope });
  }

  /** `settings/set`: write one of your own declared settings; resolves once Chad has written the config (Chad 0.8.84, `settingsSet` capability). */
  async setSetting(key: string, value: unknown, scope: 'user' | 'project' = 'user'): Promise<void> {
    await this.request(Methods.SettingsSet, { key, value, scope });
  }

  /** `menus/set`: fill the section at `place` (`item`: its status item or view); `null` removes it (Chad 0.8.84, `dynamicMenus` capability). */
  setMenu(place: string, item: string | null, entries: MenuEntry[] | null): void {
    this.notify(Methods.MenusSet, { place, ...(item !== null ? { item } : {}), items: entries });
  }

  /** `diagnostics/get`: the problems Chad knows, worst first, at most 5,000 (Chad 0.8.84, `diagnosticsRead` capability). */
  diagnostics(filter: DiagnosticsGetParams = {}): Promise<DiagnosticsGetResult> {
    return this.request<DiagnosticsGetResult>(Methods.DiagnosticsGet, filter);
  }

  /** `diagnostics/didChange` (needs `subscribe = ["diagnostics"]` in `[program]`). */
  onDiagnosticsChanged(handler: (params: DiagnosticsDidChangeParams) => void | Promise<void>): void {
    this.onNotification(Methods.DiagnosticsDidChange, (p: DiagnosticsDidChangeParams) => handler({ paths: p?.paths ?? [], ...(p?.all ? { all: true } : {}) }));
  }

  /** `scm/status`: the project's repositories (or the one holding `root`): branch, ahead/behind, changed files (at most 5,000). Chad 0.8.84, `scm` capability. */
  scmStatus(root?: string): Promise<ScmStatus> {
    return this.request<ScmStatus>(Methods.ScmStatus, root !== undefined ? { root } : {});
  }

  /** `scm/diff`: a file's unified diff against the index (`staged`: the index against HEAD); `truncated` past 1 MB, `binary` without text. */
  scmDiff(path: string, staged = false): Promise<ScmDiff> {
    return this.request<ScmDiff>(Methods.ScmDiff, { path, staged });
  }

  /** `scm/log`: commits newest first (`path`: that file's history), `limit` default 50, at most 500. */
  scmLog(params: ScmLogParams = {}): Promise<ScmLog> {
    return this.request<ScmLog>(Methods.ScmLog, params);
  }

  /**
   * `agent/start`: a new agent thread in this project working on `prompt`, with the user's own agent, model and
   * permission mode (Chad 0.8.105, `agents` permission). It uses their plan: only when they ask for it.
   */
  agentStart(params: Partial<AgentStartParams> & Pick<AgentStartParams, 'prompt'>): Promise<AgentStarted> {
    return this.request<AgentStarted>(Methods.AgentStart, params);
  }

  /** `agent/open`: show `thread` in the agent panel. */
  async agentOpen(thread: string): Promise<void> {
    await this.request<null>(Methods.AgentOpen, { thread });
  }

  /**
   * `ui/pickColor`: open Chad's color picker (Chad 0.8.86, `colors` capability) under the cursor, over a `range`, or in
   * the middle (`anchor`), on `value`; `formats` the notations offered (`hex` default), `palettes` rows after yours and
   * the theme's, `contrast` a background (or `true`: the editor's) for a WCAG readout. Resolves `{ value: '#rrggbb[aa]',
   * format, text }`, or null when cancelled. One at a time: another while one is open fails with `data.reason: 'busy'`.
   */
  pickColor(params: PickColorParams = {}): Promise<PickColorResult | null> {
    return this.request<PickColorResult | null>(Methods.UiPickColor, params);
  }

  /** Run one of Chad's Source Control commands on files (`scm.stage`, `scm.unstage`, `scm.discard`, …): writes go through Chad, which asks before discarding. */
  scmRun(command: string, paths: string[]): Promise<unknown> {
    return this.request(Methods.CommandsExecute, { command, args: { paths } });
  }

  /** `scm/didChange`: which files' status changed (`roots`: a branch or HEAD moved; `all`: too many, or dropped while you were busy: ask again). Needs `subscribe = { scm = true }` in `[program]`. */
  onScmChange(handler: (params: Required<ScmDidChange>) => void | Promise<void>): void {
    this.onNotification(Methods.ScmDidChange, (p: ScmDidChange) => handler({ paths: p?.paths ?? [], roots: p?.roots ?? [], all: p?.all === true } as Required<ScmDidChange>));
  }

  /** `env/clipboardRead`: the clipboard's text (`null`: none). Needs the `clipboard` permission (or `clipboard = "read"` in `[program]`; Chad 0.8.84). */
  clipboardRead(): Promise<string | null> {
    return this.request<string | null>(Methods.ClipboardRead, null);
  }

  /** `env/clipboardWrite` (Chad 0.8.84). */
  async clipboardWrite(text: string): Promise<void> {
    await this.request(Methods.ClipboardWrite, { text });
  }

  /** `env/openExternal`: true once opened; false when the user said no (Chad 0.8.84). */
  openExternal(url: string): Promise<boolean> {
    return this.request<boolean>(Methods.OpenExternal, { url });
  }

  /** `editor/insertSnippet`: VS Code snippet syntax with tab stops (Chad 0.8.84). */
  insertSnippet(params: InsertSnippetParams): Promise<ApplyEditResult> {
    return this.request<ApplyEditResult>(Methods.EditorInsertSnippet, params);
  }

  /** `editor/locale`: the user's language (Chad 0.8.84). */
  locale(): Promise<LocaleInfo> {
    return this.request<LocaleInfo>(Methods.EditorLocale, null);
  }

  /** `view/badge`: a count or short text on a view's title; 0, empty or neither clears it (Chad 0.8.84). */
  viewBadge(view: string, badge: { count?: number; text?: string } = {}): void {
    this.notify(Methods.ViewBadge, { view, ...badge });
  }

  /**
   * Answer `provide/motion` for your program-answered `[[motions]]` (Chad 0.8.84). Typing waits: answer within
   * 100 ms from what you already know, and don't ask Chad anything meanwhile. `null`: no motion here.
   */
  onMotion(handler: (params: MotionParams, signal: AbortSignal) => MotionAnswer | null | Promise<MotionAnswer | null>): void {
    this.onRequest(Methods.ProvideMotion, async (p: MotionParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /**
   * Answer `provide/render` for your `[[renderers]]` within 5 s (Chad 0.8.84): a UI kit tree, text, or null (the plain
   * code block). Answers are cached by source, theme kind and width bucket, so draw from `params` only.
   */
  onRender(handler: (params: RenderParams, signal: AbortSignal) => RenderAnswer | null | Promise<RenderAnswer | null>): void {
    this.onRequest(Methods.ProvideRender, async (p: RenderParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /** Answer `provide/link` for your `[[renderers]] links` schemes within 3 s (Chad 0.8.84): where the link goes, or null. */
  onLink(handler: (params: LinkParams, signal: AbortSignal) => LinkTarget | null | Promise<LinkTarget | null>): void {
    this.onRequest(Methods.ProvideLink, async (p: LinkParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /**
   * Answer `provide/terminalLinks` for your `[[terminal_links]] program = true` within 2 s (Chad 0.8.84): the links in
   * the line (character ranges). The terminal never waits: answers are cached by the line's text and show on the next
   * hover. `null`: none.
   */
  onTerminalLinks(handler: (params: TerminalLinksParams, signal: AbortSignal) => TerminalLink[] | null | Promise<TerminalLink[] | null>): void {
    this.onRequest(Methods.ProvideTerminalLinks, async (p: TerminalLinksParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /**
   * Answer `colors/document` for your `[[colors]]` within 5 s (Chad 0.8.86): the colors written in the document
   * (LSP's `ColorInformation`, with Chad's `{ line, col }` character positions) at least on `params.range`'s lines.
   * `params.text` is there unless you follow documents (`document_changes`). `null`: none. Answers for an older version
   * are dropped; on the same text your colors win over a language server's.
   */
  onDocumentColors(handler: (params: DocumentColorsParams, signal: AbortSignal) => ColorInformation[] | null | Promise<ColorInformation[] | null>): void {
    this.onRequest(Methods.ColorsDocument, async (p: DocumentColorsParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /**
   * Answer `colors/presentations` within 2 s (Chad 0.8.86): the ways to write `params.color` over one of your colors
   * (LSP's `ColorPresentation`): `label` in the picker's format row, `textEdit.newText` (else the label) written.
   */
  onColorPresentations(handler: (params: ColorPresentationsParams, signal: AbortSignal) => ColorPresentation[] | null | Promise<ColorPresentation[] | null>): void {
    this.onRequest(Methods.ColorsPresentations, async (p: ColorPresentationsParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /** Answer `colors/palette` for a `[[palettes]] dynamic = true` within 500 ms (Chad 0.8.86): its colors (any CSS notation), at most 64. */
  onPalette(handler: (params: PaletteParams, signal: AbortSignal) => string[] | null | Promise<string[] | null>): void {
    this.onRequest(Methods.ColorsPalette, async (p: PaletteParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /** `terminal/commandStarted` (needs `subscribe = { terminal = true }` in `[program]`; Chad 0.8.84). */
  onCommandStarted(handler: (params: CommandStartedParams) => void | Promise<void>): void {
    this.onNotification(Methods.TerminalCommandStarted, (p: CommandStartedParams) => handler({ ...p, dropped: p?.dropped ?? 0 }));
  }

  /** `terminal/commandFinished`: the exit code and how long it ran (needs `subscribe = { terminal = true }`; Chad 0.8.84). */
  onCommandFinished(handler: (params: CommandFinishedParams) => void | Promise<void>): void {
    this.onNotification(Methods.TerminalCommandFinished, (p: CommandFinishedParams) => handler({ ...p, dropped: p?.dropped ?? 0 }));
  }

  /** Answer `provide/operator` for your `[[operators]]` within 100 ms (Chad 0.8.84). `null` or no edits: nothing changes. */
  onOperator(handler: (params: OperatorParams, signal: AbortSignal) => OperatorAnswer | null | Promise<OperatorAnswer | null>): void {
    this.onRequest(Methods.ProvideOperator, async (p: OperatorParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /** Answer `provide/textObject` for your `[[text_objects]]` within 100 ms (Chad 0.8.84). */
  onTextObject(handler: (params: TextObjectParams, signal: AbortSignal) => TextObjectAnswer | null | Promise<TextObjectAnswer | null>): void {
    this.onRequest(Methods.ProvideTextObject, async (p: TextObjectParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /** `editor/registers`: write `set` (`A`–`Z` append), then read `get` (all of `a`–`z` without it). Named registers only (Chad 0.8.84). */
  registers(params: RegistersParams = {}): Promise<RegistersAnswer> {
    return this.request<RegistersAnswer>(Methods.EditorRegisters, params);
  }

  /** Answer `agentCommands/run` for your `program = true` `[[agent_commands]]` (Chad 0.8.84). */
  onAgentCommand(handler: (params: AgentCommandRunParams, signal: AbortSignal) => AgentCommandAnswer | Promise<AgentCommandAnswer>): void {
    this.onRequest(Methods.AgentCommandRun, handler);
  }

  /**
   * Your `[[agent_context]]` sources (Chad 0.8.84): `choices` answers
   * `provide/agentContext` as the user types (at most 50), `resolve` the
   * picked one's content (`agentContext/resolve`).
   */
  onAgentContext(handlers: {
    choices: (params: AgentContextQueryParams, signal: AbortSignal) => AgentContextChoice[] | null | Promise<AgentContextChoice[] | null>;
    resolve: (params: AgentContextResolveParams, signal: AbortSignal) => AgentContextContent | Promise<AgentContextContent>;
  }): void {
    this.onRequest(Methods.ProvideAgentContext, async (p: AgentContextQueryParams, signal: AbortSignal) => ({ items: (await handlers.choices(p, signal)) ?? [] }));
    this.onRequest(Methods.AgentContextResolve, handlers.resolve);
  }

  /**
   * `agent/beforeTool` (needs `subscribe = { agent_tools = true }` and the
   * `agent-hooks` permission, Chad 0.8.84). Answer within 2 s, or it counts
   * as `ask`; `null` is `ask` too.
   */
  onBeforeTool(handler: (params: AgentBeforeToolParams, signal: AbortSignal) => AgentToolVerdict | null | Promise<AgentToolVerdict | null>): void {
    this.onRequest(Methods.AgentBeforeTool, async (p: AgentBeforeToolParams, signal: AbortSignal) => (await handler(p, signal)) ?? null);
  }

  /**
   * `edits/propose`: a change to an open file for the user to accept or reject (Chad 0.8.84; needs
   * `edit_proposals = true` in `[program]`). The answer comes at once: shown, queued, or why not; how it
   * ends comes later to {@link onProposalResolved}.
   */
  proposeEdits(proposal: EditProposal): Promise<ProposeAnswer> {
    return this.request<ProposeAnswer>(Methods.EditsPropose, proposal);
  }

  /**
   * `panel/open`: one of your `[[panels]]` drawn from `view(state)` (Chad 0.8.84, `capabilities.uiKit`).
   * `panel.set(...)` changes the state and sends only what changed.
   */
  openPanel<S>(open: PanelOpenParams, state: S, view: (s: S) => UiNode): Promise<Panel<S>> {
    return this.#open(open, serving(state, view));
  }

  /** `panel/open` for `served`'s state. The same panel open already goes on with the new one. */
  async #open<S>(open: PanelOpenParams, { shared }: ServedPanel<S>): Promise<Panel<S>> {
    const first = shared.view(shared.state, 'computer');
    this.#listenPanels();
    const params = this.#outgoing(Methods.PanelOpen, { ...open, ui: first }, true) as { window?: number };
    shared.opening += 1;
    try {
      const { handle, window = params.window, on } = await this.request<{ handle: string; window?: number; on?: UiOn }>(Methods.PanelOpen, params);
      const was = this.#panels.of({ handle, window })?.retire();
      const panel = new Panel<S>(handle, shared, undefined, this.#panelSend, first, was, window, on);
      this.#panels.put(panel);
      return panel;
    } finally {
      shared.opening -= 1;
    }
  }

  /**
   * Serve `[[panels]]` entry `panel` when Chad opens it by itself (a side or bottom panel shown, a tab panel
   * from its command or back after a restart): each instance is drawn from `state` with `view` and sent at once on
   * `panel/visible`; `served.set(...)` redraws them all. For a tab per `key`: `servePanels`. `on`: `companion` for
   * the phone's own instance (`companion_layout = true`, Chad 0.8.106): draw what suits it.
   */
  servePanel<S>(panel: string, state: S, view: (s: S, on: UiOn) => UiNode): ServedPanel<S> {
    const served = serving(state, view);
    this.#serve(panel, (v) => served.attach(v, this.#panelSend));
    return served;
  }

  /**
   * Serve the tabs of `[[panels]]` entry `panel`, one state per `key`: `make(key, kept)` gives a key's state when
   * Chad shows its tab (its command, a restart of Chad or of your program), `kept` being what `panel.setState`
   * stored. Keep `make` quick and fill the state in later (`served.get(key)?.set(...)`). `openServed` opens one
   * yourself.
   */
  servePanels<S>(panel: string, make: (key: string, kept: unknown) => S, view: (s: S, on: UiOn) => UiNode): ServedPanels<S> {
    const served = new ServedPanels<S>(panel, make, view);
    this.#serve(panel, (v) => served.attach(v, this.#panelSend));
    return served;
  }

  /** Open (or bring forward) a tab of `servePanels`: `open.key`'s state is the served one. */
  openServed<S>(served: ServedPanels<S>, open: Omit<PanelOpenParams, 'panel' | 'ui'>): Promise<Panel<S>> {
    return this.#open({ ...open, panel: served.panel }, served.of(open.key ?? '', open.state));
  }

  readonly #panelSend = (method: string, params: unknown): void => this.notify(method, params);

  /** On `panel/visible` of `panel` for a handle not known yet, `attach` makes its panel, which draws. */
  #serve(panel: string, attach: (v: PanelVisibleParams) => Panel<any>): void {
    this.#listenPanels();
    this.onNotification(Methods.PanelVisible, (v: PanelVisibleParams) => {
      if (v?.panel === panel && v.visible && !this.#panels.of(v)) this.#panels.put(attach(v));
    });
  }

  /** `panel/setTitle`: a panel's title, icon, badge or unsaved dot. */
  setPanelTitle(params: PanelSetTitleParams): void {
    this.notify(Methods.PanelSetTitle, params);
  }

  /** `panel/visible`: one of your panels was shown, hidden or resized. */
  onPanelVisible(listener: (params: PanelVisibleParams) => void | Promise<void>): void {
    this.onNotification(Methods.PanelVisible, listener);
  }

  /**
   * `panel/event`: anything done in any of your panels, before stale events are dropped. Most plugins use
   * the panel's own handlers (`panel.onClick(...)`…) instead (Chad 0.8.84).
   */
  onPanelEvent(listener: (event: UiEvent) => void | Promise<void>): void {
    // An event that waits for an answer gets one from the listener.
    this.#listenPanels();
    this.onNotification(Methods.PanelEvent, listener);
  }

  /**
   * `panel/refused`: Chad didn't show an update (over a limit, or it couldn't read it) and keeps the panel's last
   * good tree. The SDK writes it to your log and sends the next update whole; hear it to show less. Chad 0.8.106
   * (`refused`).
   */
  onPanelRefused(listener: (params: PanelRefusedParams) => void | Promise<void>): void {
    this.#listenPanels();
    this.onNotification(Methods.PanelRefused, listener);
  }

  /** `panel/didClose`: one of your panels closed. */
  onPanelClosed(listener: (params: PanelDidCloseParams) => void | Promise<void>): void {
    this.onNotification(Methods.PanelDidClose, listener);
  }

  readonly #panels = new OpenPanels();
  #panelsHeard = false;

  /** Pass on what Chad says about panels opened or served here (once). */
  #listenPanels(): void {
    if (this.#panelsHeard) return;
    this.#panelsHeard = true;
    this.onNotification(Methods.PanelResync, (p) => this.#panels.of(p)?.resync());
    this.onNotification(Methods.PanelRefused, (p: PanelRefusedParams) => {
      log(`panel ${p?.handle}: Chad didn't show the last update: ${p?.message}`);
      this.#panels.of(p)?.refused();
    });
    this.onNotification(Methods.PanelEvent, (e: UiEvent) => {
      if (typeof e?.id !== 'string' || typeof e.kind !== 'string') return;
      const panel = this.#panels.of(e);
      if (panel) return panel.dispatch({ ...e, version: e.version ?? 0, seq: e.seq ?? 0 });
      // Heard by `onPanelEvent` only.
      if (e.ack) this.notify(Methods.PanelEventResult, { handle: e.handle, seq: e.seq, ...(e.window !== undefined ? { window: e.window } : {}) });
    });
    this.onRequest(Methods.PanelLoadMore, async (p: LoadMoreParams) => {
      const panel = this.#panels.of(p);
      if (!panel) throw new Error(`no open panel ${JSON.stringify(p?.handle)}`);
      return panel.loadMore(p);
    });
    this.onNotification(Methods.PanelDidClose, (p) => this.#panels.remove(p)?.markClosed());
  }

  /** `edits/withdraw`: your proposals named vanish, without a result. */
  withdrawEdits(which: WithdrawEditsParams): void {
    this.notify(Methods.EditsWithdraw, which);
  }

  /** `edits/didResolve`: how one of your proposals (or inline items with an `id`) ended. */
  onProposalResolved(listener: (params: ProposalResolvedParams) => void | Promise<void>): void {
    this.onNotification(Methods.EditsDidResolve, listener);
  }

  /** `edits/didShow`: an inline item with an `id` shows (needs `[program] inline.feedback`; Chad 0.8.96). */
  onSuggestionShown(listener: (params: DidShowParams) => void | Promise<void>): void {
    this.onNotification(Methods.EditsDidShow, listener);
  }

  /** `agent/afterTool`: a tool step ended (read-only). */
  onAfterTool(listener: (params: AgentAfterToolParams) => void | Promise<void>): void {
    this.onNotification(Methods.AgentAfterTool, listener);
  }

  /** The user picked a value of one of your `[[variables]]`. */
  onVariablesChanged(handler: (variables: Record<string, unknown>) => void | Promise<void>): void {
    this.onNotification(Methods.VariablesDidChange, (p: { variables?: Record<string, unknown> }) => handler(p?.variables ?? {}));
  }

  /** Called when Chad's `$/cancelRequest` arrives (the request's `signal` is aborted too). */
  onCancel(handler: (params: CancelRequestParams) => void): void {
    this.onNotification(Methods.CancelRequest, handler);
  }

  // ---------------------------------------------------------- lifecycle

  /** Runs after `initialize` params are stored and before the reply. */
  onInitialize(listener: (params: InitializeParams) => void | Promise<void>): void {
    this.#initListeners.push(listener);
  }

  onSettingsChange(listener: (settings: Record<string, unknown>) => void): void {
    this.#settingsListeners.push(listener);
  }

  /** Register cleanup (stop children, flush files). Runs on `shutdown`, `exit` or stdin closing, once. */
  onShutdown(cleanup: () => void | Promise<void>): void {
    this.#cleanups.push(cleanup);
  }

  #runCleanups(): Promise<void> {
    this.#cleaned ??= (async () => {
      for (const cleanup of this.#cleanups) {
        try {
          await cleanup();
        } catch (e) {
          log('cleanup failed:', e as Error);
        }
      }
    })();
    return this.#cleaned;
  }

  async #quit(): Promise<void> {
    if (this.#quitting) return;
    this.#quitting = true;
    await this.#runCleanups();
    this.exit(0);
  }

  // -------------------------------------------------- commands and tools

  /** Handle `command/execute` for a command id from `[[commands]]`. Answer when the work has started. */
  command(id: string, handler: CommandHandler): void {
    this.#commands.set(id, handler);
  }

  /** Handle an agent tool declared in `[[tools]]`. A string becomes a text result; a throw an error result. */
  tool(name: string, handler: ToolHandler): void {
    this.#tools.set(name, handler);
  }

  // ------------------------------------------------------------- UI

  /** Show, replace or (with `null`) remove a status-bar item. */
  status(id: string, item: Omit<StatusItem, 'id'> | null): void {
    this.notify(Methods.UiStatus, item === null ? { id, text: null } : { id, ...item });
  }

  /** Show, replace or (with `null`) hide a floating toolbar. */
  toolbar(id: string, toolbar: ToolbarSpec | null): void {
    this.notify(Methods.UiToolbar, toolbar === null ? { id, visible: false } : { id, visible: true, ...toolbar });
  }

  /** Output panel channels. */
  readonly output = {
    append: (channel: string, text: string, kind?: OutputKind): void =>
      this.notify(Methods.OutputAppend, { channel, text, ...(kind ? { kind } : {}) }),
    clear: (channel: string): void => this.notify(Methods.OutputClear, { channel }),
    show: (channel: string, focus?: boolean): void =>
      this.notify(Methods.OutputShow, { channel, ...(focus !== undefined ? { focus } : {}) }),
  };

  /** A message in the status bar. */
  message(level: MessageLevel, text: string): void {
    this.notify(Methods.UiNotify, { level, text, transient: true });
  }

  /**
   * A notification with buttons (VS Code's `showInformationMessage` & co.):
   * resolves with the chosen action's `value` (its title without one), or
   * null when dismissed, timed out, or Chad stopped your program first.
   * Actions are titles or `{ title, value?, primary? }`. Needs
   * `hostCapabilities.notify`. Don't put a timeout on the request: the user may take a while.
   */
  showMessage(
    level: MessageLevel,
    text: string,
    actions: Array<string | NotifyAction> = [],
    options: Omit<NotifyParams, 'level' | 'text' | 'actions'> = {},
  ): Promise<unknown> {
    const list = actions.map((a) => (typeof a === 'string' ? { title: a } : a));
    const params: NotifyParams = { level, text, ...(list.length ? { actions: list } : {}), ...options };
    return this.request(Methods.UiNotify, params);
  }

  /**
   * Show progress while `task` runs (VS Code's `withProgress`): `report`
   * takes a message and an absolute `percent`, or an `increment` added to
   * what was reported so far. With `cancellable`, the signal aborts when
   * the user presses Cancel. Ended however `task` ends. Needs
   * `hostCapabilities.progress`.
   */
  async withProgress<T>(
    options: Omit<ProgressBeginParams, 'token'> & { token?: string },
    task: (progress: { report(r: { message?: string; percent?: number; increment?: number }): void }, signal: AbortSignal) => Promise<T> | T,
  ): Promise<T> {
    const token = options.token ?? `progress-${++this.#progressNext}`;
    const abort = new AbortController();
    this.#progress.set(token, abort);
    let done = options.percent ?? 0;
    const { token: _t, ...rest } = options;
    this.notify(Methods.UiProgressBegin, { token, ...rest });
    const progress = {
      report: (r: { message?: string; percent?: number; increment?: number }): void => {
        let percent: number | undefined;
        if (r.percent !== undefined) percent = done = r.percent;
        else if (r.increment !== undefined) percent = done = Math.min(100, done + r.increment);
        this.notify(Methods.UiProgressReport, { token, ...(r.message !== undefined ? { message: r.message } : {}), ...(percent !== undefined ? { percent } : {}) });
      },
    };
    try {
      return await task(progress, abort.signal);
    } finally {
      this.#progress.delete(token);
      this.notify(Methods.UiProgressEnd, { token });
    }
  }

  /** Ask the user to pick one item: its `value`, or null when cancelled. */
  pick(title: string, items: PickItem[], placeholder?: string): Promise<unknown> {
    return this.request(Methods.PickerOpen, { title, items, ...(placeholder ? { placeholder } : {}) });
  }

  /**
   * Secrets (API keys, tokens, passwords) Chad keeps for this plugin, in an
   * owner-only folder; other plugins can't read them and Chad never logs
   * them. Names: 1–64 of `A–Z a–z 0–9 _ . -`; values up to 64 KiB. Needs
   * `hostCapabilities.secrets`.
   */
  readonly secrets = {
    /** The saved value, or null when there's none. */
    get: async (name: string): Promise<string | null> => {
      const r = await this.request<SecretsGetResult | null>(Methods.SecretsGet, { name });
      return r?.value ?? null;
    },
    set: async (name: string, value: string): Promise<void> => {
      await this.request(Methods.SecretsSet, { name, value });
    },
    /** Forget it (fine when there's none). */
    delete: async (name: string): Promise<void> => {
      await this.request(Methods.SecretsDelete, { name });
    },
    /** Ask the user in a masked field; saved under `name` unless `save: false`. Null: cancelled. */
    prompt: async (name: string, options: Omit<SecretsPromptParams, 'name'> = {}): Promise<string | null> => {
      const r = await this.request<SecretsPromptResult | null>(Methods.SecretsPrompt, { name, ...options });
      return r?.value ?? null;
    },
  };

  /**
   * Accounts (Chad 0.8.84): a token for an account the user signed in to
   * in Chad and allowed you, so you never run a sign-in or keep a token.
   * Needs the `accounts:<provider>` permission (`accounts:github`); see
   * `hostCapabilities.accounts` for the providers. Keep tokens in memory
   * only and ask again rather than storing them.
   */
  readonly auth = {
    /**
     * A session covering `scopes`, or null (`mode: 'silent'`, the default:
     * not allowed yet). With `mode: 'ask'` a request that needs the user
     * rejects with `-32014` (`accountsReason(e)`: `needsConsent` /
     * `needsSignIn`) while Chad asks; ask again after `onDidChangeSessions`.
     * `refresh: true` when the service answered 401.
     */
    getSession: async (provider: string, scopes: string[] = [], options: Omit<GetSessionParams, 'provider' | 'scopes'> = {}): Promise<AuthSession | null> => {
      return this.request<AuthSession | null>(Methods.AuthGetSession, { provider, scopes, ...options });
    },
    /** The accounts of `provider` the user allowed you (never tokens). */
    getAccounts: async (provider: string): Promise<AccountEntry[]> => {
      return (await this.request<AccountEntry[] | null>(Methods.AuthGetAccounts, { provider })) ?? [];
    },
    /**
     * Offer the key you kept for a key provider (`openrouter`, `anthropic`,
     * `openai`, `gemini`) to Chad. Chad asks the user once per plugin and
     * provider (later offers answer false at once). True: it's now their
     * account in Chad's vault and `getSession(provider)` gives it back as
     * `accessToken`: delete your copy. False: keep using yours.
     */
    offerKey: async (provider: string, key: string, label?: string): Promise<boolean> => {
      const r = await this.request<{ accepted?: boolean } | null>(Methods.AuthOfferKey, label === undefined ? { provider, key } : { provider, key, label });
      return r?.accepted === true;
    },
    /** Sessions changed (allowed, removed, signed out, renewed): drop removed ids, ask again for changed ones. */
    onDidChangeSessions: (listener: (change: DidChangeSessionsParams) => void): void => {
      this.#sessionListeners.push(listener);
    },
    /**
     * Your `[[auth_providers]] kind = "program"` provider's sign-in (Chad 0.8.84; 10 minutes): run it, call
     * `showSignIn` for what the user must open or enter, and answer the tokens. Chad keeps them in its vault and
     * hands them only to plugins the user allowed. Throw to end it ("cancelled" / "denied" read as such). Never log tokens.
     */
    onSignIn: (handler: (params: ProvideSignInParams, signal: AbortSignal) => ProvidedTokens | Promise<ProvidedTokens>): void => {
      this.onRequest(Methods.ProvideAuthSignIn, async (p: ProvideSignInParams, signal: AbortSignal) => handler(p, signal));
    },
    /** Renew a grant with its refresh token within 30 s; throwing marks the account "needs sign-in". */
    onRefresh: (handler: (params: ProvideRefreshParams, signal: AbortSignal) => ProvidedTokens | Promise<ProvidedTokens>): void => {
      this.onRequest(Methods.ProvideAuthRefresh, async (p: ProvideRefreshParams, signal: AbortSignal) => handler(p, signal));
    },
    /** The user signed out: revoke what you can (Chad deleted the tokens already and doesn't wait). */
    onSignOut: (handler: (params: ProvideSignOutParams, signal: AbortSignal) => void | Promise<void>): void => {
      this.onRequest(Methods.ProvideAuthSignOut, async (p: ProvideSignOutParams, signal: AbortSignal) => {
        await handler(p, signal);
        return null;
      });
    },
    /** During `onSignIn`: Chad's sign-in card shows `url` (https; its host in bold), `code` large and `message` quoted. */
    showSignIn: async (params: ShowSignInParams): Promise<void> => {
      await this.request(Methods.AuthShowSignIn, params);
    },
  };

  /** Ask for a line of text: the string, or null when cancelled. `secret: true` masks it. */
  input(title: string, options: Omit<InputParams, 'title'> = {}): Promise<string | null> {
    return this.request(Methods.UiInput, { title, ...options });
  }

  /** The system file chooser. */
  chooseFiles(options: OpenFileParams = {}): Promise<OpenFileResult | null> {
    return this.request(Methods.UiOpenFile, options);
  }

  /** Open a picker; resolves with the pick, or null. Add rows with `pickerItems`. */
  openPicker(params: PickerOpenParams): Promise<PickerResult | null> {
    return this.request(Methods.PickerOpen, params);
  }

  /** Add rows to your open picker. Send batches, not one row each. */
  pickerItems(id: string, items: PickerItem[], options: Omit<PickerItemsParams, 'id' | 'items'> = {}): void {
    this.notify(Methods.PickerItems, { id, items, ...options });
  }

  closePicker(id: string): void {
    this.notify(Methods.PickerClose, { id });
  }

  /** Answer `picker/query` for a `live` picker (return rows, or null after sending them with `pickerItems`). */
  onPickerQuery(id: string, handler: PickerQueryHandler): void {
    this.#pickerQueries.set(id, handler);
  }

  /** Answer `picker/preview` for a picker opened with `preview: true`. */
  onPickerPreview(id: string, handler: PickerPreviewHandler): void {
    this.#pickerPreviews.set(id, handler);
  }

  // ------------------------------------------------------------ editor

  /** Open a file in the editor (0-based line, column in characters). */
  openFile(path: string, line?: number, col?: number): Promise<null> {
    return this.request(Methods.EditorOpen, { path, ...(line !== undefined ? { line } : {}), ...(col !== undefined ? { col } : {}) });
  }

  openText(title: string, text: string, options: { language?: string; line?: number } = {}): Promise<null> {
    return this.request(Methods.EditorOpenText, { title, text, ...options });
  }

  /**
   * Show places in a box under the cursor's line, without leaving the file
   * (Chad 0.8.96). False: nothing could be shown.
   */
  async peek(title: string, places: PeekPlace[]): Promise<boolean> {
    const result = await this.request<{ shown?: boolean } | null>(Methods.EditorPeek, { title, places });
    return result?.shown ?? false;
  }

  openEditorPicker(params: EditorOpenPickerParams): Promise<null> {
    return this.request(Methods.CommandsExecute, params);
  }

  saveAll(): Promise<null> {
    return this.request(Methods.EditorSaveAll, {});
  }

  /** Read a document open in Chad (unsaved edits included), or null when it isn't open. */
  document(path: string): Promise<EditorDocumentResult | null> {
    return this.request(Methods.EditorDocument, { path });
  }

  /** Send an LSP request to the language server Chad runs for an open document. */
  languageServerRequest(params: LanguageServerRequestParams): Promise<LanguageServerRequestResult> {
    return this.request(Methods.LanguageServerRequest, params);
  }

  /** Send a language server a notification (`languageServer/notify`); rejects when Chad refused it. */
  languageServerNotify(params: LanguageServerNotifyParams): Promise<null> {
    return this.request(Methods.LanguageServerNotify, params);
  }

  /**
   * Server messages your `[[language_servers]] forward` names. For a
   * server request (`message.id` set) what you return (or throw) is the
   * server's answer; for a notification it's ignored.
   */
  onLanguageServerMessage(handler: (message: LanguageServerMessage, signal?: AbortSignal) => unknown | Promise<unknown>): void {
    this.onRequest(Methods.LanguageServerDidReceive, (p, signal) => handler(p, signal));
    this.onNotification(Methods.LanguageServerDidReceive, (p) => void handler(p));
  }

  /** Commands your `[[language_servers]] client_commands` names (from code lenses and code actions). Throw to show an error. */
  onClientCommand(handler: (command: LanguageServerClientCommand, signal: AbortSignal) => unknown | Promise<unknown>): void {
    this.onRequest(Methods.LanguageServerClientCommand, (p, signal) => handler(p, signal));
  }

  /** Start a debug session (`debug/start`); the running ones stop first unless `keepOthers`. */
  debugStart(params: DebugStartParams): Promise<null> {
    return this.request(Methods.DebugStart, params);
  }

  /** Any DAP request to a session's adapter (default: the one shown); resolves to its response body, rejects with its error. Needs `hostCapabilities.debug`. */
  debugRequest(command: string, args: Record<string, unknown> = {}, session?: number): Promise<unknown> {
    const params: DebugCustomRequestParams = { command, arguments: args, ...(session !== undefined ? { session } : {}) };
    return this.request(Methods.DebugCustomRequest, params);
  }

  /** Every breakpoint (0-based lines). */
  debugBreakpoints(): Promise<DebugBreakpointList> {
    return this.request(Methods.DebugBreakpoints, {});
  }

  /** Add (or change: same line) and remove breakpoints; every entry is tried, `failed` lists the others. */
  debugSetBreakpoints(params: DebugSetBreakpointsParams): Promise<DebugSetBreakpointsResult> {
    return this.request(Methods.DebugSetBreakpoints, params);
  }

  /** A line in the debug console. */
  async debugConsole(text: string, category?: DebugConsoleParams['category'], session?: number): Promise<void> {
    await this.request(Methods.DebugConsole, { text, ...(category ? { category } : {}), ...(session !== undefined ? { session } : {}) });
  }

  /** A session of your adapters started (all sessions with `[process] debug_events`). */
  onDebugDidStart(listener: (params: DebugDidStartParams) => void): void {
    this.onNotification(Methods.DebugDidStart, listener);
  }

  /** A session ended. */
  onDebugDidTerminate(listener: (params: DebugDidTerminateParams) => void): void {
    this.onNotification(Methods.DebugDidTerminate, listener);
  }

  /** A session paused. */
  onDebugStopped(listener: (params: DebugStoppedParams) => void): void {
    this.onNotification(Methods.DebugStopped, listener);
  }

  /** An adapter event your `[[debug_adapters]] forward_events` names. */
  onDebugEvent(listener: (params: DebugEventParams) => void): void {
    this.onNotification(Methods.DebugEvent, listener);
  }

  /** Breakpoints changed (`[process] debug_events`): all of them. */
  onDebugBreakpointsChanged(listener: (params: DebugBreakpointList) => void): void {
    this.onNotification(Methods.DebugBreakpointsChanged, listener);
  }

  /**
   * Fill in a configuration before it launches (`[[debug_adapters]]
   * resolve = true`): return it (changed or not), or `null` to cancel.
   * Variables are expanded after you answer.
   */
  onResolveDebugConfiguration(handler: (params: DebugResolveConfigurationParams, signal: AbortSignal) => DebugConfiguration | null | Promise<DebugConfiguration | null>): void {
    this.onRequest(Methods.DebugResolveConfiguration, (p, signal) => handler(p, signal));
  }

  /**
   * Edit an open document. `version` is the one your edits were computed
   * against: another version is refused (`reason: "stale"`). Throws
   * a `RemoteError` (-32602) for edits that overlap or lie outside the text.
   */
  applyEdit(path: string, version: number | undefined, edits: TextEdit[]): Promise<ApplyEditResult> {
    const params: ApplyEditParams = { path, ...(version !== undefined ? { version } : {}), edits };
    return this.request(Methods.EditorApplyEdit, params);
  }

  /**
   * Edit several files, open or not, and create, rename or delete files,
   * all or nothing (`workspace/applyEdit`). Chad asks the user first when
   * it touches files that aren't open; nothing is applied on a `stale`
   * version or anything else that doesn't fit. Needs `hostCapabilities.workspaceEdit`.
   */
  applyWorkspaceEdit(edit: WorkspaceEdit): Promise<WorkspaceEditResult> {
    return this.request(Methods.WorkspaceApplyEdit, edit);
  }

  /** Replace your decoration set `set` on `path`. Pass the version you computed them for. */
  setDecorations(path: string, version: number | undefined, set: string, decorations: Decoration[]): void {
    this.notify(Methods.DecorationsSet, { path, ...(version !== undefined ? { version } : {}), set, decorations });
  }

  /**
   * Change part of your set `set` on `path`: items whose `id` matches one
   * in `decorations` are replaced, new ids added, ids in `remove` removed;
   * the rest stay. Needs `hostCapabilities.decorationUpdates`.
   */
  updateDecorations(path: string, version: number | undefined, set: string, change: { decorations?: Decoration[]; remove?: string[] }): void {
    const params: UpdateDecorationsParams = {
      path,
      ...(version !== undefined ? { version } : {}),
      set,
      ...(change.decorations?.length ? { decorations: change.decorations } : {}),
      ...(change.remove?.length ? { remove: change.remove } : {}),
    };
    this.notify(Methods.DecorationsUpdate, params);
  }

  /**
   * Mark an open buffer modified without changing its text (state you keep
   * changed, such as a notebook's outputs): `:w` and the close prompt then
   * save it. Cleared when it's saved. Needs `hostCapabilities.markModified`.
   */
  markModified(path: string, version?: number): Promise<MarkModifiedResult> {
    return this.request(Methods.EditorMarkModified, { path, ...(version !== undefined ? { version } : {}) });
  }

  /** Run a command (another plugin's, such as `browser.open`, or an editor action); rejects when there's no such command. */
  runCommand(command: string, args?: unknown): Promise<null> {
    return this.request(Methods.CommandsExecute, { command, ...(args !== undefined ? { args } : {}) });
  }

  /**
   * Run a shell line through Chad (`task/run`): its output goes to an
   * Output channel with a Stop button, rows whose `task` is `key` spin and
   * get Stop, and it ends with the window. Needs `capabilities.tasks`.
   */
  runTask(params: TaskRunParams): Promise<TaskRunResult> {
    return this.request(Methods.TaskRun, params);
  }

  /** Stop your task `key` and what it started; whether it was running. */
  async stopTask(key: string): Promise<boolean> {
    const r = (await this.request(Methods.TaskStop, { key })) as { stopped: boolean };
    return r.stopped;
  }

  /** Your tasks still running in this window. */
  async listTasks(): Promise<TaskInfo[]> {
    const r = (await this.request(Methods.TaskList, {})) as { tasks: TaskInfo[] };
    return r.tasks;
  }

  /** One of your tasks ended (`task/exited`). */
  onTaskExited(listener: (params: TaskExitedParams) => void): void {
    this.onNotification(Methods.TaskExited, listener);
  }

  /**
   * Open an interactive terminal in the panel (`terminal/create`): a REPL,
   * the user's shell with your environment. The user types into it too.
   * The same key again is the same terminal (shown again) unless
   * `restart`. Needs `capabilities.terminals`.
   */
  createTerminal(params: TerminalCreateParams): Promise<TerminalCreateResult> {
    return this.request(Methods.TerminalCreate, params);
  }

  /**
   * Type `text` into your terminal `key` and press Enter (`newline: false`
   * not to). Several lines go as one bracketed paste when the program
   * takes it; `bracketed` decides it yourself.
   */
  async sendToTerminal(key: string, text: string, options: Omit<TerminalSendParams, 'key' | 'text'> = {}): Promise<void> {
    await this.request(Methods.TerminalSend, { key, text, ...options });
  }

  /** Bring your terminal `key` to the front (with the keys if `focus`); whether it's open. */
  async showTerminal(key: string, focus = false): Promise<boolean> {
    const r = (await this.request(Methods.TerminalShow, { key, focus })) as { shown: boolean };
    return r.shown;
  }

  /** Close your terminal `key` and what runs in it; whether it was open. */
  async closeTerminal(key: string): Promise<boolean> {
    const r = (await this.request(Methods.TerminalClose, { key })) as { closed: boolean };
    return r.closed;
  }

  /** Your terminals still open in this window (say after your program restarted). */
  async listTerminals(): Promise<TerminalInfo[]> {
    const r = (await this.request(Methods.TerminalList, {})) as { terminals: TerminalInfo[] };
    return r.terminals;
  }

  /** One of your terminals ended (`terminal/exited`): its program exited, or the user closed it. */
  onTerminalExited(listener: (params: TerminalExitedParams) => void): void {
    this.onNotification(Methods.TerminalExited, listener);
  }

  /** Set a context key from your manifest's `[[contexts]]` (`when` rules see it as `<plugin id>.<key>`): true/false, or text, a number or a list rules compare; null turns it off. */
  setContext(key: string, value: ContextValue): void {
    this.notify(Methods.ContextSet, { key, value });
  }

  /** Set variables your manifest reads as `${var:<plugin id>.<name>}` (`variables/set`): a language server's settings, test runner and debugger candidates and arguments. `null` removes one. */
  setVariables(variables: Record<string, string | null>): void {
    this.notify(Methods.VariablesSet, { variables });
  }

  /** Change the environment of the user's new terminals, tasks, test runs and debug sessions in this project (`environment/set`): a venv's `VIRTUAL_ENV` and `PATH` (`{ value, op: 'prepend' }`). `null` removes one; `clear` drops all you set before. Needs `hostCapabilities.environment`. */
  setEnvironment(variables: Record<string, { value: string; op?: 'replace' | 'prepend' | 'append'; separator?: string } | null>, options: { clear?: boolean; description?: string } = {}): void {
    this.notify(Methods.EnvironmentSet, { variables, ...(options.clear ? { clear: true } : {}), ...(options.description !== undefined ? { description: options.description } : {}) });
  }

  clearDecorations(path: string, set: string): void {
    this.setDecorations(path, undefined, set, []);
  }

  /** Replace your diagnostics (set `set`, default `default`) for `path`. */
  publishDiagnostics(path: string, version: number | undefined, diagnostics: Diagnostic[], set?: string): void {
    this.notify(Methods.DiagnosticsPublish, {
      path,
      ...(version !== undefined ? { version } : {}),
      ...(set !== undefined ? { set } : {}),
      diagnostics,
    });
  }

  // ------------------------------------------------------------- surfaces

  /** Open a surface your program draws: a tab (default), a `block` (show it with a block decoration naming it) or the `panel`. */
  createSurface(params: SurfaceCreateParams): Promise<SurfaceCreateResult> {
    return this.request(Methods.SurfaceCreate, params);
  }

  /** Change what Chad draws around one of your surfaces (`dirty`, title…). Send only what changed. */
  updateSurface(params: SurfaceUpdateParams): void {
    this.notify(Methods.SurfaceUpdate, params);
  }

  /** Chad opened a surface of yours for a file (`[[surfaces]] files`) or a view: draw it like one you created. */
  onSurfaceOpen(listener: (params: SurfaceOpenParams) => void): void {
    this.onNotification(Methods.SurfaceOpen, listener);
  }

  /** `:w` on a file's surface: write it to `params.path`. Throw to keep it unsaved (the user sees the message). */
  onSurfaceSave(handler: (params: SurfaceSaveParams, signal: AbortSignal) => void | Promise<void>): void {
    this.onRequest(Methods.SurfaceSave, async (p, signal) => {
      await handler(p, signal);
      return null;
    });
  }

  /** `:e!` on a file's surface: drop its unsaved changes. */
  onSurfaceRevert(listener: (params: { surface: string }) => void): void {
    this.onNotification(Methods.SurfaceRevert, listener);
  }

  // -------------------------------------------------------- text providers

  /** `[[documents]]`: turn a file into the text of a buffer. Throw to refuse (the buffer stays empty and is never written). */
  onDocumentRead(handler: (params: ReadDocumentParams, signal: AbortSignal) => ReadDocumentResult | Promise<ReadDocumentResult>): void {
    this.onRequest(Methods.DocumentRead, (p, signal) => handler(p, signal));
  }

  /** `[[documents]]`: turn a buffer's text back into the file's content. Throw to refuse (the file is left as it is). */
  onDocumentWrite(handler: (params: WriteDocumentParams, signal: AbortSignal) => WriteDocumentResult | Promise<WriteDocumentResult>): void {
    this.onRequest(Methods.DocumentWrite, (p, signal) => handler(p, signal));
  }

  // ------------------------------------------------------------------ tests

  /** `[[test_runners]] format = "plugin"`: a run ended; answer each test's result. Throw to fall back to the exit code. */
  onTestParse(handler: (params: TestParseParams, signal: AbortSignal) => TestParseResult | Promise<TestParseResult>): void {
    this.onRequest(Methods.TestParse, (p, signal) => handler(p, signal));
  }

  /** `[test_runners.discovery] program = true`: find the tests of `params.files` (or the whole project). Throw to keep what Chad found last. */
  onTestsDiscover(handler: (params: TestsDiscoverParams, signal: AbortSignal) => TestsDiscoverResult | Promise<TestsDiscoverResult>): void {
    this.onRequest(Methods.TestsDiscover, (p, signal) => handler(p, signal));
  }

  /** Ask Chad to find tests again (`tests/changed`): these files, or (none) the whole project. */
  testsChanged(params: TestsChangedParams = {}): void {
    this.notify(Methods.TestsChanged, params);
  }

  /** Show a file's line coverage (`coverage/publish`); `null` clears it. Lines are 0-based. */
  publishCoverage(path: string, lines: CoverageLines | null, source?: string): void {
    const params: CoveragePublishParams = { path, lines, ...(source !== undefined ? { source } : {}) };
    this.notify(Methods.CoveragePublish, params);
  }

  /** Have Chad read an LCOV or Cobertura report and show it (`coverage/load`). */
  loadCoverage(params: CoverageLoadParams): void {
    this.notify(Methods.CoverageLoad, params);
  }

  // ------------------------------------------------------------------ views

  /**
   * `[[views]] kind = "tree"`: the rows of `view` under `parent` (undefined: the top level).
   * Return the rows, or `{ items: [], welcome: { text, buttons } }` for what an empty view shows.
   */
  onViewChildren(view: string, handler: (parent: string | undefined, signal: AbortSignal) => TreeItem[] | ViewChildrenResult | Promise<TreeItem[] | ViewChildrenResult>): void {
    this.#views.set(view, handler);
    if (this.#views.size === 1) {
      this.onRequest(Methods.ViewChildren, async (p: ViewChildrenParams, signal) => {
        const h = this.#views.get(p?.view);
        if (!h) throw new PluginError(`no view ${p?.view}`);
        const r = await h(p.parent, signal);
        return Array.isArray(r) ? { items: r } : r;
      });
    }
  }

  /** A view's badge, message and header buttons; each call replaces the last whole (`view/update`). */
  updateView(params: ViewUpdateParams): void {
    this.notify(Methods.ViewUpdate, params);
  }

  /** The user ticked or cleared a row's checkbox (`view/didCheck`). */
  onViewCheck(listener: (params: ViewDidCheckParams) => void): void {
    this.onNotification(Methods.ViewDidCheck, listener);
  }

  /** A view was shown or hidden. */
  onViewVisible(listener: (params: ViewVisibleParams) => void): void {
    this.onNotification(Methods.ViewVisible, listener);
  }

  /** Rows of `view` changed (`item`'s children; omit it for all): Chad asks again for what's shown. */
  refreshView(view: string, item?: string): void {
    this.notify(Methods.ViewRefresh, { view, ...(item !== undefined ? { item } : {}) });
  }

  // ------------------------------------------------------------- services

  /**
   * Call `method` of `service`, provided by a plugin you list in
   * `[plugin] requires` / `optional`. Resolves with the provider's answer;
   * rejects with a `RemoteError` (`isServiceUnavailable(e)` when no provider
   * is there: degrade).
   */
  serviceRequest<T = unknown>(service: string, method: string, params?: unknown, options: { version?: number; timeoutMs?: number } & RequestOptions = {}): Promise<T> {
    const { version, timeoutMs, ...request } = options;
    const p: ServiceRequestParams = { service, method, ...(params !== undefined ? { params } : {}), ...(version !== undefined ? { version } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
    return this.request<T>(Methods.ServiceRequest, p, request);
  }

  /**
   * The services you can call (Chad 0.8.84), each with its provider and
   * version; `{ all: true }`: every service here, saying whether you can
   * (`callable`, `why`). `{ schemas: true }` adds their schemas.
   */
  serviceList(params: ServiceListParams = {}, options: RequestOptions = {}): Promise<ServiceList> {
    return this.request<ServiceList>(Methods.ServiceList, params, options);
  }

  /** A message to the provider of `service` (after a first `serviceRequest`). */
  serviceNotify(service: string, method: string, params?: unknown): void {
    this.notify(Methods.ServiceNotify, { service, method, ...(params !== undefined ? { params } : {}) });
  }

  /** Messages from providers (`provider` set) or, for a provider, from callers (`caller` set). */
  onServiceNotify(listener: (params: ServiceNotifyParams) => void): void {
    this.#serviceNotifyListeners.push(listener);
  }

  /** The other side's program ended (`caller` to a provider; `provider`, `service` to a caller). */
  onServiceEnded(listener: (params: ServiceEndedParams) => void): void {
    this.#serviceEndedListeners.push(listener);
  }

  /** Provide `id` (declared in `[[services]]`): answer each `service/call`. Throw a `PluginError` to fail one. */
  service(id: string, handler: ServiceHandler): void {
    this.#services.set(id, handler);
  }

  /** A provider's message to `caller`, a plugin using your service now. */
  notifyCaller(caller: string, method: string, params?: unknown, service?: string): void {
    this.notify(Methods.ServiceNotify, { caller, method, ...(service !== undefined ? { service } : {}), ...(params !== undefined ? { params } : {}) });
  }

  /**
   * The folder was trusted while you run (`workspace/didChangeTrust`, Chad
   * 0.8.84): start what you held back. Only grants come: when trust is
   * removed Chad restarts you with `trusted` false.
   */
  onTrustChanged(listener: (trusted: boolean) => void): void {
    this.#trustListeners.push(listener);
  }

  /**
   * Ask the user to trust the folder (`workspace/requestTrust`, Chad
   * 0.8.84): Chad shows its question with `reason` under it ("wants to run
   * `go generate` tasks"). Once per session; later calls answer the
   * current state at once. Resolves to whether it's trusted now.
   */
  async requestTrust(reason: string): Promise<boolean> {
    if (this.trusted) return true;
    const r = await this.request<{ trusted: boolean }>(Methods.WorkspaceRequestTrust, { reason });
    this.trusted = r?.trusted ?? this.trusted;
    return this.trusted;
  }

  /** Chad's theme, now and whenever it changes (registering one asks Chad for `theme/didChange`). Register before `listen`. */
  onTheme(listener: (params: ThemeParams) => void): void {
    this.#themeListeners.push(listener);
    if (this.theme) listener(this.theme);
  }

  // ----------------------------------------------------- documents, lenses

  onDidOpen(listener: (params: DidOpenParams) => void): void {
    this.#openListeners.push(listener);
  }

  onDidSave(listener: (params: DidSaveParams) => void): void {
    this.#saveListeners.push(listener);
  }

  onDidClose(listener: (params: DidCloseParams) => void): void {
    this.#closeListeners.push(listener);
  }

  /** The file editor in front changed (`[process] active_editor = true`); no `path`: none of yours. Also sent once after `initialize`. */
  onActiveEditor(listener: (params: ActiveEditorParams) => void): void {
    this.#activeListeners.push(listener);
  }

  /** Files you watch changed on disk (`[process] watch`, `watchFiles`; Chad 0.8.66). `overflow`: look again at everything you watch. */
  onFilesChanged(listener: (params: FilesDidChangeParams) => void): void {
    this.onNotification(Methods.FilesDidChange, listener);
  }

  /** Hear about files matching `globs` too (relative to the project folder); the same `id` replaces that watch. Rejects a bad pattern. */
  watchFiles(id: string, globs: string[]): Promise<null> {
    return this.request(Methods.FilesWatch, { id, globs });
  }

  /** Mark files in the file tree and on tabs (`files/decorate`): a badge, a color, a tooltip, struck through or faded, a dot on the folders above (`propagate`). `replace`: set `set` becomes exactly these; otherwise merged in (a decoration with only `path` removes that file's mark). Needs `hostCapabilities.fileDecorations`. */
  decorateFiles(set: string, decorations: FileDecoration[], options: { replace?: boolean } = {}): void {
    this.notify(Methods.FilesDecorate, { set, decorations, ...(options.replace ? { replace: true } : {}) });
  }

  /** Remove every mark of set `set`. */
  clearFileDecorations(set: string): void {
    this.notify(Methods.FilesDecorate, { set, decorations: [], replace: true });
  }

  /** Stop watch `id`. */
  unwatchFiles(id: string): Promise<null> {
    return this.request(Methods.FilesUnwatch, { id });
  }

  /** The file editor in front's selections changed (`[process] selection_events = true`); throttled, the last always comes. */
  onSelectionChange(listener: (params: DidChangeSelectionParams) => void): void {
    this.onNotification(Methods.EditorDidChangeSelection, listener);
  }

  /** The lines the file editor in front shows changed (`[process] visible_ranges = true`). */
  onVisibleRangesChange(listener: (params: DidChangeVisibleRangesParams) => void): void {
    this.onNotification(Methods.EditorDidChangeVisibleRanges, listener);
  }

  /** Set the selections of the file editor in front (a selection becomes Visual mode, a cursor Normal mode). Not applied: `reason` `notActive` or `stale`. */
  setSelection(params: SetSelectionParams): Promise<SelectionResult> {
    return this.request(Methods.EditorSetSelection, params);
  }

  /** Scroll the file editor in front so `range` of `path` shows; the cursor stays. */
  reveal(path: string, range: Range, at?: RevealAt): Promise<SelectionResult> {
    return this.request(Methods.EditorReveal, { path, range, ...(at ? { at } : {}) });
  }

  /** `[process] scope = "app"`: a window opened. */
  onWindowOpen(listener: (params: WindowDidOpenParams) => void): void {
    this.onNotification(Methods.WindowDidOpen, listener);
  }

  /** `[process] scope = "app"`: a window closed. */
  onWindowClose(listener: (params: WindowDidCloseParams) => void): void {
    this.onNotification(Methods.WindowDidClose, listener);
  }

  /** The window gained or lost focus (`window/didChangeFocus`; needs `[program] subscribe = { window_focus = true }`; Chad 0.8.84). */
  onWindowFocus(listener: (params: WindowDidChangeFocusParams) => void): void {
    this.onNotification(Methods.WindowDidChangeFocus, listener);
  }

  /** Answer `document/codeLens` (needs `[process] code_lens`). Compute quickly. */
  onCodeLens(handler: CodeLensHandler): void {
    this.onRequest(Methods.DocumentCodeLens, async (p, signal) => (await handler(p, signal)) ?? []);
  }

  /**
   * Give inline completions, ghost text after the cursor (needs `[process] inline_completion`). Return the
   * suggestions, the best first (a string: one inserted at the cursor), or null for none. Chad asks once typing
   * pauses and cancels a request it no longer wants (`signal` aborts): answer fast, within 5 seconds.
   */
  onInlineCompletion(handler: InlineCompletionHandler): void {
    this.onRequest(Methods.DocumentInlineCompletion, async (p: InlineCompletionParams, signal): Promise<InlineCompletionList | null> => {
      const r = await handler(p, signal);
      if (r === null || r === undefined) return null;
      if (typeof r === 'string') return r ? { items: [{ insertText: r }] } : null;
      return Array.isArray(r) ? { items: r } : r;
    });
  }

  /** Answer `document/hover` rewrites (needs `[process] hover`): replacement contents, or null to keep the original. */
  onHover(handler: HoverHandler): void {
    const first = !this.#hoverRewrite && !this.#hoverSection;
    this.#hoverRewrite = handler;
    if (first) this.#installHover();
  }

  /**
   * Answer hovers with a section of your own (needs `[process] hover_provide`): shown alone when no language
   * server has a hover, else under it. A string is Markdown; null adds nothing. Answer within 3 seconds.
   */
  onHoverSection(handler: HoverSectionHandler): void {
    const first = !this.#hoverRewrite && !this.#hoverSection;
    this.#hoverSection = handler;
    if (first) this.#installHover();
  }

  #installHover(): void {
    this.onRequest(Methods.DocumentHover, async (p: HoverParams, signal) => {
      if (p.hover !== undefined) return this.#hoverRewrite ? this.#hoverRewrite(p, signal) : null;
      if (!this.#hoverSection) return null;
      const s = await this.#hoverSection(p, signal);
      return typeof s === 'string' ? (s.trim() ? { contents: { kind: 'markdown', value: s } } : null) : s;
    });
  }
}

/** Create a plugin and, unless `listen: false`, start it on stdin/stdout. */
export function createPlugin(options: PluginOptions & { listen?: boolean }): Plugin {
  const plugin = new Plugin(options);
  if (options.listen !== false) plugin.listen();
  return plugin;
}
