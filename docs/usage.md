# ATD 使用参考

本文件是根目录 [README](../README.md) 的详细补充，收录运行目录、命令、产物生命周期、
覆盖义务、人工介入与安全语义。产品概览与快速开始见 README。

## 运行模型

一次流水线执行对应一个运行目录，默认位于 `<root>/projects/<project>/runs/<run>`，
其中 `<root>` 默认为 `.atd`。典型结构：

```
.atd/
  config.json               空间配置（含 HITL 开关）
  projects/<project>/
    runs/<run>/
      run.json              运行状态、阶段、门禁、HITL 快照
      artifacts/            IR、覆盖义务台账、执行报告等
      gates/<GATE>.json     门禁结论
      final/                测试设计报告
      logs/audit.jsonl      审计事件
      decisions/            人工决策记录
      reviews/              阶段评审记录
```

只有工具平面可以推进产物状态、计算覆盖率或裁定门禁。代理只写草稿产物，产物是代理之间
唯一的通信总线。

## 统一入口与 Case YAML

`plan-workflow` 是确定性 Run Router，输出 `workflow-plan-ir`，区分全新测试设计、变更与
自动化；有歧义时先确认，确认前不建运行、不执行。

```bash
node --import tsx tools/atd/cli.ts plan-workflow --project order --doc prd.md --automation full --json
node --import tsx tools/atd/cli.ts init-run --project order --doc prd.md --automation auto
node --import tsx tools/atd/cli.ts run-status --run-dir <run> --json
```

### Case YAML

- `import-cases`：Case YAML v2 → run 内 `test-case-ir.json` + `import-report-ir.json`；
  存量 YAML 不改写，缺失字段进 `unresolved`，不编造。
- `export-cases`：run 内 IR → Case YAML v2；符合 cospowers 机检口径（`case_type` 五枚举、
  `priority` BVT/Level1–3、ATD 字段进 `extension_fields`、不写顶层 `test_type`）。
- `map-legacy-cases`：用显式映射补齐 legacy 用例的需求/测试点/设计方法/测试数据；
  全部完整后解除 `publish_eligible: false`。
- `create-case-set-manifest` / `validate-case-set-manifest`：声明并校验用例集唯一可写来源
  （`case-set-manifest`，源码管理文件）；同时存在 YAML 与 JSON 时报 `E_DUAL_SOURCE`。

```bash
node --import tsx tools/atd/cli.ts import-cases --source cases/order --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts export-cases --ir <run>/artifacts/test-case-ir.json --out cases/order
node --import tsx tools/atd/cli.ts map-legacy-cases --run-dir <run> --mapping mapping.json --apply
node --import tsx tools/atd/cli.ts create-case-set-manifest --source-root cases/order --json
node --import tsx tools/atd/cli.ts validate-case-set-manifest --source-root cases/order --json
```

## 自动化保障命令

自动化链的命令与门禁语义详见 [`automation-commands.md`](automation-commands.md)。
常用顺序：

```bash
# 设计 → 规划 → 骨架 → 静态校验
node --import tsx tools/atd/cli.ts derive-automation-design --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts plan-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts scaffold-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts validate-code --run-dir <run> --json

# 预检与执行
node --import tsx tools/atd/cli.ts preflight-execution --run-dir <run> --provider pytest-local --json
node --import tsx tools/atd/cli.ts execute-automation --run-dir <run> --provider pytest-local --json

# 门禁、审批、封存、发布
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G1 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G2 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G3 --run-dir <run> --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase pre-review --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G4 --run-dir <run> --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase post-review --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G5 --run-dir <run> --json
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --target-root <repo> --dry-run --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --target-root <repo> --apply --json
```

关键约束：

- `E-G1`–`E-G5` 为全量门禁；`E-C-G1`–`E-C-G5` 为增量门禁，需要 `--baseline-dir`
  （可选 `--change-set`）。`E-G5` 不读取基线。
- `E-G3` 支持 `--allow-mock` / `--allow-flaky`；`E-C-G3` 的 mock 放行由
  `run.json.assurance_scope` 决定。
