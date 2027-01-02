/**
 * Chad's UI kit (Chad 0.8.84, `capabilities.uiKit`): describe a panel as a
 * tree of Chad's own components and Chad draws it, in an editor tab, a
 * side bar section or the bottom panel's Panels tab.
 *
 * - Builders: `ui.page(...)`, `ui.section(...)`, `ui.item(...)`… make plain
 *   JSON nodes (`{ type, id?, ...props, children? }`).
 * - {@link Panel}: your state and the view that draws it; `set` re-renders
 *   and sends a patch (or a whole render when that's smaller), with the
 *   versions, `panel/resync` and the 30-a-second rate handled. Controls
 *   (`ui.button`, `ui.input`…) send `panel/event`s to the handlers you give
 *   it (`onClick`, `onChange`, `onSubmit`, `onEvent`), stale ones dropped.
 * - {@link diff}, {@link applyOps}, {@link checkTree}, {@link Receiver},
 *   {@link Sender}, {@link Stale}: the parts without a connection (the test host uses them).
 *
 * Guide: docs/plugins/guides/ui-kit.md.
 */

export { UI_ACK_KINDS, UI_LIMITS, Refused, checkTree } from './ui-rules.ts';
export { applyOps, diff } from './ui-patch.ts';
export { Held, Receiver } from './ui-held.ts';
export type { Taken, Took } from './ui-held.ts';
export { Panel, PanelError, Sender, ServedPanel, ServedPanels, Stale } from './ui-panel.ts';
export type { PanelSend, UiHandler, Update } from './ui-panel.ts';

/** A node: `type`, an optional `id` (UI state and patches use it), props, `children`. */
export interface UiNode {
  type: string;
  id?: string;
  children?: UiNode[];
  [prop: string]: unknown;
}

/** What a {@link UiEvent} says happened. */
export type UiEventKind = 'click' | 'change' | 'submit' | 'cancel' | 'toggle' | 'select' | 'open' | 'check' | 'button' | 'action' | 'drop' | 'files' | 'sort' | 'expand' | 'collapse' | 'key' | 'hit' | 'view';

/** `panel/event`: the user did something in a panel. */
export interface UiEvent {
  handle: string;
  /** The version of the tree the user acted on. */
  version: number;
  /** Counts up per panel. */
  seq: number;
  /** The node's `id`. */
  id: string;
  kind: UiEventKind | string;
  /**
   * `change`: the new value; `submit`: an input's text or a form's `{ id: value }`; `toggle`: folded;
   * `select`: the tab's id, or `{ ids }` of a list's / table's / tree's selected rows; `open`, `expand`,
   * `collapse`: `{ item }`; `check`: `{ item, checked }`; `button`: `{ item, button }`; `action`:
   * `{ action, item, items }`; `drop`: `{ item, items, from: { id }, to: { id, item?, at } }`; `sort`:
   * `{ column, dir }`; `key`: `{ key }`; `hit` (a canvas region): a {@link CanvasHit}; `view` (a canvas
   * zoomed or panned): a {@link CanvasView}.
   */
  value?: unknown;
  /** Where the user acted, when not in Chad's window: `"companion"` (the phone, Chad 0.8.84). */
  source?: 'companion' | string;
  /** The window it's in, for a `scope = "app"` program that serves several (Chad 0.8.106). */
  window?: number;
  /** That window's project folder (Chad 0.8.106). */
  root?: string;
  /** The keys held, as on a canvas's `hit` (Chad 0.8.106). */
  mods?: ('shift' | 'ctrl' | 'alt' | 'cmd')[];
  /**
   * Chad waits for a `panel/eventResult` (the SDK sends it when your handlers are done): the control shows as
   * busy until then (Chad 0.8.106).
   */
  ack?: boolean;
  /**
   * Names the phone's tap: sent back on what you open or ask because of it, it shows on that phone. The SDK does
   * that by itself (`plugin.origin`, `plugin.withOrigin`; Chad 0.8.106).
   */
  origin?: string;
}

/** Where a panel shows: `companion` is the phone's own instance (`companion_layout = true`; Chad 0.8.106). */
export type UiOn = 'computer' | 'companion';

