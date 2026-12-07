# ATD — 端到端 QA 测试 Agent Harness

ATD 是一个运行在 **Claude Code** 和 **DeepSeek Harness (DSH)** 上的 AI 原生测试设计平台。
它把需求文档与变更转换成可执行、可评审、可追溯的测试资产：测试设计报告、结构化 IR、
测试用例、自动化代码与质量门禁证据。

ATD 的核心原则是职责分离：**代理负责理解与生成，工具平面负责 ID、可追溯性、覆盖率与门禁结论。**
因此质量结果不依赖模型自述，而是由确定性工具计算并可重复验证。

## 为什么选择 ATD

- **从需求到用例**：需求分析 → 覆盖义务 → 测试点 → 用例 → 独立评审 → 测试设计报告。
- **覆盖可审计**：每条覆盖义务都有稳定 ID、处置方式与证据，不依赖代理自报覆盖率。
- **变更可增量**：文档差异 → 语义变更 → 影响分析 → 只重新生成受影响的用例。
- **自动化可落地**：从已批准用例生成 pytest 骨架，支持真实执行与契约执行。
- **人在环**：需求、策略、测试点、用例四个阶段可配置人工确认，控制台逐条批注。
- **双宿主 + 控制台**：Claude Code 插件、DSH 工具/工作流，以及本地 Web 控制台。

## 核心能力

### 全新测试设计

输入需求/设计文档，输出测试设计报告、结构化 IR、覆盖义务台账、测试点与测试用例。
流水线为 A1–A9：需求分析 → 经验检索 → 测试策略 → 测试建模 → 测试点设计 → 模块用例设计
→ 风险探索 → 独立评审 → 文档装配，门禁 G1–G5。

### 变更保障

输入新文档与既有基线，输出文档差异、语义变更、影响分析、增量用例与回归报告，并发布新基线。
门禁 C-G1、C-G4。

### 自动化保障

输入已批准的测试用例，输出自动化设计、pytest 骨架、执行证据与自动化基线。
门禁 E-G1–E-G5；增量场景使用 E-C-G1–E-C-G5。

当前执行面只支持 `common` 场景下的 `pytest-local` 真实执行与 `mock-pytest` 契约执行；
browser、mcp、desktop 场景与 `lingce` 适配器尚未实现。

### 质量控制

- 受治理的覆盖项目录与确定性义务台账；处置分为 `covered`、`point_covered`、
  `not_applicable`、`pending`、`waived`。
- 测试用例遵循 ISO/IEC/IEEE 29119-3 字段与 ISTQB CTAL-TA 九项质量标准。
- G4 采用双推导独立评审；高风险 N/A 需独立进程审批豁免。
- 所有门禁结论由工具平面计算，代理不得自报。

### 文档支持

- Markdown/文本 → 基于章节的 Document IR。
- OpenAPI YAML/JSON → Interface IR（operation、参数、请求/响应 schema、本地 `$ref`、循环引用）。
- PDF、DOCX、XLSX；旧式 `.xls` 由内置 SheetJS 解析，旧式 `.doc` 依赖可选的 `antiword`。
- 二进制文档同样支持 `doc-diff`。无 Python 运行时依赖。

## 工作方式

```
需求 / 变更文档
      │
      ▼
文档解析（Markdown / OpenAPI / PDF / DOCX / XLSX）
      │
      ▼
设计 / 变更 / 自动化流水线
      │
      ▼
测试设计报告 · 测试用例 · 自动化代码 · 门禁证据
      │
      ▼
Claude Code / DSH / 本地 Web 控制台
```

运行数据默认位于 `.atd/projects/<project>/runs/<run>`。代理只写草稿产物，工具平面负责状态迁移、
覆盖率计算与门禁裁定；控制台对运行数据只读。

## 支持的运行环境

| 环境 | 形态 | 入口 |
|---|---|---|
| Claude Code | 插件 | `/atd-test-design:*` 命令 |
| DeepSeek Harness (DSH) | Cordis 插件包 | `atd_*` 工具与分段工作流 |
| 本地浏览器 | Web 控制台 | `/atd-test-design:console` 或 `atd_console` |

