"""覆盖项目录加载、校验、适用谓词与义务生成。"""
from __future__ import annotations

import hashlib
import itertools
import json
import math
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterable

import yaml

RISK_TIER_KEYS = ("CRITICAL", "HIGH", "MEDIUM", "LOW")


def _dicts(value: Any) -> list[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _requirements(artifacts: dict, target: dict | None = None) -> list[dict]:
    requirement_ir = artifacts.get("requirement_ir") if isinstance(artifacts, dict) else None
    requirements = _dicts(requirement_ir.get("requirements")) if isinstance(requirement_ir, dict) else []
    if isinstance(target, dict) and target.get("id"):
        requirements = [target, *requirements]
    return requirements


def _rules(artifacts: dict) -> list[dict]:
    rule_ir = artifacts.get("business_rule_ir") if isinstance(artifacts, dict) else None
    return _dicts(rule_ir.get("rules")) if isinstance(rule_ir, dict) else []


def _models(artifacts: dict) -> list[dict]:
    model_ir = artifacts.get("test_model_ir") if isinstance(artifacts, dict) else None
    return _dicts(model_ir.get("models")) if isinstance(model_ir, dict) else []


def _interfaces(artifacts: dict) -> list[dict]:
    interface_ir = artifacts.get("interface_ir") if isinstance(artifacts, dict) else None
    return _dicts(interface_ir.get("interfaces")) if isinstance(interface_ir, dict) else []


def _has_any_key(value: dict, keys: tuple[str, ...]) -> bool:
    # Presence matters, not truthiness: legitimate zero-valued boundaries
    # (min: 0, minimum: 0, minLength: 0) must count as present.
    return any(value.get(key) not in (None, "", [], {}) for key in keys)


def _predicate_always(artifacts: dict, target: dict) -> bool:
    return True


def _predicate_has_ordered_boundary(artifacts: dict, target: dict) -> bool:
    boundary_keys = (
        "min", "max", "length", "min_length", "max_length",
        "minLength", "maxLength", "range", "pattern",
    )
    for requirement in _requirements(artifacts, target):
        if any(_has_any_key(boundary, boundary_keys) for boundary in _dicts(requirement.get("boundaries"))):
            return True
    for interface in _interfaces(artifacts):
        for parameter in _dicts(interface.get("parameters")):
            if _has_any_key(parameter, boundary_keys):
                return True
            schema = parameter.get("schema")
            if isinstance(schema, dict) and _has_any_key(
                schema, ("minimum", "maximum", "minLength", "maxLength", "pattern")
            ):
                return True
    return False


def _boundary_has_length(boundary: dict) -> bool:
    if _has_any_key(boundary, ("min_length", "max_length", "minLength", "maxLength")):
        return True
    value_type = str(boundary.get("value_type") or "").lower()
    return value_type in {"string", "text"} and _has_any_key(
        boundary, ("length", "min_length", "max_length", "minLength", "maxLength")
    )


def _boundary_has_decimal(boundary: dict) -> bool:
    if _has_any_key(boundary, ("precision",)):
        return True
    value_type = str(boundary.get("value_type") or "").lower()
    return value_type in {"decimal", "money", "currency"}


def _predicate_has_length_boundary(artifacts: dict, target: dict) -> bool:
    for requirement in _requirements(artifacts, target):
        for boundary in _dicts(requirement.get("boundaries")):
            if _boundary_has_length(boundary):
                return True
    return False


def _predicate_has_decimal_boundary(artifacts: dict, target: dict) -> bool:
    for requirement in _requirements(artifacts, target):
        for boundary in _dicts(requirement.get("boundaries")):
            if _boundary_has_decimal(boundary):
                return True
    return False


def _predicate_has_condition_combinations(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "decision_table" for model in _models(artifacts)):
        return True
    return any(_has_any_key(rule, ("conditions",)) for rule in _rules(artifacts))


def _predicate_has_state_model(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "state_transition" for model in _models(artifacts)):
        return True
    return any(_has_any_key(requirement, ("states",)) for requirement in _requirements(artifacts, target))


def _predicate_has_roles(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "role_permission" for model in _models(artifacts)):
        return True
    return any(_has_any_key(requirement, ("roles",)) for requirement in _requirements(artifacts, target))


def _predicate_has_data_entity(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "data_relation" for model in _models(artifacts)):
        return True
    return any(
        _has_any_key(requirement, ("data_constraints", "data_entities"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_parameter_model(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "parameter_model" for model in _models(artifacts)):
        return True
    return any(
        len(_dicts(interface.get("parameters"))) >= 3
        for interface in _interfaces(artifacts)
    )


def _predicate_has_interface_operation(artifacts: dict, target: dict) -> bool:
    if _interfaces(artifacts):
        return True
    return any(_has_any_key(requirement, ("interfaces",)) for requirement in _requirements(artifacts, target))


def _predicate_has_exception_path(artifacts: dict, target: dict) -> bool:
    if any(_has_any_key(requirement, ("exceptions",)) for requirement in _requirements(artifacts, target)):
        return True
    return any(_has_any_key(rule, ("exceptions",)) for rule in _rules(artifacts))


def _predicate_has_temporal_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(
            requirement,
            ("temporal_fields", "date_fields", "datetime_fields", "expiry_fields", "schedule_fields"),
        )
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_locale_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(requirement, ("locale_fields", "currency_fields", "language_fields"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_file_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(requirement, ("file_fields", "upload_fields", "download_fields"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_event_contract(artifacts: dict, target: dict) -> bool:
    if artifacts.get("event_contract_ir") or artifacts.get("event_ir"):
        return True
    return any(_has_any_key(requirement, ("events", "event_contract")) for requirement in _requirements(artifacts, target))


def _predicate_has_nonfunctional(artifacts: dict, target: dict) -> bool:
    return any(requirement.get("type") == "nonfunctional" for requirement in _requirements(artifacts, target))


def _predicate_has_security(artifacts: dict, target: dict) -> bool:
    if any(
        _has_any_key(requirement, ("security", "security_requirements", "sensitive_data"))
        for requirement in _requirements(artifacts, target)
    ):
        return True
    return any(_has_any_key(interface, ("security",)) for interface in _interfaces(artifacts))


def _predicate_has_history(artifacts: dict, target: dict) -> bool:
    for key in ("experience_context", "experience"):
        context = artifacts.get(key)
        if isinstance(context, dict) and _has_any_key(context, ("defect_patterns", "patterns", "lessons")):
            return True
    return False


PREDICATES: dict[str, Callable[[dict, dict], bool]] = {
    "always": _predicate_always,
    "has_ordered_boundary": _predicate_has_ordered_boundary,
    "has_length_boundary": _predicate_has_length_boundary,
    "has_decimal_boundary": _predicate_has_decimal_boundary,
    "has_condition_combinations": _predicate_has_condition_combinations,
    "has_state_model": _predicate_has_state_model,
    "has_roles": _predicate_has_roles,
    "has_data_entity": _predicate_has_data_entity,
    "has_parameter_model": _predicate_has_parameter_model,
    "has_interface_operation": _predicate_has_interface_operation,
    "has_exception_path": _predicate_has_exception_path,
    "has_temporal_field": _predicate_has_temporal_field,
    "has_locale_field": _predicate_has_locale_field,
    "has_file_field": _predicate_has_file_field,
    "has_event_contract": _predicate_has_event_contract,
    "has_nonfunctional": _predicate_has_nonfunctional,
    "has_security": _predicate_has_security,
    "has_history": _predicate_has_history,
}


def _validate_required_evidence(dimension: dict, dimension_id: str, errors: list[str]) -> None:
    evidence = dimension.get("required_evidence")
    if not isinstance(evidence, list) or not evidence:
        errors.append(f"维度 {dimension_id}：required_evidence 必须是非空列表")
        return
    for entry in evidence:
        if isinstance(entry, str):
            if not entry:
                errors.append(f"维度 {dimension_id}：required_evidence 字段名不能为空")
        elif isinstance(entry, dict):
            if not isinstance(entry.get("field"), str) or not entry.get("field"):
                errors.append(f"维度 {dimension_id}：required_evidence 缺少 field")
        else:
            errors.append(f"维度 {dimension_id}：required_evidence 项必须是字符串或对象")


def _validate_risk_tiers(
    dimension: dict,
    dimension_id: str,
    coverage_item_ids: set[str],
    errors: list[str],
) -> None:
    risk_tiers = dimension.get("risk_tiers")
    if not isinstance(risk_tiers, dict) or not risk_tiers:
        errors.append(f"维度 {dimension_id}：risk_tiers 必须是非空对象")
        return
    for tier, value in risk_tiers.items():
        if tier not in RISK_TIER_KEYS:
            errors.append(f"维度 {dimension_id}：非法 risk tier {tier!r}")
            continue
        if value == "all":
            continue
        if not isinstance(value, list):
            errors.append(f"维度 {dimension_id}：risk_tiers[{tier}] 必须是 all 或列表")
            continue
        for item_id in value:
            if not isinstance(item_id, str) or item_id not in coverage_item_ids:
                errors.append(f"维度 {dimension_id}：risk_tiers[{tier}] 引用未知覆盖项 {item_id!r}")


def _validate_dimension(dimension: dict, family_id: str, seen: set[str], errors: list[str]) -> None:
    if not isinstance(dimension, dict):
        errors.append(f"family {family_id}：dimension 必须是对象")
        return
    dimension_id = dimension.get("id")
    if not isinstance(dimension_id, str) or not dimension_id:
        errors.append(f"family {family_id}：dimension 缺少 id")
        return
    if dimension_id in seen:
        errors.append(f"family {family_id}：dimension ID 重复 {dimension_id}")
        return
    seen.add(dimension_id)

    for field in ("technique",):
        if not isinstance(dimension.get(field), str) or not dimension.get(field):
            errors.append(f"维度 {dimension_id}：缺少 {field}")
    applies_when = dimension.get("applies_when")
    if not isinstance(applies_when, str) or applies_when not in PREDICATES:
        errors.append(f"维度 {dimension_id}：未知谓词 {applies_when!r}")

    items = dimension.get("coverage_items")
    if not isinstance(items, list) or not items:
        errors.append(f"维度 {dimension_id}：coverage_items 必须是非空列表")
        return
    coverage_item_ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            errors.append(f"维度 {dimension_id}：coverage_item 必须是对象")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id:
            errors.append(f"维度 {dimension_id}：coverage_item 缺少 id")
            continue
        if item_id in coverage_item_ids:
            errors.append(f"维度 {dimension_id}：coverage_item ID 重复 {item_id}")
            continue
        coverage_item_ids.add(item_id)
        if not isinstance(item.get("label"), str) or not item.get("label"):
            errors.append(f"维度 {dimension_id}：coverage_item {item_id} 缺少 label")

    _validate_required_evidence(dimension, dimension_id, errors)
    _validate_risk_tiers(dimension, dimension_id, coverage_item_ids, errors)


def load_catalog_dict(catalog: dict) -> dict:
    """校验目录字典；任何结构或引用问题都以 ValueError 失败关闭。"""
    errors: list[str] = []
    if not isinstance(catalog, dict):
        raise ValueError("目录必须是对象")
    for field in ("catalog_version", "families"):
        if field not in catalog:
            errors.append(f"目录缺少 {field}")
    if catalog.get("catalog_version") is not None and not isinstance(catalog.get("catalog_version"), str):
        errors.append("catalog_version 必须是字符串")

    predicates = catalog.get("predicates")
    if predicates is not None:
        if not isinstance(predicates, dict):
            errors.append("predicates 必须是对象")
        else:
            for name in predicates:
                if name not in PREDICATES:
                    errors.append(f"predicates 声明了未实现的谓词 {name!r}")

    families = catalog.get("families")
    if not isinstance(families, list):
        errors.append("families 必须是列表")
        families = []
    if not families:
        errors.append("families 不能为空")

    seen_families: set[str] = set()
    for family in families:
        if not isinstance(family, dict):
            errors.append("family 必须是对象")
            continue
        family_id = family.get("id")
        if not isinstance(family_id, str) or not family_id:
            errors.append("family 缺少 id")
            continue
        if family_id in seen_families:
            errors.append(f"family ID 重复 {family_id}")
            continue
        seen_families.add(family_id)
        dimensions = family.get("dimensions")
        if not isinstance(dimensions, list) or not dimensions:
            errors.append(f"family {family_id}：dimensions 必须是非空列表")
            continue
        seen_dimensions: set[str] = set()
        for dimension in dimensions:
            _validate_dimension(dimension, family_id, seen_dimensions, errors)

    if errors:
        raise ValueError("目录校验失败：" + "；".join(errors))
    return catalog


def load_catalog(path: Path) -> dict:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    return load_catalog_dict(data)


def evaluate_predicate(name: str, artifacts: dict, target: dict) -> bool:
    """求值已注册谓词；未知谓词失败关闭。"""
    predicate = PREDICATES.get(name)
    if predicate is None:
        raise ValueError(f"未知谓词 {name!r}")
    return bool(predicate(artifacts, target))


# ---------------------------------------------------------------------------
# 义务生成核心
# ---------------------------------------------------------------------------

PRIORITY_TIERS: dict[str, str] = {
    "P0": "CRITICAL",
    "P1": "HIGH",
    "P2": "MEDIUM",
    "P3": "LOW",
}
TIER_RANK: dict[str, int] = {"LOW": 0, "MEDIUM": 1, "HIGH": 2, "CRITICAL": 3}

_STATUS_ACTIVE = "active"
_STATUS_DEPRECATED = "deprecated"
_STATUS_PENDING = "pending_confirmation"

# required_evidence 字段的默认匹配方式；生成器可以按来源事实升级为 equals。
_FIELD_MATCH_DEFAULTS: dict[str, str] = {
    "requirement_id": "equals",
    "boundary_field": "equals",
    "boundary_value": "equals",
    "condition_values": "equals",
    "from_state": "equals",
    "event": "equals",
    "to_state": "equals",
    "role": "equals",
    "action": "equals",
    "owner": "equals",
    "operation_id": "equals",
    "operation": "equals",
    "expected_status": "equals",
    "expected_result": "equals",
    "expected_effect": "equals",
    "test_point_id": "non_empty",
    "input_partition": "non_empty",
    "expected_outcome": "non_empty",
    "expected_action": "non_empty",
    "invalid_input": "non_empty",
    "failure_mode": "non_empty",
    "expected_error": "non_empty",
    "expected_recovery": "non_empty",
    "expected_schema": "non_empty",
    "expected_state": "non_empty",
    "method": "equals",
    "path": "equals",
    "parameter_name": "equals",
    "status_code": "equals",
    "allowed_values": "enum",
    "expected_format": "equals",
    "parameter_values": "equals",
    "entity": "equals",
    "constraint_type": "equals",
    "security_control": "non_empty",
    "temporal_field": "equals",
    "timezone": "equals",
    "locale_field": "equals",
    "expected_behavior": "non_empty",
}


# 这些键只用于风险分层传播，不参与义务 ID 稳定性。
_TARGET_KEY_IGNORED = frozenset(
    {"type", "id", "requirement_id", "requirement_ids", "priority",
     "interface_criticality"}
)


def typed_target_key(target: dict) -> str:
    """为目标实例生成稳定、可区分的键；文档版本/章节不参与。"""
    target = target if isinstance(target, dict) else {}
    target_type = target.get("type") or "target"
    target_id = target.get("id") or ""

    if target_type == "requirement" and target.get("exception") is not None:
        return f"requirement:{target_id}|exception={target['exception']}"

    if target_type == "business_rule":
        parts = [
            f"business_rule:{target_id}",
            f"condition={target.get('condition', 0)}",
        ]
        if target.get("exception") is not None:
            parts.append(f"exception={target['exception']}")
        return "|".join(parts)

    if target_type == "requirement":
        return f"requirement:{target_id}|field={target.get('field', '')}"

    if target_type == "state":
        parts = [f"state:{target_id}"]
        for key in ("from", "to", "event"):
            if key in target:
                value = target[key]
                parts.append(f"{key}={'null' if value is None else value}")
        for key in sorted(
            key for key in target if key not in _TARGET_KEY_IGNORED
            and key not in {"from", "to", "event"}
        ):
            parts.append(f"{key}={target[key]}")
        return "|".join(parts)

    parts = [f"{target_type}:{target_id}"]
    for key in sorted(k for k in target if k not in _TARGET_KEY_IGNORED):
        parts.append(f"{key}={target[key]}")
    return "|".join(parts)


def compute_obligation_id(
    family: str,
    typed_target_key: str,
    dimension_id: str,
    coverage_item: str,
) -> str:
    """稳定义务 ID：COB-<FAMILY>-<sha256(key|dimension|item)[:12]>。"""
    payload = f"{typed_target_key}|{dimension_id}|{coverage_item}"
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]
    return f"COB-{family.upper()}-{digest}"


def _item_status(item: Any) -> str:
    if not isinstance(item, dict):
        return _STATUS_ACTIVE
    # Interface IR 使用布尔 `deprecated` 标记退役操作。
    if item.get("deprecated") is True:
        return _STATUS_DEPRECATED
    status = item.get("status")
    if status in {_STATUS_ACTIVE, _STATUS_DEPRECATED, _STATUS_PENDING}:
        return status
    # 缺省视为 active；未知状态不静默丢弃。
    return _STATUS_ACTIVE


def _is_pending(item: Any) -> bool:
    return _item_status(item) == _STATUS_PENDING


def _eligible(items: Iterable[Any]) -> list[dict]:
    return [
        item
        for item in items
        if isinstance(item, dict) and _item_status(item) != _STATUS_DEPRECATED
    ]


def _requirement_ids_of(source: Any, *, include_self: bool = False) -> list[str]:
    """读取来源声明的需求关联，用于把 P0/P1 风险层传播到派生义务。"""
    if not isinstance(source, dict):
        return []
    ids: list[str] = []
    for item in source.get("requirement_ids") or []:
        if isinstance(item, str) and item:
            ids.append(item)
    requirement_id = source.get("requirement_id")
    if isinstance(requirement_id, str) and requirement_id:
        ids.append(requirement_id)
    if include_self and isinstance(source.get("id"), str) and source.get("id"):
        ids.append(source["id"])
    return sorted(set(ids))


def _target_ids(artifacts: dict, target: dict) -> set[str]:
    """返回与该目标关联的所有需求/规则 ID，用于策略与风险等级合并。"""
    ids: set[str] = set()
    target = target if isinstance(target, dict) else {}
    if target.get("id"):
        ids.add(str(target["id"]))
    if target.get("requirement_id"):
        ids.add(str(target["requirement_id"]))
    for requirement_id in target.get("requirement_ids") or []:
        if isinstance(requirement_id, str) and requirement_id:
            ids.add(requirement_id)
    if target.get("type") == "business_rule" and target.get("id"):
        for rule in _rules(artifacts):
            if rule.get("id") == target["id"]:
                for requirement_id in rule.get("requirement_ids") or []:
                    ids.add(str(requirement_id))
    return ids


def _target_priorities(artifacts: dict, target: dict) -> list[str]:
    target = target if isinstance(target, dict) else {}
    priorities: list[str] = []
    if target.get("priority") in PRIORITY_TIERS:
        priorities.append(target["priority"])

    requirement_ids = _target_ids(artifacts, target)
    for requirement in _requirements(artifacts):
        if requirement.get("id") in requirement_ids and requirement.get("priority") in PRIORITY_TIERS:
            priorities.append(requirement["priority"])
    return priorities


def _interface_criticality_tier(target: dict) -> str | None:
    if not isinstance(target, dict):
        return None
    for key in ("interface_criticality", "criticality"):
        value = target.get(key)
        if isinstance(value, str) and value.strip().upper() in TIER_RANK:
            return value.strip().upper()
    return None


def determine_tier(artifacts: dict, target: dict, *, include_risk: bool = False) -> str:
    """按需求优先级、策略风险、接口关键度与（可选）风险 IR 取最高风险层。"""
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    tiers: list[str] = []

    for priority in _target_priorities(artifacts, target):
        tier = PRIORITY_TIERS.get(priority)
        if tier:
            tiers.append(tier)

    strategy = artifacts.get("strategy_ir")
    if isinstance(strategy, dict) and strategy.get("risk_level") in TIER_RANK:
        tiers.append(strategy["risk_level"])

    interface_tier = _interface_criticality_tier(target)
    if interface_tier:
        tiers.append(interface_tier)

    if include_risk:
        risk_ir = artifacts.get("risk_ir")
        target_ids = _target_ids(artifacts, target)
        for risk in _dicts(risk_ir.get("risks")) if isinstance(risk_ir, dict) else []:
            if risk.get("level") not in TIER_RANK:
                continue
            affected = {str(item) for item in risk.get("affected_requirements") or []}
            if target_ids & affected:
                tiers.append(risk["level"])

    if not tiers:
        # 缺省按 MEDIUM：宁可多生成，不静默漏项。
        return "MEDIUM"
    return max(tiers, key=lambda tier: TIER_RANK[tier])


def _items_for_tier(dimension: dict, tier: str) -> list[dict]:
    """按 risk_tiers 裁剪覆盖项；缺少某个 tier 时按 all 处理。"""
    items = [item for item in dimension.get("coverage_items") or [] if isinstance(item, dict)]
    risk_tiers = dimension.get("risk_tiers")
    selected: Any = "all"
    if isinstance(risk_tiers, dict):
        selected = risk_tiers.get(tier, "all")
    if selected == "all" or not isinstance(selected, list):
        return items
    allowed = set(selected)
    return [item for item in items if item.get("id") in allowed]


def _required_evidence(
    dimension: dict,
    expected_values: dict,
) -> list[dict]:
    evidence: list[dict] = []
    for entry in dimension.get("required_evidence") or []:
        if isinstance(entry, str):
            field = entry
            explicit_match = None
        elif isinstance(entry, dict):
            field = entry.get("field")
            explicit_match = entry.get("match")
        else:
            continue
        if not isinstance(field, str) or not field:
            continue
        match = explicit_match or _FIELD_MATCH_DEFAULTS.get(field, "present")
        if match in {"equals", "enum"} and field not in expected_values:
            # 没有可推导值时不能假装是精确匹配。
            match = "present"
        evidence.append({"field": field, "match": match})
    return evidence


def _make_raw(
    *,
    family: str,
    dimension: dict,
    coverage_item: str,
    target: dict,
    source_refs: Any,
    status: str = "uncovered",
    expected_values: dict | None = None,
    question: str | None = None,
) -> dict:
    raw = {
        "family": family,
        "dimension_id": dimension.get("id"),
        "coverage_item": coverage_item,
        "target": dict(target),
        "source_refs": source_refs if isinstance(source_refs, list) else [],
        "status": status,
    }
    if expected_values:
        raw["expected_values"] = expected_values
    if question:
        raw["question"] = question
    return raw


def _pending_question(req_id: str) -> str:
    return f"需求 {req_id} 状态为 pending_confirmation，请确认需求后再生成覆盖义务。"


def _generate_requirement(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    family = "requirement"
    dimension_id = dimension.get("id")
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        pending_source = _is_pending(requirement)
        source_refs = requirement.get("source_refs") or []

        if dimension_id == "REQ":
            if "requirement" not in item_ids:
                continue
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item="requirement",
                target=target,
                source_refs=source_refs,
                status="pending" if pending_source else "uncovered",
                expected_values={"requirement_id": req_id},
                question=_pending_question(req_id) if pending_source else None,
            ))
        elif dimension_id == "AC":
            if "acceptance_criterion" not in item_ids:
                continue
            criteria = requirement.get("acceptance_criteria")
            criteria = criteria if isinstance(criteria, list) else []
            if not criteria:
                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item="acceptance_criterion",
                    target=target,
                    source_refs=source_refs,
                    status="pending",
                    expected_values={"requirement_id": req_id},
                    question=f"需求 {req_id} 缺少 acceptance_criteria，无法生成验收标准覆盖义务。",
                ))
                continue
            for index, _criterion in enumerate(criteria):
                criterion_target = {
                    "type": "acceptance_criterion",
                    "id": req_id,
                    "index": index,
                }
                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item="acceptance_criterion",
                    target=criterion_target,
                    source_refs=source_refs,
                    status="pending" if pending_source else "uncovered",
                    expected_values={"requirement_id": req_id},
                    question=_pending_question(req_id) if pending_source else None,
                ))
    return obligations


_BVA_ITEMS = ("min", "min_inside", "min_outside", "max", "max_inside", "max_outside")


def _first_present(value: dict, keys: Iterable[str]) -> tuple[bool, Any]:
    for key in keys:
        if key in value and value[key] is not None:
            return True, value[key]
    return False, None


def _shift(value: Any, delta: int | float) -> Any:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError("non-numeric boundary")
    return value + delta


def _numeric(value: Any) -> int | float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _bva_step(
    boundary: dict,
    lower: Any,
    upper: Any,
    has_lower: bool,
    has_upper: bool,
) -> int | float | None:
    """推导安全步长；不安全时返回 None，由调用方生成 pending。"""
    multiple_of = _numeric(boundary.get("multiple_of"))
    if multiple_of is not None and multiple_of > 0:
        return multiple_of

    precision = boundary.get("precision")
    if (
        isinstance(precision, int)
        and not isinstance(precision, bool)
        and precision >= 0
    ):
        return 10.0 ** -precision

    if has_lower and has_upper:
        low = _numeric(lower)
        high = _numeric(upper)
        if low is None or high is None or high <= low:
            # 退化或非数值区间没有安全的“内侧”样本。
            return None
        if isinstance(low, int) and isinstance(high, int):
            return 1
        return (high - low) / 2

    value = lower if has_lower else upper
    numeric = _numeric(value)
    if numeric is None:
        return None
    if isinstance(numeric, int):
        return 1
    try:
        step = math.ulp(float(numeric))
    except (OverflowError, ValueError):
        return None
    return step if step > 0 else None


def _boundary_value(
    item_id: str,
    lower: Any,
    upper: Any,
    boundary: dict,
    has_lower: bool,
    has_upper: bool,
) -> Any:
    inclusive_min = boundary.get("inclusive_min", True)
    inclusive_max = boundary.get("inclusive_max", True)
    if item_id == "min":
        return lower
    if item_id == "max":
        return upper
    # 排他边界本身即可作为外侧样本，无需步长。
    if item_id == "min_outside" and not inclusive_min:
        return lower
    if item_id == "max_outside" and not inclusive_max:
        return upper

    step = _bva_step(boundary, lower, upper, has_lower, has_upper)
    if step is None or step <= 0:
        raise ValueError("no safe boundary step")

    if item_id == "min_inside":
        value = _shift(lower, step)
        if has_upper:
            if value > upper or (value == upper and not inclusive_max):
                raise ValueError("min_inside outside range")
        return value
    if item_id == "min_outside":
        return _shift(lower, -step)
    if item_id == "max_inside":
        value = _shift(upper, -step)
        if has_lower:
            if value < lower or (value == lower and not inclusive_min):
                raise ValueError("max_inside outside range")
        return value
    if item_id == "max_outside":
        return _shift(upper, step)
    raise KeyError(item_id)


_BOUNDARY_DIMENSIONS = {"BVA", "LENGTH", "DECIMAL", "COLLECTION"}
_LENGTH_ITEMS = ("min_length", "max_length", "max_length_plus_one")
_DECIMAL_ITEMS = ("precision",)
_COLLECTION_ITEMS = ("empty", "single", "max", "max_plus_one")
_COLLECTION_MAX_KEYS = (
    "max_items", "maxItems", "max_size", "maxSize",
    "maxElements", "cardinality", "max_length", "maxLength",
)


def _collection_max(value: dict) -> int | float | None:
    for key in _COLLECTION_MAX_KEYS:
        candidate = value.get(key)
        if isinstance(candidate, (int, float)) and not isinstance(candidate, bool):
            return candidate
    return None


def _collection_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for entry in _data_source_entries(artifacts):
        entity = entry.get("entity") or {}
        sources.append({
            "id": entry["name"],
            "field": entry["name"],
            "max": _collection_max(entity),
            "source": entry.get("source") or entity,
            "source_refs": entry.get("source_refs") or [],
            "requirement_ids": _entry_requirement_ids(entry),
            "pending": _is_pending(entry.get("source")),
        })
    for requirement in _eligible(_requirements(artifacts)):
        for boundary in _dicts(requirement.get("boundaries")):
            if not (
                boundary.get("collection") is True
                or _collection_max(boundary) is not None
            ):
                continue
            field = boundary.get("field") or boundary.get("name")
            sources.append({
                "id": str(field or boundary.get("id") or ""),
                "field": field,
                "max": _collection_max(boundary),
                "source": requirement,
                "source_refs": requirement.get("source_refs") or [],
                "requirement_ids": _requirement_ids_of(
                    requirement, include_self=True
                ),
                "pending": _is_pending(requirement),
            })
    for interface in _eligible(_interfaces(artifacts)):
        for parameter in _dicts(interface.get("parameters")):
            schema = parameter.get("schema")
            schema = schema if isinstance(schema, dict) else {}
            max_value = _collection_max(parameter)
            if max_value is None:
                max_value = _collection_max(schema)
            is_array = schema.get("type") in {"array", "list"} or parameter.get("type") in {
                "array", "list",
            }
            if not is_array and max_value is None:
                continue
            sources.append({
                "id": str(parameter.get("name") or interface.get("id") or ""),
                "field": parameter.get("name"),
                "max": max_value,
                "source": interface,
                "source_refs": interface.get("source_refs") or [],
                "requirement_ids": _requirement_ids_of(interface),
                "pending": _is_pending(interface),
            })
    return [source for source in sources if source.get("field")]


def _generate_collection(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    obligations: list[dict] = []
    sources = _collection_sources(artifacts)
    if not sources:
        target = {"type": "collection", "id": "collection"}
        selected = {item.get("id") for item in items_for_tier(target)}
        for item_id in _COLLECTION_ITEMS:
            if item_id not in selected:
                continue
            obligations.append(_make_raw(
                family="boundary",
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=_stable_source_refs("boundary:COLLECTION"),
                status="pending",
                question="存在数据实体但缺少集合来源/容量声明，无法生成集合覆盖义务。",
            ))
        return obligations

    for source in sources:
        field = source["field"]
        target = {"type": "collection", "id": str(field), "field": field}
        if source.get("requirement_ids"):
            target["requirement_ids"] = list(source["requirement_ids"])
        selected = {item.get("id") for item in items_for_tier(target)}
        maximum = source.get("max")
        base_status = "pending" if source.get("pending") else "uncovered"
        for item_id in _COLLECTION_ITEMS:
            if item_id not in selected:
                continue
            status = base_status
            question = None
            expected: dict = {"boundary_field": field}
            if item_id == "empty":
                expected["boundary_value"] = 0
            elif item_id == "single":
                expected["boundary_value"] = 1
            elif maximum is not None:
                expected["boundary_value"] = (
                    maximum if item_id == "max" else maximum + 1
                )
            else:
                status = "pending"
                question = (
                    f"集合 {field} 缺少 max_items/max_length 等容量声明，"
                    f"无法推导 {item_id} 的期望值。"
                )
            if base_status == "pending":
                question = _pending_question(str(source.get("id") or field))
            obligations.append(_make_raw(
                family="boundary",
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=source.get("source_refs") or [],
                status=status,
                expected_values=expected,
                question=question if status == "pending" else None,
            ))
    return obligations


def _generate_boundary(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id not in _BOUNDARY_DIMENSIONS:
        return []
    if dimension_id == "COLLECTION":
        return _generate_collection(artifacts, dimension, items_for_tier)
    family = "boundary"
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        source_refs = requirement.get("source_refs") or []
        pending_source = _is_pending(requirement)
        for boundary in _dicts(requirement.get("boundaries")):
            # 维度谓词是全局的；这里再按边界实例裁剪，避免跨维度误报 pending。
            if dimension_id == "LENGTH" and not _boundary_has_length(boundary):
                continue
            if dimension_id == "DECIMAL" and not _boundary_has_decimal(boundary):
                continue
            field = boundary.get("field") or boundary.get("name")
            target = {"type": "requirement", "id": req_id}
            if field:
                target["field"] = field
            available = items_for_tier(target)

            if dimension_id == "BVA":
                selected = [item for item in available if item.get("id") in _BVA_ITEMS]
                has_lower, lower = _first_present(boundary, ("min", "minimum"))
                has_upper, upper = _first_present(boundary, ("max", "maximum"))
            elif dimension_id == "LENGTH":
                selected = [item for item in available if item.get("id") in _LENGTH_ITEMS]
                has_lower, lower = _first_present(boundary, ("min_length", "minLength"))
                has_upper, upper = _first_present(boundary, ("max_length", "maxLength"))
            else:  # DECIMAL
                selected = [item for item in available if item.get("id") in _DECIMAL_ITEMS]
                has_lower, lower = _first_present(boundary, ("precision",))
                has_upper, upper = False, None

            for item in selected:
                item_id = item.get("id")
                status = "pending" if pending_source else "uncovered"
                expected: dict = {}
                question: str | None = None

                needs_lower = item_id in {
                    "min", "min_inside", "min_outside",
                    "min_length", "precision",
                }
                needs_upper = item_id in {
                    "max", "max_inside", "max_outside",
                    "max_length", "max_length_plus_one",
                }

                if not field:
                    status = "pending"
                    question = "边界缺少 field，无法推导 boundary_field。"
                elif needs_lower and not has_lower:
                    status = "pending"
                    question = f"边界 {field} 缺少 {item_id} 所需的值，无法推导期望值。"
                    expected = {"boundary_field": field}
                elif needs_upper and not has_upper:
                    status = "pending"
                    question = f"边界 {field} 缺少 {item_id} 所需的值，无法推导期望值。"
                    expected = {"boundary_field": field}
                else:
                    try:
                        if dimension_id == "BVA":
                            value = _boundary_value(
                                item_id, lower, upper, boundary,
                                has_lower, has_upper,
                            )
                        elif item_id == "max_length_plus_one":
                            value = _shift(upper, 1)
                        elif item_id == "max_length":
                            value = upper
                        elif item_id == "min_length":
                            value = lower
                        else:  # DECIMAL precision
                            value = lower
                    except (KeyError, TypeError, ValueError):
                        status = "pending"
                        expected = {"boundary_field": field}
                        question = f"边界 {field} 的值无法推导 {item_id} 的期望值。"
                    else:
                        expected = {"boundary_field": field, "boundary_value": value}

                if pending_source:
                    question = _pending_question(req_id)

                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=source_refs,
                    status=status,
                    expected_values=expected,
                    question=question if status == "pending" else None,
                ))
    return obligations


def _generate_functional_rule(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    obligations: list[dict] = []
    for rule in _eligible(_rules(artifacts)):
        rule_id = rule.get("id") or ""
        target = {"type": "business_rule", "id": rule_id, "rule": rule_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        if "business_rule" not in item_ids:
            continue

        conditions = rule.get("conditions")
        has_conditions = isinstance(conditions, list) and len(conditions) > 0
        pending_source = _is_pending(rule)
        if has_conditions:
            status = "pending" if pending_source else "uncovered"
            question = (
                f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"
                if pending_source else None
            )
        else:
            status = "pending"
            question = f"业务规则 {rule_id} 缺少 conditions，无法生成业务规则覆盖义务。"

        obligations.append(_make_raw(
            family="functional",
            dimension=dimension,
            coverage_item="business_rule",
            target=target,
            source_refs=rule.get("source_refs") or [],
            status=status,
            question=question,
        ))
    return obligations


def _generate_functional(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id == "RULE":
        return _generate_functional_rule(artifacts, dimension, items_for_tier)
    if dimension_id not in {"EP-VALID", "EP-INVALID"}:
        return []
    coverage_item = "valid_partition" if dimension_id == "EP-VALID" else "invalid_partition"
    family = "functional"
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        if coverage_item not in item_ids:
            continue
        # 只有存在可划分的结构化输入时才生成有效/无效分区。
        if not (
            _has_any_key(requirement, ("inputs",))
            or _has_any_key(requirement, ("boundaries",))
            or _has_any_key(requirement, ("exceptions",))
        ):
            continue
        pending_source = _is_pending(requirement)
        obligations.append(_make_raw(
            family=family,
            dimension=dimension,
            coverage_item=coverage_item,
            target=target,
            source_refs=requirement.get("source_refs") or [],
            status="pending" if pending_source else "uncovered",
            question=_pending_question(req_id) if pending_source else None,
        ))
    return obligations


_EXCEPTION_KEYWORDS: dict[str, tuple[str, ...]] = {
    "TIMEOUT": ("timeout", "timed out", "超时"),
    "RETRY": ("retry", "重试"),
    "CANCEL": ("cancel", "取消"),
    "CONCURRENCY": ("concurrent", "race", "lock", "并发", "竞争"),
    "RESOURCE": ("resource", "exhaust", "memory", "disk", "资源", "耗尽"),
    "DEPENDENCY": ("dependency", "third-party", "down", "依赖", "第三方"),
    "PARTIAL": ("partial", "部分"),
    "RECOVERY": ("recover", "restore", "恢复"),
    "NETWORK": ("network", "offline", "disconnect", "断网", "网络"),
    "RANGE": ("range", "out of bound", "越界", "范围"),
    "TYPE": ("type", "类型"),
    "FORMAT": ("format", "malformed", "invalid format", "格式"),
    "NULL": ("null", "missing", "empty", "空值", "缺失"),
}

_THRESHOLD_DIMENSIONS = {"TIMEOUT", "RETRY", "RESOURCE"}


def _classify_exception(text: str) -> str | None:
    lowered = text.lower()
    for dimension_id, keywords in _EXCEPTION_KEYWORDS.items():
        if any(keyword in lowered for keyword in keywords):
            return dimension_id
    return None


def _exception_text(exception: Any) -> str | None:
    if isinstance(exception, str):
        return exception
    if isinstance(exception, dict):
        for key in ("description", "text", "message"):
            if isinstance(exception.get(key), str) and exception[key]:
                return exception[key]
    return None


def _exception_policy_present(exception: Any, dimension_id: str) -> bool:
    if not isinstance(exception, dict):
        return False
    if dimension_id == "TIMEOUT":
        return exception.get("timeout_ms") is not None or exception.get("timeout") is not None
    if dimension_id == "RETRY":
        return exception.get("retry_count") is not None or exception.get("max_retries") is not None
    if dimension_id == "RESOURCE":
        return exception.get("limit") is not None or exception.get("threshold") is not None
    return False


def _threshold_question(text: str, dimension_id: str) -> str:
    field = {
        "TIMEOUT": "超时阈值",
        "RETRY": "重试次数/退避策略",
        "RESOURCE": "资源上限/阈值",
    }[dimension_id]
    return f"异常 '{text}' 缺少{field}，请补充后再生成覆盖义务。"


def _exception_instances(
    artifacts: dict,
    dimension_id: str,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    obligations: list[dict] = []

    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        pending_source = _is_pending(requirement)
        for exception in requirement.get("exceptions") or []:
            text = _exception_text(exception)
            if text is None:
                continue
            classification = _classify_exception(text)
            if classification is None:
                # 无法归类时在 NULL 维度生成 pending，绝不静默丢弃。
                if dimension_id != "NULL":
                    continue
                status = "pending"
                question = f"异常 '{text}' 无法归类到具体异常类型，请补充结构化异常信息。"
            elif classification != dimension_id:
                continue
            elif dimension_id in _THRESHOLD_DIMENSIONS and not _exception_policy_present(
                exception, dimension_id
            ):
                status = "pending"
                question = _threshold_question(text, dimension_id)
            else:
                status = "uncovered"
                question = None

            if pending_source:
                status = "pending"
                question = _pending_question(req_id)

            if status == "pending" and not question:
                question = f"异常 '{text}' 信息不足，无法生成覆盖义务。"

            selected = [
                item for item in items_for_tier(target)
                if item.get("id") is not None
            ]
            for item in selected:
                obligations.append(_make_raw(
                    family="exception",
                    dimension=dimension,
                    coverage_item=item["id"],
                    target={"type": "requirement", "id": req_id, "exception": text},
                    source_refs=requirement.get("source_refs") or [],
                    status=status,
                    question=question if status == "pending" else None,
                ))

    for rule in _eligible(_rules(artifacts)):
        rule_id = rule.get("id") or ""
        target = {"type": "business_rule", "id": rule_id}
        pending_source = _is_pending(rule)
        for exception in rule.get("exceptions") or []:
            text = _exception_text(exception)
            if text is None:
                continue
            classification = _classify_exception(text)
            if classification is None:
                if dimension_id != "NULL":
                    continue
                status = "pending"
                question = f"异常 '{text}' 无法归类到具体异常类型，请补充结构化异常信息。"
            elif classification != dimension_id:
                continue
            elif dimension_id in _THRESHOLD_DIMENSIONS and not _exception_policy_present(
                exception, dimension_id
            ):
                status = "pending"
                question = _threshold_question(text, dimension_id)
            else:
                status = "uncovered"
                question = None

            if pending_source:
                status = "pending"
                question = f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"

            if status == "pending" and not question:
                question = f"异常 '{text}' 信息不足，无法生成覆盖义务。"

            selected = [
                item for item in items_for_tier(target)
                if item.get("id") is not None
            ]
            for item in selected:
                obligations.append(_make_raw(
                    family="exception",
                    dimension=dimension,
                    coverage_item=item["id"],
                    target={
                        "type": "business_rule",
                        "id": rule_id,
                        "condition": 0,
                        "exception": text,
                    },
                    source_refs=rule.get("source_refs") or [],
                    status=status,
                    question=question if status == "pending" else None,
                ))
    return obligations


def _generate_exception(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    return _exception_instances(
        artifacts,
        str(dimension.get("id") or ""),
        dimension,
        items_for_tier,
    )


# ---------------------------------------------------------------------------
# decision / state / permission 生成器
# ---------------------------------------------------------------------------

_MAX_DECISION_COMBINATIONS = 256


def _first_text(value: dict, keys: Iterable[str]) -> str | None:
    for key in keys:
        candidate = value.get(key)
        if isinstance(candidate, str) and candidate:
            return candidate
    return None


def _names(values: Any) -> list[str]:
    """把字符串或 {id/name} 对象列表归一化为名称列表。"""
    result: list[str] = []
    for value in values if isinstance(values, list) else []:
        if isinstance(value, str) and value:
            result.append(value)
        elif isinstance(value, dict):
            name = value.get("id") or value.get("name")
            if isinstance(name, str) and name:
                result.append(name)
    return result


def _item_selected(
    items_for_tier: Callable[[dict], list[dict]],
    target: dict,
    item_id: str,
) -> bool:
    return item_id in {item.get("id") for item in items_for_tier(target)}


# -- state ------------------------------------------------------------------

_STATE_DIMENSION_ITEMS = {
    "STATE": "state",
    "TRANS-VALID": "transition_valid",
    "TRANS-INVALID": "transition_invalid",
    "TRANS-PAIR": "transition_pair",
    "GUARD": "guard",
    "SIDE-EFFECT": "side_effect",
    "TERMINAL": "terminal",
    "ROUND-TRIP": "round_trip",
}


def _state_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for model in _eligible(_models(artifacts)):
        if model.get("type") != "state_transition":
            continue
        sources.append({
            "id": str(model.get("id") or ""),
            "states": model.get("states"),
            "transitions": model.get("transitions"),
            "source": model,
            "requirement_ids": _requirement_ids_of(model),
            "is_model": True,
        })
    if sources:
        return sources
    # 没有结构化模型时，requirement.states 仍可作为状态来源。
    for requirement in _eligible(_requirements(artifacts)):
        if not _has_any_key(requirement, ("states",)):
            continue
        sources.append({
            "id": str(requirement.get("id") or ""),
            "states": requirement.get("states"),
            "transitions": requirement.get("transitions"),
            "source": requirement,
            "requirement_ids": _requirement_ids_of(
                requirement, include_self=True
            ),
            "is_model": False,
        })
    return sources


def _state_label(source: dict) -> str:
    return (
        f"状态模型 {source['id']}"
        if source["is_model"]
        else f"需求 {source['id']}"
    )


def _generate_state(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _STATE_DIMENSION_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    family = "state"
    obligations: list[dict] = []

    for source in _state_sources(artifacts):
        source_model = source["source"]
        source_id = source["id"]
        label = _state_label(source)
        pending_source = _is_pending(source_model)
        source_refs = source_model.get("source_refs") or []
        base_target = {"type": "state", "id": source_id}
        if source.get("requirement_ids"):
            base_target["requirement_ids"] = list(source["requirement_ids"])
        if not _item_selected(items_for_tier, base_target, item_id):
            continue

        declared = _names(source["states"])
        transitions = _dicts(source["transitions"])
        valid: list[dict] = []
        malformed: list[dict] = []
        for index, transition in enumerate(transitions):
            from_state = _first_text(transition, ("from_state", "from"))
            event = _first_text(transition, ("event",))
            to_state = _first_text(transition, ("to_state", "to"))
            if from_state is None or event is None or to_state is None:
                malformed.append({"index": index, "transition": transition})
                continue
            valid.append({
                "index": index,
                "transition": transition,
                "from": from_state,
                "event": event,
                "to": to_state,
            })
        states = sorted(
            set(declared)
            | {item["from"] for item in valid}
            | {item["to"] for item in valid}
        )
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(source_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"{label} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if dimension_id == "STATE":
            if not states:
                add(base_target, {}, status="pending",
                    question=f"{label} 缺少 states，无法生成状态覆盖义务。")
                continue
            for state in states:
                add({**base_target, "state": state}, {"to_state": state})
            continue

        if not transitions:
            add(base_target, {}, status="pending",
                question=f"{label} 有 states 但缺少 transitions，无法生成 {item_id} 覆盖义务。")
            continue

        if not valid:
            add(base_target, {}, status="pending",
                question=f"{label} 的 transitions 缺少 from_state/event/to_state，无法推导 {item_id}。")
            continue

        if dimension_id == "TRANS-VALID":
            for item in valid:
                transition = item["transition"]
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "to_state": item["to"],
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            for malformed_item in malformed:
                transition = malformed_item["transition"]
                add(
                    {
                        **base_target,
                        "transition": transition.get("id") or malformed_item["index"],
                    },
                    {},
                    status="pending",
                    question=f"{label} 的迁移缺少 from_state/event/to_state。",
                )
            continue

        if dimension_id == "TRANS-INVALID":
            valid_pairs = {(item["from"], item["event"]) for item in valid}
            events = sorted({item["event"] for item in valid})
            for state in states:
                for event in events:
                    if (state, event) in valid_pairs:
                        continue
                    add(
                        {**base_target, "from": state, "to": None, "event": event},
                        {"from_state": state, "event": event, "to_state": None},
                    )
            continue

        if dimension_id == "TRANS-PAIR":
            pairs = sorted({(item["from"], item["to"]) for item in valid})
            for from_state, to_state in pairs:
                add(
                    {**base_target, "from": from_state, "to": to_state, "pair": True},
                    {"from_state": from_state, "to_state": to_state},
                )
            continue

        if dimension_id == "GUARD":
            for item in valid:
                transition = item["transition"]
                if not _has_any_key(transition, ("guard", "guards")):
                    continue
                guards = transition.get("guards")
                guard = guards if isinstance(guards, list) and guards else transition.get("guard")
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                        "transition": transition.get("id") or item["index"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "to_state": item["to"],
                        "guard": guard,
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            continue

        if dimension_id == "SIDE-EFFECT":
            for item in valid:
                transition = item["transition"]
                side_effects = transition.get("side_effects")
                if not (isinstance(side_effects, list) and side_effects):
                    continue
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                        "transition": transition.get("id") or item["index"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "expected_effect": side_effects,
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            continue

        if dimension_id == "TERMINAL":
            outgoing = {item["from"] for item in valid}
            for state in states:
                if state in outgoing:
                    continue
                add(
                    {**base_target, "state": state},
                    {"expected_state": state},
                )
            continue

        if dimension_id == "ROUND-TRIP":
            adjacency: dict[str, set[str]] = {}
            for item in valid:
                adjacency.setdefault(item["from"], set()).add(item["to"])

            def can_return(start: str) -> bool:
                stack = list(adjacency.get(start, ()))
                seen: set[str] = set()
                while stack:
                    current = stack.pop()
                    if current == start:
                        return True
                    if current in seen:
                        continue
                    seen.add(current)
                    stack.extend(adjacency.get(current, ()))
                return False

            for state in states:
                if not can_return(state):
                    continue
                add(
                    {**base_target, "from": state, "to": state, "round_trip": True},
                    {"from_state": state, "to_state": state},
                )
            continue

    return obligations


# -- decision ---------------------------------------------------------------

_DECISION_DIMENSION_ITEMS = {
    "RULE": "rule",
    "ACTION": "action",
    "IMPOSSIBLE": "impossible",
    "CONFLICT": "conflict",
}


def _decision_models(artifacts: dict) -> list[dict]:
    return [
        model for model in _eligible(_models(artifacts))
        if model.get("type") == "decision_table"
    ]


def _canonical_dict(value: dict) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def _rule_covers(rule: dict, vector: dict) -> bool:
    when = rule.get("when")
    if not isinstance(when, dict) or not when:
        return False
    return all(
        key in vector and vector[key] == value
        for key, value in when.items()
    )


def _rule_actions(rule: dict) -> list[str]:
    actions = rule.get("actions")
    if isinstance(actions, str):
        actions = [actions]
    if not isinstance(actions, list):
        return []
    return [action for action in actions if isinstance(action, str) and action]


def _generate_decision(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _DECISION_DIMENSION_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    family = "decision"
    obligations: list[dict] = []

    models = _decision_models(artifacts)
    if not models:
        # 谓词可能由业务规则 conditions 触发；没有结构化决策表时给出 pending。
        for rule in _eligible(_rules(artifacts)):
            if not _has_any_key(rule, ("conditions",)):
                continue
            rule_id = str(rule.get("id") or "")
            target = {"type": "decision", "id": rule_id, "rule": rule_id}
            requirement_ids = _requirement_ids_of(rule)
            if requirement_ids:
                target["requirement_ids"] = requirement_ids
            if not _item_selected(items_for_tier, target, item_id):
                continue
            question = (
                f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"
                if _is_pending(rule)
                else f"业务规则 {rule_id} 缺少结构化 decision_table 模型，无法生成决策覆盖义务。"
            )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=rule.get("source_refs") or [],
                status="pending",
                question=question,
            ))
        return obligations

    for model in models:
        model_id = str(model.get("id") or "")
        base_target = {"type": "decision", "id": model_id}
        requirement_ids = _requirement_ids_of(model)
        if not requirement_ids:
            for rule in _rules(artifacts):
                if rule.get("id") == model_id:
                    requirement_ids = _requirement_ids_of(rule)
                    break
        if requirement_ids:
            base_target["requirement_ids"] = requirement_ids
        if not _item_selected(items_for_tier, base_target, item_id):
            continue
        pending_source = _is_pending(model)
        source_refs = model.get("source_refs") or []
        conditions = _dicts(model.get("conditions"))
        rules = _eligible(_dicts(model.get("rules") or model.get("decisions")))
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(model_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"决策模型 {model_id} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if dimension_id == "RULE":
            if not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 rules，无法生成规则覆盖义务。")
                continue
            for index, rule in enumerate(rules):
                rule_id = str(rule.get("id") or f"#{index}")
                target = {**base_target, "rule": rule_id}
                when = rule.get("when")
                actions = _rule_actions(rule)
                status: str | None = None
                question: str | None = None
                if pending_source:
                    status, question = "pending", pending_question
                elif _is_pending(rule):
                    status = "pending"
                    question = (
                        f"决策规则 {rule_id} 状态为 pending_confirmation，"
                        "请确认规则后再生成覆盖义务。"
                    )
                elif not isinstance(when, dict) or not when:
                    status = "pending"
                    question = f"决策规则 {rule_id} 缺少 when 条件向量，无法推导期望动作。"
                elif not actions:
                    status = "pending"
                    question = f"决策规则 {rule_id} 缺少 actions，无法推导期望动作。"
                expected: dict = {"rule_id": rule_id}
                if isinstance(when, dict) and when:
                    expected["condition_values"] = when
                if actions:
                    expected["expected_action"] = (
                        actions[0] if len(actions) == 1 else actions
                    )
                add(target, expected, status=status, question=question)
            continue

        if dimension_id == "ACTION":
            action_set = set(_names(model.get("actions")))
            for rule in rules:
                action_set.update(_rule_actions(rule))
            actions = sorted(action_set)
            if not actions:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 actions，无法生成动作覆盖义务。")
                continue
            for action in actions:
                add(
                    {**base_target, "action": action},
                    {"action": action, "expected_action": action},
                )
            continue

        if dimension_id == "IMPOSSIBLE":
            if not conditions or not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 conditions 或 rules，无法推导不可达组合。")
                continue
            if any(
                not isinstance(rule.get("when"), dict) or not rule.get("when")
                for rule in rules
            ):
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 rules 缺少 when 条件向量，无法推导不可达组合。")
                continue
            names: list[str] = []
            value_lists: list[list[Any]] = []
            invalid = False
            for condition in conditions:
                name = condition.get("name")
                values = condition.get("values")
                if (
                    not isinstance(name, str) or not name
                    or not isinstance(values, list) or not values
                ):
                    invalid = True
                    break
                names.append(name)
                value_lists.append(values)
            if invalid:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 conditions 缺少 name/values，无法推导不可达组合。")
                continue
            total = math.prod(len(values) for values in value_lists)
            if total > _MAX_DECISION_COMBINATIONS:
                add(base_target, {}, status="pending",
                    question=(
                        f"决策模型 {model_id} 的条件组合数 {total} 超过上限 "
                        f"{_MAX_DECISION_COMBINATIONS}，请拆分决策表。"
                    ))
                continue
            for combination in itertools.product(*value_lists):
                vector = dict(zip(names, combination))
                if any(_rule_covers(rule, vector) for rule in rules):
                    continue
                add(
                    {**base_target, "combination": _canonical_dict(vector)},
                    {"condition_values": vector},
                )
            continue

        if dimension_id == "CONFLICT":
            if not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 rules，无法检测规则冲突。")
                continue
            groups: dict[str, dict] = {}
            for index, rule in enumerate(rules):
                when = rule.get("when")
                if not isinstance(when, dict) or not when:
                    continue
                key = _canonical_dict(when)
                group = groups.setdefault(key, {"when": when, "rule_ids": []})
                group["rule_ids"].append(str(rule.get("id") or f"#{index}"))
            if not groups:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 rules 缺少 when 条件向量，无法检测规则冲突。")
                continue
            for group in groups.values():
                if len(group["rule_ids"]) < 2:
                    continue
                add(
                    {**base_target, "combination": _canonical_dict(group["when"])},
                    {
                        "condition_values": group["when"],
                        "rule_ids": group["rule_ids"],
                    },
                )
            continue

    return obligations


# -- permission -------------------------------------------------------------

_PERMISSION_DIMENSION_ITEMS = {
    "ALLOW": ("allow",),
    "DENY": ("deny",),
    "OWNERSHIP": ("allow_owner", "deny_other"),
    "ESCALATION": ("escalation",),
    "UNAUTHENTICATED": ("unauthenticated",),
    "CROSS-TENANT": ("cross_tenant",),
}

_UNAUTHENTICATED_ROLES = {"anonymous", "unauthenticated", "guest"}
_CROSS_TENANT_MARKERS = {"cross_tenant", "cross-tenant"}


def _permission_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for model in _eligible(_models(artifacts)):
        if model.get("type") != "role_permission":
            continue
        sources.append({
            "id": str(model.get("id") or ""),
            "roles": model.get("roles"),
            "permissions": model.get("permissions"),
            "source": model,
            "requirement_ids": _requirement_ids_of(model),
            "is_model": True,
        })
    if sources:
        return sources
    for requirement in _eligible(_requirements(artifacts)):
        if not _has_any_key(requirement, ("roles",)):
            continue
        sources.append({
            "id": str(requirement.get("id") or ""),
            "roles": requirement.get("roles"),
            "permissions": requirement.get("permissions"),
            "source": requirement,
            "requirement_ids": _requirement_ids_of(
                requirement, include_self=True
            ),
            "is_model": False,
        })
    return sources


def _permission_role(entry: dict) -> str | None:
    role = entry.get("role")
    if isinstance(role, dict):
        role = role.get("name") or role.get("id")
    return role if isinstance(role, str) and role else None


def _permission_owner(entry: dict) -> str:
    """归一化资源归属，避免 ``own`` 生成幽灵的 owner/other 组合。"""
    raw = entry.get("ownership") or entry.get("owner") or "owner"
    value = str(raw).strip().lower()
    aliases = {
        "own": "owner",
        "self": "owner",
        "mine": "owner",
        "others": "other",
        "someone_else": "other",
    }
    return aliases.get(value, value or "owner")


def _permission_effect(entry: dict) -> str:
    return "allow" if entry.get("effect") == "allow" else "deny"


def _generate_permission(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_ids = _PERMISSION_DIMENSION_ITEMS.get(dimension_id)
    if item_ids is None:
        return []
    family = "permission"
    obligations: list[dict] = []

    for source in _permission_sources(artifacts):
        source_model = source["source"]
        source_id = source["id"]
        pending_source = _is_pending(source_model)
        source_refs = source_model.get("source_refs") or []
        base_target = {"type": "permission", "id": source_id}
        if source.get("requirement_ids"):
            base_target["requirement_ids"] = list(source["requirement_ids"])
        selected = {item.get("id") for item in items_for_tier(base_target)}
        if not selected & set(item_ids):
            continue

        permissions = [
            entry
            for entry in _eligible(_dicts(source["permissions"]))
            if _permission_role(entry) is not None
        ]
        roles = sorted(
            set(_names(source["roles"]))
            | {role for role in (_permission_role(entry) for entry in permissions) if role}
        )
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(source_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            coverage_item: str,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if coverage_item not in selected:
                return
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"权限模型 {source_id} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=coverage_item,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if not roles and not permissions:
            for item_id in item_ids:
                add(
                    base_target, {}, item_id, status="pending",
                    question=f"权限模型 {source_id} 缺少 roles/permissions，无法生成权限覆盖义务。",
                )
            continue

        action_set: set[str] = set(_names(source_model.get("actions")))
        for entry in permissions:
            action = entry.get("action")
            if isinstance(action, str) and action:
                action_set.add(action)
        actions = sorted(action_set) or ["*"]

        def emit(
            role: str,
            action: str,
            owner: str,
            effect: str,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            expected = {
                "role": role,
                "action": action,
                "owner": owner,
                "expected_result": effect,
            }
            target = {
                **base_target,
                "role": role,
                "action": action,
                "owner": owner,
            }
            if effect == "allow":
                add(target, expected, "allow",
                    status=status, question=question)
            else:
                add(target, expected, "deny",
                    status=status, question=question)
            if owner == "other" and effect == "deny":
                add(target, expected, "deny_other",
                    status=status, question=question)
            elif owner == "owner" and effect == "allow":
                add(target, expected, "allow_owner",
                    status=status, question=question)

        # 只为显式声明的 (role, action, owner) 生成权限义务，避免
        # ownership: "own" 派生幽灵的 other/deny 组合。
        declared_roles: set[str] = set()
        for entry in permissions:
            role = _permission_role(entry)
            if role is None:
                continue
            declared_roles.add(role)
            action = entry.get("action")
            action = action if isinstance(action, str) and action else "*"
            owner = _permission_owner(entry)
            effect = _permission_effect(entry)
            entry_status = None
            entry_question = None
            if _is_pending(entry):
                entry_status = "pending"
                entry_question = (
                    f"权限条目 {role}/{action}/{owner} 状态为 "
                    "pending_confirmation，请确认后再生成覆盖义务。"
                )
            emit(role, action, owner, effect,
                 status=entry_status, question=entry_question)

        for role in roles or ["*"]:
            if role in declared_roles:
                continue
            # 有角色但无权限声明：按角色生成默认拒绝。
            emit(role, "*", "owner", "deny")

        if "escalation" in selected:
            escalation_roles: set[str] = set()
            declaration = (
                source_model.get("escalations")
                or source_model.get("escalation")
            )
            if isinstance(declaration, dict):
                escalation_roles.update(_names(declaration.get("roles")))
                if declaration.get("enabled") is True:
                    escalation_roles.update(roles)
            elif isinstance(declaration, list):
                escalation_roles.update(_names(declaration))
            elif declaration is True:
                escalation_roles.update(roles)
            for entry in permissions:
                if (
                    entry.get("escalation") is True
                    or entry.get("effect") in {"escalate", "escalation"}
                ):
                    role = _permission_role(entry)
                    if role:
                        escalation_roles.add(role)
            if not escalation_roles:
                add(
                    base_target, {}, "escalation", status="pending",
                    question=f"权限模型 {source_id} 缺少提权规则/角色，无法生成提权覆盖义务。",
                )
            else:
                for role in sorted(escalation_roles):
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "allow",
                        },
                        "escalation",
                    )

        if "unauthenticated" in selected:
            unauthenticated_roles = sorted({
                role for entry in permissions
                for role in [_permission_role(entry)]
                if role and role.lower() in _UNAUTHENTICATED_ROLES
            })
            declared = source_model.get("unauthenticated") is True
            if not unauthenticated_roles and not declared:
                add(
                    base_target, {}, "unauthenticated", status="pending",
                    question=f"权限模型 {source_id} 缺少未认证访问声明，无法生成未认证覆盖义务。",
                )
            else:
                for role in unauthenticated_roles or ["unauthenticated"]:
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "deny",
                        },
                        "unauthenticated",
                    )

        if "cross_tenant" in selected:
            cross_tenant_roles: set[str] = set()
            for entry in permissions:
                marker = (
                    entry.get("ownership")
                    or entry.get("scope")
                    or entry.get("tenant")
                )
                if isinstance(marker, str) and marker in _CROSS_TENANT_MARKERS:
                    role = _permission_role(entry)
                    if role:
                        cross_tenant_roles.add(role)
            declared = bool(
                source_model.get("cross_tenant")
                or source_model.get("tenants")
            )
            if not cross_tenant_roles and not declared:
                add(
                    base_target, {}, "cross_tenant", status="pending",
                    question=f"权限模型 {source_id} 缺少跨租户访问声明，无法生成跨租户覆盖义务。",
                )
            else:
                for role in sorted(cross_tenant_roles) or list(roles) or ["*"]:
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "deny",
                        },
                        "cross_tenant",
                    )

    return obligations


# ---------------------------------------------------------------------------
# data 生成器
# ---------------------------------------------------------------------------

_CRUD_ITEMS = ("create", "read", "update", "delete")
_DATA_CONSTRAINT_ITEMS = ("required", "unique", "referential", "consistency")
_DATA_CONSTRAINT_ALIASES = {
    "required": "required",
    "not_null": "required",
    "notnull": "required",
    "non_null": "required",
    "mandatory": "required",
    "unique": "unique",
    "uniqueness": "unique",
    "referential": "referential",
    "reference": "referential",
    "foreign_key": "referential",
    "fk": "referential",
    "consistency": "consistency",
    "invariant": "consistency",
    "balance": "consistency",
    "check": "consistency",
}
_DATA_MUTATION_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_DATA_MUTATION_KEYWORDS = (
    "create", "add", "insert", "update", "modify", "edit", "delete",
    "remove", "cancel", "pay", "refund", "submit", "approve", "reject",
    "transfer", "settle", "publish", "archive",
)
_DATA_SIGNAL_KEYS: dict[str, tuple[str, ...]] = {
    "MIGRATION": ("migrations", "migration", "schema_version", "schema_versions"),
    "RETENTION": ("retention", "retention_days", "retention_policy", "ttl"),
    "SOFT-DELETE": ("soft_delete", "soft-delete", "deleted_at", "is_deleted"),
    "AUDIT": ("audit", "audit_fields", "audited", "created_by", "updated_by"),
}
_DATA_LIFECYCLE_ITEMS = {
    "IDEMPOTENCY": "idempotency",
    "TRANSACTION": "transaction",
    "ROLLBACK": "rollback",
    "MIGRATION": "migration",
    "RETENTION": "retention",
    "SOFT-DELETE": "soft_delete",
    "AUDIT": "audit",
}


def _constraint_type(constraint: Any) -> str | None:
    if isinstance(constraint, str):
        raw = constraint
    elif isinstance(constraint, dict):
        raw = (
            constraint.get("type")
            or constraint.get("constraint")
            or constraint.get("kind")
        )
    else:
        return None
    if not isinstance(raw, str) or not raw.strip():
        return None
    return raw.strip().lower()


def _normalize_constraint(raw: str) -> str:
    key = raw.replace("-", "_").replace(" ", "_")
    return _DATA_CONSTRAINT_ALIASES.get(key, key)


def _data_source_entries(artifacts: dict) -> list[dict]:
    entries: list[dict] = []
    by_name: dict[str, dict] = {}

    def add_entry(
        name: str,
        entity: dict,
        source: dict,
        source_refs: list,
        is_model: bool,
        operations: Any,
    ) -> dict:
        existing = by_name.get(name)
        if existing is not None:
            existing["constraints"].extend(_dicts(entity.get("constraints")))
            if not existing["fields"] and isinstance(entity.get("fields"), list):
                existing["fields"] = entity["fields"]
            if not existing["operations"] and operations:
                existing["operations"] = operations
            if source not in existing["requirements"]:
                existing["requirements"].append(source)
            return existing
        entry = {
            "name": name,
            "entity": entity,
            "fields": entity.get("fields") if isinstance(entity.get("fields"), list) else [],
            "constraints": _dicts(entity.get("constraints")),
            "operations": operations,
            "source": source,
            "source_refs": source_refs or [],
            "is_model": is_model,
            "requirements": [source],
        }
        entries.append(entry)
        by_name[name] = entry
        return entry

    for model in _eligible(_models(artifacts)):
        if model.get("type") != "data_relation":
            continue
        entities = _dicts(model.get("entities"))
        if not entities:
            single = model.get("entity")
            if isinstance(single, dict):
                entities = [single]
            elif isinstance(single, str):
                entities = [{"name": single}]
            elif isinstance(model.get("name"), str):
                entities = [{"name": model["name"]}]
        for index, entity in enumerate(entities):
            name = str(
                entity.get("name")
                or entity.get("id")
                or model.get("name")
                or f"entity-{index}"
            )
            add_entry(
                name,
                entity,
                model,
                entity.get("source_refs") or model.get("source_refs") or [],
                True,
                entity.get("operations") or model.get("operations"),
            )

    for requirement in _eligible(_requirements(artifacts)):
        for index, entity in enumerate(_dicts(requirement.get("data_entities"))):
            name = str(
                entity.get("name") or entity.get("id") or f"entity-{index}"
            )
            add_entry(
                name,
                entity,
                requirement,
                entity.get("source_refs") or requirement.get("source_refs") or [],
                False,
                entity.get("operations") or requirement.get("operations"),
            )
        for index, constraint in enumerate(_dicts(requirement.get("data_constraints"))):
            entity_name = (
                constraint.get("entity")
                or constraint.get("entity_name")
                or constraint.get("table")
            )
            name = str(entity_name or f"constraint-{index}")
            entry = by_name.get(name)
            if entry is None:
                entry = add_entry(
                    name,
                    {"name": name, "fields": [], "constraints": []},
                    requirement,
                    requirement.get("source_refs") or [],
                    False,
                    None,
                )
            entry["constraints"].append(constraint)
            if requirement not in entry["requirements"]:
                entry["requirements"].append(requirement)

    return entries


def _entry_sources(entry: dict) -> list[dict]:
    sources = [entry.get("entity"), entry.get("source")]
    sources.extend(entry.get("requirements") or [])
    return [source for source in sources if isinstance(source, dict)]


def _entry_requirement_ids(entry: dict) -> list[str]:
    ids: set[str] = set()
    for source in (
        list(entry.get("requirements") or [])
        + [entry.get("entity"), entry.get("source")]
    ):
        if not isinstance(source, dict):
            continue
        # 需求来源自身也参与 tier 传播；模型/实体没有需求必填字段。
        include_self = (
            isinstance(source.get("priority"), str)
            and isinstance(source.get("acceptance_criteria"), list)
        )
        ids.update(
            _requirement_ids_of(source, include_self=include_self)
        )
    return sorted(ids)


def _data_entity_target(entry: dict) -> dict:
    name = entry["name"]
    target = {"type": "data_entity", "id": name, "entity": name}
    requirement_ids = _entry_requirement_ids(entry)
    if requirement_ids:
        target["requirement_ids"] = requirement_ids
    return target


def _entry_has_signal(entry: dict, keys: tuple[str, ...]) -> bool:
    return any(_has_any_key(source, keys) for source in _entry_sources(entry))


def _is_mutation_name(name: str) -> bool:
    lowered = name.lower()
    return any(keyword in lowered for keyword in _DATA_MUTATION_KEYWORDS)


def _entry_mutations(entry: dict) -> set[str]:
    results: set[str] = set()
    for source in _entry_sources(entry):
        for key in (
            "operations", "mutations", "mutating_operations",
            "write_operations", "actions",
        ):
            value = source.get(key)
            if isinstance(value, str):
                value = [value]
            if not isinstance(value, list):
                continue
            for item in value:
                name = None
                method = None
                if isinstance(item, str):
                    name = item
                elif isinstance(item, dict):
                    name = (
                        item.get("name")
                        or item.get("operation")
                        or item.get("id")
                        or item.get("action")
                        or item.get("path")
                    )
                    method = item.get("method")
                if not isinstance(name, str) or not name:
                    continue
                if (
                    isinstance(method, str)
                    and method.upper() in _DATA_MUTATION_METHODS
                ) or _is_mutation_name(name):
                    results.add(name)
    return results


def _stable_source_refs(section: str) -> list[dict]:
    """无来源实例时使用的稳定目录引用，保证 source_refs 非空。"""
    return [{"document": "coverage/catalog.yaml", "section": section}]


def _entry_pending(entry: dict) -> bool:
    return any(_is_pending(source) for source in _entry_sources(entry))


def _generate_data(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id == "PARAM":
        return _generate_data_parameter(artifacts, dimension)
    entries = _data_source_entries(artifacts)
    obligations: list[dict] = []

    if dimension_id == "CRUD":
        if not entries:
            target = {"type": "data_entity", "id": "data"}
            if _item_selected(items_for_tier, target, _CRUD_ITEMS[0]):
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=_CRUD_ITEMS[0],
                    target=target,
                    source_refs=_stable_source_refs("data:CRUD"),
                    status="pending",
                    question=(
                        "存在 data_relation 模型但缺少可用实体声明，"
                        "无法生成 CRUD 覆盖义务。"
                    ),
                ))
            return obligations
        for entry in entries:
            name = entry["name"]
            target = _data_entity_target(entry)
            base_status = "pending" if _entry_pending(entry) else "uncovered"
            for item_id in _CRUD_ITEMS:
                if not _item_selected(items_for_tier, target, item_id):
                    continue
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=entry["source_refs"],
                    status=base_status,
                    expected_values={"entity": name},
                    question=(
                        _pending_question(name) if base_status == "pending" else None
                    ),
                ))
        return obligations

    if dimension_id == "CONSTRAINT":
        if not entries:
            target = {"type": "data_entity", "id": "data"}
            if _item_selected(items_for_tier, target, "required"):
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item="required",
                    target=target,
                    source_refs=_stable_source_refs("data:CONSTRAINT"),
                    status="pending",
                    question=(
                        "存在 data_relation 模型但缺少可用实体声明，"
                        "无法生成约束覆盖义务。"
                    ),
                ))
            return obligations
        for entry in entries:
            name = entry["name"]
            base_target = _data_entity_target(entry)
            base_status = "pending" if _entry_pending(entry) else "uncovered"
            if not entry["constraints"]:
                if _item_selected(items_for_tier, base_target, "required"):
                    obligations.append(_make_raw(
                        family="data",
                        dimension=dimension,
                        coverage_item="required",
                        target=base_target,
                        source_refs=entry["source_refs"],
                        status="pending",
                        expected_values={"entity": name},
                        question=(
                            f"实体 {name} 缺少字段约束声明，无法生成约束覆盖义务。"
                        ),
                    ))
                continue
            for index, constraint in enumerate(entry["constraints"]):
                raw_type = _constraint_type(constraint)
                status = base_status
                question = None
                if raw_type is None:
                    item_id = "consistency"
                    status = "pending"
                    question = (
                        f"实体 {name} 的第 {index + 1} 个约束缺少 type/constraint，"
                        "无法推导约束覆盖义务。"
                    )
                else:
                    normalized = _normalize_constraint(raw_type)
                    if normalized in _DATA_CONSTRAINT_ITEMS:
                        item_id = normalized
                    else:
                        item_id = "consistency"
                        status = "pending"
                        question = (
                            f"实体 {name} 的约束类型 {raw_type!r} 无法归类，"
                            "请补充受支持的约束类型。"
                        )
                field = constraint.get("field") if isinstance(constraint, dict) else None
                target = {**base_target, "constraint": item_id}
                if field:
                    target["field"] = str(field)
                if not _item_selected(items_for_tier, target, item_id):
                    continue
                if base_status == "pending":
                    question = _pending_question(name)
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=entry["source_refs"],
                    status=status,
                    expected_values={
                        "entity": name,
                        "constraint_type": item_id,
                    },
                    question=question if status == "pending" else None,
                ))
        return obligations

    if dimension_id in _DATA_LIFECYCLE_ITEMS:
        item_id = _DATA_LIFECYCLE_ITEMS[dimension_id]
        if dimension_id in {"IDEMPOTENCY", "TRANSACTION", "ROLLBACK"}:
            mutate: set[str] = set()
            for entry in entries:
                mutate.update(_entry_mutations(entry))
            if mutate:
                for operation in sorted(mutate):
                    target = {"type": "data_mutation", "id": operation}
                    operation_requirement_ids: set[str] = set()
                    for entry in entries:
                        if operation in _entry_mutations(entry):
                            operation_requirement_ids.update(
                                _entry_requirement_ids(entry)
                            )
                    if operation_requirement_ids:
                        target["requirement_ids"] = sorted(
                            operation_requirement_ids
                        )
                    if not _item_selected(items_for_tier, target, item_id):
                        continue
                    operation_refs: list = []
                    operation_pending = False
                    for entry in entries:
                        if operation not in _entry_mutations(entry):
                            continue
                        operation_refs.extend(entry["source_refs"])
                        if _entry_pending(entry):
                            operation_pending = True
                    status = "pending" if operation_pending else "uncovered"
                    obligations.append(_make_raw(
                        family="data",
                        dimension=dimension,
                        coverage_item=item_id,
                        target=target,
                        source_refs=(
                            operation_refs
                            or _stable_source_refs(f"data:{dimension_id}")
                        ),
                        status=status,
                        expected_values={"operation": operation},
                        question=(
                            _pending_question(operation)
                            if operation_pending else None
                        ),
                    ))
                return obligations
            for entry in entries:
                name = entry["name"]
                target = _data_entity_target(entry)
                if not _item_selected(items_for_tier, target, item_id):
                    continue
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=entry["source_refs"],
                    status="pending",
                    expected_values={"entity": name},
                    question=(
                        f"实体 {name} 未声明 mutation 操作，"
                        f"无法生成 {item_id} 覆盖义务。"
                    ),
                ))
            if obligations:
                return obligations
        else:
            keys = _DATA_SIGNAL_KEYS[dimension_id]
            for entry in entries:
                name = entry["name"]
                declared = _entry_has_signal(entry, keys)
                pending_source = _entry_pending(entry)
                target = _data_entity_target(entry)
                if not _item_selected(items_for_tier, target, item_id):
                    continue
                if pending_source:
                    status = "pending"
                    question = _pending_question(name)
                else:
                    status = "uncovered" if declared else "pending"
                    question = (
                        None if declared else
                        f"实体 {name} 缺少 {item_id} 相关声明，"
                        "无法生成覆盖义务。"
                    )
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=entry["source_refs"],
                    status=status,
                    expected_values={"entity": name},
                    question=question,
                ))
            if obligations:
                return obligations
        if not obligations:
            target = {"type": "data_entity", "id": "data"}
            if _item_selected(items_for_tier, target, item_id):
                obligations.append(_make_raw(
                    family="data",
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=_stable_source_refs(f"data:{dimension_id}"),
                    status="pending",
                    question="缺少数据实体/操作声明，无法生成覆盖义务。",
                ))
        return obligations

    return obligations


