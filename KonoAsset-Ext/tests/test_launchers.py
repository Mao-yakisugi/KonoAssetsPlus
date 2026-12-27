import re
from pathlib import Path
from unittest import TestCase


class LauncherTests(TestCase):
    def test_only_the_bridge_opens_the_browser(self):
        root = Path(__file__).resolve().parents[1]
        for name in ("Start_Windows.bat", "Start_Windows_Test.bat", "Start_KonoAsset_Ext.bat"):
            with self.subTest(name=name):
                source = (root / name).read_text(encoding="utf-8")
                self.assertNotRegex(source, re.compile(r"WAIT_OPEN|OPEN_WHEN_READY|%([*1-9]|~[a-z]*[1-9])", re.I))
                if name == "Start_KonoAsset_Ext.bat":
                    self.assertIn('"%~dp0Start_Windows.bat"', source)
                else:
                    self.assertEqual(source.count("--open"), 1)
