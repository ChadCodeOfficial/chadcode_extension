// Chad plugin program protocol: every message, its params and its result.
// Checked against the Rust protocol types by `cargo test -p chad-plugin` (docs_tests).
//
// Everything is camelCase on the wire, exactly as documented in Chad's
// plugin protocol reference (`chad plugin docs`). Optional fields may be
// left out; send only what you need.

/** This protocol's version, sent in `initialize`. */
export const PROTOCOL_VERSION = 1;

/** JSON-RPC error codes used by the protocol. */
export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** A command or request that failed; the message is meant for the user. */
  CommandFailed: -32000,
  /** `service/request`: no plugin you depend on provides the service here (message starts with `service unavailable`). */
  ServiceUnavailable: -32010,
  /** `service/request`: Chad gave up on it (`data.reason`: `timeout`, `ended`, `stopped`, `busy`, `tooLarge`). */
  ServiceFailed: -32011,
  /** A request outside your `[plugin] permissions` (`data.permission` names it; Chad 0.8.84). */
  PermissionDenied: -32012,
  /** Refused because the project is a restricted folder (`data: { reason: 'restricted', what }`; the message is the sentence the user sees; Chad 0.8.84). */
  Restricted: -32013,
  /** `auth/getSession` with `ask` or `new` gave no session (`data: { reason }`: `needsConsent`, `needsSignIn`, `declined`, `unavailable`, `locked`…; Chad 0.8.84). */
  Accounts: -32014,
  /** A virtual file's provider failed (`fs/*`, `vfs/*`; `data: { kind, uri? }`; Chad 0.8.84). */
  FileSystem: -32015,
  /** `service/request`: you cancelled it. */
  Cancelled: -32800,
} as const;

/** Every protocol method, in both directions (see the comments for who sends it). */
export const Methods = {
  // Lifecycle (host to plugin)
  Initialize: 'initialize',
  Shutdown: 'shutdown',
  Exit: 'exit',
  CancelRequest: '$/cancelRequest',
  SettingsDidChange: 'settings/didChange',
  // Host to plugin
  CommandExecute: 'commands/execute',
  /** A `program = true` `[[agent_commands]]` entry was sent (Chad 0.8.84). */
  AgentCommandRun: 'agentCommands/run',
  /** `@prefix:` choices as the user types (Chad 0.8.84). */
  ProvideAgentContext: 'provide/agentContext',
  /** Host to plugin: where a `[[motions]]` entry goes; answer within 100 ms (Chad 0.8.84). */
  ProvideMotion: 'provide/motion',
  /** Host to plugin: draw a `[[renderers]]` fence, inline span or property as a UI kit tree; answer within 5 s (Chad 0.8.84). */
  ProvideRender: 'provide/render',
  /** Host to plugin: where a link of a `[[renderers]] links` scheme goes; answer within 3 s (Chad 0.8.84). */
  ProvideLink: 'provide/link',
  /** Host to plugin: the links in a terminal line for `[[terminal_links]] program = true`; answer within 2 s (Chad 0.8.84). */
  ProvideTerminalLinks: 'provide/terminalLinks',
  /** Host to plugin: the colors in a document for your `[[colors]]`; answer within 5 s (Chad 0.8.86). */
  ColorsDocument: 'colors/document',
  /** Host to plugin: how to write a picked color over one of your colors; answer within 2 s (Chad 0.8.86). */
  ColorsPresentations: 'colors/presentations',
  /** Host to plugin: a `[[palettes]] dynamic = true` palette's colors as a picker opens; answer within 500 ms (Chad 0.8.86). */
  ColorsPalette: 'colors/palette',
  /** A command started in a terminal (Chad 0.8.84, `subscribe = { terminal = true }`). */
  TerminalCommandStarted: 'terminal/commandStarted',
  /** A command finished in a terminal: its exit code (Chad 0.8.84, `subscribe = { terminal = true }`). */
  TerminalCommandFinished: 'terminal/commandFinished',
  /** Host to plugin: what an `[[operators]]` entry changes; answer within 100 ms (Chad 0.8.84). */
  ProvideOperator: 'provide/operator',
  /** Host to plugin: the range of a `[[text_objects]]` entry; answer within 100 ms (Chad 0.8.84). */
  ProvideTextObject: 'provide/textObject',
  /** The picked `@` choice's content (Chad 0.8.84). */
  AgentContextResolve: 'agentContext/resolve',
  /** Before an agent's tool call; answer within 2 s (Chad 0.8.84, `subscribe = { agent_tools = true }`). */
  AgentBeforeTool: 'agent/beforeTool',
  /** A tool step ended (notification, read-only). */
  AgentAfterTool: 'agent/afterTool',
  /** How one of your edit proposals ended (Chad 0.8.84). */
  EditsDidResolve: 'edits/didResolve',
  EditsDidShow: 'edits/didShow',
  /** One of your UI kit panels was shown or hidden; side and bottom panels start here (Chad 0.8.84). */
  PanelVisible: 'panel/visible',
  /** Chad lost track of a panel's tree: send a whole render (Chad 0.8.84). */
  PanelResync: 'panel/resync',
  /** A panel closed: `user`, `cancel` or `submit` (Chad 0.8.84). */
  PanelDidClose: 'panel/didClose',
  /** The user did something in a panel: a click, a control's new value, a submit (Chad 0.8.84). */
  PanelEvent: 'panel/event',
  /** Rows of a paged `list` / `table` / `tree` (request; answer within 30 s) (Chad 0.8.84). */
  PanelLoadMore: 'panel/loadMore',
  /** Chad didn't show a panel's update: over a limit, or it couldn't read it (Chad 0.8.106). */
  PanelRefused: 'panel/refused',
  CommandsExecute: 'commands/execute',
  DocumentDidOpen: 'document/didOpen',
  DocumentDidChange: 'document/didChange',
  DocumentDidSave: 'document/didSave',
  DocumentDidClose: 'document/didClose',
  DocumentHover: 'provide/hover',
  DocumentCodeLens: 'provide/codeLens',
  DocumentInlineCompletion: 'provide/inlineCompletion',
  ProvideVariable: 'provide/variable',
  ProvideVariableChoices: 'provide/variableChoices',
  ProvideTool: 'provide/tool',
  ProvideServerSettings: 'provide/serverSettings',
  ProvideDebugConfigurations: 'provide/debugConfigurations',
  ProvideDebugAdapter: 'provide/debugAdapter',
  ProvideTestRun: 'provide/testRun',
  TestsResult: 'tests/result',
  TestsEnd: 'tests/end',
  ProvideTasks: 'provide/tasks',
  VariablesDidChange: 'variables/didChange',
  /** Problems changed in these files (Chad 0.8.84, `[program] subscribe = ["diagnostics"]`). */
  DiagnosticsDidChange: 'diagnostics/didChange',
  /** Source control changed for these files or repositories (Chad 0.8.84, `[program] subscribe = { scm = true }`). */
  ScmDidChange: 'scm/didChange',
  PickerQuery: 'picker/query',
  PickerPreview: 'picker/preview',
  ToolsCall: 'agentTools/call',
  SurfaceResize: 'surface/resize',
  SurfaceVisible: 'surface/visible',
  SurfaceInput: 'surface/input',
  SurfaceAction: 'surface/action',
  SurfaceClosed: 'surface/closed',
  SurfaceRestore: 'surface/restore',
  ServiceCall: 'service/call',
  ServiceEnded: 'service/ended',
  ThemeDidChange: 'theme/didChange',
  /** The folder was trusted while you run (only on a grant, only to `untrusted = "full"` programs; Chad 0.8.84). */
  WorkspaceDidChangeTrust: 'workspace/didChangeTrust',
  /** Sessions changed: allowed, removed, signed out, renewed (session ids only; Chad 0.8.84). */
  AuthDidChangeSessions: 'auth/didChangeSessions',
  DocumentRead: 'document/read',
  DocumentWrite: 'document/write',
  SurfaceOpen: 'surface/open',
  SurfaceSave: 'surface/save',
  SurfaceRevert: 'surface/revert',
  ViewChildren: 'view/children',
  ViewVisible: 'view/visible',
  ViewDidCheck: 'view/didCheck',
  TestParse: 'provide/testResults',
  TestsDiscover: 'provide/tests',
  LanguageServerDidReceive: 'languageServer/didReceive',
  LanguageServerClientCommand: 'languageServer/clientCommand',
  EditorDidChangeActive: 'editor/didChangeActive',
  EditorDidChangeSelection: 'editor/didChangeSelection',
  EditorDidChangeVisibleRanges: 'editor/didChangeVisibleRanges',
  FilesDidChange: 'files/didChange',
  WindowDidOpen: 'window/didOpen',
  WindowDidChangeFocus: 'window/didChangeFocus',
  WindowDidClose: 'window/didClose',
  // Both ways
  ServiceNotify: 'service/notify',
  // Plugin to host: notifications
  /** @deprecated API 1.0: `ui/notify` with `transient: true`. */
  UiMessage: 'ui/message',
  ProviderChanged: 'provider/changed',
  UiStatus: 'ui/status',
  /** Fill a menu section at run time (Chad 0.8.84). */
  MenusSet: 'menus/set',
  TestsChanged: 'tests/changed',
  CoveragePublish: 'coverage/publish',
  CoverageLoad: 'coverage/load',
  UiToolbar: 'ui/toolbar',
  OutputAppend: 'output/append',
  OutputClear: 'output/clear',
  OutputShow: 'output/show',
  PickerItems: 'picker/items',
  PickerClose: 'picker/close',
  SurfaceFrame: 'surface/frame',
  SurfaceUpdate: 'surface/update',
  SurfaceClose: 'surface/close',
  SurfaceAttach: 'surface/attach',
  DecorationsSet: 'decorations/set',
  DecorationsUpdate: 'decorations/update',
  ContextSet: 'context/set',
  VariablesSet: 'variables/set',
  EnvironmentSet: 'environment/set',
  DiagnosticsPublish: 'diagnostics/publish',
  ViewRefresh: 'view/refresh',
  ViewUpdate: 'view/update',
  /** A count or short text on a view's title (Chad 0.8.84). */
  ViewBadge: 'view/badge',
  /** Take back edit proposals (Chad 0.8.84). */
  EditsWithdraw: 'edits/withdraw',
  /** A panel's whole tree (Chad 0.8.84). */
  PanelRender: 'panel/render',
  /** Changes to a panel's tree, on version `base` (Chad 0.8.84). */
  PanelPatch: 'panel/patch',
  /** A panel's title, icon, badge or unsaved dot (Chad 0.8.84). */
  PanelSetTitle: 'panel/setTitle',
  /** Close a panel (Chad 0.8.84). */
  PanelClose: 'panel/close',
  /** What became of a `panel/event` with `ack` (Chad 0.8.106). */
  PanelEventResult: 'panel/eventResult',
  /** Scroll to a node or a row of a panel (Chad 0.8.106). */
  PanelReveal: 'panel/reveal',
  /** The rows of a paged node are out of date (Chad 0.8.106). */
  PanelInvalidate: 'panel/invalidate',
  /** A short message about what the user just did in a panel (Chad 0.8.106). */
  PanelToast: 'panel/toast',
  /** What you need to draw a tab again after a restart (Chad 0.8.106). */
  PanelSetState: 'panel/setState',
  TaskRun: 'task/run',
  TaskStop: 'task/stop',
  TaskList: 'task/list',
  TaskExited: 'task/exited',
  TerminalCreate: 'terminal/create',
  TerminalSend: 'terminal/send',
  TerminalShow: 'terminal/show',
  TerminalClose: 'terminal/close',
  TerminalList: 'terminal/list',
  TerminalExited: 'terminal/exited',
  UiProgressBegin: 'ui/progress/begin',
  UiProgressReport: 'ui/progress/report',
  UiProgressEnd: 'ui/progress/end',
  // Host to plugin: the user pressed Cancel on your progress.
  UiProgressCancel: 'ui/progress/cancel',
  // Plugin to host: requests
  /** @deprecated API 1.0: `picker/open` without `id`. */
  UiPick: 'ui/pick',
  StateGet: 'state/get',
  StateSet: 'state/set',
  /** Write one of your own declared settings (Chad 0.8.84). */
  SettingsSet: 'settings/set',
  /** Every problem Chad knows, filtered (Chad 0.8.84). */
  DiagnosticsGet: 'diagnostics/get',
  /** The project's repositories: branch, changed files (Chad 0.8.84, `scm` capability). */
  ScmStatus: 'scm/status',
  /** One file's diff, working tree or staged (capped at 1 MB). */
  ScmDiff: 'scm/diff',
  /** Commits, newest first (a file's history with `path`). */
  ScmLog: 'scm/log',
  /** A new agent thread on a prompt (Chad 0.8.105, `agentStart` capability, `agents` permission). */
  AgentStart: 'agent/start',
  /** Show a thread in the agent panel. */
  AgentOpen: 'agent/open',
  /** Needs `clipboard = "read"` in `[program]` (Chad 0.8.84). */
  ClipboardRead: 'env/clipboardRead',
  ClipboardWrite: 'env/clipboardWrite',
  /** Open a link in the system's app; other schemes than http/https/mailto ask the user (Chad 0.8.84). */
  OpenExternal: 'env/openExternal',
  /** Insert a snippet with tab stops in the active editor (Chad 0.8.84). */
  EditorInsertSnippet: 'editor/insertSnippet',
  /** The user's language and which `l10n/` file Chad used (Chad 0.8.84). */
  EditorLocale: 'editor/locale',
  /** Propose a change to an open file for the user to accept or reject; needs `edit_proposals = true` in `[program]` (Chad 0.8.84). */
  EditsPropose: 'edits/propose',
  /** Open one of your `[[panels]]` (UI kit; Chad 0.8.84): answers `{ handle }`. */
  PanelOpen: 'panel/open',
  /** Read and write the named registers `a`–`z` (Chad 0.8.84). */
  EditorRegisters: 'editor/registers',
  UiNotify: 'ui/notify',
  UiInput: 'ui/input',
  /** Open Chad's color picker: `{ value, format, text }`, or null when cancelled (Chad 0.8.86). */
  UiPickColor: 'ui/pickColor',
  UiOpenFile: 'ui/openFile',
  PickerOpen: 'picker/open',
  EditorOpen: 'editor/open',
  EditorOpenText: 'editor/openText',
  /** Chad 0.8.96. */
  EditorPeek: 'editor/peek',
  /** @deprecated API 1.0: `commands/execute { picker }`. */
  EditorOpenPicker: 'editor/openPicker',
  EditorSaveAll: 'editor/saveAll',
  EditorDocument: 'editor/document',
  EditorApplyEdit: 'editor/applyEdit',
  WorkspaceApplyEdit: 'workspace/applyEdit',
  EditorMarkModified: 'editor/markModified',
  /** @deprecated API 1.0: `commands/execute`. */
  EditorRunCommand: 'editor/runCommand',
  EditorSetSelection: 'editor/setSelection',
  EditorReveal: 'editor/reveal',
  FilesWatch: 'files/watch',
  // Plugin to host notification: mark files in the file tree and on tabs.
  FilesDecorate: 'files/decorate',
  FilesUnwatch: 'files/unwatch',
  SecretsGet: 'secrets/get',
  SecretsSet: 'secrets/set',
  SecretsDelete: 'secrets/delete',
  SecretsPrompt: 'secrets/prompt',
  LanguageServerRequest: 'languageServer/request',
  LanguageServerNotify: 'languageServer/notify',
  DebugStart: 'debug/start',
  DebugCustomRequest: 'debug/customRequest',
  DebugBreakpoints: 'debug/breakpoints',
  DebugSetBreakpoints: 'debug/setBreakpoints',
  DebugConsole: 'debug/console',
  DebugDidStart: 'debug/didStart',
  DebugDidTerminate: 'debug/didTerminate',
  DebugStopped: 'debug/stopped',
  DebugEvent: 'debug/event',
  DebugBreakpointsChanged: 'debug/breakpointsChanged',
  DebugResolveConfiguration: 'provide/debugResolve',
  SurfaceCreate: 'surface/create',
  SurfaceMenu: 'surface/menu',
  ServiceRequest: 'service/request',
  /** Chad 0.8.84: the services you can call. */
  ServiceList: 'service/list',
  /** Ask the user to trust the folder (`{ reason }` → `{ trusted }`; once per session; Chad 0.8.84). */
  WorkspaceRequestTrust: 'workspace/requestTrust',
  /** A token for an account the user allowed you (`accounts:<provider>` permission; Chad 0.8.84). */
  AuthGetSession: 'auth/getSession',
  /** The accounts of a provider the user allowed you (Chad 0.8.84). */
  AuthGetAccounts: 'auth/getAccounts',
  /** Offer the key you kept to Chad, for a key provider (`{ provider, key, label? }` → `{ accepted }`; Chad 0.8.84). */
  AuthOfferKey: 'auth/offerKey',
  /** During `provide/authSignIn`: show a link (and a code) on Chad's sign-in card (`kind = "program"` providers; Chad 0.8.84). */
  AuthShowSignIn: 'auth/showSignIn',
  /** Host to plugin: run your `kind = "program"` provider's sign-in; 10 minutes (Chad 0.8.84). */
  ProvideAuthSignIn: 'provide/authSignIn',
  /** Host to plugin: renew a grant with its refresh token; 30 s (Chad 0.8.84). */
  ProvideAuthRefresh: 'provide/authRefresh',
  /** Host to plugin: the user signed out; revoke what you can (Chad 0.8.84). */
  ProvideAuthSignOut: 'provide/authSignOut',
  /** Host to plugin: your `[[file_systems]]` scheme's files (Chad 0.8.84; guides/virtual-files.md). */
  FsStat: 'fs/stat',
  FsReadDirectory: 'fs/readDirectory',
  FsReadFile: 'fs/readFile',
  FsWriteFile: 'fs/writeFile',
  FsCreateDirectory: 'fs/createDirectory',
  FsRename: 'fs/rename',
  FsDelete: 'fs/delete',
  FsCopy: 'fs/copy',
  FsWatch: 'fs/watch',
  FsUnwatch: 'fs/unwatch',
  /** Your files changed (`watch = true`): `{ changes: [{ uri, type }] }`. */
  FsDidChange: 'fs/didChange',
  /** Any scheme's files through Chad (another's needs `filesystem:<scheme>`). */
  VfsStat: 'vfs/stat',
  VfsReadDirectory: 'vfs/readDirectory',
  VfsReadFile: 'vfs/readFile',
  VfsWriteFile: 'vfs/writeFile',
  VfsCreateDirectory: 'vfs/createDirectory',
  VfsRename: 'vfs/rename',
  VfsDelete: 'vfs/delete',
} as const;

