import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class SmokeTest(unittest.TestCase):
    def test_fixture_and_versions_exist(self):
        self.assertTrue((ROOT / "conformance/fixtures/FX-001/prd.md").exists())
        invariants = json.loads(
            (ROOT / "conformance/expected/invariants.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertIn("required_artifacts", invariants)
        self.assertTrue((ROOT / "versions.lock").exists())


if __name__ == "__main__":
    unittest.main()
