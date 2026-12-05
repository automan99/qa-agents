# 评估（Evaluation）

- `golden-dataset/manifest.yaml` 列出原始夹具和阈值。
- `golden-dataset/corpus.yaml` 在 `requirements/` 和 `changes/` 下列出 20 个贴近真实的样本（12 篇需求文档 + 8 对变更文档 = 28 篇文档）。每个样本都带确定性的 `expectations`（术语、数字、验收标准数量、变更章节/删除术语）。`run_golden.ts` 会把每个设计样本解析为 schema 合法的 Document IR，把每对变更解析为 schema 合法的 diff，并强制执行这些期望。
- `golden-dataset/reference/ORD-001/` 是完整参考运行，其产物通过 G1–G5 和默认阈值。`run_golden_eval.ts` 用于评估参考运行或按 `<runs-root>/<sample-id>/artifacts/` 布局的模型运行。
- `run_eval.ts` 为运行目录写出 `final/eval-report.json`。
- 同样的评估也可以通过 `tools/atd/cli.ts eval` 执行。
- `model-fixtures/` 包含合成的录制模型响应，以及一次实时 Claude CLI 冒烟响应（`live/`）；`run_model_contract.ts` 会把它们作为草稿产物校验。只有实时冒烟 manifest 的 `live_model_verified` 为 true，其验证范围是 JSON 交接结构。
- `dsh-live-verification.md` 记录了 DSH `0.2.2-rc.5` 的组合与真实 `apply()` 验证（当前 registry 为 85 个工具、67 个技能、2 个 hook、7 个工作流工具；apply 记录早于 `atd_console`）。`dsh_apply_smoke.mjs` 是可复用的 apply 检查。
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

- `golden-dataset/reference/AUTO-001/` 是一次完整、确定性的自动化运行：两个用例（一个 P1、一个 P2）、一个关键字 `KW-order-checkout-create`、mock 执行（`mock-pytest`）与已封存基线。它不依赖 Python，也不包含绝对路径或密钥。
- `automation-thresholds.json` 按 run 名给出覆盖率与 flake 阈值；`AUTO-001` 要求 `designed`、`automated`、`verified` 均为 1.0，`max_flaky` 为 0。
- `run_automation_golden.ts` 校验每个产物的 schema 与 run manifest 中的文件哈希，运行 E-G1..E-G5 门禁模块（E-G3 显式传入 `allowMock: true`），再对照阈值检查覆盖率和 flake，最后输出 JSON 报告并以 0/1 退出。
- `conformance/automation_invariants.ts` 提供 `runAutomationInvariants(runDir)`，只读地检查代码清单、执行/评审哈希绑定、发布目标文件、封存基线、高风险覆盖、计划关键字与门禁文件。变异测试复制参考 run 后逐项破坏，断言对应不变量失败。

```bash
node --import tsx evaluation/run_automation_golden.ts \
  --run-dir evaluation/golden-dataset/reference/AUTO-001
```