/** `panel/eventResult`: what became of the event `seq` (Chad 0.8.106). */
export interface EventResult {
  handle: string;
  seq: number;
  /** Why it didn't work, shown by the control (short, for people). */
  error?: string;
  /** What's wrong with single controls: their ids, and the words shown under each. */
  fields?: Record<string, string>;
  window?: number;
}

/** `panel/refused`: Chad didn't show an update; the panel keeps its last good tree. Your next update is sent whole (Chad 0.8.106). */
export interface PanelRefusedParams {
  handle: string;
  /** The version refused (0: unknown). */
  version: number;
  reason: 'tooBig' | 'nodes' | 'depth' | 'text' | 'canvas' | 'unreadable' | string;
  limit?: number;
  got?: number;
  /** The same in words, for your log. */
  message: string;
  window?: number;
}

/** `panel/reveal`: scroll to a node, or to a row of a `list`, `table` or `tree` (Chad 0.8.106). */
export interface PanelRevealParams {
  handle: string;
  /** The node. */
  id: string;
  /** A row's id. */
  item?: string;
  /** Put the cursor on it too (not while the user types somewhere else). */
  focus?: boolean;
  /** Select the row too. */
  select?: boolean;
  /** Where it comes to rest (default `nearest`). */
  align?: 'nearest' | 'start' | 'center' | 'end';
  /** Said because of a tap on a phone ({@link UiEvent.origin}): that phone's. The SDK fills it in. */
  origin?: string;
}

/** A toast's button: pressed, it arrives as an event with id `event` and kind `click`. */
export interface ToastAction {
  label: string;
  event: string;
}

/**
 * The components the phone (the Chad companion) draws for a `companion = true` panel (Chad 0.8.84);
 * others show "Open on your computer" there. Give a `fallback` from this list for a simpler phone version.
 */
export const COMPANION_COMPONENTS = [
  'page', 'tabs', 'section', 'card', 'item', 'state', 'chip', 'keys', 'progress', 'markdown', 'code', 'diff', 'image', 'setting', 'form', 'field',
  'row', 'column', 'grid', 'scroll', 'spacer', 'separator', 'button', 'input', 'select', 'switch', 'checkbox', 'radio', 'list', 'table', 'color',
] as const;

/** What it draws since Chad 0.8.106 (`capabilities.uiKit.companion.version` 2): all of these besides. */
export const COMPANION_COMPONENTS_2 = [
  ...COMPANION_COMPONENTS,
  'number', 'slider', 'date', 'tree', 'split', 'popover', 'toolbar',
  'text', 'comment', 'timeline', 'event', 'banner', 'avatar', 'details', 'stat', 'breadcrumbs',
] as const;

/** Whether the phone draws component `type` (`version`: `capabilities.uiKit.companion.version`, 1 when absent). */
export function companionAllows(type: string, version = 1): boolean {
  return ((version >= 2 ? COMPANION_COMPONENTS_2 : COMPANION_COMPONENTS) as readonly string[]).includes(type);
}

/** The user acted on the phone (a `companion = true` panel). */
export function fromCompanion(e: UiEvent): boolean {
  return e.source === 'companion';
}

/** `panel/loadMore`: Chad asks for rows of a paged `list`, `table` or `tree` (Chad 0.8.84). */
export interface LoadMoreParams {
  handle: string;
  /** The list, table or tree node. */
  id: string;
  /** A tree row whose children are asked for (none: the top rows). */
  parent?: string;
  offset: number;
  /** At most 500. */
  count: number;
  /** The table's sort, if the user picked one. */
  sort?: { column: string; dir: 'asc' | 'desc' };
  /** The filter's text, when the node has `filter: 'remote'` (Chad 0.8.106). */
  filter?: string;
  /** The window it's in, for a `scope = "app"` program that serves several (Chad 0.8.106). */
  window?: number;
}

/** The answer to `panel/loadMore`. */
export interface MoreResult {
  /** The rows (item shape), from `offset`. */
  items: UiItem[];
  /** The new total, if it changed. */
  total?: number;
  /** No rows after these (a tree's children, a list without `total`). */
  done?: boolean;
}

/** Answers `panel/loadMore` for one node (or every node). Throw for "Couldn't load". */
export type UiLoader<S> = (state: S, p: LoadMoreParams) => MoreResult | Promise<MoreResult>;

