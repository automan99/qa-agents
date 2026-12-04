"""确定性验收测试设计文档渲染器。"""
from __future__ import annotations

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
