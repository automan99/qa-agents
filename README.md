# ATD 双宿主插件（M6）

这是一个跑在 **Claude Code** 和 **DeepSeek Harness (DSH)** 上的 AI 原生测试设计与变更保障插件。

它负责产出验收测试设计文档、结构化 IR、可追溯性、质量门禁证据和增量变更集；也能把文档解析成 Document/Interface IR、选择并检查规则、计算设计与变更指标、按黄金阈值评估运行结果，以及检索或挖掘经验。它还提供可选的自动化保障入口：把已批准的用例导出为 Case YAML v2、导入存量 YAML、生成统一的工作流计划，并能从用例推导自动化设计、生成可导入的 pytest 骨架并做静态校验；支持 `pytest-local` 真实执行与 `mock-pytest` 契约执行，并计算 E-G1–E-G5（含增量 E-C-G1–E-C-G5）。

## 状态

里程碑与当前状态：

- M1 首次设计流水线：九个代理、九个技能、六种方法、G1–G5。
- M2 变更流水线：文档差异、语义变更分析、有界影响传播、增量用例合并、变更集、回归门禁 C-G4、不可变基线。
- M3 评估：设计与变更指标、黄金数据集清单（manifest）、阈值评估、统一格式的 JSONL 审计日志、经验加载与选择，以及只产出候选的经验挖掘器。
- M4：支持 Markdown 与 OpenAPI 的 Document IR / Interface IR 解析；A1 读取结构化 IR；规则引擎负责加载/校验/作用域选择/机器检查；完整方法目录（功能、组合、数据、异常、DFX、探索性）以及为 A3 提供输入的确定性方法选择器。
- M5：分层 Domain/Project/User 规则加载，带作用域目录校验和结构化的强制冲突报告；用标准库解析 PDF/DOCX/XLSX 并生成 Document IR；`ATD_ALLOWED_ROOTS` 路径允许列表、解析阶段对 secrets/PII 脱敏，以及 Claude Code/DSH 的 pre-tool-use 防护；强制产物按 `draft → validating → review_pending → approved → published` 流转，包含哈希封存和已发布产物不可变；28 篇文档的黄金语料及 CLI 端到端测试；以及录制的模型 prompt/JSON 契约测试。
- M6：深度 OpenAPI Interface IR（components、本地 `$ref`、循环、请求体、响应 schema、operation 元数据）；黄金语料期望，外加 ORD-001 参考运行和 `run_golden_eval.ts`；带文件锁、日志恢复和 `migrate-run` 的生命周期事务；对评审/回归报告做批准证据检查；自定义脱敏模式与 `--block-on-redactions`；显式拒绝旧式 `.doc/.xls`；DSH 能力检查则采用默认拒绝（fail closed）策略。
- v2 覆盖义务与质量：受治理的覆盖项目录、确定性义务台账、处置/豁免、双推导独立评审、ISO/IEC/IEEE 29119-3 字段与 ISTQB 九项质量标准、风险分层出闸，以及供旧运行继续校验的 legacy profile。
- 自动化保障（批次 A）：自动化设计 → 规划 → 骨架 → 代码同步 → 静态校验 → 预检 → 执行 → 归因 → pre-review 审批（`approve-automation-artifacts`）→ 独立评审 → post-review 审批 → 封存（`seal-automation-baseline`）；门禁 E-G1–E-G5；`pytest-local` 与 `mock-pytest` 执行 provider（仅 `common` 场景）；增量门禁 E-C-G1–E-C-G5；发布为显式 `publish-automation-code`。命令与门禁语义见 [`docs/automation-commands.md`](docs/automation-commands.md)，路线图见 [ROADMAP.md](ROADMAP.md)。
- Claude Code 打包统一入口 `/atd-test-design:run`、只读进度命令 `/atd-test-design:status`
  和用例命令 `/atd-test-design:cases`，
  并保留 `/atd-test-design:design` 与 `/atd-test-design:change` 作为显式别名。
- DSH 为两条流水线打包候选工作流。Profile 组合与真实 `apply()` 已针对 `@deepseek-ai/dsh@0.2.2-rc.5` 和
  `dsh-tools 0.0.1-rc.1` 验证；当前 registry 为 86 个工具、67 个技能、2 个 hook、8 个工作流工具（`atd_console`
  加入后宿主级 `apply()` 需重跑，见 `evaluation/dsh-live-verification.md`）。由模型驱动的 DSH 工作流运行和
  pre-tool-use 拒绝行为仍未验证。一次真实的 Claude CLI JSON 冒烟响应已录制在 `evaluation/model-fixtures/live/` 下。
