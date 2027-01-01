"""The plugin program and its tests type-check clean (basedpyright,
standard mode, ../pyrightconfig.json). Skipped when basedpyright isn't
installed."""

import os
import sys
import unittest

from helpers import PLUGIN_DIR

BIN = os.path.join(PLUGIN_DIR, "bin")
if BIN not in sys.path:
    sys.path.insert(0, BIN)
from chad_plugin.testing import type_errors


class Types(unittest.TestCase):
    def test_basedpyright_clean(self):
        result = type_errors(PLUGIN_DIR)
        if result is None:
            self.skipTest("basedpyright not found")
        summary, out = result
        self.assertTrue(summary.startswith("0 errors"), out)


if __name__ == "__main__":
    unittest.main()