# ---------------------------------------------------------------------------
# interface 生成器
# ---------------------------------------------------------------------------

_STATUS_CODE_CLASSES = ("2xx", "4xx", "5xx")
_INTERFACE_SECURITY_KEYS = (
    "security", "security_schemes", "auth", "authn", "authentication",
    "authorization", "authz", "scopes", "roles", "permissions",
)


def _interface_target(interface: dict) -> dict:
    operation_id = str(
        interface.get("operation_id")
        or interface.get("id")
        or interface.get("name")
        or ""
    )
    target = {
        "type": "interface_operation",
        "id": operation_id,
        "operation_id": operation_id,
    }
    method = interface.get("method")
    path = interface.get("path") or interface.get("route")
    if isinstance(method, str) and method:
        target["method"] = method.upper()
    if isinstance(path, str) and path:
        target["path"] = path
    requirement_ids = _requirement_ids_of(interface)
    if requirement_ids:
        target["requirement_ids"] = requirement_ids
    criticality = _interface_criticality_tier(interface)
    if criticality:
        target["interface_criticality"] = criticality
    return target


def _interface_operations(artifacts: dict) -> list[dict]:
    interfaces = _dicts(_interfaces(artifacts))
    if interfaces:
        # Interface IR 一旦存在即以其为准；即使全部退役也不再回退到需求声明。
        return _eligible(interfaces)
    operations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        for index, declaration in enumerate(_dicts(requirement.get("interfaces"))):
            if not isinstance(declaration, dict) or declaration.get("deprecated") is True:
                continue
            operation = dict(declaration)
            operation.setdefault(
                "id",
                operation.get("operation_id") or f"{requirement.get('id')}:{index}",
            )
            operation.setdefault("source_refs", requirement.get("source_refs") or [])
            operation.setdefault(
                "requirement_ids",
                _requirement_ids_of(requirement, include_self=True),
            )
            operations.append(operation)
    return operations


