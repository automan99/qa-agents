import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.rules import (
    load_rule_layers,
    load_rule_scopes,
    resolve_rule_conflicts,
    select_rules_layered,
)

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def rule(rule_id, scope, rule_type="default", **overrides):
    data = {
        "id": rule_id,
        "name": rule_id,
        "scope": scope,
        "type": rule_type,
        "priority": 100,
        "instruction": ["do_it"],
        "validation": [],
        "enabled": True,
    }
    data.update(overrides)
    return data


class RuleLayeringTest(unittest.TestCase):
    def test_project_cannot_override_global_mandatory(self):
        effective, conflicts = resolve_rule_conflicts(
            [
                rule("QA-1", "global", "mandatory"),
                rule("QA-2", "project", overrides=["QA-1"]),
            ]
        )
        self.assertTrue(conflicts)
        self.assertEqual(
            sorted(item["id"] for item in effective), ["QA-1", "QA-2"]
        )

    def test_project_can_override_global_default(self):
        effective, conflicts = resolve_rule_conflicts(
            [
                rule("QA-1", "global", "default"),
                rule("QA-2", "project", overrides=["QA-1"]),
            ]
        )
        self.assertEqual(conflicts, [])
        self.assertEqual([item["id"] for item in effective], ["QA-2"])

    def test_higher_scope_wins_duplicate_id(self):
        effective, conflicts = resolve_rule_conflicts(
            [
                rule("QA-1", "global", "default"),
                rule("QA-1", "project", "default"),
            ]
        )
        self.assertEqual(conflicts, [])
        self.assertEqual(len(effective), 1)
        self.assertEqual(effective[0]["scope"], "project")

    def test_layered_selection(self):
        scopes = load_rule_scopes(ROOT / "rules")
        self.assertIn("global", scopes)
        selected, conflicts = select_rules_layered(
            [item for values in scopes.values() for item in values],
            ["global"],
        )
        self.assertEqual(conflicts, [])
        self.assertTrue(selected)

    def test_cli_reports_conflict(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "global").mkdir(parents=True)
            (root / "project").mkdir(parents=True)
            (root / "global" / "QA-1.yaml").write_text(
                yaml.safe_dump(rule("QA-1", "global", "mandatory")),
                encoding="utf-8",
            )
            (root / "project" / "QA-2.yaml").write_text(
                yaml.safe_dump(rule("QA-2", "project", overrides=["QA-1"])),
                encoding="utf-8",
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
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("QA-1", result.stderr)

    def test_cli_writes_structured_conflict_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "global").mkdir(parents=True)
            (root / "project").mkdir(parents=True)
            (root / "global" / "QA-1.yaml").write_text(
                yaml.safe_dump(rule("QA-1", "global", "mandatory")),
                encoding="utf-8",
            )
            (root / "project" / "QA-2.yaml").write_text(
                yaml.safe_dump(rule("QA-2", "project", overrides=["QA-1"])),
                encoding="utf-8",
            )
            report = Path(tmp) / "conflicts.json"
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "select-rules",
                    "--rules-root",
                    str(root),
                    "--scope",
                    "global",
                    "--report",
                    str(report),
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            data = json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual(data["status"], "fail")
            self.assertTrue(
                any("QA-1" in conflict for conflict in data["conflicts"])
            )

    def test_scope_directory_mismatch_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "project").mkdir(parents=True)
            (root / "project" / "QA-1.yaml").write_text(
                yaml.safe_dump(rule("QA-1", "global", "default")),
                encoding="utf-8",
            )
            rules, errors = load_rule_layers(root)
            self.assertEqual(len(rules), 1)
            self.assertTrue(
                any("scope" in error and "QA-1" in error for error in errors)
            )

    def test_malformed_rule_file_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "global").mkdir(parents=True)
            (root / "global" / "bad.yaml").write_text(
                "id: [unclosed", encoding="utf-8"
            )
            rules, errors = load_rule_layers(root)
            self.assertEqual(rules, [])
            self.assertTrue(
                any("bad.yaml" in error for error in errors), errors
            )

    def test_rule_without_id_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "global").mkdir(parents=True)
            (root / "global" / "empty.yaml").write_text(
                yaml.safe_dump({"name": "no id"}), encoding="utf-8"
            )
            rules, errors = load_rule_layers(root)
            self.assertEqual(rules, [])
            self.assertTrue(
                any("empty.yaml" in error for error in errors), errors
            )

    def test_flat_malformed_rule_file_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "flat"
            root.mkdir()
            (root / "bad.yaml").write_text("id: [unclosed", encoding="utf-8")
            rules, errors = load_rule_layers(root)
            self.assertEqual(rules, [])
            self.assertTrue(any("bad.yaml" in error for error in errors), errors)

    def test_dangling_override_is_reported(self):
        effective, conflicts = resolve_rule_conflicts(
            [rule("QA-2", "project", overrides=["QA-9"])]
        )
        self.assertEqual([item["id"] for item in effective], ["QA-2"])
        self.assertTrue(any("QA-9" in conflict for conflict in conflicts))

    def test_layered_cli_selects_all_four_scopes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            for scope in ("global", "domain", "project", "user"):
                (root / scope).mkdir(parents=True)
                (root / scope / f"{scope.upper()}-1.yaml").write_text(
                    yaml.safe_dump(rule(f"{scope.upper()}-1", scope)),
                    encoding="utf-8",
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
                    "--scope",
                    "domain",
                    "--scope",
                    "project",
                    "--scope",
                    "user",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            selected = json.loads(result.stdout)
            self.assertEqual(
                sorted(item["id"] for item in selected),
                ["DOMAIN-1", "GLOBAL-1", "PROJECT-1", "USER-1"],
            )

    def test_layered_cli_rejects_scope_directory_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "rules"
            (root / "project").mkdir(parents=True)
            (root / "project" / "QA-1.yaml").write_text(
                yaml.safe_dump(rule("QA-1", "global")),
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "select-rules",
                    "--rules-root",
                    str(root),
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("scope", result.stderr)


if __name__ == "__main__":
    unittest.main()
