"""对不可信文档中的 secrets 和 PII 做确定性脱敏。"""
from __future__ import annotations

import os
import re
from pathlib import Path

import yaml

SECRET_PATTERNS: list[tuple[str, re.Pattern[str], str]] = [
    (
        "private_key",
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?"
            r"-----END [A-Z0-9 ]*PRIVATE KEY-----",
            re.S,
        ),
        "[REDACTED:private_key]",
    ),
    (
        "aws_access_key",
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        "[REDACTED:aws_access_key]",
    ),
    (
        "github_token",
        re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"),
        "[REDACTED:github_token]",
    ),
    (
        "slack_token",
        re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
        "[REDACTED:slack_token]",
    ),
    (
        "jwt",
        re.compile(
            r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"
        ),
        "[REDACTED:jwt]",
    ),
    (
        "bearer_token",
        re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{16,}"),
        "Bearer [REDACTED:token]",
    ),
    (
        "credential_assignment",
        re.compile(
            r"(?im)^(\s*(?:password|passwd|pwd|secret|api[_-]?key|"
            r"access[_-]?token|auth[_-]?token|token)\s*[:=]\s*)\S+.*$"
        ),
        r"\1[REDACTED:credential]",
    ),
]

PII_PATTERNS: list[tuple[str, re.Pattern[str], str]] = [
    (
        "email",
        re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
        "[REDACTED:email]",
    ),
    (
        "cn_mobile",
        re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"),
        "[REDACTED:phone]",
    ),
    (
        "cn_id_card",
        re.compile(r"(?<!\d)\d{17}[\dXx](?!\d)"),
        "[REDACTED:id_number]",
    ),
]

MODES = ("none", "secrets", "pii", "all")
CUSTOM_PATTERNS_ENV = "ATD_REDACTION_PATTERNS"


def load_patterns(path: Path) -> list[tuple[str, re.Pattern[str], str]]:
    """从 YAML/JSON 加载自定义脱敏模式。

    支持列表或 ``{"patterns": [...]}``；每项需要 ``name`` 和 ``pattern``，可选 ``replacement`` 与 ``flags``。"""
    path = Path(path)
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise ValueError(f"脱敏模式文件无效 {path}：{exc}") from exc
    items = data.get("patterns") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise ValueError(
            f"脱敏模式文件无效 {path}：应为 patterns 列表"
        )

    patterns: list[tuple[str, re.Pattern[str], str]] = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"{path}：pattern[{index}] 不是对象")
        name = item.get("name")
        pattern = item.get("pattern")
        if not name or not pattern:
            raise ValueError(
                f"{path}：pattern[{index}] 需要 name 和 pattern"
            )
        flags = 0
        for flag in item.get("flags", []) or []:
            normalized = str(flag).upper()
            if normalized == "IGNORECASE":
                flags |= re.IGNORECASE
            elif normalized == "MULTILINE":
                flags |= re.MULTILINE
            elif normalized == "DOTALL":
                flags |= re.DOTALL
            else:
                raise ValueError(
                    f"{path}：pattern[{index}] 使用了未知 flag {flag!r}"
                )
        try:
            compiled = re.compile(str(pattern), flags)
        except re.error as exc:
            raise ValueError(
                f"{path}：模式 {name!r} 无效：{exc}"
            ) from exc
        replacement = str(
            item.get("replacement", f"[REDACTED:{name}]")
        )
        patterns.append((str(name), compiled, replacement))
    return patterns


def patterns_from_env() -> list[tuple[str, re.Pattern[str], str]]:
    configured = os.environ.get(CUSTOM_PATTERNS_ENV, "").strip()
    return load_patterns(Path(configured)) if configured else []


def _patterns_for(mode: str) -> list[tuple[str, re.Pattern[str], str]]:
    if mode == "none":
        return []
    if mode == "secrets":
        return SECRET_PATTERNS
    if mode == "pii":
        return PII_PATTERNS
    if mode == "all":
        return SECRET_PATTERNS + PII_PATTERNS
    raise ValueError(f"未知的脱敏模式：{mode!r}")


def redact_text(
    text: str,
    mode: str = "secrets",
    extra_patterns: list[tuple[str, re.Pattern[str], str]] | None = None,
) -> tuple[str, list[dict]]:
    """返回脱敏后的文本和确定性的发现计数。"""
    findings: dict[str, int] = {}
    redacted = text
    for name, pattern, replacement in _patterns_for(mode) + list(
        extra_patterns or []
    ):
        redacted, count = pattern.subn(replacement, redacted)
        if count:
            findings[name] = findings.get(name, 0) + count
    return redacted, [
        {"pattern": name, "count": findings[name]}
        for name in sorted(findings)
    ]
