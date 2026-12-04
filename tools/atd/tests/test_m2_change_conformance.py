import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.baseline import compare_baselines, publish_baseline
from tools.atd.change_set import build_change_set
from tools.atd.doc_diff import diff_documents
from tools.atd.gate import check_gate
from tools.atd.impact import propagate_impact
from tools.atd.incremental_merge import merge_incremental_cases


def baseline_cases() -> list[dict]:
    return [
        {
            "case_id": "TC-1",
            "title": "minimum 100 rejected",
            "change_status": "UNCHANGED",
            "source_refs": [{"document": "PRD-1@v1#1"}],
        },
        {
            "case_id": "TC-2",
            "title": "minimum 100 accepted",
            "change_status": "UNCHANGED",
            "source_refs": [{"document": "PRD-1@v1#1"}],
        },
        {
            "case_id": "TC-3",
            "title": "obsolete rule",
            "change_status": "UNCHANGED",
            "source_refs": [{"document": "PRD-1@v1#2"}],
        },
        {
            "case_id": "TC-4",
            "title": "cancel before payment",
            "change_status": "UNCHANGED",
            "source_refs": [{"document": "PRD-1@v1#3"}],
        },
    ]


def changed_cases() -> list[dict]:
    return [
        {
            "case_id": "TC-1",
            "title": "minimum 200 rejected",
            "change_status": "MODIFIED",
            "source_refs": [{"document": "PRD-1@v2#1"}],
        },
        {
            "case_id": "TC-2",
            "title": "minimum 200 accepted",
            "change_status": "MODIFIED",
            "source_refs": [{"document": "PRD-1@v2#1"}],
        },
        {"case_id": "TC-3", "change_status": "OBSOLETE"},
        {
            "case_id": "TC-5",
            "title": "VIP exemption",
            "change_status": "ADDED",
            "source_refs": [{"document": "PRD-1@v2#1"}],
        },
    ]


class M2ChangeConformanceTest(unittest.TestCase):
    def test_document_diff_detects_rule_change(self):
        diff = diff_documents("# Minimum\nminimum 100", "# Minimum\nminimum 200")
        self.assertEqual(diff["changes"][0]["change_type"], "MODIFY")
        self.assertFalse(diff["identical"])

    def test_incremental_merge_preserves_unaffected_cases(self):
        merged, errors = merge_incremental_cases(baseline_cases(), changed_cases())
        self.assertEqual(errors, [])
        self.assertEqual(
            [case["case_id"] for case in merged],
            ["TC-1", "TC-2", "TC-3", "TC-4", "TC-5"],
        )
        self.assertEqual(merged[0]["title"], "minimum 200 rejected")
        self.assertEqual(merged[2]["change_status"], "OBSOLETE")
        self.assertEqual(merged[2]["title"], "obsolete rule")
        self.assertEqual(merged[3], baseline_cases()[3])
        self.assertEqual(merged[4]["title"], "VIP exemption")

    def test_impact_and_change_set(self):
        traceability = {
            "edges": [
                {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
                {"from": "TC-1", "to": "TP-1", "relation": "VALIDATED_BY"},
            ]
        }
        assets = {
            "test_point_ir": {"test_points": [{"id": "TP-1", "module": "order"}]},
            "test_case_ir": {
                "test_cases": [
                    {"case_id": "TC-1", "module": "order"},
                    {"case_id": "TC-2", "module": "order"},
                ]
            },
        }
        impact = propagate_impact(
            {
                "changes": [
                    {
                        "change_id": "CHG-1",
                        "entity_id": "BR-1",
                        "change_type": "MODIFY",
                    }
                ]
            },
            traceability,
            assets,
        )
        self.assertEqual(
            [item["asset_id"] for item in impact["affected_assets"]],
            ["TP-1", "TC-1"],
        )

        base = {case["case_id"]: case for case in baseline_cases()}
        merged, _ = merge_incremental_cases(baseline_cases(), changed_cases())
        candidate = {case["case_id"]: case for case in merged}
        change_set = build_change_set(base, candidate, impact)
        actions = {
            item["asset_id"]: item["action"] for item in change_set["changes"]
        }
        self.assertEqual(actions["TC-1"], "MODIFIED")
        self.assertEqual(actions["TC-2"], "MODIFIED")
        self.assertEqual(actions["TC-3"], "OBSOLETE")
        self.assertEqual(actions["TC-4"], "UNCHANGED")
        self.assertEqual(actions["TC-5"], "ADDED")

    def test_regression_gate_and_baseline(self):
        report = {
            "verdict": "pass",
            "review_status": "COMPLETE",
            "unaffected_assets_verified": True,
            "regressions": [],
        }
        self.assertEqual(
            check_gate(
                "C-G4",
                {
                    "unaffected_verification": {"verification_status": "pass"},
                    "regression_report": report,
                },
            )["status"],
            "pass",
        )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old_run = root / "old-run"
            new_run = root / "new-run"
            for run in (old_run, new_run):
                (run / "artifacts").mkdir(parents=True)
            (old_run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "test_case_ir",
                        "test_cases": baseline_cases(),
                    }
                ),
                encoding="utf-8",
            )
            merged, _ = merge_incremental_cases(baseline_cases(), changed_cases())
            (new_run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps(
                    {"artifact_type": "test_case_ir", "test_cases": merged}
                ),
                encoding="utf-8",
            )
            old_baseline = publish_baseline(old_run, root / "baseline-v1")
            new_baseline = publish_baseline(new_run, root / "baseline-v2")
            comparison = compare_baselines(old_baseline, new_baseline)
            self.assertEqual(comparison["unchanged"], [])
            self.assertEqual(comparison["modified"], ["artifacts/test-case-ir.json"])


if __name__ == "__main__":
    unittest.main()
