# Folio Note for Chad Code

Your [Folio Note](../folio-note) notes inside Chad Code.

- **In the side bar:** the book icon lists your spaces, folders and pages, with a search. A click shows the note; a right click makes, renames or trashes one.
- **In a tab:** run **Folio Note: Open**. It's Folio Note's own editor, on the same notes as the app. Needs the **Browser** plugin, 0.8 or newer. If it's open already, the command brings it to the front. Without that plugin, a note opens as a page to read.
- **For coding agents:** they can search, read, create and edit your notes, and show you a page in the tab.
- **In a message:** type `@note:` and pick a page to give it to the agent.

## What agents may do

Settings › Folio Note › **Agents**:

| Choice | Reading | Changing, Trash and deleting |
|---|---|---|
| **Read and change** (default) | yes | yes |
| **Only read** | yes | no |

The plugin asks nothing itself. Chad asks before a tool runs, or doesn't, by the conversation's own mode: Supervised asks, Auto and Full access go on. What an agent moves to Trash can be restored in Folio Note.

If Folio Note is also in Claude's or Codex's own MCP settings, remove it there: its tools would show up twice.

## Not in the tab

Folio Note's own agent panel, signing in with AbabilX, sharing a page by link, opening shared links, PDF export and app updates: use the Folio Note app for those.

## Shortcuts

⌘ shortcuts (Ctrl+Shift on Windows and Linux) stay Chad's, so Folio Note's own, such as ⌘⇧K, don't work in the tab: use its buttons and menus.

## Building

`./build.sh`, then `chad plugin install . --link`. It reads `../folio-note` and `../chad-code` and never changes them.

| Folder | What it is |
|---|---|
| `web/` | builds Folio Note's interface into `ui/`, with `web/shim/` in place of its desktop app |
| `program/` | the plugin's program: notes, tab messages, agent tools |
| `fonts/` | Folio Note's peach as a font's glyph, for the side bar; `make.py` draws it (needs `fonttools` and `shapely`) |

Tests: `cargo test` (they use notes of their own, never yours).
