import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.rules import (
    check_rule_compliance,
    load_rules,
    select_rules,
    validate_rules,
)

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def rule(rule_id: str, scope: str = "global", **overrides) -> dict:
    data = {
        "id": rule_id,
        "name": rule_id,
        "scope": scope,
        "type": "mandatory",
        "priority": 100,
        "instruction": ["do_it"],
        "validation": [],
        "enabled": True,
    }
    data.update(overrides)
    return data


class RulesTest(unittest.TestCase):
    def test_load_and_validate_repo_rules(self):
        rules = load_rules(ROOT / "rules")
        self.assertGreaterEqual(len(rules), 3)
        self.assertEqual(validate_rules(rules), [])

    def test_duplicate_rule_id_is_invalid(self):
        errors = validate_rules([rule("QA-1"), rule("QA-1")])
        self.assertTrue(any("重复" in error for error in errors))

    def test_select_rules_by_scope_and_enabled(self):
        rules = [
            rule("QA-GLOBAL", "global"),
            rule("QA-PROJECT", "project"),
            rule("QA-DISABLED", "global", enabled=False),
        ]
        selected = select_rules(rules, ["global"])
        self.assertEqual([item["id"] for item in selected], ["QA-GLOBAL"])

    def test_compliance_requirement_source_refs(self):
        errors = check_rule_compliance(
            rule("QA-TRACE", validation=["requirement_source_refs_non_empty"]),
            {
                "requirement_ir": {
                    "requirements": [{"id": "REQ-1", "source_refs": []}]
                }
            },
        )
        self.assertTrue(any("REQ-1" in error for error in errors))

    def test_compliance_case_expected_results(self):
        errors = check_rule_compliance(
            rule("QA-CASE", validation=["case_expected_results_non_empty"]),
            {
                "test_case_ir": {
                    "test_cases": [{"case_id": "TC-1", "expected_results": []}]
                }
            },
        )
        self.assertTrue(any("TC-1" in error for error in errors))

    def test_compliance_boundary_point(self):
        errors = check_rule_compliance(
            rule(
                "QA-COV",
                validation=["boundary_point_exists_for_boundary_requirement"],
            ),
            {
                "requirement_ir": {
                    "requirements": [
                        {"id": "REQ-1", "boundaries": [{"min": 1}]}
                    ]
                },
                "test_point_ir": {
                    "test_points": [
                        {
                            "id": "TP-1",
                            "requirement_ids": ["REQ-1"],
                            "category": "positive",
                        }
                    ]
                },
            },
        )
        self.assertTrue(any("REQ-1" in error for error in errors))

    def test_forbidden_terms_are_checked(self):
        forbidden = rule(
            "QA-FORBID",
            scope="project",
            type="forbidden",
            validation=["forbidden_terms_absent"],
            terms=["vector_only"],
            artifact_types=["strategy_ir"],
        )
        errors = check_rule_compliance(
            forbidden,
            {
                "strategy_ir": {
                    "methods": [{"name": "vector_only"}],
                }
            },
        )
        self.assertTrue(any("vector_only" in error for error in errors))

    def test_forbidden_terms_respect_artifact_types(self):
        forbidden = rule(
            "QA-FORBID",
            scope="project",
            type="forbidden",
            validation=["forbidden_terms_absent"],
            terms=["vector_only"],
            artifact_types=["strategy_ir"],
        )
        errors = check_rule_compliance(
            forbidden,
            {"requirement_ir": {"description": "vector_only"}},
        )
        self.assertEqual(errors, [])

    def test_invalid_priority_and_overrides_are_rejected(self):
        errors = validate_rules(
            [
                rule("QA-1", priority="high"),
                rule("QA-2", overrides="QA-1"),
            ]
        )
        self.assertTrue(any("priority" in error for error in errors))
        self.assertTrue(any("overrides" in error for error in errors))

    def test_select_rules_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "global").mkdir(parents=True)
            (root / "global" / "QA-1.yaml").write_text(
                yaml.safe_dump(rule("QA-1")), encoding="utf-8"
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "select-rules",
                    "--rules-root",
                    str(root),
                    "--scope",
                    "global",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            selected = json.loads(result.stdout)
            self.assertEqual([item["id"] for item in selected], ["QA-1"])


if __name__ == "__main__":
    unittest.main()
