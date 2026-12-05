---
name: automation-execution
description: 自动化执行：预检、选择 mock-pytest 或 pytest-local、记录 execution-report-ir、E-G3 与 flake 治理；pytest 不可用时 fail closed，不伪造执行结果。
version: 1.0.0
---

# 自动化执行（Automation Execution）

## 何时使用

- 代码已通过 `validate-code` / E-G2，准备真实执行或契约验收。
- 需要记录执行证据、分析 flake、判断 E-G3。

## Provider 选择

| Provider | 用途 | 前提 |
|---|---|---|
| `pytest-local` | 真实本地执行，`common` 场景 | `python3 -m pytest` 可用 |
| `mock-pytest` | 契约/一致性测试 | 只用于 conformance；不能作为真实保障 |

默认 `execute-automation` 使用 `mock-pytest`；真实执行必须显式 `--provider pytest-local`。

## 执行流程

1. 预检：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" preflight-execution \
  --run-dir "<run_dir>" --provider pytest-local --json
```

- `pytest_not_available`、`python_not_available`、`code_root_missing` 任一出现即停止。
- 预检失败时不写执行报告，也不声称测试已跑。

2. 执行并记录：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" execute-automation \
  --run-dir "<run_dir>" --provider pytest-local --json
```

- 工具会写 `execution-report-ir.json`；代理不得自报通过。
- 需要多次/重试时加 `--append`，保留历史 run。
- 只做契约测试时：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" execute-automation \
  --run-dir "<run_dir>" --provider mock-pytest [--mock-results <file>] --append --json
```

3. flake 与门禁：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" analyze-flakes \
  --run-dir "<run_dir>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G3 --run-dir "<run_dir>"
```

- 同一 code hash + env 下既 pass 又 fail/error → flaky。
- P0/P1 flaky 阻断 E-G3；低风险只警告。
- `--allow-mock` / `--allow-flaky` 只用于 conformance，不能用于正式保障。

## 失败归因

工具平面按证据分类 `environment` / `case_defect` / `sut_bug` / `capability_missing` / `code_defect` / `other`：

- `environment`：先修环境并重试；未重试前不是产品失败。
- `other`：E-G3 阻断，必须补证据或重新归因。
- `sut_bug`：保留证据，不改用例迎合实现。
- `case_defect` / `code_defect`：回到 `automation-code-standard` 修复。

## 硬约束

- 不在预检失败后继续执行。
- 不用 mock 结果冒充真实执行。
- 不手工写 `execution-report-ir.json` 或改 `failure_category`。
- 不通过无限重试把 flaky 洗成通过。
- 不声称 `lingce` / browser / desktop / MCP 场景已支持；本期只有本地 pytest `common`。

## 交接

E-G3 通过后，进入 `automation-review`；变更运行先看 `automation-change`。