/** The plugin API level this SDK speaks (sent as `initialize`'s `api`). */
export const API = '1.0';

/** Methods renamed in API 1.0 (`[old, new]`): an older Chad sends the old names. */
export const RENAMED: ReadonlyArray<readonly [string, string]> = [
  ['command/execute', 'commands/execute'],
  ['tools/call', 'agentTools/call'],
  ['document/hover', 'provide/hover'],
  ['document/codeLens', 'provide/codeLens'],
  ['document/inlineCompletion', 'provide/inlineCompletion'],
  ['test/parse', 'provide/testResults'],
  ['tests/discover', 'provide/tests'],
  ['debug/resolveConfiguration', 'provide/debugResolve'],
];

/** A method's 1.0 name. */
export function currentName(method: string): string {
  return RENAMED.find(([o]) => o === method)?.[1] ?? method;
}

/** `provide/<kind>` of a `[[providers]]` kind (`debug.resolve` → `provide/debugResolve`). */
export function provideMethod(kind: string): string {
  return 'provide/' + kind.replace(/\.(.)/g, (_, c: string) => c.toUpperCase());
}

export type MethodName = (typeof Methods)[keyof typeof Methods];

// ---------------------------------------------------------------- JSON-RPC

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type RequestId = number | string;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface RpcRequest {
  jsonrpc: '2.0';
  id: RequestId;
  method: string;
  params?: unknown;
}

export interface RpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface RpcResponse {
  jsonrpc: '2.0';
  id: RequestId | null;
  result?: unknown;
  error?: RpcError;
}

export type RpcMessage = RpcRequest | RpcNotification | RpcResponse;

// ------------------------------------------------- generated from Chad's types
// Made from crates/chad-plugin-api's JSON Schema (protocol.generated.ts,
// `just sdk-types`): change the Rust types, never these.

import type { BuiltinPicker, CodeLens, Features, InitPlugin, InitProject, Level, OutputKind, PickItem, PickerAction, PickerItem, PickerItemsParams, PickerOpenParams, PreviewSource } from './protocol.generated.ts';
import type { UiNode } from './ui.ts';
export type { CodeLens, Features, InitPlugin, InitProject, OutputKind, PickItem, PickerAction, PickerItem, PickerItemsParams, PickerOpenParams };
export type { MessageSchema, MethodSchema, ServiceErrorReason, ServiceFailedData, ServiceInfo, ServiceList, ServiceListParams, ServiceSchema } from './protocol.generated.ts';
import type { ServiceErrorReason } from './protocol.generated.ts';
export type { CanvasHit, CanvasHitKind, CanvasView } from './protocol.generated.ts';
export type { AccountEntry, AccountRef, AccountsErrorData, AccountsReason, AuthSession, DidChangeSessionsParams, GetAccountsParams, GetSessionParams, ProviderInfo, SessionMode } from './protocol.generated.ts';
export type { ProvideRefreshParams, ProvideSignInParams, ProvideSignOutParams, ProvidedTokens, ShowSignInParams } from './protocol.generated.ts';
import type { AccountsCapability } from './protocol.generated.ts';
import type { VirtualFilesCapability } from './protocol.generated.ts';
export type { VirtualFilesCapability } from './protocol.generated.ts';
import type { ColorsCapability } from './protocol.generated.ts';
export type {
  AnchorPlace,
  ColorInformation,
  ColorPresentation,
  ColorPresentationsParams,
  ColorRange,
  ColorTextEdit,
  ColorsCapability,
  DocumentColorsParams,
  PaletteColors,
  PaletteParams,
  PickAnchor,
  PickColorParams,
  PickColorResult,
  RgbaColor,
} from './protocol.generated.ts';
export type { AccountsCapability };
export type { AgentOpenParams, AgentStartParams, AgentStarted } from './protocol.generated.js';
export type { ScmChange, ScmCommit, ScmDidChange, ScmDiff, ScmDiffParams, ScmFile, ScmLog, ScmLogParams, ScmStatus, ScmStatusParams } from './protocol.generated.ts';

/** Severity of a `ui/message`. */
export type MessageLevel = Level;
/** An editor picker `editor/openPicker` opens. */
export type EditorPickerKind = BuiltinPicker;
/** One item of a floating toolbar: a UI kit node (`button`, `chip`, `keys`, `separator`, `spacer`, `progress`). */
export type ToolbarButton = UiNode;
/** What the preview pane shows for a picker row: a file or text. */
export type PickerPreview = PreviewSource;
/** A file preview, centered on `line`. */
export type PreviewFile = Extract<PreviewSource, { file: string }>;
/** A text preview (a man page, documentation, a log). */
export type PreviewText = Extract<PreviewSource, { text: string }>;

// --------------------------------------------------------------- positions

/** A place in a document: 0-based line, 0-based column in characters (code points). */
export interface Position {
  line: number;
  col: number;
}

/** From `start` up to (not including) `end`. */
export interface Range {
  start: Position;
  end: Position;
}

/** An LSP position (columns in the language server's `positionEncoding`). */
export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export type PositionEncoding = 'utf-8' | 'utf-16' | 'utf-32';

// --------------------------------------------------------------- lifecycle

