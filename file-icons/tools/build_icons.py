"""Makes this plugin's icons from Material Icon Theme (MIT), as VS Code has it:

    python3 tools/build_icons.py ~/.vscode/extensions/pkief.material-icon-theme-<version>

Writes icons/svg/, icons/file-icons.toml, the [icons] of plugin.toml and the
license. Change the tables below, not what it writes.
"""
import json
import re
import shutil
import sys
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent
SVG_DIR = PLUGIN / "icons" / "svg"
MAX_ICONS = 1000
# Chad draws icons at 14px in the explorer; VS Code at 16-18px.
SIZE = 1.3
GENERATED = "# Everything below is written by tools/build_icons.py.\n"

# File types too rare to keep: Chad takes at most 1000 icons per plugin.
RARE = set("""
abap abc ada adobe-swc advpl advpl-include advpl-ptm advpl-tlpp ahk2 antlr apiblueprint apps-script appveyor
architecture astyle aurelia auto autohotkey autoit ballerina bashly bashly-hook bashly-settings bashly-strings bbx
beancount bibtex-style bithound blink blitz bower brainfuck buck bucklescript c3 cabal cadence cairo cake capnp cbx
chess citation coala cobol coconut code-climate coldfusion coloredpetrinets concourse contentlayer context craco cue
denizenscript dhall dinophp doctex doctex-installer dotjs dtx duc flash forth foxpro freemarker fusebox gamemaker
garden gnuplot grain graphcool gridsome hack haml happo harmonix haxe hip histoire hjson horusec huff idris
ifanr-cloud imba karma kcl keystatic kivy kl kusto label latex-class latex-package lbx lean liara lilypond livescript
lolcode lyric macaulay2 markojs mathematica mercurial merlin minecraft-fabric mint mist mjml modernizr mojo
moonscript mrpack mxml ndst nextflow odin opa opam otne packship pawn peg percy pinejs plastic processing protractor
puppet purescript qsharp racket raml rbxmk rc reason red regedit rescript rescript-interface restql riot rocket
roblox rome san sas sbt scons screwdriver shellcheck simulink siyuan slug smarty sml snakemake snapcraft snowpack
spwn stan steadybit stencil stitches stylable sway tape tcl teal tobi tobimake toc toon tsil twine uiua uml vala
varnish vedic velocity verse vfl wally wepy wolframlanguage xmake yang
""".split())

# Folders Material has no icon for, made from a file icon: (file icon,
# folder color, color of the mark).
MADE_FOLDERS = {
    "c": ("c", "#0288d1", "#b3e5fc"),
    "cpp": ("cpp", "#0277bd", "#b3e5fc"),
    "csharp": ("csharp", "#7e57c2", "#d1c4e9"),
    "html": ("html", "#e65100", "#ffe0b2"),
    "nvim": ("vim", "#43a047", "#c8e6c9"),
    "react": ("react", "#0097a7", "#b2ebf2"),
    "ruby": ("ruby", "#e53935", "#ffcdd2"),
    "zig": ("zig", "#f9a825", "#fff9c4"),
}

# AbabilX's folders: tools/ababil.svg (its swallow) on a blue folder. Both
# colors are readable on dark and light themes, as the bird stays inside.
ABABIL_FOLDER_COLOR = "#2979ff"
ABABIL_BIRD_COLOR = "#ffffff"
ABABIL_BRANDS = "ababil ababilx ababil-x ababil_x".split()
# Chad matches whole names only, so each `ababilx-<part>` is listed.
ABABIL_PARTS = """
admin android api app auth backend bot chat client cloud code core dashboard desktop desktopcode docs extension
frontend games guard infra ios landing lib main mobile mobile-app mobile-bugfix notification notifications printer
ratchet sdk server shared sso studio talk ui voicetext wallet web website
""".split()


def ababil_names():
    """`ababilx`, `.ababilx`, `ababilx-server`, `ababilx_server`, `ababilxserver`, `server-ababilx`, ..."""
    names = []
    for brand in ABABIL_BRANDS:
        names += [brand, f".{brand}"]
        for part in ABABIL_PARTS:
            names += [f"{brand}-{part}", f"{brand}_{part}", f"{brand}{part}", f"{part}-{brand}", f"{part}_{brand}"]
    return " ".join(names)


