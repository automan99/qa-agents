"""确定性文档差异与文本变更分类。"""
from __future__ import annotations

import difflib
import json
import re

from .common import sha256_text
from .lifecycle import seal_artifact

_WHITESPACE = re.compile(r"\s+")


def _normalize(text: str) -> str:
    return _WHITESPACE.sub(" ", text).strip()


def _blocks(text: str) -> list[str]:
    return [
        block.strip()
        for block in re.split(r"\n\s*\n", text)
        if block.strip()
    ]


def _section(block: str, index: int) -> str:
    first_line = block.splitlines()[0].strip()
    if first_line.startswith("#"):
        title = first_line.lstrip("#").strip()
        if title:
            return title
    return f"block-{index + 1}"


def classify_text_change(old: str, new: str) -> str:
    """对文本变化分类，但不解释业务语义。"""
    if old == new:
        return "NO_CHANGE"
    if _normalize(old) == _normalize(new):
        return "FORMAT_ONLY"
    return "TEXT_CHANGE"


def _change_for(old_block: str, new_block: str, index: int) -> dict:
    classification = classify_text_change(old_block, new_block)
    change_type = "FORMAT_ONLY" if classification == "FORMAT_ONLY" else "MODIFY"
    return {
        "section": _section(old_block, index),
        "change_type": change_type,
        "old": old_block,
        "new": new_block,
    }


def diff_documents(old_text: str, new_text: str) -> dict:
    """比较两份文档，并保持稳定的块对齐。

    这是确定性的文本差异，不做语义变更分析。"""
    old_blocks = _blocks(old_text)
    new_blocks = _blocks(new_text)
    changes: list[dict] = []

    matcher = difflib.SequenceMatcher(
        a=old_blocks, b=new_blocks, autojunk=False
    )
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if tag == "delete":
            for index in range(i1, i2):
                block = old_blocks[index]
                changes.append(
                    {
                        "section": _section(block, index),
                        "change_type": "DELETE",
                        "old": block,
                        "new": "",
                    }
                )
            continue
        if tag == "insert":
            for index in range(j1, j2):
                block = new_blocks[index]
                changes.append(
                    {
                        "section": _section(block, index),
                        "change_type": "ADD",
                        "old": "",
                        "new": block,
                    }
                )
            continue

        paired = min(i2 - i1, j2 - j1)
        for offset in range(paired):
            changes.append(
                _change_for(
                    old_blocks[i1 + offset],
                    new_blocks[j1 + offset],
                    i1 + offset,
                )
            )
        for index in range(i1 + paired, i2):
            block = old_blocks[index]
            changes.append(
                {
                    "section": _section(block, index),
                    "change_type": "DELETE",
                    "old": block,
                    "new": "",
                }
            )
        for index in range(j1 + paired, j2):
            block = new_blocks[index]
            changes.append(
                {
                    "section": _section(block, index),
                    "change_type": "ADD",
                    "old": "",
                    "new": block,
                }
            )

    return {
        "identical": old_text == new_text,
        "old_hash": sha256_text(old_text),
        "new_hash": sha256_text(new_text),
        "changes": changes,
    }


def build_document_diff_ir(
    old_text: str,
    new_text: str,
    document_id: str,
    old_version: str,
    new_version: str,
    project_id: str = "UNKNOWN",
    task_id: str = "UNKNOWN",
    created_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    diff = diff_documents(old_text, new_text)
    changes = []
    for index, change in enumerate(diff["changes"], start=1):
        changes.append(
            {
                "change_id": f"CHG-TXT-{index:03d}",
                "section": change["section"],
                "change_type": change["change_type"],
                "old_hash": sha256_text(change.get("old", "")),
                "new_hash": sha256_text(change.get("new", "")),
                "summary": change.get("summary", ""),
            }
        )

    return seal_artifact(
        {
            "artifact_id": f"DD-IR-{document_id}",
        "artifact_type": "document_diff_ir",
        "schema_version": "1.0",
        "project_id": project_id,
        "task_id": task_id,
        "source_refs": [
            {"document": f"{document_id}@{old_version}->{new_version}"}
        ],
        "created_by": "atd-tool-plane",
        "created_at": created_at,
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(changes, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "document_id": document_id,
        "old_version": old_version,
        "new_version": new_version,
        "changes": changes,
        }
    )