/** What this Chad supports (`initialize` params `capabilities`). Missing keys mean false. */
export interface HostCapabilities {
  /** Chad sends `$/cancelRequest` if your result says you handle it. */
  cancelRequest?: boolean;
  /** Chad honours `[process] documents`. */
  documentFilter?: boolean;
  /** Chad sends `document/didChange` to programs with `[process] document_changes = true`. */
  documentChanges?: boolean;
  /** `editor/applyEdit` exists. */
  applyEdit?: boolean;
  /** Decoration kinds Chad draws: `highlight`, `text`, `sign`, `block`. */
  decorations?: string[];
  /** What a `chrome` box can do: `icons`, `menu`, `insert`, `quiet`, `busy`, `outputs`. Missing: a title, a status and text buttons. */
  chromeFeatures?: string[];
  /** Picture formats blocks show. Missing: `png` only. */
  imageFormats?: string[];
  /** `diagnostics/publish` exists. */
  diagnostics?: boolean;
  /** `service/request`, `service/call`, `service/notify`, `service/ended`. */
  services?: boolean;
  /** Chad sends `theme/didChange` if your result says `theme: true`. */
  theme?: boolean;
  /** The `surface/create` `place` values shown: `tab`, `block`, `panel`. Missing: tabs only. */
  surfacePlaces?: SurfacePlace[];
  /** `[[documents]]`: `document/read` and `document/write`. */
  documents?: boolean;
  /** `[[views]]`: `view/children`, `view/visible`, `view/refresh`. */
  views?: boolean;
  /** What tree views carry beyond the first version: `buttons`, `checkbox`, `busy`, `iconRole`, `welcome`, `update` (`view/update`), `task`, `badge` (`view/badge`, Chad 0.8.84). */
  viewFeatures?: string[];
  /** `[[surfaces]] files`: `surface/open`, `surface/save`, `surface/revert`, `surface/update` `dirty`. */
  surfaceFiles?: boolean;
  /** `secrets/get`, `secrets/set`, `secrets/delete`, `secrets/prompt`. */
  secrets?: boolean;
  /** `editor/markModified`. */
  markModified?: boolean;
  /** `decorations/update` (and decorations with an `id`). */
  decorationUpdates?: boolean;
  /** `task/run`, `task/stop`, `task/list`, `task/exited`. */
  tasks?: boolean;
  /** `variables/set`, read by the manifest's `${var:<plugin id>.<name>}`. */
  variables?: boolean;
  /** `environment/set`: changes to the environment of the user's new terminals, tasks, test runs and debug sessions (Chad 0.8.66). */
  environment?: boolean;
  /** `test/parse` for `[[test_runners]] format = "plugin"`. */
  testParse?: boolean;
  /** `tests/discover` for `[test_runners.discovery] program = true`, and `tests/changed` (Chad 0.8.66). */
  testDiscovery?: boolean;
  /** `coverage/publish`, `coverage/load`, and `[[test_runners]] coverage_args` / `coverage_report` (Chad 0.8.66). */
  coverage?: boolean;
  /** `terminal/create`, `terminal/send`, `terminal/show`, `terminal/close`, `terminal/list`, `terminal/exited`. */
  terminals?: boolean;
  /** `ui/notify`: notifications with actions, `modal`, `timeout`. */
  notify?: boolean;
  /** `ui/progress/begin`, `ui/progress/report`, `ui/progress/end`, `ui/progress/cancel`. */
  progress?: boolean;
  /** The debugger beyond `debug/start`: `debug/customRequest`, `debug/breakpoints`, `debug/setBreakpoints`, `debug/console`, session events, `debug/resolveConfiguration` (Chad 0.8.66). */
  debug?: boolean;
  /** `task/run` `problemMatcher` and `[[problem_matchers]]`: the built-in matchers (`$gcc`, `$tsc`, …) (Chad 0.8.66). */
  problemMatchers?: string[];
  /** `workspace/applyEdit`: edits across files, open or not, and file creates, renames, deletes (Chad 0.8.66). */
  workspaceEdit?: boolean;
  /** `[process] hover_provide`: `document/hover` without `hover`, answered with a section of your own (Chad 0.8.66). */
  hoverSections?: boolean;
  /** `[process] inline_completion`: `document/inlineCompletion`, ghost-text suggestions (Chad 0.8.66). */
  inlineCompletion?: boolean;
  /** `diagnostics/publish` entries' `fixes`, `relatedInformation` and `tags` (Chad 0.8.66). */
  diagnosticFixes?: boolean;
  /** `[process] watch`, `files/watch`, `files/unwatch` → `files/didChange` (Chad 0.8.66). */
  fileWatch?: boolean;
  /** `files/decorate`: marks on files in the file tree and on tabs (Chad 0.8.66). */
  fileDecorations?: boolean;
  /** `[process] selection_events` / `visible_ranges` (`editor/didChangeSelection`, `editor/didChangeVisibleRanges`), `editor/setSelection`, `editor/reveal` (Chad 0.8.66). */
  editorSelection?: boolean;
  /** `context/set` values other than true/false (text, numbers, lists, null), `when` comparisons (`==`, `!=`, `=~`, `in`, `<`, `>`) and the built-in resource keys (Chad 0.8.66). */
  contextValues?: boolean;
  /** `[[keymaps]] when` (Chad 0.8.66). */
  keymapWhen?: boolean;
  /** `[process] active_editor`: `editor/didChangeActive`. */
  activeEditor?: boolean;
  /** `[process] idle_stop`. */
  idleStop?: boolean;
  /** `[process] scope = "app"`: `window/didOpen`, `window/didClose`. */
  appScope?: boolean;
  /** `[[contexts]]` and `context/set`. */
  contexts?: boolean;
  /** `languageServer/notify`, and `languageServer/didReceive` / `languageServer/clientCommand` for a `[[language_servers]]` `forward` / `client_commands`. */
  languageServerMessages?: boolean;
  /** `[[menus]]`: the places this Chad has (`editor`, `explorer`, `tab`, `editor_title`, `view_title`, `view_item`, `status`; `inline` since Chad 0.8.84) (Chad 0.8.66). */
  menus?: string[];
  /** `menus/set`: menu sections filled at run time (Chad 0.8.84). */
  dynamicMenus?: boolean;
  /** `settings/set`: write your own declared settings (Chad 0.8.84). */
  settingsSet?: boolean;
  /** `ui/status` extras this Chad shows: `priority`, `align`, `short`, `menu`, `markdownTooltip` (Chad 0.8.84). */
  statusFeatures?: string[];
  /** `diagnostics/get` and the `diagnostics` subscription (Chad 0.8.84). */
  diagnosticsRead?: boolean;
  /** `env/clipboardRead` (with `clipboard = "read"`) and `env/clipboardWrite` (Chad 0.8.84). */
  clipboard?: boolean;
  /** `env/openExternal` (Chad 0.8.84). */
  openExternal?: boolean;
  /** `editor/insertSnippet` (Chad 0.8.84). */
  insertSnippet?: boolean;
  /** `editor/locale` and `l10n/<locale>.toml` translations (Chad 0.8.84). */
  locale?: boolean;
  /** `[[agent_commands]]` in every agent's `/` menu, `agentCommands/run` (Chad 0.8.84). */
  agentCommands?: boolean;
  /** `[[agent_context]]` in the `@` menu, `provide/agentContext`, `agentContext/resolve` (Chad 0.8.84). */
  agentContext?: boolean;
  /** `agent/beforeTool` and `agent/afterTool` for `subscribe = { agent_tools = true }` (Chad 0.8.84). */
  agentHooks?: boolean;
  /** `edits/propose`, `edits/withdraw`, `edits/didResolve` (Chad 0.8.84). */
  editProposals?: { version: number };
  /** `'anywhere'`: inline completion items may carry `edits` and ranges off the cursor's line (Chad 0.8.84). */
  inlineCompletionRanges?: 'anywhere';
  /** `[program] inline`: request context, prefetch, feedback and changes in other files (Chad 0.8.96). */
  inlineContext?: { version: number };
  /** The UI kit: `panel/*`, the components and places this Chad draws (Chad 0.8.84). */
  uiKit?: {
    version: number;
    components: string[];
    places: string[];
    /**
     * What it can do beyond its components: `eventResult`, `refused`, `reveal`, `toast`, `invalidate`, `restore`,
     * `eventInfo`, `confirm`, `badgeRole`, `size` (Chad 0.8.106).
     */
    features?: string[];
  };
  /** Workspace trust: `project.trusted`, `workspace/didChangeTrust`, `workspace/requestTrust`, `-32013` (Chad 0.8.84). Absent: every folder is trusted. */
  workspaceTrust?: { version: number };
  /** Accounts: `auth/*`, the providers you may name (your `accounts:<provider>` permissions; Chad 0.8.84). */
  accounts?: AccountsCapability;
  /** `[[operators]]`, `[[motions]]`, `[[text_objects]]`: `provide/operator`, `provide/motion`, `provide/textObject` (Chad 0.8.84). */
  vimExtensions?: boolean;
  /** `editor/registers`: the named registers (Chad 0.8.84). */
  registers?: boolean;
  /** `[[keymaps]] layer = "standard"` and which-key `group` names (Chad 0.8.84). */
  keyLayers?: boolean;
  /** `[[renderers]]`: `provide/render`, `provide/link` (Chad 0.8.84). */
  renderers?: boolean;
  /** `[[terminal_links]]` and `provide/terminalLinks` (Chad 0.8.84). */
  terminalLinks?: boolean;
  /** `subscribe = { terminal = true }`: `terminal/commandStarted`, `terminal/commandFinished` (Chad 0.8.84). */
  terminalEvents?: boolean;
  /** `[[terminal_profiles]]` (Chad 0.8.84). */
  terminalProfiles?: boolean;
  /** `scm/status`, `scm/diff`, `scm/log`, `subscribe = { scm = true }` → `scm/didChange`, menu places `scm_title`, `scm_file`, `scm_commit` (Chad 0.8.84). */
  scm?: boolean;
  /** `[[file_nesting]]` (Chad 0.8.84). */
  fileNesting?: boolean;
  /** `[[templates]]` (Chad 0.8.84). */
  templates?: boolean;
  /** Tool results and hook verdicts may carry `ui`, kept in the conversation (Chad 0.8.84). */
  agentBlocks?: boolean;
  /** `agent/start` and `agent/open` (Chad 0.8.105). */
  agentStart?: boolean;
  /** Virtual files: the schemes this window has (built-in and plugins'), `fs/*` / `vfs/*` (Chad 0.8.84). */
  virtualFiles?: VirtualFilesCapability;
  /** `[[colors]]`, `[[palettes]]`, `ui/pickColor` and the kit `color` control's `mode` / `alpha` / `formats` / `palette` / `live` / `contrast` (Chad 0.8.86). */
  colors?: ColorsCapability;
}

/** The conversation an agent request is about. `id` is empty for one not started yet. */
export interface AgentThread {
  id: string;
  /** The agent's id: `claude`, `codex`, a plugin provider's id. */
  provider: string;
  /** Its name as shown ("Claude"). */
  agent: string;
  /** Its project (or worktree) folder. */
  root: string;
}

/** An image for the agent: base64 `data`; PNG, JPEG, GIF or WebP, at most 5 MB. */
export interface AgentImage {
  data: string;
  mimeType: string;
}

/** `agentCommands/run` params. */
export interface AgentCommandRunParams {
  name: string;
  /** What was typed after the command. */
  args: string;
  selection: string;
  file?: string;
  thread: AgentThread;
}

/** `agentCommands/run` answer: the message, with files (absolute paths) and images attached. */
export interface AgentCommandAnswer {
  /** What's sent (required unless `handled`). */
  prompt?: string;
  files?: string[];
  images?: AgentImage[];
  /** The program did the command itself: nothing is sent (Chad 0.8.84). */
  handled?: boolean;
}

/** `provide/agentContext` params. */
export interface AgentContextQueryParams {
  prefix: string;
  query: string;
  thread: AgentThread;
}

/** One `@` choice. `id` has no spaces (it's typed as `@prefix:id`). */
export interface AgentContextChoice {
  id: string;
  label?: string;
  detail?: string;
  /** The rest is for the phone's picker (Chad 0.8.106): a Chad icon and its color role, small tags, and the group it is listed under. */
  icon?: string;
  iconRole?: string;
  chips?: { text: string; icon?: string; role?: string; style?: string }[];
  group?: string;
}

/** `agentContext/resolve` params. */
export interface AgentContextResolveParams {
  prefix: string;
  id: string;
  thread: AgentThread;
  /** Only the user reads it now, before choosing it on the phone: leave out words meant for the agent (Chad 0.8.106). */
  preview?: boolean;
}

/** `agentContext/resolve` answer: text (at most 100,000 characters), files (absolute, at most 20), images (at most 4). */
export interface AgentContextContent {
  text?: string;
  files?: string[];
  images?: AgentImage[];
}

/** What kind of tool call: the same for every agent. */
export type AgentToolKind = 'command' | 'edit' | 'other';

/** `agent/beforeTool` params. `args`: `{ command, cwd }`, `{ changes: [{ path, kind }] }` or `{ title, detail }`. */
export interface AgentBeforeToolParams {
  id: string;
  tool: AgentToolKind;
  title: string;
  args: Record<string, unknown>;
  reason?: string;
  thread: AgentThread;
}

/** `agent/beforeTool` answer. `null` means `ask`. */
export interface AgentToolVerdict {
  decision: 'allow' | 'deny' | 'ask';
  /** Told the agent with `deny`; shown on the card with `ask`. */
  reason?: string;
  /** A UI kit tree shown in the conversation (Chad 0.8.84). */
  ui?: unknown;
}

/** `agent/afterTool` params. `output`: its last 4,000 characters. */
export interface AgentAfterToolParams {
  id: string;
  tool: AgentToolKind;
  title: string;
  args: Record<string, unknown>;
  status: 'completed' | 'failed' | 'declined';
  output: string;
  thread: AgentThread;
}

/** `diagnostics/get` params: all filters optional (Chad 0.8.84). */
export interface DiagnosticsGetParams {
  /** Only this file (absolute path). */
  path?: string;
  /** This severity or worse. */
  severity?: Severity;
  /** Only problems from this source (e.g. `rust-analyzer`). */
  source?: string;
}

/** One problem from `diagnostics/get`. Paths, not URIs; columns in UTF-16 units. */
export interface DiagnosticItem {
  path: string;
  range: Range;
  severity: Severity;
  message: string;
  source?: string;
  code?: string;
}

export interface DiagnosticsGetResult {
  /** Worst first, then by path and position; at most 5,000. */
  diagnostics: DiagnosticItem[];
  /** How many matched before the cap. */
  total: number;
  /** True when `diagnostics` was cut at 5,000. */
  capped?: boolean;
}

/** `diagnostics/didChange`: these files' problems changed (`all`: too many to list, or some were dropped while you were busy; ask again). */
export interface DiagnosticsDidChangeParams {
  paths: string[];
  all?: boolean;
}

/** `editor/insertSnippet` params. `at` absent: at the cursor. The answer is an `ApplyEditResult`. */
export interface InsertSnippetParams {
  snippet: string;
  at?: Range;
  /** Only if the active file is this one. */
  path?: string;
  /** Only if the document is still at this version. */
  version?: number;
}

/** `editor/locale` result. */
export interface LocaleInfo {
  /** BCP 47 tag, e.g. `pt-BR`. */
  locale: string;
  /** Its language, e.g. `pt`. */
  language: string;
  /** The `l10n/<name>.toml` Chad used for your manifest, if any. */
  translation?: string;
}

/** `view/badge`: give `count` or `text`; 0, empty or neither clears it. */
export interface ViewBadgeParams {
  view: string;
  count?: number;
  text?: string;
}

/** One entry of a `menus/set` section. */
export interface MenuEntry {
  id?: string;
  title?: string;
  /** One of your command ids. */
  command?: string;
  args?: unknown;
  /** Shows a check mark (true) or an empty check box (false). */
  checked?: boolean;
  /** Default true; disabled entries are left out. */
  enabled?: boolean;
  /** Entries with the same group sit together, separated from the next group. */
  group?: string;
  /** A key binding shown beside the title. */
  keys?: string;
  danger?: boolean;
  separator?: boolean;
  /** One level of entries under this one. */
  submenu?: MenuEntry[];
  /** A UI kit tree drawn as the row instead of `title` (one `row` of icons, chips, keys, progress, text; inert). `title` stays its name. Chad 0.8.84. */
  ui?: unknown;
}

