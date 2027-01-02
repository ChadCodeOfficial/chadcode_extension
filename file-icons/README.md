# File Icons

```sh
chad plugin install ChadCodeOfficial/file-icons
```

VS Code's [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)
for Chad's explorer, tabs and pickers: full color, with a logo on each known
folder.

![Some of the icons](preview.png)

## Turn it on

Installing doesn't change your icons by itself. Pick the theme once, in the
plugin's page (**Set File Icon Theme**), in Settings › Interface › Icon
theme (`file-icons`), or in your config:

```toml
[ui]
icon_theme = "file-icons"
```

`icon_theme = "chad"` goes back to Chad's own icons.

## Limits

- Chad takes at most 1000 icons per plugin, so about 200 rare file types have
  the plain file icon (or their language plugin's).
- Folders match by name, not by what's inside. Others are plain grey-blue.
- Chad dims the names of ignored files, but not full-color icons.
- The theme names its SVGs as `file-icons:<name>`. Chad 0.8.123 draws them, but
  its docs say icon themes take no images: check this after a Chad update.

## Change or add an icon

The icons are made by a script. Edit the tables at its top (more names, more
folders, types to leave out), then:

```sh
python3 tools/build_icons.py ~/.vscode/extensions/pkief.material-icon-theme-<version>
python3 -m unittest discover -s tests
chad plugin check .
```

AbabilX's folders are listed by `ABABIL_PARTS` there: add a word, and
`ababilx-<word>`, `ababil_<word>`, ... get the swallow (`tools/ababil.svg`).

The same command takes a newer Material Icon Theme.

## License

The artwork is Material Icon Theme's, under the MIT license
(`LICENSE-material-icon-theme.txt`). Product logos belong to their owners;
the swallow is AbabilX's.
