import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.versions import load_versions

ROOT = Path(__file__).resolve().parents[3]


def build_bundle(out: Path) -> None:
    subprocess.run(
        [
            sys.executable,
            str(ROOT / "build.py"),
            "--target",
            "dsh",
            "--out",
            str(out),
        ],
        check=True,
        capture_output=True,
        text=True,
    )


class DshBundleTest(unittest.TestCase):
    def test_bundle_manifest_and_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            package = json.loads(
                (bundle / "package.json").read_text(encoding="utf-8")
            )
            self.assertEqual(package["dsh"]["bundle"]["patch"], "./cordis.patch.yml")
            self.assertEqual(
                package["version"], load_versions()["adapter_dsh"]
            )
            self.assertIn("0.2.2-rc.5", package["engines"]["dsh"])
            self.assertIn("24.9.0", package["engines"]["node"])
            patch = yaml.safe_load(
                (bundle / "cordis.patch.yml").read_text(encoding="utf-8")
            )
            inserted = patch[0]["insert"]
            self.assertEqual(inserted[0]["id"], "atd-test-design")
            self.assertEqual(inserted[0]["name"], "dsh-atd-test-design")
            self.assertEqual(inserted[1]["id"], "atd-workflows")

            for relative in (
                "index.js",
                "workflow-tool.js",
                "lib/tools.js",
                "lib/cli.js",
                "lib/skills.js",
                "lib/workflow.js",
                "lib/hooks.js",
                "lib/capabilities.js",
                "requirements.txt",
                "methods/catalog.json",
                "skills/atd-pipeline/SKILL.md",
                "methods/functional/boundary-value/METHOD.md",
                "tools/atd/cli.py",
                "runtime/prompts/requirement-analyzer.md",
                "workflows/design.workflow.js",
                "workflows/change.workflow.js",
                "workflows/first-design.candidate.yaml",
                "workflows/change.candidate.yaml",
            ):
                self.assertTrue((bundle / relative).exists(), relative)
            workflow_tool = (bundle / "workflow-tool.js").read_text(
                encoding="utf-8"
            )
            self.assertIn("atd_run_design_workflow", workflow_tool)
            self.assertIn("atd_run_change_workflow", workflow_tool)

    def test_javascript_syntax(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            for relative in (
                "index.js",
                "workflow-tool.js",
                "lib/tools.js",
                "lib/cli.js",
                "lib/skills.js",
                "lib/workflow.js",
                "lib/hooks.js",
                "lib/capabilities.js",
            ):
                result = subprocess.run(
                    ["node", "--check", str(bundle / relative)],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(
                    result.returncode, 0, f"{relative}: {result.stderr}"
                )
            workflow = (bundle / "workflows" / "design.workflow.js").read_text(
                encoding="utf-8"
            )
            self.assertIn("phase('A1 需求分析')", workflow)
            self.assertIn("return { status: 'completed'", workflow)
            self.assertIn("atd_update_phase --phase A1 --status running", workflow)
            self.assertIn("atd_update_phase --phase A6 --status running", workflow)
            self.assertIn("atd_update_module --phase A6", workflow)
            change_workflow = (
                bundle / "workflows" / "change.workflow.js"
            ).read_text(encoding="utf-8")
            self.assertIn("phase('C1 文档差异')", change_workflow)
            self.assertIn("atd_update_phase --phase C5 --status running", change_workflow)
            self.assertIn("atd_update_phase --phase C1 --status passed", change_workflow)
            self.assertIn("atd_update_phase --phase C3 --status passed", change_workflow)
            self.assertIn("atd_update_phase --phase C4 --status passed", change_workflow)
            self.assertIn("atd_update_module --phase C5", change_workflow)
            parser = (
                "const fs=require('node:fs');"
                "const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;"
                "for (const file of process.argv.slice(1)) {"
                "new AsyncFunction('args','agent','parallel','phase','log',"
                "fs.readFileSync(file,'utf8'));}"
                "console.log('workflow-ok')"
            )
            result = subprocess.run(
                [
                    "node",
                    "-e",
                    parser,
                    str(bundle / "workflows" / "design.workflow.js"),
                    str(bundle / "workflows" / "change.workflow.js"),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("workflow-ok", result.stdout)

    def test_tool_specs_are_importable(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            script = (
                "import('./lib/tools.js').then(m => {"
                "const spec=m.TOOL_SPECS.find(t=>t.name==='atd_update_phase');"
                "const args=spec.buildArgs({run_dir:'r',phase:'A1',status:'running',"
                "agent:'requirement-analyzer'});"
                "console.log(JSON.stringify({names:m.TOOL_SPECS.map(t=>t.name),args}))"
                "})"
            )
            result = subprocess.run(
                ["node", "-e", script],
                cwd=bundle,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            names = payload["names"]
            self.assertIn("--agent", payload["args"])
            self.assertIn("requirement-analyzer", payload["args"])
            self.assertGreaterEqual(len(names), 15)
            self.assertIn("atd_init_run", names)
            self.assertIn("atd_check_gate", names)
            self.assertIn("atd_change_plan", names)
            self.assertIn("atd_change_set_from_run", names)
            self.assertIn("atd_derive_obligations", names)
            self.assertIn("atd_check_coverage", names)
            self.assertIn("atd_review_obligations", names)
            self.assertIn("atd_sanitize_review_input", names)
            self.assertIn("atd_emit_event", names)
            self.assertIn("atd_update_module", names)
            self.assertIn("atd_run_status", names)
            self.assertIn("atd_run_card", names)

    def test_skill_registration_covers_all_methods(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            catalog = json.loads(
                (bundle / "methods" / "catalog.json").read_text(encoding="utf-8")
            )
            script = (
                "import('./lib/skills.js').then(m => {"
                "const skills=[];"
                "m.registerSkills({skills:{register:(s)=>skills.push(s)}});"
                "console.log(JSON.stringify(skills))"
                "})"
            )
            result = subprocess.run(
                ["node", "-e", script],
                cwd=bundle,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            skills = {
                skill["name"]: skill for skill in json.loads(result.stdout)
            }
            for method in catalog["methods"]:
                self.assertIn(method["id"], skills)
            # 非 functional 分组也必须从 METHOD.md 读取，而不是 catalog 兜底文案。
            self.assertIn("## 指导", skills["pairwise"]["content"])
            self.assertIn("## 何时使用", skills["boundary-value"]["content"])

    def test_hooks_guard_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            allowed = Path(tmp) / "allowed"
            allowed.mkdir()
            script = (
                "import('./lib/hooks.js').then(m => {"
                "const roots=[process.env.ALLOWED];"
                "const inside=m.evaluateToolInput('Bash',"
                "{command:'atd plan --run-dir '+process.env.ALLOWED+'/run'},roots);"
                "const outside=m.evaluateToolInput('Bash',"
                "{command:'atd plan --run-dir /tmp/atd-elsewhere/run'},roots);"
                "console.log(JSON.stringify({inside,outside}))"
                "})"
            )
            result = subprocess.run(
                ["node", "-e", script],
                cwd=bundle,
                capture_output=True,
                text=True,
                env={**os.environ, "ALLOWED": str(allowed)},
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            decisions = json.loads(result.stdout)
            self.assertEqual(decisions["inside"]["decision"], "allow")
            self.assertEqual(decisions["outside"]["decision"], "deny")

    def test_missing_required_capabilities_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            build_bundle(out)
            bundle = out / "dsh"
            script = (
                "import('./lib/capabilities.js').then(m => {"
                "const missing=m.missingCapabilities({});"
                "let threw=false;"
                "try { m.assertCapabilities({}); } catch (e) { threw=true }"
                "const ok=m.assertCapabilities({tools:{register(){}},"
                "skills:{register(){}}});"
                "console.log(JSON.stringify({missing,threw,ok}))"
                "})"
            )
            result = subprocess.run(
                ["node", "-e", script],
                cwd=bundle,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            self.assertEqual(payload["missing"], ["tools", "skills"])
            self.assertTrue(payload["threw"])
            self.assertTrue(payload["ok"])

    def test_apply_smoke_script_parses(self):
        result = subprocess.run(
            ["node", "--check", str(ROOT / "evaluation" / "dsh_apply_smoke.mjs")],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
