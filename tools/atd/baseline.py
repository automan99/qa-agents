"""不可变基线的发布与比较。"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from .common import load_json, sha256_file, utc_now, write_json_atomic
from .lifecycle import seal_artifact

ANCILLARY = {
    "module-groups.json",
    "module-plan.json",
    "assembly-narrative.json",
}


def publish_baseline(
    run_dir: Path,
    baseline_dir: Path,
    required_gate: str | None = None,
) -> Path:
    run_dir = Path(run_dir)
    baseline_dir = Path(baseline_dir)
    if baseline_dir.exists():
        raise FileExistsError(f"基线已存在：{baseline_dir}")

    if required_gate:
        gate_path = run_dir / "gates" / f"{required_gate}.json"
        if not gate_path.exists():
            raise ValueError(f"缺少必需的门禁结果：{required_gate}")
        gate = load_json(gate_path)
        if gate.get("status") != "pass":
            raise ValueError(
                f"必需的门禁 {required_gate} 结果为 {gate.get('status')!r}，不是 'pass'"
            )

    baseline_dir.mkdir(parents=True)

    artifacts_source = run_dir / "artifacts"
    if artifacts_source.exists():
        artifacts_target = baseline_dir / "artifacts"
        artifacts_target.mkdir()
        for path in sorted(artifacts_source.glob("*.json")):
            if path.name in ANCILLARY:
                continue
            try:
                data = load_json(path)
            except (OSError, ValueError):
                continue
            if data.get("artifact_type"):
                data["status"] = "published"
                seal_artifact(data)
                write_json_atomic(artifacts_target / path.name, data)
            elif path.name == "traceability.json":
                shutil.copy2(path, artifacts_target / path.name)

    final_source = run_dir / "final"
    if final_source.exists():
        shutil.copytree(final_source, baseline_dir / "final")

    files: list[dict] = []
    for path in sorted(baseline_dir.rglob("*")):
        if not path.is_file() or path.name == "manifest.json":
            continue
        relative = path.relative_to(baseline_dir).as_posix()
        files.append({"path": relative, "sha256": sha256_file(path)})

    write_json_atomic(
        baseline_dir / "manifest.json",
        {
            "baseline_id": baseline_dir.name,
            "source_run": str(run_dir),
            "created_at": utc_now(),
            "files": files,
        },
    )
    return baseline_dir


def _relative_hashes(root: Path) -> dict[str, str]:
    root = Path(root)
    hashes: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.name == "manifest.json":
            continue
        hashes[path.relative_to(root).as_posix()] = sha256_file(path)
    return hashes


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _cases(root: Path) -> dict[str, dict]:
    path = Path(root) / "artifacts" / "test-case-ir.json"
    if not path.exists():
        return {}
    data = load_json(path)
    return {
        case["case_id"]: case
        for case in data.get("test_cases", []) or []
        if isinstance(case, dict) and case.get("case_id")
    }


def compare_baseline_cases(old: Path, new: Path) -> dict:
    old_cases = _cases(old)
    new_cases = _cases(new)

    unchanged: list[str] = []
    modified: list[str] = []
    for case_id in sorted(set(old_cases) & set(new_cases)):
        if _canonical(old_cases[case_id]) == _canonical(new_cases[case_id]):
            unchanged.append(case_id)
        else:
            modified.append(case_id)

    return {
        "unchanged": unchanged,
        "modified": modified,
        "added": sorted(set(new_cases) - set(old_cases)),
        "removed": sorted(set(old_cases) - set(new_cases)),
    }


def compare_baselines(old: Path, new: Path) -> dict:
    old_hashes = _relative_hashes(old)
    new_hashes = _relative_hashes(new)

    unchanged: list[str] = []
    modified: list[str] = []
    for path in sorted(set(old_hashes) & set(new_hashes)):
        if old_hashes[path] == new_hashes[path]:
            unchanged.append(path)
        else:
            modified.append(path)

    return {
        "unchanged": unchanged,
        "modified": modified,
        "added": sorted(set(new_hashes) - set(old_hashes)),
        "removed": sorted(set(old_hashes) - set(new_hashes)),
        "cases": compare_baseline_cases(old, new),
    }
