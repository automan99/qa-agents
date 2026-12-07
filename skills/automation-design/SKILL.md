---
name: automation-design
description: 自动化测试设计：从已批准的 test-case-ir 和 interface-ir 推导 automation-design-ir，校验能力来源、用例绑定与 E-G1，不编造接口或关键字。
version: 1.0.0
---

# 自动化测试设计（Automation Design）

## 何时使用

- 全新测试设计已通过 G5，准备把测试用例转成自动化。
- 变更后需要重新评估能力、绑定或关键字缺口。
- `E-G1` 失败，需要定位缺失能力、悬空引用或未处置的高风险用例。

## 输入

- `<run_dir>/artifacts/test-case-ir.json`（必需）
- `<run_dir>/artifacts/interface-ir-*.json`（可选；也可用 `--interface` 指定）
- 可选 keyword registry JSON（已有项目关键字）
- 可选 `<run_dir>/artifacts/environment-profile-ir.json`（由 `import-environment-profile`
  导入 `environment-profile-ir`；本版本是可选环境输入，缺失时按默认环境继续）

## 执行

0. 用户提供环境配置时，可选地先导入（本版本不要求）：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" import-environment-profile \
  --run-dir "<run_dir>" --project "<project>" \
  --file "<profile.yaml|profile.json>" [--dry-run] --json
```

   它写 `environment-profile-ir.json`（`env_types`、testbeds、executors、redaction）；
   明文秘密会被拒绝，只接受 `secret_refs` / `token_ref`。

1. 运行确定性推导：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" derive-automation-design \
  --run-dir "<run_dir>" --project "<project>" \
  [--interface "<interface-ir.json>"] \
  [--keyword-registry "<keyword-registry.json>"] --json
```

2. 检查 `automation-design-ir.json`：

- 每个 `OPS` / `CHK` 能力必须有真实来源：`interface_refs` 命中 Interface IR，
  或 `keyword_ref` 命中 keyword registry。
- 两者都没有时，`implementation_status` 只能是 `to_develop` 或
  `needs_product_support`，不能写成 `available`。
- 没有 `automation_bindings` / `interface_refs` 的用例进入
  `case_dispositions: manual`，必须带非空原因。
- `unresolved` 是待办，不是可忽略项。

3. 运行门禁：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G1 --run-dir "<run_dir>"
```

## 硬约束

- 不编造接口路径、方法、字段、operationId 或关键字实现。
- 不把 `to_develop` 改成 `available` 来绕过 E-G1。
- 不删除 `unresolved` 条目来“变绿”。
- P0/P1 用例没有绑定、没有人工处置原因或没有补偿验证时，停下来问人。
- 不手工写 `automation-design-ir.json`；由工具生成，代理只修来源数据或决策记录。

## 输出

`automation-design-ir.json`、`keyword-ir.json`、`gates/E-G1.json`。

## 交接

E-G1 通过后，使用 `automation-planning` 生成代码目标与 pytest 骨架。
