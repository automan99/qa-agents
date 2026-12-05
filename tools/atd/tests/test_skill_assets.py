import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]


class SkillAssetsTest(unittest.TestCase):
    def test_new_skills_have_frontmatter(self):
        for name in (
            "coverage-obligation-derivation", "test-design-checklist",
            "omission-hunt", "test-case-quality-review",
        ):
            text = (ROOT / "skills" / name / "SKILL.md").read_text(encoding="utf-8")
            self.assertTrue(text.startswith("---"))
            self.assertIn(f"name: {name}", text)

    def test_registry_lists_new_skills(self):
        registry = yaml.safe_load(
            (ROOT / "skills" / "registry.yaml").read_text(encoding="utf-8")
        )
        ids = {skill["id"] for skill in registry["skills"]}
        for name in (
            "coverage-obligation-derivation", "test-design-checklist",
            "omission-hunt", "test-case-quality-review",
        ):
            self.assertIn(name, ids)

    def test_review_rubric_mentions_omission_hunt(self):
        text = (ROOT / "skills/review-rubric/SKILL.md").read_text(encoding="utf-8")
        self.assertIn("遗漏狩猎", text)


if __name__ == "__main__":
    unittest.main()
