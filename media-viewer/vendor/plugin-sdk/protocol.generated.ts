// Chad plugin protocol types: generated from crates/chad-plugin-api/schema/protocol.json
// by `just sdk-types`. Do not edit; protocol.ts re-exports them.

/** One of `auth/getAccounts`' answer (accounts the user allowed it). */
export interface AccountEntry {
  id: string;
  label: string;
  /** Its sign-in stopped working: `auth/getSession` with `ask` signs in again. */
  needsSignIn: boolean;
}

/** An account (no token). */
export interface AccountRef {
  id: string;
  label: string;
}

/** `capabilities.accounts`: the providers this plugin may name (its `accounts:` permissions that Chad knows). */
export interface AccountsCapability {
  providers: ProviderInfo[];
  version: number;
}

/** `-32014`'s `data`. */
export interface AccountsErrorData {
  reason: AccountsReason;
}

/** Why `auth/getSession` with `ask` or `new` gave no session (`-32014`'s `data.reason`; `silent` answers `null` instead). */
export type AccountsReason = "declined" | "cancelled" | "busy" | "unavailable" | "locked" | "needsConsent" | "needsSignIn";

/** `agent/open` params. */
export interface AgentOpenParams {
  thread: string;
}

/** `agent/start` params. */
export interface AgentStartParams {
  /** The first message (Markdown; `@path` names files as in the composer). */
  prompt: string;
  /** An agent's id (`claude`, `codex`, …; absent: the user's current one). */
  provider?: string | null;
  /** Show it in the agent panel (else it works in the background). */
  show?: boolean;
  /** The thread's title (absent: made from the prompt). */
  title?: string | null;
}

/** `agent/start` answer. */
export interface AgentStarted {
  /** The agent's id. */
  provider: string;
  /** The thread's id: what `context.thread` of its tool calls says, and what `agent/open` takes. */
  thread: string;
}

/** Where `ui/pickColor` opens. */
export type AnchorPlace = "cursor" | "center";

/** `auth/getSession`'s answer (or `null`). */
export interface AuthSession {
  accessToken: string;
  account: AccountRef;
  /** Seconds since 1970 when it stops working (absent: it doesn't). */
  expiresAt?: number | null;
  /** Stable while the token set is the same; named in `auth/didChangeSessions`. */
  id: string;
  provider: string;
  /** What the token may do (at least what was asked). */
  scopes: string[];
  /** `"bearer"`. */
  tokenType: string;
}

/** An editor picker a plugin can open (`editor/openPicker`). */
export type BuiltinPicker = "files" | "allFiles" | "grep" | "buffers";

/** `panel/event` `kind: "hit"`'s `value`: what the user did on a canvas's hit region (Chad 0.8.84). The event's `id` is the canvas's. */
export interface CanvasHit {
  /** The region's `hit` id. */
  id: string;
  kind: CanvasHitKind;
  /** Keys held: `shift`, `ctrl`, `alt`, `cmd`. */
  mods?: string[];
  /** Where, in viewBox units (a key's: the region's middle). */
  x: number;
  y: number;
}

/** What happened on a hit region. */
export type CanvasHitKind = "doubleClick" | "click" | "contextMenu" | "enter" | "leave" | "dragStart" | "drag" | "dragEnd";

/** `panel/event` `kind: "view"`'s `value`: the part of a zoomable canvas shown, sent when the user stops zooming or panning (Chad 0.8.84), so a program can send more detail for it. */
export interface CanvasView {
  height: number;
  /** 1: the whole viewBox fits; up to 64. */
  scale: number;
  width: number;
  /** Its left edge, in viewBox units. */
  x: number;
  /** Its top edge. */
  y: number;
}

/** A code lens from a plugin (`document/codeLens` result item): a clickable title shown above `line` (0-based) that runs `command` with `args`. */
export interface CodeLens {
  args?: unknown;
  command: string;
  line: number;
  title: string;
  tooltip?: string | null;
}

/** One color in a document (LSP's `ColorInformation`). */
export interface ColorInformation {
  color: RgbaColor;
  range: ColorRange;
}

/** One way to write a color (LSP's `ColorPresentation`): `label` in the picker's format row; `textEdit.newText` (else `label`) is written over the color. `additionalTextEdits` (an import) aren't applied yet. */
export interface ColorPresentation {
  additionalTextEdits?: ColorTextEdit[];
  label: string;
  textEdit?: ColorTextEdit | null;
}

/** `colors/presentations` params: how `color` would be written over `range` (one of your colors). */
export interface ColorPresentationsParams {
  color: RgbaColor;
  languageId: string;
  path: string;
  range: ColorRange;
  version: number;
}

/** From `start` up to (not including) `end`, in characters. */
export interface ColorRange {
  end: Cursor;
  start: Cursor;
}

/** An edit of a presentation (LSP's `TextEdit`; `text` is read too). */
export interface ColorTextEdit {
  newText: string;
  range: ColorRange;
}

/** `initialize` `capabilities.colors` (Chad 0.8.86): `[[colors]]`, `[[palettes]]`, `ui/pickColor` and the kit `color` control's options (`mode`, `alpha`, `formats`, `palette`, `live`, `contrast`). */
export interface ColorsCapability {
  /** The picker can sample a color from the screen on this system. */
  eyedropper: boolean;
  /** The notations Chad writes (`FORMATS`). */
  formats: string[];
  version: number;
}