- `approve-automation-artifacts --phase pre-review` 在写评审报告前批准 `code-manifest` 与
  `execution-report-ir`；`--phase post-review` 在 E-G4/E-C-G4 之后批准评审报告与覆盖台账。
- `publish-automation-code` 只复制文件，不做 git 提交；contract-scope 基线默认阻断发布，
  `--allow-contract` 显式放行。

其他自动化命令：

```bash
node --import tsx tools/atd/cli.ts import-environment-profile --run-dir <run> --project order --file profile.yaml --json
node --import tsx tools/atd/cli.ts scaffold-keyword --run-dir <run> --keyword-id KW-order-checkout-create --json
node --import tsx tools/atd/cli.ts verify-keyword --run-dir <run> --json
node --import tsx tools/atd/cli.ts plan-incremental-automation --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts scaffold-incremental-automation --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts verify-automation-baseline --baseline-dir <baseline> --target-root <repo> --json
```

## 产物生命周期

只有工具平面可以推进状态：

```bash
node --import tsx tools/atd/cli.ts transition-artifact \
  --run-dir <run> --artifact <artifact.json> --to <status>
node --import tsx tools/atd/cli.ts verify-lifecycle --run-dir <run> [--baseline-dir <baseline>]
node --import tsx tools/atd/cli.ts recover-lifecycle --run-dir <run>
node --import tsx tools/atd/cli.ts migrate-run --run-dir <run> [--apply]
```

状态流为 `draft → validating → review_pending → approved → published`。`draft → validating`
会封存 `content_hash`；批准需要 `quality_status: passed`、评审门禁（全新测试设计为 `G4`，
变更为 `C-G4`）以及通过的 `review_report`/`regression_report`；发布需要运行门禁
（`G5` 或 `C-G4`）。

每次状态迁移都会持有排他运行锁并写入恢复日志，因此中断的迁移可由 `recover-lifecycle`
接着完成。设置 `ATD_LEDGER_KEY` 可对生命周期台账做 HMAC 签名；此后 `verify-lifecycle`
能发现台账篡改，也会拒绝在缺少密钥时校验已签名的运行。已发布载荷不可变，并会与
`run.json` 台账核对。

`migrate-run` 先做 dry-run，检查哪些非草稿产物使用了非标准哈希或缺少台账条目；确认后再用
`--apply` 封存并补记。若产物哈希与现有台账条目对不上，就视为被篡改，直接拒绝。

## 覆盖义务与质量标准

“零遗漏”的定义是：每条由治理目录生成的覆盖义务都有合法处置，而不是“绝对零缺陷”。

### 覆盖义务

- `coverage/catalog.yaml` 定义覆盖 family、dimension、coverage item、适用谓词和风险分层。
- `derive-obligations` 从结构化来源 IR 确定性生成 `coverage-obligation-ir.json`。
  义务 ID 稳定（`COB-<FAMILY>-<hash12>`），同一输入的义务与顺序可复现；谓词适用但来源
  缺形状时生成 `pending_info`，不静默跳过。
- 测试点与用例必须引用 `coverage_obligation_ids` 并附 `coverage_evidence`。
  `check-coverage` 是覆盖率、处置计数和 stale 状态的唯一来源；它默认把结果持久化为
  `<run_dir>/artifacts/coverage-metrics.json`（`artifact_type: coverage_metrics`，带信封、
  `summary`、`gaps` 与 `metrics`）。
- **`artifacts/coverage-metrics.json` 是 `coverage_review` 与文档装配的唯一覆盖率来源**：
  L1 `requirement_coverage`、三个 L2 指标、L4 `tuple_coverage` 都取自该文件的 `metrics`；
  L3 产品风险覆盖从 `risk-ir.json` 推导。评审员第二遍读取该产物，不解析 stdout。
- 根目录的 `check-coverage.json` 是历史手工 shell 重定向（`check-coverage > check-coverage.json`），
  不是工具输出，**已废弃**；不要写入、引用或在文档中要求它。传 `--out <path>` 可显式指定
  覆盖率产物路径。
