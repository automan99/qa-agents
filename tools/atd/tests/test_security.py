import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.atd.hook_guard import evaluate_tool_input
from tools.atd.redaction import load_patterns, redact_text
from tools.atd.security import check_path

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def run_cli(*args: str, env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
        env=env,
    )


class AllowlistTest(unittest.TestCase):
    def test_path_inside_allowed_root_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": tmp}, clear=False
            ):
                self.assertEqual(check_path(Path(tmp) / "run", "run_dir"), [])

    def test_path_outside_allowed_root_is_rejected(self):
        with tempfile.TemporaryDirectory() as allowed, tempfile.TemporaryDirectory() as other:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": allowed}, clear=False
            ):
                errors = check_path(Path(other) / "run", "run_dir")
                self.assertTrue(errors)
                self.assertIn("不在允许的根目录内", errors[0])

    def test_relative_traversal_is_rejected(self):
        with tempfile.TemporaryDirectory() as allowed:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": allowed}, clear=False
            ):
                errors = check_path(Path(allowed) / ".." / "escape", "run_dir")
                self.assertTrue(errors)

    def test_security_check_cli(self):
        with tempfile.TemporaryDirectory() as allowed, tempfile.TemporaryDirectory() as other:
            env = {**os.environ, "ATD_ALLOWED_ROOTS": allowed}
            inside = run_cli(
                "security-check", "--path", str(Path(allowed) / "x"), env=env
            )
            outside = run_cli(
                "security-check", "--path", str(Path(other) / "x"), env=env
            )
            self.assertEqual(inside.returncode, 0, inside.stderr)
            self.assertEqual(json.loads(inside.stdout)["allowed"], True)
            self.assertNotEqual(outside.returncode, 0)
            self.assertEqual(json.loads(outside.stdout)["allowed"], False)

    def test_cli_rejects_run_dir_outside_allowlist(self):
        with tempfile.TemporaryDirectory() as allowed, tempfile.TemporaryDirectory() as other:
            run = Path(other) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}), encoding="utf-8"
            )
            env = {**os.environ, "ATD_ALLOWED_ROOTS": allowed}
            result = run_cli("plan", "--run-dir", str(run), env=env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("不在允许的根目录内", result.stderr)

    def test_strict_mode_without_allowlist_denies_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}), encoding="utf-8"
            )
            env = {**os.environ, "ATD_SECURITY_STRICT": "1"}
            env.pop("ATD_ALLOWED_ROOTS", None)
            result = run_cli("plan", "--run-dir", str(run), env=env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("ATD_ALLOWED_ROOTS", result.stderr)


class RedactionTest(unittest.TestCase):
    def test_secret_is_redacted_and_counted(self):
        text = "aws_key=AKIA1234567890ABCDEF\npassword: hunter2"
        redacted, findings = redact_text(text, "secrets")
        self.assertNotIn("AKIA1234567890ABCDEF", redacted)
        self.assertNotIn("hunter2", redacted)
        self.assertIn("[REDACTED:", redacted)
        self.assertTrue(findings)

    def test_none_mode_is_noop(self):
        text = "password: hunter2"
        redacted, findings = redact_text(text, "none")
        self.assertEqual(redacted, text)
        self.assertEqual(findings, [])

    def test_pii_requires_pii_mode(self):
        text = "contact alice@example.com"
        secrets_only, _ = redact_text(text, "secrets")
        self.assertIn("alice@example.com", secrets_only)
        pii, findings = redact_text(text, "pii")
        self.assertNotIn("alice@example.com", pii)
        self.assertTrue(any(item["pattern"] == "email" for item in findings))

    def test_redact_cli_writes_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "doc.md"
            output = Path(tmp) / "redacted.md"
            source.write_text("token: abcdefghijklmnop", encoding="utf-8")
            result = run_cli(
                "redact",
                "--doc",
                str(source),
                "--out",
                str(output),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn("abcdefghijklmnop", output.read_text(encoding="utf-8"))

    def test_parse_docs_redacts_sensitive_values_by_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}), encoding="utf-8"
            )
            doc = root / "prd.md"
            doc.write_text("# Config\npassword: hunter2\n", encoding="utf-8")
            result = run_cli(
                "parse-docs",
                "--run-dir",
                str(run),
                "--doc",
                str(doc),
                "--document-id",
                "DOC-1",
                "--version",
                "v1",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(
                (run / "artifacts" / "document-ir.json").read_text(encoding="utf-8")
            )
            content = "\n".join(section["content"] for section in data["sections"])
            self.assertNotIn("hunter2", content)
            self.assertTrue(data["redactions"])

    def test_custom_patterns_redact(self):
        with tempfile.TemporaryDirectory() as tmp:
            patterns_path = Path(tmp) / "patterns.yaml"
            patterns_path.write_text(
                "patterns:\n"
                "  - name: employee_id\n"
                "    pattern: 'EMP-[0-9]{6}'\n",
                encoding="utf-8",
            )
            patterns = load_patterns(patterns_path)
            redacted, findings = redact_text(
                "employee EMP-123456", "secrets", patterns
            )
            self.assertNotIn("EMP-123456", redacted)
            self.assertTrue(
                any(item["pattern"] == "employee_id" for item in findings)
            )

    def test_invalid_pattern_file_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            patterns_path = Path(tmp) / "patterns.yaml"
            patterns_path.write_text(
                "patterns:\n  - name: broken\n    pattern: '('\n",
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                load_patterns(patterns_path)

    def test_parse_docs_custom_pattern_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}), encoding="utf-8"
            )
            doc = root / "prd.md"
            doc.write_text("# Staff\nemployee EMP-123456\n", encoding="utf-8")
            patterns = root / "patterns.yaml"
            patterns.write_text(
                "patterns:\n"
                "  - name: employee_id\n"
                "    pattern: 'EMP-[0-9]{6}'\n",
                encoding="utf-8",
            )
            result = run_cli(
                "parse-docs",
                "--run-dir",
                str(run),
                "--doc",
                str(doc),
                "--document-id",
                "DOC-1",
                "--version",
                "v1",
                "--redaction-patterns",
                str(patterns),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(
                (run / "artifacts" / "document-ir.json").read_text(encoding="utf-8")
            )
            self.assertNotIn(
                "EMP-123456", json.dumps(data, ensure_ascii=False)
            )

    def test_parse_docs_blocks_on_redactions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}), encoding="utf-8"
            )
            doc = root / "prd.md"
            doc.write_text("# Config\npassword: hunter2\n", encoding="utf-8")
            result = run_cli(
                "parse-docs",
                "--run-dir",
                str(run),
                "--doc",
                str(doc),
                "--document-id",
                "DOC-1",
                "--version",
                "v1",
                "--block-on-redactions",
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("redact", (result.stdout + result.stderr).lower())
            self.assertFalse(
                (run / "artifacts" / "document-ir.json").exists()
            )

    def test_redact_cli_blocks_on_findings(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "doc.md"
            output = root / "redacted.md"
            source.write_text("password: hunter2", encoding="utf-8")
            result = run_cli(
                "redact",
                "--doc",
                str(source),
                "--out",
                str(output),
                "--block-on-redactions",
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(output.exists())


class HookGuardTest(unittest.TestCase):
    def test_bash_run_dir_outside_allowlist_is_denied(self):
        with tempfile.TemporaryDirectory() as allowed, tempfile.TemporaryDirectory() as other:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": allowed}, clear=False
            ):
                result = evaluate_tool_input(
                    "Bash",
                    {
                        "command": (
                            "python3 tools/atd/cli.py plan --run-dir "
                            f"{Path(other) / 'run'}"
                        )
                    },
                )
                self.assertEqual(result["decision"], "deny")
                self.assertTrue(result["reason"])

    def test_bash_run_dir_inside_allowlist_is_allowed(self):
        with tempfile.TemporaryDirectory() as allowed:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": allowed}, clear=False
            ):
                result = evaluate_tool_input(
                    "Bash",
                    {
                        "command": (
                            "python3 tools/atd/cli.py plan --run-dir "
                            f"{Path(allowed) / 'run'}"
                        )
                    },
                )
                self.assertEqual(result["decision"], "allow")

    def test_ordinary_project_read_is_allowed(self):
        with tempfile.TemporaryDirectory() as allowed:
            with mock.patch.dict(
                os.environ, {"ATD_ALLOWED_ROOTS": allowed}, clear=False
            ):
                result = evaluate_tool_input(
                    "Read", {"file_path": str(ROOT / "README.md")}
                )
                self.assertEqual(result["decision"], "allow")

    def test_strict_mode_without_allowlist_denies_hook_paths(self):
        with mock.patch.dict(
            os.environ,
            {"ATD_SECURITY_STRICT": "1"},
            clear=False,
        ):
            os.environ.pop("ATD_ALLOWED_ROOTS", None)
            result = evaluate_tool_input(
                "Bash",
                {"command": "atd plan --run-dir /tmp/elsewhere/run"},
            )
            self.assertEqual(result["decision"], "deny")
            self.assertIn("ATD_ALLOWED_ROOTS", result["reason"])

    def test_hook_cli_emits_claude_deny_json(self):
        with tempfile.TemporaryDirectory() as allowed, tempfile.TemporaryDirectory() as other:
            env = {**os.environ, "ATD_ALLOWED_ROOTS": allowed}
            payload = json.dumps(
                {
                    "tool_name": "Bash",
                    "tool_input": {
                        "command": f"atd plan --run-dir {Path(other) / 'run'}"
                    },
                }
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "tools" / "atd" / "hook_guard.py"),
                    "--host",
                    "claude-code",
                ],
                input=payload,
                capture_output=True,
                text=True,
                env=env,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(result.stdout)
            decision = data["hookSpecificOutput"]["permissionDecision"]
            self.assertEqual(decision, "deny")


if __name__ == "__main__":
    unittest.main()
