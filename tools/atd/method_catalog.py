"""从 ``methods/<group>/<id>/METHOD.md`` 生成机器可读的方法目录。

源文件使用 YAML frontmatter 保存机器字段，正文保存人类可读的方法说明：

    ---
    id: boundary-value
    name: 边界值分析（Boundary Value Analysis）
    group: functional
    description: ...
    guidance: ...
    signals: [boundary]
    requires_info: []
    status: active
    order: 2
    ---

    # 边界值分析

    ...

``catalog.json`` 是生成物，保持 JSON 契约供 CLI、console 与 DSH 宿主读取。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

DEFAULT_ROOT = Path(__file__).resolve().parents[2] / "methods"
METHOD_FILE = "METHOD.md"
MANIFEST_FILE = "manifest.yaml"
DEFAULT_VERSION = "2.0"
DEFAULT_ORDER = 10**9
REQUIRED_FIELDS = ("id", "name", "group", "description", "guidance")
METHOD_KINDS = {"method", "guide"}


class MethodCatalogError(ValueError):
    """方法源文件或目录不一致时抛出。"""


def _split_frontmatter(text: str, path: Path) -> tuple[dict, str]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise MethodCatalogError(f"{path}：缺少 YAML frontmatter")
    try:
        end = next(
            index for index in range(1, len(lines)) if lines[index].strip() == "---"
        )
    except StopIteration as exc:
        raise MethodCatalogError(f"{path}：frontmatter 未闭合") from exc
    try:
        data = yaml.safe_load("\n".join(lines[1:end]))
    except yaml.YAMLError as exc:
        raise MethodCatalogError(f"{path}：frontmatter 不是合法 YAML：{exc}") from exc
    if not isinstance(data, dict):
        raise MethodCatalogError(f"{path}：frontmatter 必须是 YAML 映射")
    return data, "\n".join(lines[end + 1 :]).strip("\n")


def _string_list(value: Any, field: str, path: Path) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or any(
        not isinstance(item, str) for item in value
    ):
        raise MethodCatalogError(f"{path}：{field} 必须是字符串数组")
    return list(value)


def _method_from_source(path: Path, group: str) -> dict | None:
    data, _ = _split_frontmatter(path.read_text(encoding="utf-8"), path)
    kind = data.get("kind", "method")
    if kind not in METHOD_KINDS:
        raise MethodCatalogError(f"{path}：kind 只能是 {sorted(METHOD_KINDS)}")
    if kind == "guide":
        return None

    missing = [field for field in REQUIRED_FIELDS if not data.get(field)]
    if missing:
        raise MethodCatalogError(f"{path}：缺少字段 {', '.join(missing)}")
    for field in REQUIRED_FIELDS:
        if not isinstance(data[field], str):
            raise MethodCatalogError(f"{path}：{field} 必须是字符串")
    if data["group"] != group:
        raise MethodCatalogError(
            f"{path}：group={data['group']!r} 与目录 {group!r} 不一致"
        )
    if data["id"] != path.parent.name:
        raise MethodCatalogError(
            f"{path}：id={data['id']!r} 与目录名 {path.parent.name!r} 不一致"
        )

    status = data.get("status", "active")
    if not isinstance(status, str) or not status:
        raise MethodCatalogError(f"{path}：status 必须是非空字符串")

    order = data.get("order", DEFAULT_ORDER)
    if isinstance(order, bool) or not isinstance(order, int):
        raise MethodCatalogError(f"{path}：order 必须是整数")

    return {
        "id": data["id"],
        "name": data["name"],
        "group": data["group"],
        "description": data["description"],
        "guidance": data["guidance"],
        "signals": _string_list(data.get("signals"), "signals", path),
        "requires_info": _string_list(
            data.get("requires_info"), "requires_info", path
        ),
        "status": status,
        "_order": order,
    }


def _manifest_version(root: Path) -> str:
    path = root / MANIFEST_FILE
    if not path.exists():
        return DEFAULT_VERSION
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as exc:
        raise MethodCatalogError(f"{path}：不是合法 YAML：{exc}") from exc
    version = data.get("catalog_version", DEFAULT_VERSION)
    if not isinstance(version, str) or not version:
        raise MethodCatalogError(f"{path}：catalog_version 必须是非空字符串")
    return version


def _method_sources(root: Path) -> list[dict]:
    methods: list[dict] = []
    seen: dict[str, Path] = {}
    group_dirs = sorted(
        entry
        for entry in root.iterdir()
        if entry.is_dir() and not entry.name.startswith(".")
    )
    for group_dir in group_dirs:
        for method_dir in sorted(
            entry for entry in group_dir.iterdir() if entry.is_dir()
        ):
            path = method_dir / METHOD_FILE
            if not path.exists():
                continue
            method = _method_from_source(path, group_dir.name)
            if method is None:
                continue
            method_id = method["id"]
            if method_id in seen:
                raise MethodCatalogError(
                    f"{path}：方法 ID {method_id!r} 重复"
                    f"（已定义于 {seen[method_id]}）"
                )
            seen[method_id] = path
            methods.append(method)
    methods.sort(key=lambda item: (item["_order"], item["id"]))
    for method in methods:
        del method["_order"]
    return methods


def build_catalog(root: Path | str = DEFAULT_ROOT) -> dict:
    """从 METHOD.md 源文件构建方法目录对象。"""
    base = Path(root)
    if not base.is_dir():
        raise MethodCatalogError(f"{base}：方法目录不存在")
    return {"version": _manifest_version(base), "methods": _method_sources(base)}


def render_catalog(catalog: dict) -> str:
    """渲染确定性的 catalog.json 文本。"""
    return json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"


def write_catalog(root: Path | str = DEFAULT_ROOT, out: Path | str | None = None) -> Path:
    base = Path(root)
    target = Path(out) if out is not None else base / "catalog.json"
    target.write_text(render_catalog(build_catalog(base)), encoding="utf-8")
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="从 methods/<group>/<id>/METHOD.md 生成 catalog.json"
    )
    parser.add_argument("--root", default=str(DEFAULT_ROOT), help="methods 目录")
    parser.add_argument("--out", default=None, help="输出文件，默认为 <root>/catalog.json")
    parser.add_argument(
        "--check",
        action="store_true",
        help="只校验 catalog.json 是否与源文件同步，不写文件",
    )
    args = parser.parse_args(argv)
    base = Path(args.root)
    target = Path(args.out) if args.out else base / "catalog.json"
    try:
        rendered = render_catalog(build_catalog(base))
    except MethodCatalogError as exc:
        print(exc, file=sys.stderr)
        return 1
    if args.check:
        current = target.read_text(encoding="utf-8") if target.exists() else ""
        if current != rendered:
            print(f"{target} 已过期，请运行：python3 -m tools.atd.method_catalog", file=sys.stderr)
            return 1
        return 0
    target.write_text(rendered, encoding="utf-8")
    print(f"已生成 {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