/** `menus/set` params. `items: null` removes the section. */
export interface MenuSetParams {
  /** A `[[menus]] place`, except `editor_title`. */
  place: string;
  /** The status item or view the section belongs to (`status`, `view_title`, `view_item`). */
  item?: string;
  items: MenuEntry[] | null;
}

/** `settings/set` params. */
export interface SettingsSetParams {
  /** One of your `[[settings]]` keys. */
  key: string;
  value: unknown;
  /** `user` (default) or `project` (machine settings can't go in a project). */
  scope?: 'user' | 'project';
}

/** `[process] scope`: one program per window (default) or one for the whole app. */
export type ProcessScope = 'window' | 'app';

export interface InitializeParams {
  /** The plugin API level in effect (`"1.0"`). */
  api?: string;
  /** This Chad's version. */
  chad?: string;
  /** The plugin's folder and its data folder. */
  plugin?: InitPlugin;
  project?: InitProject;
  /** The plugin's `[[variables]]` values known now (id → value). */
  variables?: Record<string, unknown>;
  /** What varies at run time for the same API level (decoration kinds drawn, surface places, menu places). */
  features?: Features;
  protocolVersion: number;
  chadVersion: string;
  pluginDir: string;
  projectRoot: string;
  /** Defaults from `[[settings]]` with the user's values on top. */
  settings: Record<string, unknown>;
  capabilities?: HostCapabilities;
  /** `[process] scope = "app"` programs: the window this message is about (also in every Chad→program message's params). */
  window?: number;
  scope?: ProcessScope;
}

/** What your program handles (`initialize` result `capabilities`). */
export interface PluginCapabilities {
  /** `true`: send me `$/cancelRequest`. */
  cancelRequest?: boolean;
  /** `true`: send me `theme/didChange`. */
  theme?: boolean;
  /** `true`: send me `$/ping { seq }` while Chad writes to me; I answer `$/pong { seq }` in order (every SDK does). */
  ping?: boolean;
  /** `true`: I answer every `panel/event` that has `ack` with `panel/eventResult` (every SDK does; Chad 0.8.106). */
  eventResult?: boolean;
}

export interface InitializeResult {
  name?: string;
  version?: string;
  /** The API level the program speaks (`"1.0"`: the 1.0 method names). */
  api?: string;
  /** What it handles (API 1.0 name of `capabilities`). */
  handles?: PluginCapabilities;
  capabilities?: PluginCapabilities;
}

/** `$/cancelRequest` params: the id of Chad's request that is no longer wanted. */
export interface CancelRequestParams {
  id: number;
}

export interface SettingsDidChangeParams {
  /** The full set of settings, not just what changed. */
  settings: Record<string, unknown>;
}

// ------------------------------------------------------------------ commands

/** The editor when a command ran. All seven fields are always present; any can be null. */
export interface CommandContext {
  projectRoot: string | null;
  /** Absolute path of the file in front; null for an unsaved buffer. */
  file: string | null;
  cursor: Position | null;
  languageId: string | null;
  word?: string | null;
  /** Selected text in visual mode. */
  selection?: string | null;
  /** The surface tab in front. */
  surface?: string | null;
  /** What a `[[menus]]` entry was picked on: the Explorer's file or folder, the tab's file, the file in front (Chad 0.8.66). Absent otherwise. */
  resource?: string;
  /** Every file or folder it acts on: the Explorer's marked ones when the click was on one of them, else just `resource`. */
  resources?: string[];
}

export interface CommandExecuteParams {
  /** The command id, as declared in `[[commands]]`. */
  command: string;
  args?: unknown;
  context: CommandContext;
  /** Run from the phone: the SDK sends it back on what the command opens and asks. */
  origin?: string;
}

// ----------------------------------------------------------------- documents

/**
 * `document/didOpen` params. `version` from Chad 0.8.46; `text` only for
 * programs with `[process] document_changes = true`.
 */
export interface DidOpenParams {
  path: string;
  languageId: string;
  version?: number;
  text?: string;
}

/** One change: `range` (in the text before it) replaced by `text`; no `range`: the whole text. */
export interface TextChange {
  range?: Range;
  text: string;
}

/** `document/didChange` params: the document is now at `version`. Apply `changes` in order. */
export interface DidChangeParams {
  path: string;
  languageId: string;
  version: number;
  changes: TextChange[];
}

export interface DidSaveParams {
  path: string;
  languageId: string;
  version?: number;
}

/** `document/didClose` params (no `languageId`). */
export interface DidCloseParams {
  path: string;
}

// ------------------------------------------------------------ status, toolbar

export interface MessageParams {
  level?: MessageLevel;
  text: string;
}

/** A button of a `ui/notify` notification. */
export interface NotifyAction {
  title: string;
  /** What the request answers when it's chosen; default the `title`. */
  value?: unknown;
  /** The likely choice: the primary button, what Enter picks (default: the first). */
  primary?: boolean;
  /** What choosing it means: the button's tooltip (since 0.8.88). */
  detail?: string;
}

/** `ui/notify` params. Result: the chosen action's `value` (or `title`), or null when dismissed / timed out. */
export interface NotifyParams {
  level?: MessageLevel;
  /** Markdown. */
  text: string;
  detail?: string;
  /** At most 8. */
  actions?: NotifyAction[];
  /** A dialog that must be answered (Esc: null). */
  modal?: boolean;
  /** Milliseconds, then null. Default: none (a card without actions goes by itself after a while). */
  timeout?: number;
  /** A UI kit tree under the text: inert, at most 6 rows tall (the notification's allow-list of components). Chad 0.8.84. */
  ui?: unknown;
}

export type ProgressLocation = 'notification' | 'status';

/** `ui/progress/begin` params. */
export interface ProgressBeginParams {
  token: string;
  title: string;
  message?: string;
  /** 0-100; leave it out when it can't be told. */
  percent?: number;
  /** Show Cancel; pressing it sends you `ui/progress/cancel`. */
  cancellable?: boolean;
  /** Default `status`. */
  location?: ProgressLocation;
}

/** `ui/progress/report` params: what's set replaces what's shown. */
export interface ProgressReportParams {
  token: string;
  message?: string;
  percent?: number;
}

/** `ui/progress/end` and `ui/progress/cancel` params. */
export interface ProgressTokenParams {
  token: string;
}

/** `ui/status` params: a status-bar item you own. `text: null` removes it. */
export interface StatusItem {
  id: string;
  text?: string | null;
  /** A Nerd Font glyph. */
  icon?: string;
  /** Plain text, or Markdown when `statusFeatures` has `markdownTooltip`. */
  tooltip?: string;
  /** One of your command ids or an editor action. */
  command?: string;
  args?: unknown;
  spinner?: boolean;
  /** Who keeps a place when the bar is narrow; higher stays (-1000..1000, Chad 0.8.84). */
  priority?: number;
  /** `left`: after Chad's own left items; default `right` (Chad 0.8.84). */
  align?: 'left' | 'right';
  /** Shorter text for a narrow bar (Chad 0.8.84). */
  short?: string;
  /** A click opens the item's `menus/set` section (Chad 0.8.84). */
  menu?: boolean;
}

/** `ui/toolbar` params: a floating toolbar at the top of the editor. */
export interface Toolbar {
  id: string;
  visible: boolean;
  title?: string;
  items?: ToolbarButton[];
}

export interface OutputAppendParams {
  channel: string;
  /** Include the trailing newline; Chad adds none. */
  text: string;
  kind?: OutputKind;
}

export interface OutputClearParams {
  channel: string;
}

export interface OutputShowParams {
  channel: string;
  focus?: boolean;
}

// ------------------------------------------------------- simple host requests

export interface PickParams {
  title: string;
  items: PickItem[];
  placeholder?: string;
}

export interface InputParams {
  title: string;
  value?: string;
  placeholder?: string;
  /** A masked field (shows dots), for passwords and tokens. */
  secret?: boolean;
  /** A regular expression (Rust syntax) the whole answer must match; the field stays open until it does (Chad 0.8.84). */
  pattern?: string;
  /** Said when the answer doesn't match `pattern`. */
  patternMessage?: string;
}

/** `editor/open` params. */
export interface EditorOpenParams {
  path: string;
  line?: number;
  col?: number;
}

export interface EditorOpenTextParams {
  title: string;
  text: string;
  language?: string;
  line?: number;
}

/** A place `editor/peek` shows: 0-based, columns in characters. */
export interface PeekPlace {
  /** Absolute, or relative to the project. */
  path: string;
  line: number;
  col?: number;
  endLine?: number;
  endCol?: number;
  /** What the list says (default: the line's text). */
  label?: string;
}

export interface EditorPeekParams {
  title: string;
  places: PeekPlace[];
}

export interface EditorOpenPickerParams {
  picker: EditorPickerKind;
  root?: string;
  query?: string;
  title?: string;
}

export interface EditorDocumentParams {
  path: string;
}

/** `editor/document` result; the request answers `null` when the file isn't open. */
export interface EditorDocumentResult {
  text: string;
  languageId: string;
  version: number;
  positionEncoding: PositionEncoding;
}

export interface LanguageServerRequestParams {
  /** An open document; it picks the server. */
  path: string;
  /** The LSP method. */
  method: string;
  params?: Record<string, unknown>;
  /** Chad fills `textDocument` and `position` (converted) into `params`. */
  position?: Position;
}

export interface LanguageServerRequestResult {
  result: unknown;
  positionEncoding: PositionEncoding;
}

/**
 * `languageServer/notify` params: the server is `path`'s (with `server`:
 * that one of the file's servers), or without `path` the running server
 * `server` (`root` when it runs for several projects).
 */
export interface LanguageServerNotifyParams {
  path?: string;
  server?: string;
  root?: string;
  method: string;
  params?: unknown;
}

/** `languageServer/didReceive` params: a server message your `forward` names. */
export interface LanguageServerMessage {
  /** The server's `id` in the manifest. */
  server: string;
  /** The project root it runs for. */
  root: string;
  method: string;
  params: unknown;
  /** Set for a server request: your answer goes back to the server. */
  id?: number | string;
}

/** `languageServer/clientCommand` params: a command your `client_commands` names. */
export interface LanguageServerClientCommand {
  server: string;
  root: string;
  command: string;
  arguments: unknown[];
  /** The current file, when the server is one of its servers. */
  path?: string;
}

export interface DebugConfiguration {
  name: string;
  request?: 'launch' | 'attach';
  arguments?: Record<string, unknown>;
  preLaunch?: string;
}

export interface DebugStartParams {
  adapter: string;
  configuration: DebugConfiguration;
  /** Start it next to the running sessions (default: they stop first). */
  keepOthers?: boolean;
}

/** `debug/customRequest`: any DAP request to a session's adapter. */
export interface DebugCustomRequestParams {
  /** Default: the active session (the one the Debug tab shows). */
  session?: number;
  command: string;
  arguments?: Record<string, unknown>;
}

/** A source breakpoint; `line` is 0-based. */
export interface DebugBreakpoint {
  /** Absolute, or relative to the project. */
  path: string;
  line: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  /** Default `true`. */
  enabled?: boolean;
  /** Lists only: an adapter accepted it (any running session's). */
  verified?: boolean;
  /** Lists only: the 0-based line an adapter that accepted it moved it to. */
  actualLine?: number;
  /** Lists only: why it isn't verified (the first session's answer). */
  message?: string;
  /** Lists only: what each running session's adapter said. */
  sessions?: DebugBreakpointSession[];
}

/** What one session's adapter said about a breakpoint. */
export interface DebugBreakpointSession {
  /** As in `debug/didStart`. */
  session: number;
  name: string;
  verified?: boolean;
  /** The 0-based line this adapter put it on. */
  actualLine?: number;
  message?: string;
}

export interface DebugFunctionBreakpoint {
  name: string;
  condition?: string;
  hitCondition?: string;
  enabled: boolean;
  /** An adapter accepted it (any running session's). */
  verified?: boolean;
  /** What each running session's adapter said. */
  sessions?: DebugBreakpointSession[];
}

/** `debug/breakpoints` result and `debug/breakpointsChanged` params. */
export interface DebugBreakpointList {
  breakpoints: DebugBreakpoint[];
  functionBreakpoints: DebugFunctionBreakpoint[];
}

export interface DebugSetBreakpointsParams {
  add?: DebugBreakpoint[];
  remove?: { path: string; line: number }[];
}

export interface DebugSetBreakpointsResult {
  added: number;
  removed: number;
  failed?: { path: string; line: number; error: string }[];
}

export interface DebugConsoleParams {
  session?: number;
  text: string;
  /** `stdout` (default), `stderr`, `console` / `important` (a note), `error`. */
  category?: 'stdout' | 'stderr' | 'console' | 'important' | 'error';
}

export interface DebugDidStartParams {
  session: number;
  adapter: string;
  name: string;
  request: string;
  /** The arguments the adapter got, variables expanded. */
  configuration: Record<string, unknown>;
  /** An adapter's child session: the session that started it. */
  parent?: number;
}

export interface DebugDidTerminateParams {
  session: number;
  exitCode?: number;
}

export interface DebugStoppedParams {
  session: number;
  reason: string;
  threadId?: number;
  description?: string;
  text?: string;
  allThreadsStopped?: boolean;
  hitBreakpointIds?: number[];
}

/** An adapter event your `[[debug_adapters]] forward_events` names. */
export interface DebugEventParams {
  session: number;
  event: string;
  body: unknown;
}

