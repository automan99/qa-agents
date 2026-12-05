---
name: automation-code-standard
description: 自动化代码标准：把 pytest 骨架填成可读、可判定、可隔离的实现，使用计划内关键字，保持 @case 元数据，执行 sync-automation-code 与 validate-code（E-G2）。
version: 1.0.0
---

# 自动化代码标准（Automation Code Standard）

## 何时使用

- `scaffold-automation` 已生成骨架，需要把 `pytest.skip("stub: not implemented")` 换成实现。
- `validate-code` 失败，需要按 blocker 修复。
- 增量脚手架后，只处理受影响文件。

## 输入

- `automation-plan-ir.json`（或增量 plan）
- `automation-design-ir.json`
- `test-case-ir.json`
- `code-manifest.json`
- `workspace/code/` 下的生成文件

## 填实现

1. 每个 `test_*.py` 对应一条用例；保留 `@case(...)` 元数据不变。
2. 按用例的 `preconditions` / `steps` / `expected_results` / `test_data` 写实现：
   - 一个检查位置一个步骤；不同位置必须拆步。
   - 断言必须可观察、可判定；不要只断言状态码而漏掉业务字段。
   - 数据隔离：使用唯一前缀或显式清理；不依赖执行顺序。
3. 关键字：
   - 计划内 `keyword_ids` 是唯一允许复用的封装；**不得把已有关键字逻辑内联复制**到用例里。
   - 需要新关键字时，回到 `automation-design` / keyword 实现，不在用例里造公共 helper。
   - 用 `scaffold-keyword` 生成骨架、用 `verify-keyword` 做静态校验（见下）。
4. 禁止：
   - `assert True`、`assert x == x`、空测试、恒真断言。
   - 无理由的 `pytest.skip`。
   - `os.system`、`subprocess`、`eval`、`exec`、`__import__`、`pickle.loads`、`shutil.rmtree`。
   - 明文密码/令牌/密钥；只用环境变量或 secret ref。
   - 修改 `@case` 元数据、文件名或路径来绕过清单。

## 关键字骨架与校验

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" scaffold-keyword \
  --run-dir "<run_dir>" --keyword-id "<KW-id>" [--keywords-root "<dir>"] [--dry-run] --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" verify-keyword \
  --run-dir "<run_dir>" [--keyword-id "<KW-id>"] [--keywords-root "<dir>"] \
  [--with-execution] [--dry-run] --json
```

- `scaffold-keyword` 按 `keyword-ir` 的 `path` / `signature` 写确定性骨架；已有实现永不覆盖。
- `verify-keyword` 默认只做词法/结构校验：结构通过为 `implemented`，仍是
  `NotImplementedError` 的骨架为 `failed`，缺文件为 `missing`；任一结果为
  `failed`/`missing` 时退出码为 1。
- `verify-keyword --with-execution` 读取最新执行报告：只有该关键字引用的用例全部
  `passed`，且 `flake-report-ir` 未把其中任一条标记为 `flaky` 时，才把结构通过的
  `implemented` 提升为 `verified`。执行报告缺失、用例未全部通过或存在 flaky 时保持
  `implemented`，并给出 `execution_evidence_missing` / `execution_not_passed` /
  `execution_result_missing` / `execution_flaky` 等提示。
- 关键字实现必须放在 `keywords_root` 内；路径越界会被拒绝，不要绕过。
- 关键字逻辑**不得内联**进用例或生成公共 helper；只能在关键字实现里改。

## 重新哈希与校验

每次改完代码，必须让工具重新计算清单：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" sync-automation-code \
  --run-dir "<run_dir>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" validate-code \
  --run-dir "<run_dir>" --json

node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G2 --run-dir "<run_dir>"
```

- `sync-automation-code` 把 `scaffolded` 更新为 `generated` 并重算哈希。
- `validate-code` 是词法/结构校验，不是执行；通过不代表测试会通过。
- E-G2 对 P0/P1 的 stub 是**故意阻断**的：高风险用例必须填实现，不能靠 skip 变绿。

## 无法实现时

- 环境/数据缺失：保留 `pytest.skip("<具体原因>")`，记录原因，按风险层交给 E-G2 决策。
- 用例本身不可执行：回到设计/评审，不要发明期望值或改断言迎合实现。
- 关键字缺失：回到 `automation-design` 或关键字实现，不在用例里内联。

## 交接

`validate-code` 通过后：
- 要执行 → `automation-execution`
- 要评审 → `automation-review`
- 变更运行 → `automation-change`
