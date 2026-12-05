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


    def test_risk_explorer_profile_includes_coverage_ledger(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/risk-explorer.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        include = data["agent"]["context"]["include"]
        self.assertIn("coverage_obligation_ir", include)

    def test_document_assembler_uses_real_coverage_keys(self):
        data = yaml.safe_load(
            (ROOT / "runtime/profiles/document-assembler.agent.yaml").read_text(
                encoding="utf-8"
            )
        )
        include = set(data["agent"]["context"]["include"])
        self.assertIn("coverage_obligation_ir", include)
        self.assertIn("coverage_disposition_ir", include)
        self.assertIn("coverage_waiver", include)
        self.assertIn("review_obligations", include)
        self.assertNotIn("coverage_data", include)

    def test_test_point_designer_names_disposition_output(self):
        prompt = (
            ROOT / "runtime/prompts/test-point-designer.md"
        ).read_text(encoding="utf-8")
        skill = (
            ROOT / "skills/test-point-design/SKILL.md"
        ).read_text(encoding="utf-8")
        for text in (prompt, skill):
            self.assertIn("coverage-disposition-ir.json", text)


    def test_strategy_skill_uses_catalog_method_ids(self):
        catalog = json.loads(
            (ROOT / "methods/catalog.json").read_text(encoding="utf-8")
        )
        method_ids = {item["id"] for item in catalog["methods"]}
        text = (ROOT / "skills/test-strategy/SKILL.md").read_text(
            encoding="utf-8"
        )
        for shorthand in (
            "permission-matrix", "interface-testing", "exception-handling",
            "collection-coverage", "requirement-coverage",
            "acceptance-criteria-coverage", "threat-scenario",
        ):
            self.assertNotIn(shorthand, text)
        in_table = False
        checked = 0
        for line in text.splitlines():
            if line.startswith("| family |"):
                in_table = True
                continue
            if in_table and line.startswith("|---"):
                continue
            if in_table and not line.startswith("|"):
                break
            if in_table:
                cells = [cell.strip() for cell in line.strip("|").split("|")]
                if len(cells) < 2:
                    continue
                for method in cells[1].split("、"):
                    method = method.strip()
                    if not method:
                        continue
                    self.assertIn(method, method_ids, msg=method)
                    checked += 1
        self.assertGreater(checked, 0)


    def test_console_command_and_card_wiring(self):
        design = (ROOT / "packaging/claude-code/commands/design.md").read_text(
            encoding="utf-8"
        )
        change = (ROOT / "packaging/claude-code/commands/change.md").read_text(
            encoding="utf-8"
        )
        console = (
            ROOT / "packaging/claude-code/commands/console.md"
        ).read_text(encoding="utf-8")
        self.assertIn("run-card", design)
        self.assertIn("run-card", change)
        self.assertIn("console/main.js", console)
        self.assertIn("console.json", console)
        self.assertIn("umask 077", console)
        self.assertIn("rm -f .atd/console.json", console)
        self.assertIn("kill -0", console)
        self.assertIn("--web-root", console)


if __name__ == "__main__":
    unittest.main()
