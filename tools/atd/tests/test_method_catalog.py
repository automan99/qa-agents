"""方法目录源文件（METHOD.md frontmatter）与生成的 catalog.json 的一致性测试。"""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.method_catalog import (
    MethodCatalogError,
    build_catalog,
    render_catalog,
)

ROOT = Path(__file__).resolve().parents[3]
METHODS = ROOT / "methods"


def _frontmatter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    self_end = lines.index("---", 1)
    return yaml.safe_load("\n".join(lines[1:self_end]))


def _write_method(root: Path, group: str, method_id: str, fields: dict) -> None:
    directory = root / group / method_id
    directory.mkdir(parents=True)
    frontmatter = yaml.safe_dump(fields, allow_unicode=True, sort_keys=False)
    (directory / "METHOD.md").write_text(
        f"---\n{frontmatter}---\n\n# {fields.get('name', method_id)}\n",
        encoding="utf-8",
    )


class MethodCatalogSourceTest(unittest.TestCase):
    def test_generated_catalog_matches_committed_file(self):
        generated = build_catalog(METHODS)
        committed = json.loads(
            (METHODS / "catalog.json").read_text(encoding="utf-8")
        )
        self.assertEqual(generated, committed)

    def test_every_catalog_method_has_matching_source(self):
        catalog = json.loads(
            (METHODS / "catalog.json").read_text(encoding="utf-8")
        )
        for method in catalog["methods"]:
            path = METHODS / method["group"] / method["id"] / "METHOD.md"
            self.assertTrue(path.exists(), path)
            data = _frontmatter(path)
            self.assertEqual(data["id"], method["id"])
            self.assertEqual(data["group"], method["group"])
            self.assertEqual(data["name"], method["name"])

    def test_guide_files_are_not_emitted_as_methods(self):
        catalog = build_catalog(METHODS)
        ids = {method["id"] for method in catalog["methods"]}
        self.assertNotIn("exception", ids)
        self.assertTrue(
            (METHODS / "functional" / "exception" / "METHOD.md").exists()
        )

    def test_method_order_is_preserved(self):
        catalog = json.loads(
            (METHODS / "catalog.json").read_text(encoding="utf-8")
        )
        self.assertEqual(
            [method["id"] for method in build_catalog(METHODS)["methods"]],
            [method["id"] for method in catalog["methods"]],
        )

    def test_render_is_deterministic(self):
        catalog = build_catalog(METHODS)
        self.assertEqual(render_catalog(catalog), render_catalog(catalog))
        self.assertTrue(render_catalog(catalog).endswith("\n"))

    def test_missing_frontmatter_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "functional" / "no-frontmatter"
            directory.mkdir(parents=True)
            (directory / "METHOD.md").write_text("# 没有 frontmatter\n", encoding="utf-8")
            with self.assertRaises(MethodCatalogError):
                build_catalog(root)

    def test_missing_required_field_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_method(
                root,
                "functional",
                "example",
                {"id": "example", "group": "functional", "name": "示例"},
            )
            with self.assertRaises(MethodCatalogError):
                build_catalog(root)

    def test_duplicate_method_ids_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fields = {
                "id": "example",
                "group": "functional",
                "name": "示例",
                "description": "说明",
                "guidance": "指导",
                "status": "active",
            }
            _write_method(root, "functional", "example", fields)
            _write_method(root, "data", "example", {**fields, "group": "data"})
            with self.assertRaises(MethodCatalogError):
                build_catalog(root)

    def test_id_must_match_directory_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_method(
                root,
                "functional",
                "directory-name",
                {
                    "id": "different-id",
                    "group": "functional",
                    "name": "示例",
                    "description": "说明",
                    "guidance": "指导",
                    "status": "active",
                },
            )
            with self.assertRaises(MethodCatalogError):
                build_catalog(root)

    def test_group_must_match_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_method(
                root,
                "functional",
                "example",
                {
                    "id": "example",
                    "group": "data",
                    "name": "示例",
                    "description": "说明",
                    "guidance": "指导",
                    "status": "active",
                },
            )
            with self.assertRaises(MethodCatalogError):
                build_catalog(root)


if __name__ == "__main__":
    unittest.main()