/** The editor state when a command ran (`command/execute.context`). */
export interface CommandContext {
  cursor?: Cursor | null;
  file?: string | null;
  languageId?: string | null;
  /** Defaults to the host's project root when `None`. */
  projectRoot?: string | null;
  /** What a menu entry was picked on (`[[menus]]`): the file or folder right-clicked in the Explorer, the tab's file, the file in front for the editor's menus. Absent otherwise. */
  resource?: string | null;
  /** Every file or folder it acts on: the Explorer's marked ones when the click was on one of them (else just `resource`). Absent when there's no `resource`. */
  resources?: string[];
  /** The selected text in visual mode, `null` without a selection. */
  selection?: string | null;
  /** The surface tab in front (`s3`), `null` when it isn't one. */
  surface?: string | null;
  /** The word under the cursor (letters, digits, `_`), `null` when there's none. */
  word?: string | null;
}

/** `capabilities.uiKit.companion`. */
export interface CompanionCapability {
  /** The components the phone draws. An older phone app draws fewer: the rest show there as “Open on your computer”. */
  components: string[];
  version: number;
}

/** 0-based cursor position. */
export interface Cursor {
  col: number;
  line: number;
}

/** `auth/didChangeSessions` params: session ids only, never tokens. */
export interface DidChangeSessionsParams {
  added?: string[];
  changed?: string[];
  provider: string;
  removed?: string[];
}

/** `colors/document` params. */
export interface DocumentColorsParams {
  languageId: string;
  path: string;
  /** The lines shown (and a screen around them): answer at least these (more is fine; Chad keeps at most 2,000 colors per file). */
  range: ColorRange;
  /** The whole text; absent when your program follows the document (`document_changes`) and already has this version. */
  text?: string | null;
  /** The version the answer is for (an answer for an older one is dropped). */
  version: number;
}

/** `document/didOpen` / `document/didSave` params (`didClose` has only `path`). */
export interface DocumentParams {
  languageId?: string | null;
  path: string;
}

/** `capabilities.editProposals`. */
export interface EditProposalsCapability {
  version: number;
}

/** `command/execute` params. */
export interface ExecuteParams {
  args?: unknown;
  command: string;
  context?: CommandContext;
  /** Run from the phone (the companion): send it back on what the command opens and asks (`panel/open`, `ui/notify`…), so those go to that phone and not to the computer. The SDKs do (Chad 0.8.106). */
  origin?: string | null;
}

/** `initialize` params `features`: only what varies at run time for one API level (everything else is implied by `api`). */
export interface Features {
  /** `decorations/set` kinds drawn. */
  decorations?: string[];
  /** `[[menus]]` places. */
  menus?: string[];
  /** Built-in problem matchers. */
  problemMatchers?: string[];
  /** Where surfaces can be placed. */
  surfacePlaces?: string[];
  /** `[[views]]` features. */
  viewFeatures?: string[];
}

/** One change in `fs/didChange`. */
export interface FsChange {
  type: FsChangeType;
  uri: string;
}

/** How a file changed. */
export type FsChangeType = "created" | "changed" | "deleted";

/** `fs/delete`, `vfs/delete`. */
export interface FsDeleteParams {
  recursive?: boolean;
  uri: string;
}

/** `fs/didChange` (provider → Chad). */
export interface FsDidChangeParams {
  changes: FsChange[];
}

/** A page of a folder (at most `PAGE_MAX` entries); `cursor`: more. */
export interface FsDirectory {
  cursor?: string | null;
  entries: FsEntry[];
}

/** One entry of a folder. */
export interface FsEntry {
  mtime?: number | null;
  /** One path segment (no `/`). */
  name: string;
  readonly?: boolean;
  size?: number | null;
  type: FsFileType;
}

/** `data` of a `-32015` error. */
export interface FsErrorData {
  kind: FsErrorKind;
  uri?: string | null;
}

/** What went wrong (`data.kind` of a `-32015` error). */
export type FsErrorKind = "notFound" | "exists" | "notADirectory" | "isADirectory" | "noPermissions" | "unavailable" | "changed" | "tooLarge" | "unsupported" | "invalid";

/** The version a write expects to replace. */
export interface FsExpect {
  etag?: string | null;
  mtime?: number | null;
  size?: number | null;
}

/** File or folder. */
export type FsFileType = "file" | "directory";

/** `fs/readDirectory`, `vfs/readDirectory`. */
export interface FsReadDirectoryParams {
  /** The last page's `cursor`. */
  cursor?: string | null;
  uri: string;
}

/** `fs/readFile`: `spool` is an empty file Chad made; a provider answering over `INLINE_MAX` writes the bytes there and answers `spooled`. */
export interface FsReadFileParams {
  spool?: string | null;
  uri: string;
}

/** `fs/readFile`'s answer: exactly one of `data` (base64), `text` (UTF-8) or `spooled`, always with `stat`. `vfs/readFile` answers `data` (or `spool`, a file Chad made holding the bytes, for big ones). */
export interface FsReadFileResult {
  data?: string | null;
  /** `vfs/readFile` only: where Chad put a big file's bytes. */
  spool?: string | null;
  spooled?: boolean;
  stat?: FsStat | null;
  text?: string | null;
}

/** `fs/rename`, `fs/copy`, `vfs/rename`. */
export interface FsRenameParams {
  newUri: string;
  overwrite?: boolean;
  uri: string;
}

