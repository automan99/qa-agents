import json
import unittest
from pathlib import Path

from tools.atd.versions import load_versions

ROOT = Path(__file__).resolve().parents[3]


class DshSkeletonTest(unittest.TestCase):
    def test_dsh_capabilities_reflect_official_contract(self):
        caps = json.loads(
            (ROOT / "runtime/capabilities/dsh.json").read_text(encoding="utf-8")
        )
        statuses = {value["status"] for value in caps["capabilities"].values()}
        self.assertTrue(statuses.issubset({"native", "adapted", "emulated", "unverified"}))
        self.assertEqual(caps["capabilities"]["tool_provider"]["status"], "native")
        self.assertEqual(caps["capabilities"]["skill_registry"]["status"], "native")
        self.assertEqual(caps["adapter"]["bundle"], "dsh-atd-test-design")
        self.assertEqual(caps["adapter"]["version"], load_versions()["adapter_dsh"])
        self.assertIn("0.2.2-rc.5", caps["host_version"])

    def test_open_questions_present(self):
        text = (ROOT / "packaging/dsh/OPEN-QUESTIONS.md").read_text(encoding="utf-8")
        self.assertIn("Cordis", text)
        self.assertIn("Workflow", text)


if __name__ == "__main__":
    unittest.main()
