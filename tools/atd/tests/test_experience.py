import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.experience import load_experience, select_experience


def experience(
    experience_id: str,
    applicability: list[str],
    status: str = "active",
) -> dict:
    return {
        "id": experience_id,
        "type": "defect_pattern",
        "content": "Boundary changes cause stale cases.",
        "applicability": applicability,
        "source": "defect-history",
        "confidence": 0.8,
        "reuse_policy": "pattern_only",
        "status": status,
    }


class ExperienceTest(unittest.TestCase):
    def test_loads_yaml_assets_recursively(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "defect-patterns").mkdir()
            (root / "test-patterns").mkdir()
            (root / "defect-patterns" / "a.yaml").write_text(
                yaml.safe_dump(experience("EXP-1", ["amount"])), encoding="utf-8"
            )
            (root / "test-patterns" / "b.yaml").write_text(
                yaml.safe_dump(experience("EXP-2", ["payment"])), encoding="utf-8"
            )
            loaded = load_experience(root)
            self.assertEqual({item["id"] for item in loaded}, {"EXP-1", "EXP-2"})

    def test_selects_relevant_and_rejects_unrelated(self):
        requirements = [
            {
                "id": "REQ-1",
                "title": "Minimum order amount",
                "description": "Orders below 200 are rejected.",
            }
        ]
        experiences = [
            experience("EXP-AMOUNT", ["amount", "minimum", "boundary"]),
            experience("EXP-PAYMENT", ["payment", "timeout"]),
        ]
        selected = select_experience(requirements, experiences)
        self.assertEqual([item["id"] for item in selected], ["EXP-AMOUNT"])
        self.assertIn("matched_terms", selected[0])
        self.assertNotIn("test_cases", selected[0])

    def test_inactive_experience_is_not_selected(self):
        requirements = [{"id": "REQ-1", "title": "amount", "description": "amount"}]
        selected = select_experience(
            requirements, [experience("EXP-OLD", ["amount"], status="retired")]
        )
        self.assertEqual(selected, [])


if __name__ == "__main__":
    unittest.main()
