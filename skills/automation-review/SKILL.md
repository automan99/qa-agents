---
name: automation-review
description: 自动化评审：独立审查生成代码与执行证据，产出 automation-review-report，校验输入哈希、blocker findings 与 E-G4；高风险未验证或 flaky 必须阻断。
version: 1.0.0
---

# 自动化评审（Automation Review）

## 何时使用

- `E-G3` 已通过（或明确只有环境警告），准备发布前评审。
- 需要独立审查生成代码，而不是复用生成者的自检结论。

## 输入

- `code-manifest.json`
- `execution-report-ir.json`
- `flake-report-ir.json`（如有）
- `automation-plan-ir.json`
- `workspace/code/` 下的生成代码
- `test-case-ir.json`（风险与优先级）

## 执行

1. 确认 pre-review 审批已完成，生成覆盖台账（`E-G4` 与 post-review 审批都要求
   `automation-coverage-ir.json` 存在）：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" build-automation-coverage \
  --run-dir "<run_dir>" --json
```

覆盖台账由工具平面从 `test-case-ir`、`automation-design-ir`、
`automation-plan-ir` 与 `code-manifest` 推导；失败时先修复输入。

2. 取得评审输入哈希：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" automation-review-input \
  --run-dir "<run_dir>" --json
```

把输出的 `input_manifest_hash` 原样写入评审报告；不要自己拼哈希。

3. 独立审查代码与证据，产出 `<run_dir>/artifacts/automation-review-report.json`：

```json
{
  "artifact_type": "automation_review_report",
  "reviewer_role": "independent-reviewer",
  "verdict": "pass",
  "input_manifest_hash": "sha256:...",
  "findings": [
    {
      "code": "ASSERTION_WEAK",
      "severity": "blocker",
      "message": "只断言状态码，没有业务字段",
      "case_id": "TC-1",
      "evidence": ["tests/order/test_tc_1.py:18"]
    }
  ],
  "target_artifacts": ["tests/order/test_tc_1.py"],
  "checked_at": "..."
}
```

4. 运行门禁：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G4 --run-dir "<run_dir>"
```

5. E-G4 通过后，按 owning 哈希口径执行 post-review 审批（批准 review report 与
   coverage），不要直接改写 `status`：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" approve-automation-artifacts \
  --run-dir "<run_dir>" --phase post-review --json
```

## 评审要点

- **断言强度**：是否只断言状态码、自比断言、恒真断言、空测试。
- **隔离与幂等**：数据前缀、清理、并发安全、执行顺序依赖。
- **隐藏 skip/xfail**：无理由跳过；高风险用例的 skip 必须阻断。
- **关键字复用**：计划内关键字是否被复用；是否把关键字逻辑内联复制。
- **环境与密钥**：硬编码环境、明文 secret、危险调用。
- **证据来源**：结论是否来自 `execution-report-ir`，而不是代理自报。
- **flake**：高风险 flaky 不能判通过。

## 硬约束

- 评审员不得读取生成者的自检结论作为通过依据。
- 不伪造 `input_manifest_hash`、`verdict` 或 findings。
- 有 blocker finding 时 `verdict` 必须是 `fail`，并停下来报告。
- 不通过修改代码或报告来绕过 E-G4；修复后重新执行、重新评审。

## 输出

`automation-review-report.json`、`gates/E-G4.json`。

## 交接

E-G4 通过后，按发布流程封存；变更运行继续使用 `automation-change`。