/** What `fs/stat` answers (and `fs/readFile`, `fs/writeFile` with it). When a file changes, `mtime` must advance or `etag` change. */
export interface FsStat {
  ctime?: number | null;
  etag?: string | null;
  /** A symbolic link (its target's stat is given). */
  link?: boolean;
  /** Milliseconds since the epoch. */
  mtime?: number | null;
  /** Read-only: `true` or the reason. */
  readonly?: Readonly | null;
  size?: number | null;
  type: FsFileType;
}

/** `fs/unwatch`. */
export interface FsUnwatchParams {
  id: number;
}

/** `fs/stat`, `fs/createDirectory`, `vfs/stat`, `vfs/createDirectory`. */
export interface FsUriParams {
  uri: string;
}

/** `fs/watch`: send `fs/didChange` for `uri` (and below it, `recursive`) until `fs/unwatch { id }`. */
export interface FsWatchParams {
  excludes?: string[];
  id: number;
  recursive?: boolean;
  uri: string;
}

/** `fs/writeFile`, `vfs/writeFile`: the bytes as `data` (base64) or `text`, or (Chad → provider, over `INLINE_MAX`) in `spool`. */
export interface FsWriteFileParams {
  /** It may not exist yet. */
  create?: boolean;
  data?: string | null;
  /** Only over this version, else `changed`. */
  expect?: FsExpect | null;
  /** It may exist (replaced). */
  overwrite?: boolean;
  spool?: string | null;
  text?: string | null;
  uri: string;
}

/** `fs/writeFile`'s answer: the new version. */
export interface FsWriteFileResult {
  stat: FsStat;
}

/** `auth/getAccounts` params. */
export interface GetAccountsParams {
  provider: string;
}

/** `auth/getSession` params. */
export interface GetSessionParams {
  /** One of `auth/getAccounts`' ids (else the plugin's remembered account, else the only one, else the user picks). */
  account?: string | null;
  mode?: SessionMode;
  provider: string;
  /** Why, shown quoted on the question (≤ 200 characters). */
  reason?: string | null;
  /** The token was refused (a 401): renew it, or check it still works. */
  refresh?: boolean;
  scopes?: string[];
}

