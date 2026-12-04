"""根据基线和候选资产映射构建变更集。"""
from __future__ import annotations

import json


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def build_change_set_from_cases(
    baseline_cases: list[dict],
    candidate_cases: list[dict],
    impact: dict,
    base_version: str = "V1",
    target_version: str = "V2",
) -> dict:
    base = {
        case["case_id"]: case
        for case in baseline_cases
        if isinstance(case, dict) and case.get("case_id")
    }
    candidate = {
        case["case_id"]: case
        for case in candidate_cases
        if isinstance(case, dict) and case.get("case_id")
    }
    return build_change_set(base, candidate, impact, base_version, target_version)


def build_change_set(
    base: dict,
    candidate: dict,
    impact: dict,
    base_version: str = "V1",
    target_version: str = "V2",
) -> dict:
    impact_by_asset: dict[str, str] = {}
    for item in impact.get("affected_assets", []) or []:
        if isinstance(item, dict) and item.get("asset_id"):
            impact_by_asset[item["asset_id"]] = item.get("impact_type", "")

    changes: list[dict] = []
    for asset_id in sorted(set(base) | set(candidate)):
        candidate_item = candidate.get(asset_id)
        candidate_status = (
            candidate_item.get("change_status")
            if isinstance(candidate_item, dict)
            else None
        )

        if asset_id not in base:
            action = "ADDED"
        elif asset_id not in candidate:
            action = "OBSOLETE"
        elif candidate_status == "OBSOLETE":
            action = "OBSOLETE"
        elif candidate_status in ("ADDED", "NEW"):
            action = "ADDED"
        elif _canonical(base[asset_id]) != _canonical(candidate[asset_id]):
            action = "MODIFIED"
        else:
            action = "UNCHANGED"

        override = impact_by_asset.get(asset_id)
        if override == "REVIEW_REQUIRED":
            action = "REVIEW_REQUIRED"
        elif override == "OBSOLETE":
            action = "OBSOLETE"
        elif override == "MODIFY" and action == "UNCHANGED":
            action = "MODIFIED"
        elif override == "ADD_REQUIRED" and action == "UNCHANGED":
            action = "REVIEW_REQUIRED"

        changes.append({"asset_id": asset_id, "action": action})

    return {
        "base_version": base_version,
        "target_version": target_version,
        "changes": changes,
        "review_status": "PENDING",
    }