/** `panel/didClose` reasons. */
export type PanelCloseReason = 'user' | 'cancel' | 'submit';

export interface PanelOpenParams {
  /** One of your `[[panels]]` ids. */
  panel: string;
  /** Several of one tab panel ("PR #12"); the same key brings the open one forward. */
  key?: string;
  title?: string;
  ui?: UiNode;
  /** What you need to draw this tab again after Chad restarts, as `panel.setState` (Chad 0.8.106). */
  state?: unknown;
  focus?: boolean;
}

export interface PanelVisibleParams {
  handle: string;
  panel: string;
  key?: string;
  visible: boolean;
  /** The window it's in, for a `scope = "app"` program that serves several (Chad 0.8.106). */
  window?: number;
  /** Its size in pixels, when Chad knows it; sent again when it changes (Chad 0.8.106). */
  width?: number;
  height?: number;
  /** What you kept with `panel.setState` or `panel/open`'s `state`. */
  state?: unknown;
  /** The tab is back from before a restart: draw it from `key` and `state` (Chad 0.8.106). */
  restored?: boolean;
  /** It's the phone's own instance (`companion_layout = true`; Chad 0.8.106). */
  on?: 'companion';
}

export interface PanelSetTitleParams {
  handle: string;
  title?: string;
  icon?: string;
  /** A short badge (a count, at most 8 characters); `''` clears it. */
  badge?: string;
  /** The badge's colour, when it means something; `''` for none (Chad 0.8.106). */
  badgeRole?: 'accent' | 'warning' | 'danger' | '';
  dirty?: boolean;
  /** What an agent is told when the user drags the tab into a message: what it shows, and which of your tools reach it; `''` clears it (Chad 0.8.105). */
  mention?: string;
}

export interface PanelDidCloseParams {
  handle: string;
  reason: PanelCloseReason;
  /** The window it's in, for a `scope = "app"` program that serves several (Chad 0.8.106). */
  window?: number;
}

/** A patch op: nodes named by `id`. */
export type UiOp =
  | { op: 'set'; id: string; props: Record<string, unknown> }
  | { op: 'replace'; id: string; node: UiNode }
  | { op: 'insert'; parent: string; at: number; node: UiNode }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; parent: string; at: number };

// ---------------------------------------------------------------- builders

type Props = Record<string, unknown>;

/** Any node: `node('chip', { text: 'ok' })`. */
export function node(type: string, props: Props = {}, children?: UiNode[]): UiNode {
  const n: UiNode = { type, ...props };
  if (children) n.children = children;
  return n;
}

