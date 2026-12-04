# ATD 双宿主插件 M0 实施计划

> **致代理执行者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans，按任务逐项实施本计划。使用复选框（`- [ ]`）跟踪进度。

**目标：** 搭建唯一核心，包含确定性工具平面、一个可运行的 Claude Code 阶段（需求分析），以及 DSH/Cordis 适配器的契约骨架。

**架构：** 核心 schema、技能、规则、profile 和 DAG 只存在一份。Python 工具平面负责所有状态记录。`build.py` 生成可安装的 `dist/claude-code/` 插件；在验证 DSH 插件细节之前，`dist/dsh/` 只是契约骨架。

**技术栈：** Python 3.11+（标准库、`jsonschema`、`PyYAML`）、Markdown/JSON/YAML 资产、unittest。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- Python 3.11+；工具只使用标准库以及 `jsonschema`、`PyYAML`。
- 工具和代理不得访问网络。
- `core/` 和核心资产不得引用宿主 API。
- 只有工具可以分配 ID、构建可追溯性、计算覆盖率并决定门禁。
- 代理只写 `draft` 产物；工具负责状态迁移。
- 除非人类伙伴要求，否则不做 git 提交。
- DSH 包必须采用默认拒绝（fail closed）策略：在针对真实 DSH 版本验证插件契约之前，它不可安装。

## 评审重点

- 畸形或部分 LLM JSON：schema 校验必须返回可操作的字段路径，而不是崩溃。
- 引用未知 ID 的产物：可追溯性报告孤儿项，而不是抛异常。
- 缺少来源引用：G1 必须硬性阻塞。
- 重复产物 ID：校验/门禁必须捕获。
- 宿主打包与核心源不一致：生成的包必须来自核心源；构建测试会断言输出。
- DSH 规范缺失：适配器骨架必须声明未验证能力，绝不能伪造可安装 manifest。

---

### 任务 1：Schema 校验基础

**文件：**
- 新建：`schemas/artifact-envelope.schema.json`
- 新建：`schemas/requirement-ir.schema.json`
- 新建：`tools/atd/__init__.py`
- 新建：`tools/atd/common.py`
- 新建：`tools/atd/validate.py`
- 测试：`tools/atd/tests/test_validate.py`

**接口：**
- 产生：`load_json(path: Path) -> dict`、`write_json_atomic(path: Path, data: dict) -> None`、`sha256_file(path: Path) -> str`
- 产生：`validate_artifact(data: dict, schema_path: Path, schemas_dir: Path) -> list[str]`

- [ ] **步骤 1：编写失败测试**

```python
# tools/atd/tests/test_validate.py
import json, tempfile, unittest
from pathlib import Path
from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"

class ValidateTest(unittest.TestCase):
    def test_valid_requirement_ir_passes(self):
        data = {
            "artifact_id": "REQ-IR-001",
            "artifact_type": "requirement_ir",
            "schema_version": "1.0",
            "project_id": "P1",
            "task_id": "T1",
            "source_refs": [{"document": "PRD-001@v1#1.1"}],
            "created_by": "requirement-analyzer",
            "created_at": "2026-12-04T10:00:00Z",
            "version": 1,
            "content_hash": "sha256:" + "0" * 64,
            "status": "draft",
            "quality_status": "pending",
            "lineage": [],
            "supersedes": None,
            "requirements": [{
                "id": "REQ-001",
                "title": "Minimum order amount",
                "description": "Orders below 200 are rejected.",
                "type": "functional",
                "priority": "P0",
                "acceptance_criteria": ["199.99 rejected", "200 accepted"],
                "source_refs": [{"document": "PRD-001@v1#1.1"}],
                "trust_level": "explicit_requirement",
                "confidence": 1.0,
                "status": "active"
            }]
        }
        self.assertEqual(validate_artifact(data, SCHEMAS / "requirement-ir.schema.json", SCHEMAS), [])

    def test_missing_source_refs_fails(self):
        data = {"artifact_id": "R", "artifact_type": "requirement_ir", "requirements": []}
        errors = validate_artifact(data, SCHEMAS / "requirement-ir.schema.json", SCHEMAS)
        self.assertTrue(any("source_refs" in e for e in errors))
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_validate -v`
预期：因 `ModuleNotFoundError` 或缺少 schema 而失败。

- [ ] **步骤 3：实现 schema 和校验器**

