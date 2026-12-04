import json
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]


class ContentAssetsTest(unittest.TestCase):
    def test_profile_has_required_fields(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/requirement-analyzer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = data["agent"]
        for key in ("id", "role", "runtime", "skills", "rules", "context", "output", "limits"):
            self.assertIn(key, agent)
        self.assertEqual(agent["id"], "requirement-analyzer")

    def test_dag_has_phases_and_loop(self):
        dag = yaml.safe_load(
            (ROOT / "orchestration/dag/first-design.yaml").read_text(encoding="utf-8")
        )
        self.assertEqual(dag["nodes"][0]["id"], "A1")
        self.assertEqual(dag["repair_loop"]["max_rounds"], 2)

    def test_capability_registries_are_valid_json(self):
        for name in ("claude-code", "dsh"):
            json.loads(
                (ROOT / f"runtime/capabilities/{name}.json").read_text(encoding="utf-8")
            )

    def test_skill_has_frontmatter(self):
        text = (ROOT / "skills/requirement-analysis/SKILL.md").read_text(
            encoding="utf-8"
        )
        self.assertTrue(text.startswith("---"))
        self.assertIn("name: requirement-analysis", text)

    def test_rule_parses(self):
        rule = yaml.safe_load(
            (ROOT / "rules/global/QA-TRACE-001.yaml").read_text(encoding="utf-8")
        )
        self.assertEqual(rule["id"], "QA-TRACE-001")
        self.assertEqual(rule["type"], "mandatory")


if __name__ == "__main__":
    unittest.main()