- 人在环评审（HITL）：项目级配置 `requirement` / `strategy` / `test_points` / `cases` 四个阶段，
  **默认只启用 `cases`**；配置在运行创建时快照。命中阶段在技术门禁通过后进入 `awaiting_review`，
  控制台可逐条批注（测试点/用例）或整份确认（需求/策略）并提交，代理只返工被标记条目。
  G5 只是技术门禁，不做人工确认；DSH 原生 workflow 按门禁分段，在已启用的 HITL 门禁后停下，
  评审通过后用 resume 工具继续。

## 效率架构（M0–M2）

首次设计在保持 G1–G5、覆盖台账与评审独立性不变的前提下，把 79 条用例的 A1–A9 从约
60 分钟降到 20–35 分钟。已落地的机制：

- **先量再改**：`node --import tsx tools/atd/cli.ts run-timing --run-dir <run> --json`
  从 `run.json` 与 `module-progress.json` 汇总阶段和模块耗时，用 `sum_phase_ms` 做前后对比基线。
- **DAG 骨架与工具节点直连**：控制面仍由确定性工具平面和 DAG 门禁负责；工具节点直接调用
  `atd_*` 命令，不再额外包一层代理往返。
- **A3+A4 合并**：`test-strategist` 在一次代理往返内完成 A3 策略（G2）与 A4 建模，少一次串行往返。
- **A4.5/A6 规划折叠进 A5**：A5 内直接调用 `derive-obligations` 与 `group-modules`，不再有独立的
  `A4.5` / `A6-plan` 代理。
- **A5 按覆盖义务分片**：`partition-obligations --max-shards <max_parallel>` 把义务切成完备、
  互斥的分片，各分片并行产出测试点；`merge-test-points` 合并后再统一 `check-coverage` / G3。
- **A6 按测试点分块**：`partition-test-points --max-shards <max_parallel> --chunk-size 12`
  按模块和测试点切块，每块带唯一 `case_id_prefix` 并行写 `artifacts/cases/<shard_id>.json`，
  最后由 `merge-cases` 合并。
- **评审第一遍与 A6 重叠**：A7 风险探索后立即 `sanitize-review-input` 并启动评审第一遍
  （只读 `review-input/`，产出 `review-obligations.json`），与剩余 A6 分块并行；台账写入
  （`review-obligations` 合并、`merge-cases` 等）仍在全部分块完成后串行执行，保证独立性。
- **可配置 `max_parallel`**：分片数、批大小和并发都由 `max_parallel` 驱动，默认 4，可由
  CLI 或工作流参数覆盖，不再写死并发数。

信封任务总线与受控 worker pool（`envelope_mode`、`atd_run_case_workers`）属于可选后续阶段，
当前未实现；默认路径是上述确定性分片加并行代理。

## 目录布局

```
docs/superpowers/specs/   设计文档
docs/superpowers/plans/   M0–M6 实施计划
docs/asset-formats.md     资产格式规范（JSON / YAML / Markdown）
runtime/                  契约、profile、能力、适配器
orchestration/dag/        业务 DAG 定义（first-design、change）
tools/atd/                确定性工具平面及测试
schemas/                  JSON Schema
skills/                   过程性技能及注册表
coverage/                 覆盖项目录（coverage/catalog.yaml）
rules/                    global/domain/project/user 规则
methods/                  方法源（METHOD.md）与生成的 catalog.json
experience/               经验资产
packaging/                宿主打包模板
conformance/              夹具与不变量
evaluation/               黄金数据集、阈值、评估框架
build.mjs                 生成 dist/claude-code 和 dist/dsh（Node/esbuild）
```

## 环境要求

- Node.js >= 20
- 根目录执行 `npm ci` 安装工具平面依赖（`yaml`、`ajv`、`fflate`、`fast-xml-parser`、`xlsx`）
- 开发与测试使用 `tsx`；发布产物由 `esbuild` 打包成单文件，不再需要 Python 运行时

## 资产格式

JSON 用于机器契约和交换格式，YAML 用于人工维护、机器执行的配置，Markdown + frontmatter 用于叙述性内容。方法目录以 `methods/<group>/<id>/METHOD.md` 为源文件，`methods/catalog.json` 由源文件生成：

```bash
node --import tsx tools/atd/method_catalog.ts          # 重新生成
node --import tsx tools/atd/method_catalog.ts --check  # 校验是否同步
```

详见 `docs/asset-formats.md`。

## 文档支持

- Markdown/文本 → 基于章节的 Document IR。
- OpenAPI YAML/JSON → Interface IR，包含 operation 元数据、参数、请求体、响应详情/schema、`components.schemas`、本地 `$ref` 解析、循环标记和未解析的外部引用。
- PDF → 文本：优先使用 `pdftotext`，否则使用内置的字面量/十六进制 + FlateDecode 提取器。加密 PDF 通过设置 `ATD_PDF_PASSWORD` 由 `pdftotext -upw` 解密；纯图片 PDF 会报告 `parse_warnings`（未实现 OCR）。
- DOCX → 标题、段落、表格、页眉/页脚、脚注和尾注；XLSX → 工作表、共享字符串、单元格值、日期格式和公式索引（仅缓存值）。
- 旧式 `.xls` → 由内置 SheetJS（`xlsx`）解析工作表、日期、布尔和数字值。
- `.doc` 使用可选的 `antiword` 二进制。缺少它时，CLI 会提示转换为 `.docx`。
- 二进制文档同样支持 `doc-diff`。
- 无 Python 依赖；外部可选命令为 `pdftotext` 与 `antiword`。