/** `debug/resolveConfiguration` (adapters with `resolve = true`). */
export interface DebugResolveConfigurationParams {
  adapter: string;
  /** Variables not expanded yet. */
  configuration: DebugConfiguration;
  /** The file in front. */
  file?: string;
  root: string;
}

export interface OpenFileParams {
  title?: string;
  multiple?: boolean;
  directory?: boolean;
}

/** `ui/openFile` result; the request answers `null` when cancelled. */
export interface OpenFileResult {
  paths: string[];
}

// -------------------------------------------------------------------- pickers

/** `picker/open` result; the request answers `null` when cancelled or replaced. */
export interface PickerResult {
  value: unknown;
  values: unknown[];
  /** The action's id, or null for Enter. */
  action: string | null;
  query: string;
}

export interface PickerCloseParams {
  id: string;
}

export interface PickerQueryParams {
  id: string;
  query: string;
}

export interface PickerPreviewParams {
  id: string;
  value: unknown;
}

// --------------------------------------------------------------------- surfaces

/** Where a surface shows. */
export type SurfacePlace = 'tab' | 'block' | 'panel';

export interface SurfaceCreateParams {
  /** One of your `[[surfaces]]` ids. */
  kind: string;
  title?: string;
  state?: unknown;
  focus?: boolean;
  beside?: boolean;
  /** Default `tab`; `block` shows it where a `decorations/set` block names it; `panel` in Chad's panel. */
  place?: SurfacePlace;
  /** A provider opening it for a caller of its service: the caller's plugin id. */
  owner?: string;
}

export interface SurfaceCreateResult {
  surface: string;
}

export interface FramesInfo {
  /** The shared memory block's name. */
  name: string;
  generation: number;
  pixelWidth: number;
  pixelHeight: number;
}

export interface SurfaceResizeParams {
  surface: string;
  width: number;
  height: number;
  scale: number;
  frames: FramesInfo;
}

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SurfaceFrameParams {
  surface: string;
  generation: number;
  seq: number;
  /** Empty or missing: everything. */
  dirty?: DirtyRect[];
}

export interface SurfaceVisibleParams {
  surface: string;
  visible: boolean;
}

export interface SurfaceClosedParams {
  surface: string;
}

export interface SurfaceRestoreParams {
  surface: string;
  kind: string;
  state: unknown;
}

export interface SurfaceActionParams {
  surface: string;
  id: string;
  text?: string;
}

export interface Modifiers {
  shift: boolean;
  control: boolean;
  alt: boolean;
  /** Command on macOS, the Windows key elsewhere. */
  platform: boolean;
}

export type MouseButton = 'left' | 'middle' | 'right' | 'back' | 'forward';

export type SurfaceInputEvent =
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: MouseButton; clicks: number; modifiers: Modifiers }
  | { type: 'mouseMove'; x: number; y: number; pressed: MouseButton | null; modifiers: Modifiers }
  | { type: 'mouseLeave' }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; modifiers: Modifiers }
  | { type: 'keyDown'; key: string; text?: string; modifiers: Modifiers; repeat?: boolean }
  | { type: 'keyUp'; key: string; modifiers: Modifiers }
  | { type: 'compose'; text: string; selection?: unknown }
  | { type: 'commit'; text: string }
  | { type: 'focus'; focused: boolean }
  | { type: 'edit'; action: 'copy' | 'cut' | 'paste' | 'selectAll' | 'undo' | 'redo' };

export interface SurfaceInputParams {
  surface: string;
  events: SurfaceInputEvent[];
}

export type SurfaceCursor =
  | 'default' | 'pointer' | 'text' | 'crosshair' | 'move' | 'notAllowed' | 'grab' | 'grabbing'
  | 'resizeEw' | 'resizeNs' | 'resizeNesw' | 'resizeNwse' | 'resizeColumn' | 'resizeRow' | 'none';

export type SurfaceToolbarItem =
  | { type: 'button'; id: string; icon: string; title: string; enabled?: boolean; active?: boolean }
  | { type: 'field'; id: string; text: string; placeholder?: string }
  | { type: 'options'; icon: string; title: string };

export type SurfaceOption =
  | { id: string; title: string; type: 'choice'; selected: string; choices: { id: string; title: string; detail?: string }[] }
  | { id: string; title: string; type: 'toggle'; on: boolean }
  | { id: string; title: string; type: 'button'; hint?: string };

export interface SurfacePointer {
  x: number;
  y: number;
  ms?: number;
  press?: boolean;
  label?: string;
}

/** `surface/update` params: send only what changed; `null` clears a field. */
export interface SurfaceUpdateParams {
  surface: string;
  title?: string | null;
  icon?: string | null;
  cursor?: SurfaceCursor | null;
  busy?: boolean | null;
  /** 0 to 1. */
  progress?: number | null;
  toolbar?: { items: SurfaceToolbarItem[] } | null;
  state?: unknown;
  caret?: { x: number; y: number; w: number; h: number } | null;
  banner?: string | null;
  options?: SurfaceOption[] | null;
  mention?: string | null;
  pointer?: SurfacePointer | null;
  content?: { pixelWidth: number; pixelHeight: number } | null;
  reveal?: boolean | null;
  /** A file's surface (`[[surfaces]] files`): it has unsaved changes. */
  dirty?: boolean | null;
}

/** `surface/open` params: Chad opened a surface of yours for a file or a view. */
export interface SurfaceOpenParams {
  surface: string;
  /** Its `[[surfaces]]` id. */
  kind: string;
  /** The file to show (`[[surfaces]] files`). */
  path?: string;
  /** The `[[views]]` id it's shown for. */
  view?: string;
}

/** `surface/save` params: write the file the surface shows to `path`. Answer `null`, or throw to keep it unsaved. */
export interface SurfaceSaveParams {
  surface: string;
  path: string;
}

export interface SurfaceCloseParams {
  surface: string;
}

export interface SurfaceAttachImage {
  /** Base64. */
  data: string;
  mimeType: string;
}

export interface SurfaceAttachParams {
  surface: string;
  label: string;
  about: string;
  images?: SurfaceAttachImage[];
  focus?: boolean;
}

export interface SurfaceMenuItem {
  /** An empty id is a separator. */
  id: string;
  title: string;
  enabled?: boolean;
}

export interface SurfaceMenuParams {
  surface: string;
  x: number;
  y: number;
  items: SurfaceMenuItem[];
}

export interface SurfaceMenuResult {
  id: string | null;
}

// ------------------------------------------------------------------ agent tools

export interface ToolContext {
  root: string;
  agent: string;
  /** Stays the same for one conversation. */
  thread: string;
}

export interface ToolCallParams {
  /** The manifest's tool name, without the plugin prefix. */
  name: string;
  arguments: unknown;
  context: ToolContext;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
  /**
   * A UI kit tree shown in the conversation under the call (the agent sees only `content`). Kept with the thread
   * up to 256 KB of JSON; over that, or refused, its text shows (Chad 0.8.84).
   */
  ui?: unknown;
}

// ------------------------------------------------------------- renderers (Chad 0.8.84)

/** Most bytes of a source sent to `provide/render` (bigger: drawn plain, not asked). */
export const RENDER_MAX_SOURCE_BYTES = 64 * 1024;
/** Most bytes of a `provide/render` answer (bigger: drawn plain). */
export const RENDER_MAX_ANSWER_BYTES = 1024 * 1024;
/** `provide/render` deadline. */
export const RENDER_DEADLINE_MS = 5_000;
/** `provide/link` deadline. */
export const LINK_DEADLINE_MS = 3_000;

/** `provide/render` params: what to draw. `width` is a bucket of 160 px; `theme` the theme's kind. */
export interface RenderParams {
  /** The `[[renderers]]` id. */
  renderer: string;
  kind: 'fence' | 'inline' | 'property';
  /** The fence's language or the property's name (empty for inline). */
  lang: string;
  source: string;
  theme: 'dark' | 'light';
  width: number;
}

/** `provide/render` answer: a tree, text (shown in place of an inline span, or when the tree can't be), or both. `null`: plain. */
export interface RenderAnswer {
  ui?: unknown;
  text?: string;
}

/** `provide/link` params. */
export interface LinkParams {
  renderer: string;
  url: string;
  scheme: string;
  /** The folder of the file the link was clicked in. */
  path: string;
}

/** `provide/link` answer: exactly one of a file (`path`, `line`), a web page (`url`, http or https) or a command. `null`: nothing. */
export interface LinkTarget {
  path?: string;
  line?: number;
  url?: string;
  command?: string;
  args?: unknown;
}

// ------------------------------------------------------------- terminals (Chad 0.8.84)

/** `provide/terminalLinks` deadline (the terminal never waits: later answers show on the next hover). */
export const TERMINAL_LINKS_DEADLINE_MS = 2_000;
/** Most characters of a line sent to `provide/terminalLinks` (longer lines are cut). */
export const TERMINAL_LINE_MAX = 4_000;
/** Most links one answer gives (more are dropped). */
export const TERMINAL_MAX_LINKS = 64;
/** Most `terminal/command*` events waiting for one program (a flood drops the oldest; `dropped` says how many). */
export const TERMINAL_MAX_PENDING_EVENTS = 64;

/** `provide/terminalLinks` params. */
export interface TerminalLinksParams {
  /** The `[[terminal_links]]` id. */
  provider: string;
  line: string;
  cwd?: string;
}

/** One link in a terminal line: characters `[start, end)`; a click runs `command` (one of yours) with `args`. */
export interface TerminalLink {
  start: number;
  end: number;
  command: string;
  args?: unknown;
  tooltip?: string;
  /** Win over Chad's own link where they overlap (a URL, an OSC 8 hyperlink, a `path:line`); else Chad's wins there (Chad 0.8.84). */
  override?: boolean;
}

/** `terminal/commandStarted` params (shell integration: zsh and bash, or a shell printing OSC 133 itself). */
export interface CommandStartedParams {
  /** Counts up across terminals. */
  seq: number;
  /** Which terminal (stable while it's open). */
  terminal: number;
  /** The command line, when the shell said (at most 4,000 characters). */
  cmd?: string;
  cwd?: string;
  /** Events left out before this one (you weren't reading, or a flood). */
  dropped: number;
}

/** `terminal/commandFinished` params. */
export interface CommandFinishedParams extends CommandStartedParams {
  exit?: number;
  durationMs?: number;
}

// ------------------------------------------------------------- hover, code lens

export type MarkupContent = { kind: 'markdown' | 'plaintext'; value: string };
export type MarkedString = string | { language: string; value: string };
/** LSP `HoverContents`. */
export type HoverContents = MarkupContent | MarkedString | MarkedString[];

export interface HoverParams {
  path: string;
  languageId: string;
  cursor: Position;
  /** The server's LSP `Hover` to rewrite (`[process] hover`). Absent when you're asked for a section of your own (`[process] hover_provide`). */
  hover?: { contents: HoverContents; range?: LspRange };
  /** The server's encoding for positions inside `hover` (with `hover` only). */
  positionEncoding?: PositionEncoding;
  version: number;
}

/** Your own hover section (`[process] hover_provide`): shown alone when no language server has a hover, else under it. `range` in characters. */
export interface HoverSection {
  /** May be left out when `ui` is given. */
  contents?: HoverContents;
  range?: Range;
  /** A UI kit tree drawn under `contents` (the hover's allow-list of components; read-only, buttons and items run their `command`). Chad 0.8.84. */
  ui?: unknown;
}

/** Why Chad asks for inline completions: typing paused (`automatic`) or the user asked (`invoked`, ⌥\). */
export type InlineCompletionTriggerKind = 'automatic' | 'invoked';

/** `document/inlineCompletion` params (`[process] inline_completion`). `text` is omitted when you follow the document (`document_changes`) and have `version`. */
/** What led to the request (Chad 0.8.96). `prefetch`: `text` and `position` are as they'll be once the suggestion showing is accepted. */
export type InlineCompletionTrigger = 'typed' | 'moved' | 'accepted' | 'invoked' | 'prefetch';

export interface InlineCompletionContext {
  triggerKind: InlineCompletionTriggerKind;
  /** Chad 0.8.96; absent from older ones. */
  trigger?: InlineCompletionTrigger;
  /** Problems near the cursor, the nearest first (`[program] inline.context`). */
  diagnostics?: DiagnosticItem[];
  /** What the user changed lately, oldest first. */
  recentEdits?: RecentEdit[];
  /** Parts of the files looked at last, the latest first; never the one asked about. */
  recentFiles?: RecentFile[];
}

/** Whole lines the user changed: `oldText` became `newText`. */
export interface RecentEdit {
  path: string;
  /** The first changed line (0-based) when it was changed. */
  line: number;
  oldText: string;
  newText: string;
  /** How long ago. */
  agoMs: number;
}

/** Lines around the cursor of a file the user looked at. */
export interface RecentFile {
  path: string;
  languageId: string;
  /** The first line of `text` (0-based). */
  line: number;
  text: string;
}

/** An edit that says what it was made against. */
export interface ExpectedEdit {
  range: Range;
  text: string;
  /** The full lines `range` touches, joined with `\n`, no final line break. */
  expect: string;
}

/** A change in another file of the project (Chad 0.8.96). */
export interface InlineFileChange {
  path: string;
  edits: ExpectedEdit[];
}

/** `edits/didShow` params: an inline completion item with an `id` shows for the first time. */
export interface DidShowParams {
  id: string;
  path?: string;
  /** Ghost text, a change in place (or a hint to it), or a hint to another file. */
  as: 'ghost' | 'edit' | 'file';
}

