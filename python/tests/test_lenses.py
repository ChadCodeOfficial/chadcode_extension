"""Code lenses: Run | Debug above the main guard."""

import time
import unittest

from helpers import load_plugin

P = load_plugin()


class CodeLenses(unittest.TestCase):
    def setUp(self):
        P.state["settings"] = {}

    def lenses(self, text, **settings):
        P.state["settings"] = settings
        return P.code_lenses({"path": "/x.py", "text": text})

    def commands(self, text, **settings):
        return [(l["line"], l["command"]) for l in self.lenses(text, **settings)]

    def test_main_guard_variants(self):
        for guard in ('if __name__ == "__main__":', "if __name__ == '__main__':", "if __name__=='__main__':",
                      'if  __name__  ==  "__main__"  :', 'if __name__ == "__main__":  # run',
                      "if '__main__' == __name__:", 'if "__main__" == __name__ :',
                      'if __name__ == "__main__": main()'):
            with self.subTest(guard=guard):
                self.assertEqual(self.commands("import x\n" + guard + "\n    main()\n"),
                                 [(1, "python.run"), (1, "python.debug")])

    def test_not_main_guards(self):
        for guard in ('    if __name__ == "__main__":', 'if __name__ == "__main__\':', 'if __name__ == "main":',
                      '# if __name__ == "__main__":', 'iff __name__ == "__main__":',
                      'if __name__ == "__main__"', 'elif __name__ == "__main__":'):
            with self.subTest(guard=guard):
                self.assertEqual(self.commands(guard + "\n"), [])

    def test_no_cell_lenses(self):
        # `# %%` cells are the Jupyter plugin's.
        self.assertEqual(self.commands("x\n# %% a\ny\n#%%\nz\n"), [])

    def test_setting_off(self):
        text = '# %%\nx\nif __name__ == "__main__":\n    pass\n'
        self.assertEqual(self.commands(text), [(2, "python.run"), (2, "python.debug")])
        self.assertEqual(self.commands(text, main_lenses=False), [])

    def test_crlf(self):
        text = 'x\r\nif __name__ == "__main__":\r\n    pass\r\n'
        self.assertEqual(self.commands(text), [(1, "python.run"), (1, "python.debug")])

    def test_several_guards_and_unicode(self):
        text = 's = "日本 🐍"\nif __name__ == "__main__":\n    a()\nif __name__ == "__main__":\n    b()\n'
        self.assertEqual([l for l, _ in self.commands(text)], [1, 1, 3, 3])

    def test_no_text_reads_the_file_and_missing_file_gives_nothing(self):
        self.assertEqual(P.code_lenses({"path": "/definitely/not/here.py"}), [])
        self.assertEqual(P.code_lenses({}), [])

    def test_huge_file_is_fast(self):
        text = ("x = 1  # filler line with some text\n" * 200000) + 'if __name__ == "__main__":\n    pass\n'
        started = time.time()
        found = self.lenses(text)
        self.assertLess(time.time() - started, 2.0)
        self.assertEqual(len(found), 2)


if __name__ == "__main__":
    unittest.main()
