"""按质量阈值评估一次运行。"""
from __future__ import annotations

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
    ("risk_coverage_weighted", "risk_coverage_min", "min"),
    (
        "case_quality_machine_checks_pass_rate",
        "case_quality_machine_checks_min",
        "min",
    ),
)


def evaluate_run(run_dir: Path, thresholds: dict) -> dict:
    run_dir = Path(run_dir)
    artifacts = load_run_artifacts(run_dir)
    traceability = build_traceability(artifacts)
    metrics = compute_design_metrics(artifacts, traceability)

    failures: list[str] = []
    for artifact_type in thresholds.get("required_artifacts", []) or []:
        if artifact_type not in artifacts:
            failures.append(f"缺少产物：{artifact_type}")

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
