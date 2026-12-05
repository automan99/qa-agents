---
name: automation-planning
description: 自动化规划与脚手架：把 automation-design-ir 转成 automation-plan-ir 和确定性 pytest 骨架，生成 code-manifest；变更时只重生成受影响用例。
version: 1.0.0
---

# 自动化规划与脚手架（Automation Planning）

## 何时使用

- `E-G1` 已通过，需要规划代码目标、场景、环境与分片。
- 需要生成可导入的 pytest 骨架和 `code-manifest.json`。
- 变更运行需要只重生成受影响用例。

## 首次/全量

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" plan-automation \
  --run-dir "<run_dir>" --project "<project>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" scaffold-automation \
  --run-dir "<run_dir>" --project "<project>" --json
```

规则：

- 代码只写到 `<run_dir>/workspace/code/`（staging workspace），不写目标仓库。
- 代码目标由工具按 `tests/<module>/test_<case>.py` 生成；代理不得自选路径。
- 分片、场景、环境、`code_root` 记录在 `automation-plan-ir.json`。
- 脚手架生成的 `@case(...)` 元数据和 `code-manifest` 哈希是后续校验依据。

## 变更/增量

有基线时，先算 change set，再走增量：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" automation-change-set \
  --baseline-dir "<baseline>" --run-dir "<run_dir>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" plan-incremental-automation \
  --run-dir "<run_dir>" --baseline-dir "<baseline>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" scaffold-incremental-automation \
  --run-dir "<run_dir>" --baseline-dir "<baseline>" --json
```

规则：

- 只重生成 `added + changed` 用例的代码。
- `preserved` 里未变用例的代码和哈希必须保持不变。
- `removed_code` 对应文件会被删除；删除只发生在 staging workspace 内。
- 未变哈希不一致时工具会报错，不要手工改 manifest 掩盖。

## 硬约束

- 不手工改 `automation-plan-ir.json` / `automation-plan-incremental-ir.json` / `code-manifest.json`。
- 不把代码写到 `code_root` 之外。
- 不在 scaffold 阶段执行 pytest；执行属于 `automation-execution`。
- 不声称未写入的文件已更新。

## 输出

`automation-plan-ir.json`、`code-manifest.json`、`workspace/code/`。
变更运行额外产出 `automation-change-set.json`、`automation-plan-incremental-ir.json`。

## 交接

骨架生成后，使用 `automation-code-standard` 填实现，再用 `sync-automation-code` 重新哈希。
