# ATD 自动化测试保障（Automation Assurance）设计

日期：2026-12-05
状态：待评审草案（统一入口版；等待实施计划）
范围：在 ATD 双宿主插件中新增“自动化测试设计、生成、调试、执行与证据回灌”能力。移植 `cospowers-test` 的自动化业务链路，但以 ATD 的确定性工具平面、IR 产物总线和门禁架构为主。

> 注：本文的产品定位与非目标（尤其 §1、§3 中“不生成也不执行测试代码”）已被
> `2026-12-07-atd-qa-harness-positioning-design.md` 取代；正文保留为历史记录。

## 1. 意图与背景

ATD 当前是“验收测试设计与变更保障”插件：产出测试设计文档、结构化 IR、可追溯性、覆盖义务台账和质量门禁证据。它明确把“生成或执行测试代码、浏览器/App 自动化”列为非目标（见 `2026-12-04-atd-dual-host-plugin-design.md` 第 3 节）。

`cospowers-test` 已经跑通了另一条链路：

```text
需求澄清 → 方案设计（含 03 自动化测试设计） → 用例生成（Case YAML v2）
        → 自动化用例生成/调试（pytest + lingce） → 执行 → 入库审核
```

它有几项很专业的领域设计：

- **能力优先**：自动化设计先盘点 `ENV / DATA / OPS / CHK / FI / CLN` 六类能力，再决定用现成接口、关键字还是新工具。
- **反编造接口**：API 类能力必须能指回接口文档中的 API ID，路径/方法/字段抄原文。
- **用例与关键字显式绑定**：Case YAML v2 的 `x-auto-keyword` 把设计、关键字实现、pytest 生成串到同一条链上。
- **逐用例状态**：`manifest.json` 记录每条用例的生成/调试状态、测试床、场景、trace 和失败归因。
- **分片 + 子代理池**：代码生成和调试可以并行，且有 CAS 认领。
- **失败归因与调试记忆**：`environment / case_defect / sut_bug / capability_missing / other`，并有运行时记忆和已通过用例参考。

但它的控制面不适合直接搬进 ATD：

- **文档即契约**：03 文档是 Markdown 表格，靠 agent 解析，容易漂移。
- **双状态源**：`flowdata` 任务状态 + `manifest.json` + 报告目录需要不断对账。
- **执行结果自报**：agent 写 manifest，没有独立的执行摄入与校验。
- **门禁偏软**：自动化阶段“有执行结果即可，失败不拦”。
- **缺少封存与溯源**：代码哈希、引擎版本、环境指纹、报告哈希没有形成证据链。
- **没有三层覆盖**：设计覆盖、自动化覆盖、执行覆盖没有打通。
- **Python/lingce 强耦合**：与 ATD 刚完成的 Node-only 工具平面方向冲突。

本设计的目标是：**保留 cospowers 的自动化业务抽象，用 ATD 的控制面和信任模型重新承载它。**

## 2. 已确认的决策

来自与需求方的讨论：

1. **自动化边界：全链路 + 实时场景。**
   - 做：自动化设计 → 代码生成/关键字实现 → 调试 → 执行 → 报告/门禁 → 变更增量。
   - 做：`browser / common / mcp / desktop` 四类实时场景驱动。
2. **执行引擎：适配器 + lingce/pytest。**
   - 核心保持 Node/TS。
   - Python、pytest、lingce 只出现在沙箱执行适配器里。
   - 先实现 `pytest-local`，再实现 `lingce-pytest`。
3. **用例模型：ATD IR 唯一真相。**
   - `test-case-ir` 是唯一用例真相。
   - Case YAML v2 只作为单向导入/导出格式，不维护双写。
4. **（需求方未指定、由本设计作出的调用）**
   - 自动化是**可选能力剖面**，新增可组合子工作流，不改 A1–A9 / G1–G5 / C1–C7。
   - 不引入 `flowdata`、`.testpowers/` 或第二套状态机。
   - `cospowers-test` 只作为只读参考实现，不作为运行时依赖。
   - 文档（03 自动化测试设计）由 IR 渲染，不再作为机器契约。
   - 代码生成采用“确定性脚手架 + 代理填实现”，不做纯 LLM 自由生成。
   - 执行结果只能由工具平面摄入，代理不得自报通过。
5. **代码根：受控暂存工作区。**
   - 代码/关键字在 run 目录下的 staging workspace 生成、校验、执行。
   - E-G5 通过后才发布回目标仓库；发布前目标仓库不受影响。
6. **执行沙箱：本地子进程 + 预装运行时。**
   - `pytest-local` 使用独立工作目录 + 子进程；Python/pytest/lingce 由用户预装。
   - 本地子进程不是强沙箱；该限制在安全边界和验收中显式记录，后续可替换为容器/远程 provider。
7. **手工高风险策略：分层。**
   - `CRITICAL` 义务没有自动化时必须人工 waiver。
   - `HIGH` 义务允许 `manual` 作为一等处置，但必须记录人工执行证据和责任人。
8. **P4 环境：暂无真实环境，先用模拟 provider。**
   - P4 以 `mock-pytest` / `mock-scene` provider 验证适配器契约、执行摄入和门禁。
   - 真实 `browser / mcp / desktop` 环境联调移到 P4.5 或 P5，作为独立验收。
9. **入口：统一入口 + 可组合子工作流。**
   - 用户只面对 `/atd-test-design:run`，不需要区分首次、更新、自动化。
   - 内部保留 `first-design / change / automation / automation-change` 四个子 DAG。
   - 由确定性 Run Router 生成 `workflow-plan-ir`，有歧义时让用户确认。
   - 不做单一巨型 DAG；统一的是入口和呈现，不是门禁与图结构。
10. **存量 YAML：仓库源 + run 导入 JSON。**
    - 存量 Case YAML v2 不改写；每次运行由 `import-cases` 导入成 run 内的 `test-case-ir.json`。
    - 仓库 YAML 是源格式；run JSON 是规范化真相，只读、由工具生成。
    - 缺失 ATD 字段不编造；走 `legacy-yaml` profile，标记 `publish_eligible: false`，完成映射后才能发布 v2 基线。
    - 同一用例集只允许一个可写来源；双写报 `E_DUAL_SOURCE`。

## 3. 目标、非目标、反目标

### 3.1 目标

1. 从已批准的 `test-case-ir.json`、`interface-ir.json`、`strategy-ir.json` 生成：
   - 自动化能力清单与用例绑定（`automation-design-ir`）；
   - 自动化规划（`automation-plan-ir`）；
   - 可执行代码骨架与关键字注册表；
   - 执行证据与三层覆盖。
2. 工具平面是以下事实的唯一裁决者：ID、schema 校验、追溯、覆盖、门禁、生命周期、代码清单、执行结果摄入。
3. 支持实时场景驱动：`browser / common / mcp / desktop`，并把场景能力、环境、测试床、凭据引用纳入统一 IR。
4. 建立**三层覆盖**：`designed → automated → verified`。每条覆盖义务都能回答“设计了没有、自动化了没有、执行证明没有”。
5. 支持变更增量：只重新生成/执行受影响的用例、关键字和代码；未受影响资产按哈希验证保持不变。
6. 双宿主可用：Claude Code 命令/子代理、DSH 工具/工作流、控制台视图。
7. 与现有 ATD 资产、门禁、生命周期、黄金评估、conformance 兼容；自动化关闭时行为与今天完全一致。
8. 所有执行证据可复核：代码哈希、环境指纹、引擎版本、报告哈希、生成代理和时间戳封存。

### 3.2 非目标

- 不把 `cospowers-test` 的 `flowdata` 服务、存储、状态机、`.testpowers/` 目录搬进 ATD。
- 不把自动化变成首次设计的必经阶段；没有自动化需求的项目继续只跑 A1–A9。
- 不做多用户、远程执行平台、RBAC 或 SaaS 多租户。
- 不做生产环境发布或变更执行；自动化只面向测试环境。
- 不做纯人工用例的自动“补全”；没有自动化绑定的用例保持手工。
- 不在本期实现自研 Node 执行器；执行统一走适配器。
- 不把模型判断当作通过证据；模型只生成草稿和解释，裁决归工具。

### 3.3 反目标

