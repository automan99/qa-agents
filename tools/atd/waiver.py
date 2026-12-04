"""人工签核的覆盖豁免：字段校验、职责分离、有效期与 HMAC 签名。"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
from datetime import datetime, timedelta, timezone
from typing import Any

from .common import utc_now

RISK_LEVELS = ("LOW", "MEDIUM", "HIGH", "CRITICAL")
REASON_CODES = {
    "environment_unavailable",
    "tooling_gap",
    "cost_benefit",
    "legacy_constraint",
    "external_dependency",
    "other",
}
COMPENSATING_VERIFICATION_TYPES = {
    "contract_test",
    "monitoring_alert",
    "manual_verification",
    "staged_rollout",
    "rollback_plan",
}
EXPIRY_DAYS = {
    "CRITICAL": 14,
    "HIGH": 30,
    "MEDIUM": 90,
    "LOW": 90,
}
REQUEST_FIELDS = (
    "waiver_id",
    "obligation_id",
    "risk_level",
    "reason_code",
    "rationale",
    "residual_risk",
    "residual_risk_owner",
    "compensating_verification",
    "remediation_plan",
    "approved_by",
    "approved_at",
    "expires_at",
)
SIGNATURE_PATTERN = re.compile(r"hmac-sha256:[0-9a-f]{64}")
MISSING_KEY_MESSAGE = "未提供密钥，无法校验豁免签名"
_DESIGNER_FIELDS = (
    "designed_by",
    "designer",
    "designers",
    "author",
    "authors",
    "created_by",
)


def _json_copy(value: Any) -> Any:
    return json.loads(json.dumps(value, ensure_ascii=False))


def _parse_timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _reference_now(now: str | None) -> datetime:
    parsed = _parse_timestamp(now)
    if parsed is not None:
        return parsed
    return _parse_timestamp(utc_now()) or datetime.now(timezone.utc)


def _non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _approvers(waiver: dict) -> list[str]:
    approved_by = waiver.get("approved_by")
    if not isinstance(approved_by, list):
        return []
    return [item for item in approved_by if isinstance(item, str) and item.strip()]


def _designers(waiver: dict) -> set[str]:
    found: set[str] = set()
    for field in _DESIGNER_FIELDS:
        value = waiver.get(field)
        if isinstance(value, str) and value.strip():
            found.add(value)
        elif isinstance(value, list):
            found.update(
                item for item in value
                if isinstance(item, str) and item.strip()
            )
    return found


def _obligation_by_id(ledger: dict, obligation_id: str) -> dict | None:
    if not isinstance(ledger, dict):
        return None
    obligations = ledger.get("obligations")
    if not isinstance(obligations, list):
        return None
    for obligation in obligations:
        if not isinstance(obligation, dict):
            continue
        if str(obligation.get("obligation_id")) == obligation_id:
            return obligation
    return None


def waiver_digest(ledger: dict) -> str:
    """对台账义务的 (obligation_id, risk_level) 计算稳定摘要。

    不包含易变的 ``status``：豁免一旦被应用，台账状态会变为 ``waived``，
    若摘要包含状态则每次 `check-coverage` 都会把刚签发的豁免判为失效。
    来源变化通过义务 ``stale`` 与台账 ``ledger_digest`` 之外的治理检查处理。
    """
    obligations = ledger.get("obligations") if isinstance(ledger, dict) else None
    entries: list[list[str]] = []
    for obligation in obligations if isinstance(obligations, list) else []:
        if not isinstance(obligation, dict):
            continue
        entries.append([
            str(obligation.get("obligation_id") or ""),
            str(obligation.get("risk_level") or "").upper(),
        ])
    entries.sort(key=lambda row: (row[0], row[1]))
    payload = json.dumps(
        entries, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return "sha256:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()


def collect_waivers(artifacts: dict) -> list[dict]:
    """从运行产物读取原始豁免记录（尚未验签）。"""
    rows: list[dict] = []
    if not isinstance(artifacts, dict):
        return rows
    for key in ("coverage_waiver", "coverage_waiver_ir", "waiver", "waivers"):
        value = artifacts.get(key)
        if isinstance(value, dict):
            nested = value.get("waivers")
            if isinstance(nested, list):
                rows.extend(item for item in nested if isinstance(item, dict))
            elif value.get("obligation_id"):
                rows.append(value)
        elif isinstance(value, list):
            rows.extend(item for item in value if isinstance(item, dict))
    return rows


def _structure_errors(waiver: dict) -> list[str]:
    errors: list[str] = []
    if not isinstance(waiver, dict):
        return ["豁免必须是对象"]
    for field in REQUEST_FIELDS:
        if field in {"compensating_verification", "remediation_plan", "approved_by"}:
            continue
        if not _non_empty_str(waiver.get(field)):
            errors.append(f"缺少 {field}")
    risk_level = str(waiver.get("risk_level") or "").upper()
    if risk_level not in RISK_LEVELS:
        errors.append(f"risk_level 非法：{waiver.get('risk_level')!r}")
    if str(waiver.get("reason_code") or "") not in REASON_CODES:
        errors.append(f"reason_code 非法：{waiver.get('reason_code')!r}")

    approvers = _approvers(waiver)
    if not approvers:
        errors.append("approved_by 必须是非空批准人列表")
    if risk_level == "CRITICAL":
        if len(approvers) < 2:
            errors.append("CRITICAL 豁免至少需要两名批准人")
        elif len(set(approvers)) != len(approvers):
            errors.append("CRITICAL 豁免批准人必须互不相同")

    entries = waiver.get("compensating_verification")
    if not isinstance(entries, list) or not entries:
        errors.append("compensating_verification 至少需要一条")
    else:
        for entry in entries:
            if not isinstance(entry, dict):
                errors.append("compensating_verification 项必须是对象")
                continue
            if entry.get("type") not in COMPENSATING_VERIFICATION_TYPES:
                errors.append(
                    f"补偿性验证类型非法：{entry.get('type')!r}"
                )
            if not _non_empty_str(entry.get("description")):
                errors.append("补偿性验证缺少 description")
            if not (
                _non_empty_str(entry.get("evidence_ref"))
                or _non_empty_str(entry.get("schedule"))
            ):
                errors.append("补偿性验证缺少 evidence_ref 或 schedule")

    remediation = waiver.get("remediation_plan")
    if not isinstance(remediation, dict):
        errors.append("缺少 remediation_plan")
    elif not (
        _non_empty_str(remediation.get("description"))
        and _non_empty_str(remediation.get("target_date"))
    ):
        errors.append("remediation_plan 必须包含 description 与 target_date")

    approved_at = _parse_timestamp(waiver.get("approved_at"))
    expires_at = _parse_timestamp(waiver.get("expires_at"))
    if approved_at is None:
        errors.append("approved_at 不是合法时间")
    if expires_at is None:
        errors.append("expires_at 不是合法时间")
    if approved_at is not None and expires_at is not None:
        if expires_at <= approved_at:
            errors.append("expires_at 必须晚于 approved_at")
        cap_days = EXPIRY_DAYS.get(risk_level)
        if cap_days is not None and expires_at - approved_at > timedelta(days=cap_days):
            errors.append(
                f"{risk_level} 豁免有效期不得超过 {cap_days} 天"
            )

    owner = str(waiver.get("residual_risk_owner") or "").strip()
    if owner and owner in set(approvers):
        errors.append("批准人不能同时是 residual_risk_owner")
    designers = _designers(waiver)
    conflict = set(approvers) & designers
    if conflict:
        errors.append(
            f"批准人不能同时是设计者：{sorted(conflict)}"
        )
    return errors


def _ledger_errors(waiver: dict, ledger: dict) -> list[str]:
    errors: list[str] = []
    obligation_id = str(waiver.get("obligation_id") or "")
    obligation = _obligation_by_id(ledger, obligation_id)
    if obligation is None:
        errors.append(f"义务 {obligation_id!r} 不在当前台账中")
    else:
        expected_risk = str(obligation.get("risk_level") or "").upper()
        actual_risk = str(waiver.get("risk_level") or "").upper()
        if expected_risk and expected_risk != actual_risk:
            errors.append(
                f"risk_level {actual_risk!r} 与台账义务风险层 "
                f"{expected_risk!r} 不一致"
            )
    digest = waiver.get("ledger_digest")
    if not _non_empty_str(digest):
        errors.append("缺少 ledger_digest")
    elif digest != waiver_digest(ledger):
        errors.append("ledger_digest 与当前台账不一致")
    return errors


def _signature_payload(waiver: dict) -> str:
    core = {
        key: value for key, value in waiver.items() if key != "signature"
    }
    payload = {
        "waiver": core,
        "obligation_id": waiver.get("obligation_id"),
        "ledger_digest": waiver.get("ledger_digest"),
        "approved_at": waiver.get("approved_at"),
        "expires_at": waiver.get("expires_at"),
        "approved_by": waiver.get("approved_by"),
    }
    return json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        default=str,
    )


def _sign(waiver: dict, key: str) -> str:
    digest = hmac.new(
        key.encode("utf-8"),
        _signature_payload(waiver).encode("utf-8"),
        "sha256",
    ).hexdigest()
    return f"hmac-sha256:{digest}"


def create_waiver(
    request: dict,
    ledger: dict,
    *,
    key: str,
    now: str | None = None,
) -> dict:
    """校验并签署一条人工豁免；任何治理违规都以 ValueError 失败关闭。"""
    if not isinstance(request, dict):
        raise ValueError("豁免请求必须是对象")
    if not _non_empty_str(key):
        raise ValueError("签名密钥不能为空")

    waiver = _json_copy(request)
    if not _non_empty_str(waiver.get("approved_at")) and _non_empty_str(now):
        waiver["approved_at"] = now
    waiver["risk_level"] = str(waiver.get("risk_level") or "").upper()
    waiver["ledger_digest"] = waiver_digest(ledger)
    waiver.pop("signature", None)

    errors = _structure_errors(waiver)
    errors.extend(_ledger_errors(waiver, ledger))
    reference = _reference_now(now)
    expires_at = _parse_timestamp(waiver.get("expires_at"))
    if expires_at is not None and expires_at <= reference:
        errors.append("expires_at 已过期")
    if errors:
        raise ValueError("；".join(errors))

    waiver["signature"] = _sign(waiver, key)
    return waiver


def verify_waiver(
    waiver: dict,
    ledger: dict,
    *,
    key: str | None = None,
    now: str | None = None,
) -> list[str]:
    """校验豁免结构、批准、职责分离、有效期、摘要与签名。"""
    if not isinstance(waiver, dict):
        return ["豁免必须是对象"]
    errors = _structure_errors(waiver)
    errors.extend(_ledger_errors(waiver, ledger))

    reference = _reference_now(now)
    expires_at = _parse_timestamp(waiver.get("expires_at"))
    if expires_at is not None and expires_at <= reference:
        errors.append("豁免已过期")

    signature = waiver.get("signature")
    if not _non_empty_str(signature):
        errors.append("缺少 signature")
    elif SIGNATURE_PATTERN.fullmatch(str(signature)) is None:
        errors.append("signature 格式无效")
    elif not _non_empty_str(key):
        errors.append(MISSING_KEY_MESSAGE)
    elif not hmac.compare_digest(str(signature), _sign(waiver, str(key))):
        errors.append("signature 校验失败")
    return errors
