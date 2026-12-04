"""质量门禁检查 G1、G4、G5（M0 范围）。"""
from __future__ import annotations

from .common import utc_now
from .traceability import build_traceability


def _rows(artifacts: dict[str, dict], artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _check_g1(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    requirement_artifact = artifacts.get("requirement_ir")
    if (
        not isinstance(requirement_artifact, dict)
        or not requirement_artifact.get("requirements")
    ):
        blockers.append("需求 IR 缺失或为空")
        return blockers, warnings

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    for requirement in requirements:
        requirement_id = requirement.get("id", "<unknown>")
        if not requirement.get("source_refs"):
            blockers.append(f"{requirement_id}：缺少 source_refs")
        if (
            requirement.get("trust_level") == "ai_inference"
            and requirement.get("status") == "active"
        ):
            blockers.append(
                f"{requirement_id}：AI 推断不能作为已确认的活跃事实"
            )
        for ambiguity in requirement.get("ambiguities", []) or []:
            if not isinstance(ambiguity, dict):
                continue
            if (
                ambiguity.get("severity") == "high"
                and ambiguity.get("status", "open") == "open"
            ):
                blockers.append(
                    f"{requirement_id}：存在未解决的高严重级歧义 "
                    f"{ambiguity.get('id', '<unknown>')}"
                )

    for conflict in _rows(artifacts, "conflict_ir", "conflicts"):
        if conflict.get("status", "open") == "open":
            blockers.append(
                f"{conflict.get('id', '<unknown>')}：存在未解决的文档冲突"
            )

    quality = artifacts.get("requirement_quality_report")
    if isinstance(quality, dict):
        for item in quality.get("blocking_items", []) or []:
            blockers.append(f"需求质量：{item}")

    return blockers, warnings


def _check_g4(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    cases = _rows(artifacts, "test_case_ir", "test_cases")
    points = _rows(artifacts, "test_point_ir", "test_points")
    point_ids = {point.get("id") for point in points if point.get("id")}
    seen_cases: set[str] = set()

    if not cases:
        blockers.append("测试用例 IR 缺失或为空")

    for case in cases:
        case_id = case.get("case_id")
        if not case_id:
            blockers.append("存在缺少 case_id 的测试用例")
            continue
        if case_id in seen_cases:
            blockers.append(f"{case_id}：case_id 重复")
        seen_cases.add(case_id)
        if not case.get("expected_results"):
            blockers.append(f"{case_id}：缺少 expected_results")
        if not case.get("preconditions"):
            blockers.append(f"{case_id}：preconditions 为空")
        if not case.get("test_data"):
            blockers.append(f"{case_id}：test_data 为空")
        if not case.get("steps"):
            blockers.append(f"{case_id}：steps 为空")
        if not case.get("source_refs"):
            blockers.append(f"{case_id}：缺少 source_refs")
        if not case.get("test_point_ids"):
            blockers.append(f"{case_id}：缺少 test_point_ids")
        for point_id in case.get("test_point_ids", []) or []:
            if point_id not in point_ids:
                blockers.append(f"{case_id}：未知测试点 {point_id}")

    review = artifacts.get("review_report")
    if not isinstance(review, dict):
        blockers.append("缺少 G4 评审报告")
    else:
        if review.get("review_status") != "complete":
            blockers.append("评审报告未完成")
        if review.get("verdict") != "pass":
            blockers.append(
                f"评审结论为 {review.get('verdict')!r}，不是 'pass'"
            )
        if review.get("blockers"):
            blockers.append("评审报告包含阻塞项")
        score = review.get("score")
        if not isinstance(score, (int, float)) or score < 90:
            blockers.append("评审分数低于 90")
        for finding in review.get("findings", []) or []:
            if (
                isinstance(finding, dict)
                and finding.get("severity") == "critical"
            ):
                blockers.append(
                    f"严重评审发现：{finding.get('finding_id', '<unknown>')}"
                )

    traceability = build_traceability(artifacts)
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    p0_ids = {
        requirement.get("id")
        for requirement in requirements
        if requirement.get("priority") == "P0" and requirement.get("id")
    }
    for requirement_id in sorted(p0_ids & set(traceability["uncovered_requirements"])):
        blockers.append(f"{requirement_id}：P0 需求没有测试点")

    for case_id in traceability["orphans"]["test_cases"]:
        warnings.append(f"{case_id}：孤儿测试用例（已被阻塞）")
    return blockers, warnings


def _check_g5(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    if not _rows(artifacts, "requirement_ir", "requirements"):
        blockers.append("需求 IR 缺失或为空")
    if not _rows(artifacts, "test_point_ir", "test_points"):
        blockers.append("测试点 IR 缺失或为空")
    if not _rows(artifacts, "test_case_ir", "test_cases"):
        blockers.append("测试用例 IR 缺失或为空")

    traceability = build_traceability(artifacts)
    for case_id in traceability["orphans"]["test_cases"]:
        blockers.append(f"{case_id}：孤儿测试用例")
    for point_id in traceability["orphans"]["test_points"]:
        blockers.append(f"{point_id}：孤儿测试点")

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    p0_ids = {
        requirement.get("id")
        for requirement in requirements
        if requirement.get("priority") == "P0" and requirement.get("id")
    }
    for requirement_id in sorted(p0_ids & set(traceability["uncovered_requirements"])):
        blockers.append(f"{requirement_id}：未覆盖的 P0 需求")

    review = artifacts.get("review_report")
    if not isinstance(review, dict):
        blockers.append("缺少评审报告")
    else:
        if review.get("review_status") != "complete":
            blockers.append("评审报告未完成")
        if review.get("verdict") != "pass":
            blockers.append("评审结论不是 pass")
        if review.get("blockers"):
            blockers.append("评审报告包含阻塞项")
        score = review.get("score")
        if not isinstance(score, (int, float)) or score < 90:
            blockers.append("评审分数低于 90")

    return blockers, warnings


def _check_g2(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    strategy = artifacts.get("strategy_ir")
    if not isinstance(strategy, dict):
        blockers.append("缺少策略 IR")
        return blockers, warnings

    scope = strategy.get("scope")
    if not isinstance(scope, dict) or not scope.get("in_scope"):
        blockers.append("策略：in_scope 缺失或为空")

    objectives = strategy.get("objectives")
    if not isinstance(objectives, list) or not objectives:
        blockers.append("策略：缺少 objectives")

    if strategy.get("risk_level") not in ("LOW", "MEDIUM", "HIGH", "CRITICAL"):
        blockers.append("策略：risk_level 缺失或非法")

    methods = strategy.get("methods")
    if not isinstance(methods, list) or not methods:
        blockers.append("策略：没有选择任何测试方法")
    else:
        for index, method in enumerate(methods):
            if not isinstance(method, dict):
                blockers.append(f"策略：method[{index}] 不是对象")
                continue
            name = method.get("name") or f"method[{index}]"
            if not method.get("name"):
                blockers.append(f"策略：method[{index}] 缺少 name")
            if not method.get("rationale"):
                blockers.append(f"策略：方法 {name} 缺少 rationale")
            if not method.get("risks_covered"):
                warnings.append(f"策略：方法 {name} 没有覆盖任何列出的风险")

    for index, method in enumerate(strategy.get("inapplicable_methods", []) or []):
        if not isinstance(method, dict) or not method.get("reason"):
            blockers.append(
                f"策略：不适用方法[{index}] 缺少 reason"
            )

    return blockers, warnings


def _check_g3(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    points = _rows(artifacts, "test_point_ir", "test_points")

    if not requirements:
        blockers.append("需求 IR 缺失或为空")
    if not points:
        blockers.append("测试点 IR 缺失或为空")

    points_by_requirement: dict[str, list[dict]] = {}
    for point in points:
        for requirement_id in point.get("requirement_ids", []) or []:
            points_by_requirement.setdefault(requirement_id, []).append(point)

    for requirement in requirements:
        requirement_id = requirement.get("id")
        if not requirement_id:
            blockers.append("存在缺少 id 的需求")
            continue
        linked = points_by_requirement.get(requirement_id, [])

        if requirement.get("priority") == "P0" and not linked:
            blockers.append(f"{requirement_id}：P0 需求没有测试点")

        if requirement.get("boundaries") and not any(
            point.get("category") == "boundary" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：边界条件没有边界测试点"
            )

        if requirement.get("roles") and not any(
            point.get("category") == "permission" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：角色/权限没有权限测试点"
            )

        if requirement.get("exceptions") and not any(
            point.get("category") == "exception" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：异常路径没有异常测试点"
            )

        if requirement.get("states") and not any(
            point.get("category") == "state" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：状态变化没有状态测试点"
            )

    return blockers, warnings


def _check_change_g1(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    change_ir = artifacts.get("change_ir")
    if not isinstance(change_ir, dict) or not change_ir.get("changes"):
        blockers.append("变更 IR 缺失或为空")
        return blockers, warnings

    for change in change_ir.get("changes", []) or []:
        if not isinstance(change, dict):
            continue
        change_id = change.get("change_id", "<unknown>")
        if change.get("change_type") == "CONFLICT":
            blockers.append(f"{change_id}：存在未解决的文档冲突")
        if change.get("requires_confirmation") is True:
            blockers.append(f"{change_id}：需要用户确认")
    return blockers, warnings


def _check_change_g4(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    verification = artifacts.get("unaffected_verification")
    if not isinstance(verification, dict):
        blockers.append("缺少确定性的未受影响资产校验")
    elif verification.get("verification_status") != "pass":
        blockers.append("未受影响资产校验失败")

    report = artifacts.get("regression_report")
    if not isinstance(report, dict):
        blockers.append("缺少回归报告")
        return blockers, warnings

    if report.get("review_status") != "COMPLETE":
        blockers.append("回归报告未完成")
    if report.get("verdict") != "pass":
        blockers.append(f"回归结论为 {report.get('verdict')!r}，不是 'pass'")
    if not report.get("unaffected_assets_verified"):
        blockers.append("未验证未受影响资产保持不变")
    if report.get("regressions"):
        blockers.append("回归报告包含回归项")

    return blockers, warnings


def check_gate(
    gate: str,
    artifacts: dict[str, dict],
    checked_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    normalized = gate.upper()
    if normalized == "G1":
        blockers, warnings = _check_g1(artifacts)
    elif normalized == "G2":
        blockers, warnings = _check_g2(artifacts)
    elif normalized == "G3":
        blockers, warnings = _check_g3(artifacts)
    elif normalized == "G4":
        blockers, warnings = _check_g4(artifacts)
    elif normalized == "G5":
        blockers, warnings = _check_g5(artifacts)
    elif normalized == "C-G1":
        blockers, warnings = _check_change_g1(artifacts)
    elif normalized == "C-G4":
        blockers, warnings = _check_change_g4(artifacts)
    else:
        raise ValueError(f"不支持的门禁：{gate}")

    return {
        "gate": normalized,
        "status": "fail" if blockers else "pass",
        "blockers": blockers,
        "warnings": warnings,
        "checked_at": checked_at,
    }
