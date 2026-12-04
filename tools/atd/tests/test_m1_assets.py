import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]

AGENTS = [
    "requirement-analyzer",
    "experience-retriever",
    "test-strategist",
    "test-modeler",
    "test-point-designer",
    "module-case-designer",
    "risk-explorer",
    "independent-reviewer",
    "document-assembler",
]

SKILLS = [
    "requirement-analysis",
    "experience-retrieval",
    "test-strategy",
    "test-modeling",
    "test-point-design",
    "test-case-standard",
    "coverage-analysis",
    "review-rubric",
    "risk-analysis",
]

METHODS = [
    "boundary-value",
    "equivalence-partitioning",
    "decision-table",
    "state-transition",
    "scenario",
    "exception",
]


class M1AssetsTest(unittest.TestCase):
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

    def test_registry_has_active_m1_skills(self):
        registry = yaml.safe_load(
            (ROOT / "skills/registry.yaml").read_text(encoding="utf-8")
        )
        active = {
            skill["id"]
            for skill in registry["skills"]
            if skill.get("status") == "active"
        }
        self.assertTrue(set(SKILLS).issubset(active))

    def test_method_documents_exist(self):
        for method in METHODS:
            path = ROOT / f"methods/functional/{method}/METHOD.md"
            self.assertTrue(path.exists(), path)
            self.assertGreater(len(path.read_text(encoding="utf-8")), 80)

    def test_m1_rules_exist(self):
        for rule_id in ("QA-CASE-001", "QA-COV-001"):
            path = ROOT / f"rules/global/{rule_id}.yaml"
            rule = yaml.safe_load(path.read_text(encoding="utf-8"))
            self.assertEqual(rule["id"], rule_id)

    def test_methods_are_separate_from_skills(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/module-case-designer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = data["agent"]
        self.assertIn("boundary-value", agent["methods"]["required"])
        self.assertNotIn("boundary-value", agent["skills"]["required"])

    def test_build_renders_all_agents(self):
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
                path.name for path in (out / "claude-code" / "agents").glob("*.md")
            }
            self.assertTrue(
                {f"{agent}.md" for agent in AGENTS}.issubset(rendered)
            )


if __name__ == "__main__":
    unittest.main()
