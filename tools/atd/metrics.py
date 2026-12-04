"""确定性的设计与变更质量指标。"""
from __future__ import annotations

from collections import Counter


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _ratio(numerator: int, denominator: int) -> float:
    if denominator <= 0:
        return 0.0
    return round(numerator / denominator, 4)


def compute_design_metrics(artifacts: dict, traceability: dict) -> dict:
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    rules = _rows(artifacts, "business_rule_ir", "rules")
    points = _rows(artifacts, "test_point_ir", "test_points")
    cases = _rows(artifacts, "test_case_ir", "test_cases")

    requirement_ids = {row["id"] for row in requirements if row.get("id")}
    rule_ids = {row["id"] for row in rules if row.get("id")}
    point_ids = {row["id"] for row in points if row.get("id")}

    covered_rule_ids: set[str] = set()
    for point in points:
        for rule_id in point.get("rule_ids", []) or []:
            if rule_id in rule_ids:
                covered_rule_ids.add(rule_id)

    covered_point_ids: set[str] = set()
    for case in cases:
        for point_id in case.get("test_point_ids", []) or []:
            if point_id in point_ids:
                covered_point_ids.add(point_id)

    coverage = traceability.get("coverage", {}) if isinstance(traceability, dict) else {}
    requirement_total = coverage.get("requirements", {}).get(
        "total", len(requirement_ids)
    )
    requirement_covered = coverage.get("requirements", {}).get("covered", 0)
    point_total = coverage.get("test_points", {}).get("total", len(point_ids))
    point_covered = coverage.get("test_points", {}).get("covered", 0)

    acceptance_covered = sum(
        1 for requirement in requirements if requirement.get("acceptance_criteria")
    )
    duplicate_count = len(cases) - len(
        {case.get("case_id") for case in cases if case.get("case_id")}
    )
    unsupported_assumptions = sum(
        1
        for requirement in requirements
        if requirement.get("status") == "active"
        and requirement.get("trust_level")
        in ("ai_inference", "pending_assumption")
    )

    nodes = traceability.get("nodes", []) if isinstance(traceability, dict) else []
    orphans = traceability.get("orphans", {}) if isinstance(traceability, dict) else {}
    orphan_count = sum(
        len(value) for value in orphans.values() if isinstance(value, list)
    )
    total_nodes = len(nodes) if nodes else (
        len(requirement_ids) + len(rule_ids) + len(point_ids) + len(cases)
    )
    traceability_completeness = (
        round(1 - orphan_count / total_nodes, 4) if total_nodes else 1.0
    )

    return {
        "requirement_coverage": _ratio(requirement_covered, requirement_total),
        "test_point_coverage": _ratio(point_covered, point_total),
        "business_rule_coverage": _ratio(len(covered_rule_ids), len(rule_ids)),
        "acceptance_criteria_coverage": _ratio(
            acceptance_covered, len(requirements)
        ),
        "duplicate_rate": _ratio(duplicate_count, len(cases)),
        "unsupported_assumption_rate": _ratio(
            unsupported_assumptions, len(requirements)
        ),
        "traceability_completeness": traceability_completeness,
        "counts": {
            "requirements": len(requirements),
            "business_rules": len(rules),
            "test_points": len(points),
            "test_cases": len(cases),
        },
    }


def compute_change_metrics(change_set: dict, impact: dict) -> dict:
    changes = change_set.get("changes", []) if isinstance(change_set, dict) else []
    affected = impact.get("affected_assets", []) if isinstance(impact, dict) else []

    action_counts = Counter(
        item.get("action", "UNKNOWN")
        for item in changes
        if isinstance(item, dict)
    )
    impact_level_counts = Counter(
        item.get("impact_level", "UNKNOWN")
        for item in affected
        if isinstance(item, dict)
    )

    return {
        "action_counts": dict(action_counts),
        "impact_level_counts": dict(impact_level_counts),
        "affected_assets": len(affected),
        "changes": len(changes),
    }
