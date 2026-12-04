"""覆盖义务 CLI、DAG 节点与文档渲染测试。"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.lifecycle import seal_artifact

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
RULES = ROOT / "rules"


def run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI), *args], capture_output=True, text=True
    )


def run_cli_env(*args: str, env=None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True, text=True, env=env,
    )


def envelope(artifact_id: str, artifact_type: str, content_hash: str) -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": artifact_type,
        "schema_version": "1.0",
        "project_id": "P3",
        "task_id": "R3",
        "source_refs": [{"document": "PRD-1"}],
        "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z",
        "version": 1,
        "content_hash": content_hash,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
    }


class CoverageCliTest(unittest.TestCase):
    def test_dag_has_coverage_nodes(self):
        import yaml

        dag = yaml.safe_load(
            (ROOT / "orchestration/dag/first-design.yaml").read_text(
                encoding="utf-8"
            )
        )
        ids = {node["id"] for node in dag["nodes"]}
        self.assertIn("A4.5", ids)
        self.assertIn("A5.5", ids)

    def test_render_contains_coverage_report(self):
        from tools.atd.render import render_document

        document = render_document({
            "coverage_obligation_ir": {
                "obligations": [],
                "summary": {
                    "total": 1,
                    "covered": 1,
                    "pending": 0,
                    "not_applicable": 0,
                    "waived": 0,
                    "uncovered": 0,
                    "by_family": {"requirement": {"total": 1, "covered": 1}},
                    "by_risk_tier": {"MEDIUM": {"total": 1, "covered": 1}},
                },
                "gaps": [],
            },
        })
        self.assertIn("覆盖义务", document)
        self.assertIn("L1 需求覆盖", document)
        self.assertIn("L2 覆盖项（点级）", document)
        self.assertIn("L2 覆盖项（用例证据）", document)
        self.assertIn("L3 风险加权覆盖", document)
        self.assertIn("L4 参数组合覆盖", document)
        self.assertIn("### 按 family 统计", document)
        self.assertIn("| requirement | 1 | 1 |", document)
        self.assertIn("### 按风险等级统计", document)
        self.assertIn("| MEDIUM | 1 | 1 |", document)

    def test_derive_obligations_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "R1",
                    "project_id": "P1",
                    "phases": {},
                    "artifacts": [],
                    "gates": {},
                }),
                encoding="utf-8",
            )
            result = run_cli("derive-obligations", "--run-dir", str(run))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(
                (run / "artifacts/coverage-obligation-ir.json").exists()
            )

    def test_check_coverage_flags_stale_after_source_change(self):
        from tools.atd.coverage import compute_obligation_id, typed_target_key

        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "R3",
                    "project_id": "P3",
                    "created_at": "2026-12-04T10:00:00Z",
                    "phases": {},
                    "artifacts": [],
                    "gates": {},
                }),
                encoding="utf-8",
            )
            obligation_id = compute_obligation_id(
                "requirement",
                typed_target_key({"type": "requirement", "id": "REQ-1"}),
                "REQ",
                "requirement",
            )
            requirement_hash = "sha256:" + "1" * 64
            requirement = envelope("REQ-IR-1", "requirement_ir", requirement_hash)
            requirement["requirements"] = [{
                "id": "REQ-1",
                "title": "amount",
                "description": "d",
                "type": "functional",
                "priority": "P2",
                "acceptance_criteria": ["ok"],
                "source_refs": [{"document": "PRD-1"}],
                "trust_level": "explicit_requirement",
                "confidence": 1.0,
                "status": "active",
            }]
            point = envelope(
                "TP-IR-1", "test_point_ir", "sha256:" + "2" * 64
            )
            point["test_points"] = [{
                "id": "TP-1",
                "coverage_obligation_ids": [obligation_id],
                "coverage_evidence": [{
                    "obligation_id": obligation_id,
                    "requirement_id": "REQ-1",
                    "test_point_id": "TP-1",
                }],
            }]
            requirement_path = run / "artifacts" / "requirement-ir.json"
            requirement_path.write_text(
                json.dumps(requirement), encoding="utf-8"
            )
            (run / "artifacts" / "test-point-ir.json").write_text(
                json.dumps(point), encoding="utf-8"
            )

            result = run_cli("derive-obligations", "--run-dir", str(run))
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "check-coverage", "--run-dir", str(run), "--json"
            )
            self.assertEqual(result.returncode, 1)
            before = json.loads(result.stdout)
            self.assertEqual(before["summary"]["point_covered"], 1)
            self.assertEqual(before["summary"]["stale"], 0)

            # 来源产物变化，但旧证据仍在：旧证据必须失效。
            requirement["content_hash"] = "sha256:" + "3" * 64
            requirement_path.write_text(
                json.dumps(requirement), encoding="utf-8"
            )
            result = run_cli(
                "check-coverage", "--run-dir", str(run), "--json"
            )
            self.assertEqual(result.returncode, 1)
            after = json.loads(result.stdout)
            self.assertGreater(after["summary"]["stale"], 0)

            # 第二次运行：台账已重定基，但 stale 必须粘滞，不能靠旧证据恢复。
            result = run_cli(
                "check-coverage", "--run-dir", str(run), "--json"
            )
            self.assertEqual(result.returncode, 1)
            again = json.loads(result.stdout)
            self.assertGreater(again["summary"]["stale"], 0)
            self.assertEqual(again["summary"]["point_covered"], 0)
            ledger = json.loads(
                (run / "artifacts" / "coverage-obligation-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                ledger["source_artifact_hashes"]["requirement_ir"],
                requirement["content_hash"],
            )

    def test_review_obligations_cli_merges_and_audits(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "R-REV",
                    "project_id": "P1",
                    "phases": {},
                    "artifacts": [],
                    "gates": {},
                }),
                encoding="utf-8",
            )
            (run / "artifacts" / "coverage-obligation-ir.json").write_text(
                json.dumps({
                    "artifact_type": "coverage_obligation_ir",
                    "obligations": [],
                    "summary": {},
                    "gaps": [],
                }),
                encoding="utf-8",
            )
            review = Path(tmp) / "review-obligations.json"
            review.write_text(
                json.dumps({
                    "artifact_type": "review_obligations",
                    "obligations": [{
                        "obligation_id": "COB-REV-1",
                        "family": "boundary",
                        "coverage_item": "max",
                        "target": {"type": "requirement", "id": "REQ-1"},
                        "risk_level": "HIGH",
                        "required_evidence": [
                            {"field": "boundary_value", "match": "present"}
                        ],
                        "source_refs": [{"document": "review"}],
                        "rationale": "missed boundary",
                    }],
                }),
                encoding="utf-8",
            )

            result = run_cli(
                "review-obligations", "--run-dir", str(run),
                "--input", str(review),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            merged = json.loads(
                (run / "artifacts" / "coverage-obligation-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            row = merged["obligations"][0]
            self.assertEqual(row["obligation_id"], "COB-REV-1")
            self.assertEqual(row["origin"], "reviewer")
            self.assertEqual(row["status"], "uncovered")
            audit = (run / "logs" / "audit.jsonl").read_text(encoding="utf-8")
            self.assertIn("review_obligations_merged", audit)

    def test_sanitize_review_input_cli_writes_manifest_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "R-SAN",
                    "project_id": "P1",
                    "created_at": "2026-12-04T10:00:00Z",
                }),
                encoding="utf-8",
            )
            (run / "artifacts" / "requirement-ir.json").write_text(
                json.dumps({"artifact_type": "requirement_ir"}),
                encoding="utf-8",
            )
            (run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps({"artifact_type": "test_case_ir"}),
                encoding="utf-8",
            )
            out = Path(tmp) / "review-input"
            result = run_cli(
                "sanitize-review-input", "--run-dir", str(run),
                "--out", str(out),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((out / "manifest.json").exists())
            self.assertFalse((run / "review-input" / "manifest.json").exists())
            artifact = json.loads(
                (run / "artifacts" / "review-input-manifest.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                artifact["artifact_type"], "review_input_manifest"
            )
            types = {entry["artifact_type"] for entry in artifact["files"]}
            self.assertIn("requirement_ir", types)
            self.assertNotIn("test_case_ir", types)

    def test_validate_accepts_review_input_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            result = run_cli(
                "sanitize-review-input", "--run-dir", str(run)
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(
                (run / "artifacts" / "review-input-manifest.json").exists()
            )
            result = run_cli("validate", "--run-dir", str(run))
            self.assertEqual(
                result.returncode, 0, result.stdout + result.stderr
            )

    def test_validate_rejects_invalid_review_input_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            result = run_cli(
                "sanitize-review-input", "--run-dir", str(run)
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest_path = run / "artifacts" / "review-input-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            del manifest["excluded_files"]
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            result = run_cli("validate", "--run-dir", str(run))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("excluded_files", result.stdout + result.stderr)


class RunProfileCliTest(unittest.TestCase):
    """生产 CLI 必须把 run.json.coverage_profile 注入门禁与规则。"""

    def _run_dir(self, tmp: str, profile: str | None) -> Path:
        run = Path(tmp) / "run"
        (run / "artifacts").mkdir(parents=True)
        (run / "gates").mkdir()
        run_data = {
            "run_id": "R1",
            "project_id": "P1",
            "phases": {},
            "artifacts": [],
            "gates": {},
        }
        if profile is not None:
            run_data["coverage_profile"] = profile
        (run / "run.json").write_text(
            json.dumps(run_data), encoding="utf-8"
        )
        return run

    def _write_g3_artifacts(self, run: Path) -> None:
        requirement = {
            "artifact_type": "requirement_ir",
            "schema_version": "1.0",
            "requirements": [{"id": "REQ-1", "priority": "P2"}],
        }
        point = {
            "artifact_type": "test_point_ir",
            "schema_version": "1.0",
            "test_points": [{
                "id": "TP-1",
                "requirement_ids": ["REQ-1"],
            }],
        }
        ledger = {
            "artifact_type": "coverage_obligation_ir",
            "obligations": [{
                "obligation_id": "COB-H1",
                "origin": "catalog",
                "family": "boundary",
                "dimension_id": "bva",
                "coverage_item": "min",
                "technique": "bva",
                "target": {"type": "requirement", "id": "REQ-1"},
                "risk_level": "HIGH",
                "required_evidence": [],
                "source_refs": [],
                "status": "uncovered",
                "covered_by": {
                    "test_point_ids": [], "test_case_ids": [],
                },
                "disposition": None,
            }],
            "summary": {},
            "gaps": [],
        }
        seal_artifact(ledger)
        for name, data in (
            ("requirement-ir.json", requirement),
            ("test-point-ir.json", point),
            ("coverage-obligation-ir.json", ledger),
        ):
            (run / "artifacts" / name).write_text(
                json.dumps(data), encoding="utf-8"
            )

    def test_check_gate_activates_v2_for_migrated_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, "obligation-v1")
            self._write_g3_artifacts(run)
            result = run_cli(
                "check-gate", "--gate", "G3", "--run-dir", str(run)
            )
            self.assertEqual(result.returncode, 1, result.stdout)
            report = json.loads(result.stdout)
            self.assertTrue(
                any("仍未覆盖" in blocker for blocker in report["blockers"]),
                report["blockers"],
            )

    def test_check_gate_skips_v2_for_explicit_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, "legacy")
            self._write_g3_artifacts(run)
            result = run_cli(
                "check-gate", "--gate", "G3", "--run-dir", str(run)
            )
            self.assertEqual(result.returncode, 0, result.stdout)
            report = json.loads(result.stdout)
            self.assertFalse(
                any("仍未覆盖" in blocker for blocker in report["blockers"]),
                report["blockers"],
            )

    def test_check_gate_reports_malformed_run_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, None)
            (run / "run.json").write_text("{not-json", encoding="utf-8")
            result = run_cli(
                "check-gate", "--gate", "G3", "--run-dir", str(run)
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("run.json", result.stderr)
            self.assertEqual(result.stdout, "")

    def test_empty_run_json_is_still_injected(self):
        from tools.atd import cli as cli_module

        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, None)
            (run / "run.json").write_text("{}", encoding="utf-8")
            artifacts, error = cli_module._artifacts_with_run_metadata(run)
            self.assertIsNone(error)
            self.assertIn("run", artifacts)
            self.assertEqual(artifacts["run"], {})

    def _write_rules_artifacts(self, run: Path, with_ledger: bool) -> None:
        test_case_ir = {
            "artifact_type": "test_case_ir",
            "schema_version": "1.0",
            "test_cases": [],
        }
        (run / "artifacts" / "test-case-ir.json").write_text(
            json.dumps(test_case_ir), encoding="utf-8"
        )
        if with_ledger:
            (run / "artifacts" / "coverage-obligation-ir.json").write_text(
                json.dumps({
                    "artifact_type": "coverage_obligation_ir",
                    "obligations": [],
                    "summary": {},
                    "gaps": [],
                }),
                encoding="utf-8",
            )

    def _run_rules(self, run: Path) -> subprocess.CompletedProcess:
        return run_cli(
            "check-rules", "--run-dir", str(run), "--rules-root", str(RULES)
        )

    def test_check_rules_allows_migration_pending_with_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, "obligation-v1")
            self._write_rules_artifacts(run, with_ledger=True)
            result = self._run_rules(run)
            report = json.loads(result.stdout)
            self.assertFalse(
                any("QA-GOV-003" in error for error in report["errors"]),
                report["errors"],
            )

    def test_check_rules_blocks_migrated_profile_without_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, "obligation-v1")
            self._write_rules_artifacts(run, with_ledger=False)
            result = self._run_rules(run)
            report = json.loads(result.stdout)
            self.assertTrue(
                any("QA-GOV-003" in error for error in report["errors"]),
                report["errors"],
            )

    def test_check_rules_reports_malformed_run_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(tmp, None)
            (run / "run.json").write_text("{not-json", encoding="utf-8")
            result = self._run_rules(run)
            self.assertEqual(result.returncode, 1)
            self.assertIn("run.json", result.stderr)


if __name__ == "__main__":
    unittest.main()


class RevalidatePreDesignTest(unittest.TestCase):
    def test_fresh_change_run_allows_uncovered_in_pre_design(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "RUN-CHANGE",
                    "project_id": "P1",
                    "coverage_profile": "obligation-v1",
                    "phases": {},
                    "artifacts": [],
                    "gates": {},
                }),
                encoding="utf-8",
            )
            baseline = Path(tmp) / "baseline"
            (baseline / "artifacts").mkdir(parents=True)
            ledger = json.loads(
                (
                    GOLDEN_V2 / "artifacts" / "coverage-obligation-ir.json"
                ).read_text(encoding="utf-8")
            )
            (baseline / "artifacts" / "coverage-obligation-ir.json").write_text(
                json.dumps(ledger, ensure_ascii=False), encoding="utf-8"
            )

            strict = run_cli(
                "revalidate-coverage", "--run-dir", str(run),
                "--baseline-dir", str(baseline),
            )
            self.assertEqual(strict.returncode, 1, strict.stdout)

            relaxed = run_cli(
                "revalidate-coverage", "--run-dir", str(run),
                "--baseline-dir", str(baseline), "--allow-uncovered",
            )
            self.assertEqual(relaxed.returncode, 0, relaxed.stdout)


GOLDEN_V2 = (
    ROOT / "evaluation" / "golden-dataset" / "reference" / "ORD-001-V2"
)


def _copy_v2_sources(run: Path, include_evidence: bool = True) -> None:
    import shutil

    skip = {
        "coverage-obligation-ir.json",
        "review-obligations.json",
        "review-input-manifest.json",
    }
    if not include_evidence:
        skip.update({
            "test-point-ir.json", "test-case-ir.json", "review-report.json",
        })
    for path in sorted((GOLDEN_V2 / "artifacts").glob("*.json")):
        if path.name in skip:
            continue
        shutil.copy2(path, run / "artifacts" / path.name)


class ObligationPipelineE2ETest(unittest.TestCase):
    def _init(self, tmp: str) -> Path:
        doc = ROOT / "evaluation/golden-dataset/requirements/ORD-001.md"
        result = run_cli(
            "init-run", "--root", str(Path(tmp) / ".atd"),
            "--project", "E2E", "--run-id", "RUN-E2E",
            "--doc", str(doc),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return Path(result.stdout.strip())

    def test_new_run_without_ledger_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._init(tmp)
            for gate in ("G3", "G4", "G5"):
                result = run_cli(
                    "check-gate", "--gate", gate, "--run-dir", str(run)
                )
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("coverage-obligation-ir", result.stdout)

    def test_derive_check_review_and_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._init(tmp)
            _copy_v2_sources(run)

            result = run_cli("derive-obligations", "--run-dir", str(run))
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "check-coverage", "--run-dir", str(run), "--json"
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["summary"]["covered"], 12)

            result = run_cli("sanitize-review-input", "--run-dir", str(run))
            self.assertEqual(result.returncode, 0, result.stderr)
            empty = Path(tmp) / "review-obligations.json"
            empty.write_text(
                json.dumps({
                    "artifact_type": "review_obligations",
                    "obligations": [],
                }),
                encoding="utf-8",
            )
            result = run_cli(
                "review-obligations", "--run-dir", str(run),
                "--input", str(empty),
            )
            self.assertEqual(result.returncode, 0, result.stderr)

            for gate in ("G3", "G4", "G5"):
                result = run_cli(
                    "check-gate", "--gate", gate, "--run-dir", str(run)
                )
                self.assertEqual(
                    result.returncode, 0, f"{gate}: {result.stdout}"
                )


def _write_artifact(run: Path, name: str, data: dict) -> None:
    seal_artifact(data)
    (run / "artifacts" / name).write_text(
        json.dumps(data, ensure_ascii=False), encoding="utf-8"
    )


def _waiver_envelope(waivers: list[dict], run_id: str = "RUN-E2E") -> dict:
    return {
        "artifact_id": f"COV-WVR-{run_id}",
        "artifact_type": "coverage_waiver",
        "schema_version": "1.0",
        "project_id": "E2E",
        "task_id": run_id,
        "source_refs": [{"document": "coverage-waiver"}],
        "created_by": "operator",
        "created_at": "2026-12-05T00:00:00Z",
        "version": 1,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "waivers": waivers,
    }


class WaiverLifecycleCliTest(unittest.TestCase):
    def _run_with_ledger(self, tmp: str) -> tuple[Path, dict]:
        run = Path(tmp) / "run"
        (run / "artifacts").mkdir(parents=True)
        (run / "run.json").write_text(
            json.dumps({
                "run_id": "RUN-E2E",
                "project_id": "E2E",
                "created_at": "2026-12-05T00:00:00Z",
                "coverage_profile": "obligation-v1",
                "phases": {},
                "artifacts": [],
                "gates": {},
            }),
            encoding="utf-8",
        )
        _copy_v2_sources(run, include_evidence=False)
        result = run_cli("derive-obligations", "--run-dir", str(run))
        self.assertEqual(result.returncode, 0, result.stderr)
        ledger = json.loads(
            (run / "artifacts/coverage-obligation-ir.json").read_text(
                encoding="utf-8"
            )
        )
        return run, ledger

    def _approve(self, run: Path, ledger: dict, obligation_id: str):
        from tools.atd.waiver import create_waiver

        now = "2026-12-05T00:00:00Z"
        request = {
            "waiver_id": "WVR-1",
            "obligation_id": obligation_id,
            "risk_level": "CRITICAL",
            "reason_code": "environment_unavailable",
            "rationale": "no env",
            "residual_risk": "unverified",
            "residual_risk_owner": "owner@example.com",
            "compensating_verification": [{
                "type": "contract_test",
                "description": "mapping",
                "evidence_ref": "TC-1",
            }],
            "remediation_plan": {
                "description": "add env", "target_date": "2027-01-01T00:00:00Z",
            },
            "approved_by": ["qa@example.com", "release@example.com"],
            "approved_at": now,
            "expires_at": "2026-12-18T00:00:00Z",
        }
        waiver = create_waiver(request, ledger, key="k", now=now)
        _write_artifact(run, "coverage-waiver.json", _waiver_envelope([waiver]))
        return waiver

    def _pending_disposition(self, run: Path, obligation_id: str) -> None:
        _write_artifact(run, "coverage-disposition-ir.json", {
            "artifact_id": "DISP-1",
            "artifact_type": "coverage_disposition_ir",
            "schema_version": "1.0",
            "project_id": "E2E",
            "task_id": "RUN-E2E",
            "source_refs": [{"document": "review"}],
            "created_by": "test",
            "created_at": "2026-12-05T00:00:00Z",
            "version": 1,
            "status": "draft",
            "quality_status": "pending",
            "lineage": [],
            "supersedes": None,
            "dispositions": [{
                "obligation_id": obligation_id,
                "requested_disposition": "pending",
                "rationale": "environment unavailable",
                "question": "when?",
                "owner": "product",
            }],
        })

    def test_check_coverage_applies_verified_waiver_idempotently(self):
        import os

        with tempfile.TemporaryDirectory() as tmp:
            run, ledger = self._run_with_ledger(tmp)
            obligation_id = ledger["obligations"][0]["obligation_id"]
            self._pending_disposition(run, obligation_id)
            self._approve(run, ledger, obligation_id)

            env = {**os.environ, "ATD_LEDGER_KEY": "k"}
            first = run_cli_env(
                "check-coverage", "--run-dir", str(run), "--json", env=env
            )
            self.assertEqual(first.returncode, 1, first.stderr)
            summary = json.loads(first.stdout)["summary"]
            self.assertEqual(summary["waived"], 1)

            # 状态已变为 waived；摘要不含 status，重复运行不得误判过期。
            second = run_cli_env(
                "check-coverage", "--run-dir", str(run), "--json", env=env
            )
            summary = json.loads(second.stdout)["summary"]
            self.assertEqual(summary["waived"], 1)
            self.assertEqual(summary["stale"], 0)

    def test_check_coverage_fails_closed_without_key(self):
        import os

        with tempfile.TemporaryDirectory() as tmp:
            run, ledger = self._run_with_ledger(tmp)
            obligation_id = ledger["obligations"][0]["obligation_id"]
            self._pending_disposition(run, obligation_id)
            self._approve(run, ledger, obligation_id)
            env = {
                key: value for key, value in os.environ.items()
                if key != "ATD_LEDGER_KEY"
            }
            result = run_cli_env(
                "check-coverage", "--run-dir", str(run), env=env
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("ATD_LEDGER_KEY", result.stderr)

    def test_waiver_without_prior_disposition_is_not_applied(self):
        import os

        with tempfile.TemporaryDirectory() as tmp:
            run, ledger = self._run_with_ledger(tmp)
            obligation_id = ledger["obligations"][0]["obligation_id"]
            self._approve(run, ledger, obligation_id)
            env = {**os.environ, "ATD_LEDGER_KEY": "k"}
            result = run_cli_env(
                "check-coverage", "--run-dir", str(run), "--json", env=env
            )
            summary = json.loads(result.stdout)["summary"]
            self.assertEqual(summary["waived"], 0)

    def test_source_change_invalidates_waived_obligation(self):
        import os

        with tempfile.TemporaryDirectory() as tmp:
            run, ledger = self._run_with_ledger(tmp)
            obligation_id = ledger["obligations"][0]["obligation_id"]
            self._pending_disposition(run, obligation_id)
            self._approve(run, ledger, obligation_id)
            env = {**os.environ, "ATD_LEDGER_KEY": "k"}
            run_cli_env(
                "check-coverage", "--run-dir", str(run), "--json", env=env
            )

            requirement_path = run / "artifacts/requirement-ir.json"
            requirement = json.loads(requirement_path.read_text(encoding="utf-8"))
            requirement["content_hash"] = "sha256:" + "f" * 64
            requirement_path.write_text(
                json.dumps(requirement, ensure_ascii=False), encoding="utf-8"
            )
            result = run_cli_env(
                "check-coverage", "--run-dir", str(run), "--json", env=env
            )
            summary = json.loads(result.stdout)["summary"]
            self.assertGreaterEqual(summary["stale"], 1)
            self.assertEqual(summary["waived"], 0)
