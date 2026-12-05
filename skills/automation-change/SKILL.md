---
name: automation-change
description: 自动化变更：比较基线与新 run 的用例/代码差异，生成 change-set，只重生成受影响用例，保留未变哈希并删除移除用例的代码。
version: 1.0.0
---

# 自动化变更（Automation Change）

## 何时使用

- 文档或用例发生变更，需要更新已有自动化资产。
- 需要判断哪些用例/代码受影响，避免全量重生成。
- 发布前需要确认未受影响资产保持不变。

## 输入

- 基线目录（`publish-baseline` 产物）：`test-case-ir.json`、`automation-plan-ir.json`、`code-manifest.json`
- 新 run 的同类产物

## 执行

1. 计算变更集：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" automation-change-set \
  --baseline-dir "<baseline>" --run-dir "<run_dir>" --json
```

检查 `cases.added / removed / changed / unchanged` 与
`code.affected / removed / unaffected`，以及 warnings：

- `missing_code`：变更用例没有新代码目标。
- `code_changed_without_case_change`：用例没变但代码哈希变了。
- `unmapped_artifact`：如 `conftest.py`，需要人工确认。

2. 增量规划与脚手架：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" plan-incremental-automation \
  --run-dir "<run_dir>" --baseline-dir "<baseline>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" scaffold-incremental-automation \
  --run-dir "<run_dir>" --baseline-dir "<baseline>" --json
```

3. 只填受影响文件，然后：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" sync-automation-code --run-dir "<run_dir>" --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" validate-code --run-dir "<run_dir>" --json
```

4. 重新执行受影响用例，必要时重新评审；未受影响用例不需要重跑，但哈希必须与基线一致。

## 硬约束

- 不重写未受影响文件；`preserved` 哈希不一致时工具会报错，不要手动改哈希。
- 不删除 `removed_code` 之外的代码。
- 不跳过 change-set 直接全量 scaffold；那会破坏增量保证。
- 不把“未受影响”误报成“已验证”；未重跑就是未重跑。
- 不伪造基线哈希或 manifest。

## 输出

`automation-change-set.json`、`automation-plan-incremental-ir.json`、更新后的
`code-manifest.json` 与受影响代码。

## 交接

增量代码完成后，按需进入 `automation-execution` / `automation-review`。
