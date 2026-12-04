"""覆盖义务指标、阈值评估与黄金遗漏陷阱测试。"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.coverage import build_ledger
from tools.atd.evaluate import evaluate_run
from tools.atd.metrics import compute_design_metrics

ROOT = Path(__file__).resolve().parents[3]
TRAPS = ROOT / "evaluation" / "golden-dataset" / "coverage-traps"
THRESHOLDS = ROOT / "evaluation" / "thresholds.json"

# 指标名 → evaluation/thresholds.json 中的默认阈值键。
THRESHOLD_KEYS = {
    "obligation_disposition_completeness": "obligation_disposition_completeness_min",
    "obligation_evidence_coverage": "obligation_evidence_coverage_min",
    "critical_obligation_evidence_coverage": "critical_obligation_evidence_coverage_min",
    "risk_closure_weighted": "risk_closure_min",
}


def passing_self_check() -> dict:
    return {
        key: {"status": "pass", "note": key}
        for key in (
            "correctness",
            "feasibility",
            "necessity",
            "understandability",
            "traceability",
            "consistency",
            "precision",
            "completeness",
            "conciseness",
        )
    }


def empty_traceability() -> dict:
    return {
        "nodes": [],
        "coverage": {
            "requirements": {"total": 0, "covered": 0},
            "test_points": {"total": 0, "covered": 0},
            "test_cases": {"total": 0},
        },
        "orphans": {"business_rules": [], "test_points": [], "test_cases": []},
    }


def obligation(
    obligation_id,
    status="uncovered",
    risk="HIGH",
    family="boundary",
    item="min",
    origin="catalog",
):
    return {
        "obligation_id": obligation_id,
        "origin": origin,
        "family": family,
        "dimension_id": "DIM",
        "coverage_item": item,
        "technique": "test",
        "target": {"type": "requirement", "id": "REQ-1"},
        "risk_level": risk,
        "required_evidence": [
            {"field": "expected_outcome", "match": "non_empty"}
        ],
        "source_refs": [{"document": "PRD-1"}],
        "status": status,
        "covered_by": {
            "test_point_ids": ["TP-1"] if status == "point_covered" else [],
            "test_case_ids": ["TC-1"] if status == "covered" else [],
        },
        "disposition": None,
    }


def ledger_of(*obligations) -> dict:
    return build_ledger(list(obligations), {}, catalog_version="1.0.0")


LEDGER = ledger_of(
    obligation("COB-1", status="covered", risk="CRITICAL", item="min"),
    obligation("COB-2", status="pending", risk="HIGH", item="max"),
)


class CoverageMetricsTest(unittest.TestCase):
    def test_obligation_metrics_are_added(self):
        metrics = compute_design_metrics(
            {"coverage_obligation_ir": LEDGER},
            {
                "coverage": {
                    "requirements": {"total": 0, "covered": 0},
                    "test_points": {"total": 0, "covered": 0},
                    "test_cases": {"total": 0},
                },
                "orphans": {
                    "business_rules": [],
                    "test_points": [],
                    "test_cases": [],
                },
                "nodes": [],
            },
        )
        self.assertEqual(metrics["obligation_total"], 2)
        # spec §6.5：pending 计入处置完整性。
        self.assertEqual(metrics["obligation_disposition_completeness"], 1.0)
        self.assertEqual(metrics["obligation_evidence_coverage"], 0.5)
        self.assertEqual(metrics["point_obligation_coverage"], 0.5)
        self.assertEqual(metrics["stale_obligations"], 0)

    def test_risk_weighted_and_critical_coverage(self):
        ledger = ledger_of(
            obligation("COB-C", status="covered", risk="CRITICAL", item="a"),
            obligation("COB-H", status="covered", risk="HIGH", item="b"),
            obligation("COB-M", status="uncovered", risk="MEDIUM", item="c"),
        )
        metrics = compute_design_metrics(
            {"coverage_obligation_ir": ledger}, empty_traceability()
        )
        # 覆盖权重 (4 + 3) / (4 + 3 + 2) = 0.7778。
        self.assertEqual(metrics["risk_coverage_weighted"], 0.7778)
        # 闭环只看 CRITICAL/HIGH：(4 + 3) / (4 + 3) = 1.0，MEDIUM 不参与。
        self.assertEqual(metrics["risk_closure_weighted"], 1.0)
        self.assertEqual(metrics["critical_obligation_evidence_coverage"], 1.0)
        self.assertEqual(
            metrics["obligation_coverage_by_risk_tier"]["CRITICAL"]["covered"], 1
        )
        self.assertEqual(
            metrics["obligation_coverage_by_family"]["boundary"]["total"], 3
        )

    def test_empty_ledger_uses_one_for_zero_denominators(self):
        metrics = compute_design_metrics({}, empty_traceability())
        for key in (
            "obligation_disposition_completeness",
            "point_obligation_coverage",
            "obligation_evidence_coverage",
            "tuple_coverage",
            "risk_coverage_weighted",
            "risk_closure_weighted",
            "critical_obligation_evidence_coverage",
            "case_quality_machine_checks_pass_rate",
        ):
            self.assertEqual(metrics[key], 1.0, key)
        self.assertEqual(metrics["obligation_total"], 0)
        self.assertEqual(metrics["obligation_coverage_by_family"], {})
        self.assertEqual(metrics["waiver_count_by_risk"], {})
        self.assertEqual(metrics["waiver_age_days_max"], 0)
        self.assertEqual(metrics["waivers_expiring_within_30d"], 0)

    def test_waiver_metrics_report_age_and_expiry(self):
        waived_a = obligation("COB-WA-H", status="waived", risk="HIGH")
        waived_a["disposition"] = {
            "requested": "waiver",
            "waiver_id": "WV-1",
            "expires_at": "2026-12-20T00:00:00Z",
        }
        waived_b = obligation("COB-WA-C", status="waived", risk="CRITICAL")
        waived_b["disposition"] = {
            "requested": "waiver",
            "waiver_id": "WV-2",
            "expires_at": "2027-06-01T00:00:00Z",
        }
        ledger = ledger_of(waived_a, waived_b)
        ledger["created_at"] = "2026-12-05T00:00:00Z"
        artifacts = {
            "coverage_obligation_ir": ledger,
            "coverage_waiver": {
                "waivers": [
                    {
                        "waiver_id": "WV-1",
                        "obligation_id": "COB-WA-H",
                        "approved_at": "2026-11-25T00:00:00Z",
                        "expires_at": "2026-12-20T00:00:00Z",
                    },
                    {
                        "waiver_id": "WV-2",
                        "obligation_id": "COB-WA-C",
                        "approved_at": "2026-12-01T00:00:00Z",
                        "expires_at": "2027-06-01T00:00:00Z",
                    },
                ]
            },
        }
        metrics = compute_design_metrics(artifacts, empty_traceability())
        self.assertEqual(metrics["waiver_count_by_risk"], {"CRITICAL": 1, "HIGH": 1})
        self.assertEqual(metrics["waiver_age_days_max"], 10)
        self.assertEqual(metrics["waivers_expiring_within_30d"], 1)

    def test_waiver_metrics_include_na_held_waiver(self):
        na = obligation("COB-NA-C", status="not_applicable", risk="CRITICAL")
        na["disposition"] = {
            "requested": "not_applicable",
            "confirmed": True,
            "expires_at": "2026-12-20T00:00:00Z",
        }
        ledger = ledger_of(na)
        ledger["created_at"] = "2026-12-05T00:00:00Z"
        artifacts = {
            "coverage_obligation_ir": ledger,
            "coverage_waiver": {
                "waivers": [
                    {
                        "waiver_id": "WV-NA",
                        "obligation_id": "COB-NA-C",
                        "approved_by": ["qa-lead"],
                        "approved_at": "2026-11-25T00:00:00Z",
                        "expires_at": "2026-12-20T00:00:00Z",
                    }
                ]
            },
        }
        metrics = compute_design_metrics(artifacts, empty_traceability())
        self.assertEqual(metrics["waiver_count_by_risk"], {"CRITICAL": 1})
        self.assertEqual(metrics["waiver_age_days_max"], 10)
        self.assertEqual(metrics["waivers_expiring_within_30d"], 1)

    def test_waiver_age_ignores_epoch_generated_at(self):
        older = obligation("COB-WA-H", status="waived", risk="HIGH")
        older["disposition"] = {
            "requested": "waiver",
            "waiver_id": "WV-1",
            "expires_at": "2027-06-01T00:00:00Z",
        }
        newer = obligation("COB-WA-C", status="waived", risk="CRITICAL")
        newer["disposition"] = {
            "requested": "waiver",
            "waiver_id": "WV-2",
            "expires_at": "2027-06-01T00:00:00Z",
        }
        ledger = ledger_of(older, newer)
        ledger.pop("created_at", None)
        # build_ledger 的 generated_at 是 epoch，不得作为年龄基线。
        self.assertEqual(ledger["generated_at"], "1970-01-01T00:00:00Z")
        artifacts = {
            "coverage_obligation_ir": ledger,
            "coverage_waiver": {
                "waivers": [
                    {
                        "waiver_id": "WV-1",
                        "obligation_id": "COB-WA-H",
                        "approved_at": "2026-11-25T00:00:00Z",
                    },
                    {
                        "waiver_id": "WV-2",
                        "obligation_id": "COB-WA-C",
                        "approved_at": "2026-12-05T00:00:00Z",
                    },
                ]
            },
        }
        metrics = compute_design_metrics(artifacts, empty_traceability())
        # 以 max(approved_at)=2026-12-05 为基线；旧 waiver 年龄 10 天。
        self.assertEqual(metrics["waiver_age_days_max"], 10)

    def test_case_quality_machine_checks_pass_rate(self):
        first = passing_self_check()
        second = passing_self_check()
        second["precision"] = {"status": "fail"}
        artifacts = {
            "test_case_ir": {
                "test_cases": [
                    {"case_id": "TC-1", "quality_self_check": first},
                    {"case_id": "TC-2", "quality_self_check": second},
                ]
            }
        }
        metrics = compute_design_metrics(artifacts, empty_traceability())
        self.assertEqual(metrics["case_quality_machine_checks_pass_rate"], 0.5)

        # 只填一项 pass 不能代表九项自检通过。
        subset = {
            "test_case_ir": {
                "test_cases": [
                    {
                        "case_id": "TC-3",
                        "quality_self_check": {
                            "correctness": {"status": "pass"}
                        },
                    }
                ]
            }
        }
        self.assertEqual(
            compute_design_metrics(
                subset, empty_traceability()
            )["case_quality_machine_checks_pass_rate"],
            0.0,
        )

        legacy = {
            "test_case_ir": {"test_cases": [{"case_id": "TC-1"}]}
        }
        self.assertEqual(
            compute_design_metrics(
                legacy, empty_traceability()
            )["case_quality_machine_checks_pass_rate"],
            1.0,
        )

    def test_reviewer_obligation_metrics(self):
        ledger = ledger_of(
            obligation("COB-DESIGN", status="covered", risk="HIGH"),
            obligation(
                "COB-REV-1",
                status="uncovered",
                risk="HIGH",
                origin="reviewer",
            ),
            obligation(
                "COB-REV-2",
                status="covered",
                risk="HIGH",
                origin="reviewer",
            ),
        )
        metrics = compute_design_metrics(
            {"coverage_obligation_ir": ledger}, empty_traceability()
        )
        self.assertEqual(metrics["reviewer_obligations_added"], 2)
        self.assertEqual(metrics["reviewer_obligations_unaddressed"], 1)


class EvaluateThresholdTest(unittest.TestCase):
    def _write_run(
        self,
        root: Path,
        ledger: dict,
        cases: list[dict] | None = None,
        waivers: list[dict] | None = None,
    ) -> Path:
        run_dir = root / "run"
        (run_dir / "artifacts").mkdir(parents=True)
        (run_dir / "artifacts" / "coverage-obligation-ir.json").write_text(
            json.dumps(
                {"artifact_type": "coverage_obligation_ir", **ledger},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        if cases is not None:
            (run_dir / "artifacts" / "test-case-ir.json").write_text(
                json.dumps(
                    {"artifact_type": "test_case_ir", "test_cases": cases},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        if waivers is not None:
            (run_dir / "artifacts" / "coverage-waiver.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "coverage_waiver",
                        "waivers": waivers,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        return run_dir

    @staticmethod
    def _coverage_thresholds() -> dict:
        defaults = json.loads(THRESHOLDS.read_text(encoding="utf-8"))
        keys = set(THRESHOLD_KEYS.values()) | {
            "case_quality_machine_checks_min"
        }
        return {key: defaults[key] for key in keys}

    def test_uncovered_obligation_fails_default_thresholds(self):
        defaults = self._coverage_thresholds()
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="CRITICAL", item="a"),
            obligation("COB-2", status="uncovered", risk="CRITICAL", item="b"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger)
            result = evaluate_run(run_dir, defaults)
        self.assertEqual(result["status"], "fail")
        failures = " ".join(result["failures"])
        self.assertIn("obligation_disposition_completeness", failures)
        self.assertIn("obligation_evidence_coverage", failures)
        self.assertIn("critical_obligation_evidence_coverage", failures)
        self.assertIn("risk_closure_weighted", failures)

    def test_waiver_keeps_risk_closure_and_passes(self):
        thresholds = self._coverage_thresholds()
        waived = obligation("COB-2", status="waived", risk="HIGH", item="b")
        waived["disposition"] = {
            "requested": "waiver",
            "waiver_id": "WV-1",
            "expires_at": "2027-06-01T00:00:00Z",
        }
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="HIGH", item="a"),
            waived,
        )
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger)
            result = evaluate_run(run_dir, thresholds)
        self.assertEqual(result["status"], "pass", result["failures"])
        self.assertEqual(result["metrics"]["risk_coverage_weighted"], 0.5)
        self.assertEqual(result["metrics"]["risk_closure_weighted"], 1.0)

    def test_na_with_waiver_keeps_high_risk_closure(self):
        thresholds = self._coverage_thresholds()
        na = obligation("COB-NA", status="not_applicable", risk="HIGH", item="b")
        # reconcile 可能剥离 waiver_id；闭环与 waiver 统计应回退到产物 obligation_id。
        na["disposition"] = {"requested": "not_applicable", "confirmed": True}
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="HIGH", item="a"),
            na,
        )
        waivers = [
            {
                "waiver_id": "WV-1",
                "obligation_id": "COB-NA",
                "risk_level": "HIGH",
                "approved_by": ["qa-lead"],
                "approved_at": "2026-12-01T00:00:00Z",
                "expires_at": "2027-06-01T00:00:00Z",
            }
        ]
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger, waivers=waivers)
            result = evaluate_run(run_dir, thresholds)
        self.assertEqual(result["status"], "pass", result["failures"])
        self.assertEqual(result["metrics"]["risk_closure_weighted"], 1.0)
        self.assertEqual(result["metrics"]["waiver_count_by_risk"], {"HIGH": 1})

    def test_pending_high_risk_fails_closure(self):
        thresholds = self._coverage_thresholds()
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="HIGH", item="a"),
            obligation("COB-2", status="pending", risk="HIGH", item="b"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger)
            result = evaluate_run(run_dir, thresholds)
        self.assertEqual(result["status"], "fail")
        self.assertLess(result["metrics"]["risk_closure_weighted"], 1.0)
        self.assertTrue(
            any("risk_closure_weighted" in item for item in result["failures"])
        )

    def test_medium_pending_allowed_by_evidence_and_closure(self):
        thresholds = self._coverage_thresholds()
        obligations = [
            obligation(f"COB-M{i}", status="covered", risk="MEDIUM", item=f"m{i}")
            for i in range(9)
        ]
        obligations.append(
            obligation("COB-M9", status="pending", risk="MEDIUM", item="m9")
        )
        ledger = ledger_of(*obligations)
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger)
            result = evaluate_run(run_dir, thresholds)
        self.assertEqual(result["status"], "pass", result["failures"])
        self.assertEqual(result["metrics"]["obligation_evidence_coverage"], 0.9)
        self.assertEqual(result["metrics"]["risk_closure_weighted"], 1.0)

    def test_complete_obligations_pass(self):
        defaults = self._coverage_thresholds()
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="CRITICAL", item="a"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger)
            result = evaluate_run(run_dir, defaults)
        self.assertEqual(result["status"], "pass", result["failures"])

    def test_case_quality_threshold(self):
        defaults = self._coverage_thresholds()
        ledger = ledger_of(
            obligation("COB-1", status="covered", risk="LOW", item="a"),
        )
        cases = [
            {"case_id": "TC-1", "quality_self_check": {"necessity": {"status": "fail"}}}
        ]
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self._write_run(Path(tmp), ledger, cases)
            result = evaluate_run(run_dir, defaults)
        self.assertTrue(
            any("case_quality_machine_checks" in item for item in result["failures"])
        )


class GoldenTrapTest(unittest.TestCase):
    def test_five_trap_fixtures_exist(self):
        trap_dirs = sorted(path for path in TRAPS.glob("*/") if path.is_dir())
        self.assertEqual(len(trap_dirs), 5, [path.name for path in trap_dirs])

    def test_manifest_matches_trap_samples(self):
        manifest = yaml.safe_load(
            (
                ROOT / "evaluation" / "golden-dataset" / "manifest.yaml"
            ).read_text(encoding="utf-8")
        )
        entries = {entry["id"]: entry for entry in manifest["coverage_traps"]}
        for trap_dir in sorted(path for path in TRAPS.glob("*/") if path.is_dir()):
            sample = yaml.safe_load(
                (trap_dir / "sample.yaml").read_text(encoding="utf-8")
            )
            entry = entries[sample["id"]]
            self.assertTrue((TRAPS.parent / entry["sample_path"]).is_file())
            self.assertTrue((TRAPS.parent / entry["artifact_path"]).is_file())
            self.assertEqual(
                entry["expected_failures"],
                sample["coverage_expectations"]["expected_threshold_failures"],
                sample["id"],
            )

    def test_traps_violate_expected_thresholds(self):
        defaults = json.loads(THRESHOLDS.read_text(encoding="utf-8"))
        families: set[str] = set()
        for trap_dir in sorted(path for path in TRAPS.glob("*/") if path.is_dir()):
            sample = yaml.safe_load(
                (trap_dir / "sample.yaml").read_text(encoding="utf-8")
            )
            expectations = sample["coverage_expectations"]
            ledger = json.loads(
                (trap_dir / "artifacts" / "coverage-obligation-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            metrics = compute_design_metrics(
                {"coverage_obligation_ir": ledger}, empty_traceability()
            )
            self.assertGreaterEqual(
                metrics["obligation_total"],
                expectations["obligation_count_min"],
                sample["id"],
            )
            self.assertTrue(
                set(expectations["required_families"]).issubset(
                    set(metrics["obligation_coverage_by_family"])
                ),
                sample["id"],
            )
            critical_all_covered = (
                metrics["critical_obligation_evidence_coverage"] >= 1.0
            )
            self.assertEqual(
                critical_all_covered,
                expectations["critical_obligations_all_covered"],
                sample["id"],
            )
            self.assertLess(
                metrics["obligation_disposition_completeness"],
                expectations["disposition_completeness"],
                sample["id"],
            )
            for metric_name in expectations["expected_threshold_failures"]:
                self.assertIn(metric_name, THRESHOLD_KEYS, sample["id"])
                self.assertLess(
                    metrics[metric_name],
                    defaults[THRESHOLD_KEYS[metric_name]],
                    f"{sample['id']}:{metric_name}",
                )
            families.update(metrics["obligation_coverage_by_family"])
        # 5 个陷阱应覆盖全部要求的族。
        for family in ("state", "permission", "time", "interface", "decision"):
            self.assertIn(family, families)

    def test_reviewer_trap_has_unaddressed_reviewer_obligations(self):
        trap_dir = TRAPS / "TRAP-REVIEW-001"
        sample = yaml.safe_load(
            (trap_dir / "sample.yaml").read_text(encoding="utf-8")
        )
        ledger = json.loads(
            (trap_dir / "artifacts" / "coverage-obligation-ir.json").read_text(
                encoding="utf-8"
            )
        )
        metrics = compute_design_metrics(
            {"coverage_obligation_ir": ledger}, empty_traceability()
        )
        self.assertGreaterEqual(metrics["reviewer_obligations_added"], 1)
        self.assertGreaterEqual(
            metrics["reviewer_obligations_unaddressed"],
            sample["coverage_expectations"]["reviewer_obligations_unaddressed_min"],
        )


class ConformanceCoverageInvariantTest(unittest.TestCase):
    def _run_with_ledger(self, ledger: dict) -> tuple[int, dict]:
        from tools.atd.tests.test_full_pipeline import full_artifacts

        artifacts = full_artifacts()
        artifacts["requirement_ir"]["requirements"][1]["ambiguities"] = [
            {
                "id": "AMB-1",
                "description": "VIP limit is undefined",
                "severity": "high",
                "status": "open",
            }
        ]
        artifacts["requirement_quality_report"]["blocking_items"] = [
            "VIP limit is undefined"
        ]
        artifacts["coverage_obligation_ir"] = ledger

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            (run_dir / "artifacts").mkdir(parents=True)
            for artifact_type, data in artifacts.items():
                filename = artifact_type.replace("_", "-") + ".json"
                (run_dir / "artifacts" / filename).write_text(
                    json.dumps(data, ensure_ascii=False), encoding="utf-8"
                )
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "conformance" / "run_conformance.py"),
                    "--run-dir",
                    str(run_dir),
                ],
                capture_output=True,
                text=True,
                cwd=ROOT,
            )
        return result.returncode, json.loads(result.stdout)

    def test_conformance_flags_trap_ledger(self):
        trap_ledger = json.loads(
            (
                TRAPS
                / "TRAP-STATE-001"
                / "artifacts"
                / "coverage-obligation-ir.json"
            ).read_text(encoding="utf-8")
        )
        returncode, report = self._run_with_ledger(trap_ledger)
        self.assertNotEqual(returncode, 0, report["problems"])
        self.assertTrue(
            any("coverage:" in problem for problem in report["problems"]),
            report["problems"],
        )

    def test_conformance_flags_missing_summary_bucket(self):
        trap_ledger = json.loads(
            (
                TRAPS
                / "TRAP-STATE-001"
                / "artifacts"
                / "coverage-obligation-ir.json"
            ).read_text(encoding="utf-8")
        )
        trap_ledger["summary"]["by_family"].pop("state")
        returncode, report = self._run_with_ledger(trap_ledger)
        self.assertNotEqual(returncode, 0, report["problems"])
        self.assertTrue(
            any(
                "missing summary.by_family.state" in problem
                for problem in report["problems"]
            ),
            report["problems"],
        )


if __name__ == "__main__":
    unittest.main()