DSH 插件当前注册 87 个工具、8 个工作流工具、71 个技能和 2 个 pre-tool-use hook。

## 快速开始

### 环境要求

- Node.js >= 20
- DSH >= `0.2.2-rc.5`（仅 DSH 模式）
- 可选：`pdftotext`（PDF 文本提取）、`antiword`（旧式 `.doc`）

### 构建

```bash
npm ci
node build.mjs --target all --out dist
```

### 安装到 Claude Code

仓库根的 `.claude-plugin/marketplace.json` 把 `dist/claude-code/` 声明为本地 marketplace：

```bash
claude plugin marketplace add ./
claude plugin install atd-test-design@atd-local
```

### 安装到 DSH

```bash
# Web
dsh plugin --profile web add ./dist/dsh

# Desktop：先在 设置 → 插件 中安装本地 dist/dsh，
# 或在支持的情况下使用 desktop profile
dsh plugin --profile desktop add ./dist/dsh
```

### 启动控制台

```bash
/atd-test-design:console
# 或直接运行
node console/dist/main.js --root <productRoot>/.atd
```

## 使用

### 统一入口

`run` 是 Claude Code 的默认入口：先由确定性 Run Router 生成计划，用户确认后再执行，
不需要自己选择全新设计、变更还是自动化。

```bash
/atd-test-design:run docs/prd.md docs/api.yaml --project order
/atd-test-design:run docs/prd.md --project order --automation full
```

查看进度：

```bash
/atd-test-design:status --project order
```

### 三条流水线

| 场景 | 输入 | 主要产出 | 门禁 |
|---|---|---|---|
| 全新测试设计 | 需求/设计文档 | 测试设计报告、IR、测试点、测试用例 | G1–G5 |
| 变更 | 新文档 + 基线 | 文档差异、影响分析、增量用例、回归报告 | C-G1、C-G4 |
| 自动化 | 已批准用例 | 自动化设计、pytest 代码、执行证据、自动化基线 | E-G1–E-G5（增量 E-C-G1–E-C-G5） |

### 常用命令

```bash
# 生成工作流计划
node --import tsx tools/atd/cli.ts plan-workflow --project order --doc docs/prd.md --json

# 查看运行状态
node --import tsx tools/atd/cli.ts run-status --run-dir <run> --json

# 设计/变更门禁
node --import tsx tools/atd/cli.ts check-gate --gate G3 --run-dir <run>

# 自动化门禁
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G2 --run-dir <run> --json

# Case YAML 导入/导出
node --import tsx tools/atd/cli.ts import-cases --source cases/order --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts export-cases --ir <run>/artifacts/test-case-ir.json --out cases/order

# 自动化审批、封存与发布
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase pre-review --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase post-review --json
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --target-root <repo> --dry-run --json
```

自动化开关与证据范围可以在运行创建后调整：`set-automation-profile` 设置启用状态与
full/incremental 范围，`set-assurance-scope` 设置 `assurance_scope`（assurance 或 contract）；
创建运行时也可用 `init-run --assurance-scope assurance|contract` 指定。`import-environment-profile`
导入环境配置。contract 基线发布需显式 `--allow-contract`；发布记录包含 `assurance_scope`
与 `assurance_open`。

完整命令与门禁语义见 [`docs/usage.md`](docs/usage.md) 和
[`docs/automation-commands.md`](docs/automation-commands.md)。

### 控制台

控制台提供工作台、运行、产品、Agent、技能、规则和设置页面：

- 工作台聚合跨运行的待评审、待决策和失败门禁。
- 运行详情包含「概览 / 评审 / 产物 / 门禁 / 豁免 / 日志」。
- 「评审」支持逐条批注与提交；「豁免」只读展示待签/已签记录与签署命令。
- 侧边栏顶部可切换工作区，通过服务端目录浏览器添加产品根目录。
- 运行数据只读；受控写路径经工具面 CLI 完成。控制台不接收、不保存、不回显
  `ATD_LEDGER_KEY`。