- 出现两个真相源（IR + manifest + 文档互相覆盖）。
- 门禁在“全部用例失败”时仍然通过。
- 用隐藏 `skip` / `xfail` / 空断言把失败变绿。
- 生成代码携带明文密钥、未授权网络地址或危险系统调用就进入执行环境。
- 执行结果由代理自报、无法追溯到具体代码哈希和环境。
- 调试循环无上限，或失败被静默吞掉。
- 为了自动化而破坏现有设计流水线、黄金评估和双宿主语义。

## 4. 约束

- **运行时不倒挂**：核心工具平面 Node >= 20；不得 import Python。
- **适配器边界**：Python/pytest/lingce 只能在 `tools/atd/adapters/` 或等价隔离目录中调用，通过 CLI/子进程契约通信。
- **现有契约不变**：`A1–A9`、`G1–G5`、`C1–C7`、`C-G4`、`test-case-ir` 必填字段、golden dataset 默认不变；新增字段必须向后兼容。
- **产物生命周期**：自动化产物同样走 `draft → validating → review_pending → approved → published`，并受哈希封存和不可变基线约束。
- **安全边界**：继续使用 `ATD_ALLOWED_ROOTS`、pre-tool-use 路径守卫、`redact`、`ATD_LEDGER_KEY`；执行适配器必须运行在受控工作区。
- **参考实现只读**：`cospowers-test` 的脚本、prompt、模板可以作为输入复制/改写，但 ATD 不依赖其安装、不读取其 `.testpowers/` 状态。
- **Schema 版本**：新增 IR 使用独立 `$id` 和 `schema_version`；对 `test-case-ir` 的扩展用可选字段，不升 major。

## 5. 总体架构

```text
宿主适配层
  Claude Code commands / subagents      DSH tools / workflows
                    │
编排层
  DAG 调度 · run state · decision loop · capability profile
                    │
代理层（只写草稿）
  automation-designer · code-generator · keyword-implementer
  debugger · execution-analyst · automation-reviewer
                    │
产物总线
  IR + JSON Schema + content_hash + audit.jsonl
                    │
确定性工具平面（Node/TS）
  校验 · ID · 追溯 · 覆盖 · 门禁 · 生命周期 · 代码清单 · 执行摄入
                    │
执行适配器（沙箱、可插拔）
  pytest-local · lingce-pytest · noop
                    │
环境 / 测试床 / 被测系统（SUT）
```

### 5.1 能力剖面

`run.json` 增加可选字段 `capability_profile`：

```json
{
  "capability_profile": {
    "automation": {
      "enabled": true,
      "scope": "full",
      "scenes": ["common", "mcp", "browser", "desktop"],
      "execution_adapter": "lingce-pytest"
    }
  }
}
```

- 缺省 `automation.enabled = false`，现有运行完全不受影响。
- `scope` 取 `design-only | code-only | full`；本期实现 `full`。
- 适配器选择必须与 `runtime/capabilities` 中的宿主能力和已安装 provider 一致；不一致时 fail closed。

### 5.2 分层职责

| 层 | 负责 | 不负责 |
|---|---|---|
| 宿主适配层 | 命令、工具注册、子代理、工作流、hook | 业务判定 |
| 编排层 | DAG 计划、并行、修复循环、人工决策 | 写产物、算门禁 |
| 代理层 | 生成/解释/调试草稿 | 自报通过、写状态、改门禁 |
| 工具平面 | 校验、裁决、封存、摄入、审计 | 生成语义内容 |
| 执行适配器 | 执行、采集原始报告、场景会话 | 判定通过、写 ATD 账本 |

### 5.3 运行拓扑与统一入口

入口统一为一个：`/atd-test-design:run <docs...>`。用户不需要选择 first-design / change / automation；Run Router 根据项目状态生成计划。

- **一个交付周期一个 run**：`run.json.workflow_plan` 记录按顺序执行的 step（`first-design` / `change` / `automation` / `automation-change`）。
- **首次**：没有 baseline → `first-design` step；启用自动化时追加 `automation` step。
- **更新**：有 baseline 且文档哈希变化 → 新建 run，step 从 `change` 开始；启用自动化时追加 `automation-change`。
- **只做自动化**：baseline 存在、文档未变、`automation=full` → 若设计 run 仍未封存，在同一 run 追加 `automation` step；若已封存，新建 linked automation run，`run.json.upstream` 记录 `{run_id, test_case_ir_hash, interface_ir_hash, baseline_id?}`。
- **进行中**：从 `workflow_plan.current_step` 继续，不新建 run。
- **不猜**：无法判定时发 decision，让用户在 `[首次] [更新] [只做自动化] [取消]` 中选；代理不得替用户选。
- **子工作流不变**：每个 step 使用自己的子 DAG 和门禁；`run.json.dag` 保留为第一个 step 的 DAG 以兼容旧代码，`workflow_plan` 是新运行的计划真相。旧 run 没有 `workflow_plan` 时按原 `dag` 行为执行。
- **用例来源**：如果项目已有 Case YAML，Run Router 在计划中插入 `import-cases` 预处理；导入产物是 run 的 `test-case-ir.json` 和 `import-report-ir.json`。导入是工具步骤，不是子工作流。
- 自动化基线按 run 封存；代码根 `code_root` 记录在 `automation-plan-ir`，一次自动化 run 只对应一个代码根（多模块/多服务通过多个 run 或多个 `code_root` 字段扩展，本期先单根）。
- **staging workspace**：`code_root` 指向 run 目录下的受控暂存工作区（例如 `<run>/workspace/code/`），生成、校验、执行都在这里；目标仓库在 E-G5 前保持不变。
- **发布**：E-G5 通过后，`publish-automation-code` 按 `code-manifest` 把文件复制/提交到目标仓库，并重新计算目标哈希；发布记录写入审计和基线。发布失败不回滚已验证产物，但基线标记 `publish_failed`。

### 5.4 Run Router 与工作流计划

Run Router 是确定性工具，不是 agent，也不调用模型。

输入：

- `project_id`、文档路径和哈希；
- 现有 baseline 和 run；
- 当前 run 状态（`workflow_plan.current_step`、门禁）；
- `automation` 能力剖面（`off` / `auto` / `full`）；
- 可选的 `--intent` 覆盖（`auto | design | change | automation`）。

输出：`workflow-plan-ir.json`（见 §6.0），包含：

- 检测到的事实（baseline、文档变化、automation profile、进行中的 run）；
- `intent` 和按顺序的 `steps[]`；
- 每一步的 `enabled` 和 `reason`；
- 是否需要用户确认（`confirmation.required`）。

规则：

- 相同输入产生相同计划；`plan_id` 由规范化输入哈希生成。
- 路由器只做规划，不写门禁、不执行 step、不生成业务产物。
- 有歧义时 `confirmation.required = true`，由 decision loop 让用户确认；确认后才创建/推进 run。
- 显式 `--intent` 优先于自动推断，但仍要过 schema 校验和门禁。
- 路由器不绕过任何子 DAG 的门禁；它只决定“跑哪些 step、按什么顺序”。

## 6. 数据模型

所有 IR 都遵循 `artifact-envelope.schema.json` 的外层字段（`artifact_type`、`artifact_version`、`generated_at`、`generator`、`content_hash` 等）。以下只列业务字段。

### 6.0 `workflow-plan-ir.schema.json`

统一入口的计划产物。

```json
{
  "artifact_type": "workflow_plan_ir",
  "plan_id": "PLAN-...",
  "project_id": "order",
  "intent": "first-design | change | automation | resume | noop",
  "detected": {
    "baseline": { "id": "BL-...", "path": "..." },
    "doc_changes": ["docs/prd.md"],
    "automation_profile": "off | auto | full",
    "existing_run": "RUN-..."
  },
  "steps": [
    { "step_id": "S1", "kind": "first-design", "dag": "first-design", "enabled": true, "reason": "no baseline" },
    { "step_id": "S2", "kind": "automation", "dag": "automation", "enabled": true, "reason": "automation=full" }
  ],
  "confirmation": { "required": true, "decision_id": null },
  "created_at": "2026-12-05T10:00:00+08:00"
}
```

规则：

