"""覆盖义务台账、调和与覆盖指标测试。"""
import unittest
from pathlib import Path

from tools.atd.coverage import (
    build_ledger, coverage_metrics, load_catalog, load_coverage_context,
    reconcile,
)
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
SCHEMAS = ROOT / "schemas"
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")


def obligation(status="uncovered", item="min"):
    return {
        "obligation_id": "COB-BOUNDARY-000000000000",
        "origin": "catalog", "family": "boundary", "dimension_id": "BVA",
        "coverage_item": item, "technique": "boundary-value",
        "target": {"type": "requirement", "id": "REQ-1", "field": "amount"},
        "risk_level": "HIGH",
        "required_evidence": [
            {"field": "boundary_field", "match": "equals"},
            {"field": "boundary_value", "match": "equals"},
            {"field": "expected_outcome", "match": "non_empty"},
        ],
        "expected_values": {"boundary_field": "amount", "boundary_value": 200},
        "source_refs": [{"document": "PRD-1"}],
        "status": status, "covered_by": {"test_point_ids": [], "test_case_ids": []},
        "disposition": None,
    }


class CoverageLedgerTest(unittest.TestCase):
    def test_ledger_schema_and_summary(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        errors = validate_artifact(
            {**ledger, "artifact_id": "COB-IR-1", "artifact_type": "coverage_obligation_ir",
             "schema_version": "1.0", "project_id": "P1", "task_id": "T1",
             "source_refs": [{"document": "catalog"}],
             "created_by": "test", "created_at": "2026-12-04T10:00:00Z",
             "version": 1, "content_hash": "sha256:" + "a" * 64,
             "status": "draft", "quality_status": "pending"},
            SCHEMAS / "coverage-obligation-ir.schema.json", SCHEMAS,
        )
        self.assertEqual(errors, [])
        self.assertEqual(ledger["summary"]["covered"], 0)
        self.assertEqual(ledger["summary"]["uncovered"], 1)

    def test_point_covered_then_covered(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        points = [{
            "id": "TP-1", "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
            "coverage_evidence": [{
                "obligation_id": "COB-BOUNDARY-000000000000",
                "boundary_field": "amount", "boundary_value": 200,
                "expected_outcome": "accepted",
            }],
        }]
        ledger = reconcile(ledger, points, [], [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "point_covered")
        cases = [{
            "case_id": "TC-1",
            "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
            "coverage_evidence": points[0]["coverage_evidence"],
            "expected_results": ["accepted"],
        }]
        ledger = reconcile(ledger, points, cases, [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "covered")
        self.assertEqual(ledger["summary"]["covered"], 1)

    def test_missing_evidence_is_uncovered(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        points = [{"id": "TP-1",
                   "coverage_obligation_ids": ["COB-BOUNDARY-000000000000"],
                   "coverage_evidence": []}]
        ledger = reconcile(ledger, points, [], [], [])
        self.assertEqual(ledger["obligations"][0]["status"], "uncovered")

    def test_dispositions_and_metrics(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        dispositions = [{
            "obligation_id": "COB-BOUNDARY-000000000000",
            "requested_disposition": "not_applicable",
            "rationale": "no amount",
        }]
        waivers = [{
            "obligation_id": "COB-BOUNDARY-000000000000",
            "risk_level": "HIGH", "expires_at": "2099-01-01T00:00:00Z",
            "approved_by": ["qa-lead"],
        }]
        # HIGH N/A without a verified waiver stays not_applicable_proposed
        ledger = reconcile(ledger, [], [], dispositions, [])
        self.assertEqual(
            ledger["obligations"][0]["status"], "not_applicable_proposed"
        )
        ledger = reconcile(ledger, [], [], dispositions, waivers)
        self.assertEqual(ledger["obligations"][0]["status"], "waived")

    def test_stale_after_source_change(self):
        ledger = build_ledger([obligation(status="covered")], {}, catalog_version="1.0.0")
        ledger["source_artifact_hashes"] = {"requirement_ir": "sha256:old"}
        ledger = reconcile(
            ledger, [], [], [], [],
            source_hashes={"requirement_ir": "sha256:new"},
        )
        self.assertEqual(ledger["obligations"][0]["status"], "stale")

    def test_load_context_ignores_unverified_waiver_artifact(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        artifacts = {
            "coverage_obligation_ir": ledger,
            "coverage_waiver": {"waivers": [{
                "obligation_id": "COB-BOUNDARY-000000000000",
                "risk_level": "HIGH",
                "expires_at": "2099-01-01T00:00:00Z",
                "approved_by": ["qa-lead"],
            }]},
        }
        context = load_coverage_context(artifacts)
        self.assertEqual(
            context["obligations"][0]["status"], "uncovered"
        )
        self.assertEqual(context["waivers"], [])
        self.assertEqual(context["metrics"]["obligation_evidence_coverage"], 0.0)

    def test_load_context_applies_verified_waivers(self):
        ledger = build_ledger([obligation()], {}, catalog_version="1.0.0")
        waiver = {
            "obligation_id": "COB-BOUNDARY-000000000000",
            "risk_level": "HIGH",
            "expires_at": "2099-01-01T00:00:00Z",
            "approved_by": ["qa-lead"],
        }
        artifacts = {
            "coverage_obligation_ir": ledger,
            "coverage_waiver": {"waivers": [waiver]},
            "coverage_disposition_ir": {"dispositions": [{
                "obligation_id": "COB-BOUNDARY-000000000000",
                "requested_disposition": "pending",
                "rationale": "environment unavailable",
            }]},
        }
        context = load_coverage_context(artifacts, verified_waivers=[waiver])
        self.assertEqual(context["obligations"][0]["status"], "waived")
        self.assertEqual(context["waivers"], [waiver])
        self.assertEqual(
            context["metrics"]["obligation_disposition_completeness"], 1.0
        )

    def test_metrics_guard_controller_rulings(self):
        ledger = build_ledger([
            obligation(status="covered"),
            {
                **obligation(),
                "obligation_id": "COB-BOUNDARY-000000000002",
                "status": "pending",
            },
        ], {}, catalog_version="1.0.0")
        metrics = coverage_metrics(ledger)
        self.assertEqual(metrics["obligation_total"], 2)
        self.assertEqual(
            metrics["obligation_disposition_completeness"], 1.0
        )
        self.assertEqual(metrics["point_obligation_coverage"], 0.5)
        self.assertEqual(metrics["obligation_evidence_coverage"], 0.5)

        empty = coverage_metrics(build_ledger([], {}, catalog_version="1.0.0"))
        for key in (
            "obligation_disposition_completeness",
            "point_obligation_coverage",
            "obligation_evidence_coverage",
            "tuple_coverage",
            "risk_coverage_weighted",
        ):
            self.assertEqual(empty[key], 1.0)
