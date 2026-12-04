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


def _status_counts(rows: list[dict]) -> dict[str, int]:
    counts = {status: 0 for status in OBLIGATION_STATUSES}
    counts["total"] = len(rows)
    for row in rows:
        status = row.get("status")
        if status in counts:
            counts[status] += 1
    return counts


def _expected_bucket(rows: list[dict]) -> dict[str, int]:
    counts = _status_counts(rows)
    counts["applicable"] = (
        counts["total"] - counts["not_applicable"] - counts["waived"]
    )
    return counts


def _compare_bucket(
    label: str, declared, expected: dict[str, int], problems: list[str]
) -> None:
    if not isinstance(declared, dict):
        problems.append(f"coverage: missing summary.{label}")
        return
    for field in ("total", *OBLIGATION_STATUSES, "applicable"):
        if field not in declared:
            problems.append(f"coverage: summary.{label}.{field} missing")
        elif declared.get(field) != expected[field]:
            problems.append(
                f"coverage: summary.{label}.{field}={declared.get(field)} "
                f"!= detail={expected[field]}"
            )


def _check_summary_counts(ledger: dict, obligations: list[dict]) -> list[str]:
    """重算完整 summary 并与台账声明逐项比较；缺失桶同样视为不一致。"""
    summary = ledger.get("summary")
    if not isinstance(summary, dict):
        return ["coverage: missing summary"]
    problems: list[str] = []

    expected = _status_counts(obligations)
    for key in ("total", *OBLIGATION_STATUSES):
        if key not in summary:
            problems.append(f"coverage: summary.{key} missing")
        elif summary.get(key) != expected[key]:
            problems.append(
                f"coverage: summary.{key}={summary.get(key)} "
                f"!= detail={expected[key]}"
            )

    by_disposition = summary.get("by_disposition")
    if not isinstance(by_disposition, dict):
        problems.append("coverage: missing summary.by_disposition")
    else:
        for status in OBLIGATION_STATUSES:
            if status not in by_disposition:
                problems.append(
                    f"coverage: summary.by_disposition.{status} missing"
                )
            elif by_disposition.get(status) != expected[status]:
                problems.append(
                    f"coverage: summary.by_disposition.{status}="
                    f"{by_disposition.get(status)} != detail={expected[status]}"
                )
        for key in by_disposition:
            if key not in OBLIGATION_STATUSES and by_disposition.get(key) != 0:
                problems.append(
                    f"coverage: unexpected summary.by_disposition.{key}"
                )

    def check_breakdown(name: str, field: str) -> None:
        breakdown = summary.get(name)
        if not isinstance(breakdown, dict):
            problems.append(f"coverage: missing summary.{name}")
            return
        grouped: dict[str, list[dict]] = {}
        for row in obligations:
            grouped.setdefault(str(row.get(field) or ""), []).append(row)
        for key, rows in grouped.items():
            if key not in breakdown:
                problems.append(f"coverage: missing summary.{name}.{key}")
                continue
            _compare_bucket(
                f"{name}.{key}", breakdown.get(key), _expected_bucket(rows),
                problems,
            )
        for key in breakdown:
            if key not in grouped:
                problems.append(f"coverage: unexpected summary.{name}.{key}")

    check_breakdown("by_family", "family")
    check_breakdown("by_risk_tier", "risk_level")
    return problems


def _coverage_profile(artifacts: dict) -> str | None:
    """读取显式覆盖 profile；兼容直接字段与 run 元数据包裹。"""
    value = artifacts.get("coverage_profile")
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        profile = value.get("coverage_profile") or value.get("profile")
        if isinstance(profile, str):
            return profile
    for key in ("run", "run_manifest", "run_json", "run_metadata"):
        row = artifacts.get(key)
        if isinstance(row, dict) and isinstance(
            row.get("coverage_profile"), str
        ):
            return row["coverage_profile"]
    return None


def check_coverage_invariants(
    artifacts: dict[str, dict], invariants: dict
) -> list[str]:
    """校验覆盖义务台账一致性；legacy 或没有台账时视为不适用。"""
    config = invariants.get("coverage")
    if not isinstance(config, dict):
        return []
    if _coverage_profile(artifacts) == "legacy":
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
    run_path = run_dir / "run.json"
    run_metadata = None
    if run_path.is_file():
        try:
            run_metadata = load_json(run_path)
        except (OSError, ValueError):
            run_metadata = None
    gate_artifacts = dict(artifacts)
    if isinstance(run_metadata, dict):
        # 让门禁和覆盖不变量读取 run.json 的 coverage_profile。
        gate_artifacts["run"] = run_metadata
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

    problems.extend(check_coverage_invariants(gate_artifacts, invariants))

    g1 = check_gate("G1", gate_artifacts)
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
