"""Phase 3 自動テスト: Unityプロジェクトへの受け渡し（コピー導線・ライセンスメモ・履歴）."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path

from backend.backup_manager import BackupManager
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.license_manager import save_licenses_bulk
from backend.unity_handoff import (
    inspect_unity_projects,
    list_asset_unity_files,
    send_asset_file_to_unity,
    to_windows_path,
)


SAMPLE1_DIR = (
    Path(__file__).resolve().parents[2]
    / "KonoAsset-Plus"
    / "src-backend"
    / "test"
    / "example_root_dir"
    / "sample1"
)
if not SAMPLE1_DIR.is_dir():
    raise FileNotFoundError(f"sample1 directory not found: {SAMPLE1_DIR}")


class Phase3Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="konoasset_ext_p3_"))
        self.kono_dir = self.tmp / "kono_data"
        self.plugin_dir = self.tmp / "plugin_data"
        self.unity_proj = self.tmp / "MyVRChatAvatar"
        shutil.copytree(SAMPLE1_DIR, self.kono_dir)

        # Unityプロジェクト構造を再現
        (self.unity_proj / "Assets").mkdir(parents=True)
        (self.unity_proj / "ProjectSettings").mkdir(parents=True)

        # 対象アセットに .unitypackage を追加しておく
        self.asset_id = "2bde4d66-1843-4250-b929-157f947f5751"
        pkg = self.kono_dir / "data" / self.asset_id / "Outfit_v1.2.unitypackage"
        pkg.write_bytes(b"fake-unitypackage-binary-data")

        self.backup_mgr = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup_mgr)
        self.db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_inspect_unity_projects_and_windows_path(self) -> None:
        checked = inspect_unity_projects(
            [
                {"name": "ValidProj", "path": str(self.unity_proj)},
                {"name": "MissingProj", "path": str(self.tmp / "does_not_exist")},
            ]
        )
        self.assertTrue(checked[0]["exists"])
        self.assertTrue(checked[0]["isValidUnityProject"])
        self.assertFalse(checked[1]["exists"])
        self.assertFalse(checked[1]["isValidUnityProject"])

        win = to_windows_path(Path("/mnt/c/Users/test/Project"))
        self.assertTrue(win.startswith("C:\\") or win.startswith("c:\\"))

    def test_list_and_copy_to_unity_inbox_with_license_memo(self) -> None:
        # ライセンス条件を先に記録しておく
        save_licenses_bulk(
            db=self.db,
            store=self.store,
            asset_ids=[self.asset_id],
            license_payload={
                "allow_modify": "ok",
                "allow_redistribute": "ng",
                "allow_commercial": "ng",
                "require_credit": "required",
                "notes": "クレジット表記必須",
            },
            sync_to_konoasset_tags=False,
            allow_if_running=True,
        )

        listing = list_asset_unity_files(self.store, self.db, self.asset_id)
        self.assertEqual(listing["files"][0]["fileName"], "Outfit_v1.2.unitypackage")
        self.assertTrue(listing["files"][0]["isUnityPackage"])
        self.assertEqual(listing["license"]["require_credit"], "required")

        # Unityプロジェクトへコピー受け渡し
        res = send_asset_file_to_unity(
            store=self.store,
            db=self.db,
            asset_id=self.asset_id,
            rel_path="Outfit_v1.2.unitypackage",
            mode="copy_to_inbox",
            project_name="MyVRChatAvatar",
            project_path=str(self.unity_proj),
            write_license_memo=True,
        )
        self.assertTrue(res["ok"])
        dest_file = Path(res["destPath"])
        self.assertTrue(dest_file.exists())
        self.assertEqual(dest_file.read_bytes(), b"fake-unitypackage-binary-data")

        memo_file = Path(res["licenseMemoPath"])
        self.assertTrue(memo_file.exists())
        memo_text = memo_file.read_text(encoding="utf-8")
        self.assertIn("クレジット表記必須", memo_text)
        self.assertIn("Credit       : required", memo_text)

        # 履歴に記録されていること
        logs = self.db.list_unity_handoff_logs()
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0]["file_name"], "Outfit_v1.2.unitypackage")
        self.assertEqual(logs[0]["project_name"], "MyVRChatAvatar")


if __name__ == "__main__":
    unittest.main()