## Case YAML 与统一入口（预览）

本期新增可选的自动化保障入口：把设计产物转成可交付的 Case YAML、生成统一的运行计划、生成静态校验通过的 pytest 骨架，并支持 `pytest-local` 真实执行与 `mock-pytest` 契约执行。批次 A 的自动化命令与门禁语义见 [`docs/automation-commands.md`](docs/automation-commands.md)。

- `init-run --automation off|auto|full --automation-scope full|incremental --assurance-scope assurance|contract`：创建运行目录；`--assurance-scope` 缺省 `assurance`，`contract` 表示证据来自 mock/契约桩（发布仍需 `--allow-contract`）。
- `plan-workflow`：确定性 Run Router，输出 `workflow-plan-ir`，区分首次设计/变更/自动化；有歧义时先确认，确认前不建 run、不执行。
- `import-cases`：Case YAML v2 → run 内 `test-case-ir.json` + `import-report-ir.json`；存量 YAML 不改写，缺失字段进 `unresolved`，不编造。
- `export-cases`：run 内 IR → Case YAML v2；符合 cospowers 机检口径（`case_type` 五枚举、`priority` BVT/Level1–3、ATD 字段进 `extension_fields`、不写顶层 `test_type`）。
- `map-legacy-cases`：用显式映射补齐 legacy 用例的需求/测试点/设计方法/测试数据；全部完整后解除 `publish_eligible: false`。
- `import-environment-profile`：把 YAML/JSON 环境配置规范化为 `environment-profile-ir.json`；本版本是可选环境输入，明文秘密被拒绝，只接受 `secret_refs` / `token_ref`。`preflight-execution` 与 `execute-automation` 可用 `--env-profile <file>` 显式指定配置文件，省略时自动读取 `<run_dir>/artifacts/environment-profile-ir.json`。
- `create-case-set-manifest` / `validate-case-set-manifest`：声明并校验用例集唯一可写来源（`case-set-manifest`，源码管理文件）；同时存在 YAML 与 JSON 时报 `E_DUAL_SOURCE`。
- `scaffold-keyword` / `verify-keyword`：按 `keyword-ir` 生成关键字 Python 骨架并静态校验实现状态（`implemented` / `failed` / `missing`）；关键字不得内联。
- `derive-automation-design`：从 `test-case-ir.json`、Interface IR 和可选关键字注册表推导 `automation-design-ir.json` 与 `keyword-ir.json`；默认写入，`--dry-run` 只计算。
- `plan-automation`：把能力绑定映射为确定性的代码目标、场景、环境与分片，写 `automation-plan-ir.json`。
- `scaffold-automation`：在 run-local staging workspace（默认 `<run>/workspace/code`）生成可导入的 pytest 骨架与 `code-manifest.json`；不写入目标仓库。
- `plan-incremental-automation`：基于 `automation-change-set` 计算增量计划（`automation-plan-incremental-ir.json`），只带出受影响用例，未变用例保留基线哈希，移除用例的代码进入 `removed_code`；不要求手工复制，缺失 run-local 清单时从 `--baseline-dir` 的生产种子复制保留用例代码与 `code-manifest.json`。
- `scaffold-incremental-automation`：按增量计划只重写受影响文件、保留未受影响文件及其哈希，并删除已移除用例的生成代码；必须有基线。
- `validate-code`：静态校验生成代码（哈希、结构、危险调用、硬编码密钥、恒真断言），写 `code-validation-report.json`。
- `check-automation-gate`：运行 `E-G1`–`E-G5` 或增量 `E-C-G1`–`E-C-G5`，写 `gates/<gate>.json` 并更新 `run.json.gates`。`E-C-G1`–`E-C-G5` 需要 `--baseline-dir`（可选 `--change-set`）；`E-G5` 不读取基线。`E-G3` 支持 `--allow-mock`/`--allow-flaky`；`E-C-G3` 的 mock 放行由 `run.json.assurance_scope` 决定。
- `approve-automation-artifacts`：按各 owning 模块的哈希口径批准自动化产物。`--phase pre-review` 在写评审报告之前批准 `code-manifest` 与 `execution-report-ir`；`--phase post-review` 在 E-G4/E-C-G4 之后、E-G5/E-C-G5 与封存之前批准评审报告与覆盖台账。
- `set-automation-profile`：设置/更新 `run.json` 的 `capability_profile.automation`（`--enabled`、`--scope full|incremental`、`--scenes`、`--execution-adapter`）。
- `set-assurance-scope`：设置既有 `run.json` 顶层的 `assurance_scope`（`--scope contract|assurance`），用于修复旧入口创建、缺少该声明的运行。
- `seal-automation-baseline`：封存自动化基线（要求 `E-G5` 或 `E-C-G5` 已通过，`--gate` 可显式指定），写 `automation-baseline-manifest.json`。
- `publish-automation-code`：按封存基线把自动化代码复制到 `--target-root`；`--dry-run` 只预演，`--force` 覆盖漂移；仅复制，不做 git 提交。contract-scope 基线默认阻断发布，`--allow-contract` 显式放行；publish record 记录 `assurance_scope`/`assurance_open`。
- `verify-automation-baseline`：只读校验 `automation-baseline-manifest.json` 的文件哈希，并在给出 `--target-root` 时检查目标文件是否漂移（旧描述符的读取兼容层）。
- 宿主入口：Claude Code `/atd-test-design:run`、`/atd-test-design:status`、`/atd-test-design:cases`、`/atd-test-design:automate`；DSH `atd_plan_workflow`、`atd_import_cases`、`atd_export_cases`、`atd_map_legacy_cases`、`atd_import_environment_profile`、`atd_create_case_set_manifest`、`atd_validate_case_set_manifest`、`atd_scaffold_keyword`、`atd_verify_keyword`、`atd_derive_automation_design`、`atd_plan_automation`、`atd_scaffold_automation`、`atd_plan_incremental_automation`、`atd_scaffold_incremental_automation`、`atd_validate_code`、`atd_approve_automation_artifacts`、`atd_build_automation_coverage`、`atd_automation_review_input`、`atd_set_automation_profile`、`atd_set_assurance_scope`、`atd_publish_automation_code`、`atd_seal_automation_baseline`、`atd_verify_automation_baseline`、`atd_check_automation_gate`。
- **仍未实现**：`lingce` 执行适配器与 browser/mcp/desktop 场景（需要真实执行环境与 `automation-session`）。发布不会自动写入目标仓库，需显式执行 `publish-automation-code`；门禁（含 E-G5/E-C-G5）只做计算与封存。

