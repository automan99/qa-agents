"""合并各模块测试用例产物，并做确定性的重复检查。"""
from __future__ import annotations


def merge_case_irs(artifacts: list[dict]) -> tuple[dict, list[str]]:
    merged: list[dict] = []
    errors: list[str] = []
    seen: set[str] = set()

    for artifact in artifacts:
        if not isinstance(artifact, dict):
            continue
        cases = artifact.get("test_cases", [])
        if not isinstance(cases, list):
            continue
        for case in cases:
            if not isinstance(case, dict):
                continue
            case_id = case.get("case_id")
            if not case_id:
                errors.append("测试用例缺少 case_id")
                continue
            if case_id in seen:
                errors.append(f"case_id 重复：{case_id}")
                continue
            seen.add(case_id)
            merged.append(case)

    return {"test_cases": merged}, errors