def _interface_schema(parameter: dict) -> dict:
    schema = parameter.get("schema")
    return schema if isinstance(schema, dict) else {}


def _parameter_levels(parameter: dict) -> list | None:
    for key in ("levels", "values", "enum"):
        levels = parameter.get(key)
        if isinstance(levels, list) and levels:
            return levels
    schema = _interface_schema(parameter)
    levels = schema.get("enum")
    if isinstance(levels, list) and levels:
        return levels
    return None


def _parameter_required(parameter: dict) -> bool:
    value = parameter.get("required")
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.lower() == "true"
    return False


def _response_codes(interface: dict) -> list[str]:
    codes: set[str] = set()
    responses = interface.get("responses")
    values: list[Any] = []
    if isinstance(responses, dict):
        values = list(responses.keys())
    elif isinstance(responses, list):
        values = responses
    for value in values:
        if isinstance(value, bool):
            continue
        if isinstance(value, (int, str)):
            text = str(value)
        elif isinstance(value, dict):
            code = value.get("code") or value.get("status")
            text = str(code) if code is not None else ""
        else:
            continue
        if len(text) == 3 and text.isdigit():
            codes.add(text)
    details = interface.get("response_details")
    if isinstance(details, dict):
        for key in details.keys():
            text = str(key)
            if len(text) == 3 and text.isdigit():
                codes.add(text)
    return sorted(codes)