export const ui = {
  node,
  /** The root of a tab panel: header (title, icon, status, chips, hints) over the content. */
  page: (props: { title: string; icon?: string; status?: { text: string; icon?: string; role?: string }; subtitle?: string; meta?: string; chips?: Props[]; hints?: [string, string][]; refreshing?: boolean; /** Its content takes the place's height and never scrolls (a board, two panes); Chad 0.8.105. */ fill?: boolean; /** Buttons in the header, extra ones in its More menu; Chad 0.8.106. */ actions?: UiNode[]; /** A sidebar, under the content when narrow; Chad 0.8.106. */ aside?: UiNode[]; id?: string }, children: UiNode[] = []) =>
    node('page', props.hints ? { ...props, hints: props.hints.map(([keys, label]) => ({ keys, label })) } : props, children),
  /** Tabs: each child (by id or place) is a tab's content. */
  tabs: (props: { id: string; tabs: { id: string; label: string; icon?: string; count?: number; countRole?: string }[]; selected?: string }, children: UiNode[]) => node('tabs', props, children),
  section: (props: { title: string; id?: string; count?: number; collapsible?: boolean; collapsed?: boolean; /** Chad 0.8.106. */ icon?: string; /** Buttons in its title row; Chad 0.8.106. */ actions?: UiNode[] }, children: UiNode[] = []) => node('section', props, children),
  card: (props: { id?: string; title?: string; subtitle?: string; icon?: string; chips?: Props[] }, children: UiNode[] = []) => node('card', props, children),
  /** A row: icon, label, detail, badge, keys; `command` runs on a click. */
  item: (props: { label: string; id?: string; detail?: string; icon?: string; iconRole?: string; role?: string; badge?: string | number; busy?: boolean; keys?: string; command?: string; args?: unknown; tooltip?: string; /** At most 3: nodes, or a row's shape; Chad 0.8.106. */ buttons?: (UiNode | { id: string; icon?: string; label?: string; tooltip?: string; command?: string; args?: unknown })[]; /** Chad 0.8.106. */ chips?: (string | Props)[] }) => node('item', props),
  /** Empty, loading or error, with words; `detail` the next step, `actions` buttons under it (Chad 0.8.106). */
  state: (kind: 'empty' | 'loading' | 'error', text: string, props?: string | { id?: string; detail?: string; icon?: string; actions?: UiNode[] }) => node('state', { kind, text, ...(typeof props === 'string' ? { id: props } : props) }),
  chip: (text: string, props: { id?: string; icon?: string; role?: string; style?: 'chip' | 'pill' | 'tag' | 'count' | 'status'; /** Its own color, `#d73a4a` (a label's); Chad 0.8.106. */ color?: string; command?: string; args?: unknown } = {}) => node('chip', { text, ...props }),
  keys: (props: { keys?: string; command?: string; id?: string }) => node('keys', props),
  /** `value` 0–1; leave it out for "not known how far". */
  progress: (props: { value?: number; label?: string; role?: string; id?: string } = {}) => node('progress', props),
  markdown: (text: string, props: { id?: string; size?: 'small' | 'body' } = {}) => node('markdown', { text, ...props }),
  code: (text: string, props: { lang?: string; id?: string; wrap?: boolean; lineNumbers?: boolean } = {}) => node('code', { text, ...props }),
  /** A unified diff (`patch`), or `old` and `new` texts. */
  diff: (props: { patch?: string; old?: string; new?: string; lang?: string; context?: number; id?: string }) => node('diff', props),
  /** `https:`, `data:` or a file in your plugin's folder. */
  image: (src: string, props: { alt?: string; width?: string | number; fit?: 'contain' | 'cover'; id?: string } = {}) => node('image', { src, ...props }),
  row: (props: { id?: string; gap?: number; align?: string; justify?: string; wrap?: boolean; pad?: number; /** A width token: narrower than this, one under another; Chad 0.8.106. */ stack?: string }, children: UiNode[]) => node('row', props, children),
  column: (props: { id?: string; gap?: number; align?: string; pad?: number }, children: UiNode[]) => node('column', props, children),
  /** `columns`: a count, or `{ minWidth }` for as many as fit. */
  grid: (props: { id?: string; columns: number | { minWidth: number }; gap?: number }, children: UiNode[]) => node('grid', props, children),
  scroll: (props: { id?: string; rows?: number }, children: UiNode[]) => node('scroll', props, children),
  spacer: () => node('spacer'),
  /** Plain text, shown as it is (no Markdown to escape). Chad 0.8.106, as the ones under it. */
  text: (text: string, props: { id?: string; size?: 'small' | 'normal' | 'large'; role?: string; mono?: boolean; truncate?: boolean; lines?: number; selectable?: boolean } = {}) => node('text', { text, ...props }),
  /** A comment (Markdown `text`), as on Chad's issue pages; `children` are the replies. `when` is shown as it is. */
  comment: (props: { author: string; text: string; avatar?: string; when?: string; tag?: string; actions?: UiNode[]; id?: string }, children: UiNode[] = []) => node('comment', props, children),
  /** `event`s and `comment`s, one under another. */
  timeline: (children: UiNode[], props: { id?: string } = {}) => node('timeline', props, children),
  /** Something that happened: `actor` did `text`, `when` (shown as it is). */
  event: (props: { text: string; actor?: string; icon?: string; role?: string; when?: string; id?: string }) => node('event', props),
  /** A notice in the page; `dismiss` lets the user put it away (`close`, when it has an `id`). */
  banner: (text: string, props: { role?: string; icon?: string; actions?: UiNode[]; dismiss?: boolean; id?: string } = {}) => node('banner', { text, ...props }),
  /** A person's picture (`src`, as `image`'s), else their initial. */
  avatar: (name: string, props: { src?: string; size?: 'small' | 'normal' | 'large'; id?: string } = {}) => node('avatar', { name, ...props }),
  /** Label and value pairs; `copy` makes a click copy the value (or the text given), `command` run it. */
  details: (items: { label: string; value: string | number; copy?: boolean | string; command?: string; args?: unknown }[], props: { id?: string } = {}) => node('details', { items, ...props }),
  /** A number and what it is; `delta` its change, tinted by `role`. */
  stat: (label: string, value: string | number, props: { delta?: string; role?: string; icon?: string; id?: string } = {}) => node('stat', { label, value, ...props }),
  /** Where a page is, the last step is where you are; a click sends `open` with `{ item: id }`. */
  breadcrumbs: (id: string, items: { id: string; label: string; icon?: string }[]) => node('breadcrumbs', { id, items }),
  separator: (label?: string) => node('separator', label ? { label } : {}),

  // Level 2: controls (Chad 0.8.84). Each needs an `id`: events and `value.<id>` name it.
  /** A button: `click`, or runs its `command`. `kind`: primary, secondary, danger, ghost; `busy` spins and ignores clicks; `keys` a key chip (an icon button's tooltip); `iconRole` an icon button's color in a toolbar; `active` drawn pressed. */
  button: (id: string, props: { label?: string; icon?: string; kind?: 'primary' | 'secondary' | 'danger' | 'ghost'; busy?: boolean; keys?: string; iconRole?: string; active?: boolean; command?: string; args?: unknown } & ControlProps = {}) =>
    node('button', { id, ...props }),
  /** A text field: `change` after a pause in typing (`debounceMs`, default 300), `submit` on Enter. */
  input: (id: string, props: { value?: string; placeholder?: string; icon?: string; multiline?: boolean; rows?: number; /** Takes pasted pictures and dropped files as a `files` event (`value`: their paths); Chad 0.8.105. */ files?: boolean; /** Types the project's files and folders dropped on it as `@src/main.rs`; Chad 0.8.105. */ links?: boolean; /** Empties once its text is submitted (an add or a comment box); Chad 0.8.105. */ clear?: boolean; password?: boolean; maxLength?: number; validate?: { pattern: string; message: string }; debounceMs?: number } & ControlProps = {}) =>
    node('input', { id, ...props }),
  /** A dropdown: `change` with the picked option's id. */
  select: (id: string, props: { options?: UiOption[]; value?: string; placeholder?: string } & ControlProps = {}) => node('select', { id, ...props }),
  /** On / off: `change` with true or false. */
  switch: (id: string, props: { value?: boolean; label?: string } & ControlProps = {}) => node('switch', { id, ...props }),
  /** A checkbox (`value` may be `'mixed'`): `change` with true or false. */
  checkbox: (id: string, label: string, props: { value?: boolean | 'mixed' } & ControlProps = {}) => node('checkbox', { id, label, ...props }),
  /** One of a few choices: `change` with the option's id; `style: 'segmented'` for up to 4 short labels. */
  radio: (id: string, props: { options: UiOption[]; value?: string; style?: 'list' | 'segmented' } & ControlProps) => node('radio', { id, ...props }),
  /** A number with − / +: `change` with the number. */
  number: (id: string, props: { value?: number; min?: number; max?: number; step?: number; unit?: string } & ControlProps = {}) => node('number', { id, ...props }),
  /** A track and thumb (Chad 0.8.84, K7): `change` with the number; `live` sends while dragging (at most 10 a second), else when let go. */
  slider: (id: string, props: { value?: number; min?: number; max?: number; step?: number; live?: boolean } & ControlProps = {}) => node('slider', { id, ...props }),
  /** A day (`'2026-12-18'`), or with `time` a day and time (`'2026-12-18T14:30+05:30'`): typed, or picked in a month. `min` / `max` in the same form. */
  date: (id: string, props: { value?: string; min?: string; max?: string; time?: boolean } & ControlProps = {}) => node('date', { id, ...props }),
  /**
   * A color value the user picks or types: data, never the panel's own colors. Without options: Chad's palette as
   * swatches, `'#rrggbb'` values. Chad 0.8.86 (`colors` capability): `mode: 'full'` the full picker (square, hue,
   * `alpha` bar, text, palettes); `formats` the notations offered, the first the value's (default `['hex']`);
   * `palette` rows after the theme's; `live` sends `change` while dragging (at most 10 a second); `contrast` a
   * background color (or `true`: the editor's) for a WCAG readout. Values read in any CSS notation Chad reads.
   */
  color: (id: string, props: ColorProps & ControlProps = {}) => node('color', { id, ...props }),
  /** A Settings-page row: label and help on the left, `control` on the right. */
  setting: (label: string, control: UiNode, props: { id?: string; help?: string; required?: boolean; error?: string; when?: string } = {}) => node('setting', { label, control, ...props }),
  /** A labelled control in a form (label above it). */
  field: (label: string, control: UiNode, props: { id?: string; help?: string; required?: boolean; error?: string; when?: string } = {}) => node('field', { label, control, ...props }),
  /** Fields with a submit button: `submit` sends `{ id: value }` of its controls (⌘⏎ / Ctrl+Enter from any field); `cancel` too when it has one. */
  form: (id: string, props: { submit?: string; cancel?: string; busy?: boolean; error?: string }, children: UiNode[]) => node('form', { id, ...props }, children),

  // Level 3: data (Chad 0.8.84). Virtual, paged with `panel/loadMore`; Chad owns selection.
  /** A row of a list / table / tree, or a `menu` entry (one shape). `cells` by column id (a table); `children` rows, or `true` to load them (a tree). */
  rowItem: (id: string, label: string, props: { detail?: string; icon?: string; iconRole?: string; badge?: string | number; role?: string; checked?: boolean; buttons?: { id: string; icon: string; tooltip?: string }[]; command?: string; args?: unknown; cells?: Record<string, unknown>; children?: UiItem[] | true; disabled?: boolean; chips?: (string | Props)[]; draggable?: boolean; mention?: string } = {}): UiItem =>
    ({ id, label, ...props }) as UiItem,
  /** Rows: `items`, or `total` and {@link Panel.onLoadMore}. `select`: none, single (default), multi. */
  list: (id: string, props: DataProps = {}) => node('list', { id, ...props }),
  /** Rows in columns; `sort` events when the user sorts (paged tables are asked again with the sort). */
  table: (id: string, props: DataProps & { columns: { id: string; title: string; width?: string | number; align?: 'start' | 'end'; sortable?: boolean }[]; sort?: { column: string; dir: 'asc' | 'desc' }; resizable?: boolean }) =>
    node('table', { id, ...props }),
  /** Rows with children; `expand` / `collapse` events; a row with `children: true` loads them with `panel/loadMore` (`parent`). */
  tree: (id: string, props: DataProps & { expanded?: string[] } = {}) => node('tree', { id, ...props }),
  /** Two or three parts side by side (`row`) or stacked (`column`), dividers the user drags (sizes kept). */
  split: (direction: 'row' | 'column', children: UiNode[], props: { id?: string; sizes?: number[]; /** The least a part gets (a width token); parts that don't fit scroll sideways. */ min?: string } = {}) => node('split', { direction, ...props }, children),
  /** A popup under `trigger` holding `children`: Enter or a click opens it (`open`), Esc or a click outside closes it (`close`). `open` controls it. Chad 0.8.84. */
  popover: (id: string, trigger: UiNode, children: UiNode[], props: { open?: boolean } = {}) => node('popover', { id, trigger, ...props }, children),

  /** A bar over a panel's content: buttons (icon-only ones drawn as icon buttons), chips, one `input` (a search field taking the room left), keys, spacers, separators, popovers; key `hints` at its end. Chad 0.8.84. */
  toolbar: (items: UiNode[], props: { id?: string; hints?: { keys: string; label: string }[] } = {}) => node('toolbar', { ...props, items }),

  // Level 3: canvas (Chad 0.8.84, K8). Not in hover cards, modals or Settings.
  /**
   * Drawing in `viewBox` units (`[width, height]`) scaled to the panel's width ({@link draw} makes the commands).
   * A command with `hit` is a region: `hit` events (`click`, `doubleClick`, `contextMenu`, `enter`/`leave` with
   * `hover`, drags with `drag`); `zoom` lets wheel, pinch and keys zoom and pan it (`view` events). `rows`: its height.
   */
  canvas: (id: string, viewBox: [number, number], commands: DrawCommand[], props: { zoom?: boolean; rows?: number; label?: string } = {}) =>
    node('canvas', { id, viewBox, commands, ...props }),
};

