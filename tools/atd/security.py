"""ATD 确定性工具平面的路径允许列表。

允许列表是可选的：未设置 ``ATD_ALLOWED_ROOTS`` 时，工具平面保持此前较宽松的行为；设置后（用 ``os.pathsep`` 分隔），运行目录、基线和工具输出路径必须落在某个配置根目录内。"""
from __future__ import annotations

import os
from pathlib import Path

ALLOWED_ROOTS_ENV = "ATD_ALLOWED_ROOTS"
STRICT_ENV = "ATD_SECURITY_STRICT"
PATH_ARGUMENTS = (
    "run_dir",
    "baseline_dir",
    "baseline",
    "root",
    "out",
    "artifact",
    "report",
)


def strict_mode() -> bool:
    return os.environ.get(STRICT_ENV, "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


def _strict_without_roots(purpose: str) -> str:
    return (
        f"{purpose} 被拒绝：已设置 {STRICT_ENV}，但 "
        f"{ALLOWED_ROOTS_ENV} 为空"
    )


def allowed_roots() -> list[Path]:
    raw = os.environ.get(ALLOWED_ROOTS_ENV, "")
    roots: list[Path] = []
    for item in raw.split(os.pathsep):
        item = item.strip()
        if item:
            roots.append(Path(item).expanduser().resolve())
    return roots


def is_within(root: Path, path: Path) -> bool:
    try:
        Path(path).resolve().relative_to(Path(root).resolve())
        return True
    except ValueError:
        return False


def check_path(path: Path | str, purpose: str = "path") -> list[str]:
    roots = allowed_roots()
    if not roots:
        if strict_mode():
            return [_strict_without_roots(purpose)]
        return []
    resolved = Path(path).expanduser().resolve()
    if any(is_within(root, resolved) for root in roots):
        return []
    return [
        f"{purpose} 不在允许的根目录内：{resolved}"
        f"（允许：{', '.join(str(root) for root in roots)}）"
    ]


def enforce_args(args: object) -> list[str]:
    """校验 argparse 命名空间中已知的路径参数。"""
    if not allowed_roots():
        return [_strict_without_roots("工具平面")] if strict_mode() else []
    errors: list[str] = []
    for name in PATH_ARGUMENTS:
        value = getattr(args, name, None)
        if not value:
            continue
        errors.extend(check_path(value, name))
    return errors
