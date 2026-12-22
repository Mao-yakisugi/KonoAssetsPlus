import os
import subprocess
from unittest import TestCase
from unittest.mock import patch

from backend.konoasset_store import is_konoasset_running


SYSTEM = b'"System","4","Services","0","120 K"\r\n'


def row(name):
    return b'"' + name + b'","123","Console","1","1,024 K"\r\n'


@patch("backend.konoasset_store.subprocess.run")
class TestProcessCheck(TestCase):
    def test_candidates(self, run):
        for name in (b"KonoAsset", b"KonoAsset+Plus", b"KonoAssets+Plus",
                     b"KonoAssets-Plus", b"KonoAsset-Plus"):
            run.reset_mock()
            run.return_value = subprocess.CompletedProcess([], 0, SYSTEM + row(name + b".EXE"), b"")
            self.assertIs(is_konoasset_running(), True)
            run.assert_called_once_with(
                ["tasklist.exe", "/FO", "CSV", "/NH"], capture_output=True,
                timeout=3, check=False,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )

    def test_exact_and_fresh(self, run):
        other = SYSTEM + row(b"old-konoasset.exe") + row(b"konoasset.exe.bak")
        for encoding in ("cp932", "utf8"):
            other += row("\u753b\u50cf,KonoAsset.exe".encode(encoding))
        run.side_effect = [
            subprocess.CompletedProcess([], 0, other, b""),
            subprocess.CompletedProcess([], 0, other + row(b"KonoAsset.exe"), b""),
        ]
        self.assertIs(is_konoasset_running(), False)
        self.assertIs(is_konoasset_running(), True)
        self.assertEqual(run.call_count, 2)

    def test_unknown(self, run):
        for output in (b"", b"ERROR\r\n", SYSTEM[:-2], SYSTEM + b'"partial"\n',
                       row(b"other.exe"), SYSTEM + row(b"bad").replace(b"123", b"x")):
            run.return_value = subprocess.CompletedProcess([], 0, output, b"")
            self.assertIsNone(is_konoasset_running())
        run.side_effect = [
            subprocess.CompletedProcess([], 1, SYSTEM, b""),
            subprocess.CompletedProcess([], 0, SYSTEM, b"warning"),
            subprocess.TimeoutExpired("tasklist.exe", 3), FileNotFoundError(),
        ]
        for _ in range(4):
            self.assertIsNone(is_konoasset_running())