/** One canvas draw command (see {@link draw}). Colours are theme roles; sizes Chad's tokens. */
export interface DrawCommand {
  rect?: [number, number, number, number];
  line?: number[];
  path?: string;
  text?: string;
  image?: string;
  group?: DrawCommand[];
  at?: [number, number];
  fill?: string;
  stroke?: string;
  width?: 1 | 2;
  dash?: [number, number];
  opacity?: number;
  radius?: 'none' | 'small' | 'medium' | 'large' | 'full';
  role?: string;
  size?: string;
  weight?: 'normal' | 'medium' | 'semibold' | 'bold';
  mono?: boolean;
  align?: 'start' | 'center' | 'end';
  maxWidth?: number;
  /** A region's id (commands sharing one are one region). */
  hit?: string;
  /** Hit on the exact shape, not its box. */
  hitExact?: boolean;
  hover?: boolean;
  focusable?: boolean;
  drag?: boolean;
  /** The region's label: tooltip and screen readers. */
  tooltip?: string;
  translate?: [number, number];
  clip?: [number, number, number, number];
  [prop: string]: unknown;
}

type DrawProps = Omit<DrawCommand, 'rect' | 'line' | 'path' | 'text' | 'image' | 'group'>;

/** Canvas draw commands: `draw.rect(0, 0, 10, 5, { fill: 'accent', hit: 'a', tooltip: 'A' })`. */
export const draw = {
  rect: (x: number, y: number, w: number, h: number, props: DrawProps = {}): DrawCommand => ({ rect: [x, y, w, h], ...props }),
  /** A line through `points` (`[x, y]` pairs). */
  line: (points: [number, number][], props: DrawProps = {}): DrawCommand => ({ line: points.flat(), ...props }),
  /** An SVG path: `M L H V Q C A Z`, absolute or relative. */
  path: (d: string, props: DrawProps = {}): DrawCommand => ({ path: d, ...props }),
  /** A circle, as two arcs. */
  circle: (cx: number, cy: number, r: number, props: DrawProps = {}): DrawCommand => ({ path: `M${cx - r} ${cy} A${r} ${r} 0 1 0 ${cx + r} ${cy} A${r} ${r} 0 1 0 ${cx - r} ${cy} Z`, ...props }),
  /** Text whose baseline starts at `x`, `y` (`align` moves the anchor). */
  text: (text: string, x: number, y: number, props: DrawProps = {}): DrawCommand => ({ text, at: [x, y], ...props }),
  image: (src: string, x: number, y: number, w: number, h: number, props: DrawProps = {}): DrawCommand => ({ image: src, rect: [x, y, w, h], ...props }),
  /** Commands moved by `translate` and clipped by `clip`. */
  group: (commands: DrawCommand[], props: DrawProps = {}): DrawCommand => ({ group: commands, ...props }),
};

