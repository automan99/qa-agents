import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event
from tools.atd.card import build_run_card, load_console_info, render_run_card
from tools.atd.init_run import init_run
from tools.atd.run_state import record_gate, update_phase

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def write_module_files(run_dir: Path, total: int, finished: int) -> None:
    modules = {f"m{i}": {} for i in range(total)}
    progress = {
        f"m{i}": {"status": "passed" if i < finished else "pending"}
        for i in range(total)
    }
    (run_dir / "artifacts").mkdir(parents=True, exist_ok=True)
    (run_dir / "artifacts" / "module-plan.json").write_text(
        json.dumps({"modules": modules}), encoding="utf-8"
    )
    (run_dir / "artifacts" / "module-progress.json").write_text(
        json.dumps({"modules": progress}), encoding="utf-8"
    )


class CardTest(unittest.TestCase):
    def make_run(self, tmp: str) -> Path:
        root = Path(tmp)
        doc = root / "prd.md"
        doc.write_text("# PRD", encoding="utf-8")
        return init_run(root / ".atd", "P1", "RUN-1", [doc])

    def test_first_design_card_and_console_link(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            update_phase(run_dir, "A1", "passed")
            update_phase(run_dir, "A3", "passed")
            update_phase(run_dir, "A5", "running")
            record_gate(run_dir, "G1", "pass")
            record_gate(run_dir, "G2", "pass")
            write_module_files(run_dir, 8, 3)
            append_event(
                run_dir,
                {"event": "decision_required", "phase": "A5", "message": "confirm"},
            )
            console = run_dir.parents[3] / "console.json"
            console.write_text(
                json.dumps(
                    {
                        "port": 5174,
                        "token": "secret",
                        "pid": 1,
                        "started_at": "2026-12-05T00:00:00Z",
                    }
                ),
                encoding="utf-8",
            )

            info = load_console_info(run_dir)
            card = build_run_card(run_dir, info)
            self.assertEqual(card["run_id"], "RUN-1")
            self.assertEqual(card["phase"], "A5")
            self.assertEqual(card["modules_finished"], 3)
            self.assertEqual(card["modules_total"], 8)
            self.assertEqual(card["pending_decisions"], 1)
            self.assertEqual(card["gates"]["G1"], "pass")
            self.assertEqual(card["gates"]["G3"], "running")
            self.assertEqual(card["gates"]["G4"], "pending")
            self.assertEqual(
                card["console_url"],
                "http://127.0.0.1:5174/runs/P1/RUN-1?token=secret",
            )

            markdown = render_run_card(card)
            self.assertIn("**RUN-1 · A5** — 模块 3/8，待决策 1", markdown)
            self.assertIn(
                "G1 ✓ · G2 ✓ · G3 进行中 · G4 待定 · G5 待定",
                markdown,
            )
            self.assertIn("http://127.0.0.1:5174/runs/P1/RUN-1?token=secret", markdown)

    def test_change_run_gate_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-2", [doc], dag="change")
            update_phase(run_dir, "C2", "running")
            record_gate(run_dir, "C-G1", "pass")
            card = build_run_card(run_dir)
            self.assertEqual(card["gates"]["C-G1"], "pass")
            self.assertEqual(card["gates"]["C-G4"], "pending")
            markdown = render_run_card(card)
            self.assertIn("C-G1 ✓ · C-G4 待定", markdown)
            self.assertIn("控制台未启动", markdown)
            self.assertNotIn("G5", markdown)

    def test_console_info_missing_or_malformed(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            self.assertIsNone(load_console_info(run_dir))
            (run_dir.parents[3] / "console.json").write_text("{bad", encoding="utf-8")
            self.assertIsNone(load_console_info(run_dir))

    def test_cli_json_and_markdown(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            update_phase(run_dir, "A1", "passed")
            result = subprocess.run(
                [sys.executable, str(CLI), "run-card", "--run-dir", str(run_dir), "--json"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            card = json.loads(result.stdout)
            self.assertEqual(card["run_id"], "RUN-1")
            self.assertIn("console_url", card)

            markdown = subprocess.run(
                [sys.executable, str(CLI), "run-card", "--run-dir", str(run_dir)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(markdown.returncode, 0, markdown.stderr)
            self.assertIn("RUN-1", markdown.stdout)
            self.assertIn("控制台未启动", markdown.stdout)


if __name__ == "__main__":
    unittest.main()
