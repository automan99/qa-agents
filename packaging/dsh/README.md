# DSH 插件包 —— ATD Test Design

基于 Cordis 插件模型构建的可安装 DeepSeek Harness 插件包。面向最新发布的 DSH `0.2.2-rc.5` 系列，同时支持 **Web** 和 **Desktop** 应用（使用不同 profile；每个 profile 各安装一次）。

## 安装 —— Web

```sh
dsh plugin --profile web add ./dist/dsh
dsh --profile web --dump-config
dsh --profile web
```

## 安装 —— Desktop

Desktop 使用自己的 profile（`~/.dsh/profiles/desktop`）；Web 安装不会影响它。先启动一次桌面应用以初始化 profile，然后：

1. 打开 **Settings → Plugins**。
2. 选择 **Add plugin / install local directory**，选中 `dist/dsh`
   （或它的 `npm pack` tarball）。
3. 批准/安装，并在提示时重启。

如果你的 CLI 支持 desktop profile，也可以完整退出桌面应用后运行：

```sh
dsh plugin --profile desktop add ./dist/dsh
```

插件包声明 `dsh.bundle.patch`；`cordis.patch.yml` 会插入：

- `atd-test-design` —— 工具 + 技能
- `atd-workflows` —— 当宿主工作流引擎存在时提供 `atd_run_design_workflow`

## 验证状态

Profile 组合与真实 `apply()` 已在隔离的 `DSH_HOME` 中针对
`@deepseek-ai/dsh@0.2.2-rc.5` 和 `dsh-tools 0.0.1-rc.1` 验证：当前 registry 注册 76 个工具、59 个技能、
2 个 pre-tool-use hook（`atd_console` 加入后需重跑宿主级 `apply()`）。由模型驱动的工作流运行和 hook
拒绝行为仍未验证。完整复现步骤见 `evaluation/dsh-live-verification.md`。

## 环境要求

- DeepSeek Harness `>=0.2.2-rc.5 <0.3.0`（`engines.dsh`）；如果你的桌面应用捆绑了不同的 0.2.x 构建，请相应调整。
- Node.js `>=24.9.0`（用于 Web/源码运行；Desktop 自带运行时）。
- 工具平面与控制台需要 Node `>=20`；插件通过宿主侧子进程执行随附的 Node 工具平面
  （`cli.js`，开发态 `cli.ts`），不访问网络。
- 控制台同样需要 Node 20+。默认用 `process.execPath` 启动；如果宿主（尤其是 Desktop）
  的 `process.execPath` 不是 Node，设置 `DSH_ATD_NODE` 指向可用的 Node 可执行文件。
  可选增强：系统存在 `pdftotext` 和 `antiword` 时会使用它们。
- 所选 profile 必须组合宿主 `subagent` 工具和/或 `workflow`
  工具来进行角色编排。没有 `workflowEngine` 时，设计工作流工具不存在，`atd-pipeline` 会回退到顺序执行各阶段。

插件通过宿主侧子进程执行随附的 Node 工具平面。工具平面不访问网络，并在写入前校验项目/运行标识符。

## 注册内容

- 工具：`atd_init_run`、`atd_plan_workflow`、`atd_import_cases`、`atd_map_legacy_cases`、`atd_export_cases`、
  `atd_parse_docs`、`atd_validate`、
  `atd_build_traceability`、`atd_check_gate`、`atd_check_rules`、
  `atd_select_rules`、`atd_select_methods`、`atd_plan`、`atd_group_modules`、
  `atd_merge_cases`、`atd_render_doc`、`atd_update_phase`、`atd_doc_diff`、
  `atd_impact`、`atd_change_plan`、`atd_change_set_from_run`、
  `atd_merge_incremental`、`atd_verify_regression`、`atd_publish_baseline`、
  `atd_compare_baseline`、`atd_eval`、`atd_change_set`、
  `atd_transition_artifact`、`atd_verify_lifecycle`、`atd_recover_lifecycle`、
  `atd_migrate_run`、`atd_validate_model_output`、`atd_redact`、
  `atd_security_check`、`atd_ask_decision`、`atd_answer_decision`、
  `atd_get_decision`、`atd_list_decisions`、`atd_consume_decision`、
  `atd_cancel_decision`、`atd_plan_incremental_automation`、
  `atd_scaffold_incremental_automation`、`atd_console`。

`atd_console` 不是 CLI 包装器：它直接启动随附的 `console/main.js`（Node 子进程），
将日志写入 `<root>/console.log`（0600），并等待 `.atd/console.json` 出现。`start` 返回带
token 的本地 URL；`stop` 发送 SIGTERM 并清理实例文件；`status` 只读查询。控制台读取
插件内置规则（只读）和项目覆盖层（默认 `<root 的父目录>/rules`，可用 `rules_root`
参数覆盖）；编辑内置规则时会写入同 ID 的 `project` 作用域覆盖，内置文件不变。
运行数据只读；决策回答是唯一的运行数据写路径，经 `answer-decision` 工具面写入，
不写门禁、生命周期或产物。

## 效率与并发

