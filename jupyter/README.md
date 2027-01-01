# Jupyter

Jupyter notebooks (`.ipynb`) for Chad. A notebook opens as an ordinary
buffer, so Vim motions, undo, registers, search and the Python language
server work as they do in any file. Cells, outputs and kernels come from
this plugin. Chad has no notebook code: it provides general primitives (a
text provider, conceal / region / chrome / block decorations, a tree view,
services) and this plugin does the rest.

It also provides `# %%` cells in plain `.py` files, as VS Code's Jupyter
extension does: **Run Cell | Run Above | Run Below** lenses, cell commands
and keys, outputs inline under each cell, on the same kernels, and
converts notebooks to scripts and back. It works with any interpreter; when
the **Python** plugin is installed it uses that plugin's interpreter (the
way VS Code's Jupyter and Python extensions work together): the interpreter
you pick there runs the server and new kernels, its environments are
kernels to choose from, and missing packages are installed through it.

Needs Chad 0.8.84 or newer.

## Requirements

- **Node.js** 22.18 or newer (runs `bin/plugin.ts` as is; no npm packages).
- **A Jupyter server.** By default the plugin starts one on the first run,
  with `jupyter_server` and `ipykernel` installed in its Python: the
  Python plugin's interpreter (**Python: Select interpreter**), else
  `python3`. When that interpreter lacks them, a notification offers to
  install them through the Python plugin (a visible task, with the
  project's package manager); without it, it says what to run
  (`pip install jupyter_server ipykernel`). Set **Python** in the plugin's
  settings to force another interpreter, such as `.venv/bin/python`.
  While the server starts, a progress card shows it, with Cancel.
  Or use **Jupyter: Connect to server…** to run kernels on a remote server
  (see [Remote servers and Google Colab](#remote-servers-and-google-colab)).
- **Optional:** the **Browser** plugin shows HTML outputs (DataFrames,
  interactive plots) in web panels under their cell. Without it you see
  their text or picture.
- **Optional:** the **Python** plugin (see [With the Python plugin](#with-the-python-plugin)).

## Why TypeScript on Node

It uses the Phase 1 Node SDK, and Node's built-in `fetch` and `WebSocket`
give one jupyter_server client (REST + WebSocket) for local and remote
servers (your own machine, a VM, JupyterHub) alike, without native ZeroMQ
bindings.

## What it looks like

Each cell is a box with a header: a Run button, the cell type and the
status (`[3] ✓ 0.4 s`, a spinner while it runs, `✗`). While the cursor is in
the cell or the pointer over it, there are buttons to move it up or down, add
one below and delete it, and a `…` menu (change the type, run this and below,
fold output). Point between two cells for **+ Code** and **+ Markdown**.
Markdown cells show rendered while the cursor is outside them and as source
inside. Outputs show in their cell: text (long ones are cut, with how many
lines are left), errors tinted and without ANSI codes, PNG, SVG, JPEG, GIF
and WebP images, HTML in a web panel. Chad before 0.8.108 has text buttons
instead, and shows only PNG images.

## The text format

The buffer is the notebook as a jupytext "percent" script, so language
servers see valid Python:

```python
# %% [markdown] id=9b1f
# # A heading
#
# Some text.
# %% id=4f1c2a
import numpy as np
np.arange(3)
```

- `# %%` starts a code cell, `# %% [markdown]` a Markdown cell, `# %% [raw]`
  a raw cell. The marker lines are hidden; the cursor steps over them.
- Markdown and raw lines are written with `# ` in front (an empty line is
  `#`). In a Markdown cell's source a heading is `# # Heading`.
- `id=…` is the cell's id: it's how saving finds each cell's outputs and
  metadata. Cells copied with `yac` / `p` get a new id when saved; a
  marker typed by hand without an id is a new cell.
- Other kernels use their language's comment (`//` for Scala, …) and the
  buffer gets that language.

Saving merges the text back into the notebook read from the file: outputs,
metadata, attachments and nbformat fields are kept, a deleted cell's
outputs go with it, and an unchanged notebook is written back byte for
byte, in the file's own JSON style.

**Outputs make the buffer unsaved.** Running or clearing cells, or picking
another kernel, doesn't change the text, but the plugin marks the buffer
modified: `:w`, `:wa` and the close prompt save the new outputs and
execution counts. Closing without saving keeps the file's old outputs.

## Commands

| Command | Keys |
|---|---|
| Run cell and go to the next (a new one after the last) | `Shift-Enter` |
| Run cell | `<leader>jj`, `Ctrl-Enter` |
| Run cell and add one below | `Alt-Enter` (Standard key style) |
| Run all / cells above / this and below | `<leader>ja` / `<leader>ju` / `<leader>jB` |
| Interrupt / restart / restart and run all | `<leader>ji` / `<leader>j0` / `<leader>jR` |
| Clear all outputs | `<leader>jc` |
| Select kernel… | `<leader>jk`, or the status item's menu |
| Next / previous cell (Normal mode) | `]c` / `[c` |
| To the next / previous cell, after an operator or in Visual mode | `d]c`, `y[c`, `v]c` |
| A cell as a text object: marker and code / code only | `ac` / `ic` (`dac`, `yic`, `vac`, `cic`; a count takes more cells); `aj` / `ij` too |
| Insert cell below / above | `<leader>jo` / `<leader>jO` |
| Delete cell | `<leader>jd` (or `dac`) |
| Move cell down / up | `<leader>jJ` / `<leader>jK` |
| Code / Markdown; change type… | `<leader>jm`; Type button |
| Fold output | `<leader>jf` |
| Connect to server… / Use local server | palette |
| Google Colab… / Forget a saved server token… | palette |

Menus: in a notebook, the editor's right-click menu has Run all, Restart
kernel, Clear outputs and Select kernel, and the tab bar a Run all icon.
In the Explorer (and on a notebook's tab), *Export as Python script*; on a
`.py` file, *Import as notebook*.

### Cell mode (Standard key style)

With the Standard (VS Code-like) key style, **Esc** in a notebook enters
cell mode, as in VS Code: plain keys act on cells instead of typing.

| Key in cell mode | Does |
|---|---|
| `a` / `b` | Add a cell above / below |
| `x` / `c` | Cut / copy the cell |
| `v` / `V` | Paste it below / above |
| `d d` | Delete the cell |
| `j` / `k`, `↓` / `↑` | Next / previous cell |
| `Shift-Enter`, `Ctrl-Enter` | Run (as in edit mode) |
| `Alt-↑` / `Alt-↓` | Move the cell up / down |
| `m` / `y` | Make it Markdown / code |
| `o` | Fold or unfold the output |
| `z` / `Z` | Undo / redo |
| `Alt-Enter` | Run, add a cell below and edit it |
| `Enter` | Back to editing |

Other plain keys do nothing in cell mode. Cell mode ends when the notebook
is no longer the editor in front. The Neovim key style keeps its own keys
(`Esc` is Normal mode there).

`ac` / `ic` work in notebooks and in `.py` files with `# %%` markers. In
a `.py` file without markers they stay Chad's class object (`c`), and
`aj` / `ij` are the same cell object if you prefer them. The **Variables** view
(panel) lists the kernel's variables (Python kernels).

### The kernel's status item and problems

The status item shows the kernel of the notebook or `.py` file in front
and what it's doing (a spinner while busy). A click opens its menu:
**Interrupt kernel**, **Restart kernel**, **Select kernel…**, **Shut down
kernel**; its tooltip says which kernel, where it runs and for which file.

A cell that fails puts a problem on the line it failed on (from the
traceback's frame in that cell, else the cell's first line): a red
squiggle, the Problems list, `]d`. It goes when the cell runs again or
its outputs are cleared.

## `.py` files with `# %%` cells

A line starting with `# %%` (or `#%%`) starts a cell; `# %% [markdown]`
cells are never run; code before the first marker is a cell too. Run a cell
and its outputs show under its last line, rendered exactly like a
notebook's (text cut at **Output lines** with "… N more lines", errors with
their traceback, images, HTML in a web panel with the Browser plugin), with
a header row: `▾ [3] ✓ 0.4 s`, `▾ [*] running…`, `▾ [4] ✗ 1.2 s`. Running
the cell again replaces them. The file itself never changes.

Each code cell's marker has **Run Cell | Run Above | Run Below** lenses
(not Markdown cells, nor code before the first marker); the **Cell lenses**
setting turns them off. They're worked out from the text: nothing starts
until you run something.

| Command (in a `.py` file) | Keys |
|---|---|
| Jupyter: Run Cell | `Ctrl+Enter`, `<leader>jj` (files with cells) |
| Jupyter: Run Cell and Advance: then to the next code cell; at the last one a new `# %%` cell | `Shift+Enter` (files with cells) |
| Jupyter: Run Above / Run Below (this cell and those below) / Run All Cells | `<leader>ju` / `<leader>jB` / `<leader>ja` |
| Jupyter: Run Selection/Line in Interactive Window: outputs under the line and in the Output panel channel `Jupyter: <file>` | `<leader>je` |
| Jupyter: Go to Next / Previous Cell | `]c` / `[c` (Vim normal mode, files with cells) |
| Jupyter: Insert Cell Below (adds `# %%`) | `<leader>jo` |
| Jupyter: Interrupt / Restart Kernel | `<leader>ji` / `<leader>j0` |
| Jupyter: Clear Outputs | `<leader>jc` |
| Jupyter: Fold / Unfold Output | `<leader>jf` |
| Jupyter: Select Kernel… | `<leader>jk` |
| Jupyter: Shut Down Kernel | palette |

`Shift+Enter` and `Ctrl+Enter` act only in a `.py` file that has `# %%`
markers (as in VS Code, in any Vim mode or key style); in other Python
files they do what they always do. The ids are `jupyter.py.*`, as before.

### Notebook ⇄ script

- **Jupyter: Export notebook as Python script**: the notebook in front (its
  buffer, unsaved edits too) or one picked from the project becomes a `.py`
  file next to it in jupytext's percent format: `# %%` code cells,
  `# %% [markdown]` / `# %% [raw]` cells with each line commented, code
  lines that look like a marker get one more `#`. Outputs, counts and
  metadata stay in the notebook. Only Python notebooks.
- **Jupyter: Import Python script as notebook**: the `.py` file in front or
  one with cells picked from the project becomes an `.ipynb` next to it
  (nbformat 4.5, a Python 3 kernel), cells as above (`#%%`, titles, `\r\n`
  and code before the first marker are fine), and opens.

Both ask before replacing a file that exists, and open the result.

- **Each file has its own kernel**, started on its first run on the local
  server (or the remote / Colab-style server you connected to), in the
  file's folder. As in VS Code it stays when you close the file, until you
  restart or shut it down or Chad closes; the file's outputs go when it
  closes. A renamed or moved file keeps its kernel and outputs (a run
  going on too); a deleted one (or one renamed to another kind of file)
  has its kernel shut down.
- **Outputs stay with their cell** while you edit: each run is anchored to
  its cell's marker line, which edits above and inside the cell move; the
  block is drawn under the cell's last non-blank line. A change that
  replaces whole lines (format on save, a git checkout, a paste) finds each
  cell again by its text or its marker. Deleting the marker removes the
  cell's outputs; an undo (or the same cell pasted back near where it was)
  brings them back, for 10 minutes (the last 20 deleted cells per file). Only files that ran something do any work;
  other Python files cost nothing but Chad sending their edits.
- **The Variables view** shows the kernel of the file in front.
- **A kernel that dies** while running a cell (a crash, `os._exit`) ends
  the run with an error under the cell; jupyter_server starts it again
  (empty), so the next run works. `input()` fails at once
  (`StdinNotImplementedError`): kernels here have no stdin.

## With the Python plugin

When the Python plugin is installed (it's optional):

- **Interpreter.** With the **Python** setting empty (the default), the
  local server starts with the Python plugin's interpreter. When you pick
  another one (or create a venv), new kernels use it; running kernels keep
  theirs until restarted (a `.py` file's kernel switches on **Restart**),
  as VS Code does. The plugin says so once.
- **Environments as kernels.** **Select kernel…** lists the Python
  plugin's interpreters under the server's kernelspecs ("Python
  environment"); picking one runs ipykernel with that interpreter on the
  same local server (only `ipykernel` is needed there).
- **Installs.** Missing `jupyter_server` / `ipykernel` are installed into
  the active interpreter through the Python plugin, after you agree.

### Service `jupyter-kernel` (version 1)

Its schema is `schema/jupyter-kernel.json`: `chad plugin types` makes a
typed client from it (`chad plugin types <jupyter folder> --service
jupyter-kernel --out src/jupyter-kernel.ts`).

What other plugins (any plugin listing `jupyter` in `requires` /
`optional`) calls with `service/request`. `path` is an absolute `.py` path
(notebooks are refused); lines are 0-based. Calls for one file run in
the order they came.

| Method | Params | Answer |
|---|---|---|
| `runCell` | `{ path, code, startLine, endLine?, title? }`: the cell's marker is at `startLine` (another line of the cell is fine; on a line no cell holds the outputs go under it), `endLine` is exclusive | `{ queued: true }` at once; outputs show under the cell (replacing its earlier ones) as they come |
| `runCode` | `{ path, code, line? }` | `{ queued: true }`; outputs go to the Output channel `Jupyter: <file name>`, and under `line` when given |
| `interrupt` | `{ path }` | `{ interrupted: boolean }` (false: no kernel, or it failed to start) |
| `restart` | `{ path }` | `{ restarted: boolean }` (likewise) |
| `clearOutputs` | `{ path }` | `{ cleared: true }` |
| `shutdown` | `{ path }` | `{ shutdown: boolean }` |
| `selectKernel` | `{ path }` | `{ kernel: <display name> }`, or `null` when cancelled |
| `status` | `{ path }` | `{ kernel: <display name> \| null, state, python? }`: `state` is `none`, `starting`, or the kernel's (`idle`, `busy`, `restarting`, `dead`…); `python` when an interpreter was chosen |

Errors: `-32602` for a missing or relative `path`, a notebook or another
non-`.py` file, `code` not a string, a line that isn't a whole number ≥ 0
or is past the file's end, or `endLine` before `startLine`; `-32601` for
an unknown method. A kernel that can't
start shows its error under the cell (and as a message).

### What it uses: `python-env` (version 1)

`getActive` (the interpreter), `list` (Select kernel), `install`
(`{ packages }`, then the `installFinished` notification) and the
`changed` notification, through `src/python-env.ts`, a typed client made
from the Python plugin's schema (`chad plugin types ../python --service
python-env --out src/python-env.ts`). Web panels go through
`src/web-panel.ts`, made from the Browser's schema the same way.

## Remote servers and Google Colab

**Jupyter: Connect to server…** takes a server's URL, such as
`https://host:8888/lab?token=…`. The token comes from the URL, else from
Chad's secret store, else the plugin asks for it in a masked field when
the server refuses. A token the server accepts is saved in Chad's secret
store under that server (owner-only, never logged, unreadable by other
plugins). Tokens never go to settings, messages, the Output panel or the
plugin's log. **Jupyter: Forget a saved server token…** removes one.

**Jupyter: Google Colab…** offers what Google documents:

| Choice | What happens |
|---|---|
| Let Colab use this computer (local runtime) | After a warning, starts a Jupyter server on `127.0.0.1` that accepts Colab's page (`allow_origin=https://colab.research.google.com`, `allow_credentials=True`, as [Colab's local runtime page](https://research.google.com/colaboratory/local-runtimes.html) asks), and shows its URL to copy into Colab: **Connect ▸ Connect to a local runtime**. Colab's own notebook then runs on your machine. Run the command again to show the URL or stop the server. |
| Colab's runtime image in Docker | Run `docker run -p 127.0.0.1:9000:8080 us-docker.pkg.dev/colab-images/public/cpu-runtime` (Google's image, from the same page; for GPUs `docker run --gpus=all -p 127.0.0.1:9000:8080 us-docker.pkg.dev/colab-images/public/runtime`), then paste the URL it prints: Chad runs your notebooks on it like any server. Google calls the image fit for demos, not production. |
| A Jupyter server you run | Your VM or machine, directly or through SSH port forwarding (`gcloud compute ssh … -- -L 8888:localhost:8888`): connect by URL and token. |
| Colab's hosted runtimes | Not available, and the plugin says why. |

What doesn't work, and why:

- **Colab's hosted machines** (free, Pro, Pay As You Go): Google publishes
  no API for other editors to run code on them; its own VS Code extension
  is the only editor integration. Colab's FAQ also restricts reaching
  managed runtimes outside the notebook UI ("connecting to remote proxies",
  and on free runtimes "bypassing the notebook UI"). The plugin uses no
  private Colab endpoints.
- **Colab Enterprise and Vertex AI Workbench**: their runtimes sit behind
  Google Cloud sign-in; no URL-and-token connection is documented.
- **Drive mounting** (`drive.mount`) doesn't work on local runtimes
  (Colab's FAQ).
- The local runtime's server is jupyter_server with the options Colab
  documents for `jupyter notebook`; it needs `jupyter_server` for the
  plugin's Python, like the plugin's own server.

## Permissions

The manifest states `files` (reads `.ipynb` files; writes kernelspecs for
Python environments to a temporary folder), `processes` (starts
Python's jupyter_server), `localhost` (talks to it), `network` (remote
servers you connect to) and `secrets` (server tokens).

## Settings

| Setting | Default | |
|---|---|---|
| `python` | empty | Python that runs the local jupyter_server; empty: the Python plugin's interpreter, else `python3` |
| `max_output_lines` | 30 | Text outputs longer than this are cut |
| `html_outputs` | on | HTML outputs in web panels (needs the Browser plugin) |
| `cell_lenses` | on | Run Cell / Run Above / Run Below lenses on the `# %%` markers of `.py` files |

## Limits

- Widgets (ipywidgets) show a note: there's no widget manager yet.
- Chad draws at most 20,000 rows (2,000 before 0.8.108) of decorations per document (headers,
  rendered Markdown and outputs together); past that, outputs are left out
  with a note. Fold or clear big outputs.
- Kernels ask no input (`input()` fails: `allow_stdin` is off).
- One kernel per notebook; closing the notebook shuts its kernel down. The
  local server stops with the plugin (also if the program is killed).
- A `.py` file's outputs live while it's open; they aren't saved anywhere
  (there's no separate Interactive window). Chad has no `when` key for
  Python files unless a plugin declares the language, so the `.py`
  commands are offered in every non-notebook editor and say "not in a
  Python file" elsewhere.

## Development

```sh
node --test test/                    # unit tests, a fake server, the program spawned
JUPYTER_PYTHON=/path/to/python node --test test/integration.test.ts   # a real kernel
node scripts/vendor-sdk.mjs          # refresh vendor/plugin-sdk from chad-code
chad plugin types ../python --service python-env --out src/python-env.ts    # after python-env changes
chad plugin types ../browser --service web-panel --out src/web-panel.ts     # after web-panel changes
```

`test/fixtures/demo.ipynb` is a small notebook with Markdown, a stream and a
result, a PNG and an error.