/** `initialize` params `capabilities`: optional protocol features this Chad has. A missing key means "not supported". */
export interface HostCapabilities {
  /** Accounts (Chad 0.8.84): `auth/getSession`, `auth/getAccounts`, `auth/didChangeSessions` and `-32014`, with the providers this plugin may name (its `accounts:` permissions Chad knows); absent: none. */
  accounts?: AccountsCapability | null;
  /** `[process] active_editor`: `editor/didChangeActive`. */
  activeEditor?: boolean;
  /** Agent tools' results and `agent/beforeTool` answers may carry `ui`, a UI kit tree shown in the conversation (Chad 0.8.84). */
  agentBlocks?: boolean;
  /** `[[agent_commands]]` in every agent's `/` menu, `agentCommands/run` (Chad 0.8.84). */
  agentCommands?: boolean;
  /** `[[agent_context]]` in every agent's `@` menu, `provide/agentContext` and `agentContext/resolve` (Chad 0.8.84). */
  agentContext?: boolean;
  /** `subscribe = { agent_tools }`: `agent/beforeTool` and `agent/afterTool` (Chad 0.8.84). */
  agentHooks?: boolean;
  /** `agent/start` and `agent/open` (Chad 0.8.105). */
  agentStart?: boolean;
  /** `[process] scope = "app"`: `window/didOpen`, `window/didClose`. */
  appScope?: boolean;
  /** `editor/applyEdit`. */
  applyEdit?: boolean;
  /** Chad sends `$/cancelRequest` for requests it no longer wants, to programs whose `initialize` result says `cancelRequest: true`. */
  cancelRequest?: boolean;
  /** What a `chrome` box can do: `icons`, `menu`, `insert`, `quiet`, `busy`, `outputs`, `drag`. Missing: a title, a status and text buttons. */
  chromeFeatures?: string[];
  /** `env/clipboardRead` (with `clipboard = "read"`) and `env/clipboardWrite` (Chad 0.8.84). */
  clipboard?: boolean;
  /** Colors (Chad 0.8.86): `[[colors]]`, `[[palettes]]`, `ui/pickColor` and the kit `color` control's options; absent: none. */
  colors?: ColorsCapability | null;
  /** `context/set` values other than `true` / `false` (text, numbers, lists, `null`), and `when` rules comparing them (`==`, `!=`, `=~`, `in`, `<`, `>`) and the built-in resource keys. */
  contextValues?: boolean;
  /** `[[contexts]]` and `context/set`. */
  contexts?: boolean;
  /** `coverage/publish` and `coverage/load`; `[[test_runners]]` `coverage_args` / `coverage_report` (Run with coverage). */
  coverage?: boolean;
  /** The debugger beyond `debug/start`: `debug/customRequest`, `debug/breakpoints`, `debug/setBreakpoints`, `debug/console`; `debug/didStart`, `debug/stopped`, `debug/didTerminate`, `debug/event`, `debug/breakpointsChanged`; and `debug/resolveConfiguration` for `[[debug_adapters]] resolve`. */
  debug?: boolean;
  /** `decorations/update` and decoration `id`s. */
  decorationUpdates?: boolean;
  /** The `decorations/set` kinds drawn (empty: none). */
  decorations?: string[];
  /** `diagnostics/publish` entries' `fixes` (quick fixes), `relatedInformation` and `tags`. */
  diagnosticFixes?: boolean;
  /** `diagnostics/publish`. */
  diagnostics?: boolean;
  /** `diagnostics/get` and `subscribe = { diagnostics }` → `diagnostics/didChange` (Chad 0.8.84). */
  diagnosticsRead?: boolean;
  /** `[process] document_changes`: `document/didOpen` with the text, `document/didChange`, and `document/codeLens` by version. */
  documentChanges?: boolean;
  /** `[process] documents` filters the `document/*` notifications. */
  documentFilter?: boolean;
  /** `[[documents]]`: `document/read` and `document/write`. */
  documents?: boolean;
  /** `menus/set`: sections of menus filled at run time (Chad 0.8.84). */
  dynamicMenus?: boolean;
  /** `edits/propose`, `edits/withdraw` → `edits/didResolve` (Chad 0.8.84): `{ "version": 1 }`; absent: none. */
  editProposals?: EditProposalsCapability | null;
  /** `[process] selection_events` / `visible_ranges` (`editor/didChangeSelection`, `editor/didChangeVisibleRanges`), `editor/setSelection` and `editor/reveal`. */
  editorSelection?: boolean;
  /** `environment/set`: changes to the environment of the user's terminals, tasks, test runs and debug sessions. */
  environment?: boolean;
  /** `files/decorate`: marks on files in the file tree and on tabs. */
  fileDecorations?: boolean;
  /** `[[file_nesting]]` (Chad 0.8.84). */
  fileNesting?: boolean;
  /** `[process] watch`, `files/watch`, `files/unwatch` → `files/didChange`. */
  fileWatch?: boolean;
  /** `[process] hover_provide`: `document/hover` without `hover`, answered with a section of your own. */
  hoverSections?: boolean;
  /** `[process] idle_stop`. */
  idleStop?: boolean;
  /** Picture formats blocks show. Missing: `png` only. */
  imageFormats?: string[];
  /** `[process] inline_completion`: `document/inlineCompletion`. */
  inlineCompletion?: boolean;
  /** `"anywhere"`: inline completion items may carry `edits` and ranges off the cursor's line, shown as proposals (Chad 0.8.84); absent: the cursor's line only. */
  inlineCompletionRanges?: string | null;
  /** `[program] inline`: request context, prefetch and feedback, and items for other files (`file`) (Chad 0.8.96): `{ "version": 1 }`; absent: none. */
  inlineContext?: InlineContextCapability | null;
  /** `editor/insertSnippet` (Chad 0.8.84). */
  insertSnippet?: boolean;
  /** `[[keymaps]] layer` and `group` (Chad 0.8.84). */
  keyLayers?: boolean;
  /** `[[keymaps]] when`. */
  keymapWhen?: boolean;
  /** `languageServer/notify`, and `languageServer/didReceive` / `languageServer/clientCommand` for a `[[language_servers]]` `forward` / `client_commands`. */
  languageServerMessages?: boolean;
  /** `editor/locale` and `l10n/<locale>.toml` manifest translations (Chad 0.8.84). */
  locale?: boolean;
  /** `editor/markModified`. */
  markModified?: boolean;
  /** `[[menus]]`: the places this Chad has (`editor`, `explorer`, …; empty: none). */
  menus?: string[];
  /** `ui/notify` (notifications with actions, modal). */
  notify?: boolean;
  /** `env/openExternal` (Chad 0.8.84). */
  openExternal?: boolean;
  /** `task/run { problemMatcher }` and `[[problem_matchers]]`: the built-in matchers this Chad has (empty: none, no matchers at all). */
  problemMatchers?: string[];
  /** `ui/progress/begin`, `ui/progress/report`, `ui/progress/end`, `ui/progress/cancel`. */
  progress?: boolean;
  /** `editor/registers`: the named registers (Chad 0.8.84). */
  registers?: boolean;
  /** `[[renderers]]`: `provide/render` and `provide/link` (Chad 0.8.84). */
  renderers?: boolean;
  /** `scm/status`, `scm/diff`, `scm/log`, `subscribe = { scm }` → `scm/didChange`, and the `scm_title`, `scm_file`, `scm_commit` menu places (Chad 0.8.84). */
  scm?: boolean;
  /** `secrets/get`, `secrets/set`, `secrets/delete`, `secrets/prompt`, and `ui/input` `secret`. */
  secrets?: boolean;
  /** `service/request`, `service/call`, `service/notify`, `service/ended` (dependencies and services). */
  services?: boolean;
  /** `settings/set`: write one of the plugin's own settings (Chad 0.8.84). */
  settingsSet?: boolean;
  /** What `ui/status` items carry beyond text, icon, tooltip, command and spinner: `STATUS_FEATURES` (empty: none; Chad 0.8.84). */
  statusFeatures?: string[];
  /** `[[surfaces]] files`: `surface/open`, `surface/save`, `surface/revert` and `surface/update` `dirty`. */
  surfaceFiles?: boolean;
  /** The `surface/create` `place` values this Chad shows (empty: tabs only). */
  surfacePlaces?: string[];
  /** `task/run`, `task/stop`, `task/list`, `task/exited`. */
  tasks?: boolean;
  /** `[[templates]]` (Chad 0.8.84). */
  templates?: boolean;
  /** `subscribe = { terminal }`: `terminal/commandStarted` and `terminal/commandFinished` (Chad 0.8.84). */
  terminalEvents?: boolean;
  /** `[[terminal_links]]` and `provide/terminalLinks` (Chad 0.8.84). */
  terminalLinks?: boolean;
  /** `[[terminal_profiles]]` (Chad 0.8.84). */
  terminalProfiles?: boolean;
  /** `terminal/create`, `terminal/send`, `terminal/show`, `terminal/close`, `terminal/list`, `terminal/exited`. */
  terminals?: boolean;
  /** `tests/discover` to programs of plugins with a `[[test_runners]]` `[test_runners.discovery] program = true`, and `tests/changed`. */
  testDiscovery?: boolean;
  /** `test/parse` to programs of plugins with a `[[test_runners]]` `format = "plugin"`. */
  testParse?: boolean;
  /** `theme/didChange` to programs whose result says `theme: true`. */
  theme?: boolean;
  /** The native UI kit: `panel/*`, `[[panels]]` (Chad 0.8.84); absent: none. */
  uiKit?: UiKitCapability | null;
  /** `variables/set`, read by the manifest's `${var:<plugin>.<name>}`. */
  variables?: boolean;
  /** What tree views can carry beyond the first version (row buttons, checkboxes, busy rows, icon colors, welcome content, `view/update`): `chad_plugin_sdk::views::FEATURES` (empty: none). */
  viewFeatures?: string[];
  /** `[[views]]`: `view/children`, `view/visible`, `view/refresh`. */
  views?: boolean;
  /** `[[operators]]`, `[[motions]]` and `[[text_objects]]`: `provide/operator`, `provide/motion`, `provide/textObject` (Chad 0.8.84). */
  vimExtensions?: boolean;
  /** Virtual files (Chad 0.8.84): the schemes registered in this window (`vfs/*` reaches them; `[[file_systems]]` adds yours). */
  virtualFiles?: VirtualFilesCapability | null;
  /** `workspace/applyEdit`: edits across files, open or not, and file creates, renames and deletes. */
  workspaceEdit?: boolean;
  /** Workspace trust (Chad 0.8.84): `initialize`'s `project.trusted`, `workspace/didChangeTrust`, `workspace/requestTrust` and the `-32013` refusal: `{ "version": 1 }`; absent: every folder is trusted. */
  workspaceTrust?: WorkspaceTrustCapability | null;
}

