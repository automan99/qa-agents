import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]

AGENTS = [
    "document-diff-agent",
    "change-analyzer",
    "impact-analyzer",
    "incremental-designer",
    "regression-reviewer",
]

SKILLS = [
    "document-diff",
    "semantic-change-analysis",
    "impact-analysis",
    "incremental-generation",
    "regression-review",
]


class M2AssetsTest(unittest.TestCase):
    def test_profiles_and_prompts(self):
        for agent_id in AGENTS:
            with self.subTest(agent=agent_id):
                profile = yaml.safe_load(
                    (ROOT / f"runtime/profiles/{agent_id}.agent.yaml").read_text(
                        encoding="utf-8"
                    )
                )
                agent = profile["agent"]
                self.assertEqual(agent["id"], agent_id)
                for key in (
                    "id",
                    "role",
                    "runtime",
                    "skills",
                    "rules",
                    "context",
                    "output",
                    "limits",
                ):
                    self.assertIn(key, agent)
                prompt = ROOT / f"runtime/prompts/{agent_id}.md"
                self.assertTrue(prompt.exists())
                self.assertGreater(len(prompt.read_text(encoding="utf-8")), 100)

    def test_registry_has_m2_skills(self):
        registry = yaml.safe_load(
            (ROOT / "skills/registry.yaml").read_text(encoding="utf-8")
        )
        active = {
            skill["id"]
            for skill in registry["skills"]
            if skill.get("status") == "active"
        }
        self.assertTrue(set(SKILLS).issubset(active))

    def test_build_renders_change_agents(self):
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
            rendered = {
                path.stem for path in (out / "claude-code" / "agents").glob("*.md")
            }
            self.assertTrue(set(AGENTS).issubset(rendered))
            self.assertGreaterEqual(len(rendered), 14)


if __name__ == "__main__":
    unittest.main()
