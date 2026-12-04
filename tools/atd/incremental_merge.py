"""在保留 ID 的前提下，把基线用例与增量变更合并。"""
from __future__ import annotations


def merge_incremental_cases(
    baseline_cases: list[dict],
    changed_cases: list[dict],
) -> tuple[list[dict], list[str]]:
    errors: list[str] = []
    order: list[str] = []
    baseline_by_id: dict[str, dict] = {}
    merged_by_id: dict[str, dict] = {}

    for case in baseline_cases:
        if not isinstance(case, dict):
            continue
        case_id = case.get("case_id")
        if not case_id:
            continue
        baseline_by_id[case_id] = case
        merged_by_id[case_id] = dict(case)
        order.append(case_id)

    seen_changed: set[str] = set()
    for case in changed_cases:
        if not isinstance(case, dict):
            continue
        case_id = case.get("case_id")
        if not case_id:
            errors.append("变更后的用例缺少 case_id")
            continue
        if case_id in seen_changed:
            errors.append(f"变更用例重复：{case_id}")
            continue
        seen_changed.add(case_id)

        status = case.get("change_status", "MODIFIED")
        if status in ("ADDED", "NEW"):
            if case_id in merged_by_id:
                errors.append(f"新增用例已存在：{case_id}")
                continue
            merged_by_id[case_id] = dict(case)
            order.append(case_id)
        elif status == "MODIFIED":
            if case_id not in merged_by_id:
                errors.append(f"被修改的用例不在基线中：{case_id}")
                continue
            merged_by_id[case_id] = dict(case)
        elif status == "OBSOLETE":
            if case_id not in merged_by_id:
                errors.append(f"被废弃的用例不在基线中：{case_id}")
                continue
            merged_by_id[case_id] = {
                **baseline_by_id[case_id],
                "change_status": "OBSOLETE",
            }
        elif status == "UNCHANGED":
            continue
        else:
            errors.append(f"未知的 change_status：{case_id}，{status}")

    return [merged_by_id[case_id] for case_id in order], errors