```bash
node --import tsx tools/atd/cli.ts plan-workflow --project order --doc prd.md --automation full --json
node --import tsx tools/atd/cli.ts import-cases --source cases/order --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts export-cases --ir <run>/artifacts/test-case-ir.json --out cases/order
node --import tsx tools/atd/cli.ts map-legacy-cases --run-dir <run> --mapping mapping.json --apply
node --import tsx tools/atd/cli.ts import-environment-profile --run-dir <run> --project order --file profile.yaml --json
node --import tsx tools/atd/cli.ts create-case-set-manifest --source-root cases/order --json
node --import tsx tools/atd/cli.ts validate-case-set-manifest --source-root cases/order --json
node --import tsx tools/atd/cli.ts scaffold-keyword --run-dir <run> --keyword-id KW-order-checkout-create --json
node --import tsx tools/atd/cli.ts verify-keyword --run-dir <run> --json
node --import tsx tools/atd/cli.ts derive-automation-design --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts plan-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts scaffold-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts plan-incremental-automation --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts scaffold-incremental-automation --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts validate-code --run-dir <run> --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --target-root <repo> --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --target-root <repo> --apply --json
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts verify-automation-baseline --baseline-dir <baseline> --target-root <repo> --json
node --import tsx tools/atd/cli.ts preflight-execution --run-dir <run> --provider pytest-local --env-profile <profile.json> --json
node --import tsx tools/atd/cli.ts execute-automation --run-dir <run> --provider pytest-local --env-profile <profile.json> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G1 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G2 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G3 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G4 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G5 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-C-G1 --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase pre-review --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase post-review --json
node --import tsx tools/atd/cli.ts set-automation-profile --run-dir <run> --enabled true --scope full --execution-adapter pytest-local
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --gate E-G5 --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --baseline-dir <baseline> --target-root <repo> --dry-run --json
```

## 构建

```bash
node build.mjs --target all --out dist
```

## 控制台

控制台由 Node 构建并随插件打包。Claude Code 安装插件后运行 `/atd-test-design:console`；DSH 调用
`atd_console`（`action: start | stop | status`）。也可以手动：

```bash
node console/dist/main.js --root .atd --rules-root ./rules
```

控制台读取插件内置规则（只读）和项目可写覆盖层（默认 `<root 的父目录>/rules`，可用
`--rules-root` 或 DSH `rules_root` 参数覆盖）。编辑内置规则时，控制台在覆盖层写入同 ID 的
`project` 作用域规则，不修改内置文件；内置强制规则只读。