- 处置只有 `covered`、`point_covered`、`not_applicable`、`pending`、`waived`；
  未解释的 `uncovered`、HIGH/CRITICAL 的 pending 或缺少证据都会阻塞 G3/G4。

### 质量标准

- 测试用例按 ISO/IEC/IEEE 29119-3 字段与 ISTQB CTAL-TA 九项标准评审。
- 机器可检查项进入 `QA-CASE-*` 规则；判断性项由 `test-case-quality-review` 清单评审。
  每条预期结果都必须可观察、可判定并关联义务或来源。

### 独立评审与豁免

- G4 采用双推导：评审员第一遍只读净化后的 `review-input/`，从来源独立推导义务并输出
  `review-obligations.json`；第二遍才做证据与九项标准评审。
- 评审员不得读取设计侧台账、处置提议、测试点、用例或草稿评审报告；发现泄漏立即报告
  `independence_violation`。
- HIGH/CRITICAL 的 N/A 必须由人工通过 `approve-waiver` 在独立进程批准，要求残余风险
  责任人、补偿性验证和职责分离；CRITICAL 需要双人审批且默认 14 天有效。
  `ledger_digest` 变化、义务 stale 或过期会使豁免自动失效。代理运行环境不得持有
  `ATD_LEDGER_KEY`。

### legacy profile

旧运行如果 `run.json` 没有 `coverage_profile`，或显式标记 `coverage_profile: legacy`，
或 `test_case_ir.schema_version` 显式为非 `2.0` 版本，就按 legacy 读取：G3/G4 跳过
v2 义务规则，保留原有覆盖率与可追溯性检查。新运行由 `init-run` 默认写入
`coverage_profile: obligation-v1`；legacy 默认永久可读，但新运行不再产生 legacy。

## 进度、决策与人工评审

### 进度

```bash
node --import tsx tools/atd/cli.ts update-phase --run-dir <run> --phase A1 --status running --agent requirement-analyzer
node --import tsx tools/atd/cli.ts update-module --run-dir <run> --phase A6 --module order --status running
node --import tsx tools/atd/cli.ts run-status --run-dir <run> --json
```

事件追加到 `<run>/logs/audit.jsonl`；模块进度写入 `<run>/artifacts/module-progress.json`。
`run-status` 是控制台与对话进度卡读取的确定性来源。所有阶段进入终态、预期门禁全部通过后，
工具面会自动把 `run.json.state` 写成 `completed`；需要显式收尾或回填历史运行时用
`complete-run --run-dir <run> --json`。

### 人工决策

需要人确认、澄清或选择时，编排层用 `ask-decision` 创建决策；答案可以来自会话或控制台，
两边先答先赢：

```bash
node --import tsx tools/atd/cli.ts ask-decision --run-dir <run> --phase A1 --kind choose \
  --question "退款时限？" --option "7d=7 天" --option "15d=15 天" --json
node --import tsx tools/atd/cli.ts wait-for-decisions --run-dir <run> \
  --ids <decision_id_1>,<decision_id_2> --timeout 3600 --json
node --import tsx tools/atd/cli.ts list-decisions --run-dir <run> --status open --json
node --import tsx tools/atd/cli.ts answer-decision --run-dir <run> --id <decision_id> \
  --option-id 7d --via cli --json
```

- 代理创建阻塞决策后，用后台任务运行 `wait-for-decisions` 并结束本轮；指定决策全部
  回答/取消/过期时命令退出 0，宿主会重新调用代理。超时退出 2，未知 ID 退出 1。
- 控制台回答依赖控制台进程与会话的连通性，跨会话或宿主不支持后台任务时可能无法唤醒；
  以 `wait-for-decisions` 的落盘结果为准，用户也可以在回答后回会话说“继续”。
