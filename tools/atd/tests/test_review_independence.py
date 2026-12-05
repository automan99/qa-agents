"""评审员独立性净化、义务合并与规范意图哈希测试。"""
import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.coverage import (
    compute_intent_hash,
    merge_reviewer_obligations,
    sanitize_review_input,
)
from tools.atd.rules import compute_case_intent_hash

ROOT = Path(__file__).resolve().parents[3]


def catalog_ledger() -> dict:
    return {
        "obligations": [{
            "obligation_id": "COB-CAT-1",
            "origin": "catalog",
            "family": "boundary",
            "dimension_id": "BVA",
            "coverage_item": "min",
            "target": {"type": "requirement", "id": "REQ-1"},
            "risk_level": "HIGH",
            "required_evidence": [{"field": "boundary_value", "match": "equals"}],
            "expected_values": {"boundary_value": 200},
            "source_refs": [{"document": "PRD-1"}],
            "status": "point_covered",
            "covered_by": {"test_point_ids": ["TP-1"], "test_case_ids": []},
            "disposition": None,
        }],
        "summary": {},
        "gaps": [],
    }


class ReviewIndependenceTest(unittest.TestCase):
    def test_review_input_excludes_design_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            for name in (
                "requirement-ir.json", "business-rule-ir.json",
                "strategy-ir.json", "test-model-ir.json", "risk-ir.json",
                "test-point-ir.json", "test-case-ir.json",
                "coverage-obligation-ir.json",
            ):
                artifact_type = name.removesuffix(".json").replace("-", "_")
                (run / "artifacts" / name).write_text(
                    json.dumps({"artifact_type": artifact_type}),
                    encoding="utf-8",
                )
            out = Path(tmp) / "review-input"
            manifest = sanitize_review_input(
                run, out, ROOT / "coverage" / "catalog.yaml"
            )
            names = {Path(item["path"]).name for item in manifest["files"]}
            self.assertIn("requirement-ir.json", names)
            self.assertNotIn("test-point-ir.json", names)
            self.assertNotIn("test-case-ir.json", names)
            self.assertNotIn("coverage-obligation-ir.json", names)
            self.assertTrue((out / "manifest.json").exists())

    def test_manifest_records_hashes_and_exclusions(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "artifacts" / "requirement-ir.json").write_text(
                json.dumps({"artifact_type": "requirement_ir"}),
                encoding="utf-8",
            )
            (run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps({"artifact_type": "test_case_ir"}),
                encoding="utf-8",
            )
            out = Path(tmp) / "review-input"
            manifest = sanitize_review_input(
                run, out, ROOT / "coverage" / "catalog.yaml"
            )
            self.assertTrue(manifest["files"])
            self.assertTrue(
                all(item["sha256"].startswith("sha256:") for item in manifest["files"])
            )
            excluded = {item["path"] for item in manifest["excluded_files"]}
            self.assertIn("test-case-ir.json", excluded)
            self.assertIn("test_case_ir", manifest["excluded"])

    def test_missing_catalog_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            with self.assertRaises(ValueError):
                sanitize_review_input(
                    run, Path(tmp) / "review-input",
                    Path(tmp) / "missing-catalog.yaml",
                )

    def test_output_directory_is_recreated_clean(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            out = run / "review-input"
            (out / "artifacts").mkdir(parents=True)
            stale = out / "artifacts" / "test-case-ir.json"
            stale.write_text("{}", encoding="utf-8")
            sanitize_review_input(
                run, out, ROOT / "coverage" / "catalog.yaml"
            )
            self.assertFalse(stale.exists())
            self.assertFalse((out / "artifacts" / "test-case-ir.json").exists())

    def test_refuses_existing_output_outside_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            outside = Path(tmp) / "outside"
            outside.mkdir()
            keep = outside / "important.txt"
            keep.write_text("keep", encoding="utf-8")
            with self.assertRaises(ValueError):
                sanitize_review_input(
                    run, outside, ROOT / "coverage" / "catalog.yaml"
                )
            self.assertEqual(keep.read_text(encoding="utf-8"), "keep")


class ReviewerObligationMergeTest(unittest.TestCase):
    def test_merge_adds_uncovered_reviewer_obligation(self):
        review = {"obligations": [{
            "obligation_id": "COB-REV-1",
            "family": "boundary",
            "coverage_item": "max",
            "target": {"type": "requirement", "id": "REQ-2"},
            "risk_level": "MEDIUM",
            "required_evidence": [{"field": "boundary_value", "match": "present"}],
            "source_refs": [{"document": "review"}],
            "rationale": "missed boundary",
        }]}
        merged = merge_reviewer_obligations(catalog_ledger(), review)
        rows = {row["obligation_id"]: row for row in merged["obligations"]}
        self.assertEqual(rows["COB-REV-1"]["origin"], "reviewer")
        self.assertEqual(rows["COB-REV-1"]["status"], "uncovered")
        self.assertEqual(merged["summary"]["uncovered"], 1)
        self.assertEqual(merged["summary"]["point_covered"], 1)

    def test_id_collision_merges_source_refs_without_overwrite(self):
        review = {"obligations": [{
            "obligation_id": "COB-CAT-1",
            "family": "boundary",
            "coverage_item": "min",
            "target": {"type": "requirement", "id": "REQ-1"},
            "risk_level": "LOW",
            "required_evidence": [],
            "source_refs": [
                {"document": "PRD-1"},
                {"document": "review-note"},
            ],
            "rationale": "duplicate",
        }]}
        merged = merge_reviewer_obligations(catalog_ledger(), review)
        self.assertEqual(len(merged["obligations"]), 1)
        row = merged["obligations"][0]
        self.assertEqual(row["origin"], "catalog")
        self.assertEqual(row["risk_level"], "HIGH")
        self.assertEqual(row["status"], "point_covered")
        self.assertEqual(
            row["source_refs"],
            [{"document": "PRD-1"}, {"document": "review-note"}],
        )

    def test_merge_does_not_mutate_input_ledger(self):
        original = catalog_ledger()
        merge_reviewer_obligations(
            original,
            {"obligations": [{
                "obligation_id": "COB-REV-2",
                "family": "reviewer",
                "coverage_item": "omission",
                "target": {"type": "requirement", "id": "REQ-3"},
                "source_refs": [{"document": "review"}],
            }]},
        )
        self.assertEqual(len(original["obligations"]), 1)

    def test_merge_skips_empty_target(self):
        merged = merge_reviewer_obligations(
            catalog_ledger(),
            {"obligations": [{
                "obligation_id": "COB-REV-EMPTY",
                "family": "boundary",
                "coverage_item": "max",
                "target": {},
                "source_refs": [{"document": "review"}],
            }]},
        )
        ids = {row["obligation_id"] for row in merged["obligations"]}
        self.assertNotIn("COB-REV-EMPTY", ids)


class IntentHashTest(unittest.TestCase):
    def case(self, **overrides):
        data = {
            "requirement_ids": ["REQ-1"],
            "rule_ids": ["BR-1"],
            "coverage_obligation_ids": ["COB-1"],
            "test_data": [{"amount": 200, "currency": "USD"}],
            "expected_results": ["accepted"],
            "steps": ["submit"],
        }
        data.update(overrides)
        return data

    def test_rules_delegates_to_canonical_hash(self):
        case = self.case()
        self.assertEqual(
            compute_case_intent_hash(case), compute_intent_hash(case)
        )

    def test_hash_ignores_dict_key_order(self):
        first = self.case(test_data=[{"amount": 200, "currency": "USD"}])
        second = self.case(test_data=[{"currency": "USD", "amount": 200}])
        self.assertEqual(compute_intent_hash(first), compute_intent_hash(second))

    def test_hash_changes_with_intent(self):
        self.assertNotEqual(
            compute_intent_hash(self.case()),
            compute_intent_hash(self.case(expected_results=["rejected"])),
        )


if __name__ == "__main__":
    unittest.main()