export interface InlineCompletionParams {
  path: string;
  languageId: string;
  version: number;
  /** The cursor, in characters. */
  position: Position;
  context: InlineCompletionContext;
  text?: string;
}

/**
 * One suggestion: `insertText` replaces `range` (on the cursor's line, starting at or before the cursor), or is
 * inserted at the cursor. What's typed in `range` must start `insertText` (or `filterText`); the rest shows as
 * ghost text. `command` (one of your own) runs after it's accepted.
 *
 * Chad 0.8.84 (`capabilities.inlineCompletionRanges === 'anywhere'`): `range` may be anywhere in the file, and
 * `edits` may replace it all (send `insertText: ''` with them, which older Chads drop); such items show as edit
 * proposals where they change the text. `id`: results come as `edits/didResolve`; `label`: shown away from the cursor.
 */
export interface InlineCompletionItem {
  insertText: string;
  range?: Range;
  filterText?: string;
  command?: { id: string; args?: unknown };
  edits?: TextEdit[];
  id?: string;
  label?: string;
  /** A change in another file (Chad 0.8.96, `capabilities.inlineContext`): send `insertText: ''` with it and no `edits`. */
  file?: InlineFileChange;
}

/** The answer to `document/inlineCompletion`: the best first. At most 20 items are used, none over 64 KB. */
export interface InlineCompletionList {
  items: InlineCompletionItem[];
}

/** `document/codeLens` params. `text` is omitted for programs with `document_changes = true`. */
export interface CodeLensParams {
  path: string;
  languageId: string;
  version?: number;
  text?: string;
}

// ---------------------------------------------------------------- editor primitives

/** Decorations Chad keeps per document, all sets of all plugins together. */
export const MAX_DECORATIONS = 10_000;
/** Block rows (text lines, image rows) per document. */
export const MAX_BLOCK_ROWS = 2_000;
/** Text rows in one block. */
export const MAX_BLOCK_LINES = 100;
/** Rows an image block may take. */
export const MAX_IMAGE_ROWS = 40;
/** Characters of one virtual text or block line (longer ones end in an ellipsis). */
export const MAX_TEXT_CHARS = 500;
/** Diagnostics per publish. */
export const MAX_DIAGNOSTICS = 10_000;
/** Files one plugin may hold diagnostics for at a time. */
export const MAX_DIAGNOSTIC_FILES = 5_000;
/** Named sets one plugin may have per document (decorations and diagnostics each). */
export const MAX_SETS = 64;

/** Buttons on one chrome header (`buttons` and `toolbar` together). */
export const MAX_BUTTONS = 12;
/** Entries of one chrome header's `…` menu. */
export const MAX_MENU = 24;
/** Buttons in the gap above or below a box. */
export const MAX_INSERT = 4;
/** What a `chrome` box can do (`initialize` params `capabilities.chromeFeatures`). */
export const CHROME_FEATURES = ['icons', 'menu', 'insert', 'quiet', 'busy', 'outputs', 'drag'] as const;
/** Picture formats blocks show (`initialize` params `capabilities.imageFormats`). */
export const IMAGE_FORMATS = ['png', 'jpeg', 'gif', 'webp', 'svg'] as const;

/** The decoration kinds drawn (`initialize` params `capabilities.decorations`). */
export const DECORATION_KINDS = ['highlight', 'text', 'sign', 'block', 'conceal', 'region', 'chrome', 'gutter', 'scrollbar'] as const;

/** Theme role names accepted wherever a decoration has a `role`. */
export type Role =
  | 'accent' | 'success' | 'danger' | 'warning' | 'merged' | 'special' | 'info' | 'label'
  | 'notice' | 'hint' | 'text' | 'text_soft' | 'text_muted' | 'text_dim' | 'text_faint' | 'text_ghost';

/** One edit of `editor/applyEdit`: `range` (in the stated version) replaced by `text`. */
export interface TextEdit {
  range: Range;
  text: string;
}

export interface ApplyEditParams {
  path: string;
  /** The version the edits were made against; another version is refused as stale. */
  version?: number;
  /** Must not overlap and must lie inside the document (else error -32602). */
  edits: TextEdit[];
}

/** `edits/propose` params (Chad 0.8.84): a change to one open document, accepted or rejected as a whole. */
export interface EditProposal {
  /** Yours, unique among your live proposals; the same id again replaces it. */
  id: string;
  path: string;
  /** The version the edits were computed for (required). */
  version: number;
  /** 1 to 50, not overlapping, anywhere in the file. */
  edits: TextEdit[];
  /** On its pill and hint (80 characters). Default: its first changed line. */
  label?: string;
  /** Where the cursor goes after accepting, in the text after the edits (inside an edit's new text). */
  cursor?: Position;
  /** `'document'` (default): until accepted, rejected or it can't apply. `'typing'`: also gone once typing goes elsewhere. */
  lifetime?: 'document' | 'typing';
  /** `'diff'`: never as ghost text. */
  show?: 'auto' | 'diff';
  /** Ties proposals in several documents together. */
  group?: string;
  /** One of your commands, run after it's accepted. */
  command?: { id: string; args?: unknown };
  /** Gone after this long (`expired`, `timeout`). */
  expiresMs?: number;
}

/** Why a proposal wasn't taken in. */
export type ProposalRefusal = 'stale' | 'notOpen' | 'readOnly' | 'invalid' | 'off' | 'busy';

/** `edits/propose`'s answer, at once (not when the user decides). */
export interface ProposeAnswer {
  shown: boolean;
  /** Another source's proposals are showing; yours wait. */
  queued?: boolean;
  reason?: ProposalRefusal;
  /** `stale` / `readOnly`: Chad's version. */
  version?: number;
  /** `invalid` / `busy`: what was wrong. */
  message?: string;
}

/** `edits/withdraw` params: yours only; withdrawn proposals vanish without a result. */
export type WithdrawEditsParams = { ids: string[] } | { group: string } | { all: true };

/** How a proposal ended. */
export type ProposalOutcome = 'accepted' | 'partial' | 'rejected' | 'expired' | 'superseded';

/** `edits/didResolve` params. */
export interface ProposalResolvedParams {
  /** Your proposal's id (or the inline completion item's). */
  id: string;
  path?: string;
  outcome: ProposalOutcome;
  /** `partial`: `word` or `line`. */
  part?: 'word' | 'line';
  /** `expired`: `overlap`, `typedOver`, `modeLeft`, `closed`, `reloaded`, `timeout`, `turnedOff`; `superseded`: `replaced`, `queueFull`; `stale`: another file no longer read as expected. */
  reason?: string;
  /** `accepted` / `partial`: the document's version after it. */
  version?: number;
  /** How long it had shown (inline ghost text; Chad 0.8.96). */
  shownMs?: number;
}

/** Edit proposal caps (Chad 0.8.84): over one is refused `invalid` with the cap named. */
export const EDIT_PROPOSAL_LIMITS = {
  edits: 50,
  editText: 64 * 1024,
  proposalText: 256 * 1024,
  label: 80,
  perDocument: 20,
  live: 200,
  perSecond: 10,
} as const;

/** `notActive`, `busy` and `outOfRange` come from `editor/insertSnippet` (Chad 0.8.84). */
export type ApplyEditRefusal = 'stale' | 'notOpen' | 'readOnly' | 'notActive' | 'busy' | 'outOfRange';

export interface ApplyEditResult {
  applied: boolean;
  /** The document's version now. */
  version?: number;
  /** When not applied. */
  reason?: ApplyEditRefusal;
}

export interface HighlightDecoration {
  kind: 'highlight';
  range: Range;
  /** Default `accent`. */
  role?: Role;
  /** Default `background`. */
  style?: 'background' | 'underline';
}

export interface TextDecoration {
  kind: 'text';
  line: number;
  col?: number;
  text: string;
  /** Default `text_faint`. */
  role?: Role;
  /** Default `end`; `inline` puts it at `col`. */
  position?: 'end' | 'inline';
}

export interface SignDecoration {
  kind: 'sign';
  line: number;
  /** One or two characters. */
  text: string;
  /** Default `accent`. */
  role?: Role;
}

/** A gutter icon with a tooltip and a click command (Chad 0.8.84). Chad's own signs win on the same line. */
export interface GutterDecoration {
  kind: 'gutter';
  line: number;
  /** An icon name (`bookmark`, `comment`, `warning`) or one or two characters. */
  icon: string;
  /** Default `accent`. */
  role?: Role;
  tooltip?: string;
  /** One of your commands, run on click with `args`, else `{ path, line }`. */
  command?: string;
  args?: unknown;
}

/** A mark on the editor's scrollbar for lines `line..=endLine` (Chad 0.8.84). */
export interface ScrollbarDecoration {
  kind: 'scrollbar';
  line: number;
  endLine?: number;
  /** Default `accent`. */
  role?: Role;
}

export interface BlockLine {
  text: string;
  /** Default `text_muted`. */
  role?: Role;
}

/** A picture: PNG, JPEG, GIF (first frame), WebP or SVG (see `capabilities.imageFormats`). */
export interface BlockImage {
  path?: string;
  /** Its bytes in base64 (an SVG's text as it is, too). */
  data?: string;
  /** At most 40. Default: `data`'s own height; 10 for a `path`. */
  rows?: number;
  /** What's behind a transparent picture; default the editor. */
  background?: 'light' | 'dark';
}

export interface BlockDecoration {
  kind: 'block';
  line: number;
  /** Above the line instead of under it. */
  above?: boolean;
  lines?: BlockLine[];
  image?: BlockImage;
  /** A surface made with `place: "block"` (yours, or one a provider made for you). */
  surface?: string;
  /** Rows a `surface` block takes: default 12, at most 60. */
  rows?: number;
  /** Tints its rows in a box (`danger`: an error). */
  role?: Role;
}

/**
 * Hides text: whole lines (a `range` from column 0 of its first line to
 * column 0 of the line after its last), or characters of one line.
 */
export interface ConcealDecoration {
  kind: 'conceal';
  range: Range;
  /** Shown in place of the hidden text (one row for lines). */
  text?: string;
  /** For `text`; default `text_faint`. */
  role?: Role;
}

/** Lines `start..=end` shown as rendered rows while the cursor is outside them. */
export interface RegionDecoration {
  kind: 'region';
  start: number;
  end: number;
  lines?: BlockLine[];
  image?: BlockImage;
}

/** A button on a chrome header: runs `command` with `args`, the cursor in the box. */
export interface ChromeButton {
  title: string;
  command: string;
  args?: unknown;
  tooltip?: string;
  /** A Chad icon's name (`play`, `trash`, `arrow_up`), shown instead of the title. */
  icon?: string;
  /** Default `accent` for `buttons`, `text_muted` elsewhere. */
  role?: Role;
  /** In a `menu`: a line above it. */
  separator?: boolean;
}

/** A box around lines `start..=end` with a header row. */
export interface ChromeDecoration {
  kind: 'chrome';
  start: number;
  end: number;
  title?: string;
  status?: { text: string; role?: Role; /** A spinner before the text. */ busy?: boolean };
  /** The border's color; default none (a soft `accent` with the cursor inside). */
  role?: Role;
  /** Always on the header. */
  buttons?: ChromeButton[];
  /** On the header while the cursor is inside the box or the pointer over it. */
  toolbar?: ChromeButton[];
  /** Entries of the header's `…` menu. */
  menu?: ChromeButton[];
  /** Buttons in a one-row gap above the box, shown under the pointer (`+ Code`). */
  insert_above?: ChromeButton[];
  /** The same below the box, always shown: for the last one. */
  insert_below?: ChromeButton[];
  /** Only its text until the cursor is inside or the pointer over it. */
  quiet?: boolean;
  /**
   * The box can be dragged by its header. A drop runs `command` with `args`
   * and `before`: the `args` of the box it goes above, `null` when it goes
   * last. Each box has its own `args`.
   */
  drag?: { command: string; args?: Record<string, unknown> };
}

/**
 * A decoration in a set. With `id` (unique within the set) a later
 * `decorations/update` can replace or remove it alone.
 */
export type Decoration = (
  | HighlightDecoration
  | TextDecoration
  | SignDecoration
  | BlockDecoration
  | ConcealDecoration
  | RegionDecoration
  | ChromeDecoration
  | GutterDecoration
  | ScrollbarDecoration
) & { id?: string };

// ------------------------------------------------------------ text providers

/** `document/read` params: turn the file into a buffer's text. */
export interface ReadDocumentParams {
  path: string;
  /** The `[[documents]]` id that matched. */
  provider: string;
}

export interface ReadDocumentResult {
  /** The buffer's text (`\n` line breaks). */
  text: string;
  /** Its language (default: the provider's `language`). */
  languageId?: string;
}

/** A test a `test/parse` run was for. */
export interface TestParseTarget {
  /** Its full name (groups and name joined by the runner's `separator`). */
  name: string;
  file: string;
  /** Its 0-based line, if discovered. */
  line?: number | null;
}

/** `test/parse` params: a `[[test_runners]] format = "plugin"` run ended. */
export interface TestParseParams {
  /** The runner's `id`. */
  runner: string;
  /** The run folder. */
  root: string;
  /** The command line, for messages. */
  command: string;
  /** Its exit code (`null`: ended by a signal). */
  exitCode: number | null;
  success: boolean;
  /** Everything it printed (stdout and stderr, the end if very long). */
  output: string;
  outputTruncated: boolean;
  /** The runner's `report` file, if set and written; deleted after you answer. */
  report: string | null;
  /** The test file of the run (`null` for run all). */
  file: string | null;
  /** The tests the run was for (empty for run all). */
  tests: TestParseTarget[];
}

