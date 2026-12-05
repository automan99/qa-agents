import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run
from tools.atd.versions import load_versions

ROOT = Path(__file__).resolve().parents[3]


class VersionsTest(unittest.TestCase):
    def test_load_versions(self):
        versions = load_versions()
        self.assertIn("core_schema_version", versions)
        self.assertIn("adapter_claude_code", versions)

    def test_run_manifest_uses_locked_versions(self):
        versions = load_versions()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("x", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            run = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(run["schema_version"], versions["core_schema_version"])
            self.assertEqual(
                run["tool_contract_version"], versions["tool_contract_version"]
            )

    def test_tool_contract_matches_lock(self):
        versions = load_versions()
        contract = json.loads(
            (ROOT / "tools/atd/tool_contract.json").read_text(encoding="utf-8")
        )
        self.assertEqual(
            contract["contract_version"], versions["tool_contract_version"]
        )

    def test_plugin_version_matches_lock(self):
        versions = load_versions()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "build.py"),
                    "--target",
                    "claude-code",
                    "--out",
                    str(out),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            manifest = json.loads(
                (
                    out / "claude-code" / ".claude-plugin" / "plugin.json"
                ).read_text(encoding="utf-8")
            )
            self.assertEqual(manifest["version"], versions["adapter_claude_code"])


    def test_progress_tools_in_contract(self):
        contract = json.loads(
            (ROOT / "tools/atd/tool_contract.json").read_text(encoding="utf-8")
        )
        names = {tool["name"] for tool in contract["tools"]}
        self.assertTrue(
            {
                "atd.emit_event",
                "atd.update_module",
                "atd.run_status",
                "atd.run_card",
            }
            <= names
        )
        self.assertEqual(contract["contract_version"], "1.9")
        update_phase = next(
            tool for tool in contract["tools"] if tool["name"] == "atd.update_phase"
        )
        self.assertIn("agent?", update_phase["inputs"])


if __name__ == "__main__":
    unittest.main()
