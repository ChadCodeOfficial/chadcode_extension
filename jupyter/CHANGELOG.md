# Changelog

## 0.7.1

- New home: ChadCodeOfficial/chadcode_extension. Nothing else changed.

## 0.7.0

- A new look on Chad 0.8.108 or newer: icon buttons, a `…` menu, `+ Code` /
  `+ Markdown` between cells, a spinner while a cell runs, outputs inside
  their cell and errors tinted. Older versions keep the text buttons.
- Cell mode has `x` cut, `c` copy, `v` / `V` paste below / above, and `Z`
  redo.
- Drag a cell by its header to move it anywhere in the notebook.
- Plots sent as SVG, JPEG, GIF or WebP are shown (R, MATLAB, Octave…), not
  only PNG, in their own size.
- **Run this and below** from a cell's menu starts at that cell,
  not at the cursor.
- Standard key style: `Alt-Enter` runs a cell and adds one below. In cell
  mode, `m` / `y` make a cell Markdown or code, `Alt-↑` / `Alt-↓` move it,
  `o` folds its output and `z` undoes.
- Neovim key style: menus and tooltips show `<leader>jj` for Run cell
  (`Ctrl-Enter` still works). In a notebook `<leader>j` shows the cell keys
  instead of toggling the panel (`<leader>j` then `Enter` does that).
- A click in a cell's text leaves cell mode, as in VS Code.

## 0.6.1

- A logo, shown in the Plugins popup and in Browse.

## 0.6.0

Needs Chad 0.8.84 or newer.

- The vendored SDK answers Chad's `$/ping`, so Chad notices quickly if
  the program stops reading.
- Cells are Vim motions and text objects: `d]c` / `y[c` / `v]c` reach the
  next or previous cell (`]c` / `[c` still move between cells in Normal
  mode), and `ac` / `ic` are a cell with or without its marker (`dac`,
  `yic`, `vac`), in notebooks and `.py` files with `# %%` markers; in a
  `.py` file without markers `ic` / `ac` stay Chad's class object.
  `aj` / `ij` are the same cell object.
- The kernel's status item opens a menu (Interrupt, Restart, Select
  kernel, Shut down), keeps its place over others in a narrow bar and has
  a Markdown tooltip (kernel, where it runs, the file). **Jupyter: Shut
  down kernel** for notebooks.
- A failed cell is a problem on its failing line (from the traceback),
  until the cell runs again or its outputs are cleared.
- The `jupyter-kernel` service has a schema (`schema/jupyter-kernel.json`)
  for `chad plugin types`; `python-env` and `web-panel` are called through
  typed clients made from their plugins' schemas (`[[uses]]` ask for
  version 1).
- Fixed: an HTML panel that finished opening after its output was gone
  stayed open (its close went as a notification the browser ignores).
- The program reports its real version (package.json and plugin.toml
  agree again).

## 0.5.0

Needs Chad 0.8.84 or newer.

- Restricted folders (workspace trust): its program doesn't run (no kernels, cell runs or notebook view).

## 0.4.0

- Speaks plugin API 1.0 (re-vendored plugin SDK: `commands/execute`,
  `provide/*`, `picker/open`, `ui/notify`).

## 0.3.0

Needs Chad 0.8.66 or newer.

- Installing a missing `jupyter_server` / `ipykernel` is offered with a
  notification (Install / Not now) instead of a picker.
- Starting the local Jupyter server shows a progress card with Cancel
  (stops the server it was starting).
- Menus: Run all, Restart kernel, Clear outputs, Select kernel in a
  notebook's editor menu; a Run all icon in its tab bar; *Export as Python
  script* on notebooks and *Import as notebook* on `.py` files in the
  Explorer.
- The vendored plugin SDK is up to date (`showMessage`, `withProgress`,
  file watching).

## 0.2.0

- Jupyter now provides `# %%` cells in `.py` files, as VS Code's Jupyter
  extension (the Python plugin no longer does): Run Cell | Run Above | Run
  Below lenses (setting **Cell lenses**), Run Cell (`Ctrl+Enter`), Run Cell
  and Advance (`Shift+Enter`), Run Above / Below / All Cells, Go to Next /
  Previous Cell, Insert Cell Below. Works with any interpreter; uses the
  Python plugin's when it's installed.
- Notebook ⇄ script: Export notebook as Python script, Import Python
  script as notebook (jupytext percent format).
- `.py` files with `# %%` cells run on Jupyter kernels, outputs inline under
  each cell exactly as in notebooks (text, tracebacks, images, HTML panels,
  truncation, fold) with a header row (count, state, time). Outputs follow
  edits; each file keeps its kernel until restarted, shut down or Chad
  closes. Commands: Run cell / selection (interactive), Interrupt, Restart,
  Clear outputs, Fold, Select kernel, Shut down.
- New service `jupyter-kernel` (version 1) for the Python plugin:
  `runCell`, `runCode`, `interrupt`, `restart`, `clearOutputs`, `shutdown`,
  `selectKernel`, `status`.
- Works with the Python plugin (optional) through its `python-env`
  service: the **Python** setting now defaults to empty, meaning the
  Python plugin's interpreter (else `python3`); a changed interpreter is
  used by new kernels; Select kernel lists its environments (ipykernel run
  with that interpreter); missing `jupyter_server` / `ipykernel` can be
  installed through it.
- The Variables view follows the file in front when it has a kernel.
- Fixes: a kernel that dies mid-run (jupyter_server restarts it) no longer
  leaves the run "running" forever (notebooks too); long-running cells that
  print a lot no longer slow the plugin down (merging and drawing streams
  was quadratic / redid every line); the local server retries on another
  port when its port was taken; the temporary kernelspec folder is removed
  at the end; files with one name outside the project no longer share a
  kernel.
- Undo of a deleted `.py` cell (or of a whole-buffer replace) brings its
  outputs back; a renamed `.py` file keeps its kernel and outputs; a
  deleted one's kernel is shut down.

## 0.1.0

- First version: notebooks as text with cells, local and remote kernels,
  Google Colab options, outputs, plots and HTML inline, Variables view.
