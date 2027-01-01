"""bin/chad_plugin is an unedited copy of chad-code's Python plugin SDK
(re-copy with chad-code's scripts/vendor-python-sdk.sh)."""

import os
import sys
import unittest

BIN = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bin")
sys.path.insert(0, BIN)
from chad_plugin.testing import vendored_copy_matches


class VendoredSdk(unittest.TestCase):
    def test_copy_equals_the_sdk(self):
        same, differ = vendored_copy_matches(os.path.join(BIN, "chad_plugin"))
        if same is None:
            self.skipTest("chad-code's sdk/plugin-python isn't next to this repository")
        self.assertTrue(same, f"bin/chad_plugin differs from the SDK in {differ}: run scripts/vendor-python-sdk.sh")


if __name__ == "__main__":
    unittest.main()
