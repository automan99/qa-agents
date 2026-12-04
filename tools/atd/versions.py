"""读取锁定的版本矩阵。"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load_versions(root: Path | None = None) -> dict[str, str]:
    path = Path(root) if root else ROOT
    if path.is_dir():
        path = path / "versions.lock"
    if not path.exists():
        return {}
    versions: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator:
            versions[key.strip()] = value.strip().strip('"').strip("'")
    return versions