运行数据只读；受控写路径只有三类，且全部经工具面 CLI 写入：回答人工决策
（`answer-decision` → `decisions/*.json`）、标记/取消标记并提交阶段评审
（`mark-review-item` / `unmark-review-item` / `submit-review` → `reviews/*.json`）、
读写项目 HITL 配置（`get-hitl` / `set-hitl` → `projects/<project>/config.json` 的 `hitl` 子树）。
控制台不写门禁、生命周期或产物正文。运行详情中的「评审」选项卡承载待评审卡、逐条批注、
提交和历史轮次；右上角「项目默认」抽屉可改四个 HITL 开关，只影响之后新建的运行。

界面默认深色，右上角可切换浅色；主题 token 与字体在 `console/web/src/styles.css`。

开发模式：`npm --prefix console run dev` 和 `npm --prefix console/web run dev`（Vite 代理 `/api` 到 `127.0.0.1:5174`）。实例信息写入 `.atd/console.json`（权限 0600），正常退出时删除。

## 测试

```bash
npm run test:atd
npm --prefix console test
npm --prefix console/web test
```

## Claude Code（M2）

先构建，再用宿主的插件命令把 `dist/claude-code/` 安装为本地插件。插件提供以下命令：

```
/atd-test-design:run <doc1.md> [doc2.md ...] [--project NAME] [--automation off|auto|full] [--intent auto|design|change|automation]
/atd-test-design:status [--run-dir <run>] [doc1.md ...] [--project NAME]
/atd-test-design:automate --run-dir <run> [--project NAME] [--code-root DIR]
/atd-test-design:cases import <source> --run-dir <run> --project <id>
/atd-test-design:cases export <test-case-ir.json> --out <dir>
/atd-test-design:design <doc1.md> [doc2.md ...] [--project NAME]
/atd-test-design:change <new-doc1.md> [new-doc2.md ...] --project NAME --baseline PATH
```

`run` 是统一入口：`plan-workflow` 生成计划并等待确认，再按 step 执行首次设计或变更；
用户不需要自己选择 first-design / change / automation。`design` 和 `change` 保留为显式别名。
`cases` 把仓库 Case YAML 导入运行的 `test-case-ir.json`（同时写 `import-report-ir.json`），
或把运行 IR 导出为 Case YAML。`automate` 在已有运行上执行自动化链：设计 → 规划 →
骨架 → 校验 → E-G1/E-G2；真实执行与 E-G3、独立评审 E-G4、封存 E-G5 通过 CLI/工作流
完成；发布需显式 `publish-automation-code`，`automate` 不会自动写目标仓库。
`design` 跑完 A1–A9 和 G1–G5，最多修复两轮。`change` 跑
C1–C7：文档差异 → 语义变更 → 影响分析 → 变更集 → 增量设计 → 回归评审（C-G4）→ 新基线。

## DSH（Cordis 插件包：Web + Desktop）

`dist/dsh/` 是可安装的插件包，面向最新发布的 DSH `0.2.2-rc.5` 系列。Web 和 Desktop 使用不同的 profile。

```bash
# Web
dsh plugin --profile web add ./dist/dsh
dsh --profile web --dump-config

# Desktop：先完整启动一次，然后在 设置 -> 插件 -> 安装本地 dist/dsh
# （或者，如果你的 CLI 支持 desktop profile）
dsh plugin --profile desktop add ./dist/dsh
```

它声明 `dsh.bundle.patch`，通过 Cordis 注册 `atd_*` 工具和技能，并在宿主存在工作流引擎时暴露
`atd_run_design_workflow` / `atd_run_change_workflow` 与对应的 resume 工具。原生 workflow 按门禁分段：
首次设计 `seg1`–`seg5`（G1–G5），变更 `seg1`–`seg3`（C-G1、C-G4）；在已启用 HITL 的门禁后打开评审并返回
`awaiting_review`（带 `review_id`、`next_segment`），评审通过后调用 `atd_resume_design_workflow` /
`atd_resume_change_workflow` 继续。G5 与变更最后一段不停。统一入口与用例转换由 `atd_plan_workflow`、
`atd_import_cases`、`atd_export_cases` 承接。宿主的 subagent/workflow 工具驱动角色执行；否则
`atd-pipeline` 技能回退为顺序执行各阶段。

DSH 下的控制台由 `atd_console` 工具接线：`start` 启动本地实例并返回带 token 的 URL，`stop` 结束实例，`status` 查询状态。实例文件与 Claude Code 相同（`.atd/console.json`，0600）。

参见 `packaging/dsh/README.md` 和 `packaging/dsh/OPEN-QUESTIONS.md`。

## 评估

```bash
node --import tsx tools/atd/cli.ts eval \
  --run-dir .atd/projects/<project>/runs/<run> \
  --thresholds evaluation/thresholds.json
```

黄金清单位于 `evaluation/golden-dataset/manifest.yaml`；28 篇需求/变更语料、对应的确定性期望以及运行器如下：