详见 [`console/README.md`](console/README.md)。

### 人工评审（HITL）

空间配置位于 `<root>/config.json`（`<root>` 默认 `.atd`）。
需求、策略、测试点、用例四个阶段可分别开启，**默认只开启用例确认**。启用的阶段在技术门禁
通过后进入 `awaiting_review`，由人在控制台批注或确认后继续；代理只返工被标记的条目。
运行中的运行继续使用创建时的 HITL 快照，修改空间配置只影响之后新建的运行。

需要澄清或选择时，编排层用 `ask-decision` 创建决策；答案通过 `answer-decision` 记录
（只接受 `--via cli` 或 `--via console`，两边先答先赢，代理不得自答）。创建阻塞决策后，
代理用 `wait-for-decisions` 后台等待落盘结果，而不是依赖控制台唤醒当前会话。

详细配置、阶段表与命令见 [`docs/usage.md#进度决策与人工评审`](docs/usage.md#进度决策与人工评审)。

## 配置

| 变量 | 作用 |
|---|---|
| `ATD_ALLOWED_ROOTS` | 限制运行目录、基线与工具输出的允许根目录（路径分隔） |
| `ATD_SECURITY_STRICT` | 未配置允许列表时直接拒绝，而不是保持宽松行为 |
| `ATD_LEDGER_KEY` | 对生命周期台账做 HMAC 签名，启用篡改检测 |
| `ATD_PDF_PASSWORD` | 加密 PDF 的 `pdftotext -upw` 密码 |
| `ATD_REDACTION_PATTERNS` | 自定义 secrets/PII 脱敏模式 |
| `ATD_CONSOLE_WORKSPACES` | 覆盖控制台工作区列表路径（默认 `~/.atd-console/workspaces.json`） |
| `DSH_ATD_NODE` | DSH 宿主中启动控制台所用的 Node 可执行文件 |

更多安全语义见 [`docs/usage.md#安全`](docs/usage.md#安全)。

## 项目结构

```
runtime/                  契约、profile、能力、适配器
orchestration/dag/        业务 DAG（first-design、change）
tools/atd/                确定性工具平面及测试
schemas/                  JSON Schema
skills/                   过程性技能及注册表
coverage/                 覆盖项目录
rules/                    global/domain/project/user 规则
methods/                  测试方法源与生成的 catalog.json
experience/               经验资产
packaging/                Claude Code 与 DSH 打包模板
console/                  本地 Web 控制台
conformance/              夹具与不变量
evaluation/               黄金数据集、阈值、评估框架
docs/                     使用参考与格式文档
build.mjs                 生成 dist/claude-code 和 dist/dsh
```

## 开发与测试

```bash
npm run typecheck
npm run test:atd
npm --prefix console test
npm --prefix console/web test
node build.mjs --target all --out dist
```

## 文档

- [`docs/usage.md`](docs/usage.md)：运行模型、完整命令、生命周期、覆盖义务与人工评审。
- [`docs/asset-formats.md`](docs/asset-formats.md)：JSON / YAML / Markdown 资产格式。
- [`docs/automation-commands.md`](docs/automation-commands.md)：自动化命令与门禁语义。
- [`console/README.md`](console/README.md)：控制台页面、API、工作区与写入边界。
- [`packaging/dsh/README.md`](packaging/dsh/README.md)：DSH 插件包、profile 与已注册工具。
- [`evaluation/README.md`](evaluation/README.md)：黄金数据集与评估方式。
- [`ROADMAP.md`](ROADMAP.md)：后续计划与已知限制。

## 已知限制

- 自动化执行仅支持 `common` 场景的 `pytest-local` / `mock-pytest`；browser、mcp、desktop
  与 `lingce` 适配器尚未实现。
- `publish-automation-code` 只复制代码到目标目录，不做 git 提交。
- 旧式 `.doc` 需要系统安装 `antiword`；纯图片 PDF 未实现 OCR。
- DSH 的模型驱动工作流端到端运行仍需在目标环境验证；工具、技能与 profile 组合已通过
  `apply()` 验证。
