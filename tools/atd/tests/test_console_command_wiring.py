import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class CommandWiringTest(unittest.TestCase):
    def test_design_command_instruments_phases_and_modules(self):
        text = (
            ROOT / "packaging/claude-code/commands/design.md"
        ).read_text(encoding="utf-8")
        self.assertIn("--status running", text)
        self.assertIn("--agent requirement-analyzer", text)
        self.assertIn("update-module", text)
        self.assertIn("--module", text)
        self.assertIn("emit-event", text)

    def test_change_command_instruments_phases_and_modules(self):
        text = (
            ROOT / "packaging/claude-code/commands/change.md"
        ).read_text(encoding="utf-8")
        self.assertIn("--status running", text)
        self.assertIn("--agent incremental-designer", text)
        self.assertIn("update-module", text)


if __name__ == "__main__":
    unittest.main()