- `answer-decision` 只接受 `--via cli` 或 `--via console`；代理不得自答。
- 决策记录写入 `<run>/decisions/<id>.json`；创建和回答都追加审计事件。
- 回答不改变门禁结论；门禁仍由 `check-gate` 计算，waiver 仍由独立进程批准。

### 人在环评审（HITL）

空间配置位于 `<root>/config.json`。文件缺失时按默认值处理，
**只有用例确认开启**：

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

`init-run` 在配置缺失时创建默认文件，并把当时的配置快照进 `run.json.hitl`；运行中修改
空间配置只影响之后新建的运行。没有 `hitl` 快照的旧运行不做任何 HITL 检查。已有的
`projects/*/config.json` 里的 `hitl` 子树不再读取；如之前只在项目维度配置过，请用
`set-hitl --root <root>` 重设一次空间配置。

| stage | 全新测试设计 | 变更 | 评审粒度 |
|---|---|---|---|
| `requirement` | A1 / G1 | C2 / C-G1 | 整份产物 |
| `strategy` | A3 / G2 | —（不适用） | 整份产物 |
| `test_points` | A5 / G3 | —（变更无独立测试点产物） | 逐条测试点 |
| `cases` | A8 / G4 | C6 / C-G4 | 逐条用例 |

启用的阶段在技术门禁通过后进入 `awaiting_review`，流水线不继续。人在控制台「评审」页
把有问题的条目或整份产物标记为“有问题”并写说明；未标记条目默认合格。提交后：零问题为
`approved`，代理调用 `update-phase --status passed` 进入下一阶段；有问题为
`changes_requested`，代理只返工被标记条目，重跑相关门禁后用 `reopen-review` 打开下一轮。
产物在评审期间变化会使评审 stale，不能提交通过。评审通过不等于门禁 pass，也不等于产物
生命周期 `approved`。

```bash
node --import tsx tools/atd/cli.ts get-hitl --root .atd --json
node --import tsx tools/atd/cli.ts set-hitl --root .atd \
  --enable requirement,cases --disable strategy,test_points --json
node --import tsx tools/atd/cli.ts open-review --run-dir <run> --stage cases --phase A8 --json
node --import tsx tools/atd/cli.ts mark-review-item --run-dir <run> --id <review_id> \
  --item TC-005 --note "缺少只读角色的预期结果" --json
node --import tsx tools/atd/cli.ts submit-review --run-dir <run> --id <review_id> --json
node --import tsx tools/atd/cli.ts reopen-review --run-dir <run> --id <review_id> --items TC-005 --json
node --import tsx tools/atd/cli.ts check-review --run-dir <run> --stage cases --json
```

`mark-review-item` / `submit-review` 是人的操作，代理不得调用；代理只消费 `get-review` /
`check-review` 的结果。G5 只是技术门禁，不做人工确认。变更流水线没有 `strategy` /
`test_points` 阶段，配置为 true 时也会被忽略。

## 安全

- `ATD_ALLOWED_ROOTS`（用路径分隔符分隔）限制运行目录、基线和工具输出。未设置时，
  工具平面保持较宽松的行为；设置 `ATD_SECURITY_STRICT=1` 可在未配置允许列表时直接拒绝。
- `security-check --path <path>` 用于评估单个路径。
- `parse-docs` 默认脱敏 secrets（`--redact none|secrets|pii|all`），并将发现记录到
  Document IR。通过 `--redaction-patterns <yaml>` 或 `ATD_REDACTION_PATTERNS` 添加组织
  特定模式；`--block-on-redactions` 在检测到任何内容时失败而不写出产物。
- `packaging/claude-code/hooks/hooks.json` 和 `packaging/dsh/lib/hooks.js` 为宿主工具调用
  安装相同的 pre-tool-use 路径防护。DSH 缺少必需的 `tools`/`skills` 能力时采用默认拒绝。

## 评估

```bash
node --import tsx tools/atd/cli.ts eval \
  --run-dir .atd/projects/<project>/runs/<run> \
  --thresholds evaluation/thresholds.json
```