/** `initialize` params `plugin`. */
export interface InitPlugin {
  /** Its data folder (caches; also `CHAD_PLUGIN_DATA`). */
  data: string;
  /** The plugin's folder. */
  dir: string;
}

/** `initialize` params `project`. */
export interface InitProject {
  root: string;
  /** The folder is trusted (Chad 0.8.84): `false` in a restricted folder, where only `untrusted = "full"` programs start. Absent (older Chads): trusted. */
  trusted?: boolean;
}

/** `initialize` params. */
export interface InitializeParams {
  /** The plugin API level in effect (`"1.0"`). */
  api?: string;
  /** What this Chad supports beyond protocol 1 as first released (absent from older Chads: treat as all `false`). */
  capabilities?: HostCapabilities;
  /** This Chad's version. */
  chad?: string;
  chadVersion: string;
  /** What varies at run time for the same API level (decoration kinds drawn, surface places, menu places). */
  features?: Features;
  plugin?: InitPlugin;
  pluginDir: string;
  project?: InitProject;
  projectRoot: string;
  protocolVersion: number;
  /** `"app"` for a program shared by every window; absent otherwise. */
  scope?: string | null;
  settings?: unknown;
  /** The plugin's `[[variables]]` values known now (id → value). */
  variables?: Record<string, unknown>;
  /** `[process] scope = "app"`: the id of the window that started the program (every message from Chad carries its window's id). */
  window?: number | null;
}

/** `capabilities.inlineContext`. */
export interface InlineContextCapability {
  version: number;
}

/** Severity of a `ui/message`. */
export type Level = "info" | "warning" | "error";

/** One notification: its params (absent: any JSON). */
export interface MessageSchema {
  description?: string;
  params?: unknown;
}

/** One method: what it takes and what it answers (each absent: any JSON). */
export interface MethodSchema {
  description?: string;
  params?: unknown;
  result?: unknown;
}

/** `auth/offerKey` params: the key a plugin kept itself (a `key` provider only). Chad asks the user once per plugin and provider whether to save it as their account; the plugin should then delete its own copy. */
export interface OfferKeyParams {
  key: string;
  /** What to call the account (`Work key`); else Chad names it. */
  label?: string | null;
  provider: string;
}

/** `auth/offerKey`'s answer. */
export interface OfferKeyResult {
  /** Saved as the user's account (and this plugin may use it): delete your own copy and use `auth/getSession` from now on. */
  accepted: boolean;
}

/** Kind of text appended to an Output channel. */
export type OutputKind = "stdout" | "stderr" | "info" | "error";

/** A palette a plugin passes (kit `palette`, `ui/pickColor` `palettes`). */
export interface PaletteColors {
  /** Colors in any notation Chad reads. */
  colors: string[];
  /** Shown over its swatches. */
  name: string;
}

/** `colors/palette` params (a `dynamic` palette, as a picker opens). */
export interface PaletteParams {
  /** The palette's `id`. */
  id: string;
  languageId?: string | null;
  /** The file the picker is over, if any. */
  path?: string | null;
}

/** `ui/pickColor` `anchor`: `"cursor"`, `"center"`, or `{ range }` in the editor in front (`path`: only when that file is in front). */
export type PickAnchor = AnchorPlace | {
  path?: string | null;
  range: ColorRange;
};