- `steps` 顺序即执行顺序；`enabled=false` 的 step 保留为“计划过但未启用”，用于解释为什么不跑。
- `intent=resume` 时，`steps` 从 `current_step` 开始标记；已完成的 step 标 `status: completed`。
- `plan_id` 由 `project_id + baseline + 文档哈希 + automation_profile + intent` 规范化哈希生成；同一输入可复现。
- `confirmation.decision_id` 指向 decision loop 的记录；用户确认前不创建 run、不执行。
- 旧 run 没有这个 IR 时，按 `run.json.dag` 和现有命令执行；不强制迁移。

### 6.1 `automation-design-ir.schema.json`

自动化能力清单与用例绑定。

```json
{
  "artifact_type": "automation_design_ir",
  "capabilities": [
    {
      "capability_id": "AUTO-OPS-7f3a2c91",
      "kind": "ENV | DATA | OPS | CHK | FI | CLN",
      "name": "create order",
      "purpose": "为订单用例构造已支付订单",
      "interface_refs": [
        { "operation_id": "createOrder", "method": "POST", "path": "/api/orders", "source_doc": "interface-ir.json" }
      ],
      "keyword_ref": "KW-order-checkout-create",
      "implementation_status": "available | to_wrap | to_develop | needs_product_support",
      "source_refs": [],
      "case_ids": ["TC-ORDER-001"]
    }
  ],
  "bindings": [
    {
      "case_id": "TC-ORDER-001",
      "section": "preconditions | steps | postconditions",
      "step_index": 1,
      "capability_ids": ["AUTO-OPS-7f3a2c91"]
    }
  ],
  "unresolved": [
    { "case_id": "TC-ORDER-002", "reason": "missing_interface", "detail": "..." }
  ]
}
```

规则：

- `capability_id` 由工具确定性生成：`AUTO-<KIND>-<hash12>`；输入为用户可见的能力名称、类型和来源用例集合。原始人类可读编号（如 `OPS-01`）保存在 `legacy_id`，只用于展示和导入。
- 每个 `OPS/CHK` 能力至少有一个真实来源：`interface_refs` 命中 Interface IR，或 `keyword_ref` 命中 `keyword-ir`。两者都没有时，`implementation_status` 只能是 `to_develop` 或 `needs_product_support`，不能是 `available`。
- 每个 `binding` 必须引用存在的 `case_id` 和 `capability_id`；工具拒绝悬空引用。
- `unresolved` 不允许静默忽略；E-G1 会按风险层阻断或要求人工决策。

### 6.2 `automation-plan-ir.schema.json`

把用例映射到代码目标、环境、场景和分片。

```json
{
  "artifact_type": "automation_plan_ir",
  "code_root": "workspace/code",
  "target_root": "/abs/path/to/project",
  "items": [
    {
      "case_id": "TC-ORDER-001",
      "code_artifact": "tests/order/test_create_order.py",
      "target_path": "tests/order/test_create_order.py",
      "language": "python",
      "framework": "pytest",
      "env_type": "order-test",
      "testbed": "tb-order-01",
      "scenes": ["common", "mcp"],
      "keyword_ids": ["KW-order-checkout-create"],
      "shard_id": "shard-003",
      "depends_on": []
    }
  ],
  "shards": [
    { "shard_id": "shard-003", "module": "order", "env_type": "order-test", "case_ids": ["TC-ORDER-001"] }
  ]
}
```

规则：

- `code_artifact` 由工具按模板和用例元数据确定性生成；代理不得自选路径绕过清单。
- `code_root` 必须是 run 目录下的暂存工作区，且在 `ATD_ALLOWED_ROOTS` 内；工具拒绝写到 `target_root` 或任意绝对路径。生成/校验/执行阶段只写 `code_root`。
- `target_path` 只用于 E-G5 发布；发布前目标仓库不受影响。
- 分片以模块、`env_type`、测试床为稳定输入，输出可复现；同一输入的分片结果与顺序一致。
- `scenes` 只能取适配器声明的能力集合；未声明的场景在规划阶段就报 `unsupported_scene`。

### 6.3 `keyword-ir.schema.json`

关键字注册表与实现状态。

```json
{
  "artifact_type": "keyword_ir",
  "keywords": [
    {
      "keyword_id": "KW-order-checkout-create",
      "signature": "async def create_order(lingce, payload: dict) -> dict",
      "path": "keywords/order/checkout/create.py",
      "namespace": "order",
      "status": "missing | scaffolded | implemented | verified | failed",
      "origin": "existing | generated",
      "implementation_hash": "sha256:...",
      "case_ids": ["TC-ORDER-001"],
      "source_refs": []
    }
  ]
}
```

规则：

- `path` 必须符合项目约定（`keywords/<namespace>/<domain>/<module>.py`），由工具校验。
- `implemented` 需要 `implementation_hash`；`verified` 还需要至少一次执行证据。
- UI 定位/点击/输入/滚动/等待不进入关键字注册表。
- 关键字只能被 `automation-plan-ir` 中声明的用例引用；未被引用的关键字不生成。
- **播种（seeding）**：E2 必须先从现有项目发现关键字并写入 `keyword-ir`（`origin: existing`），再做缺口分析。发现方式由适配器提供：优先用 `lingce schema -t keyword` 的注册表视图；没有适配器时扫描项目配置中的 `keyword_paths` 和 `keywords/` 目录，记录签名、路径和哈希。只把 `origin: generated` 的关键字交给 E6 实现。
- 已有关键字如果签名或哈希变化，工具标记 `stale` 并要求重新验证，不静默复用。

### 6.4 `environment-profile-ir.schema.json`

环境和测试床的统一描述。**只允许凭据引用，不允许明文秘密。**

```json
{
  "artifact_type": "environment_profile_ir",
  "env_types": ["order-test"],
  "default_env_type": "order-test",
  "testbeds": [
    {
      "name": "tb-order-01",
      "env_type": "order-test",
      "variables": { "base_url": "https://...", "tenant": "qa-01" },
      "secret_refs": ["ORDER_API_TOKEN"],
      "capabilities": ["common", "mcp"]
    }
  ],
  "executors": [
    {
      "name": "cs-01",
      "http_base_url": "http://...",
      "token_ref": "CS_TOKEN",
      "headless": true
    }
  ],
  "mcp_endpoints": ["http://..."],
  "redaction": { "mode": "secrets" }
}
```

规则：

- `variables` 只放非敏感值；敏感值放 `secret_refs`，运行时由适配器从环境变量/密钥管理读取。
- 工具在写入前执行 `redact`；发现明文 secret/PII 时按 `--block-on-redactions` 语义阻断。
- 环境指纹（用于执行证据）由工具对规范化后的 profile 计算，不包含秘密值。
- **权威源**：ATD 的 `environment-profile-ir` 是唯一权威。lingce 的 `configs/*.yaml` 是适配器投影：首次导入时从现有 configs 生成 profile（只读、记录来源哈希），之后由工具从 profile 生成/校验投影，**不回读覆盖 profile**。手工改 lingce 配置视为漂移，由 preflight 报告并要求重新导入。
- `secret_refs` 的解析后端按优先级：进程环境变量（默认）→ 项目密钥文件（路径在 profile 中声明）→ 适配器提供的密钥管理。任何一层都不允许把明文写回 IR 或日志。

### 6.5 `code-manifest.schema.json`

代码资产清单与封存。

```json
{
  "artifact_type": "code_manifest",
  "artifacts": [
    {
      "path": "tests/order/test_create_order.py",
      "language": "python",
      "framework": "pytest",
      "content_hash": "sha256:...",
      "generated_by": { "agent_id": "code-generator", "run_id": "...", "model_profile": "automation-code" },
      "source_case_ids": ["TC-ORDER-001"],
      "keyword_ids": ["KW-order-checkout-create"],
      "dependencies": ["lingce", "pytest"],
      "status": "scaffolded | generated | validated | verified"
    }
  ]
}
```

规则：

- 每个代码文件必须有 `content_hash`；验证和执行都按哈希绑定。
- `generated_by` 记录生成代理、运行和模型档；人工修改需要记录 `edited_by` 并更新哈希。
- `status: verified` 需要执行证据引用。

### 6.6 `preflight-report-ir.schema.json`

环境预检结果。

