"""规则加载、选择、校验与可机器检查的合规验证。"""
from __future__ import annotations

import json
from pathlib import Path

import yaml

REQUIRED_FIELDS = ("id", "name", "scope", "type", "instruction")
RULE_TYPES = {"mandatory", "default", "supplementary", "forbidden"}
SCOPES = ("global", "domain", "project", "user")
SCOPE_RANK = {"global": 0, "domain": 1, "project": 2, "user": 3}


def load_rules(root: Path) -> list[dict]:
    root = Path(root)
    if root.is_file():
        paths = [root]
    elif root.exists():
        paths = sorted(root.rglob("*.yaml"))
    else:
        return []

    rules: list[dict] = []
    for path in paths:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError):
            continue
        if isinstance(data, dict) and data.get("id"):
            rules.append(data)
    return rules


def validate_rules(rules: list[dict]) -> list[str]:
    errors: list[str] = []
    seen: set[tuple[str, str]] = set()
    for rule in rules:
        if not isinstance(rule, dict):
            errors.append("规则不是对象")
            continue
        rule_id = rule.get("id", "<unknown>")
        for field in REQUIRED_FIELDS:
            if not rule.get(field):
                errors.append(f"{rule_id}：缺少 {field}")
        if rule.get("type") not in RULE_TYPES:
            errors.append(f"{rule_id}：type 非法 {rule.get('type')!r}")
        key = (str(rule.get("scope")), str(rule_id))
        if key in seen:
            errors.append(f"作用域内规则 ID 重复：{rule_id}")
        seen.add(key)
        if "priority" in rule and not isinstance(rule["priority"], int):
            errors.append(f"{rule_id}：priority 必须是整数")
        if "overrides" in rule and not isinstance(rule["overrides"], list):
            errors.append(f"{rule_id}：overrides 必须是列表")
    return errors


def select_rules(
    rules: list[dict],
    scopes: list[str],
    facts: set[str] | None = None,
) -> list[dict]:
    selected: list[dict] = []
    scope_set = set(scopes)
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        if rule.get("enabled", True) is False:
            continue
        if rule.get("scope") not in scope_set:
            continue
        conditions = set(rule.get("condition", []) or [])
        if facts is not None and not conditions.issubset(facts):
            continue
        selected.append(rule)
    return sorted(
        selected,
        key=lambda item: (-int(item.get("priority", 0)), str(item.get("id"))),
    )


def load_rule_scopes(root: Path) -> dict[str, list[dict]]:
    base = Path(root)
    if (base / "rules").is_dir():
        base = base / "rules"
    return {
        scope: load_rules(base / scope)
        for scope in SCOPES
        if (base / scope).exists()
    }


def _load_rule_file(path: Path) -> tuple[dict | None, str | None]:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        return None, f"{path}：规则无法解析（{exc}）"
    if not isinstance(data, dict) or not data.get("id"):
        return None, f"{path}：规则必须是包含非空 id 的映射"
    return data, None


def load_rule_layers(root: Path) -> tuple[list[dict], list[str]]:
    """加载分层规则树，并验证每条规则的目录作用域。

    含作用域目录的根目录按分层布局处理；其他文件或目录按平铺方式加载，错误报告方式相同。"""
    base = Path(root)
    if (base / "rules").is_dir():
        base = base / "rules"
    if not (base.is_dir() and any((base / scope).is_dir() for scope in SCOPES)):
        if base.is_file():
            paths = [base]
        elif base.is_dir():
            paths = sorted(base.rglob("*.yaml"))
        else:
            return [], []
        rules: list[dict] = []
        errors: list[str] = []
        for path in paths:
            data, error = _load_rule_file(path)
            if error:
                errors.append(error)
            elif data is not None:
                rules.append(data)
        return rules, errors

    rules = []
    errors = []
    for scope in SCOPES:
        scope_dir = base / scope
        if not scope_dir.is_dir():
            continue
        for path in sorted(scope_dir.rglob("*.yaml")):
            data, error = _load_rule_file(path)
            if error:
                errors.append(error)
                continue
            assert data is not None
            rules.append(data)
            declared = str(data.get("scope"))
            if declared != scope:
                errors.append(
                    f"{data.get('id')}：scope {declared!r} 与目录 {scope} 不匹配"
                )
    return rules, errors