/** The viewBox of {@link barChart} and {@link lineChart}. */
export const CHART_BOX: [number, number] = [600, 240];

const short = (v: number): string => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : Number.isInteger(v) ? `${v}` : v.toFixed(1));

function axes(values: number[]) {
  const top = values.filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
  const max = top > 0 ? top : 1;
  const [left, upper, width, height] = [48, 12, 540, 196];
  const y = (v: number) => upper + height * (1 - (Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : 0) / max);
  const grid: DrawCommand[] = [0, 1, 2, 3, 4].flatMap((i) => {
    const gy = y((max * i) / 4);
    return [draw.line([[left, gy], [left + width, gy]], { stroke: 'text_ghost', ...(i ? { dash: [3, 3] as [number, number] } : {}) }), draw.text(short((max * i) / 4), left - 6, gy + 4, { size: 'small', role: 'text_muted', align: 'end' })];
  });
  // A category's label, cut to its slot (with "…") so neighbours never overlap.
  const label = (x: number, text: string, slot: number) => draw.text(text, x, upper + height + 18, { size: 'small', role: 'text_muted', align: 'center', maxWidth: Math.max(slot * 0.92, 1) });
  return { y, grid, label, left, width };
}

/** A bar chart of `[label, value]`: bars are regions `bar-<i>` with "label: value" tooltips, reachable by Tab. */
export function barChart(id: string, role: string, data: [string, number][]): UiNode {
  const ax = axes(data.map((d) => d[1]));
  const step = ax.width / Math.max(data.length, 1);
  const cmds = [...ax.grid];
  data.forEach(([label, v], i) => {
    const x = ax.left + step * i + step * 0.15;
    const y = ax.y(v);
    cmds.push(draw.rect(x, y, step * 0.7, ax.y(0) - y, { fill: role, radius: 'small', hit: `bar-${i}`, tooltip: `${label}: ${short(Number.isFinite(v) ? v : 0)}`, focusable: true, hover: true }));
    cmds.push(ax.label(x + step * 0.35, label, step));
  });
  return ui.canvas(id, CHART_BOX, cmds);
}

