"""构建需求到用例的可追溯性图和覆盖率。"""
from __future__ import annotations

from typing import Any, Iterable

from .common import utc_now

REL_DERIVED_FROM = "DERIVED_FROM"
REL_COVERED_BY = "COVERED_BY"
REL_VALIDATED_BY = "VALIDATED_BY"


def _rows(artifacts: dict[str, dict], artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _unique(items: Iterable[Any]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item is None:
            continue
        text = str(item)
        if text in seen:
            continue
        seen.add(text)
        result.append(text)
    return result


def build_traceability(
    artifacts: dict[str, dict],
    generated_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    rules = _rows(artifacts, "business_rule_ir", "rules")
    points = _rows(artifacts, "test_point_ir", "test_points")
    cases = _rows(artifacts, "test_case_ir", "test_cases")

    requirement_ids = {row["id"] for row in requirements if row.get("id")}
    rule_ids = {row["id"] for row in rules if row.get("id")}
    point_ids = {row["id"] for row in points if row.get("id")}
    case_ids = {row.get("case_id") for row in cases if row.get("case_id")}

    nodes: list[dict] = []
    for rid in sorted(requirement_ids):
        nodes.append({"id": rid, "type": "requirement"})
    for rid in sorted(rule_ids):
        nodes.append({"id": rid, "type": "business_rule"})
    for rid in sorted(point_ids):
        nodes.append({"id": rid, "type": "test_point"})
    for rid in sorted(case_ids):
        nodes.append({"id": rid, "type": "test_case"})

    edges: list[dict] = []
    edge_keys: set[tuple[str, str, str]] = set()

    def add_edge(source: str | None, target: str | None, relation: str) -> None:
        if not source or not target:
            return
        key = (source, target, relation)
        if key in edge_keys:
            return
        edge_keys.add(key)
        edges.append({"from": source, "to": target, "relation": relation})

    orphan_rules: list[str] = []
    for rule in rules:
        rule_id = rule.get("id")
        for requirement_id in rule.get("requirement_ids", []) or []:
            if requirement_id in requirement_ids:
                add_edge(rule_id, requirement_id, REL_DERIVED_FROM)
            elif rule_id:
                orphan_rules.append(rule_id)

    orphan_points: list[str] = []
    for point in points:
        point_id = point.get("id")
        for requirement_id in point.get("requirement_ids", []) or []:
            if requirement_id in requirement_ids:
                add_edge(point_id, requirement_id, REL_DERIVED_FROM)
            elif point_id:
                orphan_points.append(point_id)
        for rule_id in point.get("rule_ids", []) or []:
            if rule_id in rule_ids:
                add_edge(point_id, rule_id, REL_VALIDATED_BY)
            elif point_id:
                orphan_points.append(point_id)

    orphan_cases: list[str] = []
    for case in cases:
        case_id = case.get("case_id")
        for point_id in case.get("test_point_ids", []) or []:
            if point_id in point_ids:
                add_edge(case_id, point_id, REL_VALIDATED_BY)
            elif case_id:
                orphan_cases.append(case_id)

    covered_requirements: set[str] = set()
    for point in points:
        for requirement_id in point.get("requirement_ids", []) or []:
            if requirement_id in requirement_ids:
                covered_requirements.add(requirement_id)

    covered_points: set[str] = set()
    for case in cases:
        for point_id in case.get("test_point_ids", []) or []:
            if point_id in point_ids:
                covered_points.add(point_id)

    return {
        "generated_at": generated_at,
        "nodes": nodes,
        "edges": edges,
        "coverage": {
            "requirements": {
                "total": len(requirement_ids),
                "covered": len(covered_requirements),
            },
            "test_points": {
                "total": len(point_ids),
                "covered": len(covered_points),
            },
            "test_cases": {"total": len(case_ids)},
        },
        "orphans": {
            "business_rules": _unique(orphan_rules),
            "test_points": _unique(orphan_points),
            "test_cases": _unique(orphan_cases),
        },
        "uncovered_requirements": sorted(requirement_ids - covered_requirements),
        "uncovered_test_points": sorted(point_ids - covered_points),
    }
