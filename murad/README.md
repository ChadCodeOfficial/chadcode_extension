# Murad

```sh
chad plugin install mozaddedalfeshani/murad
```

Four themes. The first three began as ports of the nodextheme VS Code theme
(github.com/AbabilX/nodextheme):

- **murad-andhokar**: AMOLED black, mint accents.
- **murad-yellow-era**: AMOLED black, yellow accents.
- **murad-alokito**: light, mint.
- **murad-oronno**: black frame and side panels, dark neutral editor, One
  Dark Pro style code colors, blue accents.

Pick one with `<leader>th` (or Settings → Theme). Each file sets every
color role, the UI colors, and its own `[syntax]` token colors.

## Code colors

| | Andhokar | Yellow Era | Alokito | Oronno |
|---|---|---|---|---|
| Keywords | coral | coral | red | magenta |
| Functions | **mint** | **yellow** | **green** | **blue** |
| Types | gold | aqua | purple | gold |
| Constants, properties | blue | orange | blue | orange |
| Strings | lime | lime | olive | green |
| Tags | orange | pink | brown | red |

Oronno also colors parameters red, where a language server marks them.

## Contrast and terminal colors

- Code, comments and UI text are at least 4.5:1 against the background in
  every theme (WCAG AA); placeholders (`overlay0`) are at least 3.5:1.
- The terminal palette uses real hues: blue, magenta and cyan are distinct
  from the theme's accent, so `ls`, `git` and test output stay readable.
- Success, warning, danger and merged (purple) are distinct; success is a
  leaf green apart from the mint accent, and Yellow Era's warning is amber
  apart from the yellow accent.
- Selections, pressed items and terminal "black" are raised from the
  background so they show on AMOLED black and on the light mint page.

Not possible in a theme: the terminal's "black" slot follows `surface1`, so
in Alokito it is a light mint rather than black.

## Tests

`python3 -m unittest discover -s tests` checks the contrast and that
the colors can be told apart (Python 3.11 or newer).