- `max_parallel` 默认 4 且真实生效：`partition-obligations` / `partition-test-points` 的
  `--max-shards`、A6 分块批大小和子代理并发都由它决定；工作流用
  `Math.min(max_parallel, a5.max_parallel)` 计算批大小，不再写死 4。
- A3 策略与 A4 建模合并为一次代理往返；A4.5 义务派生与 A6 规划（`group-modules`）折叠进 A5，
  不再有独立规划代理。
- A5 调用 `partition-obligations` 按覆盖义务分片，分片设计器并行产出测试点，`merge-test-points`
  合并后统一跑 `check-coverage` / G3。
- A6 调用 `partition-test-points --chunk-size 12` 按模块和测试点切块，每块带唯一
  `case_id_prefix` 并行写 `artifacts/cases/<shard_id>.json`，最后由 `merge-cases` 合并。
- 评审第一遍与剩余 A6 分块并行：A7 后先 `sanitize-review-input`，评审员只读 `review-input/`
  推导 `review-obligations.json`；`review-obligations` 合并、风险合并和用例合并等台账写入
  仍在全部分块完成后串行执行，保证评审独立性。
- `envelope_mode` 和 worker pool（`atd_run_case_workers`、文件任务队列）是可选后续能力，
  当前版本未接线；不要假设它们已生效。
- 阶段耗时用 `run-timing --run-dir <run> --json` 汇总，便于对照基线。

## 安全

- 设置 `ATD_ALLOWED_ROOTS` 时，`lib/hooks.js` 通过
  `ctx.on('tools/pre-execute')` 注册一个 pre-tool-use 防护（带 hook 注册表回退），用于检查工具路径（`--run-dir`、`--baseline-dir`、`--out` 等）。确切的事件名和拒绝行为仍需在真实 DSH 上验证（见 `OPEN-QUESTIONS.md`）。
- 解析后的文档默认对 secrets 脱敏；PDF/DOCX/XLSX 由随附工具平面解析，不访问网络。自定义模式使用 `--redaction-patterns` 或 `ATD_REDACTION_PATTERNS`。
- 只有当必需的 `tools` 和 `skills` 能力存在时插件包才会注册
  （`lib/capabilities.js`）；可选的 hook/工作流会退化为空操作（no-op）。

## 产物生命周期

`atd_transition_artifact` 强制实施
`draft → validating → review_pending → approved → published`；`validating`
会封存 `content_hash`；批准需要 `quality_status: passed`、评审门禁，以及通过的评审/回归报告；发布需要运行门禁。状态迁移会获取带日志恢复的排他运行锁
（`atd_recover_lifecycle`），`atd_verify_lifecycle` 会检查 `run.json` 台账、基线 manifest 哈希和未列出文件。`atd_migrate_run` 对旧式运行执行 dry-run/apply 封存。
- 原生工作流：`atd_run_design_workflow` 和 `atd_run_change_workflow`
  （仅在组合了 `workflowEngine` 时可用）。它们运行 A1–A9 / C1–C7、模块并行分发、一轮修复以及相关门禁。
- 技能：`skills/` 下的每个内置技能、`methods/functional/` 下的每种方法，以及编排技能 `atd-pipeline`。
- C-G4 发布前置条件、确定性 diff/impact 和质量门禁仍位于工具平面中，而不是提示词中。

## 用法

让代理加载 `atd-pipeline` 技能，然后提供文档和项目。该技能会说明 A1–A9 设计流程、C1–C7 变更顺序，以及应调用哪些 `atd_*` 工具。

统一入口与用例转换：

```
atd_plan_workflow { project: "order", docs: "/abs/prd.md" }
atd_import_cases { source: "cases/order", run_dir: ".atd/.../runs/RUN-1", project: "order" }
atd_export_cases { ir: ".atd/.../runs/RUN-1/artifacts/test-case-ir.json", out: "cases/order-export" }
```

`atd_plan_workflow` 返回 `workflow-plan-ir`（`intent`、`steps`、`confirmation.required`），
只做规划，不写门禁；用户确认后由代理按计划调用 `atd_init_run` 并执行对应子工作流。
`atd_import_cases` 写出 `test-case-ir.json` 与 `import-report-ir.json`，`atd_export_cases`
把运行 IR 导出为 Case YAML v2。`import_profile: legacy-yaml` 的运行 `publish_eligible: false`。

控制台：

```
atd_console { action: "start", root: ".atd" }
atd_console { action: "status", root: ".atd" }
atd_console { action: "stop", root: ".atd" }
```

`start` 返回 `http://127.0.0.1:<port>/?token=...`。控制台只读运行数据；规则编辑写入
项目覆盖层（默认 `<root 的父目录>/rules`），不修改插件内置规则。内置强制规则在控制台中
只读。

## 参考资料

- 官方文档：https://deepseek-harness.github.io/deepseek-harness/
- 插件开发：https://deepseek-harness.github.io/deepseek-harness/develop/basic/index.md
- 工具：https://deepseek-harness.github.io/deepseek-harness/develop/basic/tool.md
- 打包：https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish.md
- 技能：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md
- 工作流：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/workflow.md
- 子代理：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/subagent.md