黄金清单位于 `evaluation/golden-dataset/manifest.yaml`；28 篇需求/变更语料、对应的确定性
期望以及运行器：

```bash
node --import tsx evaluation/run_golden.ts
node --import tsx evaluation/run_golden_eval.ts \
  --runs-root evaluation/golden-dataset/reference --sample ORD-001
node --import tsx evaluation/run_model_contract.ts
```

指标覆盖需求/测试点/业务规则/验收标准的覆盖率、重复率、无依据假设和可追溯性完整度。
经验资产从 `experience/` 加载，按适用性选择；挖掘出的经验在评审前只是候选，不会自动转正。

## 文档支持

- Markdown/文本 → 基于章节的 Document IR。
- OpenAPI YAML/JSON → Interface IR，包含 operation 元数据、参数、请求体、响应详情/schema、
  `components.schemas`、本地 `$ref` 解析、循环标记和未解析的外部引用。
- PDF → 文本：优先使用 `pdftotext`，否则使用内置提取器。加密 PDF 通过 `ATD_PDF_PASSWORD`
  由 `pdftotext -upw` 解密；纯图片 PDF 会报告 `parse_warnings`（未实现 OCR）。
- DOCX → 标题、段落、表格、页眉/页脚、脚注和尾注；XLSX → 工作表、共享字符串、单元格值、
  日期格式和公式索引（仅缓存值）。
- 旧式 `.xls` 由内置 SheetJS 解析；`.doc` 需要可选的 `antiword`，缺少时提示转换为 `.docx`。
- 二进制文档同样支持 `doc-diff`。外部可选命令为 `pdftotext` 与 `antiword`。

## 控制台 TP 登录与豁免审批链接

控制台默认使用本机共享 token。团队内网部署时，配置 TP OAuth 后所有 `/api/*`
（除 `/api/health` 和 `/api/auth/*`）改用登录会话：

```bash
export ATD_CONSOLE_PUBLIC_URL="https://atd.example.com"
export ATD_TP_OAUTH_AUTHORIZE_URL="https://tp.example.com/oauth/authorize"
export ATD_TP_OAUTH_TOKEN_URL="https://tp.example.com/oauth/token"
export ATD_TP_OAUTH_USERINFO_URL="https://tp.example.com/oauth/userinfo"
export ATD_TP_OAUTH_CLIENT_ID="atd-console"
export ATD_TP_OAUTH_CLIENT_SECRET="<secret>"
export ATD_CONSOLE_TRUST_PROXY=1
export ATD_LEDGER_KEY="<ledger key>"
node console/dist/main.js --root /srv/product/.atd --host 0.0.0.0 --port 5174
```

TP 回调地址：`${ATD_CONSOLE_PUBLIC_URL}/api/auth/callback`。`ATD_LEDGER_KEY` 只在
控制台服务进程，签名由控制台在 TP 身份审批后执行；代理环境仍不得注入该密钥。

豁免审批流程：

1. 控制台「运行详情 → 豁免」生成一次性链接；CRITICAL 生成两条，发给两位负责人。
2. 负责人打开 `/waiver/<token>`，扫码登录 TP 后确认；控制台记录身份并签名。
3. 控制台自动执行 `check-coverage` 和 `check-gate --gate G4`；`check-coverage` 刷新
   `artifacts/coverage-metrics.json`，A8 评审刷新后 watcher 会自动重跑这两步。
4. Agent 本机用后台任务等待事件：

```bash
node tools/atd/cli.js wait-for-event --run-dir <run> --event waiver_approved \
  --waiver-id <id> --timeout 3600 --json
node tools/atd/cli.js wait-for-gate --run-dir <run> --gate G4 --expect pass \
  --timeout 3600 --json
```

`wait-for-event` 匹配已有或新追加的审计事件，命中退出 0，超时退出 2；它只读，
不加运行锁。会话关闭或宿主不支持后台任务时，回会话说“继续”即可。

链接默认 48 小时、单次使用；重新生成会撤销未使用的旧链接。token 模式下链接端点
返回 `409 link_requires_oauth`。