实现 `artifact-envelope.schema.json`，包含必需的外层字段，并让产物 schema 通过 `$ref` 引用它。在 `validate.py` 中，先加载并深度合并本地文件 `$ref` 的内容，再调用 `jsonschema.Draft202012Validator`。把错误返回为 `"<json-path>: <message>"` 字符串。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_validate -v`
预期：通过。

---

### 任务 2：运行初始化

**文件：**
- 新建：`tools/atd/init_run.py`
- 测试：`tools/atd/tests/test_init_run.py`

**接口：**
- 产生：`init_run(root: Path, project_id: str, run_id: str | None, docs: list[Path]) -> Path`
- 运行目录包含 `run.json`、`inputs/manifest.json`、`artifacts/`、`gates/`、`logs/`、`final/`。

- [ ] **步骤 1：编写失败测试**

```python
import tempfile, unittest
from pathlib import Path
from tools.atd.init_run import init_run

class InitRunTest(unittest.TestCase):
    def test_creates_manifest_with_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD\nminimum 200", encoding="utf-8")
            run = init_run(root / ".atd", "P1", "RUN-1", [doc])
            self.assertTrue((run / "run.json").exists())
            manifest = (run / "inputs" / "manifest.json").read_text(encoding="utf-8")
            self.assertIn("prd.md", manifest)
            self.assertIn("sha256", manifest)
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_init_run -v`
预期：因导入错误而失败。

- [ ] **步骤 3：实现 `init_run`**

省略时生成运行 ID（`RUN-YYYYMMDD-HHMMSS`）。写出运行 manifest，包含 `run_id`、`project_id`、`dag: first-design`、`state: running`、阶段 A1–A8 均为 `pending`、`inputs`、`tool_contract_version`、`schema_version`、`created_at`。原子写出输入哈希。拒绝覆盖已存在的运行目录。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_init_run -v`
预期：通过。

---

### 任务 3：可追溯性构建器

**文件：**
- 新建：`tools/atd/traceability.py`
- 测试：`tools/atd/tests/test_traceability.py`

**接口：**
- 产生：`build_traceability(artifacts: dict[str, dict]) -> dict`
- 输出：`nodes`、`edges`（`DERIVED_FROM`、`COVERED_BY`、`VALIDATED_BY`、`SUPERSEDES`、`CONFLICTS_WITH`、`REQUIRES_REVIEW`）、`coverage`（需求/测试点）、`orphans`（目标缺失的用例/测试点）、`uncovered_requirements`、`uncovered_test_points`。

- [ ] **步骤 1：编写失败测试**

```python
import unittest
from tools.atd.traceability import build_traceability

class TraceabilityTest(unittest.TestCase):
    def test_coverage_and_orphans(self):
        artifacts = {
            "requirement_ir": {"requirements": [{"id": "REQ-1"}]},
            "business_rule_ir": {"rules": [{"id": "BR-1", "requirement_ids": ["REQ-1"]}]},
            "test_point_ir": {"test_points": [{"id": "TP-1", "requirement_ids": ["REQ-1"], "rule_ids": ["BR-1"]}]},
            "test_case_ir": {"test_cases": [{"case_id": "TC-1", "test_point_ids": ["TP-1"], "requirement_ids": ["REQ-1"]},
                                             {"case_id": "TC-2", "test_point_ids": ["TP-404"], "requirement_ids": ["REQ-1"]}]},
        }
        result = build_traceability(artifacts)
        self.assertEqual(result["coverage"]["requirements"]["covered"], 1)
        self.assertIn("TC-2", result["orphans"]["test_cases"])
        self.assertEqual(result["uncovered_requirements"], [])
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_traceability -v`
预期：因导入错误而失败。

- [ ] **步骤 3：实现 `build_traceability`**

为所有 ID 建立索引，只为可解析的引用添加边，把未解析引用收集为孤儿项，并计算覆盖率。遇到缺失引用绝不抛异常。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_traceability -v`
预期：通过。

---

### 任务 4：门禁检查器

**文件：**
- 新建：`tools/atd/gate.py`
- 测试：`tools/atd/tests/test_gate.py`

**接口：**
- 产生：`check_gate(gate: str, artifacts: dict[str, dict]) -> dict`
- 返回 `{"gate": "G1", "status": "pass"|"fail", "blockers": [...], "warnings": [...]}`。

- [ ] **步骤 1：编写失败测试**

```python
import unittest
from tools.atd.gate import check_gate

class GateTest(unittest.TestCase):
    def test_g1_blocks_missing_source_refs(self):
        artifacts = {"requirement_ir": {"requirements": [{"id": "REQ-1", "source_refs": []}]}}
        result = check_gate("G1", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("source_refs" in b for b in result["blockers"]))

    def test_g4_blocks_case_without_expected_results(self):
        artifacts = {
            "requirement_ir": {"requirements": [{"id": "REQ-1"}]},
            "test_point_ir": {"test_points": [{"id": "TP-1", "requirement_ids": ["REQ-1"]}]},
            "test_case_ir": {"test_cases": [{"case_id": "TC-1", "test_point_ids": ["TP-1"],
                                             "requirement_ids": ["REQ-1"], "expected_results": []}]},
        }
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_gate -v`
预期：因导入错误而失败。

- [ ] **步骤 3：实现 G1、G4、G5 门禁**

G1：每条需求都有非空 `source_refs`；未解决的高严重级歧义/冲突会阻塞。G4：用例 ID 唯一、预期结果非空、来源引用存在、引用的测试点存在、P0 需求被覆盖。G5：可追溯性已构建、没有未覆盖的 P0 需求、没有孤儿用例。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_gate -v`
预期：通过。