```json
{
  "artifact_type": "preflight_report_ir",
  "env_fingerprint": "sha256:...",
  "checks": [
    { "check": "executor_reachable", "status": "pass | fail | skipped", "detail": "..." },
    { "check": "scene_capability", "scene": "browser", "status": "pass", "detail": "..." },
    { "check": "secret_resolved", "name": "ORDER_API_TOKEN", "status": "pass" }
  ],
  "blocking": ["executor_reachable"]
}
```

规则：预检失败不得进入执行；`blocking` 非空时 E-G3 直接阻断。

### 6.7 `execution-report-ir.schema.json`

一次或多次执行的规范化结果。

```json
{
  "artifact_type": "execution_report_ir",
  "runs": [
    {
      "run_id": "RUN-20261205-4b1c9e",
      "adapter": "lingce-pytest",
      "adapter_version": "x.y.z",
      "engine": "pytest",
      "engine_version": "8.x",
      "env_fingerprint": "sha256:...",
      "code_manifest_hash": "sha256:...",
      "started_at": "2026-12-05T10:00:00+08:00",
      "finished_at": "2026-12-05T10:03:12+08:00",
      "results": [
        {
          "case_id": "TC-ORDER-001",
          "code_artifact": "tests/order/test_create_order.py",
          "status": "passed | failed | skipped | error | blocked",
          "duration_ms": 1200,
          "failure_category": "environment | case_defect | sut_bug | capability_missing | code_defect | other | null",
          "retry_of": null,
          "evidence": [
            { "kind": "report", "path": "lingce-report/..../report.html", "hash": "sha256:..." },
            { "kind": "log", "path": "...", "hash": "sha256:..." }
          ]
        }
      ],
      "artifacts": [
        { "kind": "report", "path": "...", "hash": "sha256:..." }
      ]
    }
  ]
}
```

规则：

- **写入协议**：代理只修改工作区文件（代码/关键字实现）并提交草稿 findings；`code-manifest`、`keyword-ir`、`execution-report-ir` 由工具平面重新计算哈希、解析原始结果后写入。代理不得直接写这些 IR，也不得写 `run.json` 或门禁。
- 只有工具平面的 `record-execution` 能写 `execution-report-ir`；适配器输出原始数据，工具解析、规范化、哈希。
- **失败归因裁决**：debugger 可以提出 `failure_category` 假设并附证据，但最终值由工具平面的 `triage-execution` 按确定性规则裁决（预检阻断、环境错误标记、断言失败 vs 异常、skip 原因、重试结果），并写入 `classified_by: tool_plane`。无法裁决时保留 `other` 并阻断 E-G3，要求人工决策。
- 每条结果必须能追溯到 `code_manifest_hash` 和 `env_fingerprint`。
- `skipped` 需要 `skip_reason`；无理由的 skip 在 E-G3 阻断。
- 失败结果必须有 `failure_category`；未归因的失败在 E-G3 阻断。
- 为兼容现有 `execution-report` 消费者，`classified_by` 是新增可选字段，不改变必填字段集合。

### 6.8 `automation-review-report.schema.json`

独立评审结论。沿用现有 `review-report` 的结构，增加自动化专属检查：

- 断言强度（是否只断言状态码、是否自比断言、是否恒真）。
- 隔离与幂等（数据前缀、清理、并发安全）。
- 隐藏 skip/xfail/空测试。
- 关键字复用与内联逻辑。
- 环境依赖与硬编码。
- 覆盖义务证据是否来自执行而非自报。

### 6.9 `automation-coverage-ir.schema.json`

三层覆盖台账。

```json
{
  "artifact_type": "automation_coverage_ir",
  "obligations": [
    {
      "obligation_id": "COB-FUNCTIONAL-...",
      "risk_level": "HIGH",
      "designed": true,
      "automated": true,
      "verified": true,
      "case_ids": ["TC-ORDER-001"],
      "code_artifacts": ["tests/order/test_create_order.py"],
      "execution_evidence": ["RUN-20261205-4b1c9e/TC-ORDER-001"],
      "disposition": "covered | waived | not_applicable | pending"
    }
  ],
  "summary": { "designed": 0.98, "automated": 0.82, "verified": 0.71 }
}
```

规则：

- `designed` 来自现有覆盖义务台账与测试点/用例。
- `automated` 来自 `automation-plan-ir` + `code-manifest` + `keyword-ir`。
- `verified` 来自 `execution-report-ir` 中通过且证据完整的执行结果。
- `verified` 的判定口径：同一义务下，**至少一条**覆盖用例为 `passed` 且证据完整，且**没有未处置的** `failed` 覆盖用例。`skipped`、`blocked`、`flaky` 不计入 `verified`；环境失败在重试通过前也不算。
- 手工用例：用例上的 `automation_disposition: manual` 不进入 `automated` 分子，但保留在分母并单列 `manual`。
- `CRITICAL` 义务的 `verified=false` 必须有合法 waiver；`HIGH` 义务可以是 `manual` + 人工执行证据 + 责任人，否则 E-G4/E-G5 阻断。

### 6.10 可自动化判定与分母口径

`test-case-ir` 增加可选字段 `automation_disposition`：

- `auto`：可自动化。
- `manual`：人工执行，必须带 `reason`。
- `not_applicable`：不适用自动化，必须带 `reason` 和人工批准记录。

确定性判定规则（工具执行，代理只能建议）：

1. 用例的每个 `OPS/CHK` 绑定都有 `available` 或 `to_wrap` 能力 → 可以 `auto`。
2. 只要存在 `needs_product_support`、缺失接口或未声明场景 → 默认 `manual`，除非人工批准改为 `auto` 并附补偿验证。
3. `not_applicable` 只能由人工 decision 批准，代理不得自填。
4. 未标记的已批准用例默认 `auto`，但 E-G1 会重新校验能力来源；校验失败降级为 `manual` 并记录原因。

分母口径：

- 设计覆盖分母不变（全部义务）。
- 自动化覆盖分母 = `auto` 用例 + 已批准 `manual` 的高风险用例；`not_applicable` 单列并从自动化分母排除，但必须有批准记录。
- `CRITICAL` 义务没有自动化时必须人工 waiver；`HIGH` 义务允许 `manual` 作为一等处置，但必须记录人工执行证据、执行人、责任人和时间。`manual` 证据由人工通过 decision loop 登记，代理不得代填。

### 6.11 `import-report-ir.schema.json`

存量 Case YAML 导入的记账产物。

```json
{
  "artifact_type": "import_report_ir",
  "import_id": "IMP-...",
  "source_format": "case-yaml-v2",
  "source_root": "cases/order",
  "importer_version": "1.0.0",
  "profile": "legacy-yaml",
  "summary": { "total": 42, "mapped": 42, "defaulted": 12, "unresolved": 8, "ambiguous": 2 },
  "files": [
    {
      "source_path": "cases/order/TC_ORDER_001.yaml",
      "source_hash": "sha256:...",
      "case_id": "TC-ORDER-001",
      "status": "mapped | defaulted | unresolved | ambiguous | skipped",
      "mapped_fields": ["title", "preconditions", "steps", "automation_bindings"],
      "defaulted_fields": ["version", "status"],
      "unresolved_fields": ["test_point_ids", "requirement_ids"],
      "warnings": []
    }
  ],
  "unresolved": [
    { "case_id": "TC-ORDER-001", "field": "test_point_ids", "reason": "not_in_source" }
  ]
}
```

规则：

- 只做确定性默认（`version: 1`、`status: draft`、`source_refs` 从路径生成）；语义字段（`design_method`、`test_point_ids`、`requirement_ids`）缺失时进 `unresolved`，不编造。
- `test-case-ir` 增加可选字段：`source_format`、`legacy_case_code`、`legacy_priority`、`legacy_test_type`、`import_profile`、`unresolved_fields`。`import_profile: legacy-yaml` 时，`test_point_ids` / `requirement_ids` / `design_method` 在 schema 中改为可选。
- `source_hash` 绑定源文件；源 YAML 变化后必须重新导入，run 内旧 IR 不自动更新。
- `profile: legacy-yaml` 使 run 标记 `publish_eligible: false`；完成 `map-legacy-cases` 映射后才可发布 v2 基线。
- 同一用例集同时存在 YAML 和 JSON 且内容不一致 → `E_DUAL_SOURCE`，拒绝继续。

## 7. 流水线 DAG 与门禁

### 7.1 子工作流与组合