def _status_class(code: str) -> str | None:
    if len(code) == 3 and code.isdigit():
        return code[0] + "xx"
    return None


def _interface_declares(interface: dict, keys: tuple[str, ...]) -> bool:
    if _has_any_key(interface, keys):
        return True
    security = interface.get("security")
    if isinstance(security, dict) and _has_any_key(security, keys):
        return True
    return False


def _interface_param_names(interface: dict) -> list[str]:
    names: list[str] = []
    for parameter in _dicts(interface.get("parameters")):
        name = parameter.get("name")
        if isinstance(name, str) and name:
            names.append(name)
    return names


def _generate_interface(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id is None:
        return []
    obligations: list[dict] = []
    for interface in _interface_operations(artifacts):
        base_target = _interface_target(interface)
        operation_id = base_target["operation_id"]
        base_status = "pending" if _is_pending(interface) else "uncovered"
        source_refs = interface.get("source_refs") or []
        parameters = _dicts(interface.get("parameters"))

        def add(
            coverage_item: str,
            target: dict,
            expected: dict,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if not _item_selected(items_for_tier, target, coverage_item):
                return
            if status is None:
                status = base_status
            if status == "pending":
                question = question or _pending_question(operation_id)
            obligations.append(_make_raw(
                family="interface",
                dimension=dimension,
                coverage_item=coverage_item,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question if status == "pending" else None,
            ))

        if dimension_id == "OP":
            expected = {"operation_id": operation_id}
            if "method" in base_target:
                expected["method"] = base_target["method"]
            if "path" in base_target:
                expected["path"] = base_target["path"]
            add("operation", base_target, expected)
            continue

        if dimension_id in {"PARAM-REQUIRED", "PARAM-OPTIONAL"}:
            item_id = (
                "parameter_required"
                if dimension_id == "PARAM-REQUIRED"
                else "parameter_optional"
            )
            wanted = [
                parameter for parameter in parameters
                if _parameter_required(parameter) == (dimension_id == "PARAM-REQUIRED")
            ]
            if not wanted:
                add(
                    item_id,
                    base_target,
                    {"operation_id": operation_id},
                    status="pending",
                    question=(
                        f"接口 {operation_id} 缺少{item_id}对应参数声明，"
                        "无法生成参数覆盖义务。"
                    ),
                )
                continue
            for parameter in wanted:
                name = str(parameter.get("name") or "")
                if not name:
                    continue
                target = {**base_target, "parameter": name}
                expected = {
                    "operation_id": operation_id,
                    "parameter_name": name,
                }
                declared = parameter.get("in") or parameter.get("location")
                if isinstance(declared, str) and declared:
                    expected["parameter_location"] = declared
                add(item_id, target, expected)
            continue

        if dimension_id == "ENUM":
            enum_params = [
                parameter for parameter in parameters
                if _parameter_levels(parameter) is not None
            ]
            if not enum_params:
                add(
                    "enum",
                    base_target,
                    {"operation_id": operation_id},
                    status="pending",
                    question=f"接口 {operation_id} 缺少枚举参数声明，无法生成枚举覆盖义务。",
                )
                continue
            for parameter in enum_params:
                name = str(parameter.get("name") or "")
                target = {**base_target, "parameter": name}
                add(
                    "enum",
                    target,
                    {
                        "operation_id": operation_id,
                        "parameter_name": name,
                        "allowed_values": _parameter_levels(parameter),
                    },
                )
            continue

        if dimension_id == "FORMAT":
            formatted = []
            for parameter in parameters:
                schema = _interface_schema(parameter)
                value = (
                    parameter.get("format")
                    or schema.get("format")
                    or parameter.get("pattern")
                    or schema.get("pattern")
                )
                if isinstance(value, str) and value:
                    formatted.append((parameter, value))
            if not formatted:
                add(
                    "format",
                    base_target,
                    {"operation_id": operation_id},
                    status="pending",
                    question=f"接口 {operation_id} 缺少格式约束声明，无法生成格式覆盖义务。",
                )
                continue
            for parameter, value in formatted:
                name = str(parameter.get("name") or "")
                target = {**base_target, "parameter": name}
                add(
                    "format",
                    target,
                    {
                        "operation_id": operation_id,
                        "parameter_name": name,
                        "expected_format": value,
                    },
                )
            continue

        if dimension_id == "BOUNDARY":
            bounded = []
            for parameter in parameters:
                schema = _interface_schema(parameter)
                merged = {**parameter, **schema}
                if _has_any_key(
                    merged,
                    ("min", "max", "minimum", "maximum", "minLength", "maxLength"),
                ):
                    bounded.append(parameter)
            if not bounded:
                add(
                    "parameter_boundary",
                    base_target,
                    {"operation_id": operation_id},
                    status="pending",
                    question=f"接口 {operation_id} 缺少参数边界声明，无法生成边界覆盖义务。",
                )
                continue
            for parameter in bounded:
                name = str(parameter.get("name") or "")
                target = {**base_target, "parameter": name}
                add(
                    "parameter_boundary",
                    target,
                    {
                        "operation_id": operation_id,
                        "parameter_name": name,
                        "boundary_field": name,
                    },
                )
            continue

        if dimension_id == "BODY":
            body_parameters = [
                parameter for parameter in parameters
                if parameter.get("in") in {"body", "formData"}
                or parameter.get("location") == "body"
            ]
            if not body_parameters:
                add(
                    "body",
                    base_target,
                    {"operation_id": operation_id},
                    status="pending",
                    question=f"接口 {operation_id} 缺少请求体声明，无法生成请求体覆盖义务。",
                )
                continue
            for parameter in body_parameters:
                name = str(parameter.get("name") or "body")
                target = {**base_target, "body": name}
                add(
                    "body",
                    target,
                    {"operation_id": operation_id, "parameter_name": name},
                )
            continue

        if dimension_id in {"STATUS-2XX", "STATUS-4XX", "STATUS-5XX"}:
            status_class = dimension_id.split("-", 1)[1].lower()
            item_id = "status_" + status_class
            codes = [
                code for code in _response_codes(interface)
                if _status_class(code) == status_class
            ]
            if not codes:
                add(
                    item_id,
                    {**base_target, "status": status_class},
                    {"operation_id": operation_id, "expected_status": status_class},
                    status="pending",
                    question=(
                        f"接口 {operation_id} 缺少 {status_class} 响应声明，"
                        "无法生成状态码覆盖义务。"
                    ),
                )
                continue
            details = interface.get("response_details")
            details = details if isinstance(details, dict) else {}
            for code in codes:
                expected = {
                    "operation_id": operation_id,
                    "status_code": code,
                    "expected_status": code,
                }
                description = details.get(code)
                status = base_status
                question = None
                if description is None and details:
                    status = "pending"
                    question = (
                        f"接口 {operation_id} 的 {code} 响应缺少 response_details，"
                        "无法推导响应契约。"
                    )
                add(item_id, {**base_target, "status": status_class, "code": code},
                    expected, status=status, question=question)
            continue

        if dimension_id == "ERROR-BODY":
            error_codes = [
                code for code in _response_codes(interface)
                if _status_class(code) in {"4xx", "5xx"}
            ]
            details = interface.get("response_details")
            details = details if isinstance(details, dict) else {}
            detailed = any(
                isinstance(details.get(code), dict)
                and _has_any_key(details.get(code), ("schema", "content", "description"))
                for code in error_codes
            )
            status = base_status if error_codes and detailed else "pending"
            question = None
            if not error_codes:
                question = (
                    f"接口 {operation_id} 缺少 4xx/5xx 响应，无法生成错误响应体覆盖义务。"
                )
            elif not detailed:
                question = (
                    f"接口 {operation_id} 的错误响应缺少 schema/content/description，"
                    "无法生成错误响应体覆盖义务。"
                )
            add(
                "error_body",
                base_target,
                {
                    "operation_id": operation_id,
                    "expected_status": error_codes or None,
                },
                status=status,
                question=question,
            )
            continue

        if dimension_id in {"AUTHN", "AUTHZ"}:
            item_id = "authn" if dimension_id == "AUTHN" else "authz"
            keys = (
                ("security", "auth", "authn", "authentication", "security_schemes")
                if dimension_id == "AUTHN"
                else ("security", "authz", "authorization", "scopes", "roles", "permissions")
            )
            declared = _interface_declares(interface, keys)
            add(
                item_id,
                base_target,
                {"operation_id": operation_id, "security_control": item_id},
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明 {item_id}，无法生成安全覆盖义务。"
                ),
            )
            continue

        if dimension_id == "CONTENT-TYPE":
            value = (
                interface.get("content_type")
                or interface.get("consumes")
                or interface.get("produces")
            )
            declared = value is not None
            expected = {"operation_id": operation_id}
            if isinstance(value, str):
                expected["content_type"] = value
            add(
                "content_type",
                base_target,
                expected,
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明 content-type，无法生成内容类型覆盖义务。"
                ),
            )
            continue

        if dimension_id == "IDEMPOTENCY":
            method = str(base_target.get("method") or "").upper()
            declared = (
                method in {"GET", "PUT", "DELETE", "HEAD", "OPTIONS"}
                or _interface_declares(
                    interface, ("idempotency", "idempotent", "idempotency_key"),
                )
            )
            add(
                "idempotency",
                base_target,
                {"operation_id": operation_id},
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明幂等语义，无法生成幂等覆盖义务。"
                ),
            )
            continue

        if dimension_id == "PAGINATION":
            method = str(base_target.get("method") or "GET").upper()
            param_names = {name.lower() for name in _interface_param_names(interface)}
            declared = (
                _interface_declares(
                    interface, ("pagination", "page", "limit", "offset", "cursor"),
                )
                or bool(param_names & {"page", "limit", "offset", "cursor"})
            )
            if method != "GET" and not declared:
                continue
            add(
                "pagination",
                base_target,
                {"operation_id": operation_id},
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明分页参数，无法生成分页覆盖义务。"
                ),
            )
            continue

        if dimension_id == "SORT-FILTER":
            method = str(base_target.get("method") or "GET").upper()
            param_names = {name.lower() for name in _interface_param_names(interface)}
            declared = (
                _interface_declares(
                    interface, ("sort", "order", "filter", "query", "q"),
                )
                or bool(param_names & {"sort", "order", "filter", "q", "sort_by"})
            )
            if method != "GET" and not declared:
                continue
            add(
                "sort_filter",
                base_target,
                {"operation_id": operation_id},
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明排序/过滤参数，无法生成覆盖义务。"
                ),
            )
            continue

        if dimension_id == "VERSION":
            path = str(base_target.get("path") or "")
            declared = bool(
                interface.get("version")
                or interface.get("api_version")
                or re.search(r"/v\d+(/|$)", path)
            )
            expected = {"operation_id": operation_id}
            version = interface.get("version") or interface.get("api_version")
            if isinstance(version, str):
                expected["expected_version"] = version
            add(
                "version",
                base_target,
                expected,
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明版本策略，无法生成版本覆盖义务。"
                ),
            )
            continue

        if dimension_id == "RATE-LIMIT":
            declared = _interface_declares(
                interface,
                ("rate_limit", "rate-limit", "ratelimit", "throttle", "quota", "limits"),
            )
            add(
                "rate_limit",
                base_target,
                {"operation_id": operation_id},
                status=base_status if declared else "pending",
                question=(
                    None if declared else
                    f"接口 {operation_id} 未声明限流策略，无法生成限流覆盖义务。"
                ),
            )
            continue

    return obligations


