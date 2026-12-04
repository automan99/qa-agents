import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run
from tools.atd.migrate import migrate_coverage_profile

ROOT = Path(__file__).resolve().parents[3]


def _load_script(name: str, relative: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_legacy_run(run_dir: Path, run_overrides: dict | None = None) -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    run = {
        "run_id": "R1",
        "project_id": "P1",
        "dag": "first-design",
        "phases": {},
        "artifacts": [],
        "gates": {},
        "created_at": "2026-12-04T00:00:00Z",
    }
    run.update(run_overrides or {})
    (run_dir / "run.json").write_text(
        json.dumps(run), encoding="utf-8"
    )


def write_requirement_ir(run_dir: Path, requirements: list[dict]) -> None:
    (run_dir / "artifacts" / "requirement-ir.json").write_text(
        json.dumps(
            {
                "artifact_type": "requirement_ir",
                "schema_version": "1.0",
                "requirements": requirements,
            }
        ),
        encoding="utf-8",
    )


BASIC_REQUIREMENT = {
    "id": "REQ-1",
    "status": "active",
    "boundaries": [{"field": "amount"}],
}


class CoverageMigrationTest(unittest.TestCase):
    def test_migrate_marks_legacy_and_generates_pending(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            write_legacy_run(run)
            write_requirement_ir(run, [BASIC_REQUIREMENT])

            result = migrate_coverage_profile(run, apply=True)

            self.assertEqual(result["status"], "pass", result["errors"])
            run_data = json.loads(
                (run / "run.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                run_data["coverage_profile"], "obligation-v1"
            )
            ledger = json.loads(
                (
                    run / "artifacts" / "coverage-obligation-ir.json"
                ).read_text(encoding="utf-8")
            )
            self.assertTrue(
                any(
                    o["status"] == "pending"
                    for o in ledger["obligations"]
                )
            )

    def test_dry_run_reports_without_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            write_legacy_run(run)
            write_requirement_ir(run, [BASIC_REQUIREMENT])
            before = (run / "run.json").read_text(encoding="utf-8")

            result = migrate_coverage_profile(run, apply=False)

            self.assertEqual(result["status"], "pass", result["errors"])
            self.assertFalse(result["applied"])
            self.assertEqual(
                (run / "run.json").read_text(encoding="utf-8"), before
            )
            self.assertFalse(
                (run / "artifacts" / "coverage-obligation-ir.json").exists()
            )
            self.assertTrue(result["summary"]["total"] > 0)
            self.assertTrue(result["pending"])

    def test_deprecated_sources_are_recorded_as_exclusions(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            write_legacy_run(run)
            write_requirement_ir(
                run,
                [
                    BASIC_REQUIREMENT,
                    {
                        "id": "REQ-OLD",
                        "status": "deprecated",
                        "boundaries": [{"min": 1, "max": 10}],
                    },
                ],
            )

            result = migrate_coverage_profile(run, apply=True)

            self.assertEqual(result["status"], "pass", result["errors"])
            ledger = json.loads(
                (
                    run / "artifacts" / "coverage-obligation-ir.json"
                ).read_text(encoding="utf-8")
            )
            exclusions = ledger["exclusions"]
            self.assertTrue(
                any(
                    entry.get("row_id") == "REQ-OLD"
                    and entry.get("reason") == "deprecated"
                    for entry in exclusions
                ),
                exclusions,
            )
            self.assertFalse(
                any(
                    (obligation.get("target") or {}).get("id")
                    == "REQ-OLD"
                    for obligation in ledger["obligations"]
                )
            )

    def test_apply_is_idempotent_for_obligation_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            write_legacy_run(run)
            write_requirement_ir(run, [BASIC_REQUIREMENT])

            first = migrate_coverage_profile(run, apply=True)
            ledger_path = run / "artifacts" / "coverage-obligation-ir.json"
            first_ledger = ledger_path.read_text(encoding="utf-8")
            second = migrate_coverage_profile(run, apply=True)

            self.assertEqual(second["status"], "pass", second["errors"])
            self.assertEqual(
                second["previous_profile"], "obligation-v1"
            )
            self.assertEqual(second["summary"], first["summary"])
            self.assertEqual(
                ledger_path.read_text(encoding="utf-8"), first_ledger
            )

    def test_missing_run_json_fails_without_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            (run / "artifacts").mkdir()
            result = migrate_coverage_profile(run, apply=True)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(result["errors"])
            self.assertFalse(
                (run / "artifacts" / "coverage-obligation-ir.json").exists()
            )

    def test_run_without_structured_sources_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            write_legacy_run(run)

            result = migrate_coverage_profile(run, apply=True)

            self.assertEqual(result["status"], "fail")
            self.assertTrue(
                any("结构化来源" in error for error in result["errors"]),
                result["errors"],
            )
            run_data = json.loads(
                (run / "run.json").read_text(encoding="utf-8")
            )
            self.assertNotIn("coverage_profile", run_data)
            self.assertFalse(
                (run / "artifacts" / "coverage-obligation-ir.json").exists()
            )


class InitRunCoverageProfileTest(unittest.TestCase):
    def test_new_runs_default_to_obligation_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            self.assertEqual(run["coverage_profile"], "obligation-v1")


class LegacyCoverageCompatibilityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conformance = _load_script(
            "atd_run_conformance", "conformance/run_conformance.py"
        )
        cls.golden = _load_script(
            "atd_run_golden_eval", "evaluation/run_golden_eval.py"
        )

    def _ledger(self, risk: str = "CRITICAL") -> dict:
        return {
            "artifact_type": "coverage_obligation_ir",
            "obligations": [
                {
                    "obligation_id": "COB-T-1",
                    "risk_level": risk,
                    "status": "uncovered",
                }
            ],
        }

    def _invariants(self) -> dict:
        return {
            "coverage": {
                "require_no_high_risk_uncovered_or_stale": True,
            }
        }

    def test_conformance_skips_v2_invariants_for_explicit_legacy(self):
        artifacts = {
            "coverage_obligation_ir": self._ledger(),
            "coverage_profile": "legacy",
        }
        problems = self.conformance.check_coverage_invariants(
            artifacts, self._invariants()
        )
        self.assertEqual(problems, [])

    def test_conformance_enforces_v2_invariants_without_legacy(self):
        artifacts = {"coverage_obligation_ir": self._ledger()}
        problems = self.conformance.check_coverage_invariants(
            artifacts, self._invariants()
        )
        self.assertTrue(
            any("coverage:" in problem for problem in problems), problems
        )

    def test_golden_eval_requires_ledger_only_for_v2_runs(self):
        requirement_ir = {"artifact_type": "requirement_ir"}
        self.assertFalse(
            self.golden.requires_obligation_ledger(
                {}, {"test_case_ir": {"schema_version": "1.0"}}
            )
        )
        self.assertFalse(
            self.golden.requires_obligation_ledger(
                {"coverage_profile": "legacy"},
                {"test_case_ir": {"schema_version": "2.0"}},
            )
        )
        self.assertTrue(
            self.golden.requires_obligation_ledger(
                {"coverage_profile": "obligation-v1"}, requirement_ir
            )
        )
        self.assertTrue(
            self.golden.requires_obligation_ledger(
                {}, {"test_case_ir": {"schema_version": "2.0"}}
            )
        )

    def test_golden_eval_reports_missing_ledger_for_v2_run(self):
        artifacts = {"requirement_ir": {"artifact_type": "requirement_ir"}}
        self.assertTrue(
            self.golden.requires_obligation_ledger(
                {"coverage_profile": "obligation-v1"}, artifacts
            )
        )


if __name__ == "__main__":
    unittest.main()
