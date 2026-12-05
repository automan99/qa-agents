import json
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


@unittest.skipUnless(
    shutil.which("node") and shutil.which("npm"),
    "node and npm are required for the console packaging smoke",
)
class ConsolePackagingTest(unittest.TestCase):
    def test_built_console_serves_health_and_static(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "build.py"),
                    "--target",
                    "claude-code",
                    "--out",
                    str(out),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            root = Path(tmp) / ".atd"
            root.mkdir()
            proc = subprocess.Popen(
                [
                    "node",
                    str(out / "claude-code" / "console" / "main.js"),
                    "--root",
                    str(root),
                    "--port",
                    "0",
                    "--token",
                    "test-token",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            stdout_data = None
            try:
                info_path = root / "console.json"
                deadline = time.time() + 10
                while (
                    time.time() < deadline
                    and not info_path.exists()
                    and proc.poll() is None
                ):
                    time.sleep(0.1)
                if not info_path.exists():
                    stdout_data, stderr = proc.communicate(timeout=2)
                    self.fail(
                        "console.json was not written; "
                        f"stdout={stdout_data!r} stderr={stderr!r}"
                    )
                info = json.loads(info_path.read_text(encoding="utf-8"))
                self.assertEqual(info["token"], "test-token")
                self.assertGreater(info["port"], 0)
                self.assertEqual(
                    stat.S_IMODE(info_path.stat().st_mode),
                    0o600,
                )

                base = f"http://127.0.0.1:{info['port']}"
                with urllib.request.urlopen(f"{base}/api/health", timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(
                        json.loads(response.read())["status"], "ok"
                    )

                with urllib.request.urlopen(f"{base}/", timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertIn('<div id="root"', response.read().decode())

                with self.assertRaises(urllib.error.HTTPError) as raised:
                    urllib.request.urlopen(
                        urllib.request.Request(
                            f"{base}/api/nope",
                            headers={"x-atd-token": "test-token"},
                        ),
                        timeout=5,
                    )
                self.assertEqual(raised.exception.code, 404)
                self.assertEqual(
                    json.loads(raised.exception.read())["error"],
                    "not_found",
                )
                raised.exception.close()
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                if stdout_data is None:
                    stdout_data, _ = proc.communicate()
                for stream in (proc.stdout, proc.stderr):
                    if stream is not None:
                        stream.close()

            self.assertNotIn("test-token", stdout_data)
            self.assertFalse((root / "console.json").exists())


if __name__ == "__main__":
    unittest.main()
