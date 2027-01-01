"""Checks every theme is readable and its code colors can be told apart.

Run with: python3 -m unittest discover -s tests
"""
import itertools
import math
import tomllib
import unittest
from pathlib import Path

PLUGIN = Path(__file__).parent.parent
THEMES = {
    path.stem: tomllib.loads(path.read_text(encoding="utf-8"))
    for path in sorted((PLUGIN / "themes").glob("*.toml"))
}
THEME_NAMES = {"andhokar", "yellow-era", "alokito", "oronno"}

CODE_ACCENTS = ("keyword", "function", "name", "constant", "tag", "string")
TERMINAL_ACCENTS = ("red", "green", "yellow", "blue", "pink", "teal")
GRAY_ROLES = (
    "base", "mantle", "crust", "surface0", "surface1", "surface2",
    "overlay0", "overlay1", "overlay2", "subtext0", "subtext1", "text",
)
READABLE_ROLES = ("overlay2", "subtext0", "subtext1", "text")

MIN_TEXT_CONTRAST = 4.5
MIN_PLACEHOLDER_CONTRAST = 3.5
# Hover and selection show, but don't shout over the code.
FILL_CONTRAST_RANGE = (1.15, 1.6)
# OKLab distance: below this, two colors look like shades of one.
MIN_COLOR_DISTANCE = 0.08
# OKLab chroma: below this, a color on black looks washed out.
MIN_COLORFUL_CHROMA = 0.09


def linear_rgb(color):
    channels = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]


def contrast(first, second):
    """WCAG contrast ratio, 1 to 21."""
    luminances = []
    for color in (first, second):
        red, green, blue = linear_rgb(color)
        luminances.append(0.2126 * red + 0.7152 * green + 0.0722 * blue)
    return (max(luminances) + 0.05) / (min(luminances) + 0.05)


def oklab(color):
    red, green, blue = linear_rgb(color)
    long = math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
    medium = math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
    short = math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
    return (
        0.2104542553 * long + 0.7936177850 * medium - 0.0040720468 * short,
        1.9779984951 * long - 2.4285922050 * medium + 0.4505937099 * short,
        0.0259040371 * long + 0.7827717662 * medium - 0.8086757660 * short,
    )


class ThemeColors(unittest.TestCase):
    def assert_distinct(self, theme, colors):
        for (name, color), (other_name, other) in itertools.combinations(colors.items(), 2):
            with self.subTest(theme=theme, pair=f"{name}/{other_name}"):
                self.assertGreaterEqual(math.dist(oklab(color), oklab(other)), MIN_COLOR_DISTANCE)

    def test_manifest_lists_every_theme(self):
        manifest = tomllib.loads((PLUGIN / "plugin.toml").read_text(encoding="utf-8"))
        listed = {theme["name"]: theme["path"] for theme in manifest["themes"]}
        self.assertEqual(listed, {f"murad-{name}": f"themes/{name}.toml" for name in THEME_NAMES})
        self.assertEqual(set(THEMES), THEME_NAMES)

    def test_code_is_readable(self):
        for name, theme in THEMES.items():
            for token, color in theme["syntax"].items():
                for background in ("base", "surface0"):
                    # Dim tokens may soften on a selection; the rest must not.
                    if background == "surface0" and token in ("comment", "punctuation"):
                        continue
                    with self.subTest(theme=name, token=token, on=background):
                        ratio = contrast(color, theme["colors"][background])
                        self.assertGreaterEqual(ratio, MIN_TEXT_CONTRAST)

    def test_ui_text_is_readable(self):
        for name, theme in THEMES.items():
            colors = theme["colors"]
            texts = {role: colors[role] for role in READABLE_ROLES + TERMINAL_ACCENTS}
            texts |= {key: color for key, color in theme["ui"].items() if key != "bg_sunken"}
            for key, color in texts.items():
                with self.subTest(theme=name, color=key):
                    self.assertGreaterEqual(contrast(color, colors["mantle"]), MIN_TEXT_CONTRAST)
            with self.subTest(theme=name, color="overlay0"):
                ratio = contrast(colors["overlay0"], colors["base"])
                self.assertGreaterEqual(ratio, MIN_PLACEHOLDER_CONTRAST)

    def test_code_colors_are_distinct(self):
        for name, theme in THEMES.items():
            self.assert_distinct(name, {key: theme["syntax"][key] for key in CODE_ACCENTS})

    def test_terminal_colors_are_distinct(self):
        for name, theme in THEMES.items():
            self.assert_distinct(name, {key: theme["colors"][key] for key in TERMINAL_ACCENTS})

    def test_status_colors_are_distinct(self):
        for name, theme in THEMES.items():
            colors, ui = theme["colors"], theme["ui"]
            self.assert_distinct(name, {
                "success": ui.get("success", colors["green"]),
                "warning": ui.get("warning", colors["yellow"]),
                "danger": ui.get("danger", colors["red"]),
                "merged": ui.get("merged", colors["mauve"]),
            })

    def test_fills_are_visible_but_quiet(self):
        lowest, highest = FILL_CONTRAST_RANGE
        for name, theme in THEMES.items():
            colors = theme["colors"]
            with self.subTest(theme=name):
                ratio = contrast(colors["surface0"], colors["base"])
                self.assertGreaterEqual(ratio, lowest)
                self.assertLessEqual(ratio, highest)
                self.assertGreater(contrast(colors["surface1"], colors["base"]), ratio)

    def test_oronno_has_a_black_frame_and_a_dark_editor(self):
        colors = THEMES["oronno"]["colors"]
        self.assertEqual(colors["mantle"], "#000000")
        # The editor is dark, but visibly lighter than the black around it.
        editor_lift = contrast(colors["base"], colors["mantle"])
        self.assertGreaterEqual(editor_lift, 1.12)
        self.assertLessEqual(editor_lift, 1.2)
        # The title bar and window frame are black too.
        self.assertEqual(colors["crust"], "#000000")
        self.assertEqual(THEMES["oronno"]["ui"]["bg_sunken"], "#000000")

    def test_oronno_code_is_colorful(self):
        syntax = THEMES["oronno"]["syntax"]
        accents = {key: syntax.get(key, syntax["text"]) for key in CODE_ACCENTS + ("parameter",)}
        for key, color in accents.items():
            with self.subTest(token=key):
                _, green_red, blue_yellow = oklab(color)
                self.assertGreaterEqual(math.hypot(green_red, blue_yellow), MIN_COLORFUL_CHROMA)
        # Parameters share the tags' red, as in One Dark.
        del accents["tag"]
        self.assert_distinct("oronno", accents)

    def test_oronno_grays_have_no_tint(self):
        colors = THEMES["oronno"]["colors"]
        for role in GRAY_ROLES:
            with self.subTest(role=role):
                red, green, blue = linear_rgb(colors[role])
                self.assertTrue(red == green == blue, colors[role])


if __name__ == "__main__":
    unittest.main()
