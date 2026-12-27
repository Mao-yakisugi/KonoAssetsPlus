import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from unittest import TestCase, skipUnless


@skipUnless(os.name == "nt", "Windows launcher")
class LauncherTest(TestCase):
    def test_missing_exe_fails_closed_without_running_dev_script(self):
        launcher = Path(__file__).resolve().parents[2] / "Start_KonoAsset_Plus.bat"
        source = launcher.read_text(encoding="utf-8")
        self.assertNotIn("Start_KonoAsset_Dev.bat", source)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copyfile(launcher, root / launcher.name)
            (root / "Start_KonoAsset_Dev.bat").write_text(
                "@echo off\necho DEV_FALLBACK_EXECUTED\nexit /b 0\n",
                encoding="ascii",
            )
            result = subprocess.run(
                f"cmd.exe /d /c {launcher.name}",
                cwd=root,
                capture_output=True,
                timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn(b"DEV_FALLBACK_EXECUTED", result.stdout)
            self.assertIn(b"KonoAsset+Plus.exe not found", result.stdout)

    def test_only_no_ext_is_consumed_and_arguments_are_never_forwarded(self):
        launcher = Path(__file__).resolve().parents[2] / "Start_KonoAsset_Plus.bat"
        source = launcher.read_text(encoding="utf-8")
        self.assertIn('start "" ".\\KonoAsset+Plus.exe"', source)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Launch probe replaces only the final GUI start line while exercising the exact arg parser.
            (root / "KonoAsset+Plus.exe").write_bytes(b"")
            (root / "probe.bat").write_text(
                '@echo off\nif defined KAP_NO_EXT echo no-ext\nif not "%~1"=="" exit /b 2\nexit /b 0\n',
                encoding="ascii",
            )
            (root / launcher.name).write_text(
                source.replace('start "" ".\\KonoAsset+Plus.exe"', 'call ".\\probe.bat"'),
                encoding="utf-8",
            )
            env = os.environ.copy()
            env.pop("KAP_NO_EXT", None)
            for invoker in (launcher.name, launcher.stem):
                for args, disabled in [("", False), ("--no-ext", True), ('"--NO-EXT"', True),
                                       ('"path with spaces & symbols"', False), ("--unknown", False)]:
                    with self.subTest(invoker=invoker, args=args):
                        result = subprocess.run(
                            f'cmd.exe /d /c {invoker} {args}', cwd=root, env=env,
                            capture_output=True, check=True, timeout=15,
                        )
                        self.assertEqual(b"no-ext" in result.stdout, disabled)
