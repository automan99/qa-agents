"""带本地 $ref 解析的 JSON Schema 校验。"""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import jsonschema

from .common import load_json

ARTIFACT_SCHEMAS = {
    "requirement_ir": "requirement-ir.schema.json",
    "business_rule_ir": "business-rule-ir.schema.json",
    "test_point_ir": "test-point-ir.schema.json",
    "test_case_ir": "test-case-ir.schema.json",
    "review_report": "review-report.schema.json",
    "conflict_ir": "conflict-ir.schema.json",
    "requirement_quality_report": "requirement-quality-report.schema.json",
    "traceability": "traceability.schema.json",
    "strategy_ir": "strategy-ir.schema.json",
    "test_model_ir": "test-model-ir.schema.json",
    "risk_ir": "risk-ir.schema.json",
    "experience_context": "experience-context.schema.json",
    "document_diff_ir": "document-diff-ir.schema.json",
    "change_ir": "change-ir.schema.json",
    "impact_ir": "impact-ir.schema.json",
    "change_set": "change-set.schema.json",
    "regression_report": "regression-report.schema.json",
    "unaffected_verification": "unaffected-verification.schema.json",
    "document_ir": "document-ir.schema.json",
    "interface_ir": "interface-ir.schema.json",
    "method_selection": "method-selection.schema.json",
    "coverage_obligation_ir": "coverage-obligation-ir.schema.json",
    "coverage_disposition_ir": "coverage-disposition-ir.schema.json",
    "coverage_waiver": "coverage-waiver.schema.json",
    "review_obligations": "review-obligations.schema.json",
    "review_input_manifest": "review-input-manifest.schema.json",
}


def _resolve_refs(node: Any, schemas_dir: Path) -> Any:
    """解析本地文件 $ref，使 schema 可以拆分而无需注册表。"""
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref and not ref.startswith("#"):
            target = load_json(Path(schemas_dir) / ref)
            resolved = _resolve_refs(copy.deepcopy(target), schemas_dir)
            extra = {key: value for key, value in node.items() if key != "$ref"}
            if extra:
                if not isinstance(resolved, dict):
                    raise ValueError(f"无法合并 $ref 附加字段：{ref}")
                resolved = {**resolved, **extra}
            return resolved
        return {key: _resolve_refs(value, schemas_dir) for key, value in node.items()}
    if isinstance(node, list):
        return [_resolve_refs(value, schemas_dir) for value in node]
    return node


def _message(error: jsonschema.ValidationError) -> str:
    """把常见 jsonschema 错误转成可读中文。

    对尚未翻译的校验器，保留库自带的英文消息作为兜底。"""
    validator = error.validator
    value = error.validator_value
    if validator == "required":
        missing = "、".join(str(item) for item in value)
        return f"缺少必填字段：{missing}"
    if validator == "type":
        return f"类型应为 {value}"
    if validator == "enum":
        choices = "、".join(str(item) for item in value)
        return f"取值必须是以下之一：{choices}"
    if validator == "const":
        return f"取值必须为 {value!r}"
    if validator == "pattern":
        return f"格式不匹配：{value}"
    if validator == "minLength":
        return f"长度不能少于 {value}"
    if validator == "minItems":
        return f"元素数量不能少于 {value}"
    if validator == "minimum":
        return f"不能小于 {value}"
    if validator == "maximum":
        return f"不能大于 {value}"
    if validator == "additionalProperties":
        return "存在不允许的额外字段"
    if validator in ("anyOf", "oneOf", "allOf"):
        return "不满足组合约束"
    return error.message


def validate_artifact(data: dict, schema_path: Path, schemas_dir: Path) -> list[str]:
    schema = _resolve_refs(load_json(schema_path), schemas_dir)
    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(
        validator.iter_errors(data),
        key=lambda error: tuple(str(part) for part in error.absolute_path),
    )
    results: list[str] = []
    for error in errors:
        path = "/".join(str(part) for part in error.absolute_path) or "$"
        results.append(f"{path}：{_message(error)}")
    return results


def schema_for_artifact(artifact_type: str, schemas_dir: Path) -> Path:
    try:
        name = ARTIFACT_SCHEMAS[artifact_type]
    except KeyError as exc:
        raise ValueError(f"未知的 artifact_type：{artifact_type}") from exc
    return Path(schemas_dir) / name