/** One test's result in a `test/parse` answer. */
export interface ParsedTest {
  /** The full name (or the tool's own name: matched as a JUnit report's names are). */
  name: string;
  /** Like JUnit's `classname`, if the tool has one. */
  classname?: string;
  /** Its file (absolute or relative to the run folder), if known. */
  file?: string;
  status: 'passed' | 'failed' | 'skipped' | 'errored';
  message?: string;
  /** 0-based line of the failure (default: from `message`, else the test's line). */
  line?: number;
  /** Shown as a diff with `actual`. */
  expected?: string;
  actual?: string;
  durationMs?: number;
  /** Its own output. */
  output?: string;
}

/** `test/parse` result. */
export interface TestParseResult {
  tests: ParsedTest[];
  /** Problems not tied to one test: fail the run's tests of `file` (all, without). */
  errors?: { file?: string; message: string }[];
  /** Shown in the Tests output. */
  notes?: string[];
}

/** `tests/discover` params: find the tests of `files`, or (no `files`) of the whole project under `root`. */
export interface TestsDiscoverParams {
  /** The `[[test_runners]] id`. */
  runner: string;
  /** The project folder. */
  root: string;
  /** Absolute paths; absent: the whole project. */
  files?: string[];
  reason: 'project' | 'open' | 'save' | 'changed' | 'refresh' | 'plugin';
}

/** A test, a group (class, `describe`) or a parametrized test's case, with what's under it. Lines are 0-based. */
export interface DiscoveredTest {
  /** Its full name, as the runner reports results and `${fullname}` passes it (`TestCalc::test_add[1-2]`). Unique in its file. */
  id: string;
  /** Shown in the Tests panel (default: `id`). */
  label?: string;
  /** Default: `group` with children, else `test`. A `test` with children is a parametrized test; the children are its cases. */
  kind?: 'test' | 'group';
  /** Default: its parent's line. */
  line?: number;
  /** Default: its last child's end, or `line`. */
  endLine?: number;
  /** What `${id}` / `${ids}` pass the runner (a pytest node id); default `id`. */
  runId?: string;
  children?: DiscoveredTest[];
}

/** `tests/discover` result: files with tests. An asked file not listed has none; for the whole project, every file not listed has none. */
export interface TestsDiscoverResult {
  files: { path: string; tests: DiscoveredTest[] }[];
  /** Shown under the Tests panel's tree. */
  notes?: string[];
}

/** `tests/changed` params: find tests again (`files` absent: the whole project; `runner` absent: all of yours). */
export interface TestsChangedParams {
  runner?: string;
  files?: string[];
}

/** A file's lines, 0-based. */
export interface CoverageLines {
  covered: number[];
  uncovered: number[];
  /** Ran, with a branch never taken. */
  partial?: number[];
}

/** `coverage/publish` params (`lines: null` clears the file's coverage). */
export interface CoveragePublishParams {
  path: string;
  lines: CoverageLines | null;
  /** What it's from, shown with it. */
  source?: string;
}

/** `coverage/load` params: Chad reads an LCOV or Cobertura XML report. */
export interface CoverageLoadParams {
  file: string;
  /** Default: told from its content. */
  format?: 'lcov' | 'cobertura';
  /** Folder its relative paths are under (default: the project root). */
  root?: string;
  /** Replace what's shown (default) or add to it. */
  replace?: boolean;
}

/** `document/write` params: turn the buffer's text back into the file's content. */
export interface WriteDocumentParams {
  /** The file to write (a new name with "save as"). */
  path: string;
  /** The file the buffer was read from. */
  source: string;
  provider: string;
  text: string;
  languageId: string;
  version: number;
}

/** `document/write` result: the file's new content, as text (`content`) or base64 bytes (`data`). Chad writes it. */
export interface WriteDocumentResult {
  content?: string;
  data?: string;
}

// --------------------------------------------------------------------- views

/** `view/children` params: the rows under `parent` (the top level without one). */
export interface ViewChildrenParams {
  view: string;
  parent?: string;
}

/** One entry of a row's menu. Default `args`: `{ view, item }`. */
export interface ItemAction {
  title: string;
  command: string;
  args?: unknown;
}

/** An icon button at a row's right (or in a view's header); `title` is its tooltip. Default `args`: `{ view, item }` (a header's: `{ view }`). */
export interface ItemButton {
  icon: string;
  title: string;
  command: string;
  args?: unknown;
}

/** A row of a tree view. */
export interface TreeItem {
  id: string;
  label: string;
  icon?: string;
  /** Dim text after the label. */
  detail?: string;
  tooltip?: string;
  /** The label's color (and the icon's, unless `iconRole`). */
  role?: Role;
  /** The icon's color. */
  iconRole?: Role;
  /** Working on it: a spinner in place of the icon. */
  busy?: boolean;
  /** The key of one of your tasks (`task/run`): while it runs, a spinner and Stop in place of the first button. */
  task?: string;
  /** A checkbox, ticked or not; the user's changes come as `view/didCheck`. */
  checkbox?: boolean;
  /** It has rows under it (asked for when expanded). */
  children?: boolean;
  expanded?: boolean;
  /** Run when the row is opened; default `args`: `{ view, item }`. */
  command?: string;
  args?: unknown;
  /** At most 3, shown at the row's right on hover and when selected; `a` runs the first. */
  buttons?: ItemButton[];
  /** What kind of row it is, for `[[menus]] place = "view_item"` rules (`view_item == 'device'`) (Chad 0.8.66). */
  contextValue?: string;
  /** At most 12: the row's menu (`.` or a right click). */
  actions?: ItemAction[];
}

/** What an empty view shows instead of rows: lines of text and buttons (default `args`: `{ view }`). */
export interface ViewWelcome {
  text: string;
  buttons?: ItemAction[];
}

export interface ViewChildrenResult {
  items: TreeItem[];
  /** Top level only: shown when `items` is empty. */
  welcome?: ViewWelcome;
}

/** `view/update` params: replaces the last one whole (left out: cleared). */
export interface ViewUpdateParams {
  view: string;
  /** On the header: a count or a short word (at most 8 characters); `0` / `''`: none. */
  badge?: number | string;
  /** A dim line above the rows. */
  message?: string;
  /** Header buttons instead of the manifest's `[[views]] buttons`. */
  buttons?: ItemButton[];
  /** Header menu entries instead of the manifest's `[[views]] actions`. */
  actions?: ItemAction[];
}

/** `view/didCheck` params: the user ticked (`checked`) or cleared a row's checkbox. */
export interface ViewDidCheckParams {
  view: string;
  item: string;
  checked: boolean;
}

export interface ViewVisibleParams {
  view: string;
  visible: boolean;
}

/** `view/refresh` params: `item`'s children changed (absent: the whole view). */
export interface ViewRefreshParams {
  view: string;
  item?: string;
}

/** `decorations/set` params: replaces your set `set` on `path` (an empty list clears it). */
export interface SetDecorationsParams {
  path: string;
  /** The version computed for; leave out only for results from the file on disk. */
  version?: number;
  set: string;
  decorations: Decoration[];
}

/**
 * `decorations/update` params: in your set `set` on `path`, replace the
 * items whose `id` matches, add the new ones and remove the ids in
 * `remove`; other items stay. Creates the set if missing.
 */
export interface UpdateDecorationsParams {
  path: string;
  version?: number;
  set: string;
  decorations?: Decoration[];
  remove?: string[];
}

/** `editor/markModified` params: mark an open buffer modified without changing its text. */
export interface MarkModifiedParams {
  path: string;
  /** Refused as `stale` when the buffer is at another version. */
  version?: number;
}

/** `task/run` params: a shell line Chad runs, streams to an Output channel and can stop. */
export interface TaskRunParams {
  /** Your name for it; a task with this key still running is restarted. */
  key: string;
  /** A shell line (`sh -c`; Windows `cmd /C`). */
  command: string;
  /** Default `command`. */
  label?: string;
  /** Absolute or relative to the project; default the project. */
  cwd?: string;
  env?: Record<string, string>;
  /** The Output channel; default `label`. */
  channel?: string;
  /** Empty the channel first (default true). */
  clear?: boolean;
  /** Open the Output panel on it (default true). */
  reveal?: boolean;
  /**
   * Problem matchers turning its output into diagnostics: your `[[problem_matchers]]` ids or built-in ones
   * (`$gcc`, `$tsc`, `$tsc-watch`, `$eslint-stylish`, `$python`, `$pytest`, `$rustc`). Findings are the set
   * `task:<key>`; the next run of the key replaces them. Needs `capabilities.problemMatchers`.
   */
  problemMatcher?: string | string[];
}

export interface TaskRunResult {
  key: string;
  pid?: number;
}

export interface TaskInfo {
  key: string;
  label: string;
  channel: string;
}

/** `task/exited` params. */
export interface TaskExitedParams {
  key: string;
  /** Absent when a signal ended it. */
  code?: number;
  /** It was stopped (`task/stop`, the user's Stop). */
  stopped?: boolean;
  /** It couldn't start. */
  error?: string;
  /** With `problemMatcher`: what its run found. */
  problems?: { errors: number; warnings: number; other: number };
}

/** A file operation of `workspace/applyEdit` (run first, in order). */
export type WorkspaceFileOp =
  | { op: 'create'; path: string; overwrite?: boolean; ignoreIfExists?: boolean }
  | { op: 'rename'; path: string; newPath: string; overwrite?: boolean; ignoreIfExists?: boolean }
  | { op: 'delete'; path: string; ignoreIfMissing?: boolean };

/** `workspace/applyEdit` params: text edits across files (open or not) and file operations, all or nothing. */
export interface WorkspaceEdit {
  /** What it does, for the user: the title of Chad's question and its message afterwards. */
  label?: string;
  /** Per file: edits in its current text (an open file: in `version`); paths as after `files`. */
  changes?: { path: string; version?: number; edits: TextEdit[] }[];
  files?: WorkspaceFileOp[];
}

/** `workspace/applyEdit` result. */
export interface WorkspaceEditResult {
  applied: boolean;
  /** `reason`: `stale`, `invalid`, `missing`, `exists`, `unsaved`, `outside`, `notText`, `folder`, `readOnly`, `tooMany`, `declined`, `io`. */
  failed?: { reason: string; message: string; path?: string };
}

/** `terminal/create` params: an interactive terminal in the panel (a REPL, a shell). */
export interface TerminalCreateParams {
  /** Your name for it; one of yours with this key still open is reused (shown again) unless `restart`. */
  key: string;
  /** Its tab's title; default the program's name (a shell's own title). */
  title?: string;
  /** Program and arguments (`['python3', '-i']`), found on PATH; default the user's shell. */
  command?: string[];
  /** Absolute or relative to the project; default the project. Must exist. */
  cwd?: string;
  /** Added to Chad's environment. */
  env?: Record<string, string>;
  /** Show the terminal panel with it in front (default true). */
  reveal?: boolean;
  /** Give it the keys too (default false). */
  focus?: boolean;
  /** `'panel'` (the only place today; others mean the panel). */
  place?: string;
  /** Keep it on screen after its program ends (default false). */
  keepOpen?: boolean;
  /** Close one open with this key and start a new one (default false). */
  restart?: boolean;
}

export interface TerminalCreateResult {
  key: string;
  /** Absent when unknown (and under `chad plugin run`, which starts none). */
  pid?: number;
  /** It was open already: nothing new started. */
  reused?: boolean;
}

/** `terminal/send` params. */
export interface TerminalSendParams {
  key: string;
  /** Typed as is (`'\u0003'` is Ctrl-C); line ends become Enter. */
  text: string;
  /** Press Enter after it (default true; not when `text` already ends with a line end). */
  newline?: boolean;
  /** Paste as one block: absent = several lines when the program turned bracketed paste on; true = always; false = typed line by line. */
  bracketed?: boolean;
}

export interface TerminalInfo {
  key: string;
  title: string;
  pid?: number;
}

/** `terminal/exited` params. */
export interface TerminalExitedParams {
  key: string;
  /** Absent when a signal ended it or the user closed it. */
  code?: number;
  /** The user closed it. */
  closed?: boolean;
}

export interface MarkModifiedResult {
  applied: boolean;
  reason?: 'notOpen' | 'stale';
}

/** A context key's value: on/off, or text, a number or a list `when` rules compare (`my.mode == 'cell'`, `'x' in my.list`, `my.count > 2`). `null` turns it off. Values other than booleans need `capabilities.contextValues`. */
export type ContextValue = boolean | number | string | Array<boolean | number | string> | null;

/** Whether a value counts as on in a plain rule (`my.key`): not null, false, 0 or "". */
export function contextValueIsOn(value: ContextValue | undefined): boolean {
  if (value === undefined || value === null || value === false || value === 0 || value === '') return false;
  return true;
}

/** `context/set` params: set a context key declared in your manifest's `[[contexts]]`. */
export interface ContextSetParams {
  /** The `[[contexts]]` id (in `when` rules: `<plugin id>.<id>`). */
  key: string;
  value: ContextValue;
}

/** `variables/set` params: names without your plugin id (letters, digits, `_`, `-`); `null` removes one. Templates read them as `${var:<plugin id>.<name>}`. */
export interface VariablesSetParams {
  variables: Record<string, string | null>;
}

/** One variable's change in `environment/set`. `prepend` / `append` put `value`'s entries first / last in a list such as `PATH` (never twice); `separator` defaults to the system's `PATH` separator, `""` is plain text. */
export interface EnvironmentVariable {
  value: string;
  op?: 'replace' | 'prepend' | 'append';
  separator?: string;
}

