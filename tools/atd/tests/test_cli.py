import subprocess
import sys
import unittest
from pathlib import Path

CLI = Path(__file__).resolve().parents[3] / "tools" / "atd" / "cli.py"


class CliTest(unittest.TestCase):
    def test_cli_help(self):
        result = subprocess.run(
            [sys.executable, str(CLI), "--help"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0)
        self.assertIn("build-traceability", result.stdout)

    def test_cli_rejects_unknown_gate(self):
        result = subprocess.run(
            [
                sys.executable,
                str(CLI),
                "check-gate",
                "--gate",
                "G9",
                "--run-dir",
                ".",
            ],
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