/** A line chart of `[label, value]`: a line with a dot per point; dots are regions `point-<i>`. */
export function lineChart(id: string, role: string, data: [string, number][]): UiNode {
  const ax = axes(data.map((d) => d[1]));
  const step = ax.width / Math.max(data.length, 1);
  const at = (i: number, v: number): [number, number] => [ax.left + step * (i + 0.5), ax.y(v)];
  const cmds = [...ax.grid];
  if (data.length > 1) cmds.push(draw.line(data.map(([, v], i) => at(i, v)), { stroke: role, width: 2 }));
  data.forEach(([label, v], i) => {
    const [x, y] = at(i, v);
    cmds.push(draw.circle(x, y, 4, { fill: role, hit: `point-${i}`, hitExact: true, tooltip: `${label}: ${short(Number.isFinite(v) ? v : 0)}`, focusable: true, hover: true }));
    cmds.push(ax.label(x, label, step));
  });
  return ui.canvas(id, CHART_BOX, cmds);
}

/** A row (or menu entry): `id`, `label` and the item props (no `type`). */
export interface UiItem {
  id: string;
  label: string;
  /** Small labels under it, in a `card` list (at most 6; Chad 0.8.105). */
  chips?: (string | Props)[];
  [prop: string]: unknown;
}

/** What `list`, `table` and `tree` share. */
export interface DataProps {
  items?: UiItem[];
  /** Paged: this many rows, asked for with `panel/loadMore` (at most 100,000 shown). */
  total?: number;
  select?: 'none' | 'single' | 'multi';
  /** Selected rows' ids (controlled: applied when it differs from what you sent last). */
  selected?: string[];
  /** A filter field over the given rows' labels and details. */
  filter?: boolean;
  dense?: boolean;
  /** Rows can be dragged to a `drop` list or tree of your panels. */
  draggable?: boolean;
  /** Rows dragged here send `drop`. */
  drop?: boolean;
  /** Each row is a card, with its `chips` (`list` only; Chad 0.8.105). */
  card?: boolean;
  /** Shown with no rows. */
  empty?: string;
  /** Every row's right-click (`m` / ⇧F10) menu: {@link ui.rowItem}s; `command` runs, else an `action` event. */
  menu?: UiItem[];
  rows?: number;
  when?: string;
}

