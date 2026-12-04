"""按质量阈值评估一次运行。"""
from __future__ import annotations

import json
from pathlib import Path

from .artifacts import load_run_artifacts
from .metrics import compute_design_metrics
from .traceability import build_traceability

_CHECKS = (
    ("requirement_coverage", "requirement_coverage_min", "min"),
    ("test_point_coverage", "test_point_coverage_min", "min"),
    ("business_rule_coverage", "business_rule_coverage_min", "min"),
    ("acceptance_criteria_coverage", "acceptance_criteria_coverage_min", "min"),
    ("duplicate_rate", "duplicate_rate_max", "max"),
    ("unsupported_assumption_rate", "unsupported_assumption_rate_max", "max"),
    ("traceability_completeness", "traceability_completeness_min", "min"),
    (
        "obligation_disposition_completeness",
        "obligation_disposition_completeness_min",
        "min",
    ),
    ("obligation_evidence_coverage", "obligation_evidence_coverage_min", "min"),
    (
        "critical_obligation_evidence_coverage",
        "critical_obligation_evidence_coverage_min",
        "min",
    ),
    ("risk_closure_weighted", "risk_closure_min", "min"),
    (
        "case_quality_machine_checks_pass_rate",
        "case_quality_machine_checks_min",
        "min",
    ),
)


def _load_run(run_dir: Path) -> dict:
    path = Path(run_dir) / "run.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _requires_ledger(run: dict, artifacts: dict) -> bool:
    profile = run.get("coverage_profile") if isinstance(run, dict) else None
    if profile == "legacy":
        return False
    if profile:
        return True
    test_case_ir = artifacts.get("test_case_ir")
    return (
        isinstance(test_case_ir, dict)
        and str(test_case_ir.get("schema_version")) == "2.0"
    )


def evaluate_run(run_dir: Path, thresholds: dict) -> dict:
    run_dir = Path(run_dir)
    artifacts = load_run_artifacts(run_dir)
    run = _load_run(run_dir)
    if run:
        # 指标需要 coverage_profile 判断缺失台账是否属于 v2 缺口。
        artifacts["run"] = run
    traceability = build_traceability(artifacts)
    metrics = compute_design_metrics(artifacts, traceability)

    failures: list[str] = []
    for artifact_type in thresholds.get("required_artifacts", []) or []:
        if artifact_type not in artifacts:
            failures.append(f"缺少产物：{artifact_type}")
    if (
        _requires_ledger(run, artifacts)
        and not isinstance(artifacts.get("coverage_obligation_ir"), dict)
    ):
        failures.append(
            "缺少产物：coverage_obligation_ir"
            "（obligation-v1 运行必须提供覆盖义务台账）"
        )

    for metric_name, threshold_key, direction in _CHECKS:
        if threshold_key not in thresholds:
            continue
        value = metrics.get(metric_name, 0.0)
        limit = thresholds[threshold_key]
        if direction == "min" and value < limit:
            failures.append(f"{metric_name}: {value} < {limit}")
        elif direction == "max" and value > limit:
            failures.append(f"{metric_name}: {value} > {limit}")

    return {
        "run_dir": str(run_dir),
        "status": "pass" if not failures else "fail",
        "metrics": metrics,
        "thresholds": thresholds,
        "failures": failures,
    }