/** `environment/set` params: your changes to the environment of the user's new terminals, tasks, test runs and debug sessions in this project. `null` removes one of yours; `clear` drops all you set before first. */
export interface EnvironmentSetParams {
  variables: Record<string, EnvironmentVariable | null>;
  clear?: boolean;
  /** Shown with the changes (a terminal tab's tooltip): "Python venv .venv". */
  description?: string;
}

/** `editor/didChangeActive` params (`[process] active_editor = true`). No `path`: no file editor in front, or not one of your `[process] documents`. */
export interface ActiveEditorParams {
  path?: string;
  languageId?: string;
  version?: number;
  /** `scope = "app"` programs. */
  window?: number;
}

// ------------------------------------------------------------ watched files

/** What happened to a file. */
export type FileChangeType = 'created' | 'changed' | 'deleted';

export interface FileChange {
  /** Absolute. */
  path: string;
  type: FileChangeType;
}

/** `files/didChange` params: files you watch (`[process] watch`, `files/watch`) changed on disk. Each path once, sorted. `overflow`: too many to list (or Chad lost track): look again at everything you watch. */
export interface FilesDidChangeParams {
  changes: FileChange[];
  overflow?: boolean;
}

/** `files/watch` params: hear about `globs` too (relative to the project folder, `/`-separated; `glob:` in front allowed). The same `id` replaces that watch. */
export interface FilesWatchParams {
  id: string;
  globs: string[];
}

/** Changes in one `files/didChange` at most (more: `overflow`). */
export const MAX_FILE_CHANGES = 1000;

/** One file's mark (`files/decorate`). Only `path`: the file's mark in this set goes. */
export interface FileDecoration {
  /** Absolute, or relative to the project folder. */
  path: string;
  /** One or two characters at the right of the file tree row and the tab title. */
  badge?: string;
  /** Theme role of the badge and the name: a UI meaning (`danger`, `warning`, `success`, …) or a palette role (`red`, `yellow`, `overlay2`, …). Chad's own git and error colors win. */
  role?: string;
  /** One line, shown on hover with every other mark of the file. */
  tooltip?: string;
  /** The folders above it get a dot in `role`'s color. */
  propagate?: boolean;
  /** The name struck through. */
  strike?: boolean;
  /** The name faded (like an ignored file). */
  faded?: boolean;
}

/** `files/decorate` params: set `set` (your name for it) marks these files. `replace`: the set becomes exactly these (an empty list clears it); otherwise they're merged in, each file's earlier mark replaced. */
export interface FilesDecorateParams {
  set: string;
  decorations: FileDecoration[];
  replace?: boolean;
}

/** Files one `files/decorate` set marks at most. */
export const MAX_DECORATED_FILES = 50_000;
/** `files/decorate` sets one program may have. */
export const MAX_FILE_DECORATION_SETS = 16;

// --------------------------------------------------------------- selections

/** `anchor` (where it started) .. `active` (the cursor), end exclusive; equal: a cursor. */
export interface Selection {
  anchor: Position;
  active: Position;
}

/** What moved the selection: a key, a click or drag, anything else (a program's `editor/setSelection`). */
export type SelectionKind = 'keyboard' | 'mouse' | 'command';

/** `editor/didChangeSelection` params (`[process] selection_events = true`). The primary selection first. */
export interface DidChangeSelectionParams {
  path: string;
  version: number;
  selections: Selection[];
  kind: SelectionKind;
  /** `normal`, `insert`, `replace`, `visual`, `visualLine`, `visualBlock`, `cmdline`, `operatorPending`. */
  mode?: string;
  /** More than 1,000 selections: the rest were left out. */
  truncated?: boolean;
  /** `scope = "app"` programs. */
  window?: number;
}

/** `editor/didChangeVisibleRanges` params (`[process] visible_ranges = true`): the lines shown, whole lines. */
export interface DidChangeVisibleRangesParams {
  path: string;
  ranges: Range[];
  window?: number;
}

/** Where a revealed range goes. */
export type RevealAt = 'center' | 'top' | 'nearest';

/** `editor/setSelection` params: the file editor in front (it must show `path`, when given). */
export interface SetSelectionParams {
  path?: string;
  /** Only if the document is still at this version. */
  version?: number;
  /** The primary first; at least one. */
  selections: Selection[];
  reveal?: RevealAt;
}

/** `editor/reveal` params: scroll so `range` shows; the cursor stays. */
export interface RevealParams {
  path: string;
  range: Range;
  at?: RevealAt;
}

/** `editor/setSelection` and `editor/reveal` result. */
export interface SelectionResult {
  applied: boolean;
  version?: number;
  /** `notActive`: no file editor in front, or it shows another file. `stale`: another version. `busy`: the user is mid-command (a `:` line, an operator): try later. */
  reason?: 'notActive' | 'stale' | 'busy';
}

/** `window/didOpen` params (`[process] scope = "app"` programs). */
export interface WindowDidOpenParams {
  window: number;
  root: string;
}

/** `window/didClose` params (`[process] scope = "app"` programs). */
export interface WindowDidCloseParams {
  window: number;
}

/** `window/didChangeFocus` params (`[program] subscribe = { window_focus = true }`; Chad 0.8.84). */
export interface WindowDidChangeFocusParams {
  /** The window has focus now. */
  focused: boolean;
  /** Which window (`scope = "app"` programs). */
  window?: number;
}

// ---------------------------------------------------------------- secrets

/** Secret names: 1–64 of `A–Z a–z 0–9 _ . -`. */
export const SECRET_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** Largest secret value, in bytes (UTF-8). */
export const MAX_SECRET_BYTES = 65_536;

export interface SecretsGetParams {
  name: string;
}

export interface SecretsGetResult {
  /** null: nothing saved under this name. */
  value: string | null;
}

export interface SecretsSetParams {
  name: string;
  value: string;
}

export interface SecretsDeleteParams {
  name: string;
}

/** `secrets/prompt` params: Chad asks the user in a masked field. The result is `{ value }`, or null when cancelled. */
export interface SecretsPromptParams {
  name: string;
  title?: string;
  /** Why you need it, shown under the field. */
  purpose?: string;
  /** Save it under `name` (default true). */
  save?: boolean;
}

export interface SecretsPromptResult {
  value: string;
}

export type Severity = 'error' | 'warning' | 'info' | 'hint';

export interface Diagnostic {
  range: Range;
  /** Default `error`. */
  severity?: Severity;
  message: string;
  /** Who says so; default the plugin's name. */
  source?: string;
  code?: string | number;
  /** `unnecessary` (unused code), `deprecated` (Chad 0.8.66). */
  tags?: DiagnosticTag[];
  /** Other places that belong to it, shown under it in the hover card and the Problems list. At most `MAX_RELATED` (Chad 0.8.66). */
  relatedInformation?: RelatedInformation[];
  /** Quick fixes, offered in the code action menu and by Quick Fix. At most `MAX_FIXES` (Chad 0.8.66, `capabilities.diagnosticFixes`). */
  fixes?: Fix[];
}

export type DiagnosticTag = 'unnecessary' | 'deprecated';

/** Related places per diagnostic Chad keeps. */
export const MAX_RELATED = 64;
/** Fixes per diagnostic Chad keeps. */
export const MAX_FIXES = 16;

export interface RelatedInformation {
  /** Absolute. */
  path: string;
  range: Range;
  message?: string;
}

/**
 * A quick fix: `edits` of the diagnostic's own file and/or a `workspaceEdit` (other files, file operations), then
 * optionally one of your commands. Ranges are in the version the diagnostics were published for; Chad moves them
 * with lines edited above, and refuses the fix when its own lines changed. The file's edits are one undo step.
 */
export interface Fix {
  title: string;
  /** Edits of the diagnostic's file (`text`; `newText` is read too). */
  edits?: TextEdit[];
  workspaceEdit?: WorkspaceEdit;
  /** Listed first among yours. */
  isPreferred?: boolean;
  /** One of your commands, run after the edits. */
  command?: { id: string; args?: unknown };
}

/** `diagnostics/publish` params: replaces your set (default `default`) on `path`. */
export interface PublishDiagnosticsParams {
  path: string;
  version?: number;
  set?: string;
  diagnostics: Diagnostic[];
}

// --------------------------------------------------------------------- services

/** `service/request` params (caller to Chad). The result is the provider's answer. */
export interface ServiceRequestParams {
  service: string;
  method: string;
  params?: unknown;
  /** Before Chad 0.8.84: the lowest major version that works for you. Declare a range in `[[uses]] version` instead. */
  version?: number;
  /** How long the provider may take, in milliseconds (default: `[[uses]] timeout`, else 120 s; at most 600 s). Chad 0.8.84. */
  timeoutMs?: number;
}

/** `service/call` params (Chad to provider). `caller`, `options` and `callerDir` come from Chad. */
export interface ServiceCallParams {
  caller: string;
  service: string;
  method: string;
  params?: unknown;
  /** The caller's `[[uses]] options` for this service. */
  options?: Record<string, unknown>;
  callerDir: string;
}

/** `service/notify` as Chad delivers it: `caller` set for a provider, `provider` for a caller. */
export interface ServiceNotifyParams {
  caller?: string;
  provider?: string;
  service: string;
  method: string;
  params?: unknown;
}

/** `service/ended` params: `caller` (to a provider) or `provider` and `service` (to a caller). */
export interface ServiceEndedParams {
  caller?: string;
  provider?: string;
  service?: string;
}

/** The `data` of a `-32010` (service unavailable) error. */
export interface ServiceUnavailableData {
  service: string;
  missing: string[];
  /** One of `missing` is in your `requires`. */
  required: boolean;
  /** Why (Chad 0.8.84). */
  reason?: ServiceErrorReason;
  /** The provider it's about (`version`, `crashed`, `cantStart`, `disabled`). */
  provider?: string;
  /** The provider's version (`version`). */
  version?: string;
  /** The range you declared (`version`). */
  range?: string;
}

/** `theme/didChange` params. */
export interface ThemeParams {
  name: string;
  dark: boolean;
  /** Theme roles as `#rrggbb` (`bg`, `text`, `accent`…). */
  colors: Record<string, string>;
  font?: string;
  fontSize?: number;
}

// --------------------------------------------------------------- Vim editing (Chad 0.8.84)

/** How a Vim range is shaped: characters, whole lines, or a block (column range per line). */
export type VimRangeKind = 'char' | 'line' | 'block';

/** Where a Vim command was typed: `operator` is after `d`, `c`, `y` or a plugin operator. */
export type VimMode = 'normal' | 'visual' | 'operator';

/** `provide/motion` params: answer within 100 ms (typing waits). */
export interface MotionParams {
  /** Your `[[motions]]` id. */
  motion: string;
  path?: string | null;
  languageId: string;
  version: number;
  from: Position;
  /** At least 1. */
  count: number;
  /** The user typed the count. */
  counted?: boolean;
  /** With `char = true`: the character typed after the keys. */
  char?: string;
  mode: VimMode;
}

/** `provide/motion` answer (or `null`: no motion here). */
export interface MotionAnswer {
  to: Position;
  /** Overrides the manifest's `linewise` this time. */
  linewise?: boolean;
  /** Overrides the manifest's `inclusive` this time. */
  inclusive?: boolean;
}

/** A register's contents (`text` as Vim's `getreg()`: lines joined by `\n`). */
export interface RegisterValue {
  text: string;
  kind: VimRangeKind;
}

/** `provide/operator` params: answer within 100 ms. */
export interface OperatorParams {
  /** Your `[[operators]]` id. */
  operator: string;
  path?: string | null;
  languageId: string;
  version: number;
  /** End exclusive; `line`: column 0 of the first line to the end of the last. */
  range: Range;
  kind: VimRangeKind;
  /** `block`: each line's part. */
  blocks?: Range[];
  text: string;
  /** The register the user named (`"a`), else `"`. */
  register: string;
  registerValue?: RegisterValue | null;
  count: number;
  /** The characters typed after the motion (`chars` in the manifest). */
  chars?: string[];
  /** Run on a Visual selection. */
  visual?: boolean;
  cursor: Position;
}

/** `provide/operator` answer (or `null`): non-overlapping edits in the text as asked about, applied as one undo step. */
export interface OperatorAnswer {
  edits: TextEdit[];
  /** Where the cursor goes, in the text after the edits (default: the range's start). */
  cursor?: Position;
  /** Written as a yank is: to the register the user named, else `"` and `0`. */
  register?: RegisterValue;
}

/** `provide/textObject` params: answer within 100 ms. */
export interface TextObjectParams {
  /** Your `[[text_objects]]` id. */
  object: string;
  path?: string | null;
  languageId: string;
  version: number;
  at: Position;
  /** `i<key>`; else `a<key>`. */
  inner: boolean;
  count: number;
  /** The Visual selection (end inclusive). */
  selection?: Range;
}

/** `provide/textObject` answer (or `null`). */
export interface TextObjectAnswer {
  range: Range;
  linewise?: boolean;
}

/** `editor/registers` params: write `set` (`A`–`Z` append), then read `get` (all named registers without it). */
export interface RegistersParams {
  get?: string[];
  set?: Record<string, RegisterValue>;
}

/** `editor/registers` answer: the registers asked for that hold something. */
export interface RegistersAnswer {
  registers: Record<string, RegisterValue>;
}

/** Chad gives each Vim request this long, then cancels it. */
export const VIM_DEADLINE_MS = 100;
