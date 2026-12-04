#!/usr/bin/env python3
"""Run the deterministic golden-dataset checks over the requirement corpus.

Every design sample must parse into a schema-valid Document IR; every change
pair must produce a schema-valid document diff with the declared minimum number
of changes. Model-produced artifacts are validated separately with
``tools/atd/cli.py validate-model-output``.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import yaml

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.doc_diff import build_document_diff_ir, diff_documents
from tools.atd.documents import build_document_ir, extract_text
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = ROOT / "schemas"
CREATED_AT = "2026-12-04T00:00:00Z"


def _check_design(entry: dict, base: Path) -> tuple[str, dict, list[str]]:
    sample_id = entry["id"]
    path = base / entry["path"]
    errors: list[str] = []
    if not path.is_file():
        return sample_id, {"status": "fail"}, [f"{sample_id}: missing {path}"]
    text, data_format, warnings = extract_text(path)
    if not text.strip():
        errors.append(f"{sample_id}: no extractable text ({data_format})")
    artifact = build_document_ir(
        path, sample_id, "v1", created_at=CREATED_AT
    )
    errors.extend(
        f"{sample_id}: {error}"
        for error in validate_artifact(
            artifact, SCHEMAS / "document-ir.schema.json", SCHEMAS
        )
    )
    expectations = entry.get("expectations") or {}
    min_sections = int(
        expectations.get("min_sections", entry.get("min_sections", 1))
    )
    if len(artifact["sections"]) < min_sections:
        errors.append(
            f"{sample_id}: {len(artifact['sections'])} sections < "
            f"{min_sections}"
        )
    lowered = text.lower()
    for term in expectations.get("required_terms", []) or []:
        if str(term).lower() not in lowered:
            errors.append(f"{sample_id}: missing expected term {term!r}")
    for number in expectations.get("required_numbers", []) or []:
        if str(number) not in text:
            errors.append(f"{sample_id}: missing expected number {number!r}")
    acceptance = sum(
        1
        for line in text.splitlines()
        if re.match(r"^\s*\d+\.", line)
    )
    min_acceptance = int(
        expectations.get("min_acceptance_criteria", 0)
    )
    if acceptance < min_acceptance:
        errors.append(
            f"{sample_id}: {acceptance} acceptance criteria < "
            f"{min_acceptance}"
        )
    return (
        sample_id,
        {
            "status": "pass" if not errors else "fail",
            "format": artifact["format"],
            "sections": len(artifact["sections"]),
            "acceptance_criteria": acceptance,
            "warnings": warnings,
        },
        errors,
    )


def _check_change(entry: dict, base: Path) -> tuple[str, dict, list[str]]:
    sample_id = entry["id"]
    old_path = base / entry["old_path"]
    new_path = base / entry["new_path"]
    errors: list[str] = []
    for path in (old_path, new_path):
        if not path.is_file():
            errors.append(f"{sample_id}: missing {path}")
    if errors:
        return sample_id, {"status": "fail"}, errors

    old_text, _, _ = extract_text(old_path)
    new_text, _, _ = extract_text(new_path)
    if old_text == new_text:
        errors.append(f"{sample_id}: change pair has identical text")
    expectations = entry.get("expectations") or {}
    old_lower = old_text.lower()
    new_lower = new_text.lower()
    for term in expectations.get("new_terms", []) or []:
        if str(term).lower() not in new_lower:
            errors.append(
                f"{sample_id}: new document missing expected term {term!r}"
            )
    for term in expectations.get("removed_terms", []) or []:
        if str(term).lower() not in old_lower:
            errors.append(
                f"{sample_id}: old document missing removed term {term!r}"
            )
        if str(term).lower() in new_lower:
            errors.append(
                f"{sample_id}: removed term {term!r} still present"
            )
    diff = diff_documents(old_text, new_text)
    for section in expectations.get("changed_sections", []) or []:
        if not any(
            str(section).lower() in str(change.get("section", "")).lower()
            for change in diff["changes"]
        ):
            errors.append(
                f"{sample_id}: no change in expected section {section!r}"
            )
    artifact = build_document_diff_ir(
        old_text,
        new_text,
        document_id=sample_id,
        old_version="v1",
        new_version="v2",
        created_at=CREATED_AT,
    )
    errors.extend(
        f"{sample_id}: {error}"
        for error in validate_artifact(
            artifact, SCHEMAS / "document-diff-ir.schema.json", SCHEMAS
        )
    )
    min_changes = int(
        expectations.get("min_changes", entry.get("min_changes", 1))
    )
    if len(diff["changes"]) < min_changes:
        errors.append(
            f"{sample_id}: {len(diff['changes'])} changes < {min_changes}"
        )
    return (
        sample_id,
        {
            "status": "pass" if not errors else "fail",
            "changes": len(diff["changes"]),
        },
        errors,
    )


def run_corpus(corpus_path: Path) -> dict:
    corpus_path = Path(corpus_path)
    corpus = yaml.safe_load(corpus_path.read_text(encoding="utf-8"))
    base = corpus_path.parent
    samples = corpus.get("samples", []) or []
    details: dict[str, dict] = {}
    errors: list[str] = []
    counts = {"design": 0, "change": 0}
    documents = 0

    for entry in samples:
        kind = entry.get("kind")
        if kind == "design":
            counts["design"] += 1
            documents += 1
            sample_id, detail, sample_errors = _check_design(entry, base)
        elif kind == "change":
            counts["change"] += 1
            documents += 2
            sample_id, detail, sample_errors = _check_change(entry, base)
        else:
            errors.append(f"{entry.get('id', '<unknown>')}: unknown kind {kind!r}")
            continue
        details[sample_id] = detail
        errors.extend(sample_errors)

    return {
        "status": "pass" if not errors else "fail",
        "corpus": str(corpus_path),
        "samples": len(samples),
        "documents": documents,
        "design_samples": counts["design"],
        "change_samples": counts["change"],
        "details": details,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="运行 ATD 黄金语料")
    parser.add_argument(
        "--corpus",
        default=str(ROOT / "evaluation" / "golden-dataset" / "corpus.yaml"),
    )
    parser.add_argument("--out")
    args = parser.parse_args(argv)

    report = run_corpus(Path(args.corpus))
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
