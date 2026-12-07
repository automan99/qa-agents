---
description: ATD 只读进度：显示运行阶段、门禁、待决事项与下一步命令
argument-hint: [--run-dir <run>] [doc1.md ...] [--project NAME]
---

# ATD Status —— 只读进度

本命令**只读**：展示当前运行或即将执行的计划状态，帮助用户决定下一步。
不得推进阶段、不得回答或消费决策、不得写产物、不得触发评审或自动化执行。

## 1. 判断要查看的对象

- 用户提供运行目录（`--run-dir <run_dir>`，或对话里给出了明确的 run 目录）时，
  读取该运行。
- 没有运行目录时，用 `plan-workflow` 展示检测到的计划：
  - 用户给出进行中的运行：追加 `--existing-run "<run_dir>"`；
  - 否则按用户提供的文档生成新计划。
- 既没有运行、也没有文档或可继续的计划时，先询问用户的项目与文档，然后停止；
  不要臆造运行或计划。

## 2. 运行状态

有运行目录时执行：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" run-status --run-dir "<run_dir>" --json
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" run-card --run-dir "<run_dir>"
```

从 `run-status` 读取：

- `run_id`、`project_id`、`dag`、`state`；
- `current_phase`、`active_phases`、`phases[].status`；
- `gates`（`G1`–`G5`、`C-G*`、`E-G*`、`E-C-G*`）；
- `pending_decisions`、`decisions`；
- `pending_reviews`、`reviews`；
- `progress`（模块/阶段进度）。

`run-card` 是同一运行的人读进度卡；原样展示或概括，不要改写其中的事实。
命令失败时如实报告错误并停止，不要用推测状态补空。

## 3. 没有运行时的计划

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" plan-workflow \
  --project "<project>" \
  --root .atd \
  --doc "<absolute-doc-1>" \
  --doc "<absolute-doc-2>" \
  --automation auto \
  --intent auto \
  --json
```

参数规则与 `/atd-test-design:run` 相同：

- 每个文档一个 `--doc <absolute-path>`；没有文档时不要传空 `--doc`。
- 用户给出基线目录时追加 `--baseline-dir "<dir>"`。
- 用户要查看进行中的运行时追加 `--existing-run "<run_dir>"`。
- 从输出读取 `plan.intent`、`plan.current_step`、`plan.steps[]`
  （`step_id`、`kind`、`enabled`、`status`、`reason`）、`plan.detected`、
  `plan.confirmation.required` 与 `plan.reason`。

`plan-workflow` 只读，不创建 run、不写门禁、不执行任何 step。

## 4. 展示内容

用文本展示，至少包含：

- **意图与当前步骤**：`intent`（`first-design`、`change`、`automation`、`resume`
  或 `noop`）与 `current_step`；没有运行时展示计划里第一个启用 step。
- **阶段状态**：`phases` 或计划 `steps[]` 的 `status`，按顺序列出。
- **门禁状态**：已通过、失败、等待评审或尚未运行的门禁。
- **待决事项**：`pending_decisions` 与 `pending_reviews`；只列出，不得代答。
- **待执行的自动化步骤**：计划中尚未完成的 `automation` / `automation-change`
  step；说明它们属于静态链还是需要执行测试。
- **下一步命令**：根据状态给出**一个**建议，例如：

  - 全新测试设计或变更计划未执行：`/atd-test-design:run`（用户确认后）；
  - 设计/变更评审等待中：说明需要处理评审，完成后继续；
  - 静态自动化链未完成：`/atd-test-design:automate --run-dir "<run_dir>"`；
  - 已生成代码但未执行测试：`/atd-test-design:automation-run --run-dir "<run_dir>"`；
  - 已执行但未评审：`/atd-test-design:automation-review --run-dir "<run_dir>"`；
  - 已通过 E-G4 且需要发布：说明发布是显式步骤
    （`publish-automation-code --apply`、`seal-automation-baseline`，然后 E-G5）；
  - 计划为 `noop`：说明原因并停止。

## 5. 边界

- 不执行 `init-run`、`update-phase`、`check-review`、`answer-decision`、
  `consume-decision`、`publish-automation-code`、`seal-automation-baseline`
  等会改变状态的命令。
- 不把 `run-status` 的推测字段（如 `active_phases`）当成门禁结论；门禁以
  `gates` 与 `gates/*.json` 为准。
- `run-card` 或 `run-status` 报错时，报告实际错误；不要退化成“看起来已完成”。