# ---------------------------------------------------------------------------
# quality 生成器
# ---------------------------------------------------------------------------

_QUALITY_ITEMS = {
    "PERF": "perf",
    "RELIABILITY": "reliability",
    "COMPATIBILITY": "compatibility",
    "INTERACTION": "interaction",
    "MAINTAINABILITY": "maintainability",
    "FLEXIBILITY": "flexibility",
    "SAFETY": "safety",
    "OBSERVABILITY": "observability",
}
_QUALITY_SIGNALS: dict[str, tuple[str, ...]] = {
    "PERF": (
        "performance", "performance_requirements", "response_time_ms",
        "latency_ms", "throughput", "tps", "sla", "perf",
    ),
    "RELIABILITY": (
        "reliability", "availability", "uptime", "mtbf", "mttr",
        "rto", "rpo", "failover", "reliability_requirements",
    ),
    "COMPATIBILITY": (
        "compatibility", "compatibility_matrix", "supported_versions",
        "platforms", "browsers", "devices",
    ),
    "INTERACTION": (
        "interaction", "usability", "accessibility", "ux", "interaction_requirements",
    ),
    "MAINTAINABILITY": (
        "maintainability", "modularity", "extension_points", "code_quality",
    ),
    "FLEXIBILITY": (
        "flexibility", "configurability", "configuration", "extensibility",
    ),
    "SAFETY": (
        "safety", "safety_requirements", "hazard", "hazards", "fail_safe",
    ),
    "OBSERVABILITY": (
        "observability", "logging", "metrics", "tracing", "monitoring",
        "alerting", "telemetry",
    ),
}


def _signal_value(sources: Iterable[Any], keys: tuple[str, ...]) -> tuple[bool, Any]:
    for source in sources:
        if not isinstance(source, dict):
            continue
        for key in keys:
            value = source.get(key)
            if value not in (None, "", [], {}):
                return True, value
        for nested_key in ("quality", "quality_requirements", "security"):
            nested = source.get(nested_key)
            if isinstance(nested, dict):
                for key in keys:
                    value = nested.get(key)
                    if value not in (None, "", [], {}):
                        return True, value
    return False, None