内部保留四个可组合的子工作流，各自独立定义、独立门禁、独立测试：

- `first-design`（A1–A9）
- `change`（C1–C7）
- `automation`（E1–E12）
- `automation-change`（E-C1–…）

`workflow-plan-ir` 决定组合顺序；不做单一巨型 DAG。`automation` 子工作流消费已批准的首次设计产物，不修改 A1–A9；`automation-change` 消费变更 run 和旧自动化基线，不修改 C1–C7。

新增 `orchestration/dag/automation.yaml`：

```yaml
id: automation
version: 1.0.0
description: 自动化测试设计、生成、执行与证据回灌。
nodes:
  - id: E1
    name: automation-design
    agent: automation-designer
    depends_on: []
    outputs: [automation-design-ir.json]
    gate_after: E-G1
  - id: E2
    name: capability-resolution
    agent: tool-plane
    depends_on: [E1]
    outputs: [automation-design-ir.json, keyword-ir.json]
  - id: E3
    name: automation-plan
    agent: tool-plane
    depends_on: [E2]
    outputs: [automation-plan-ir.json, automation-coverage-ir.json]
    gate_after: E-G1
  - id: E3.5
    name: environment-profile
    agent: automation-designer
    depends_on: [E1]
    outputs: [environment-profile-ir.json]
  - id: E4
    name: scaffold
    agent: tool-plane
    depends_on: [E3]
    outputs: [code-manifest.json]
  - id: E5
    name: code-generation
    agent: code-generator
    depends_on: [E4]
    parallel_group: modules
    fan_out: by_module
    outputs: [code-manifest.json]
  - id: E6
    name: keyword-implementation
    agent: keyword-implementer
    depends_on: [E4]
    parallel_group: keywords
    outputs: [keyword-ir.json]
  - id: E7
    name: code-validation
    agent: tool-plane
    depends_on: [E5, E6]
    outputs: [code-manifest.json]
    gate_after: E-G2
  - id: E8
    name: environment-preflight
    agent: tool-plane
    depends_on: [E3.5, E7]
    outputs: [preflight-report-ir.json]
  - id: E9
    name: execution
    agent: execution-adapter
    depends_on: [E8]
    outputs: [execution-report-ir.json]
    gate_after: E-G3
  - id: E10
    name: failure-triage
    agent: debugger
    depends_on: [E9]
    outputs: [execution-report-ir.json, code-manifest.json]
  - id: E11
    name: automation-review
    agent: automation-reviewer
    depends_on: [E10]
    outputs: [automation-review-report.json]
    gate_after: E-G4
  - id: E12
    name: seal-and-publish
    agent: tool-plane
    depends_on: [E11]
    outputs: [baseline manifest, publish record]
    gate_after: E-G5
repair_loop:
  after: E11
  max_rounds: 2
  targets: [E7, E8, E10]
  gate: E-G4
```

### 7.2 门禁

| 门禁 | 位置 | 通过条件 |
|---|---|---|
| `E-G1` | E1/E3 后 | 每条可自动化用例都有能力绑定；`OPS/CHK` 能力有真实来源；无悬空引用；高风险用例无 `unresolved`；`scenes` 均在适配器能力内。 |
| `E-G2` | E7 后 | 所有计划内代码目标存在且哈希入清单；`validate-code` 通过（语法/导入/AST/危险调用/密钥扫描）；待封装关键字已实现或合法豁免；高风险用例无 stub。 |
| `E-G3` | E9 后 | 所有计划用例都有执行结果；无未归因失败；无无理由 skip；预检阻断项为零；环境失败已分类并可重试；flake 已标记。 |
| `E-G4` | E11 后 | 独立评审通过；工具检测全部通过：无无理由 `pytest.skip`/`xfail`、无空测试、无 `assert True`/自比断言、每条测试至少 1 个有效断言或显式 `pytest.raises`、数据隔离前缀与清理存在、无硬编码 secret；HIGH/CRITICAL 义务 `verified` 或有合法 waiver。 |
| `E-G5` | E12 后 | 代码清单、执行报告、评审报告、环境指纹全部封存；发布记录写入；基线不可变；审计完整。 |

门禁只由工具平面计算。代理不得写门禁结果，控制台不得覆盖门禁。

`E-G4` 的定性条件必须落成确定性检测器，避免“评审说达标”变成自报：

- `assert True`、`assert False`、`assert x == x`、恒真表达式 → 直接失败。
- 空测试（函数体只有 `pass` / `...` / 注释）→ 直接失败。
- `pytest.skip` / `xfail` 无 `reason` 或无对应 waiver → 失败；有 reason 但未登记 waiver → 警告并在汇总中可见。
- 每条测试至少一个有效断言，或显式 `pytest.raises`；只断言状态码而不断言业务字段的用例标为“弱断言”，按风险层决定是否阻断。
- 数据隔离：用例必须声明唯一前缀或清理动作；缺少时按风险层阻断或警告。
- 硬编码 secret：沿用 `redact` 的 secret/PII 模式扫描，命中即失败。
- 独立评审报告必须包含 `reviewer_role`、`input_manifest_hash`、`findings[]`；工具校验结构与结论，不采信自由文本。

整个 run 的完成条件：`workflow_plan.steps` 中所有 `enabled` 的 step 都通过各自门禁，且没有未解决的 decision。某一步失败不抹掉已完成步骤的产物，但 run 不能标记 complete；修复后从失败 step 继续。

#### legacy-yaml 口径

对于 `import_profile: legacy-yaml` 的 run：

- G1/G3/G4 对缺失的 `test_point_ids` / `requirement_ids` 只警告，不阻断；run 标记 `publish_eligible: false`。
- 覆盖义务按 `source_refs` 和 `legacy_case_code` 建临时映射；不声称 v2 追溯完整。
- `automation` 子工作流中，没有 `automation_bindings` 的 legacy 用例默认 `manual`，除非用户显式映射能力。
- 完成 `map-legacy-cases`（把用例关联到需求/测试点/覆盖义务）后，run 重新计算门禁并解除发布限制。
- legacy 口径只在导入 profile 为 `legacy-yaml` 时生效；新生成用例仍走完整 v2 字段。

### 7.3 变更流水线

新增 `orchestration/dag/automation-change.yaml` 或在现有 `change` DAG 中按 `capability_profile` 追加 E-C 节点：

```text
文档差异 → 语义变更 → 影响分析（用例/能力/关键字/代码）
        → 增量规划 → 只重新生成受影响代码 → 静态校验
        → 预检 → 回归执行 → 失败归因 → 自动化回归评审 → 新基线
```

新增门禁：

- `E-C-G1`：受影响集完整；未受影响资产哈希与基线一致。
- `E-C-G2`：增量代码/关键字通过静态校验；无静默覆盖人工修改。
- `E-C-G3`：回归执行证据覆盖受影响集；未受影响用例无需重跑但有基线哈希证明。
- `E-C-G4`：回归评审通过；变更集与执行证据一致。

## 8. 执行适配器

### 8.1 契约

在 `runtime/contracts/runtime-contract.md` 增加：

```ts
interface ExecutionAdapter {
  capabilities(): AdapterCapabilities
  preflight(env: EnvironmentProfile, plan: AutomationPlan): PreflightReport
  prepare(plan: AutomationPlan, env: EnvironmentProfile, workspace: Workspace): PreparedWorkspace
  execute(plan: ExecutionPlan, workspace: PreparedWorkspace): RawExecutionResult
  parse(raw: RawExecutionResult): ExecutionReport
  teardown(workspace: PreparedWorkspace): void
}
```

约束：

- `capabilities()` 声明支持的 `scenes`、`env_types`、引擎版本和必需的外部命令。
- `preflight()` 只报告，不修改环境；阻断项由工具平面裁决。
- `execute()` 只负责运行和采集原始报告，不做通过判定。
- `parse()` 输出结构化结果，必须保留原始报告路径和哈希。
- 适配器不得写 `run.json`、门禁、覆盖台账或审计；这些由工具平面完成。

### 8.2 Provider