---

### 任务 5：CLI、渲染器与工具契约

**文件：**
- 新建：`tools/atd/render.py`
- 新建：`tools/atd/cli.py`
- 新建：`tools/atd/tool_contract.json`
- 测试：`tools/atd/tests/test_cli.py`

**接口：**
- CLI 子命令：`init-run`、`validate`、`build-traceability`、`check-gate`、`render-doc`、`selftest`。
- `tool_contract.json` 列出工具名、版本、argv 形式、输入、输出。

- [ ] **步骤 1：编写失败测试**

```python
import subprocess, sys, tempfile, unittest
from pathlib import Path

CLI = Path(__file__).resolve().parents[3] / "tools" / "atd" / "cli.py"

class CliTest(unittest.TestCase):
    def test_cli_help(self):
        out = subprocess.run([sys.executable, str(CLI), "--help"], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0)
        self.assertIn("build-traceability", out.stdout)
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_cli -v`
预期：失败（文件缺失）。

- [ ] **步骤 3：实现 CLI**

使用 `argparse`。`validate --run-dir` 校验 `run.json` 中列出的每个产物；`build-traceability --run-dir` 写出 `artifacts/traceability.json`；`check-gate --gate G1 --run-dir` 写出 `gates/G1.json` 并在失败时以 1 退出；`render-doc --run-dir` 写出 `final/acceptance-test-design.md`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_cli -v`
预期：通过。

---

### 任务 6：核心 schema 与内容资产

**文件：**
- 新建：`schemas/business-rule-ir.schema.json`、`schemas/test-point-ir.schema.json`、`schemas/test-case-ir.schema.json`、`schemas/review-report.schema.json`、`schemas/requirement-quality-report.schema.json`、`schemas/conflict-ir.schema.json`、`schemas/run-manifest.schema.json`、`schemas/agent-profile.schema.json`、`schemas/traceability.schema.json`
- 新建：`runtime/profiles/requirement-analyzer.agent.yaml`
- 新建：`runtime/prompts/requirement-analyzer.md`
- 新建：`skills/registry.yaml`、`skills/requirement-analysis/SKILL.md`
- 新建：`rules/global/QA-TRACE-001.yaml`
- 新建：`orchestration/dag/first-design.yaml`
- 新建：`runtime/capabilities/claude-code.json`、`runtime/capabilities/dsh.json`
- 测试：`tools/atd/tests/test_content_assets.py`

**接口：**
- Profile schema 对应架构文档 §7.4：`agent.id`、`role`、`runtime`、`skills`、`rules`、`context`、`output`、`limits`。
- DAG 定义 A1–A8，包含依赖、一个并行组 `modules`、门禁，以及 `max_rounds: 2` 的修复循环。

- [ ] **步骤 1：编写失败测试**

```python
import json, unittest
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parents[3]

class ContentAssetsTest(unittest.TestCase):
    def test_profile_has_required_fields(self):
        data = yaml.safe_load((ROOT / "runtime/profiles/requirement-analyzer.agent.yaml").read_text())
        for key in ("agent", "skills", "rules", "context", "output", "limits"):
            self.assertIn(key, data)

    def test_dag_has_phases_and_loop(self):
        dag = yaml.safe_load((ROOT / "orchestration/dag/first-design.yaml").read_text())
        self.assertEqual([n["id"] for n in dag["nodes"]][0], "A1")
        self.assertEqual(dag["repair_loop"]["max_rounds"], 2)

    def test_capability_registries_are_valid_json(self):
        for name in ("claude-code", "dsh"):
            json.loads((ROOT / f"runtime/capabilities/{name}.json").read_text())
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_content_assets -v`
预期：失败（文件缺失）。

- [ ] **步骤 3：创建资产**

保持 schema 扁平。每个产物 schema 都通过 `$ref` 引入外层字段定义。Profile 和 DAG 是 YAML。Claude Code 能力使用 `native|adapted|emulated|unverified`；DSH 能力在插件契约确定前为 `unverified`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_content_assets -v`
预期：通过。

---

### 任务 7：Claude Code 适配器构建

**文件：**
- 新建：`build.py`
- 新建：`packaging/claude-code/commands/design.md`
- 新建：`packaging/claude-code/README.md`
- 测试：`tools/atd/tests/test_build.py`

