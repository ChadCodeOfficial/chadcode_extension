"""The icon theme's own checks (standard library only):

    python3 -m unittest discover -s tests

`chad plugin check` proves the files parse and the SVGs can be drawn. It
doesn't look up the icons a theme names, so these do, and check that the
icons people expect are there.
"""
import os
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

    def test_the_artworks_license_is_shipped(self):
        with open(os.path.join(PLUGIN, "LICENSE-material-icon-theme.txt"), encoding="utf-8") as f:
            self.assertIn("Material Extensions", f.read())


if __name__ == "__main__":
    unittest.main()
