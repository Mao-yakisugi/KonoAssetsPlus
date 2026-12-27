import json
from pathlib import Path
from unittest import TestCase


class BridgeLifecycleTest(TestCase):
    def test_nsis_bundle_layout(self):
        root = Path(__file__).resolve().parents[2]
        tauri = root / "KonoAsset-Plus/src-backend/tauri"
        config = json.loads((tauri / "tauri.conf.json").read_text(encoding="utf-8"))
        bundle = config["bundle"]
        for icon in bundle["icon"]:
            self.assertTrue((tauri / icon).is_file(), icon)
        self.assertIn("icons/icon.ico", bundle["icon"])
        resources = bundle["resources"]
        for folder in ("bundled_plugins", "extension"):
            self.assertEqual(resources[f"../../../KonoAsset-Ext/{folder}"], f"KonoAsset-Ext/{folder}")
        self.assertEqual(
            resources["../../../KonoAsset-Ext/KonoAsset-Bridge.exe"],
            "KonoAsset-Ext/KonoAsset-Bridge.exe",
        )
        self.assertNotIn("../../../KonoAsset-Ext/backend/*.py", resources)
        self.assertFalse(
            (root / "KonoAsset-Ext/backend").exists(),
            "Legacy Python backend directory must remain removed",
        )
        for file in ("extension/dashboard.html", "bundled_plugins/pack.json"):
            self.assertTrue((root / "KonoAsset-Ext" / file).is_file(), file)
