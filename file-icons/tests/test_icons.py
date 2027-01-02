"""The icon theme's own checks (standard library only):

    python3 -m unittest discover -s tests

`chad plugin check` proves the files parse and the SVGs can be drawn. It
doesn't look up the icons a theme names, so these do, and check that the
icons people expect are there.
"""
import os
import re
import tomllib
import unittest
import xml.etree.ElementTree as ElementTree

PLUGIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Chad's limits for a plugin's own icons.
MAX_ICONS = 1000
MAX_SVG_BYTES = 64 * 1024
DRAWABLE = {
    "svg", "g", "defs", "title", "desc", "metadata", "style", "clipPath", "mask", "linearGradient", "radialGradient",
    "stop", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
}

# What the plugin promises: a name and the icon it gets.
FOLDERS = {
    ".claude": "folder-claude", ".cursor": "folder-cursor", ".github": "folder-github", ".husky": "folder-husky",
    ".next": "folder-next", ".storybook": "folder-storybook", ".vscode": "folder-vscode", "agents": "folder-robot",
    "coverage": "folder-coverage", "docs": "folder-docs", "node_modules": "folder-node", "public": "folder-public",
    "scripts": "folder-scripts", "src": "folder-src", "python": "folder-python", "rust": "folder-rust", "go": "folder-go",
    "c": "folder-c", "html": "folder-html",
}
# AbabilX's projects, as people name them: all get its swallow.
ABABIL_FOLDERS = """
ababil ababilx .ababilx Ababil-X Ababil_X AbabilX ababilx-mobile ababilx-mobile-bugfix ababilx-server ababilx-cloud
ababilxdesktop ababilxdesktopcode ababilx_main chat_ababilx Ababil_SSO Ababil-X-frontend ababil-printer
""".split()
NAMES = {"package.json": "nodejs", "Dockerfile": "docker", ".gitignore": "git", "README.md": "readme", "Cargo.toml": "rust", ".env": "tune"}
EXTENSIONS = {"py": "python", "rs": "rust", "go": "go", "ts": "typescript", "js": "javascript", "dart": "dart", "html": "html", "css": "css", "md": "markdown", "json": "json"}


def load(*parts):
    with open(os.path.join(PLUGIN, *parts), "rb") as f:
        return tomllib.load(f)


def icon_name(glyph):
    """`file-icons:folder-src` -> `folder-src`."""
    plugin_id, _, name = glyph.partition(":")
    assert plugin_id == "file-icons", glyph
    return name


def contrast(color, other):
    """WCAG's contrast of two `#rrggbb` colors: 1 to 21."""
    def luminance(hex_color):
        parts = [int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        red, green, blue = [p / 12.92 if p <= 0.04045 else ((p + 0.055) / 1.055) ** 2.4 for p in parts]
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue

    dark, light = sorted((luminance(color), luminance(other)))
    return (light + 0.05) / (dark + 0.05)


class IconThemeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = load("plugin.toml")
        cls.icons = cls.manifest.get("icons", {})
        cls.theme = load(cls.manifest["icon_themes"][0]["path"])
        cls.folded = {table: {k.lower(): v for k, v in cls.theme[table].items()} for table in ("folders", "names", "extensions")}

    def named_by_the_theme(self):
        entries = [self.theme["file"], self.theme["folder"]]
        for table in ("folders", "names", "extensions", "languages"):
            entries += self.theme[table].values()
        return {icon_name(e[key]) for e in entries for key in ("glyph", "glyph_open") if key in e}

    def test_every_icon_named_exists_and_none_is_unused(self):
        self.assertEqual(self.named_by_the_theme(), set(self.icons))
        files = {os.path.join("icons", "svg", f) for f in os.listdir(os.path.join(PLUGIN, "icons", "svg"))}
        self.assertEqual(files, {i[key] for i in self.icons.values() for key in ("svg", "svg_light") if key in i})

    def test_icons_keep_within_chads_limits(self):
        self.assertLessEqual(len(self.icons), MAX_ICONS)
        for name, icon in self.icons.items():
            with self.subTest(name):
                path = os.path.join(PLUGIN, icon["svg"])
                self.assertLessEqual(os.path.getsize(path), MAX_SVG_BYTES)
                tags = {e.tag.partition("}")[2] for e in ElementTree.parse(path).iter()}
                self.assertEqual(tags - DRAWABLE, set())

    def test_icons_are_big_and_in_their_own_colors(self):
        for name, icon in self.icons.items():
            with self.subTest(name):
                self.assertEqual(icon["colors"], "own")
                self.assertGreaterEqual(icon["size"], 1.25)

    def test_every_folder_opens(self):
        for name, icon in {"folder": self.theme["folder"], **self.theme["folders"]}.items():
            with self.subTest(name):
                self.assertEqual(icon["glyph_open"], icon["glyph"] + "-open")

    def test_extensions_can_match(self):
        # Chad compares the lowercased file name, without the dot.
        for extension in self.theme["extensions"]:
            self.assertRegex(extension, r"^[^A-Z./][^A-Z/]*$")

    def test_what_people_expect_is_there(self):
        for table, expected in (("folders", FOLDERS), ("names", NAMES), ("extensions", EXTENSIONS)):
            for name, icon in expected.items():
                with self.subTest(table=table, name=name):
                    self.assertEqual(icon_name(self.folded[table].get(name.lower(), {}).get("glyph", "file-icons:none")), icon)

    def test_ababil_folders_have_the_swallow(self):
        for name in ABABIL_FOLDERS:
            with self.subTest(name):
                self.assertEqual(self.folded["folders"].get(name.lower(), {}).get("glyph"), "file-icons:folder-ababil")

    def test_the_ababil_folder_reads_on_dark_and_light_themes(self):
        for name in ("folder-ababil", "folder-ababil-open"):
            with self.subTest(name), open(os.path.join(PLUGIN, self.icons[name]["svg"]), encoding="utf-8") as f:
                folder, bird = re.findall(r'<path[^>]*fill="(#\w{6})"', f.read())
                # 3:1 is WCAG's minimum for graphics.
                for background in ("#000000", "#1e1e2e", "#ffffff", "#eff1f5"):
                    self.assertGreaterEqual(contrast(folder, background), 3)
                self.assertGreaterEqual(contrast(bird, folder), 3)

    def test_the_artworks_license_is_shipped(self):
        with open(os.path.join(PLUGIN, "LICENSE-material-icon-theme.txt"), encoding="utf-8") as f:
            self.assertIn("Material Extensions", f.read())


if __name__ == "__main__":
    unittest.main()
