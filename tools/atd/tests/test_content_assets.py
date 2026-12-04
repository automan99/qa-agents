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

    def test_test_point_profile_requires_obligation_skill(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/test-point-designer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = data["agent"]
        self.assertIn("coverage-obligation-derivation", agent["skills"]["required"])
        self.assertIn("test-design-checklist", agent["skills"]["required"])
        self.assertIn("coverage_obligation_ir", agent["context"]["include"])

    def test_module_case_profile_requires_quality_review(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/module-case-designer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = data["agent"]
        self.assertIn("test-case-quality-review", agent["skills"]["required"])
        self.assertIn("test-design-checklist", agent["skills"]["required"])
        self.assertIn("coverage_obligation_ir", agent["context"]["include"])
        self.assertIn("coverage_disposition_ir", agent["context"]["include"])

    def test_reviewer_profile_uses_sanitized_review_input(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/independent-reviewer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        agent = data["agent"]
        self.assertIn("omission-hunt", agent["skills"]["required"])
        self.assertIn("test-case-quality-review", agent["skills"]["required"])
        include = agent["context"]["include"]
        self.assertTrue(
            any(str(item).startswith("review-input") for item in include),
            include,
        )
        forbidden = {
            "test_point_ir",
            "test_case_ir",
            "coverage_obligation_ir",
            "coverage_disposition_ir",
            "coverage_waiver",
        }
        self.assertFalse(forbidden & set(include), include)


if __name__ == "__main__":
    unittest.main()