| Provider | 用途 | 依赖 |
|---|---|---|
| `pytest-local` | 本机 pytest，`common` 场景，最小依赖 | Python、pytest |
| `lingce-pytest` | 生产适配器，支持 `browser / common / mcp / desktop` | Python、lingce、pytest、CS 执行机/MCP |
| `noop` | 规划/静态校验阶段，不执行 | 无 |
| `mock-pytest` | P4 契约验收：返回确定性伪造执行结果，不跑真实代码 | 无 |
| `mock-scene` | P4 场景契约：模拟 browser/mcp/desktop 会话与导出 | 无 |

`mock-*` 只用于契约与门禁测试，执行报告必须标 `provider: mock-*` 和 `evidence_kind: mock`；非 conformance 运行中 E-G3 一旦发现 mock 证据就阻断。真实运行必须用 `pytest-local` 或 `lingce-pytest`。

选择规则：

- 规划阶段用 `noop` 也能完成 E-G1/E-G2。
- 执行阶段必须选择已安装且能力匹配的 provider；否则 fail closed。
- provider 版本写入 `versions.lock` 和执行报告。

### 8.3 实时场景与会话治理

实时场景（`browser / desktop / mcp`）需要交互式会话。设计为工具平面的 `automation-session` 能力族，而不是让代理直接调用 lingce：

| 动作 | 作用 | 审计 |
|---|---|---|
| `automation-start-session` | 按 `scenes` 启动会话，返回 `session_id` | 记录场景、测试床、执行机、启动者 |
| `automation-run-steps` | 在会话中执行步骤/关键字，支持批量 | 记录每步命令、结果、产物哈希 |
| `automation-export-code` | 把会话导出为 pytest 代码 | 记录导出目标与代码哈希 |
| `automation-close-session` | 关闭会话并采集产物 | 记录清理状态 |

- 代理只能通过工具调用这些动作；原始 `lingce` 命令由适配器构造。
- 会话状态不进入 ATD 业务状态；只作为执行证据的附件。
- **`verified` 的来源**：必须来自“会话导出的 pytest 被适配器执行并写入 `execution-report-ir`”；session 内的步骤结果只作为 `debug_evidence` 附加，不单独满足 E-G3。这样保证 `verified` 可复现、可哈希、可重跑。
- 导出的代码必须进入 `code-manifest` 并通过 `validate-code`；不能只存在于 session 目录。
- 场景能力缺失时，规划阶段报 `unsupported_scene`，不进入执行。

### 8.4 失败归因、重试与 flake

- 失败必须归入：`environment / case_defect / sut_bug / capability_missing / code_defect / other`。
- `environment` 失败不计入产品失败，但必须重试并记录；连续环境失败升级为阻断。
- `sut_bug` 需要关联缺陷/证据；`case_defect` 和 `code_defect` 回到调试循环。
- 重试策略由策略配置决定（次数、间隔、是否同测试床）；每次重试写独立结果并标 `retry_of`。
- flake 判定：同一代码哈希 + 环境指纹下，多次执行结果不一致；标记 `flaky` 并进入隔离区，不自动判绿。

## 9. 代码生成与调试

### 9.1 确定性脚手架

工具 `scaffold-automation` 根据 `automation-plan-ir` 生成：

- 目录与文件名（按模块/子特性，稳定、可复现）。
- 每条用例一个测试函数，函数名由工具从 `case_id` 派生。
- `@case` 元数据：`case_id`、`title`、`priority`、`obligation_ids`、`source_refs`、`env_type`、`testbed`、`scenes`、`keyword_ids`。
- 前置/步骤/后置的空实现块和 `pytest.skip("stub")` 占位。
- 关键字导入骨架（只导入计划内关键字）。

所有路径都相对于 `automation-plan-ir.code_root`；工具拒绝写到代码根之外。代码根固定为 run 目录下的受控暂存工作区（见 §17），一次 run 只对应一个代码根，且 `code-manifest` 记录暂存绝对路径、目标路径和哈希。

代理不得自选路径或重写元数据；只能填充实现块和必要的语义名称。

### 9.2 代码生成代理

- 按模块/分片并行；每个代理只处理自己的分片。
- 必须读取 `automation-design-ir`、`automation-plan-ir`、`keyword-ir`、相关 Interface IR 和用例。
- 必须使用计划内关键字；不得内联替代或另造关键字。
- 生成后由工具 `validate-code` 校验，不通过回到代理修复。
- 禁止：隐藏 skip、空断言、自比断言、硬编码密钥、未授权网络地址、`os.system`/`subprocess` 等危险调用（按规则允许的列表除外）。

### 9.3 调试循环

- 只对失败用例调试；每轮有上限（建议 3 轮，可配置）。
- 每轮必须记录：失败现象、证据、假设、修改、执行结果。
- 失败归因决定出口：
  - `environment`：修复环境或标记阻断，不无限重试。
  - `case_defect` / `code_defect`：修改代码/用例并重跑。
  - `sut_bug`：保留证据，标记缺陷，不强行改用例迎合。
  - `capability_missing`：回到关键字/能力实现。
- 用尽轮次仍失败：停止自动修改，把 findings 报给用户决定。

### 9.4 关键字实现

- 只处理被计划引用且状态为 `missing/scaffolded` 的关键字。
- 有设计表时严格按签名和路径实现；无设计表时先列候选让用户确认。
- 实现后用 `validate-code` + 适配器的关键字发现能力验证。
- UI 操作不封装；公共 helper 不放 `cases/` 下。

## 10. 覆盖、度量与评估

### 10.1 三层覆盖

| 层 | 输入 | 判定 |
|---|---|---|
| `designed` | 覆盖义务台账、测试点、用例 | 现有 `check-coverage` 的结果 |
| `automated` | 能力绑定、计划、代码清单、关键字 | 每条义务至少有一条用例被规划到代码且代码存在 |
| `verified` | 执行报告 | 通过且证据完整的执行结果 |

`automation-coverage-ir` 由工具计算，代理不得自报。

### 10.2 度量

在现有 `metrics` 基础上新增：

- 自动化设计覆盖率：有自动化绑定的用例 / 可自动化用例。
- 代码生成率：计划代码目标已生成/通过静态校验的比例。
- 执行通过率：通过用例 / 计划执行用例。
- flake 率：不稳定用例 / 执行用例。
- 断言密度：每条用例的有效断言数（排除恒真/自比）。
- 关键字复用率：被多条用例引用的关键字占比。
- 平均调试轮次。
- 环境阻断率。

### 10.3 评估与黄金参考

- 新增一个最小自动化黄金参考运行：一个模块、5–10 条用例、`pytest-local` provider。
- 参考运行包含：`automation-design-ir`、`automation-plan-ir`、`code-manifest`、`preflight-report-ir`、`execution-report-ir`、`automation-coverage-ir`，以及封存哈希。
- `run_golden_eval` 增加自动化剖面检查；没有 `capability_profile.automation` 的旧运行不受影响。
- conformance 增加不变量：
  - 所有代码哈希与清单一致。
  - 所有执行结果可追溯到代码哈希和环境指纹。
  - 所有 `CRITICAL` 义务的 `verified=false` 都有 waiver；所有 `HIGH` 义务的 `verified=false` 有 waiver 或 `manual` 执行证据。
  - 门禁结果只由工具平面产生。

## 11. 安全与治理

- **生成代码是不可信输入**：执行前必须通过语法、导入、AST、危险调用、密钥扫描。
- **沙箱边界（本期）**：`pytest-local` 使用独立 staging workspace + 子进程 + 环境变量清理。这是**进程隔离，不是强沙箱**，不能阻止恶意代码访问本机。威胁模型限定为“防误操作、防秘密进入产物”；执行不可信代码需要容器/远程 provider，后续再补。
- 子进程启动前清理继承的敏感环境变量，只注入 `secret_refs` 解析后的必需值；命令行参数不携带秘密。
- 网络访问不做强制限制，由测试环境和项目策略约束；执行报告在可得时记录实际访问目标。
- **秘密只引用**：`environment-profile-ir` 只存 `secret_refs`；执行时由适配器从环境/密钥管理读取；产物中不得出现明文。
- **路径允许列表**：沿用 `ATD_ALLOWED_ROOTS`；自动化产物、代码、报告都必须落在运行目录或允许的代码根。
- **审计**：生成、校验、预检、执行、调试、评审、封存都写 `audit.jsonl`。
- **封存**：代码清单、执行报告、评审报告、环境指纹、适配器版本形成不可变基线；`verify-lifecycle` 可复核哈希。
- **人工控制点**：高风险豁免、环境阻断放行、发布确认走 decision loop；代理不得自答。
- **供应链**：provider 版本、pytest/lingce 版本、浏览器/驱动版本写入 `versions.lock`；升级需重新录制参考运行。