# More folder names, by icon.
FOLDER_ALIASES = {
    "folder-ababil": ababil_names(),
    "folder-admin": "login user users accounts",
    "folder-backup": "old db-backup",
    "folder-cart": "checkout orders payment payments billing",
    "folder-components": "component",
    "folder-connection": "sftp ftp mcp .mcp",
    "folder-context": "memory memories",
    "folder-database": "queries entities",
    "folder-dist": "artifacts releases obj",
    "folder-flutter": "flutter_app",
    "folder-gemini-ai": "antigravity",
    "folder-gh-workflows": "workflows",
    "folder-helm": "charts",
    "folder-images": "file-icons",
    "folder-intellij": ".fleet",
    "folder-interface": "type",
    "folder-keys": "ssh .ssh .gnupg",
    "folder-messages": "slack chat",
    "folder-mobile": "device devices",
    "folder-other": "others",
    "folder-packages": "third_party",
    "folder-benchmark": "profile",
    "folder-robot": ".codex .windsurf .aider",
    "folder-routes": "route",
    "folder-store": "state",
    "folder-test": "testdata playwright .playwright .playwright-mcp playwright-report",
    "folder-theme": "murad",
    "folder-tools": "tool",
    "folder-nvim": "nvim .nvim",
    **{f"folder-{name}": name for name in MADE_FOLDERS if name != "nvim"},
}

# More file names, by icon. Material finds some of these by extension or by
# a language VS Code knows.
NAME_ALIASES = {
    "console": ".bashrc .bash_profile .zshrc .zprofile .zshenv .profile",
    "dart": "main.dart pubspec.yaml pubspec.lock analysis_options.yaml .metadata",
    "docker": ".dockerignore",
    "gitlab": ".gitlab-ci.yml",
    "gradle": "build.gradle build.gradle.kts settings.gradle settings.gradle.kts",
    "license": "NOTICE",
    "php": "composer.json",
    "prisma": "schema.prisma",
    "python": "setup.py setup.cfg requirements-dev.txt conftest.py pytest.ini",
    "robot": "AGENT.md",
    "ruby": "Gemfile.lock",
    "rust": "Cargo.toml Cargo.lock rust-toolchain rust-toolchain.toml rustfmt.toml clippy.toml",
    "swift": "Package.swift Package.resolved",
    "todo": "TODO",
    "tune": ".env",
    "typescript-def": "next-env.d.ts",
    "vim": ".vimrc init.vim",
}


def without_use(svg):
    """`svg` with each <use> replaced by a copy of what it names."""
    if "<use" not in svg:
        return svg
    shapes = {m[1]: m[0] for m in re.finditer(r'<path id="(\w+)"[^>]*/>', svg.partition("</defs>")[0])}
    svg = re.sub(r"<defs>.*?</defs>", "", svg)

    def copy(use):
        shape = shapes[re.search(r'href="#(\w+)"', use[0])[1]]
        moved = re.search(r'transform="[^"]*"', use[0])
        shape = re.sub(r' id="\w+"', "", shape)
        return f"<g {moved[0]}>{shape}</g>" if moved else shape

    return re.sub(r"<use[^>]*/>", copy, svg)


def made_folder(folder_svg, mark_svg, color, mark_color, at="6.5 5.5", size=9.5):
    """A folder in `color` with a file icon's shape on it: its lower right corner, unless `at` says where."""
    folder = re.search(r"<path[^>]*/>", folder_svg)[0]
    folder = re.sub(r'fill="[^"]*"', f'fill="{color}"', folder)
    side = float(re.search(r'viewBox="0 0 ([\d.]+)', mark_svg)[1])
    mark = re.search(r"<svg[^>]*>(.*)</svg>", mark_svg, re.S)[1]
    mark = re.sub(r'fill="#[^"]*"', f'fill="{mark_color}"', mark)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">{folder}'
        f'<g fill="{mark_color}" transform="translate({at}) scale({size / side:.4f})">{mark}</g></svg>'
    )


def read_material(source):
    """Material's SVGs by icon name, and its tables of names."""
    data = json.loads((source / "dist" / "material-icons.json").read_text(encoding="utf-8"))
    svgs = {
        name: without_use((source / "icons" / Path(icon["iconPath"]).name).read_text(encoding="utf-8"))
        for name, icon in data["iconDefinitions"].items()
    }
    return data, svgs


