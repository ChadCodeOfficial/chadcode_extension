# R for Chad

R support: highlighting, the R `languageserver`, running scripts with
Rscript, and an R console you send code to, RStudio-style.

## Features

| Area | What you get |
|---|---|
| Language | `.R`, `.r`, `.Rprofile`, `Rprofile.site`; tree-sitter highlighting (r-lib/tree-sitter-r: pipes, `\(x)` lambdas, `pkg::fn`, `df$col`, roxygen `#'` comments), `gc` comments (`#`), text objects (`af` function, `ao` block, `aa` argument, `a/` comment), `.` inside names (`is.na`, `data.frame`) for `w`, `*` and completion; `#'` continues on Enter |
| languageserver | completion, hover, signature help, go to definition, references, rename, diagnostics (lintr, when installed), formatting (styler, when installed). When the package is missing, the plugin offers to install it once and starts it when it's in |
| Run | *R: Run current file* (▶, Ctrl+F5) runs `Rscript file.R` as a Chad task in the project folder, with *Script arguments*; Stop in the Output panel |
| Console | *R: Run selection or current line* sends code to an R console in a terminal (opened when needed); without a selection the current line runs and the cursor moves to the next line of code. *R: Source current file* runs `source(file, echo = TRUE)` there. Restart and interrupt (Ctrl-C) commands |
| Packages | *R: Install package…*: `install.packages()` from your CRAN mirror (or *CRAN mirror* when R has none), with progress |
| Files | icons for `DESCRIPTION`, `NAMESPACE`, `renv.lock`, `.Rproj`, `.rds`, `.RData` |

## Requirements

- **R** (4.x): `Rscript` and `R` are found on `PATH`, Homebrew, the macOS
  R.framework or `/usr/bin`; or set *Rscript*. Get R from
  <https://cloud.r-project.org> or `brew install r`.
- **Language server**: the `languageserver` package
  (`install.packages("languageserver")`, or accept the plugin's offer).
  Lints need `lintr`, formatting needs `styler` (both come with it).

## Commands

| Command | Keys (Neovim style / Standard) |
|---|---|
| R: Run current file (Rscript) | `<leader>Sr` / ⌘R, ▶, Ctrl+F5 |
| R: Run selection or current line in the console | `<leader>Se` / ⌘⏎ |
| R: Source current file in the console | `<leader>Ss` / ⌘⇧S |
| R: Open console | `<leader>SS` |
| R: Restart console | `<leader>S0` |
| R: Interrupt console | `<leader>Sk` |
| R: Install package… | `<leader>Si` |
| R: Install the languageserver package | |
| R: Show R version | `<leader>Sv` |
| Show the last task's output | `<leader>So` |

On Windows and Linux, ⌘ is Ctrl in the Standard key style.

## Settings

| Setting | Default | |
|---|---|---|
| Rscript | (found) | Path of Rscript; R for the console is taken from the same folder |
| Console arguments | `--no-save` | Passed to R when the console starts |
| Script arguments | none | Passed to scripts by Run |
| CRAN mirror | `https://cloud.r-project.org` | Used when R has no CRAN mirror set; https only |
| Offer to install languageserver | on | Once per session |
| Save all files before running | on | |
| Show output when running | on | |

## Not yet

- Plots and results under the code (inline output), a plot pane, a data
  viewer, a variables view.
- R Markdown / Quarto chunks, debugging, testthat in the Tests panel.

## Development

The program is in `process/` (Rust, Chad's plugin SDK); the grammar in
`grammar/`. From the repository root:

```sh
./build.sh r                      # grammar and program
cargo test -p chad-plugin-r       # unit tests and the program over JSON-RPC
chad plugin check r && chad plugin test r
```