## 12. 宿主集成

### 12.1 Claude Code

统一入口：

- `/atd-test-design:run <docs...> [--automation auto|off|full] [--intent auto|design|change|automation]`：调用 Run Router 生成计划、确认后按 step 执行。
- `--intent design|change|automation` 可强制某个起点；不传则自动推断。
- 保留 `/atd-test-design:design` 和 `/atd-test-design:change` 作为显式别名；新增 `/atd-test-design:status` 显示计划、当前 step 和下一步。
- 自动化不再需要单独命令；需要时用 `/run --intent automation` 或继续当前 run。

新增 agent profiles：

- `automation-designer`
- `automation-code-generator`
- `automation-keyword-implementer`
- `automation-debugger`
- `automation-execution-analyst`
- `automation-reviewer`

新增 skills：

- `automation-design`
- `automation-code-standard`
- `automation-scene-playbook`
- `automation-failure-triage`
- `automation-review`

### 12.2 DSH

新增工具（命名沿用 `atd_` 前缀）：

- `atd_plan_workflow`（统一入口的确定性规划，返回 `workflow-plan-ir`）
- `atd_run_workflow`（按计划执行子工作流，支持 `--intent` / `--automation`）
- `atd_import_cases`（Case YAML → run IR，写 `import-report-ir`）
- `atd_map_legacy_cases`（把 legacy 用例关联到需求/测试点/覆盖义务）
- `atd_migrate_cases`（可选：仓库用例一次性迁到 JSON）
- `atd_export_cases`（IR → YAML/JSON/Markdown 视图）
- `atd_derive_automation_capabilities`
- `atd_validate_automation_design`
- `atd_plan_automation`
- `atd_scaffold_automation`
- `atd_validate_code`
- `atd_preflight_environment`
- `atd_record_execution`
- `atd_triage_execution`
- `atd_check_automation_gate`
- `atd_build_automation_coverage`
- `atd_seal_automation_baseline`
- `atd_publish_automation_code`
- `atd_automation_session`（start/run/export/close）

新增工作流工具：

- `atd_run_workflow`（统一入口；内部按 `workflow-plan-ir` 调子工作流）
- `atd_run_automation_workflow`
- `atd_run_automation_change_workflow`

`atd_run_design_workflow` / `atd_run_change_workflow` 保留为子工作流入口，供高级用法和兼容；默认用户路径走 `atd_run_workflow`。

宿主能力缺失时 fail closed；不注册半成品工具。

### 12.3 控制台

新增视图：

- 运行计划：检测事实、step 列表、当前 step、下一步；一个交付周期一条流水线。
- 自动化设计：能力清单、用例绑定、未解析项。
- 自动化规划：模块/分片/环境/场景。
- 代码清单：文件、哈希、生成代理、状态。
- 执行结果：通过/失败/阻断、失败归因、证据链接。
- 覆盖：三层覆盖与缺口。
- 决策：计划确认、环境阻断放行、高风险豁免、发布确认。

控制台仍只读运行数据；写操作只经工具平面（决策回答、重跑请求、豁免审批）。

## 13. 迁移与落地

### 13.1 从 cospowers 移植的映射

| cospowers 资产 | ATD 目标 | 处理方式 |
|---|---|---|
| `03-自动化测试设计.md` 的 4.x/5.x 表 | `automation-design-ir` | 单向导入 + 校验；文档由 IR 渲染 |
| Case YAML v2 与 `x-auto-keyword` | `test-case-ir` 的可选 `automation_bindings` + `automation-design-ir.bindings` | 导入器映射；不双写 |
| `autocase-keyword` | `keyword-ir` + `validate-code` + 关键字实现代理 | 保留职责边界，重写为工具契约 |
| `autocase-debug` 的生成/调试流程 | E4–E10 + `automation-debugger` + 调试 playbook | 保留业务步骤，状态改由工具记录 |
| `autocase-run` | 执行适配器 + `record-execution` + `execution-report-ir` | 执行与判定分离 |
| `autocase-use` 的 scenes | 适配器能力 + `automation-session` 工具族 | 场景驱动保留，调用经工具 |
| `autocase-pre` | `environment-profile-ir` + `preflight-report-ir` | 配置 IR 化，秘密只引用 |
| manifest 状态机 | `code-manifest` + `execution-report-ir` + 生命周期账本 | 合并为单一真相源 |
| 分片/子代理池 | `automation-plan-ir.shards` + 调度器 | 确定性分片 + 工具记录 |
| 调试记忆/已通过用例 | experience 资产 + `automation-failure-triage` | 接入现有经验库 |
| `flowdata` 服务/存储/门禁 | 不移植 | 由 ATD 工具平面替代 |
| `.testpowers/` 目录 | 不移植 | 使用 `.atd` 运行目录 |
| 入库 git 提交 | 本期不移植 | 保留 `publish-baseline`，后续评估 |

### 13.2 分阶段

| 阶段 | 交付 | 验收 |
|---|---|---|
| P0 设计冻结 | 本设计、Schema 草案、`workflow-plan-ir`、Run Router 规则、runtime contract、非目标修订 | 评审通过；现有 `npm run test:atd` 全绿 |
| P1 统一入口与设计侧自动化 | Run Router、`/run` 入口、`--intent`、确认流程、`automation-design-ir`、Case YAML v2 导入器（`import-report-ir` + legacy profile）、校验、E-G1 | 同一入口能正确区分首次/更新/只做自动化；从现有用例生成能力清单；编造接口/悬空引用被拦；存量 YAML 能原样导入并生成报告 |
| P2 规划与骨架 | `automation-plan-ir`、`scaffold-automation`、`code-manifest`、`validate-code` | 生成可导入的 pytest 骨架；静态校验通过 |
| P3 本地执行闭环 | `pytest-local`、`preflight`、`record-execution`、E-G3 | 单模块端到端：设计→代码→执行→报告→门禁 |
| P4 适配器契约与模拟场景 | `mock-pytest` / `mock-scene`、执行摄入、E-G3 契约测试 | 用 mock provider 跑通执行→报告→门禁；mock 证据在真实运行被拒 |
| P4.5 真实实时场景联调 | `lingce-pytest`、`automation-session`、四类 scenes | 环境具备后跑通至少一个 browser/mcp 场景 |
| P5 评审与增量 | 失败归因、flake、E-G4、变更 DAG | 回归只跑受影响用例；未变资产哈希一致 |
| P6 控制台与双宿主 | 统一入口命令/工具、单流水线控制台、自动化视图、DSH 工具/工作流、Claude Code 命令、黄金参考 | 双宿主走同一入口；控制台显示 step 流水线；黄金评估 + conformance |

每个阶段都必须：

- `npm run typecheck`、`npm run test:atd`、console 测试通过。
- 至少一个确定性参考运行，产物可复现。
- 不破坏现有 A1–A9 / C1–C7 / golden dataset。

### 13.3 存量 Case YAML 的迁移策略

采用“仓库源 + run 导入”的 A 策略，不做一次性重写：

```text
cases/**/*.yaml  →  import-cases  →  <run>/artifacts/test-case-ir.json
                                          + import-report-ir.json
```

- **仓库 YAML 不动**：继续作为团队的编写/评审格式；ATD 每次运行导入。
- **一个用例集一个可写来源**：`case-set-manifest` 声明 `source_format: yaml | json`；两边都改且不一致 → `E_DUAL_SOURCE`。
- **导入不是字段搬运**：按 §6.11 的规则做规范化；缺失字段进 `unresolved`，不编造。
- **legacy profile**：`import_profile: legacy-yaml` 的 run 可以继续设计/自动化，但门禁按 §7.2 的 legacy 口径放宽，且 `publish_eligible: false`；完成 `map-legacy-cases` 后才可发布 v2 基线。
- **增量采用**：按目录/模块逐个导入，不要求全仓一次迁移。
- **可选迁移**：团队决定切 JSON 时跑 `migrate-cases --to json`；之后 YAML 变为 `export-cases --format yaml` 的只读导出。
- **往返稳定**：`YAML → IR → YAML` 必须幂等；`content_hash` 基于规范化 IR，不基于原始 YAML 文本。