def resolve_rule_conflicts(rules: list[dict]) -> tuple[list[dict], list[str]]:
    """解析作用域优先级，同时不让低作用域削弱强制规则。"""
    copies = [dict(rule) for rule in rules if isinstance(rule, dict)]
    by_id: dict[str, list[dict]] = {}
    for rule in copies:
        rule_id = rule.get("id")
        if rule_id:
            by_id.setdefault(str(rule_id), []).append(rule)

    conflicts: list[str] = []
    for rule_id, items in by_id.items():
        if len(items) < 2:
            continue
        ordered = sorted(
            items, key=lambda item: SCOPE_RANK.get(str(item.get("scope")), -1)
        )
        highest = ordered[-1]
        for lower in ordered[:-1]:
            if lower.get("type") == "mandatory":
                conflicts.append(
                    f"{rule_id}：位于 {lower.get('scope')} 的强制规则不能被 "
                    f"{highest.get('scope')} 替换"
                )
            else:
                lower["_overridden_by"] = highest.get("id")

    for rule in copies:
        for target_id in rule.get("overrides", []) or []:
            targets = by_id.get(str(target_id), [])
            if not targets:
                conflicts.append(
                    f"{rule.get('id')}：不能覆盖未知规则 {target_id}"
                )
                continue
            for target in targets:
                target_rank = SCOPE_RANK.get(str(target.get("scope")), 0)
                rule_rank = SCOPE_RANK.get(str(rule.get("scope")), 0)
                if target_rank >= rule_rank:
                    conflicts.append(
                        f"{rule.get('id')}：不能在相同或更高作用域覆盖 {target_id}"
                    )
                elif target.get("type") == "mandatory":
                    conflicts.append(
                        f"{rule.get('id')}：不能覆盖强制规则 {target_id}"
                    )
                else:
                    target["_overridden_by"] = rule.get("id")

    effective = [rule for rule in copies if not rule.get("_overridden_by")]
    return effective, conflicts


def select_rules_layered(
    rules: list[dict],
    scopes: list[str],
    facts: set[str] | None = None,
) -> tuple[list[dict], list[str]]:
    effective, conflicts = resolve_rule_conflicts(rules)
    return select_rules(effective, scopes, facts), conflicts


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def check_rule_compliance(rule: dict, artifacts: dict) -> list[str]:
    errors: list[str] = []
    rule_id = rule.get("id", "<unknown>")

    for validation in rule.get("validation", []) or []:
        if validation == "requirement_source_refs_non_empty":
            for requirement in _rows(artifacts, "requirement_ir", "requirements"):
                if not requirement.get("source_refs"):
                    errors.append(
                        f"{requirement.get('id', '<unknown>')}：缺少 source_refs"
                        f"（规则 {rule_id}）"
                    )
        elif validation == "business_rule_source_refs_non_empty":
            for business_rule in _rows(artifacts, "business_rule_ir", "rules"):
                if not business_rule.get("source_refs"):
                    errors.append(
                        f"{business_rule.get('id', '<unknown>')}：缺少 source_refs"
                        f"（规则 {rule_id}）"
                    )
        elif validation == "case_expected_results_non_empty":
            for case in _rows(artifacts, "test_case_ir", "test_cases"):
                if not case.get("expected_results"):
                    errors.append(
                        f"{case.get('case_id', '<unknown>')}：缺少 expected_results"
                        f"（规则 {rule_id}）"
                    )
        elif validation == "boundary_point_exists_for_boundary_requirement":
            points = _rows(artifacts, "test_point_ir", "test_points")
            boundary_requirements = set()
            for point in points:
                if point.get("category") != "boundary":
                    continue
                for requirement_id in point.get("requirement_ids", []) or []:
                    boundary_requirements.add(requirement_id)
            for requirement in _rows(artifacts, "requirement_ir", "requirements"):
                requirement_id = requirement.get("id")
                if (
                    requirement.get("boundaries")
                    and requirement_id not in boundary_requirements
                ):
                    errors.append(
                        f"{requirement_id}：边界条件没有边界测试点"
                        f"（规则 {rule_id}）"
                    )
        elif validation == "forbidden_terms_absent":
            terms = [str(term) for term in rule.get("terms", []) or []]
            artifact_types = rule.get("artifact_types")
            selected = artifacts
            if artifact_types:
                selected = {
                    artifact_type: data
                    for artifact_type, data in artifacts.items()
                    if artifact_type in artifact_types
                }
            haystack = json.dumps(selected, ensure_ascii=False).lower()
            for term in terms:
                if term and term.lower() in haystack:
                    errors.append(
                        f"禁用词 {term!r} 出现（规则 {rule_id}）"
                    )

    return errors
