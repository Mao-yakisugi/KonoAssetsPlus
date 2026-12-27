import json
import re
from pathlib import Path
from unittest import TestCase


class WorkflowSecurityTest(TestCase):
    def test_actions_pinned_and_checkout_credentials_disabled(self):
        workflows = Path(__file__).resolve().parents[2] / ".github/workflows"
        for name in ("release.yml", "test-backend.yml"):
            with self.subTest(workflow=name):
                lines = (workflows / name).read_text(encoding="utf-8").splitlines()
                actions = [(i, line) for i, line in enumerate(lines)
                           if re.match(r"^\s*(?:-\s+)?uses:", line)]
                self.assertTrue(any("actions/checkout@" in line for _, line in actions))
                for i, line in actions:
                    self.assertRegex(line, r"uses: [\w.-]+/[\w.-]+@[a-f0-9]{40} # (?:v\d+\.\d+\.\d+|stable)$")
                    if "actions/checkout@" in line:
                        self.assertEqual(lines[i + 1].strip(), "with:")
                        self.assertEqual(lines[i + 2].strip(), "persist-credentials: false")

    def test_node_runtime_matches_ci(self):
        root = Path(__file__).resolve().parents[2]
        package = json.loads((root / "KonoAsset-Plus/package.json").read_text(encoding="utf-8"))
        runtime = package["devEngines"]["runtime"]
        self.assertEqual(runtime["name"], "node")
        self.assertEqual(runtime["onFail"], "error")
        self.assertEqual(runtime["version"], ">=26.0.0 <27")
        pinned = None
        for name in ("release.yml", "test-backend.yml"):
            with self.subTest(workflow=name):
                source = (root / ".github/workflows" / name).read_text(encoding="utf-8")
                versions = re.findall(r"""node-version:\s*['"]([^'"]+)['"]""", source)
                count = source.count("actions/setup-node@")
                self.assertGreater(count, 0)
                self.assertEqual(len(versions), count)
                for version in versions:
                    self.assertRegex(version, r"^26\.\d+\.\d+$")
                    pinned = pinned or version
                    self.assertEqual(version, pinned)

    def test_packaged_bridge_is_checked_after_sync(self):
        workflow = Path(__file__).resolve().parents[2] / ".github/workflows/test-backend.yml"
        source = workflow.read_text(encoding="utf-8").split("  desktop-windows:", 1)[1]
        job = source.split("  rust-crates:", 1)[0]
        tests = job.index('node --test --test-concurrency=1 "tests/*.cjs"')
        self.assertLess(job.index("sync_bridge.ps1"), job.index("pnpm run verify:bridge-sync"))
        self.assertLess(job.index("pnpm run verify:bridge-sync"), tests)
        self.assertLess(job.index("pnpm build"), tests)
        self.assertTrue((workflow.parents[2] / "KonoAsset-Ext/tests/verify_bridge_security.cjs").is_file())

    def test_release_workflow_stages_draft_with_addon_zip_and_checksums(self):
        root = Path(__file__).resolve().parents[2]
        release_yml = (root / ".github/workflows/release.yml").read_text(encoding="utf-8")
        self.assertIn("./KonoAsset-Plus/scripts/package-release-assets.ps1", release_yml)
        self.assertIn("draft: true", release_yml)
        self.assertIn("body_path: ${{ steps.release_notes.outputs.body_path }}", release_yml)
        self.assertIn("publish-updater-manifests:", release_yml)
        self.assertIn("github.event_name == 'release' && github.event.action == 'published'", release_yml)
        self.assertIn("github.event.release.tag_name != 'updater-manifests'", release_yml)
        self.assertTrue((root / "KonoAsset-Plus/scripts/package-release-assets.ps1").is_file())