**接口：**
- 产生：`build_claude_code(repo_root: Path, dist_dir: Path) -> None`
- 输出：`dist/claude-code/.claude-plugin/plugin.json`、`commands/design.md`、`agents/requirement-analyzer.md`、`skills/`、`rules/`、`schemas/`、`tools/`、`orchestration/`。

- [ ] **步骤 1：编写失败测试**

```python
import json, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

class BuildTest(unittest.TestCase):
    def test_build_generates_claude_code_plugin(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run([sys.executable, str(ROOT / "build.py"), "--target", "claude-code", "--out", str(out)], check=True)
            plugin = out / "claude-code" / ".claude-plugin" / "plugin.json"
            self.assertTrue(plugin.exists())
            manifest = json.loads(plugin.read_text())
            self.assertEqual(manifest["name"], "atd-test-design")
            self.assertTrue((out / "claude-code" / "agents" / "requirement-analyzer.md").exists())
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_build -v`
预期：失败（build.py 缺失）。

- [ ] **步骤 3：实现构建器和 M0 命令**

`design` 命令初始化运行，启动 `requirement-analyzer`，然后运行 `validate` 和 `check-gate G1`。工具路径使用 `${CLAUDE_PLUGIN_ROOT}`。从 profile 加 prompt 渲染代理 Markdown。复制核心资产；绝不手工编辑 `dist/`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_build -v`
预期：通过。

---

### 任务 8：DSH 适配器骨架

**文件：**
- 新建：`runtime/adapters/dsh/README.md`
- 新建：`packaging/dsh/README.md`
- 新建：`packaging/dsh/OPEN-QUESTIONS.md`
- 测试：`tools/atd/tests/test_dsh_skeleton.py`

**接口：**
- 骨架记录：Cordis 插件入口（待定）、preset、技能提供方、工具提供方/MCP、宿主 hook、生成的工作流、代理 preset。
- 能力注册表使用 `unverified`，且不得声称可安装。

- [ ] **步骤 1：编写失败测试**

```python
import json, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

class DshSkeletonTest(unittest.TestCase):
    def test_dsh_capabilities_are_unverified(self):
        caps = json.loads((ROOT / "runtime/capabilities/dsh.json").read_text())
        values = {v["status"] for v in caps["capabilities"].values()}
        self.assertEqual(values, {"unverified"})

    def test_open_questions_present(self):
        text = (ROOT / "packaging/dsh/OPEN-QUESTIONS.md").read_text()
        self.assertIn("Cordis", text)
        self.assertIn("Workflow", text)
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_dsh_skeleton -v`
预期：失败（文件缺失）。

- [ ] **步骤 3：创建骨架**

记录已验证的契约边界、必需的 DSH 事实以及映射表。不要臆造 manifest 格式。

- [ ] **步骤 4：运行测试，确认通过**

运行：`python3 -m unittest tools.atd.tests.test_dsh_skeleton -v`
预期：通过。

---

### 任务 9：一致性夹具、版本和最终冒烟

**文件：**
- 新建：`conformance/fixtures/FX-001/prd.md`
- 新建：`conformance/expected/invariants.json`
- 新建：`conformance/run_conformance.py`
- 新建：`README.md`
- 新建：`versions.lock`
- 测试：`tools/atd/tests/test_smoke.py`

**接口：**
- `run_conformance.py --run-dir PATH` 对照 `invariants.json` 检查 schema 合法性、可追溯性闭合以及 G1/G4 门禁结果。
- `versions.lock` 固定核心 schema 版本、工具契约版本、技能注册表版本、适配器版本和宿主版本（`claude-code: unverified-host`、`dsh: unverified-host`）。

- [ ] **步骤 1：编写失败测试**

```python
import json, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

class SmokeTest(unittest.TestCase):
    def test_fixture_and_versions_exist(self):
        self.assertTrue((ROOT / "conformance/fixtures/FX-001/prd.md").exists())
        invariants = json.loads((ROOT / "conformance/expected/invariants.json").read_text())
        self.assertIn("required_artifacts", invariants)
        self.assertTrue((ROOT / "versions.lock").exists())
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`python3 -m unittest tools.atd.tests.test_smoke -v`
预期：失败（文件缺失）。

- [ ] **步骤 3：创建夹具、不变量文件、版本锁和 README**

夹具包含一条明确的数值规则和一个歧义，用于检验 G1。不变量断言必需的产物类型、可追溯性闭合，以及 M0 阶段后的预期门禁结果。

- [ ] **步骤 4：运行完整测试套件并构建**

运行：`python3 -m unittest discover -s tools/atd/tests -v`
运行：`python3 build.py --target all --out dist`
预期：所有测试通过；`dist/claude-code` 和 `dist/dsh` 存在。
