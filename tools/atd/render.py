"""确定性验收测试设计文档渲染器。"""
from __future__ import annotations

from .coverage import coverage_metrics
from .traceability import build_traceability


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _escape(value: object) -> str:
    text = str(value)
    return (
        text.replace("\\", "\\\\")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("|", "\\|")
        .replace("\n", " ")
    )


def _int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return value


def _ratio_text(value: object) -> str:
    try:
        return f"{float(value) * 100:.1f}%"
    except (TypeError, ValueError):
        return "0.0%"


def _coverage_rows(
    breakdown: object, *, sort_alphabetically: bool = True
) -> list[tuple[str, dict]]:
    if not isinstance(breakdown, dict):
        return []
    rows = [
        (str(key), value)
        for key, value in breakdown.items()
        if isinstance(value, dict)
    ]
    if sort_alphabetically:
        rows.sort(key=lambda item: item[0])
    return rows


def _coverage_section_lines(artifacts: dict, traceability: dict) -> list[str]:
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        return ["未生成覆盖义务台账。"]
    summary = ledger.get("summary")
    summary = summary if isinstance(summary, dict) else {}
    metrics = coverage_metrics(ledger)
    requirements = traceability["coverage"]["requirements"]
    total = _int(summary.get("total"))
    lines = [
        f"- L1 需求覆盖：{requirements['covered']}/{requirements['total']}",
        "- L2 覆盖项（点级）："
        f"{_ratio_text(metrics['point_obligation_coverage'])}",
        "- L2 覆盖项（用例证据）："
        f"{_ratio_text(metrics['obligation_evidence_coverage'])}",
        "- L2 处置完整度："
        f"{_ratio_text(metrics['obligation_disposition_completeness'])}",
        "- L3 风险加权覆盖："
        f"{_ratio_text(metrics['risk_coverage_weighted'])}",
        f"- L4 参数组合覆盖：{_ratio_text(metrics['tuple_coverage'])}",
        f"- 义务总数：{total}",
        "- 状态计数："
        f"已覆盖 {_int(summary.get('covered'))}，"
        f"点级覆盖 {_int(summary.get('point_covered'))}，"
        f"待确认 {_int(summary.get('pending'))}，"
        f"N/A {_int(summary.get('not_applicable'))}，"
        f"N/A 提议 {_int(summary.get('not_applicable_proposed'))}，"
        f"豁免 {_int(summary.get('waived'))}，"
        f"未覆盖 {_int(summary.get('uncovered'))}，"
        f"失效 {_int(summary.get('stale'))}",
        "",
        "### 按 family 统计",
        "",
        "| family | 总数 | 已覆盖 | 点级 | 待确认 | N/A | 豁免 | 未覆盖 | 失效 |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for family, bucket in _coverage_rows(summary.get("by_family")):
        lines.append(
            "| {family} | {total} | {covered} | {point} | {pending} | "
            "{na} | {waived} | {uncovered} | {stale} |".format(
                family=_escape(family),
                total=_int(bucket.get("total")),
                covered=_int(bucket.get("covered")),
                point=_int(bucket.get("point_covered")),
                pending=_int(bucket.get("pending")),
                na=_int(bucket.get("not_applicable")),
                waived=_int(bucket.get("waived")),
                uncovered=_int(bucket.get("uncovered")),
                stale=_int(bucket.get("stale")),
            )
        )

    lines.extend(
        [
            "",
            "### 按风险等级统计",
            "",
            "| 等级 | 总数 | 已覆盖 | 点级 | 待确认 | N/A | 豁免 | 未覆盖 | 失效 |",
            "|---|---|---|---|---|---|---|---|---|",
        ]
    )
    for tier, bucket in _coverage_rows(
        summary.get("by_risk_tier"), sort_alphabetically=False
    ):
        lines.append(
            "| {tier} | {total} | {covered} | {point} | {pending} | "
            "{na} | {waived} | {uncovered} | {stale} |".format(
                tier=_escape(tier),
                total=_int(bucket.get("total")),
                covered=_int(bucket.get("covered")),
                point=_int(bucket.get("point_covered")),
                pending=_int(bucket.get("pending")),
                na=_int(bucket.get("not_applicable")),
                waived=_int(bucket.get("waived")),
                uncovered=_int(bucket.get("uncovered")),
                stale=_int(bucket.get("stale")),
            )
        )

    gaps = ledger.get("gaps")
    gaps = [gap for gap in gaps if isinstance(gap, dict)] if isinstance(gaps, list) else []
    lines.extend(["", "### 覆盖缺口", ""])
    if gaps:
        for gap in gaps:
            lines.append(
                "- {id}（{family}/{risk}）：{status} — {reason}".format(
                    id=_escape(gap.get("obligation_id", "")),
                    family=_escape(gap.get("family", "")),
                    risk=_escape(gap.get("risk_level", "")),
                    status=_escape(gap.get("status", "")),
                    reason=_escape(gap.get("reason", "")),
                )
            )
    else:
        lines.append("无覆盖缺口。")

    obligations = ledger.get("obligations")
    obligations = (
        [item for item in obligations if isinstance(item, dict)]
        if isinstance(obligations, list)
        else []
    )
    waived = [
        obligation
        for obligation in obligations
        if obligation.get("status") == "waived"
    ]
    lines.extend(["", "### 豁免清单", ""])
    if waived:
        for obligation in waived:
            disposition = obligation.get("disposition")
            disposition = disposition if isinstance(disposition, dict) else {}
            lines.append(
                "- {id}（{risk}）：waiver {waiver}，到期 {expires}".format(
                    id=_escape(obligation.get("obligation_id", "")),
                    risk=_escape(obligation.get("risk_level", "")),
                    waiver=_escape(disposition.get("waiver_id", "")),
                    expires=_escape(disposition.get("expires_at", "")),
                )
            )
    else:
        lines.append("无豁免。")
    return lines


def render_document(artifacts: dict, narrative: dict | None = None) -> str:
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    rules = _rows(artifacts, "business_rule_ir", "rules")
    points = _rows(artifacts, "test_point_ir", "test_points")
    cases = _rows(artifacts, "test_case_ir", "test_cases")
    traceability = build_traceability(artifacts)

    lines: list[str] = [
        "# 验收测试设计",
        "",
        "> 本文档由 ATD 工具平面生成，只包含确定性章节。",
        "",
        "## 1. 测试目标与范围",
        "",
        f"- 需求：{len(requirements)} 条",
        f"- 业务规则：{len(rules)} 条",
        f"- 测试点：{len(points)} 个",
        f"- 测试用例：{len(cases)} 个",
        "",
        "## 2. 输入文档",
        "",
        "文档哈希见本次运行的 `inputs/manifest.json`。",
        "",
        "## 3. 需求",
        "",
        "| ID | 标题 | 优先级 | 可信度 |",
        "|---|---|---|---|",
    ]
    for requirement in requirements:
        lines.append(
            "| {id} | {title} | {priority} | {trust} |".format(
                id=_escape(requirement.get("id", "")),
                title=_escape(requirement.get("title", "")),
                priority=_escape(requirement.get("priority", "")),
                trust=_escape(requirement.get("trust_level", "")),
            )
        )

    lines.extend(
        [
            "",
            "## 4. 业务规则",
            "",
            "| ID | 内容 |",
            "|---|---|",
        ]
    )
    for rule in rules:
        lines.append(
            "| {id} | {content} |".format(
                id=_escape(rule.get("id", "")),
                content=_escape(rule.get("content", "")),
            )
        )

    lines.extend(
        [
            "",
            "## 5. 测试点",
            "",
            "| ID | 模块 | 类别 | 关联需求 |",
            "|---|---|---|---|",
        ]
    )
    for point in points:
        lines.append(
            "| {id} | {module} | {category} | {reqs} |".format(
                id=_escape(point.get("id", "")),
                module=_escape(point.get("module", "")),
                category=_escape(point.get("category", "")),
                reqs=_escape(", ".join(point.get("requirement_ids", []) or [])),
            )
        )

    lines.extend(
        [
            "",
            "## 6. 测试用例",
            "",
            "| 用例 ID | 标题 | 优先级 | 预期结果 |",
            "|---|---|---|---|",
        ]
    )
    for case in cases:
        expected = "<br>".join(
            _escape(item) for item in case.get("expected_results", []) or []
        )
        lines.append(
            "| {id} | {title} | {priority} | {expected} |".format(
                id=_escape(case.get("case_id", "")),
                title=_escape(case.get("title", "")),
                priority=_escape(case.get("priority", "")),
                expected=expected,
            )
        )

    coverage = traceability["coverage"]
    lines.extend(
        [
            "",
            "## 7. 需求覆盖矩阵",
            "",
            f"- 已覆盖需求：{coverage['requirements']['covered']}"
            f"/{coverage['requirements']['total']}",
            f"- 已覆盖测试点：{coverage['test_points']['covered']}"
            f"/{coverage['test_points']['total']}",
            f"- 未覆盖需求：{', '.join(traceability['uncovered_requirements']) or '无'}",
            f"- 孤儿测试用例：{', '.join(traceability['orphans']['test_cases']) or '无'}",
        ]
    )

    section = 8
    lines.extend(["", f"## {section}. 覆盖义务", ""])
    lines.extend(_coverage_section_lines(artifacts, traceability))
    section += 1

    if narrative:
        lines.extend(
            [
                "",
                f"## {section}. 装配说明",
                "",
                "### 策略理由",
                "",
                str(narrative.get("strategy_rationale", "")),
                "",
                "### 风险摘要",
                "",
                str(narrative.get("risk_summary", "")),
                "",
                "### 覆盖摘要",
                "",
                str(narrative.get("coverage_summary", "")),
                "",
                "### 质量摘要",
                "",
                str(narrative.get("quality_summary", "")),
            ]
        )
        section += 1

    lines.extend(
        [
            "",
            f"## {section}. 待定项",
            "",
            "未决问题见需求质量报告和冲突 IR。",
        ]
    )
    pending_items = narrative.get("pending_items", []) if narrative else []
    if pending_items:
        lines.append("")
        for item in pending_items:
            lines.append(f"- {_escape(item)}")

    section += 1
    lines.extend(
        [
            "",
            f"## {section}. 评审报告",
            "",
            "见 `artifacts/review-report.json`。",
        ]
    )

    section += 1
    lines.extend(
        [
            "",
            f"## {section}. 版本与变更记录",
            "",
            "版本：M3 基线。变更历史：首次运行。",
            "",
        ]
    )
    return "\n".join(lines)
