#!/usr/bin/env python3
"""Check a run directory against the M0 conformance invariants."""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.common import load_json
from tools.atd.gate import check_gate
from tools.atd.traceability import build_traceability
from tools.atd.validate import schema_for_artifact, validate_artifact

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS_DIR = ROOT / "schemas"
INVARIANTS = ROOT / "conformance" / "expected" / "invariants.json"


def load_artifacts(run_dir: Path) -> dict[str, dict]:
    artifacts: dict[str, dict] = {}
    for path in sorted((run_dir / "artifacts").glob("*.json")):
        try:
            data = load_json(path)
        except Exception:
            continue
        artifact_type = data.get("artifact_type")
        if artifact_type and artifact_type != "traceability":
            artifacts.setdefault(artifact_type, data)
    return artifacts


OBLIGATION_STATUSES = (
    "uncovered",
    "point_covered",
    "covered",
    "not_applicable_proposed",
    "not_applicable",
    "pending",
    "waived",
    "stale",
)
HIGH_RISK = {"CRITICAL", "HIGH"}


def _obligations(ledger: dict) -> list[dict]:
    rows = ledger.get("obligations")
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _obligation_id(obligation: dict) -> str:
    return str(obligation.get("obligation_id") or "<unknown>")


def _check_summary_counts(ledger: dict, obligations: list[dict]) -> list[str]:
    summary = ledger.get("summary")
    if not isinstance(summary, dict):
        return []
    problems: list[str] = []
    counts = Counter(str(row.get("status") or "") for row in obligations)
    counts["total"] = len(obligations)
    for key in ("total", *OBLIGATION_STATUSES):
        if key not in summary:
            continue
        if summary.get(key) != counts.get(key, 0):
            problems.append(
                f"coverage: summary.{key}={summary.get(key)} "
                f"!= detail={counts.get(key, 0)}"
            )

    def check_breakdown(name: str, field: str) -> None:
        breakdown = summary.get(name)
        if not isinstance(breakdown, dict):
            return
        actual = Counter(str(row.get(field) or "") for row in obligations)
        for key, bucket in breakdown.items():
            if not isinstance(bucket, dict):
                continue
            if bucket.get("total") != actual.get(key, 0):
                problems.append(
                    f"coverage: summary.{name}.{key}.total="
                    f"{bucket.get('total')} != detail={actual.get(key, 0)}"
                )

    check_breakdown("by_family", "family")
    check_breakdown("by_risk_tier", "risk_level")
    return problems


def check_coverage_invariants(
    artifacts: dict[str, dict], invariants: dict
) -> list[str]:
    """校验覆盖义务台账一致性；没有台账时视为不适用。"""
    config = invariants.get("coverage")
    if not isinstance(config, dict):
        return []
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        return []

    obligations = _obligations(ledger)
    problems: list[str] = []

    if config.get("require_no_high_risk_uncovered_or_stale"):
        for obligation in obligations:
            if (
                obligation.get("risk_level") in HIGH_RISK
                and obligation.get("status") in {"uncovered", "stale"}
            ):
                problems.append(
                    "coverage: "
                    f"{_obligation_id(obligation)} "
                    f"{obligation.get('risk_level')} obligation is "
                    f"{obligation.get('status')}"
                )

    if config.get("require_covered_has_case_evidence"):
        for obligation in obligations:
            if obligation.get("status") != "covered":
                continue
            covered_by = obligation.get("covered_by")
            covered_by = covered_by if isinstance(covered_by, dict) else {}
            if not covered_by.get("test_case_ids"):
                problems.append(
                    "coverage: "
                    f"{_obligation_id(obligation)} covered without case evidence"
                )

    if config.get("require_high_risk_na_has_waiver"):
        for obligation in obligations:
            if obligation.get("risk_level") not in HIGH_RISK:
                continue
            status = obligation.get("status")
            if status not in {"not_applicable", "not_applicable_proposed"}:
                continue
            disposition = obligation.get("disposition")
            disposition = (
                disposition if isinstance(disposition, dict) else {}
            )
            has_waiver = bool(
                disposition.get("waiver_id")
                or disposition.get("approved_by")
            )
            confirmed = disposition.get("confirmed") is True
            if status == "not_applicable_proposed" and not has_waiver:
                problems.append(
                    "coverage: "
                    f"{_obligation_id(obligation)} high-risk N/A "
                    "without approved waiver"
                )
            elif status == "not_applicable" and not (confirmed or has_waiver):
                problems.append(
                    "coverage: "
                    f"{_obligation_id(obligation)} high-risk N/A "
                    "is not confirmed"
                )

    if config.get("require_no_high_risk_pending"):
        for obligation in obligations:
            if (
                obligation.get("risk_level") in HIGH_RISK
                and obligation.get("status") == "pending"
            ):
                problems.append(
                    "coverage: "
                    f"{_obligation_id(obligation)} "
                    f"{obligation.get('risk_level')} obligation is pending"
                )

    if config.get("require_unique_obligation_ids"):
        ids = [_obligation_id(obligation) for obligation in obligations]
        for obligation_id, count in Counter(ids).items():
            if count > 1:
                problems.append(
                    f"coverage: duplicate obligation_id {obligation_id} "
                    f"({count})"
                )

    if config.get("require_summary_matches_details"):
        problems.extend(_check_summary_counts(ledger, obligations))

    return problems


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True)
    args = parser.parse_args()

    run_dir = Path(args.run_dir)
    invariants = load_json(INVARIANTS)
    artifacts = load_artifacts(run_dir)
    problems: list[str] = []

    for artifact_type in invariants["required_artifacts"]:
        if artifact_type not in artifacts:
            problems.append(f"missing artifact: {artifact_type}")

    for artifact_type, data in artifacts.items():
        try:
            schema = schema_for_artifact(artifact_type, SCHEMAS_DIR)
        except ValueError as exc:
            problems.append(str(exc))
            continue
        for error in validate_artifact(data, schema, SCHEMAS_DIR):
            problems.append(f"{artifact_type}: {error}")

    traceability = build_traceability(artifacts)
    if invariants["traceability"].get("require_no_orphan_cases"):
        for case_id in traceability["orphans"]["test_cases"]:
            problems.append(f"orphan test case: {case_id}")

    problems.extend(check_coverage_invariants(artifacts, invariants))

    g1 = check_gate("G1", artifacts)
    if g1["status"] != invariants["expected_gate_g1"]:
        problems.append(
            f"G1 expected {invariants['expected_gate_g1']}, got {g1['status']}"
        )

    result = {
        "fixture": invariants["fixture_id"],
        "run_dir": str(run_dir),
        "g1": g1["status"],
        "traceability": traceability["coverage"],
        "problems": problems,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not problems else 1


if __name__ == "__main__":
    raise SystemExit(main())
