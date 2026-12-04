import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]


class M3AssetsTest(unittest.TestCase):
    def test_experience_miner_profile_and_prompt(self):
        profile = yaml.safe_load(
            (ROOT / "runtime/profiles/experience-miner.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = profile["agent"]
        self.assertEqual(agent["id"], "experience-miner")
        self.assertIn("skills", agent)
        prompt = ROOT / "runtime/prompts/experience-miner.md"
        self.assertTrue(prompt.exists())
        self.assertIn("candidate", prompt.read_text(encoding="utf-8").lower())

    def test_experience_mining_skill_registered(self):
        registry = yaml.safe_load(
            (ROOT / "skills/registry.yaml").read_text(encoding="utf-8")
        )
        ids = {
            skill["id"]
            for skill in registry["skills"]
            if skill.get("status") == "active"
        }
        self.assertIn("experience-mining", ids)

    def test_build_renders_fifteen_agents(self):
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
            self.assertIn("experience-miner", rendered)
            self.assertGreaterEqual(len(rendered), 15)


if __name__ == "__main__":
    unittest.main()