/** `ui/pickColor` params: everything is optional. */
export interface PickColorParams {
  /** Alpha can change (default false: the value's alpha is kept). */
  alpha?: boolean;
  /** Where it opens (default `"cursor"`). */
  anchor?: PickAnchor | null;
  /** A contrast readout against this background (a color), or `true`: against the editor's. */
  contrast?: unknown;
  /** The notations offered, first the default (`hex`, `rgb`, `hsl`, `oklch`; default `["hex"]`). */
  formats?: string[];
  /** Palettes after the theme's (and your `[[palettes]]`). */
  palettes?: PaletteColors[];
  /** Over the picker (at most 80 characters). */
  title?: string | null;
  /** The color it opens on (any notation Chad reads; default black). */
  value?: string | null;
}

/** `ui/pickColor` result (`null`: cancelled). */
export interface PickColorResult {
  /** The notation chosen (`hex`, `rgb`, `hsl`, `oklch`). */
  format: string;
  /** The color written in it (`rgb(255, 0, 0)`). */
  text: string;
  /** `#rrggbb`, or `#rrggbbaa` when not opaque. */
  value: string;
}

/** An entry of a `ui/pick` list. */
export interface PickItem {
  detail?: string | null;
  label: string;
  /** Returned to the plugin when chosen. Don't use `null`: it looks like cancelling. */
  value: unknown;
}

/** A key that accepts the selected item with another meaning than ⏎ (`<C-v>`: open in a split). The result's `action` is its `id`. */
export interface PickerAction {
  id: string;
  /** Vim notation: `<C-v>`, `<C-y>`, `<M-CR>`. */
  keys: string;
  /** Shown in the picker's footer. */
  title?: string | null;
}

/** One row of a `picker/open` picker. */
export interface PickerItem {
  detail?: string | null;
  label: string;
  /** Shown when the item is selected (no `picker/preview` round trip). */
  preview?: PreviewSource | null;
  /** Returned to the plugin when chosen; any JSON. */
  value: unknown;
}

/** `picker/items` params: more items for an open picker. */
export interface PickerItemsParams {
  /** False: more follow. */
  done?: boolean;
  id: string;
  items: PickerItem[];
  /** For a live picker: the query these answer. Items for an older query are dropped. */
  query?: string | null;
  /** Remove the items shown so far first. */
  replace?: boolean;
}

/** `picker/open` params. */
export interface PickerOpenParams {
  actions?: PickerAction[];
  /** False: more items follow in `picker/items` (the picker says "Loading…" until one has `done: true`). */
  done?: boolean;
  /** The plugin's name for this picker, used by `picker/items` and in `picker/query` / `picker/preview`. */
  id: string;
  items?: PickerItem[];
  /** Keep the given order while filtering (best matches aren't moved up). */
  keepOrder?: boolean;
  /** The plugin searches: Chad sends `picker/query` as the user types (and doesn't filter the items itself). */
  live?: boolean;
  /** Several can be picked (Tab ticks). */
  multi?: boolean;
  placeholder?: string | null;
  /** Ask the plugin for previews (`picker/preview`) of items that carry none. */
  preview?: boolean;
  /** Text the query starts with. */
  query?: string | null;
  title: string;
}

/** What `picker/open` answers when the user accepts (`null` when they cancel). */
export interface PickerResult {
  /** The `PickerAction` id used, `null` for ⏎. */
  action?: string | null;
  /** The query when accepted. */
  query: string;
  /** The selected item's value. */
  value: unknown;
  /** Every picked item's value: the ticked ones (`multi`), else `[value]`. */
  values: unknown[];
}

/** What a picker shows for an item in its preview pane: a file (centered on `line`), or text the plugin made (a man page, documentation, a log). The item's `preview`, or the answer to `picker/preview`. */
export type PreviewSource = {
  col?: number | null;
  file: string;
  /** 0-based line to center and mark. */
  line?: number | null;
} | {
  /** Chad's language id, for highlighting (`"c"`, `"markdown"`). */
  language?: string | null;
  /** 0-based line to center and mark. */
  line?: number | null;
  text: string;
  /** Shown above the preview. */
  title?: string | null;
};

/** `provide/authRefresh` params. */
export interface ProvideRefreshParams {
  account: string;
  provider: string;
  refreshToken: string;
  scopes?: string[];
}

/** `provide/authSignIn` params. */
export interface ProvideSignInParams {
  /** Sign in to this account again (its sign-in stopped working). */
  account?: string | null;
  provider: string;
  scopes?: string[];
}

/** `provide/authSignOut` params: the provider revokes what it can. */
export interface ProvideSignOutParams {
  accessToken: string;
  account: string;
  provider: string;
  refreshToken?: string | null;
}

/** What a provider program's sign-in or refresh answers: the tokens Chad keeps in its vault (it never shows them). */
export interface ProvidedTokens {
  accessToken: string;
  account: AccountRef;
  /** Seconds since 1970. */
  expiresAt?: number | null;
  refreshToken?: string | null;
  scopes?: string[];
}

/** One provider in `AccountsCapability`. */
export interface ProviderInfo {
  id: string;
  /** `"oauth"`, `"key"` or `"program"`. */
  kind: string;
  label: string;
}

/** `readonly = true | false | "reason"`. */
export type Readonly = boolean | string;

