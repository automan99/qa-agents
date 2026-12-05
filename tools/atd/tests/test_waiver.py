"""人工签名豁免模块与 approve-waiver CLI 测试。"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from tools.atd.waiver import (
    MISSING_KEY_MESSAGE,
    create_waiver,
    verify_waiver,
    waiver_digest,
)

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
_NOW = datetime.now(timezone.utc).replace(microsecond=0)
NOW = _NOW.strftime("%Y-%m-%dT%H:%M:%SZ")


def ts(days: int) -> str:
    return (_NOW + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def ledger(risk="HIGH", status="pending"):
    return {
        "obligations": [{
            "obligation_id": "COB-1",
            "risk_level": risk,
            "status": status,
        }],
        "summary": {},
        "gaps": [],
    }


def request(**overrides):
    data = {
        "waiver_id": "WVR-1", "obligation_id": "COB-1", "risk_level": "HIGH",
        "reason_code": "environment_unavailable", "rationale": "no env",
        "residual_risk": "timeout unverified",
        "residual_risk_owner": "owner@example.com",
        "compensating_verification": [{
            "type": "contract_test", "description": "mapping",
            "evidence_ref": "TC-1",
        }],
        "remediation_plan": {"description": "add env", "target_date": "2027-01-01"},
        "approved_by": ["qa@example.com"],
        "approved_at": NOW,
        "expires_at": ts(30),
    }
    data.update(overrides)
    return data


def run_cli(*args, env=None):
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
        env=env,
    )


class WaiverTest(unittest.TestCase):
    def test_missing_residual_owner_is_rejected(self):
        with self.assertRaises(ValueError):
            create_waiver(request(residual_risk_owner=""), ledger(), key="k", now=NOW)

    def test_critical_requires_two_approvers_and_short_expiry(self):
        with self.assertRaises(ValueError):
            create_waiver(request(risk_level="CRITICAL"), ledger("CRITICAL"), key="k", now=NOW)

    def test_signed_waiver_verifies(self):
        waiver = create_waiver(request(), ledger(), key="k", now=NOW)
        self.assertEqual(verify_waiver(waiver, ledger(), key="k", now=NOW), [])

    def test_tampered_digest_fails(self):
        waiver = create_waiver(request(), ledger(), key="k", now=NOW)
        other = {"obligations": [{"obligation_id": "COB-2"}], "summary": {}}
        self.assertTrue(verify_waiver(waiver, other, key="k", now=NOW))

    def test_waiver_digest_is_order_independent(self):
        first = {
            "obligations": [
                {"obligation_id": "A", "status": "pending", "risk_level": "HIGH"},
                {"obligation_id": "B", "status": "covered", "risk_level": "LOW"},
            ]
        }
        second = {"obligations": list(reversed(first["obligations"]))}
        self.assertEqual(waiver_digest(first), waiver_digest(second))
        self.assertNotEqual(
            waiver_digest(first),
            waiver_digest({"obligations": []}),
        )

    def test_expiry_cap_rejects_high_beyond_30_days(self):
        with self.assertRaises(ValueError):
            create_waiver(
                request(expires_at=ts(31)), ledger(), key="k"
            )

    def test_critical_cap_is_14_days(self):
        waiver = create_waiver(
            request(
                risk_level="CRITICAL",
                approved_by=["qa@example.com", "release@example.com"],
                expires_at=ts(14),
            ),
            ledger("CRITICAL"),
            key="k",
            now=NOW,
        )
        self.assertEqual(verify_waiver(waiver, ledger("CRITICAL"), key="k", now=NOW), [])
        with self.assertRaises(ValueError):
            create_waiver(
                request(
                    risk_level="CRITICAL",
                    approved_by=["qa@example.com", "release@example.com"],
                    expires_at=ts(15),
                ),
                ledger("CRITICAL"),
                key="k",
            )

    def test_owner_cannot_approve(self):
        with self.assertRaises(ValueError):
            create_waiver(
                request(approved_by=["owner@example.com"]), ledger(), key="k"
            )

    def test_designer_cannot_approve(self):
        with self.assertRaises(ValueError):
            create_waiver(
                request(designed_by="qa@example.com"), ledger(), key="k"
            )

    def test_tampered_signature_fails(self):
        waiver = create_waiver(request(), ledger(), key="k", now=NOW)
        waiver["approved_by"] = ["other@example.com"]
        self.assertTrue(verify_waiver(waiver, ledger(), key="k", now=NOW))

    def test_missing_key_cannot_verify_signature(self):
        waiver = create_waiver(request(), ledger(), key="k", now=NOW)
        errors = verify_waiver(waiver, ledger(), key=None)
        self.assertIn(MISSING_KEY_MESSAGE, errors)

    def test_expired_waiver_fails(self):
        waiver = create_waiver(
            request(
                approved_at="2020-01-01T00:00:00Z",
                expires_at="2020-01-15T00:00:00Z",
            ),
            ledger(),
            key="k",
            now="2020-01-01T00:00:00Z",
        )
        self.assertTrue(
            verify_waiver(
                waiver, ledger(), key="k", now="2020-02-01T00:00:00Z"
            )
        )

    def test_compensating_verification_needs_reference(self):
        with self.assertRaises(ValueError):
            create_waiver(
                request(compensating_verification=[{
                    "type": "contract_test",
                    "description": "mapping",
                }]),
                ledger(),
                key="k",
                now=NOW,
            )


class ApproveWaiverCliTest(unittest.TestCase):
    def _run_dir(self, root: Path) -> Path:
        run = root / "run"
        (run / "artifacts").mkdir(parents=True)
        (run / "run.json").write_text(
            json.dumps({"run_id": "R1", "project_id": "P1"}),
            encoding="utf-8",
        )
        (run / "artifacts" / "coverage-obligation-ir.json").write_text(
            json.dumps({
                "artifact_type": "coverage_obligation_ir",
                **ledger(),
            }),
            encoding="utf-8",
        )
        return run

    def test_missing_key_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(Path(tmp))
            request_path = Path(tmp) / "request.json"
            request_path.write_text(json.dumps(request()), encoding="utf-8")
            env = {
                key: value for key, value in os.environ.items()
                if key != "ATD_LEDGER_KEY"
            }
            result = run_cli(
                "approve-waiver", "--run-dir", str(run),
                "--input", str(request_path), env=env,
            )
            self.assertEqual(result.returncode, 1)
            self.assertFalse((run / "artifacts" / "coverage-waiver.json").exists())

    def test_writes_signed_coverage_waiver(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(Path(tmp))
            request_path = Path(tmp) / "request.json"
            request_path.write_text(json.dumps(request()), encoding="utf-8")
            env = dict(os.environ, ATD_LEDGER_KEY="operator-key")
            result = run_cli(
                "approve-waiver", "--run-dir", str(run),
                "--input", str(request_path), env=env,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            output = run / "artifacts" / "coverage-waiver.json"
            self.assertTrue(output.exists())
            artifact = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(artifact["artifact_type"], "coverage_waiver")
            self.assertEqual(
                verify_waiver(
                    artifact["waivers"][0], ledger(), key="operator-key",
                    now=NOW,
                ),
                [],
            )

    def test_invalid_request_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(Path(tmp))
            request_path = Path(tmp) / "request.json"
            request_path.write_text(
                json.dumps(request(residual_risk_owner="")), encoding="utf-8"
            )
            env = dict(os.environ, ATD_LEDGER_KEY="operator-key")
            result = run_cli(
                "approve-waiver", "--run-dir", str(run),
                "--input", str(request_path), env=env,
            )
            self.assertEqual(result.returncode, 1)
            self.assertFalse((run / "artifacts" / "coverage-waiver.json").exists())

    def test_two_invocations_preserve_waiver_registry(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = self._run_dir(Path(tmp))
            env = dict(os.environ, ATD_LEDGER_KEY="operator-key")
            first = Path(tmp) / "first.json"
            first.write_text(json.dumps(request()), encoding="utf-8")
            second = Path(tmp) / "second.json"
            second.write_text(
                json.dumps(request(waiver_id="WVR-2")), encoding="utf-8"
            )
            for path in (first, second):
                result = run_cli(
                    "approve-waiver", "--run-dir", str(run),
                    "--input", str(path), env=env,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
            artifact = json.loads(
                (run / "artifacts" / "coverage-waiver.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                [row["waiver_id"] for row in artifact["waivers"]],
                ["WVR-1", "WVR-2"],
            )
            self.assertEqual(artifact["version"], 2)

            duplicate = run_cli(
                "approve-waiver", "--run-dir", str(run),
                "--input", str(first), env=env,
            )
            self.assertEqual(duplicate.returncode, 1)
            artifact = json.loads(
                (run / "artifacts" / "coverage-waiver.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                [row["waiver_id"] for row in artifact["waivers"]],
                ["WVR-1", "WVR-2"],
            )


if __name__ == "__main__":
    unittest.main()
