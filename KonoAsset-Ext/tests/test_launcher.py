import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from unittest import TestCase, skipUnless


@skipUnless(os.name == "nt", "Windows launcher")
class LauncherTest(TestCase):
    def test_only_no_ext_is_consumed_and_arguments_are_never_forwarded(self):
        launcher = Path(__file__).resolve().parents[2] / "Start_KonoAsset_Plus.bat"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copyfile(launcher, root / launcher.name)
            (root / "Start_KonoAsset_Dev.bat").write_text(
                '@echo off\nif defined KAP_NO_EXT echo no-ext\nif not "%~1"=="" exit /b 2\n',
                encoding="ascii",
            )
            env = os.environ.copy()
            env.pop("KAP_NO_EXT", None)
            for args, disabled in [("", False), ("--no-ext", True), ('"--NO-EXT"', True),
                                   ('"path with spaces & symbols"', False), ("--unknown", False)]:
                with self.subTest(args=args):
                    result = subprocess.run(
                        f'cmd.exe /d /c {launcher.name} {args}', cwd=root, env=env,
                        capture_output=True, check=True, timeout=15,
                    )
                    self.assertEqual(b"no-ext" in result.stdout, disabled)
