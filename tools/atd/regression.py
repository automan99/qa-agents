"""确定性地验证未受影响的用例保持不变。"""
from __future__ import annotations

import json


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def verify_unaffected(
    baseline_cases: list[dict],
    merged_cases: list[dict],
    change_set: dict,
) -> dict:
    baseline_by_id = {
        case["case_id"]: case
        for case in baseline_cases
        if isinstance(case, dict) and case.get("case_id")
    }
    merged_by_id = {
        case["case_id"]: case
        for case in merged_cases
        if isinstance(case, dict) and case.get("case_id")
    }
    actions = {
        item["asset_id"]: item.get("action", "UNCHANGED")
        for item in change_set.get("changes", []) or []
        if isinstance(item, dict) and item.get("asset_id")
    }

    checked: list[str] = []
    unexpected: list[dict] = []
    for case_id, baseline_case in baseline_by_id.items():
        if actions.get(case_id, "UNCHANGED") != "UNCHANGED":
            continue
        checked.append(case_id)
        merged_case = merged_by_id.get(case_id)
        if merged_case is None:
            unexpected.append({"case_id": case_id, "reason": "缺失"})
        elif _canonical(baseline_case) != _canonical(merged_case):
            unexpected.append({"case_id": case_id, "reason": "内容已变更"})

    return {
        "status": "pass" if not unexpected else "fail",
        "checked": checked,
        "unexpected": unexpected,
    }
