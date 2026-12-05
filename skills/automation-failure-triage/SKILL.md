---
name: automation-failure-triage
description: 自动化失败归因：从 execution-report-ir 的证据判定 environment、case_defect、sut_bug、capability_missing、code_defect 或 other，按类别决定修复出口，在有界轮次内调试，只重试环境失败，隔离 flake，绝不伪造通过。
version: 1.0.0
---

# 自动化失败归因（Automation Failure Triage）

## 何时使用

- `execution-report-ir` 出现 `failed` / `error`，需要在修复前判定原因。
- `analyze-flakes` 报出 flaky 或高风险 flaky，需要隔离与处置。
- 修复代码后需要重新同步、校验并复判，不能沿用旧证据。
- 对应阶段：`AUTO-E9`。

## 输入

- `<run_dir>/artifacts/execution-report-ir.json`：逐用例 `status`、
  `failure_category`、`message`、`evidence`、`retry_of` 与所属 `run_id`。
- `<run_dir>/artifacts/flake-report-ir.json`（存在时）。
- `<run_dir>/artifacts/code-manifest.json`、`code-validation-report.json`、
  `automation-plan-ir.json`、`automation-design-ir.json`、`test-case-ir.json`。
- 被引用关键字实现与 `automation-session` 能力声明（涉及受管场景时）。

## 失败归因类别

依据工具证据判定，不凭猜测；同一失败只能归入一个主类别，可附次级说明。

| 类别 | 判定信号 | 修复出口 |
|---|---|---|
| `environment` | 依赖缺失、端口/服务未就绪、网络或凭据不可用、预检失败 | 修复环境后有限重试；不可修复则标记阻断 |
| `case_defect` | 期望值/前置/数据/步骤与需求或设计不一致 | 回到设计与评审修用例，不迁就实现 |
| `sut_bug` | 被测系统行为违反需求，测试与数据本身正确 | 保留证据、关联缺陷；不改断言掩盖 |
| `capability_missing` | 计划所需关键字/能力/场景未实现或未授权 | 回到关键字或能力建设，或升级给用户 |
| `code_defect` | 生成代码逻辑、断言、选择器、等待或隔离缺陷 | 修改生成代码并重跑 |
| `other` | 证据不足或无法归入以上类别 | 补证据或重新归因；不得以“未知”留在报告里 |

`failure_category` 只由工具平面写入；代理不得自报或改写。

## 有界调试循环

1. 只调试实际失败的用例，不改动通过用例或整批重生成。
2. 每轮记录：失败现象、证据、假设、修改、执行结果；默认最多 3 轮，按策略配置。
3. 修改任何代码或关键字后必须重新执行：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" sync-automation-code \
  --run-dir "<run_dir>" --code-root "<run_dir>/workspace/code" --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" validate-code \
  --run-dir "<run_dir>" --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G2 --run-dir "<run_dir>" --json
```

4. 重新执行并复判：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" execute-automation \
  --run-dir "<run_dir>" --provider pytest-local --append --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" analyze-flakes \
  --run-dir "<run_dir>" --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G3 --run-dir "<run_dir>" --json
```

5. 轮次用尽仍失败时停止自动修改，列出 findings 交用户决定。

## 重试与 flake

- **只对 `environment` 重试**；重试必须保留 `retry_of` 与历史 run，不得覆盖证据。
- 同一用例同代码哈希下多次结果不一致即为 flaky；flaky 用例必须隔离
  （quarantine），不得靠重试把 flaky 洗成通过。
- 高风险 flaky 默认阻断 E-G3/E-G4；只有显式 `--allow-flaky` 且记录理由时才降级为警告。

## 硬性约束

- 不伪造通过：退出码 0 不等于测试通过，结论只由最新执行报告与 E-G3 判定。
- 不修改 `execution-report-ir.json`、`flake-report-ir.json`、`code-manifest.json`
  的哈希或门禁文件；这些只由工具平面写入。
- 不把 mock 结果当作真实执行；`pytest` 不可用时 fail closed。
- 不用无限重试或放宽断言的方式让失败消失。

## 交接

- `code_defect` 修复并通过 E-G2/E-G3 后，交给 `automation-execution` 汇总执行证据。
- 涉及评审结论或证据完整性时，交给 `automation-review` 做独立评审。
- `sut_bug` / `capability_missing` / 不可修复的环境阻断：停止并明确列出用户决策项。