/** A `select` / `radio` choice. */
export interface UiOption {
  id: string;
  label: string;
  detail?: string;
  icon?: string;
}

/** Props every control takes. */
/** The kit `color` control's options (Chad 0.8.86). */
export interface ColorProps {
  label?: string;
  value?: string;
  mode?: 'swatches' | 'full';
  alpha?: boolean;
  formats?: ('hex' | 'rgb' | 'hsl' | 'oklch')[];
  palette?: { name: string; colors: string[] }[];
  live?: boolean;
  contrast?: boolean | string;
}

export interface ControlProps {
  /** Read and write the value with no program: `setting:<key>`, `state:<key>`, `state:project:<key>` or `var:<id>`. */
  bind?: string;
  /** Greyed out; a string says why (on hover). */
  disabled?: boolean | string;
  /** An error under it. */
  error?: string;
  /** Drawn only while this rule holds (`value.<id>`, `setting.<key>`, `state.<key>`, `var.<id>`, context keys). */
  when?: string;
  /** The first focus stop when the panel takes the keys. */
  autofocus?: boolean;
  /** The label becomes its tooltip, not drawn over it: for a bar of controls that say what they are. */
  hideLabel?: boolean;
  /** A width token. */
  width?: 'xs' | 's' | 'm' | 'l' | 'fill' | 'auto';
  tooltip?: string;
}
