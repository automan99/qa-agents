# 评估（Evaluation）

- `golden-dataset/manifest.yaml` 列出原始夹具和阈值。
- `golden-dataset/corpus.yaml` 在 `requirements/` 和 `changes/` 下列出 20 个贴近真实的样本（12 篇需求文档 + 8 对变更文档 = 28 篇文档）。每个样本都带确定性的 `expectations`（术语、数字、验收标准数量、变更章节/删除术语）。`run_golden.ts` 会把每个设计样本解析为 schema 合法的 Document IR，把每对变更解析为 schema 合法的 diff，并强制执行这些期望。
- `golden-dataset/reference/ORD-001/` 是完整参考运行，其产物通过 G1–G5 和默认阈值。`run_golden_eval.ts` 用于评估参考运行或按 `<runs-root>/<sample-id>/artifacts/` 布局的模型运行。
- `run_eval.ts` 为运行目录写出 `final/eval-report.json`。
- 同样的评估也可以通过 `tools/atd/cli.ts eval` 执行。
- `model-fixtures/` 包含合成的录制模型响应，以及一次实时 Claude CLI 冒烟响应（`live/`）；`run_model_contract.ts` 会把它们作为草稿产物校验。只有实时冒烟 manifest 的 `live_model_verified` 为 true，其验证范围是 JSON 交接结构。
- `dsh-live-verification.md` 记录了 DSH `0.2.2-rc.5` 的组合与真实 `apply()` 验证（当前 registry 为 85 个工具、67 个技能、2 个 hook、8 个工作流工具；apply 记录早于 `atd_console`）。`dsh_apply_smoke.mjs` 是可复用的 apply 检查。
- `thresholds.json` 是默认的设计质量阈值集合。

```bash
node --import tsx evaluation/run_golden.ts
node --import tsx evaluation/run_golden_eval.ts \
  --runs-root evaluation/golden-dataset/reference --sample ORD-001
node --import tsx evaluation/run_model_contract.ts
```

示例：

```bash
node --import tsx tools/atd/cli.ts eval \
  --run-dir .atd/projects/order-center/runs/RUN-1 \
  --thresholds evaluation/thresholds.json
```

阈值键：

- `required_artifacts`：必须存在的产物类型。
- `requirement_coverage_min`、`test_point_coverage_min`、
  `business_rule_coverage_min`、`acceptance_criteria_coverage_min`。
- `duplicate_rate_max`、`unsupported_assumption_rate_max`。
- `traceability_completeness_min`。

夹具：

- `FX-001` —— 订单最低金额，故意留下 VIP 歧义；在歧义被确认之前，G1 预期会失败。
- `FX-002` —— 干净的取消流程，包含权限和状态迁移。

## 自动化黄金参考（AUTO-001）

- `golden-dataset/reference/AUTO-001/` 是一次完整、确定性的自动化运行：两个用例（一个 P1、一个 P2）、一个关键字 `KW-order-checkout-create`、mock 执行（`mock-pytest`）与已封存基线。静态校验不依赖 Python，也不包含绝对路径或密钥。
- `automation-thresholds.json` 按 run 名给出覆盖率与 flake 阈值；`AUTO-001` 要求 `designed`、`automated`、`verified` 均为 1.0，`max_flaky` 为 0。
- `run_automation_golden.ts` 校验每个产物的 schema 与 run manifest 中的文件哈希，运行 E-G1..E-G5 门禁模块（E-G3 显式传入 `allowMock: true`），再对照阈值检查覆盖率和 flake，最后输出 JSON 报告并以 0/1 退出。
- `conformance/automation_invariants.ts` 提供 `runAutomationInvariants(runDir)`，只读地检查代码清单、执行/评审哈希绑定、发布目标文件、封存基线、高风险覆盖、计划关键字与门禁文件。变异测试复制参考 run 后逐项破坏，断言对应不变量失败。

### 真实执行与可运行性

参考代码现在可以直接交给 pytest：

- 两个测试文件都显式 `from conftest import case`；
- `workspace/code/pytest.ini` 与 `target/pytest.ini` 设置 `pythonpath = . ..`、`testpaths = tests`，使 `conftest` 与 `keywords.*` 都可导入。关键字模块位于 `workspace/keywords`（`code_root` 的兄弟目录），真实执行时会被一并复制到临时根，保证 `..` 上的 `keywords` 可解析。
- 静态模式（不带 `--execute`）不启动 Python，输出保持确定性。

```bash
# 静态校验
node --import tsx evaluation/run_automation_golden.ts \
  --run-dir evaluation/golden-dataset/reference/AUTO-001

# 真实 pytest（临时副本执行，__pycache__/.pytest_cache 不写回参考目录）
ATD_PYTEST_PYTHON=/path/to/python \
  node --import tsx evaluation/run_automation_golden.ts --execute \
  --run-dir evaluation/golden-dataset/reference/AUTO-001
```

`--python <path>` 覆盖解释器；未传入时使用 `ATD_PYTEST_PYTHON`，再回退到 `python3`。

### 哈希重算

参考内部的所有绑定哈希由 `regenerate_automation_reference.ts` 维护：

```bash
node --import tsx evaluation/regenerate_automation_reference.ts --write   # 重写参考
node --import tsx evaluation/regenerate_automation_reference.ts --check   # 校验漂移，漂移时退出 1
```

重算口径：

- `code-manifest.json`：每个 artifact 的 `content_hash = sha256File(workspace/code/<path>)`；清单自身用 `sealArtifact`（`tools/atd/lifecycle.ts`）。
- `execution-report-ir.json`：最新 run 的 `code_manifest_hash` 取清单 `content_hash`；报告自身用 `sealArtifact`。
- `automation-review-report.json`：`input_manifest_hash = sha256Text(canonicalJson({code_manifest_hash, execution_report_hash, plan_hash}))`；报告自身用 `sealArtifact`。
- `publish-record-ir.json`：逐文件重算 `source_hash`/`target_hash`，新增 `pytest.ini`，再按 `automation_publish.ts` 的 `stripTimestamps` 口径（移除 `content_hash`、`created_at` 与所有 `*_at`）计算 `content_hash`。
- `automation-baseline-ir.json`：更新 `code_manifest_hash`、`publish_record_hash`、`files[].target_hash`，再用 `automation_baseline.ts` 的 `baselineContentHash`（只覆盖 `baseline_dir/run_id/code_manifest_hash/publish_record_hash/target_root/files/sealed` 业务字段）计算 `content_hash`。
- `manifest.json`：按实际文件重算每个产物的 `sha256`。
- 门禁 E-G1..E-G5 保持 `status: "pass"`，不参与哈希。

两处与直觉不同的取舍（均由 schema 决定）：

- `publish-record-ir.schema.json` 的 `kind` 只允许 `test_code`/`keyword`，因此 `pytest.ini` 记为 `kind: "test_code"`（而非 `support`）。
- `code-manifest.schema.json` 把 artifact 的 `language` 限定为常量 `"python"`，因此 `pytest.ini` 的 `language` 取 `"python"`；如果 schema 将来允许 `text`，重算脚本应同步改为 `text`。
