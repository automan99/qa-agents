"""加载并选择本地经验资产，但不复制历史用例。"""
from __future__ import annotations

from pathlib import Path

import yaml

ALLOWED_REUSE_POLICIES = {"pattern_only", "heuristic_only", "reference_only"}


def load_experience(root: Path) -> list[dict]:
    root = Path(root)
    if not root.exists():
        return []
    experiences: list[dict] = []
    for path in sorted(root.rglob("*.yaml")):
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError):
            continue
        if isinstance(data, dict) and data.get("id"):
            experiences.append(data)
    return experiences


def _requirement_text(requirements: list[dict]) -> str:
    parts: list[str] = []
    for requirement in requirements:
        if not isinstance(requirement, dict):
            continue
        parts.append(str(requirement.get("title", "")))
        parts.append(str(requirement.get("description", "")))
        for criterion in requirement.get("acceptance_criteria", []) or []:
            parts.append(str(criterion))
    return " ".join(parts).lower()


def select_experience(
    requirements: list[dict],
    experiences: list[dict],
) -> list[dict]:
    text = _requirement_text(requirements)
    selected: list[dict] = []
    for experience in experiences:
        if not isinstance(experience, dict):
            continue
        if experience.get("status", "active") != "active":
            continue
        if experience.get("reuse_policy") not in ALLOWED_REUSE_POLICIES:
            continue
        terms = [
            str(term).strip().lower()
            for term in experience.get("applicability", []) or []
            if str(term).strip()
        ]
        matched = [term for term in terms if term in text]
        if not matched:
            continue
        item = dict(experience)
        item["matched_terms"] = matched
        item.pop("test_cases", None)
        selected.append(item)
    return selected