```bash
node --import tsx evaluation/run_golden.ts
```

`evaluation/golden-dataset/reference/ORD-001/` 是一次完整参考运行（G1–G5 全部通过）。用它自评，或评估任何按 `<runs-root>/<sample-id>/artifacts/` 组织的模型运行目录：

```bash
node --import tsx evaluation/run_golden_eval.ts \
  --runs-root evaluation/golden-dataset/reference --sample ORD-001
```

校验录制的模型交接响应：

```bash
node --import tsx tools/atd/cli.ts validate-model-output --file <response.json>
node --import tsx evaluation/run_model_contract.ts
```

指标覆盖需求/测试点/业务规则/验收标准的覆盖率、重复率、无依据假设和可追溯性完整度。经验资产从 `experience/` 加载，按适用性选择；挖掘出的经验在评审前只是候选，不会自动转正。

## 安全

- `ATD_ALLOWED_ROOTS`（用路径分隔符分隔）限制运行目录、基线和工具输出。未设置时，工具平面保持此前较宽松的行为。如果希望在未配置允许列表时直接拒绝，可设置 `ATD_SECURITY_STRICT=1`。
- `node --import tsx tools/atd/cli.ts security-check --path <path>` 用于评估单个路径。
- `parse-docs` 默认脱敏 secrets（`--redact none|secrets|pii|all`），并将发现记录到 Document IR。通过 `--redaction-patterns <yaml>` 或 `ATD_REDACTION_PATTERNS` 添加组织特定模式；使用 `--block-on-redactions` 可在检测到任何内容时失败而不写出产物。
- 旧式 `.doc` 输入会被拒绝并提示转换；请使用 `.docx`。旧式 `.xls` 由内置 SheetJS 直接解析。
- `packaging/claude-code/hooks/hooks.json` 和 `packaging/dsh/lib/hooks.js` 为宿主工具调用安装相同的 pre-tool-use 路径防护。当缺少必需的 `tools`/`skills` 能力时，DSH 插件包现在采用默认拒绝（fail closed）策略。

## 产物生命周期

只有工具平面可以推进状态：

```bash
node --import tsx tools/atd/cli.ts transition-artifact \
  --run-dir <run> --artifact <artifact.json> --to <status>
node --import tsx tools/atd/cli.ts verify-lifecycle --run-dir <run> [--baseline-dir <baseline>]
node --import tsx tools/atd/cli.ts recover-lifecycle --run-dir <run>
node --import tsx tools/atd/cli.ts migrate-run --run-dir <run> [--apply]
# 覆盖 profile 迁移：目前由 `tools/atd/migrate.ts` 的
# `migrate_coverage_profile(run_dir, apply)` 提供，CLI 子命令尚未接线。
```

`draft → validating` 会封存 `content_hash`；批准需要 `quality_status: passed`、评审门禁（首次设计为 `G4`，变更为 `C-G4`），以及通过的 `review_report`/`regression_report`。当评审报告的 `target_artifacts` 包含该产物时，以该定向报告为准。发布需要运行门禁（`G5` 或 `C-G4`）。每次状态迁移都会持有排他运行锁，并写入恢复日志，所以中断的迁移可以由 `recover-lifecycle` 接着完成。设置 `ATD_LEDGER_KEY` 可对生命周期台账做 HMAC 签名；此后 `verify-lifecycle` 能发现台账篡改，也会拒绝在缺少密钥时校验已签名的运行。已发布载荷不可变，并会与 `run.json` 台账核对。`publish-baseline` 会封存每个复制的产物；`verify-lifecycle --baseline-dir` 会重新校验基线 `manifest.json` 中的文件哈希，并拒绝未列出或被修改的文件。

`migrate-run` 先做 dry-run，检查哪些非草稿产物使用了非标准哈希或缺少台账条目；确认后再用 `--apply` 封存并补记。若产物哈希与现有台账条目对不上，就视为被篡改，直接拒绝。

`migrate-coverage-profile` 同样默认 dry-run：它只报告将要写入的 profile、由可解析结构化来源生成的义务台账、无法推导而保留为 `pending` 的义务，以及被标记为废弃的来源。加 `--apply` 后才会设置 `run.json.coverage_profile: obligation-v1` 并写出确定性的 `coverage-obligation-ir.json`。迁移不会删除来源：废弃条目只是记录进台账的 `exclusions[]`，因此分母不会被悄悄降低；无法从来源推导的事实保持 `pending`，绝不伪造覆盖。若完全没有可解析的结构化来源 IR，迁移会拒绝写入，而不是产出零分母台账。

## v2 覆盖义务与质量标准

v2 把“测试设计完整性”从“每条需求至少被一个测试点碰过”升级为可枚举、可判定、
可审计的覆盖义务台账。对外口径是：**“零遗漏” = 每条由治理目录生成的覆盖义务都有
合法处置，不是“绝对零缺陷”。**