def spread(aliases):
    return {name: icon for icon, names in aliases.items() for name in names.split()}


def line(name, icon, is_folder=False):
    opened = f', glyph_open = "file-icons:{icon}-open"' if is_folder else ""
    return f'{json.dumps(name, ensure_ascii=False)} = {{ glyph = "file-icons:{icon}"{opened} }}'


def main(source):
    data, svgs = read_material(source)
    # `font` is a setting of [icons], not an icon.
    svgs["font-file"] = svgs.pop("font")
    for name, (mark, color, mark_color) in MADE_FOLDERS.items():
        for suffix in ("", "-open"):
            svgs[f"folder-{name}{suffix}"] = made_folder(svgs[f"folder{suffix}"], svgs[mark], color, mark_color)
    bird = (PLUGIN / "tools" / "ababil.svg").read_text(encoding="utf-8")
    for suffix in ("", "-open"):
        svgs[f"folder-ababil{suffix}"] = made_folder(
            svgs[f"folder{suffix}"], bird, ABABIL_FOLDER_COLOR, ABABIL_BIRD_COLOR, at="5 6.2", size=6.6
        )

    def kept(table):
        # Chad matches a name, or a name in one folder.
        return {name: "font-file" if icon == "font" else icon for name, icon in table.items() if icon not in RARE and name.count("/") <= 1}

    tables = {
        # Material also lists each name as `-name`: not a habit worth 900 lines.
        "folders": {n: i for n, i in kept(data["folderNames"]).items() if not n.startswith("-")} | spread(FOLDER_ALIASES),
        "names": kept(data["fileNames"]) | spread(NAME_ALIASES),
        "extensions": {name.lower().lstrip("."): icon for name, icon in kept(data["fileExtensions"]).items()},
        "languages": kept(data["languageIds"]),
    }

    used = {"file", "folder", "folder-open"}
    for table, entries in tables.items():
        used.update(entries.values())
        if table == "folders":
            used.update(f"{icon}-open" for icon in entries.values())
    missing = sorted(used - set(svgs))
    if missing:
        sys.exit(f"no such icons: {missing}")
    if len(used) > MAX_ICONS:
        sys.exit(f"{len(used)} icons, Chad takes {MAX_ICONS}: add some to RARE")

    shutil.rmtree(SVG_DIR, ignore_errors=True)
    SVG_DIR.mkdir(parents=True)
    icons = []
    for name in sorted(used):
        (SVG_DIR / f"{name}.svg").write_text(svgs[name], encoding="utf-8")
        light = ""
        if f"{name}_light" in svgs:
            (SVG_DIR / f"{name}_light.svg").write_text(svgs[f"{name}_light"], encoding="utf-8")
            light = f', svg_light = "icons/svg/{name}_light.svg"'
        icons.append(f'{json.dumps(name)} = {{ svg = "icons/svg/{name}.svg"{light}, colors = "own", size = {SIZE} }}')

    manifest = PLUGIN / "plugin.toml"
    head = manifest.read_text(encoding="utf-8").partition(GENERATED)[0].rstrip()
    manifest.write_text(f"{head}\n\n{GENERATED}[icons]\n" + "\n".join(icons) + "\n", encoding="utf-8")

    theme = [
        "# Written by tools/build_icons.py: change its tables, not this file.",
        "# `file-icons:<name>` is an icon of plugin.toml's [icons].",
        "# A language plugin's own icon comes before the plain `file`.",
        "language_icons = true",
        'file = { glyph = "file-icons:file" }',
        'folder = { glyph = "file-icons:folder", glyph_open = "file-icons:folder-open" }',
    ]
    for table, entries in tables.items():
        theme += ["", f"[{table}]"] + [line(name, entries[name], table == "folders") for name in sorted(entries)]
    (PLUGIN / "icons" / "file-icons.toml").write_text("\n".join(theme) + "\n", encoding="utf-8")
    shutil.copyfile(source / "LICENSE.txt", PLUGIN / "LICENSE-material-icon-theme.txt")
    print(f"{len(used)} icons; " + ", ".join(f"{len(entries)} {table}" for table, entries in tables.items()))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]).expanduser())