/** `workspace/requestTrust` params: why the plugin wants the folder trusted, shown under Chad's question ("wants to run `go generate` tasks"). */
export interface RequestTrustParams {
  reason?: string;
}

/** A color as LSP writes it: sRGB channels and alpha, each 0–1. */
export interface RgbaColor {
  alpha: number;
  blue: number;
  green: number;
  red: number;
}

/** How a file changed on one side (staged: HEAD → index; unstaged: index → working tree). */
export type ScmChange = "added" | "modified" | "deleted" | "renamed" | "copied" | "typeChanged" | "untracked";

/** One commit. */
export interface ScmCommit {
  author: string;
  /** The rest of the message. */
  body?: string;
  email: string;
  /** First parent first; none for a root commit. */
  parents?: string[];
  sha: string;
  /** The message's first line. */
  subject: string;
  /** Author time, Unix seconds. */
  time: number;
}

/** `scm/didChange` params. */
export interface ScmDidChange {
  /** Anything may have changed (too many files, or changes were dropped while you weren't reading): ask again for everything you follow. */
  all?: boolean;
  /** Files whose state changed (staged, unstaged, new, gone, conflicted). */
  paths?: string[];
  /** Repositories (top folders) whose branch, commit or upstream changed. */
  roots?: string[];
}

/** `scm/diff` answer. */
export interface ScmDiff {
  /** A binary file: `diff` holds only git's one-line note. */
  binary?: boolean;
  /** The unified diff (`git diff` output); empty: no change on that side. */
  diff: string;
  path: string;
  staged: boolean;
  /** The diff was longer than `MAX_DIFF_BYTES`: cut at a line end. */
  truncated?: boolean;
}

/** `scm/diff` params. */
export interface ScmDiffParams {
  /** The file (absolute), in one of the project's repositories. */
  path: string;
  /** The staged change (HEAD → index); default the unstaged one (index → working tree; a new file's whole text). */
  staged?: boolean;
}

/** One changed file. */
export interface ScmFile {
  /** It has merge conflicts: which kind (`bothModified`, `bothAdded`, `bothDeleted`, `addedByUs`, `addedByThem`, `deletedByUs`, `deletedByThem`). */
  conflict?: string | null;
  /** A staged rename's or copy's old path. */
  origPath?: string | null;
  /** The file (for a rename, its new path). */
  path: string;
  /** Its staged change (HEAD → index). */
  staged?: ScmChange | null;
  /** It is a submodule. */
  submodule?: boolean;
  /** Its unstaged change (index → working tree), `untracked` for a new file git doesn't know. */
  unstaged?: ScmChange | null;
}

/** `scm/log` answer: newest first. */
export interface ScmLog {
  /** There are more than `commits` holds (the limit was reached). */
  capped?: boolean;
  commits: ScmCommit[];
  /** The repository's top folder (absent: no repository). */
  root?: string | null;
}

/** `scm/log` params. */
export interface ScmLogParams {
  /** At most this many (`DEFAULT_LOG` when absent; cut to `MAX_LOG`). */
  limit?: number | null;
  /** Only commits touching this file (absolute; followed across renames). */
  path?: string | null;
  /** Which repository, without `path` (as in `scm/status`). */
  root?: string | null;
}

/** `scm/status` answer. */
export interface ScmStatus {
  /** Commits to push / to pull. */
  ahead?: number;
  behind?: number;
  /** The branch (absent when detached). */
  branch?: string | null;
  /** More than `MAX_FILES`: the rest were left out. */
  capped?: boolean;
  /** The commit HEAD points at (absent on a branch with no commits). */
  commit?: string | null;
  /** HEAD isn't on a branch. */
  detached?: boolean;
  /** Changed, untracked and conflicted files, in git's order; ignored files aren't listed. */
  files?: ScmFile[];
  /** An operation in progress: `merge`, `rebase`, `cherryPick`, `revert` (the project's repository only). */
  operation?: string | null;
  /** The project is a folder of repositories: their top folders (ask each with `root`). */
  repositories?: string[];
  /** The repository's top folder; absent: no repository here (the fields below are empty). */
  root?: string | null;
  /** How many there are (more than `files` holds when capped). */
  total?: number;
  /** The upstream (`origin/main`). */
  upstream?: string | null;
}

/** `scm/status` params. */
export interface ScmStatusParams {
  /** One of the project's repositories (absolute; a folder inside one means that one). Absent: the project's own (in a folder of repositories, the one active in Source Control, if any). */
  root?: string | null;
}

/** Why a call couldn't be made or finished (`data.reason` of `UNAVAILABLE` and `FAILED` errors). */
export type ServiceErrorReason = "missing" | "disabled" | "notListed" | "notProvided" | "version" | "crashed" | "cantStart" | "timeout" | "ended" | "stopped" | "busy" | "tooLarge" | "schema";

/** The `data` of a `FAILED` error (Chad 0.8.84; older Chads send none). */
export interface ServiceFailedData {
  /** The limit that was passed: milliseconds (`timeout`), calls (`busy`), bytes (`tooLarge`). */
  limit?: number | null;
  provider?: string;
  reason?: ServiceErrorReason | null;
  service?: string;
}