### 覆盖义务

- `coverage/catalog.yaml` 定义覆盖 family、dimension、coverage item、适用谓词和
  风险分层；目录随 Claude Code 与 DSH 包一起发布。
- `derive-obligations` 从结构化来源 IR 确定性生成 `coverage-obligation-ir.json`。
  义务 ID 稳定（`COB-<FAMILY>-<hash12>`），同一输入的义务与顺序可复现；谓词适用
  但来源缺形状时生成 `pending_info`，绝不静默跳过。
- 测试点与用例必须引用 `coverage_obligation_ids` 并附 `coverage_evidence`。
  `check-coverage` 是覆盖率、处置计数和 stale 状态的唯一来源；代理不得自报数字。
- 处置只有 `covered`、`point_covered`、`not_applicable`、`pending`、`waived`；
  未解释的 `uncovered`、HIGH/CRITICAL 的 pending 或缺少证据都会阻塞 G3/G4。

### 质量标准

- 测试用例按 ISO/IEC/IEEE 29119-3 字段（目标、前置/后置条件、环境、测试数据、
  步骤、预期结果、通过/失败判据等）与 ISTQB CTAL-TA 九项标准评审：正确性、可行性、
  必要性、可理解性、可追溯性、一致性、精确性、完整性、简洁性。
- 机器可检查项进入 `QA-CASE-*` 规则；判断性项由 `test-case-quality-review` 清单
  评审。每条预期结果都必须可观察、可判定并关联义务或来源。

### 独立评审与豁免

- G4 采用双推导：评审员第一遍只读净化后的 `review-input/`，从来源独立推导义务并
  输出 `review-obligations.json`（`review-obligations` 命令并入台账）；第二遍才做
  证据与九项标准评审。
- 评审员不得读取设计侧台账、处置提议、测试点、用例或草稿评审报告；发现泄漏立即
  报告 `independence_violation`。
- N/A 不是“想不出测试”的出口。HIGH/CRITICAL 的 N/A 必须由人工通过
  `approve-waiver` 在独立进程批准，要求残余风险责任人、补偿性验证和职责分离；
  CRITICAL 需要双人审批且默认 14 天有效。`ledger_digest` 变化、义务 stale 或过期
  会使豁免自动失效。代理运行环境不得持有 `ATD_LEDGER_KEY`。

### 已知限制（v1）

- **豁免批准人身份**：v1 只以 OS 用户 + HMAC key ID 标识批准人，不接 QA/发布/
  安全/合规角色注册表。因此不声明 AC27 的角色强制力；`approve-waiver` 会在审计事件
  中写入 `identity_enforcement: os_user_and_key_only` 与
  `role_registry_enforced: false`，让限制可见。职责分离、双人审批和有效期仍由字段
  校验强制执行。
- **评审员路径防护**：工具平面提供的是“净化副本 + `review-input-manifest.json` +
  审计”三件套，G4 会拒绝泄漏设计侧产物的清单。v1 不能从操作系统层面阻止评审代理
  读取任意路径；宿主必须用沙箱/权限约束代理进程，运行目录防护只是纵深防御之一。
- **`point_covered` 不发布**：G4 与 G5 对所有风险层都拒绝 `point_covered`；点级覆盖
  只满足 G3。
- **豁免生命周期**：`waiver_digest` 绑定 `(obligation_id, risk_level)`，不绑定易变的
  `status`，避免应用豁免后自我失效；来源变化使义务 `stale` 时，已应用豁免同样失效。
  HIGH/CRITICAL 豁免必须已有 N/A/pending 处置提议，不能用豁免替代处置。
- **废弃来源**：`derive-obligations` 与迁移都会把 `deprecated` 来源写入台账
  `exclusions[]`，不会通过删除来源对象降低分母。

### legacy profile

旧运行如果 `run.json` 没有 `coverage_profile`，或显式标记 `coverage_profile: legacy`，
或 `test_case_ir.schema_version` 显式为非 `2.0` 版本，就按 legacy 读取：G3/G4 跳过
v2 义务规则，保留原有覆盖率与可追溯性检查。显式 `schema_version: "1.0"` 本身就足以
声明 legacy，无需改动旧目录。新运行由 `init-run` 默认写入
`coverage_profile: obligation-v1`；迁移后的运行同样使用该 profile。legacy 默认
永久可读，但新运行不再产生 legacy。

`conformance/run_conformance.ts` 与 `evaluation/run_golden_eval.ts` 会读取
`run.json.coverage_profile`：legacy 运行跳过覆盖不变量检查；v2 运行（显式
`obligation-v1` 或 `test_case_ir.schema_version: "2.0"`）必须提供
`coverage-obligation-ir.json`，否则黄金评估直接报缺失。

## 进度

运行期进度由工具平面写入：

