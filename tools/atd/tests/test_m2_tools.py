import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.doc_diff import build_document_diff_ir
from tools.atd.impact import build_impact_ir, propagate_impact
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
SCHEMAS = ROOT / "schemas"


class DocumentDiffIrTest(unittest.TestCase):
    def test_ir_is_deterministic_and_schema_valid(self):
        first = build_document_diff_ir(
            "# Rule\nminimum 100",
            "# Rule\nminimum 200",
            document_id="PRD-1",
            old_version="v1",
            new_version="v2",
        )
        second = build_document_diff_ir(
            "# Rule\nminimum 100",
            "# Rule\nminimum 200",
            document_id="PRD-1",
            old_version="v1",
            new_version="v2",
        )
        self.assertEqual(first, second)
        errors = validate_artifact(
            first, SCHEMAS / "document-diff-ir.schema.json", SCHEMAS
        )
        self.assertEqual(errors, [])
        self.assertTrue(first["changes"][0]["old_hash"].startswith("sha256:"))

    def test_identical_documents_have_no_changes(self):
        ir = build_document_diff_ir(
            "same", "same", document_id="PRD-1", old_version="v1", new_version="v2"
        )
        self.assertEqual(ir["changes"], [])
        errors = validate_artifact(
            ir, SCHEMAS / "document-diff-ir.schema.json", SCHEMAS
        )
        self.assertEqual(errors, [])


class ImpactIrTest(unittest.TestCase):
    def test_multi_change_impact_is_aggregated(self):
        traceability = {
            "edges": [
                {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
                {"from": "TP-2", "to": "BR-2", "relation": "VALIDATED_BY"},
            ]
        }
        assets = {
            "test_point_ir": {
                "test_points": [
                    {"id": "TP-1", "module": "order"},
                    {"id": "TP-2", "module": "payment"},
                ]
            }
        }
        change_ir = {
            "changes": [
                {"change_id": "CHG-1", "entity_id": "BR-1", "change_type": "MODIFY"},
                {"change_id": "CHG-2", "entity_id": "BR-2", "change_type": "MODIFY"},
            ]
        }
        result = propagate_impact(change_ir, traceability, assets)
        affected = {item["asset_id"] for item in result["affected_assets"]}
        self.assertEqual(affected, {"TP-1", "TP-2"})

    def test_impact_ir_is_schema_valid(self):
        ir = build_impact_ir(
            {
                "changes": [
                    {
                        "change_id": "CHG-1",
                        "entity_id": "BR-1",
                        "change_type": "MODIFY",
                    }
                ]
            },
            {
                "edges": [
                    {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"}
                ]
            },
            {"test_point_ir": {"test_points": [{"id": "TP-1", "module": "order"}]}},
        )
        errors = validate_artifact(ir, SCHEMAS / "impact-ir.schema.json", SCHEMAS)
        self.assertEqual(errors, [])
        self.assertEqual(ir["artifact_type"], "impact_ir")


class M2ToolCliTest(unittest.TestCase):
    def test_doc_diff_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "old.md"
            new = root / "new.md"
            out = root / "diff.json"
            old.write_text("# Rule\nminimum 100", encoding="utf-8")
            new.write_text("# Rule\nminimum 200", encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "doc-diff",
                    "--old",
                    str(old),
                    "--new",
                    str(new),
                    "--out",
                    str(out),
                    "--document-id",
                    "PRD-1",
                    "--old-version",
                    "v1",
                    "--new-version",
                    "v2",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["artifact_type"], "document_diff_ir")

    def test_impact_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps(
                    {"run_id": "R1", "project_id": "P1", "task_id": "R1"}
                ),
                encoding="utf-8",
            )
            (run / "artifacts" / "change-ir.json").write_text(
                json.dumps(
                    {
                        "changes": [
                            {
                                "change_id": "CHG-1",
                                "entity_id": "BR-1",
                                "change_type": "MODIFY",
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            (run / "artifacts" / "traceability.json").write_text(
                json.dumps(
                    {
                        "edges": [
                            {
                                "from": "TP-1",
                                "to": "BR-1",
                                "relation": "VALIDATED_BY",
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            (run / "artifacts" / "test-point-ir.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "test_point_ir",
                        "test_points": [{"id": "TP-1", "module": "order"}],
                    }
                ),
                encoding="utf-8",
            )
            out = run / "artifacts" / "impact-ir.json"
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "impact",
                    "--run-dir",
                    str(run),
                    "--change",
                    str(run / "artifacts" / "change-ir.json"),
                    "--out",
                    str(out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["artifact_type"], "impact_ir")
            self.assertEqual(data["affected_assets"][0]["asset_id"], "TP-1")


if __name__ == "__main__":
    unittest.main()
