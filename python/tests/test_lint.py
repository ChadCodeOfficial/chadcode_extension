"""The plugin program and its tests lint clean (Ruff, ../ruff.toml: its
defaults with a Python 3.8 target). Skipped when Ruff isn't installed."""

import os
import sys
import unittest

from helpers import PLUGIN_DIR

BIN = os.path.join(PLUGIN_DIR, "bin")
if BIN not in sys.path:
    sys.path.insert(0, BIN)
from chad_plugin.testing import lint_errors


class Lint(unittest.TestCase):
    def test_ruff_clean(self):
        result = lint_errors(PLUGIN_DIR)
        if result is None:
            self.skipTest("ruff not found")
        code, out = result
        self.assertEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