/** One service in `ServiceList`. */
export interface ServiceInfo {
  /** A `service/request` from you would be routed to it. */
  callable?: boolean;
  description?: string;
  /** Notifications it sends callers, by its schema. */
  events?: string[];
  /** Method names its schema declares (empty without a schema). */
  methods?: string[];
  /** The plugin that provides it. */
  provider?: string;
  /** The range you declared for it (`[[uses]] version`). */
  range?: string | null;
  /** Its program runs now. */
  running?: boolean;
  /** Its schema (with `schemas: true`, when it has one). */
  schema?: ServiceSchema | null;
  /** The service id. */
  service?: string;
  /** Its version (`None`: unversioned, any range takes it). */
  version?: string | null;
  /** Why not, when it isn't callable. */
  why?: string | null;
}

/** `service/list` result. */
export interface ServiceList {
  services?: ServiceInfo[];
}

/** `service/list` params. */
export interface ServiceListParams {
  /** Every service that applies here, not only the ones you may call (each says whether you can, and why not). */
  all?: boolean;
  /** Include each service's schema. */
  schemas?: boolean;
}

/** `service/request` params (caller → Chad). */
export interface ServiceRequestParams {
  /** The service's own method name (`"open"`). */
  method?: string;
  /** Its params (any JSON). */
  params?: unknown;
  /** The service id (`"web-panel"`). */
  service?: string;
  /** How long the provider may take, in milliseconds (default: `[[uses]] timeout`, else 120 s; at most 600 s). Chad 0.8.84. */
  timeoutMs?: number | null;
  /** Before Chad 0.8.84: the lowest major version that works for you. Declare a range in `[[uses]] version` instead. */
  version?: number | null;
}

/** A service's schema document. */
export interface ServiceSchema {
  /** Shared definitions (`{ "$ref": "#/$defs/<name>" }`). */
  $defs?: Record<string, unknown>;
  /** The JSON Schema dialect (ignored). */
  $schema?: string | null;
  description?: string;
  /** `service/notify` the provider sends its callers, by method. */
  events?: Record<string, MessageSchema>;
  /** `service/request` methods, by name. */
  methods?: Record<string, MethodSchema>;
  /** `service/notify` callers send the provider, by method. */
  notifications?: Record<string, MessageSchema>;
  title?: string | null;
}

/** The `data` of an `UNAVAILABLE` error. */
export interface ServiceUnavailableData {
  /** Plugins you list that aren't installed or are turned off. */
  missing?: string[];
  /** The provider it's about (`version`, `crashed`, `cantStart`, `disabled`). */
  provider?: string | null;
  /** The range you declared (`version`). */
  range?: string | null;
  /** Why (Chad 0.8.84). */
  reason?: ServiceErrorReason | null;
  /** One of `missing` is in `requires` (Chad offers to install it). */
  required?: boolean;
  service?: string;
  /** The provider's version (`version`). */
  version?: string | null;
}

/** How `auth/getSession` may involve the user. */
export type SessionMode = "silent" | "ask" | "new";

/** `auth/showSignIn` params (during `provide/authSignIn` only): Chad draws the card. `url` must be https; its host is shown in bold. */
export interface ShowSignInParams {
  /** A code the user enters at `url`. */
  code?: string | null;
  /** One line (≤ 200 characters), shown quoted. */
  message?: string | null;
  /** The `program` provider signing in (this plugin's own). */
  provider: string;
  url: string;
}

/** Where a status item sits among the plugin items. */
export type StatusAlign = "left" | "right";

/** A plugin-owned status-bar item (`ui/status` with `text` set). */
export interface StatusItem {
  /** Which end of the plugin items it sits at (Chad 0.8.84; default right). */
  align?: StatusAlign | null;
  args?: unknown;
  /** Command run when the item is clicked. */
  command?: string | null;
  /** Nerd Font glyph shown before the text. */
  icon?: string | null;
  /** A click opens the item's menu (`[[menus]] place = "status"` and its `menus/set` section) instead of running `command` (Chad 0.8.84). */
  menu?: boolean;
  /** Higher stays longer when room runs out and wins the per-plugin cap (ties: shown first; Chad 0.8.84). Kept within ±`MAX_STATUS_PRIORITY`; Chad's own items (mode, cursor, problems, server, agent) always stay. */
  priority?: number;
  /** Shorter text used when room runs out (Chad 0.8.84). */
  short?: string | null;
  /** Show a progress spinner before the text. */
  spinner?: boolean;
  text: string;
  tooltip?: string | null;
}

/** A floating toolbar (`ui/toolbar` with `visible: true`): UI kit toolbar items (`button`s that run commands, `chip`s, `keys`, `separator`s, `spacer`s, `progress`), drawn by the kit in its `floating` place. */
export interface Toolbar {
  items?: unknown[];
  title?: string | null;
}

/** `workspace/didChangeTrust` params (only on a grant, only to programs that run in restricted folders: `untrusted = "full"`), and `workspace/requestTrust`'s result. */
export interface TrustState {
  trusted: boolean;
}

/** `capabilities.uiKit`. */
export interface UiKitCapability {
  /** What the phone draws (Chad 0.8.106; absent before). */
  companion?: CompanionCapability | null;
  /** The components this Chad draws. */
  components: string[];
  /** What else it can do (`FEATURES`, Chad 0.8.106; absent before). */
  features?: string[];
  /** The places it draws trees in: panels' places, then (0.8.84) the small places (`hover`, `notification`, `menu`). */
  places: string[];
  version: number;
}

/** `initialize.capabilities.virtualFiles`: the schemes registered now (built-in and plugins'). */
export interface VirtualFilesCapability {
  schemes: string[];
}

/** `capabilities.workspaceTrust`. */
export interface WorkspaceTrustCapability {
  version: number;
}
