import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class BuildTest(unittest.TestCase):
    def test_build_generates_claude_code_plugin(self):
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
            plugin = out / "claude-code" / ".claude-plugin" / "plugin.json"
            self.assertTrue(plugin.exists())
            manifest = json.loads(plugin.read_text(encoding="utf-8"))
            self.assertEqual(manifest["name"], "atd-test-design")
            self.assertTrue(
                (
                    out / "claude-code" / "agents" / "requirement-analyzer.md"
                ).exists()
            )
            self.assertTrue(
                (out / "claude-code" / "commands" / "design.md").exists()
            )
            self.assertTrue(
                (out / "claude-code" / "commands" / "console.md").exists()
            )
            self.assertTrue(
                (out / "claude-code" / "console" / "main.js").exists()
            )
            self.assertTrue(
                (
                    out
                    / "claude-code"
                    / "console"
                    / "web"
                    / "dist"
                    / "index.html"
                ).exists()
            )
            hooks = out / "claude-code" / "hooks" / "hooks.json"
            self.assertTrue(hooks.exists())
            payload = json.loads(hooks.read_text(encoding="utf-8"))
            self.assertIn("PreToolUse", payload["hooks"])

    def test_agent_tool_allowlists(self):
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
            reviewer = (
                out / "claude-code" / "agents" / "independent-reviewer.md"
            ).read_text(encoding="utf-8")
            self.assertIn("tools: Read, Write\n", reviewer)
            retriever = (
                out / "claude-code" / "agents" / "experience-retriever.md"
            ).read_text(encoding="utf-8")
            self.assertIn("Grep", retriever)
            self.assertIn("Glob", retriever)

    def test_build_includes_coverage_catalog(self):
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
            self.assertTrue(
                (out / "claude-code" / "coverage" / "catalog.yaml").exists()
            )

    def test_build_all_creates_dsh_skeleton(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "build.py"),
                    "--target",
                    "all",
                    "--out",
                    str(out),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertTrue((out / "dsh" / "README.md").exists())
            self.assertTrue((out / "dsh" / "OPEN-QUESTIONS.md").exists())
            self.assertTrue((out / "dsh" / "package.json").exists())
            self.assertTrue((out / "dsh" / "index.js").exists())
            self.assertTrue((out / "dsh" / "cordis.patch.yml").exists())
            self.assertTrue((out / "dsh" / "lib" / "hooks.js").exists())
            self.assertTrue((out / "dsh" / "console" / "main.js").exists())
            self.assertTrue(
                (out / "dsh" / "console" / "web" / "dist" / "index.html").exists()
            )
            package = json.loads(
                (out / "dsh" / "package.json").read_text(encoding="utf-8")
            )
            self.assertIn("console", package["files"])


if __name__ == "__main__":
    unittest.main()
