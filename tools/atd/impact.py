"""沿可追溯性图做有界影响传播。"""
from __future__ import annotations

import json

from .common import sha256_text
from .lifecycle import seal_artifact


def _modules(assets: dict) -> dict[str, str]:
    modules: dict[str, str] = {}
    for point in assets.get("test_point_ir", {}).get("test_points", []) or []:
        if isinstance(point, dict) and point.get("id") and point.get("module"):
            modules[point["id"]] = point["module"]
    for case in assets.get("test_case_ir", {}).get("test_cases", []) or []:
        if isinstance(case, dict) and case.get("case_id") and case.get("module"):
            modules[case["case_id"]] = case["module"]
    for requirement in assets.get("requirement_ir", {}).get("requirements", []) or []:
        if (
            isinstance(requirement, dict)
            and requirement.get("id")
            and requirement.get("module")
        ):
            modules[requirement["id"]] = requirement["module"]
    return modules


def _impact_type(change_type: str) -> str:
    if change_type == "DELETE":
        return "OBSOLETE"
    if change_type in ("ADD", "SPLIT", "MERGE"):
        return "ADD_REQUIRED"
    return "MODIFY"


def _impact_level(depth: int) -> str:
    if depth <= 1:
        return "HIGH"
    if depth == 2:
        return "MEDIUM"
    return "LOW"


def _propagate_single(
    root: str,
    reverse: dict[str, list[str]],
    modules: dict[str, str],
    max_depth: int,
) -> tuple[dict[str, int], dict[str, list[str]]]:
    depths: dict[str, int] = {root: 0}
    paths: dict[str, list[str]] = {root: [root]}
    queue: list[str] = [root]

    while queue:
        current = queue.pop(0)
        if depths[current] >= max_depth:
            continue
        current_module = modules.get(current)
        for dependent in reverse.get(current, []):
            if dependent in depths:
                continue
            dependent_module = modules.get(dependent)
            if (
                current_module
                and dependent_module
                and current_module != dependent_module
            ):
                continue
            depths[dependent] = depths[current] + 1
            paths[dependent] = paths[current] + [dependent]
            queue.append(dependent)

    return depths, paths


def propagate_impact(
    change_ir: dict,
    traceability: dict,
    assets: dict,
    max_depth: int = 3,
) -> dict:
    changes = change_ir.get("changes", [])
    if not isinstance(changes, list) or not changes:
        return {
            "change_id": None,
            "change_ids": [],
            "max_depth": max_depth,
            "affected_assets": [],
        }

    reverse: dict[str, list[str]] = {}
    for edge in traceability.get("edges", []) or []:
        if not isinstance(edge, dict):
            continue
        source = edge.get("from")
        target = edge.get("to")
        if source and target:
            reverse.setdefault(target, []).append(source)

    modules = _modules(assets)
    merged: dict[str, dict] = {}
    change_ids: list[str] = []

    for change in changes:
        if not isinstance(change, dict):
            continue
        root = change.get("entity_id")
        if not root:
            continue
        change_id = change.get("change_id")
        if change_id:
            change_ids.append(change_id)
        depths, paths = _propagate_single(root, reverse, modules, max_depth)
        change_type = change.get("change_type", "MODIFY")
        for asset_id, depth in depths.items():
            if asset_id == root:
                continue
            existing = merged.get(asset_id)
            if existing and existing["depth"] <= depth:
                continue
            merged[asset_id] = {
                "depth": depth,
                "path": paths[asset_id],
                "change_type": change_type,
            }

    affected: list[dict] = []
    for asset_id, info in merged.items():
        affected.append(
            {
                "asset_id": asset_id,
                "impact_type": _impact_type(info["change_type"]),
                "impact_level": _impact_level(info["depth"]),
                "reason": f"经可追溯性传播，受影响深度为 {info['depth']}",
                "path": info["path"],
            }
        )

    first_change = changes[0] if isinstance(changes[0], dict) else {}
    return {
        "change_id": first_change.get("change_id"),
        "change_ids": change_ids,
        "max_depth": max_depth,
        "affected_assets": affected,
    }


def build_impact_ir(
    change_ir: dict,
    traceability: dict,
    assets: dict,
    project_id: str = "UNKNOWN",
    task_id: str = "UNKNOWN",
    created_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    result = propagate_impact(change_ir, traceability, assets)
    change_id = result.get("change_id") or "CHG-UNKNOWN"
    return seal_artifact(
        {
            "artifact_id": f"IMP-IR-{change_id}",
        "artifact_type": "impact_ir",
        "schema_version": "1.0",
        "project_id": project_id,
        "task_id": task_id,
        "source_refs": [{"artifact": change_id}],
        "created_by": "atd-tool-plane",
        "created_at": created_at,
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(result["affected_assets"], ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "impact_id": f"IMP-{change_id}",
        "change_id": change_id,
        "affected_assets": result["affected_assets"],
        }
    )