def _generate_quality(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _QUALITY_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    obligations: list[dict] = []
    keys = _QUALITY_SIGNALS[dimension_id]
    for requirement in _eligible(_requirements(artifacts)):
        if requirement.get("type") != "nonfunctional":
            continue
        requirement_id = str(requirement.get("id") or "")
        target = {"type": "quality_requirement", "id": requirement_id}
        if not _item_selected(items_for_tier, target, item_id):
            continue
        declared, value = _signal_value([requirement], keys)
        if _is_pending(requirement):
            status = "pending"
            question = _pending_question(requirement_id)
        elif declared:
            status = "uncovered"
            question = None
        else:
            status = "pending"
            question = (
                f"非功能需求 {requirement_id} 未声明 {item_id} 的阈值/矩阵/信号，"
                "无法生成可验证的非功能覆盖义务。"
            )
        expected: dict = {"requirement_id": requirement_id}
        if declared and isinstance(value, (str, int, float)) and not isinstance(value, bool):
            expected["expected_threshold"] = value
        obligations.append(_make_raw(
            family="quality",
            dimension=dimension,
            coverage_item=item_id,
            target=target,
            source_refs=requirement.get("source_refs") or [],
            status=status,
            expected_values=expected,
            question=question,
        ))
    return obligations


# ---------------------------------------------------------------------------
# security 生成器
# ---------------------------------------------------------------------------

_SECURITY_ITEMS = {
    "AUTHN": "authn",
    "AUTHZ": "authz",
    "SESSION": "session",
    "INPUT": "input",
    "BUSINESS-LOGIC": "business_logic",
    "ERROR-LEAK": "error_leak",
    "CRYPTO": "crypto",
    "CLIENT": "client",
}
_SECURITY_SIGNALS: dict[str, tuple[str, ...]] = {
    "AUTHN": ("authn", "authentication", "login", "mfa", "password"),
    "AUTHZ": ("authz", "authorization", "access_control", "scopes", "permissions", "roles"),
    "SESSION": ("session", "session_timeout", "token", "token_expiry", "logout"),
    "INPUT": ("input", "input_validation", "validation", "sanitization", "injection"),
    "BUSINESS-LOGIC": (
        "business_logic", "business-logic", "abuse", "rate_limit", "fraud", "replay",
    ),
    "ERROR-LEAK": (
        "error_handling", "error-handling", "error_leak", "error_leakage",
        "sensitive_logging", "error_messages",
    ),
    "CRYPTO": ("crypto", "encryption", "encrypted", "hashing", "tls", "signature"),
    "CLIENT": ("client", "client_validation", "csp", "cors", "headers", "cookie"),
}


def _security_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        if not _has_any_key(
            requirement, ("security", "security_requirements", "sensitive_data"),
        ):
            continue
        sources.append({
            "id": str(requirement.get("id") or ""),
            "kind": "requirement",
            "source": requirement,
            "source_refs": requirement.get("source_refs") or [],
        })
    for interface in _eligible(_interfaces(artifacts)):
        if not _has_any_key(
            interface, ("security", "security_requirements", "auth", "security_schemes"),
        ):
            continue
        operation_id = str(interface.get("operation_id") or interface.get("id") or "")
        sources.append({
            "id": operation_id,
            "kind": "interface",
            "source": interface,
            "source_refs": interface.get("source_refs") or [],
        })
    return sources


def _generate_security(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _SECURITY_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    keys = _SECURITY_SIGNALS[dimension_id]
    obligations: list[dict] = []
    for source in _security_sources(artifacts):
        target = {
            "type": "security_scope",
            "id": source["id"],
            "kind": source["kind"],
        }
        if not _item_selected(items_for_tier, target, item_id):
            continue
        declared, _value = _signal_value([source["source"]], keys)
        if _is_pending(source["source"]):
            status = "pending"
            question = _pending_question(source["id"])
        elif declared:
            status = "uncovered"
            question = None
        else:
            status = "pending"
            question = (
                f"{source['kind']} {source['id']} 未声明 {item_id} 安全要求，"
                "无法生成安全覆盖义务。"
            )
        obligations.append(_make_raw(
            family="security",
            dimension=dimension,
            coverage_item=item_id,
            target=target,
            source_refs=source["source_refs"],
            status=status,
            expected_values={"security_control": item_id},
            question=question,
        ))
    return obligations


# ---------------------------------------------------------------------------
# time 生成器
# ---------------------------------------------------------------------------

_TIME_ITEMS = {
    "TZ": "tz",
    "DST": "dst",
    "LEAP": "leap",
    "MONTH-END": "month_end",
    "EXPIRY": "expiry",
    "SCHEDULE": "schedule",
    "CLOCK-SKEW": "clock_skew",
}
_TIME_FIELD_KEYS = (
    "temporal_fields", "date_fields", "datetime_fields",
    "expiry_fields", "schedule_fields",
)
_LEAP_KEYS = ("leap", "leap_year", "leap_day", "leap_second")
_MONTH_END_KEYS = ("month_end", "end_of_month", "month_boundary")
_EXPIRY_KEYS = ("expiry", "expires_at", "expiry_policy", "ttl", "retention")
_SCHEDULE_KEYS = ("schedule", "cron", "recurrence", "due_at")
_CLOCK_SKEW_KEYS = ("clock_skew", "clock_sync", "skew_tolerance", "time_tolerance")


def _temporal_field_entries(artifacts: dict) -> list[dict]:
    entries: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        requirement_id = str(requirement.get("id") or "")
        for key in _TIME_FIELD_KEYS:
            raw_fields = requirement.get(key)
            if isinstance(raw_fields, dict):
                raw_fields = [raw_fields]
            elif isinstance(raw_fields, (str, int, float)) and not isinstance(raw_fields, bool):
                raw_fields = [raw_fields]
            if not isinstance(raw_fields, list):
                continue
            for index, raw in enumerate(raw_fields):
                if isinstance(raw, str):
                    field = {"field": raw}
                elif isinstance(raw, dict):
                    field = dict(raw)
                elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
                    field = {"field": str(raw)}
                else:
                    continue
                name = (
                    field.get("field")
                    or field.get("name")
                    or field.get("id")
                    or f"{key}-{index}"
                )
                text = " ".join(
                    str(field.get(item) or "")
                    for item in ("field", "name", "role", "kind", "description")
                ).lower()
                roles: set[str] = set()
                if key == "expiry_fields" or any(
                    marker in text for marker in ("expire", "expiry", "expires", "ttl", "valid_until")
                ):
                    roles.add("expiry")
                if key == "schedule_fields" or any(
                    marker in text for marker in ("schedule", "cron", "remind", "due")
                ):
                    roles.add("schedule")
                entries.append({
                    "requirement": requirement,
                    "requirement_id": requirement_id,
                    "field": field,
                    "name": str(name),
                    "roles": roles,
                    "source_refs": requirement.get("source_refs") or [],
                })
    return entries


def _field_is_date_like(field: dict) -> bool:
    text = " ".join(
        str(field.get(item) or "")
        for item in ("format", "value_type", "type")
    ).lower()
    return any(
        marker in text
        for marker in ("date", "datetime", "timestamp", "iso-8601", "iso8601")
    )


def _known_timezone(field: dict) -> str | None:
    timezone = field.get("timezone") or field.get("tz")
    if not isinstance(timezone, str) or not timezone.strip():
        return None
    if timezone.strip().lower() in {"unknown", "unspecified", "n/a", "none"}:
        return None
    return timezone


def _generate_time(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _TIME_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    obligations: list[dict] = []
    for entry in _temporal_field_entries(artifacts):
        field = entry["field"]
        requirement = entry["requirement"]
        name = entry["name"]
        requirement_id = entry["requirement_id"]
        roles = entry["roles"]
        if dimension_id == "EXPIRY" and "expiry" not in roles:
            continue
        if dimension_id == "SCHEDULE" and "schedule" not in roles:
            continue
        if dimension_id in {"LEAP", "MONTH-END", "CLOCK-SKEW"} and not _field_is_date_like(field):
            continue

        timezone = _known_timezone(field)
        sources = [requirement, field]
        status = "uncovered"
        question = None
        expected: dict = {
            "temporal_field": name,
            "requirement_id": requirement_id,
        }

        if dimension_id == "TZ":
            if timezone is None:
                status = "pending"
                question = (
                    f"时间字段 {name} 的 timezone 为 unknown/缺失，"
                    "无法生成时区覆盖义务。"
                )
            else:
                expected["timezone"] = timezone
        elif dimension_id == "DST":
            if timezone is None:
                status = "pending"
                question = (
                    f"时间字段 {name} 缺少确定时区，无法生成夏令时覆盖义务。"
                )
            elif not _signal_value(sources, ("dst", "daylight_saving"))[0]:
                status = "pending"
                question = (
                    f"时间字段 {name} 未声明夏令时处理策略，无法生成 DST 覆盖义务。"
                )
            else:
                expected["timezone"] = timezone
        elif dimension_id == "LEAP":
            declared = _signal_value(sources, _LEAP_KEYS)[0]
            if not declared:
                status = "pending"
                question = f"时间字段 {name} 未声明闰年/闰日策略，无法生成覆盖义务。"
        elif dimension_id == "MONTH-END":
            declared = _signal_value(sources, _MONTH_END_KEYS)[0]
            if not declared:
                status = "pending"
                question = f"时间字段 {name} 未声明月末处理策略，无法生成覆盖义务。"
        elif dimension_id == "EXPIRY":
            declared = _signal_value(sources, _EXPIRY_KEYS)[0]
            if not declared:
                status = "pending"
                question = f"到期字段 {name} 缺少到期策略/阈值，无法生成覆盖义务。"
        elif dimension_id == "SCHEDULE":
            declared = _signal_value(sources, _SCHEDULE_KEYS)[0]
            if not declared:
                status = "pending"
                question = f"调度字段 {name} 缺少调度策略，无法生成覆盖义务。"
        elif dimension_id == "CLOCK-SKEW":
            declared = _signal_value(sources, _CLOCK_SKEW_KEYS)[0]
            if not declared:
                status = "pending"
                question = f"时间字段 {name} 未声明时钟偏移容忍度，无法生成覆盖义务。"

        if _is_pending(requirement):
            status = "pending"
            question = _pending_question(requirement_id)

        target = {
            "type": "temporal_field",
            "id": name,
            "requirement_id": requirement_id,
            "field": name,
        }
        if not _item_selected(items_for_tier, target, item_id):
            continue
        obligations.append(_make_raw(
            family="time",
            dimension=dimension,
            coverage_item=item_id,
            target=target,
            source_refs=entry["source_refs"],
            status=status,
            expected_values=expected,
            question=question,
        ))
    return obligations


# ---------------------------------------------------------------------------
# i18n 生成器
# ---------------------------------------------------------------------------

_I18N_ITEMS = {
    "UNICODE": "unicode",
    "RTL": "rtl",
    "LOCALE-FORMAT": "locale_format",
    "CURRENCY": "currency",
    "TEXT-LENGTH": "text_length",
    "COLLATION": "collation",
}
_I18N_FIELD_KEYS = ("locale_fields", "currency_fields", "language_fields")
_I18N_SIGNALS: dict[str, tuple[str, ...]] = {
    "UNICODE": ("unicode", "utf8", "utf-8", "encoding", "normalization"),
    "RTL": ("rtl", "right_to_left", "direction", "bidi"),
    "LOCALE-FORMAT": (
        "locale", "locale_format", "date_format", "number_format", "format",
    ),
    "CURRENCY": ("currency", "currency_code", "money", "amount"),
    "TEXT-LENGTH": ("text_length", "max_length", "min_length", "length"),
    "COLLATION": ("collation", "sort", "sort_order", "case_sensitive"),
}


def _locale_field_entries(artifacts: dict) -> list[dict]:
    entries: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        requirement_id = str(requirement.get("id") or "")
        for key in _I18N_FIELD_KEYS:
            raw_fields = requirement.get(key)
            if isinstance(raw_fields, dict):
                raw_fields = [raw_fields]
            elif isinstance(raw_fields, (str, int, float)) and not isinstance(raw_fields, bool):
                raw_fields = [raw_fields]
            if not isinstance(raw_fields, list):
                continue
            for index, raw in enumerate(raw_fields):
                if isinstance(raw, str):
                    field = {"field": raw}
                elif isinstance(raw, dict):
                    field = dict(raw)
                elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
                    field = {"field": str(raw)}
                else:
                    continue
                name = (
                    field.get("field")
                    or field.get("name")
                    or field.get("id")
                    or f"{key}-{index}"
                )
                roles: set[str] = set()
                text = " ".join(
                    str(field.get(item) or "")
                    for item in ("field", "name", "role", "kind", "language")
                ).lower()
                if key == "currency_fields" or any(
                    marker in text for marker in ("currency", "amount", "price", "money")
                ):
                    roles.add("currency")
                if key == "language_fields":
                    roles.add("language")
                entries.append({
                    "requirement": requirement,
                    "requirement_id": requirement_id,
                    "field": field,
                    "name": str(name),
                    "roles": roles,
                    "source_refs": requirement.get("source_refs") or [],
                })
    return entries


def _generate_i18n(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _I18N_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    keys = _I18N_SIGNALS[dimension_id]
    obligations: list[dict] = []
    for entry in _locale_field_entries(artifacts):
        field = entry["field"]
        requirement = entry["requirement"]
        name = entry["name"]
        declared = _signal_value([requirement, field], keys)[0]
        if dimension_id == "CURRENCY" and not (
            "currency" in entry["roles"] or declared
        ):
            declared = False
        if _is_pending(requirement):
            status = "pending"
            question = _pending_question(entry["requirement_id"])
        elif declared:
            status = "uncovered"
            question = None
        else:
            status = "pending"
            question = (
                f"本地化字段 {name} 未声明 {item_id} 处理策略，"
                "无法生成国际化覆盖义务。"
            )
        target = {
            "type": "locale_field",
            "id": name,
            "requirement_id": entry["requirement_id"],
            "field": name,
        }
        if not _item_selected(items_for_tier, target, item_id):
            continue
        obligations.append(_make_raw(
            family="i18n",
            dimension=dimension,
            coverage_item=item_id,
            target=target,
            source_refs=entry["source_refs"],
            status=status,
            expected_values={
                "locale_field": name,
                "requirement_id": entry["requirement_id"],
            },
            question=question,
        ))
    return obligations


# ---------------------------------------------------------------------------
# L4 参数模型 / 组合覆盖
# ---------------------------------------------------------------------------

_MAX_PARAM_COMBINATIONS = 200000


def _value_equal(left: Any, right: Any) -> bool:
    if isinstance(left, bool) != isinstance(right, bool):
        return False
    return left == right


def _canonical_value(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def extract_parameters(artifacts: dict) -> dict:
    """从 parameter_model、Interface 参数与需求结构化输入合并参数因子。"""
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    factors: list[dict] = []
    seen: set[str] = set()
    constraints: list[dict] = []
    model: dict | None = None
    source: str | None = None
    source_refs: list = []
    strength = 2

    def add_factor(name: Any, levels: Any) -> None:
        if not isinstance(name, str) or not name or name in seen:
            return
        if not isinstance(levels, list) or not levels:
            return
        seen.add(name)
        factors.append({"name": name, "levels": list(levels)})

    for candidate in _eligible(_models(artifacts)):
        if candidate.get("type") != "parameter_model":
            continue
        if model is None:
            model = candidate
            source = "parameter_model"
            source_refs = candidate.get("source_refs") or []
            candidate_strength = candidate.get("strength")
            if isinstance(candidate_strength, int) and not isinstance(candidate_strength, bool):
                strength = candidate_strength
        for parameter in _dicts(candidate.get("parameters")):
            add_factor(parameter.get("name"), _parameter_levels(parameter))
        for key in ("constraints", "constraint"):
            constraints.extend(_dicts(candidate.get(key)))

    # Interface IR 因子始终合并（即使存在 parameter_model），按名称去重。
    interface_refs: list = []
    for interface in _eligible(_interfaces(artifacts)):
        for parameter in _dicts(interface.get("parameters")):
            add_factor(parameter.get("name"), _parameter_levels(parameter))
        interface_refs.extend(interface.get("source_refs") or [])
    if model is None and factors:
        source = "interface"
        source_refs = interface_refs

    for requirement in _eligible(_requirements(artifacts)):
        for key in ("parameters", "inputs", "factors"):
            value = requirement.get(key)
            if isinstance(value, dict):
                for name, levels in value.items():
                    add_factor(name, levels)
            elif isinstance(value, list):
                for parameter in _dicts(value):
                    add_factor(
                        parameter.get("name") or parameter.get("id"),
                        _parameter_levels(parameter),
                    )
        constraints.extend(_dicts(requirement.get("parameter_constraints")))
        if factors and source is None:
            source = "requirement"
            source_refs = requirement.get("source_refs") or []

    return {
        "model": model,
        "model_id": str(model.get("id")) if isinstance(model, dict) and model.get("id") else None,
        "source": source,
        "factors": factors,
        "constraints": constraints,
        "strength": strength,
        "source_refs": source_refs,
    }


def _condition_matches(condition: Any, values: dict) -> bool:
    if not isinstance(condition, dict) or not condition:
        return False
    if not all(key in values for key in condition):
        return False
    return all(
        _value_equal(values[key], expected)
        for key, expected in condition.items()
    )


def _parameter_combo_excluded(values: dict, constraints: list) -> bool:
    for constraint in constraints:
        if not isinstance(constraint, dict):
            continue
        for key in ("exclude", "invalid", "forbidden"):
            items = constraint.get(key)
            if isinstance(items, dict):
                items = [items]
            for condition in _dicts(items):
                if _condition_matches(condition, values):
                    return True
        when = constraint.get("when")
        if _condition_matches(when, values):
            if constraint.get("exclude") is True:
                return True
            then = constraint.get("then") or constraint.get("require")
            if isinstance(then, dict) and then:
                if not all(
                    _value_equal(values.get(key), expected)
                    for key, expected in then.items()
                ):
                    return True
    return False


def generate_tuples(parameters: dict, strength: int = 2) -> list[dict]:
    """2 因子全组合；>=3 因子按 strength（默认 pairwise）生成覆盖数组。"""
    parameters = parameters if isinstance(parameters, dict) else {}
    factors = [
        factor
        for factor in parameters.get("factors") or []
        if isinstance(factor, dict)
        and isinstance(factor.get("name"), str)
        and factor["name"]
        and isinstance(factor.get("levels"), list)
        and factor["levels"]
    ]
    if not factors:
        return []
    names = [factor["name"] for factor in factors]
    level_lists = [factor["levels"] for factor in factors]
    total = math.prod(len(levels) for levels in level_lists)
    if total > _MAX_PARAM_COMBINATIONS:
        raise ValueError(
            f"参数组合数 {total} 超过上限 {_MAX_PARAM_COMBINATIONS}，请拆分参数模型。"
        )
    constraints = parameters.get("constraints") or []
    valid: list[tuple] = []
    for combination in itertools.product(*level_lists):
        values = dict(zip(names, combination))
        if _parameter_combo_excluded(values, constraints):
            continue
        valid.append(combination)
    if not valid:
        return []

    t = strength if isinstance(strength, int) and not isinstance(strength, bool) else 2
    t = max(1, min(t, len(names)))
    if t >= len(names):
        selected = list(range(len(valid)))
    else:
        combo_keys: list[set] = []
        uncovered: set = set()
        for combination in valid:
            keys: set = set()
            for indexes in itertools.combinations(range(len(names)), t):
                keys.add(tuple(
                    (names[index], _canonical_value(combination[index]))
                    for index in indexes
                ))
            combo_keys.append(keys)
            uncovered |= keys
        selected = []
        remaining = set(range(len(valid)))
        while uncovered:
            best: int | None = None
            best_cover: set = set()
            for index in sorted(remaining):
                cover = combo_keys[index] & uncovered
                if len(cover) > len(best_cover):
                    best = index
                    best_cover = cover
            if best is None or not best_cover:
                break
            selected.append(best)
            remaining.discard(best)
            uncovered -= best_cover
        selected.sort()

    return [
        {"index": output_index, "values": dict(zip(names, valid[combination_index]))}
        for output_index, combination_index in enumerate(selected)
    ]


def covered_tuples(cases: list[dict], tuples: list[dict]) -> set[int]:
    """仅当 case.test_data 精确绑定元组全部因子 level 时计入覆盖。"""
    covered: set[int] = set()
    tuple_list = [item for item in tuples or [] if isinstance(item, dict)]
    for case in cases or []:
        if not isinstance(case, dict):
            continue
        test_data = case.get("test_data")
        if not isinstance(test_data, dict):
            continue
        for position, item in enumerate(tuple_list):
            values = item.get("values")
            if not isinstance(values, dict) or not values:
                continue
            if all(
                key in test_data and _value_equal(test_data[key], expected)
                for key, expected in values.items()
            ):
                index = item.get("index")
                covered.add(index if isinstance(index, int) else position)
    return covered


def _generate_data_parameter(artifacts: dict, dimension: dict) -> list[dict]:
    parameters = extract_parameters(artifacts)
    factors = parameters.get("factors") or []
    model = parameters.get("model")
    model_id = parameters.get("model_id") or "parameters"
    source_refs = (
        parameters.get("source_refs")
        or _stable_source_refs("data:PARAM")
    )

    if not factors:
        return [_make_raw(
            family="data",
            dimension=dimension,
            coverage_item="param_tuple",
            target={"type": "parameter_model", "id": model_id},
            source_refs=source_refs,
            status="pending",
            question=(
                "存在参数模型信号但缺少可选水平（levels/enum），"
                "无法生成参数组合覆盖义务。"
            ),
        )]

    if model is None:
        return [_make_raw(
            family="data",
            dimension=dimension,
            coverage_item="PARAM-MODEL-MISSING",
            target={"type": "parameters", "id": "parameters"},
            source_refs=source_refs,
            status="pending",
            question=(
                "存在多个参数因子但缺少 parameter_model 模型，"
                "请补充参数模型后再生成组合覆盖义务。"
            ),
        )]

    try:
        tuples = generate_tuples(parameters, parameters.get("strength", 2))
    except ValueError as error:
        return [_make_raw(
            family="data",
            dimension=dimension,
            coverage_item="param_tuple",
            target={"type": "parameter_model", "id": model_id},
            source_refs=source_refs,
            status="pending",
            question=str(error),
        )]

    pending_source = _is_pending(model)
    obligations: list[dict] = []
    for item in tuples:
        target = {
            "type": "parameter_model",
            "id": model_id,
            "tuple": item["index"],
        }
        obligations.append(_make_raw(
            family="data",
            dimension=dimension,
            coverage_item=f"tuple:{item['index']}",
            target=target,
            source_refs=source_refs,
            status="pending" if pending_source else "uncovered",
            expected_values={"parameter_values": item["values"]},
            question=_pending_question(model_id) if pending_source else None,
        ))
    if not obligations:
        return [_make_raw(
            family="data",
            dimension=dimension,
            coverage_item="param_tuple",
            target={"type": "parameter_model", "id": model_id},
            source_refs=source_refs,
            status="pending",
            question="所有参数组合均被约束排除，无法生成组合覆盖义务。",
        )]
    return obligations


GENERATORS: dict[str, Callable[[dict, dict, Callable[[dict], list[dict]]], list[dict]]] = {
    "requirement": _generate_requirement,
    "functional": _generate_functional,
    "boundary": _generate_boundary,
    "exception": _generate_exception,
    "decision": _generate_decision,
    "state": _generate_state,
    "permission": _generate_permission,
    "data": _generate_data,
    "interface": _generate_interface,
    "quality": _generate_quality,
    "security": _generate_security,
    "time": _generate_time,
    "i18n": _generate_i18n,
}


def _finalize_obligation(
    raw: dict,
    dimension: dict,
    risk_level: str,
) -> dict:
    family = raw["family"]
    target = raw["target"]
    expected_values = raw.get("expected_values") or {}
    status = raw.get("status", "uncovered")
    source_refs = raw.get("source_refs") or []
    if not source_refs:
        # 义务必须可追溯；无来源实例时回退到稳定的目录引用。
        source_refs = _stable_source_refs(
            f"{family}:{dimension.get('id') or ''}:{raw['coverage_item']}"
        )
    obligation = {
        "obligation_id": compute_obligation_id(
            family,
            typed_target_key(target),
            dimension.get("id") or "",
            raw["coverage_item"],
        ),
        "origin": "catalog",
        "family": family,
        "dimension_id": dimension.get("id"),
        "coverage_item": raw["coverage_item"],
        "technique": dimension.get("technique"),
        "target": target,
        "risk_level": risk_level,
        "required_evidence": _required_evidence(
            dimension,
            expected_values,
        ),
        "source_refs": source_refs,
        "status": status,
        "covered_by": {"test_point_ids": [], "test_case_ids": []},
        "disposition": None,
    }
    if expected_values:
        obligation["expected_values"] = expected_values
    if status == "pending":
        obligation["question"] = raw.get("question") or "来源信息不足，无法生成覆盖义务。"
    return obligation


def derive_obligations(
    artifacts: dict,
    catalog: dict,
    *,
    tier_override: str | None = None,
) -> list[dict]:
    """从来源 IR 与目录生成稳定、可复现的覆盖义务列表。"""
    if tier_override is not None and tier_override not in TIER_RANK:
        raise ValueError(f"非法风险层 {tier_override!r}")
    load_catalog_dict(catalog)
    artifacts = artifacts if isinstance(artifacts, dict) else {}

    def tier_for(target: dict) -> str:
        if tier_override is not None:
            return tier_override
        return determine_tier(artifacts, target, include_risk=True)

    obligations: list[dict] = []
    seen: set[str] = set()
    for family in catalog.get("families") or []:
        family_id = family.get("id") if isinstance(family, dict) else None
        generator = GENERATORS.get(family_id)
        if generator is None:
            raise ValueError(f"未注册 family {family_id!r} 的生成器")
        for dimension in family.get("dimensions") or []:
            if not isinstance(dimension, dict):
                continue
            applies_when = dimension.get("applies_when")
            # 谓词是目录级的，用空目标求值以覆盖所有来源实例。
            if not evaluate_predicate(applies_when, artifacts, {}):
                continue

            def items_for_tier(target: dict, dimension: dict = dimension) -> list[dict]:
                return _items_for_tier(dimension, tier_for(target))

            for raw in generator(artifacts, dimension, items_for_tier):
                risk_level = tier_for(raw["target"])
                obligation = _finalize_obligation(raw, dimension, risk_level)
                obligation_id = obligation["obligation_id"]
                if obligation_id in seen:
                    continue
                seen.add(obligation_id)
                obligations.append(obligation)

    obligations.sort(
        key=lambda obligation: (
            obligation["family"],
            typed_target_key(obligation["target"]),
            obligation["dimension_id"],
            obligation["coverage_item"],
        )
    )
    return obligations


# ---------------------------------------------------------------------------
# 覆盖义务台账、调和与覆盖指标
# ---------------------------------------------------------------------------

GENERATOR_VERSION = "1.0.0"

OBLIGATION_STATUSES = (
    "uncovered",
    "point_covered",
    "covered",
    "not_applicable_proposed",
    "not_applicable",
    "pending",
    "waived",
    "stale",
)

_RISK_WEIGHTS = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}
_GAP_REASONS = {
    "uncovered": "义务尚未被测试点或用例覆盖",
    "pending": "来源信息不足，义务待确认",
    "not_applicable_proposed": "N/A 提议待评审确认或人工豁免",
    "stale": "来源产物已变化，旧证据失效，需重新调和",
}


def _json_copy(value: Any) -> Any:
    """JSON 兼容深拷贝，保持键顺序且不引入运行时引用。"""
    return json.loads(json.dumps(value, ensure_ascii=False))


def _ratio(numerator: int, denominator: int) -> float:
    """零分母视为“没有需要覆盖的对象”，返回 1.0。"""
    if denominator <= 0:
        return 1.0
    return round(numerator / denominator, 4)


def _non_empty(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, (str, list, tuple, dict)):
        return len(value) > 0
    return True


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return sorted({item for item in value if isinstance(item, str) and item})


def verify_evidence(obligation: dict, evidence: dict) -> bool:
    """按义务的 required_evidence 校验单个证据对象。

    缺 expected_values 或字段缺失都视为不匹配；无可校验要求时返回 True。
    """
    if not isinstance(obligation, dict) or not isinstance(evidence, dict):
        return False
    required = obligation.get("required_evidence")
    if not isinstance(required, list) or not required:
        return True
    expected_all = obligation.get("expected_values")
    expected_all = expected_all if isinstance(expected_all, dict) else {}

    for entry in required:
        if not isinstance(entry, dict):
            return False
        field = entry.get("field")
        match = entry.get("match")
        if not isinstance(field, str) or not field:
            return False
        if not isinstance(match, str) or not match:
            return False

        if match in {"equals", "enum"}:
            if field not in expected_all or field not in evidence:
                return False
            expected = expected_all[field]
            actual = evidence[field]
            if match == "equals":
                if actual != expected:
                    return False
            else:
                if not isinstance(expected, (list, tuple)):
                    return False
                if actual not in expected:
                    return False
        elif match in {"present", "non_empty"}:
            if field not in evidence or not _non_empty(evidence[field]):
                return False
        elif match == "regex":
            if field not in expected_all or field not in evidence:
                return False
            pattern = expected_all[field]
            if not isinstance(pattern, str):
                return False
            try:
                if re.fullmatch(pattern, str(evidence[field])) is None:
                    return False
            except re.error:
                return False
        else:
            # 未知匹配规则失败关闭。
            return False
    return True


def _row_inactive(row: dict) -> bool:
    status = str(row.get("status") or "").strip().lower()
    if status in {"deprecated", "obsolete", "cancelled", "inactive", "retired"}:
        return True
    change_status = str(row.get("change_status") or "").strip().upper()
    return change_status == "OBSOLETE"


def _evidence_index(rows: list[dict], id_field: str) -> dict[str, list[tuple[str, dict]]]:
    """建立 obligation_id → [(行 ID, 证据对象)] 索引。"""
    index: dict[str, list[tuple[str, dict]]] = {}
    for row in _dicts(rows):
        if _row_inactive(row):
            continue
        row_id = row.get(id_field)
        row_id = row_id if isinstance(row_id, str) else ""
        listed = [
            item
            for item in (row.get("coverage_obligation_ids") or [])
            if isinstance(item, str) and item
        ]
        for evidence in _dicts(row.get("coverage_evidence")):
            obligation_id = evidence.get("obligation_id")
            if not isinstance(obligation_id, str) or not obligation_id:
                if len(listed) == 1:
                    obligation_id = listed[0]
                else:
                    continue
            index.setdefault(obligation_id, []).append((row_id, evidence))
    return index


def _sources_changed(
    ledger_hashes: Any, source_hashes: dict | None
) -> bool:
    if not isinstance(source_hashes, dict) or not source_hashes:
        return False
    ledger_hashes = ledger_hashes if isinstance(ledger_hashes, dict) else {}
    for key, value in source_hashes.items():
        if ledger_hashes.get(key) != value:
            return True
    return False


_CONFIRMED_VALUES = {"confirmed", "approved", "accepted", "complete", "done"}


def _disposition_confirmed(disposition: dict) -> bool:
    for key in ("reviewer_confirmed", "confirmed", "approved"):
        if disposition.get(key) is True:
            return True
    for key in ("review_status", "reviewer_status", "status"):
        value = disposition.get(key)
        if isinstance(value, str) and value.strip().lower() in _CONFIRMED_VALUES:
            return True
    for key in ("confirmed_by", "reviewed_by", "reviewer"):
        value = disposition.get(key)
        if isinstance(value, str) and value.strip():
            return True
    return False


def _status_counts(obligations: list[dict]) -> dict:
    counts = {status: 0 for status in OBLIGATION_STATUSES}
    counts["total"] = len(obligations)
    for obligation in obligations:
        status = obligation.get("status")
        if status in counts:
            counts[status] += 1
    return counts


def _breakdown(
    obligations: list[dict],
    key_of: Callable[[dict], str],
    key_order: Iterable[str] | None = None,
) -> dict:
    buckets: dict[str, dict] = {}
    for obligation in obligations:
        key = key_of(obligation)
        bucket = buckets.setdefault(key, _status_counts([]))
        bucket["total"] += 1
        status = obligation.get("status")
        if status in bucket:
            bucket[status] += 1
    if key_order is not None:
        ordered = [key for key in key_order if key in buckets]
        ordered.extend(sorted(key for key in buckets if key not in ordered))
    else:
        ordered = sorted(buckets)
    result: dict[str, dict] = {}
    for key in ordered:
        bucket = buckets[key]
        applicable = (
            bucket["total"] - bucket["not_applicable"] - bucket["waived"]
        )
        bucket["applicable"] = applicable
        bucket["point_obligation_coverage"] = _ratio(
            bucket["point_covered"] + bucket["covered"], applicable
        )
        bucket["obligation_evidence_coverage"] = _ratio(
            bucket["covered"], applicable
        )
        result[key] = bucket
    return result


def _ledger_summary(obligations: list[dict]) -> dict:
    counts = _status_counts(obligations)
    summary = dict(counts)
    summary["by_disposition"] = {
        status: counts[status] for status in OBLIGATION_STATUSES
    }
    summary["by_family"] = _breakdown(
        obligations, lambda obligation: str(obligation.get("family") or "")
    )
    summary["by_risk_tier"] = _breakdown(
        obligations,
        lambda obligation: str(obligation.get("risk_level") or ""),
        key_order=RISK_TIER_KEYS,
    )
    return summary


def _ledger_gaps(obligations: list[dict]) -> list[dict]:
    gaps: list[dict] = []
    for obligation in sorted(
        obligations,
        key=lambda item: str(item.get("obligation_id") or ""),
    ):
        status = obligation.get("status")
        if status not in _GAP_REASONS:
            continue
        gaps.append({
            "obligation_id": obligation.get("obligation_id"),
            "family": obligation.get("family"),
            "risk_level": obligation.get("risk_level"),
            "status": status,
            "reason": _GAP_REASONS[status],
        })
    return gaps


def _normalize_obligation(raw: dict) -> dict:
    obligation = _json_copy(raw)
    defaults = {
        "origin": "catalog",
        "family": "unknown",
        "dimension_id": "",
        "coverage_item": "unknown",
        "technique": "",
    }
    for key, default in defaults.items():
        if not isinstance(obligation.get(key), str):
            obligation[key] = default
    if not isinstance(obligation.get("target"), dict):
        obligation["target"] = {}
    if obligation.get("risk_level") not in RISK_TIER_KEYS:
        obligation["risk_level"] = "MEDIUM"
    if not isinstance(obligation.get("required_evidence"), list):
        obligation["required_evidence"] = []
    if not isinstance(obligation.get("source_refs"), list):
        obligation["source_refs"] = []
    covered_by = obligation.get("covered_by")
    covered_by = covered_by if isinstance(covered_by, dict) else {}
    obligation["covered_by"] = {
        "test_point_ids": _string_list(covered_by.get("test_point_ids")),
        "test_case_ids": _string_list(covered_by.get("test_case_ids")),
    }
    if "disposition" not in obligation:
        obligation["disposition"] = None
    if obligation.get("status") not in OBLIGATION_STATUSES:
        obligation["status"] = "uncovered"
    return obligation


def _source_artifact_hashes(artifacts: Any) -> dict[str, str]:
    hashes: dict[str, str] = {}
    if not isinstance(artifacts, dict):
        return hashes
    for key in sorted(key for key in artifacts if isinstance(key, str)):
        value = artifacts[key]
        content_hash = value.get("content_hash") if isinstance(value, dict) else None
        if isinstance(content_hash, str) and content_hash:
            hashes[key] = content_hash
            continue
        try:
            payload = json.dumps(
                value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            )
        except (TypeError, ValueError):
            continue
        hashes[key] = "sha256:" + hashlib.sha256(
            payload.encode("utf-8")
        ).hexdigest()
    return hashes


def collect_exclusions(artifacts: dict) -> list[dict]:
    """记录来源中已废弃的行，避免分母在重新派生时被静默删除。

    与迁移路径共用同一形状：``artifact_type``、``field``、``row_id``、
    ``reason``。派生时也会写入这些排除项，而不仅限于迁移。
    """
    exclusions: list[dict] = []
    for artifact_type in sorted(artifacts):
        data = artifacts[artifact_type]
        if not isinstance(data, dict):
            continue
        if data.get("status") == "deprecated":
            exclusions.append({
                "artifact_type": artifact_type,
                "field": "artifact",
                "row_id": str(data.get("artifact_id") or artifact_type),
                "reason": "deprecated",
            })
        for field in sorted(data):
            rows = data.get(field)
            if not isinstance(rows, list):
                continue
            for index, row in enumerate(rows):
                if not isinstance(row, dict):
                    continue
                if not (
                    row.get("status") == "deprecated"
                    or row.get("deprecated") is True
                ):
                    continue
                row_id = None
                for key in (
                    "id",
                    "rule_id",
                    "case_id",
                    "point_id",
                    "operation_id",
                    "name",
                ):
                    value = row.get(key)
                    if isinstance(value, str) and value:
                        row_id = value
                        break
                exclusions.append({
                    "artifact_type": artifact_type,
                    "field": field,
                    "row_id": row_id or f"{field}[{index}]",
                    "reason": "deprecated",
                })
    exclusions.sort(
        key=lambda entry: (
            entry["artifact_type"],
            entry["field"],
            entry["row_id"],
        )
    )
    return exclusions


def build_ledger(
    obligations: list[dict],
    artifacts: dict,
    *,
    catalog_version: str,
    generated_at: str = "1970-01-01T00:00:00Z",
    exclusions: list[dict] | None = None,
) -> dict:
    """从来源 IR 生成的义务构建覆盖义务台账。

    台账只从来源产物与目录生成，不允许由测试点/用例反推。
    """
    normalized = [
        _normalize_obligation(obligation)
        for obligation in _dicts(obligations)
    ]
    normalized.sort(
        key=lambda obligation: (
            obligation.get("family") or "",
            typed_target_key(obligation.get("target") or {}),
            obligation.get("dimension_id") or "",
            obligation.get("coverage_item") or "",
        )
    )
    return {
        "catalog_version": str(catalog_version),
        "generator_version": GENERATOR_VERSION,
        "generated_at": str(generated_at),
        "obligations": normalized,
        "summary": _ledger_summary(normalized),
        "gaps": _ledger_gaps(normalized),
        "exclusions": (
            _json_copy(exclusions)
            if isinstance(exclusions, list)
            else collect_exclusions(artifacts)
        ),
        "source_artifact_hashes": _source_artifact_hashes(artifacts),
    }


def _proposal_index(rows: Any, id_field: str = "obligation_id") -> dict[str, dict]:
    index: dict[str, dict] = {}
    for row in _dicts(rows):
        key = row.get(id_field)
        if isinstance(key, str) and key and key not in index:
            index[key] = row
    return index


def _waiver_has_prior_disposition(prior_status: Any, disposition: Any) -> bool:
    """HIGH/CRITICAL 豁免必须有先前的 N/A/pending 处置提议。

    豁免只能把已经声明的 N/A/pending 升级为 ``waived``，不能让豁免
    绕过处置直接吞掉一个未处置义务。
    """
    if not isinstance(disposition, dict):
        return False
    return disposition.get("requested_disposition") in {
        "not_applicable", "pending",
    }


def reconcile(
    ledger: dict,
    points: list[dict],
    cases: list[dict],
    dispositions: list[dict],
    waivers: list[dict],
    *,
    source_hashes: dict | None = None,
) -> dict:
    """按测试点/用例证据、处置提议与已验证 waiver 重新计算义务状态。

    `waivers` 必须是调用方已通过 waiver.verify_waiver 的条目；本函数不做
    密码学验证，也不处理有效期与签核。来源 hash 变化把已有的
    `covered`/`point_covered` 义务标记为 `stale`，并把台账
    `source_artifact_hashes` 重定基到本次来源 hash，避免同一变化重复触发。

    `stale` 是粘滞状态：旧证据不能用来自动恢复为 `point_covered`/`covered`。
    恢复路径是重新运行 A4.5（`derive-obligations`）生成新台账，或由调用方
    显式提供已重新验证的证据；默认持续阻塞。
    """
    result = _json_copy(ledger) if isinstance(ledger, dict) else {}
    obligations = [
        _normalize_obligation(obligation)
        for obligation in _dicts(result.get("obligations"))
    ]
    point_index = _evidence_index(_dicts(points), "id")
    case_index = _evidence_index(_dicts(cases), "case_id")
    disposition_index = _proposal_index(_dicts(dispositions))
    waiver_index = _proposal_index(_dicts(waivers))
    sources_changed = _sources_changed(
        result.get("source_artifact_hashes"), source_hashes
    )

    for obligation in obligations:
        obligation_id = obligation.get("obligation_id")
        prior_status = obligation.get("status")
        passing_points = sorted({
            row_id
            for row_id, evidence in point_index.get(obligation_id, [])
            if row_id and verify_evidence(obligation, evidence)
        })
        passing_cases = sorted({
            row_id
            for row_id, evidence in case_index.get(obligation_id, [])
            if row_id and verify_evidence(obligation, evidence)
        })
        disposition = disposition_index.get(obligation_id)
        waiver = waiver_index.get(obligation_id)
        risk_level = obligation.get("risk_level")

        if prior_status == "stale":
            # 粘滞：旧证据在重新派生/显式重新验证前不能自动恢复。
            status = "stale"
        elif sources_changed and prior_status in {
            "covered", "point_covered", "waived",
        }:
            status = "stale"
        elif passing_cases:
            status = "covered"
        elif passing_points:
            status = "point_covered"
        elif (
            risk_level in {"HIGH", "CRITICAL"}
            and waiver is not None
            and _waiver_has_prior_disposition(prior_status, disposition)
        ):
            status = "waived"
        elif (
            isinstance(disposition, dict)
            and disposition.get("requested_disposition") == "not_applicable"
        ):
            if risk_level in {"LOW", "MEDIUM"} and _disposition_confirmed(
                disposition
            ):
                status = "not_applicable"
            else:
                status = "not_applicable_proposed"
        elif (
            isinstance(disposition, dict)
            and disposition.get("requested_disposition") == "pending"
        ) or prior_status == "pending":
            status = "pending"
        else:
            status = "uncovered"

        obligation["status"] = status
        if status == "covered":
            covered_by = {
                "test_point_ids": passing_points,
                "test_case_ids": passing_cases,
            }
        elif status == "point_covered":
            covered_by = {
                "test_point_ids": passing_points,
                "test_case_ids": [],
            }
        else:
            covered_by = {"test_point_ids": [], "test_case_ids": []}
        obligation["covered_by"] = covered_by

        if status == "pending":
            rationale = (
                disposition.get("rationale")
                if isinstance(disposition, dict)
                else None
            )
            question = (
                disposition.get("question")
                if isinstance(disposition, dict)
                else None
            ) or obligation.get("question") or "来源信息不足，义务待确认。"
            obligation["question"] = question
            obligation["disposition"] = {
                "requested": "pending",
                "rationale": rationale or "",
                "question": question,
            }
        elif status in {"not_applicable", "not_applicable_proposed"}:
            obligation["disposition"] = {
                "requested": "not_applicable",
                "rationale": str(disposition.get("rationale") or ""),
                "confirmed": status == "not_applicable",
            }
        elif status == "waived":
            obligation["disposition"] = {
                "requested": "waiver",
                "waiver_id": waiver.get("waiver_id"),
                "expires_at": waiver.get("expires_at"),
            }
        else:
            obligation["disposition"] = None

    obligations.sort(
        key=lambda obligation: (
            obligation.get("family") or "",
            typed_target_key(obligation.get("target") or {}),
            obligation.get("dimension_id") or "",
            obligation.get("coverage_item") or "",
        )
    )
    result["obligations"] = obligations
    result["summary"] = _ledger_summary(obligations)
    result["gaps"] = _ledger_gaps(obligations)
    if not isinstance(result.get("exclusions"), list):
        result["exclusions"] = []
    recorded_hashes = result.get("source_artifact_hashes")
    if not isinstance(recorded_hashes, dict):
        recorded_hashes = {}
    if sources_changed and isinstance(source_hashes, dict):
        # 重定基：同一来源变化只在首次调和时触发 stale。
        recorded_hashes = {**recorded_hashes, **source_hashes}
    result["source_artifact_hashes"] = recorded_hashes
    return result


def coverage_metrics(ledger: dict) -> dict:
    """按 spec §6.5 计算 L2/L4 指标与风险加权覆盖。"""
    obligations = _dicts((ledger or {}).get("obligations"))
    counts = _status_counts(obligations)
    total = counts["total"]
    applicable = total - counts["not_applicable"] - counts["waived"]
    dispositioned = (
        counts["point_covered"]
        + counts["covered"]
        + counts["not_applicable"]
        + counts["pending"]
        + counts["waived"]
    )

    tuple_obligations = [
        obligation
        for obligation in obligations
        if str(obligation.get("coverage_item") or "").startswith("tuple:")
    ]
    tuple_covered = sum(
        1 for obligation in tuple_obligations
        if obligation.get("status") == "covered"
    )

    weight_total = 0
    weight_covered = 0
    for obligation in obligations:
        weight = _RISK_WEIGHTS.get(
            str(obligation.get("risk_level") or "").upper(), 0
        )
        weight_total += weight
        if obligation.get("status") == "covered":
            weight_covered += weight

    return {
        "obligation_total": total,
        "obligation_disposition_completeness": _ratio(dispositioned, total),
        "point_obligation_coverage": _ratio(
            counts["point_covered"] + counts["covered"], applicable
        ),
        "obligation_evidence_coverage": _ratio(counts["covered"], applicable),
        "tuple_coverage": _ratio(tuple_covered, len(tuple_obligations)),
        "risk_coverage_weighted": _ratio(weight_covered, weight_total),
        "by_family": _breakdown(
            obligations, lambda obligation: str(obligation.get("family") or "")
        ),
        "by_risk_tier": _breakdown(
            obligations,
            lambda obligation: str(obligation.get("risk_level") or ""),
            key_order=RISK_TIER_KEYS,
        ),
        "stale": counts["stale"],
    }


def _artifact_rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    return _dicts(artifact.get(field))


def load_coverage_context(
    artifacts: dict,
    *,
    verified_waivers: list[dict] | None = None,
    source_hashes: dict | None = None,
) -> dict:
    """加载 run artifacts 中的台账及其关联输入，并返回调和后的上下文。

    契约：本函数只应用调用方已通过 `waiver.verify_waiver` 校验的
    `verified_waivers`；不会读取或自行应用 `coverage_waiver` 产物中的原始
    waiver。验签、撤销、有效期与 `ledger_digest` 检查均由门禁/CLI 负责。
    `source_hashes` 用于检测来源产物变化并把旧证据标记为 `stale`。
    """
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    ledger = artifacts.get("coverage_obligation_ir")
    if isinstance(ledger, dict):
        ledger = _json_copy(ledger)
    else:
        ledger = build_ledger([], {}, catalog_version="unknown")

    points = _artifact_rows(artifacts, "test_point_ir", "test_points")
    cases = _artifact_rows(artifacts, "test_case_ir", "test_cases")
    dispositions = _artifact_rows(
        artifacts, "coverage_disposition_ir", "dispositions"
    )
    # 原始 waiver 产物不得直接生效；仅接受调用方已验证的列表。
    waivers = _dicts(verified_waivers) if isinstance(verified_waivers, list) else []

    reconciled = reconcile(
        ledger, points, cases, dispositions, waivers, source_hashes=source_hashes
    )
    obligations = reconciled.get("obligations") or []
    by_id = {
        obligation.get("obligation_id"): obligation
        for obligation in obligations
        if isinstance(obligation.get("obligation_id"), str)
    }
    return {
        "ledger": reconciled,
        "obligations": obligations,
        "by_id": by_id,
        "test_points": points,
        "test_cases": cases,
        "dispositions": dispositions,
        "waivers": waivers,
        "summary": reconciled.get("summary") or {},
        "gaps": reconciled.get("gaps") or [],
        "metrics": coverage_metrics(reconciled),
    }


# ---------------------------------------------------------------------------
# 用例意图哈希、评审输入净化与评审员义务合并
# ---------------------------------------------------------------------------

REVIEW_INPUT_ALLOWED_TYPES = (
    "requirement_ir",
    "business_rule_ir",
    "document_ir",
    "interface_ir",
    "strategy_ir",
    "test_model_ir",
    "risk_ir",
    "experience_context",
)
REVIEW_INPUT_EXCLUDED_TYPES = (
    "test_point_ir",
    "test_case_ir",
    "coverage_obligation_ir",
    "coverage_disposition_ir",
    "coverage_waiver",
    "review_report",
    "review_obligations",
)


def compute_intent_hash(case: dict) -> str:
    """按 spec §9.3.2 计算用例意图哈希；代理不得自报。"""
    def normalise(value: object) -> object:
        if isinstance(value, dict):
            return {
                str(key): normalise(value[key])
                for key in sorted(value, key=str)
            }
        if isinstance(value, (list, tuple)):
            return [normalise(item) for item in value]
        return value

    case = case if isinstance(case, dict) else {}
    payload = {
        "requirement_ids": normalise(case.get("requirement_ids") or []),
        "rule_ids": normalise(case.get("rule_ids") or []),
        "coverage_obligation_ids": normalise(
            case.get("coverage_obligation_ids") or []
        ),
        "test_data": normalise(case.get("test_data") or []),
        "expected_results": normalise(case.get("expected_results") or []),
    }
    serialised = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(serialised.encode("utf-8")).hexdigest()


def _sha256_bytes(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _write_bytes_atomic(path: Path, data: bytes) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def sanitize_review_input(
    run_dir: Path,
    output_dir: Path,
    catalog_path: Path,
) -> dict:
    """把独立评审第一遍可读的来源产物复制到 review-input/ 并写 manifest。"""
    run_dir = Path(run_dir)
    output_dir = Path(output_dir)
    catalog = Path(catalog_path)
    if not catalog.is_file():
        raise ValueError(f"覆盖项目录不存在：{catalog}")

    allowed = set(REVIEW_INPUT_ALLOWED_TYPES)
    # 输出目录必须是一次全新的净化快照。仅允许两种情况：目录不存在，
    # 或目录位于运行目录内（例如 run/review-input）从而可以安全重建；
    # 绝不删除运行目录之外的任意既有目录。
    run_resolved = run_dir.resolve()
    out_resolved = output_dir.resolve()
    if out_resolved == (run_resolved / "artifacts").resolve():
        raise ValueError("评审输入输出目录不能覆盖运行产物目录")
    if out_resolved == run_resolved or out_resolved in run_resolved.parents:
        raise ValueError("评审输入输出目录不能是运行目录或其祖先")
    if output_dir.exists():
        if run_resolved not in out_resolved.parents:
            raise ValueError(
                "已存在的评审输入输出目录必须位于运行目录内："
                f"{output_dir}"
            )
        shutil.rmtree(output_dir)
    artifacts_out = output_dir / "artifacts"
    artifacts_out.mkdir(parents=True, exist_ok=True)

    files: list[dict] = []
    excluded: list[dict] = []
    for path in sorted((run_dir / "artifacts").glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            excluded.append({"path": path.name, "reason": "invalid_json"})
            continue
        artifact_type = data.get("artifact_type") if isinstance(data, dict) else None
        if artifact_type not in allowed:
            excluded.append({
                "path": path.name,
                "artifact_type": artifact_type,
            })
            continue
        raw = path.read_bytes()
        _write_bytes_atomic(artifacts_out / path.name, raw)
        files.append({
            "path": f"artifacts/{path.name}",
            "artifact_type": artifact_type,
            "sha256": _sha256_bytes(raw),
        })

    raw = catalog.read_bytes()
    _write_bytes_atomic(output_dir / "coverage" / "catalog.yaml", raw)
    files.append({
        "path": "coverage/catalog.yaml",
        "artifact_type": "coverage_catalog",
        "sha256": _sha256_bytes(raw),
    })

    manifest = {
        "files": sorted(files, key=lambda item: item["path"]),
        "allowed": list(REVIEW_INPUT_ALLOWED_TYPES),
        "excluded": sorted({
            str(
                item.get("artifact_type")
                or item.get("reason")
                or Path(str(item.get("path") or "")).name
            )
            for item in excluded
        }),
        "excluded_files": sorted(excluded, key=lambda item: item["path"]),
        "excluded_types": list(REVIEW_INPUT_EXCLUDED_TYPES),
    }
    _write_bytes_atomic(
        output_dir / "manifest.json",
        (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
    )
    return manifest


def _source_ref_key(value: Any) -> str:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, default=str
    )


def _merge_source_refs(existing: Any, incoming: Any) -> list:
    result = _json_copy(existing) if isinstance(existing, list) else []
    seen = {_source_ref_key(item) for item in result}
    for item in incoming if isinstance(incoming, list) else []:
        if not isinstance(item, (dict, str)):
            continue
        key = _source_ref_key(item)
        if key in seen:
            continue
        seen.add(key)
        result.append(_json_copy(item))
    return result


def merge_reviewer_obligations(
    ledger: dict,
    review_obligations: dict,
) -> dict:
    """把评审员独立推导的义务并入台账。

    新义务以 ``origin: "reviewer"``、``status: "uncovered"`` 加入；ID 冲突时
    只合并 ``source_refs``，绝不覆盖目录义务的状态或风险等级。
    """
    result = _json_copy(ledger) if isinstance(ledger, dict) else {}
    obligations = [
        _normalize_obligation(obligation)
        for obligation in _dicts(result.get("obligations"))
    ]
    index = {
        str(obligation.get("obligation_id")): obligation
        for obligation in obligations
        if obligation.get("obligation_id")
    }
    rows = review_obligations.get("obligations") if isinstance(
        review_obligations, dict
    ) else None
    for row in _dicts(rows):
        obligation_id = row.get("obligation_id")
        if not isinstance(obligation_id, str) or not obligation_id:
            continue
        # target 是 schema 必填且必须非空；空目标会产生非法台账，直接跳过。
        target = row.get("target")
        if not isinstance(target, dict) or not target:
            continue
        existing = index.get(obligation_id)
        if existing is not None:
            existing["source_refs"] = _merge_source_refs(
                existing.get("source_refs"),
                row.get("source_refs"),
            )
            continue
        obligation = _normalize_obligation(row)
        obligation["origin"] = "reviewer"
        if not isinstance(row.get("family"), str) or not row.get("family"):
            obligation["family"] = "reviewer"
        obligation["status"] = "uncovered"
        obligation["covered_by"] = {
            "test_point_ids": [],
            "test_case_ids": [],
        }
        obligation["disposition"] = None
        obligations.append(obligation)
        index[obligation_id] = obligation

    obligations.sort(
        key=lambda obligation: (
            obligation.get("family") or "",
            typed_target_key(obligation.get("target") or {}),
            obligation.get("dimension_id") or "",
            obligation.get("coverage_item") or "",
        )
    )
    result["obligations"] = obligations
    result["summary"] = _ledger_summary(obligations)
    result["gaps"] = _ledger_gaps(obligations)
    return result


def merge_risk_obligations(
    ledger: dict,
    artifacts: dict,
    catalog: dict,
) -> tuple[dict, dict]:
    """A7 之后合并 Risk IR：抬升风险层并补充新的高风险义务。

    重新从来源 IR（不含既有台账/处置/豁免）派生义务；已存在的义务保留
    状态与证据，只允许风险层升高并同步更严格的 required_evidence。新出现
    的义务以 ``uncovered`` 加入，进入 A5.5 调和。返回 ``(ledger, stats)``。
    风险层只能升不能降。
    """
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    source_artifacts = {
        key: value
        for key, value in artifacts.items()
        if not key.startswith("coverage_")
        and key not in {"run", "run_json", "run_manifest", "run_metadata"}
    }
    fresh = derive_obligations(source_artifacts, catalog)

    result = _json_copy(ledger) if isinstance(ledger, dict) else {}
    obligations = [
        _normalize_obligation(obligation)
        for obligation in _dicts(result.get("obligations"))
    ]
    index = {
        str(obligation.get("obligation_id")): obligation
        for obligation in obligations
        if obligation.get("obligation_id")
    }
    added = 0
    raised: list[str] = []
    for obligation in fresh:
        obligation_id = str(obligation.get("obligation_id") or "")
        if not obligation_id:
            continue
        existing = index.get(obligation_id)
        if existing is None:
            obligations.append(_json_copy(obligation))
            index[obligation_id] = obligations[-1]
            added += 1
            continue
        old_rank = TIER_RANK.get(
            str(existing.get("risk_level") or "").upper(), -1
        )
        new_tier = str(obligation.get("risk_level") or "").upper()
        new_rank = TIER_RANK.get(new_tier, -1)
        if new_rank > old_rank:
            existing["risk_level"] = new_tier
            existing["required_evidence"] = _json_copy(
                obligation.get("required_evidence") or []
            )
            if "expected_values" in obligation:
                existing["expected_values"] = _json_copy(
                    obligation["expected_values"]
                )
            raised.append(obligation_id)
        existing["source_refs"] = _merge_source_refs(
            existing.get("source_refs"), obligation.get("source_refs")
        )

    obligations.sort(
        key=lambda obligation: (
            obligation.get("family") or "",
            typed_target_key(obligation.get("target") or {}),
            obligation.get("dimension_id") or "",
            obligation.get("coverage_item") or "",
        )
    )
    result["obligations"] = obligations
    result["summary"] = _ledger_summary(obligations)
    result["gaps"] = _ledger_gaps(obligations)
    if not isinstance(result.get("exclusions"), list):
        result["exclusions"] = collect_exclusions(source_artifacts)
    return result, {
        "added": added,
        "raised": sorted(raised),
        "total": len(obligations),
    }