```bash
node --import tsx tools/atd/cli.ts update-phase --run-dir <run> --phase A1 --status running --agent requirement-analyzer
node --import tsx tools/atd/cli.ts update-module --run-dir <run> --phase A6 --module order --status running
node --import tsx tools/atd/cli.ts ask-decision --run-dir <run> --phase A1 --kind clarify --question "..." --allow-custom --json
node --import tsx tools/atd/cli.ts run-status --run-dir <run> --json
```

事件追加到 `<run>/logs/audit.jsonl`；模块进度写入
`<run>/artifacts/module-progress.json`。`run-status` 是控制台与对话进度卡读取的确定性来源。

## 人工决策

需要人确认、澄清或选择时，编排层用 `ask-decision` 创建决策；答案可以来自会话或控制台，
两边先答先赢：

```bash
node --import tsx tools/atd/cli.ts ask-decision --run-dir <run> --phase A1 --kind choose \
  --question "退款时限？" --option "7d=7 天" --option "15d=15 天" --json
node --import tsx tools/atd/cli.ts list-decisions --run-dir <run> --status open --json
node --import tsx tools/atd/cli.ts answer-decision --run-dir <run> --id <decision_id> \
  --option-id 7d --via cli --json
```

- `answer-decision` 只接受 `--via cli` 或 `--via console`；代理不得自答。
- 决策记录写入 `<run>/decisions/<id>.json`；创建和回答都追加审计事件。
- 回答不改变门禁结论；门禁仍由 `check-gate` 计算，waiver 仍由独立进程批准。
- 控制台的“待决策事项”卡片可以回答同一条决策；两边先答先赢，冲突时返回获胜答案。

## 人在环评审（HITL）

项目级配置位于 `<root>/projects/<project>/config.json`（`<root>` 默认 `.atd`）。文件缺失时按默认值
处理，**只有用例确认开启**：

```json
{
  "version": 1,
  "hitl": {
    "requirement": false,
    "strategy": false,
    "test_points": false,
    "cases": true
  }
}
```

`init-run` 在配置缺失时创建默认文件，并把当时的配置快照进 `run.json.hitl`；运行中修改项目配置只影响
之后新建的运行。没有 `hitl` 快照的旧运行不做任何 HITL 检查。

| stage | 首次设计 | 变更 | 评审粒度 |
|---|---|---|---|
| `requirement` | A1 / G1 | C2 / C-G1 | 整份产物 |
| `strategy` | A3 / G2 | —（不适用） | 整份产物 |
| `test_points` | A5 / G3 | —（变更无独立测试点产物） | 逐条测试点 |
| `cases` | A8 / G4 | C6 / C-G4 | 逐条用例 |

启用的阶段在技术门禁通过后进入 `awaiting_review`，流水线不继续。人在控制台「评审」页把有问题的条目
或整份产物标记为“有问题”并写说明；未标记条目默认合格。提交后：零问题为 `approved`，代理调用
`update-phase --status passed` 进入下一阶段；有问题为 `changes_requested`，代理只返工被标记条目，
重跑相关门禁后用 `reopen-review` 打开下一轮。产物在评审期间变化会使评审 stale，不能提交通过。
评审通过不等于门禁 pass，也不等于产物生命周期 `approved`。

G5（首次设计 A9 之后）只是技术门禁，不做人工确认。变更流水线没有 `strategy` / `test_points` 阶段，
配置为 true 时也会被忽略。

```bash
node --import tsx tools/atd/cli.ts get-hitl --root .atd --project order --json
node --import tsx tools/atd/cli.ts set-hitl --root .atd --project order \
  --enable requirement,cases --disable strategy,test_points --json
node --import tsx tools/atd/cli.ts open-review --run-dir <run> --stage cases --phase A8 --json
node --import tsx tools/atd/cli.ts mark-review-item --run-dir <run> --id <review_id> \
  --item TC-005 --note "缺少只读角色的预期结果" --json
node --import tsx tools/atd/cli.ts submit-review --run-dir <run> --id <review_id> --json
node --import tsx tools/atd/cli.ts reopen-review --run-dir <run> --id <review_id> --items TC-005 --json
node --import tsx tools/atd/cli.ts check-review --run-dir <run> --stage cases --json
```

- 评审记录写入 `<run>/reviews/<review_id>.json`；一个阶段一轮一个文件，旧轮保留为历史。
- `mark-review-item` / `submit-review` 是人的操作，代理不得调用；代理只消费 `get-review` / `check-review` 的结果。
- DSH 原生 workflow 在已启用的 HITL 门禁后返回 `awaiting_review`，用 resume 工具继续。
- 控制台不可用时评审仍是硬门禁：阶段会阻塞，而不是悄悄放行。

## 确定性

- 只有工具平面能分配 ID、构建可追溯性、计算覆盖率、裁定门禁结果。
- 代理只写草稿产物；工具负责状态迁移。
- 产物是代理之间唯一的通信总线。