字段映射：

| YAML | IR | 处理 |
|---|---|---|
| `case_code: TC_ORDER_001` | `case_id: TC-ORDER-001` | 规范化；保留 `legacy_case_code` |
| `name` | `title` | 直接映射 |
| `case_type: 功能用例` | `test_type` | 五个中文枚举 → 功能/性能/可靠性/兼容性/安全性；未知值进 warning |
| `priority: BVT` / `Level1` / `Level2` / `Level3` | `priority: P0` / `P1` / `P2` / `P3` | 保留 `legacy_priority`；`Level4` 仅作 legacy 容错，导入映射到 P3 并 warning；导出永不产出 Level4 |
| `content.preconditions` | `preconditions` | 直接映射 |
| `content.steps[{step, expected}]` | `steps[{action, expected, check_location?}]` | 保留配对关系 |
| `content.postconditions` | `postconditions` | 直接映射 |
| `x-auto-keyword` | `automation_bindings` | 三段绑定原样保留 |
| `extension_fields` | `extensions` | 原样保留，不丢字段 |
| `design_method` / `test_point_ids` / `requirement_ids` | 同名 | 源里没有就进 `unresolved`，不编造 |

导出兼容 cospowers 的机检口径（`skills/test-gen/scripts/script_checks.mjs`）：

- `case_type` 只能是 `功能用例 / 性能用例 / 可靠性用例 / 兼容性用例 / 安全性用例`。
- `priority` 只能是 `BVT / Level1 / Level2 / Level3`；ATD 的 `P0–P3` 导出为 `BVT / Level1 / Level2 / Level3`。
- 顶层不写 `test_type`；ATD 专有字段放 `extension_fields`。
- 顶层字段保持：`case_code`、`name`、`path`、`case_type`、`priority`、`test_method`、`content`、`x-auto-keyword`、`demand_id`、`extension_fields`、`tags`。

## 14. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 范围膨胀，自动化拖垮设计流水线 | 高 | 可组合子工作流 + 可选剖面；自动化关闭时零行为变化 |
| Python 依赖回流到核心 | 高 | 适配器隔离；CI 检查核心不得 import Python |
| 执行环境不稳定导致假失败 | 高 | 预检 + 环境失败分类 + 重试 + 阻断，不判绿 |
| 生成代码携带危险调用/密钥 | 高 | 执行前静态扫描 + 沙箱 + 允许列表 |
| lingce 单点依赖 | 中 | 适配器抽象；先落地 `pytest-local` |
| 黄金数据集维护成本 | 中 | 先做一个模块的最小参考运行，再扩展 |
| schema 漂移 | 中 | 机器校验 + 版本化 + 单一样本 |
| 代理绕过工具自报状态 | 高 | 工具唯一裁决；审计 + 哈希 + 门禁复核 |
| 调试循环不可控 | 中 | 轮次上限 + 归因出口 + 人工接管 |
| 存量 YAML 与 JSON 双写 | 中 | 声明 `source_format`；不一致报 `E_DUAL_SOURCE`；legacy run 标 `publish_eligible: false` |
| legacy 导入缺少追溯字段 | 中 | 不编造；进 `unresolved`；`map-legacy-cases` 后才可发布 v2 基线 |

## 15. 留给 builder 的决定

以下不改变本设计的业务语义，由实施者按仓库惯例决定：

- 新增 schema 的具体字段名、枚举值和示例文件位置。
- pytest 代码模板的目录命名、函数命名和 `@case` 装饰器细节。
- `automation-session` 各动作的 CLI 参数命名。
- 控制台视图的组件拆分和路由命名。
- 调试轮次、重试次数、flake 阈值的默认值（设计建议：调试 3 轮、重试 2 次、flake 需 3 次执行中至少 2 次不一致）。
- `pytest-local` 与 `lingce-pytest` 的首个实现顺序（建议先 `pytest-local`）。
- `validate-code` 的 Python 解析器（设计建议）：用 tree-sitter WASM 做真实 AST；解析 import 名称但不解析依赖；危险调用用 AST allow/deny 列表。若引入 WASM 不可接受，退化为词法扫描 + 适配器侧 Python 校验，但 `noop` 下只能做结构检查，需在门禁说明中标注。
- `E-G4` 的具体阈值：弱断言在哪些风险层阻断、哪些只警告；skip/xfail 的豁免粒度。

## 16. 验收标准

1. 自动化关闭时，现有 `npm run test:atd`、console 测试、golden eval、conformance 全部保持原结果。
2. 自动化开启时，能从一份已批准的 `test-case-ir` 生成 `automation-design-ir`，且：
   - 所有 `OPS/CHK` 能力都能指回 Interface IR 或关键字；
   - 悬空引用、编造接口、未声明场景被工具拒绝。
3. 能生成可导入的 pytest 骨架，`validate-code` 通过；高风险用例无 stub。
4. 能用 `pytest-local` 执行一个模块，生成 `execution-report-ir`，并让 E-G3 按证据判定。
5. 能用 `mock-pytest` / `mock-scene` 跑通适配器契约与执行摄入；真实 `lingce-pytest` 的 `browser`/`mcp` 场景作为 P4.5 验收，环境具备后执行。
6. `automation-coverage-ir` 正确区分 `designed / automated / verified`；HIGH/CRITICAL 未验证必须有 waiver。
7. 变更流水线只重新生成/执行受影响集；未受影响代码哈希与基线一致。
8. 所有代码、执行、评审产物可封存并由 `verify-lifecycle` 复核哈希。
9. Claude Code 与 DSH 都能走完同一条统一入口流水线；控制台能查看 step 流水线、自动化视图并回答决策。
10. 不引入 `flowdata`、`.testpowers/` 或对 `cospowers-test` 的运行时依赖。
11. 生成/校验/执行只写 staging workspace；E-G5 前目标仓库无变化；发布记录和目标哈希可复核。
12. 手工高风险策略按分层执行：`CRITICAL` 无自动化必须 waiver，`HIGH` 的 `manual` 证据可被审计。
13. 同一个入口能根据 baseline、文档哈希和 `automation` profile 生成正确计划；首次、更新、只做自动化都不需要用户记住不同命令。
14. 计划有歧义时先确认；用户确认前不创建 run、不执行。
15. `--intent` 强制模式和旧 `/design` / `/change` 别名仍然可用；旧 run 没有 `workflow_plan` 时行为不变。
16. 存量 Case YAML 可以原样导入；`import-report-ir` 列出 mapped/defaulted/unresolved，不编造缺失字段。
17. `legacy-yaml` run 被明确标记且不能发布 v2 基线；完成 `map-legacy-cases` 后可解除。
18. 同一用例集 YAML 与 JSON 不一致时被 `E_DUAL_SOURCE` 拒绝；可选 `migrate-cases --to json` 往返稳定。

## 17. 已确认的策略

1. **代码根**：受控暂存工作区（run 目录下）；E-G5 通过后发布回目标仓库；发布前目标仓库不变。
2. **执行沙箱与运行时**：本地子进程 + 独立 staging workspace；Python/pytest/lingce 由用户预装。进程隔离，不是强沙箱；容器/远程 provider 后续再补。
3. **手工高风险义务**：分层。`CRITICAL` 没有自动化必须人工 waiver；`HIGH` 允许 `manual` 一等处置，但需人工执行证据、执行人、责任人和时间。
4. **P4 外部环境**：暂无真实 CS/浏览器/MCP 环境。P4 用 `mock-pytest` / `mock-scene` 验收适配器契约与执行摄入；P4.5 再做真实 `lingce-pytest` 的 browser/mcp 联调。
5. **入口**：统一入口 + 可组合子工作流。`/run` 是唯一默认入口；Run Router 确定性规划，歧义时确认；保留 `--intent` 和 `/design` `/change` 别名；不做单一巨型 DAG。
6. **存量 YAML**：仓库 YAML 作为源格式，run 内导入 JSON IR；legacy-yaml profile + 发布限制；支持按目录增量采用和可选一次性迁移。

另：Case YAML v2 导入器是 P1 硬性交付；`03-自动化测试设计.md` 的渲染是 P6 可选视图，不阻塞 P1。
