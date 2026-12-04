"""把受影响资产组织成按模块划分的增量设计工作。"""
from __future__ import annotations


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def build_change_plan(impact: dict, artifacts: dict) -> dict:
    cases = {
        case["case_id"]: case
        for case in _rows(artifacts, "test_case_ir", "test_cases")
        if case.get("case_id")
    }
    points = {
        point["id"]: point
        for point in _rows(artifacts, "test_point_ir", "test_points")
        if point.get("id")
    }

    modules: dict[str, dict] = {}
    for affected in impact.get("affected_assets", []) or []:
        if not isinstance(affected, dict):
            continue
        asset_id = affected.get("asset_id")
        if not asset_id:
            continue

        module = "unassigned"
        case_ids: list[str] = []
        point_ids: list[str] = []

        if asset_id in cases:
            module = cases[asset_id].get("module") or module
            case_ids.append(asset_id)
        elif asset_id in points:
            module = points[asset_id].get("module") or module
            point_ids.append(asset_id)
        else:
            for case_id, case in cases.items():
                related = set(case.get("requirement_ids", []) or []) | set(
                    case.get("rule_ids", []) or []
                )
                if asset_id in related:
                    module = case.get("module") or module
                    case_ids.append(case_id)

        entry = modules.setdefault(
            module,
            {
                "module": module,
                "asset_ids": [],
                "case_ids": [],
                "test_point_ids": [],
                "max_impact_level": "LOW",
            },
        )
        if asset_id not in entry["asset_ids"]:
            entry["asset_ids"].append(asset_id)
        for case_id in case_ids:
            if case_id not in entry["case_ids"]:
                entry["case_ids"].append(case_id)
        for point_id in point_ids:
            if point_id not in entry["test_point_ids"]:
                entry["test_point_ids"].append(point_id)
        level = affected.get("impact_level", "LOW")
        order = {"NONE": 0, "LOW": 1, "MEDIUM": 2, "HIGH": 3, "CRITICAL": 4}
        if order.get(level, 0) > order.get(entry["max_impact_level"], 0):
            entry["max_impact_level"] = level

    return {"modules": modules}
