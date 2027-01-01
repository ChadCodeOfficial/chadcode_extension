# Changelog

## 0.1.3

- New home: ChadCodeOfficial/chadcode_extension. Nothing else changed.

## 0.1.2

- *Console arguments* and *Script arguments* set by a project count only
  once you trust it.
- Needs Chad 0.8.84 or newer.
- The menu Chad shows after `<leader>S` has a name instead of `+more`.

## 0.1.1

- A logo, shown in the Plugins popup and in Browse.

## 0.1.0

Needs Chad 0.8.69 or newer (plugin API 1.0).

- R language: `.R`, `.r`, `.Rprofile`; tree-sitter highlighting
  (r-lib/tree-sitter-r), roxygen `#'` comments, `gc` comments (`#`), text
  objects, `.` as part of names.
- The `languageserver` R package: completion, diagnostics, formatting.
  When it's missing, the plugin offers to install it and starts it after.
- Run the current file with Rscript as a Chad task (▶, Ctrl+F5).
- An R console in a terminal: send the selection or the current line
  (the cursor moves to the next line of code), source the whole file,
  restart, interrupt.
- *R: Install package…* (CRAN, names checked before they reach R).
