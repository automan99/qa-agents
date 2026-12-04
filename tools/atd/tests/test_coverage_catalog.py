import unittest
from pathlib import Path

from tools.atd.coverage import load_catalog, load_catalog_dict

ROOT = Path(__file__).resolve().parents[3]


class CoverageCatalogTest(unittest.TestCase):
    def test_repo_catalog_loads_initial_families(self):
        catalog = load_catalog(ROOT / "coverage" / "catalog.yaml")
        self.assertEqual(catalog["catalog_version"], "1.0.0")
        self.assertEqual(
            {family["id"] for family in catalog["families"]},
            {"requirement", "functional", "boundary", "exception"},
        )

    def test_duplicate_dimension_id_is_rejected(self):
        path = ROOT / "coverage" / "catalog.yaml"
        catalog = load_catalog(path)
        catalog["families"][0]["dimensions"].append(
            dict(catalog["families"][0]["dimensions"][0])
        )
        with self.assertRaises(ValueError):
            load_catalog_dict(catalog)

    def test_unknown_predicate_is_rejected(self):
        path = ROOT / "coverage" / "catalog.yaml"
        catalog = load_catalog(path)
        catalog["families"][0]["dimensions"][0]["applies_when"] = "no_such_predicate"
        with self.assertRaises(ValueError):
            load_catalog_dict(catalog)
