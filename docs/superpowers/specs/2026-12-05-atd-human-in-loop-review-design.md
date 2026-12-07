# ATD 人在环评审与批注闭环设计

> **配置位置已被取代（2026-12-07）**：HITL 配置已从项目维度上移到工作空间维度
> （`<root>/config.json`），`get-hitl` / `set-hitl` 不再接受 `--project`。
> 见 [`2026-12-07-atd-hitl-workspace-config-design.md`](2026-12-07-atd-hitl-workspace-config-design.md)。
> 本文其余阶段映射、评审轮次与返工闭环仍然有效。

日期：2026-12-05
状态：需求方已确认（2026-12-05），已实现并合入 main（2026-12-05）
范围：为 ATD 的首次设计（A1–A9）与变更（C1–C7）流水线增加可配置的阶段级
人工确认，并在控制台提供逐条批注、批量提交、返工闭环。默认只启用“用例确认”。

参考实现：`/home/emo/projects/dsh-cospowers-test`（灵测算板）与
`/home/emo/projects/cospowers-test` 的 flowdata 契约。借鉴其
“阶段 SOP + 逐条评审 + 批量发送修改意见 + 服务端硬门禁”的模型，不复制其
DSH 插件形态。

## 1. 意图与背景

ATD 现在能完整跑 A1–A9 / C1–C7，但人工评审的体验是：

- 人去看 JSON/YAML 文件，或回到终端里让代理解释；
- 发现问题只能零散地在对话里说，代理容易漏项；
- 没有“这一阶段我看完了、问题就这些”的明确提交点；
- 阶段是否经过人工确认，运行状态里看不出来。

需求方要的是：

1. 按项目配置哪些阶段必须停下来等人确认。候选阶段为需求确认、测试策略确认、
   测试点确认、用例确认；**默认只启用用例确认**。
2. 在控制台评审测试点和测试用例时，能方便地逐条标记“有问题”并写说明；
   一个阶段看完后一次性提交，把批注作为结构化反馈交给编排代理修复。
3. 需求确认和测试策略确认按“整份产物”确认；测试点确认和用例确认按“每条”确认。
4. 变更流水线也要同样的能力。变更没有独立策略阶段，策略确认不适用。

本设计把“阶段评审”做成一等公民：评审记录由工具面写入运行目录，控制台是
主要交互面，编排代理只消费评审结果并按范围返工；门禁仍由工具面独立计算。

## 2. 已确认的产品决策

以下来自与需求方的讨论，均已确认：

1. **配置粒度**：一个项目一份配置，运行创建时继承并快照；单次运行不另设开关。
2. **可配置阶段**：`requirement`、`strategy`、`test_points`、`cases` 四个开关；
   默认只有 `cases=true`。
3. **确认时点**（首次设计）：
   - 需求确认：G1 通过之后；
   - 测试策略确认：G2 通过之后；
   - 测试点确认：G3 通过之后；
   - 用例确认：A8 的 G4 通过之后、A9 之前。
4. **确认时点**（变更）：需求确认 → C2，用例确认 → C6（C-G4 之后）。
   变更没有独立测试点产物，测试点确认只在首次设计；策略确认不适用。
5. **确认粒度**：需求、策略按整份产物；测试点、用例按每条。
6. **结论只有两种**：合格、有问题；“有问题”必须写说明。
7. **默认合格**：人只标记有问题的条目，未标记即视为合格；不要求逐条点“合格”。
8. **提交语义**：零问题 = 阶段通过；有问题 = 只把这些条目录入返工范围，
   其余保持合格；代理只重生成被标记的条目。
9. **返工后重审**：重生成条目的原“合格/问题”状态失效，回到待评审；
   未受影响的条目保持原状态。
10. **控制台是主要评审面**：看文件、回命令行不再是主路径；控制台不可用时
    评审仍会阻塞，而不是悄悄放行。

## 3. 目标、非目标、反目标

### 3.1 目标

1. 项目级 HITL 配置可查、可改；运行创建时快照，配置变化只影响新运行。
2. 配置命中的阶段在技术门禁通过后进入 `awaiting_review`，流水线不继续；
   控制台展示待评审卡和评审页。
3. 测试点/用例逐条标记“有问题”+ 说明；需求/策略整份标记；未标记默认合格。
4. 一次提交后：
   - 零问题：评审 `approved`，工具面允许阶段推进；
   - 有问题：评审 `changes_requested`，记录结构化批注并通知编排代理；
     代理只修被标记的条目，重跑相关门禁，再打开新一轮评审。
5. 评审记录包含轮次、时间、操作者、来源产物哈希和审计事件。
6. 产物在评审期间被改动时，评审标记为 stale，禁止提交通过。
7. 旧运行（没有 `hitl` 快照）行为不变；未启用 HITL 的阶段行为不变。
8. Claude Code 与 DSH 共用同一套工具命令和控制台；会话唤醒是 best-effort，
   不能唤醒时明确提示回会话输入“继续”。

### 3.2 非目标

- 不在控制台编辑产物正文、测试点/用例字段或审批门禁结果。
- 不允许“带着未处理的问题通过”；不提供门禁覆盖按钮。
- 不做多用户、远程访问、权限体系；仍是本机单人。
- 不做评审人分配、通知中心、邮件/IM 集成。
- 不做需求/策略的逐条批注；v1 只做整份产物。
- 不做运行执行流水线（用例执行、自动化调试）的评审；本设计只覆盖
  A1–A9 / C1–C7 的设计阶段。
- 不让子代理创建、标记或提交评审；评审点只在编排层。
- 不自动把批注转成代码或用例；由编排代理按现有流程修改草稿产物。
- 不做跨运行的项目级评审聚合；v1 只在单个运行内。

### 3.3 反目标

- 控制台成为第二个事实来源：自己算门禁、自己把阶段置为通过。
- 代理自己标记“合格”或自己提交评审通过。
- 批注丢失、未审计，或提交后产物仍可被悄悄改掉。
- 未标记的条目在返工中被改动，却因为“默认合格”被静默接受。
- 评审的是旧版本产物，却显示为已通过。
- 为了做评审面板复制工具面的校验/门禁逻辑。

## 4. 现状与可复用基础

| 位置 | 现状 | 本设计的用法 |
|---|---|---|
| `tools/atd/decisions.ts` | 决策记录、`runLock`、事件、先答先赢、Claude Code 唤醒 | 复用文件原子写、锁、事件、通知模式；评审记录独立，不复用决策状态机 |
| `tools/atd/status.ts` | 汇总 decisions、phases、gates | 增加 reviews / pending_reviews / hitl |
| `tools/atd/card.ts` | 对话进度卡 | 增加待评审计数和文案 |
| `tools/atd/events.ts` | 结构化事件 | 增加 review 事件类型 |
| `tools/atd/run_state.ts` | `update-phase` / `record-gate` | 增加 `awaiting_review` 与 HITL 门禁检查 |
| `tools/atd/lifecycle.ts` | `computeContentHash` 排除信封字段 | 复用于产物版本/失效判断 |
| `console/src/routes/decisions.ts` | 决策读取/回答路由 | 仿照新增 reviews 路由 |
| `console/src/toolPlane.ts` | 控制台经 CLI 子进程写决策 | 仿照新增 review 与 HITL 配置调用 |
| `console/web/src/features/run/DecisionsPanel.tsx` | 决策面板 | 仿照交互与错误处理；评审用独立页面 |
| `console/web/src/features/artifacts/*` | 产物视图与树 | 评审页复用视图数据和展示组件 |
| `packaging/claude-code/commands/design.md` / `change.md` | 阶段命令 | 在 HITL 时点插入评审步骤 |
| `packaging/dsh/lib/tools.js` | DSH 工具规格 | 增加 review / hitl 工具 |
| `skills/atd-pipeline/SKILL.md` | 流水线规则 | 增加“人在环评审”章节 |

## 5. 架构

### 5.1 项目配置与运行快照

**配置文件**：`<run-root>/projects/<project_id>/config.json`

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

约定：

- `<run-root>` 默认是 `.atd`，与 `init-run --root` 一致。
- 文件缺失时使用默认值：只有 `cases=true`。
- `init-run` 在项目目录不存在时创建 `config.json`（原子写，已存在则不覆盖），
  让默认值可见、可编辑；项目目录已存在但文件缺失时同样补一份默认配置。
- 文件存在但 JSON/结构非法时，`init-run` 失败并给出路径与原因；不静默回退。
- `config.json` 允许包含其他项目设置；`set-hitl` 只改 `hitl` 子树，保留其他键。
- 运行创建时把配置快照进 `run.json`：

```json
{
  "hitl": {
    "requirement": false,
    "strategy": false,
    "test_points": false,
    "cases": true,
    "source": "project",
    "config_version": 1,
    "snapshot_at": "2026-12-05T10:15:00Z"
  }
}
```

- **快照是本次运行的权威**：运行中修改项目配置不影响已创建的运行。
- 旧运行没有 `hitl` 字段：视为 legacy，不进行任何 HITL 检查。
- 变更运行中 `strategy` 即使为 true 也不适用；工具在阶段映射时忽略它。

**命令**：

```text
get-hitl --root <root> --project <project> [--json]
set-hitl --root <root> --project <project>
         [--enable requirement,strategy,test_points,cases]
         [--disable requirement,strategy,test_points,cases] [--json]
```

- `get-hitl` 返回合并默认值后的配置和文件是否存在。
- `set-hitl` 只写项目配置，不触碰运行快照；返回保存后的配置。
- `--enable` 与 `--disable` 可以在同一次调用中同时出现，单次原子写；
  同一 stage 不得同时出现在两边；至少提供一个参数。
- 控制台四个开关一次保存时，把需要置 true 和 false 的 stage 分别放进
  `--enable` / `--disable`，不存在半成功状态。
- 控制台可以用同一命令读写；写入仍经工具面。

### 5.2 阶段映射

规范阶段名（机器可读）：`requirement`、`strategy`、`test_points`、`cases`。

| stage | 首次设计 phase | 首次设计 gate | 变更 phase | 变更 gate | 评审对象 |
|---|---|---|---|---|---|
| `requirement` | A1 | G1 | C2 | C-G1 | 整份产物 |
| `strategy` | A3 | G2 | — | — | 整份产物 |
| `test_points` | A5 | G3 | — | — | 逐条测试点 |
| `cases` | A8 | G4 | C6 | C-G4 | 逐条用例 |

变更流水线没有独立的测试点产物：`incremental-designer` 只产出用例，
变更运行不会生成 `test-point-ir.json`。需求方已确认：变更只做 C2 需求确认
与 C6 用例确认；`test_points` 在变更中不适用，配置为 true 时忽略。

规则：

- 未启用（`false`）的阶段不打开评审，阶段行为与现在一致。
- 打开评审前必须技术门禁为 `pass`（有 gate 的阶段）；否则 `open-review`
  返回 `gate_not_passed`。
- 测试点确认在 G3 后打开。若后续 A7.5 的 `merge-risk-obligations` 触发
  A5.5 重生成测试点，产物哈希变化会使已通过的评审变为 stale；
  编排层必须在 A8 前 `reopen-review` 或重新打开评审。
- 用例确认在 A8 的 G4 通过后打开；此时用例已过自动质量门，是 A9 装配前的
  最后一道人工确认。
- 变更 C6 的用例评审在 C-G4 之后、C6A 生命周期之前打开。

**评审目标（v1）**：

| stage | artifacts | item_kind |
|---|---|---|
| `requirement`（设计） | `requirement-ir.json`、`business-rule-ir.json` | `artifact` |
| `strategy`（设计） | `strategy-ir.json` | `artifact` |
| `test_points`（设计） | `test-point-ir.json` | `test_point` |
| `cases`（设计） | `test-case-ir.json` | `test_case` |
| `requirement`（变更） | `change-ir.json` | `artifact` |
| `cases`（变更） | `test-case-ir.json` | `test_case` |

- `conflict-ir.json`、`requirement-quality-report.json`、
  `method-selection.json`、`coverage-disposition-ir.json` 只作为上下文展示，
  不是评审目标；它们变化不会让评审 stale。冲突/质量问题的处置仍由
  决策循环和门禁负责。
- 变更 C2 的 `change-ir.json` 在控制台没有现成 view：评审页使用紧凑变更摘要
  （`change_id`、类型、目标、描述、`requires_confirmation`），并保留原始 JSON
  兜底。不为此新增业务校验逻辑。

### 5.3 评审记录

**目录**：`<run_dir>/reviews/<review_id>.json`  
一条评审一轮一个文件，原子写；不放进 `artifacts/`（评审不是模型产物，
不参与产物 schema 校验和生命周期哈希）。

**ID**：`REV-<stage>-<YYYYMMDDTHHMMSSZ>-<4 hex>`，例如
`REV-cases-20261205T101500Z-1a2b`。显式 ID 必须匹配
`^REV-[A-Za-z0-9._-]{1,64}$`。

**契约**（`schemas/review-record.schema.json`）：

```json
{
  "schema_version": "1.0",
  "review_id": "REV-cases-20261205T101500Z-1a2b",
  "run_id": "RUN-1",
  "project_id": "P1",
  "dag": "first-design",
  "stage": "cases",
  "phase": "A8",
  "round": 1,
  "previous_review_id": null,
  "status": "open",
  "targets": [
    {
      "artifact": "test-case-ir.json",
      "path": "artifacts/test-case-ir.json",
      "item_kind": "test_case",
      "content_hash": "sha256:...",
      "item_count": 27
    }
  ],
  "item_hashes": {
    "TC-001": "sha256:...",
    "TC-002": "sha256:..."
  },
  "marks": [
    {
      "item_id": "TC-005",
      "artifact": "test-case-ir.json",
      "item_kind": "test_case",
      "verdict": "problem",
      "note": "步骤 3 缺少权限为只读时的预期结果。",
      "suggestion": "补充只读角色的拒绝/降级行为。",
      "content_hash": "sha256:...",
      "created_at": "2026-12-05T10:20:00Z",
      "created_by": "local:console",
      "carried_from": null
    }
  ],
  "changed_items": [],
  "created_at": "2026-12-05T10:15:00Z",
  "created_by": "local:session",
  "submitted_at": null,
  "submitted_by": null,
  "approved_at": null,
  "approved_by": null,
  "cancelled_at": null,
  "cancel_reason": null
}
```

字段约定：

- `stage`：`requirement | strategy | test_points | cases`。
- `phase`：实际阶段 ID（A1/A3/A5/A8、C2/C6）。
- `round`：从 1 开始；返工后由 `reopen-review` 创建新一轮，旧轮不改写。
- `targets[]`：本次评审覆盖的产物。`item_kind`：
  - `test_point`：`test-point-ir.json` 的 `test_points[]`；
  - `test_case`：`test-case-ir.json` 的 `test_cases[]`；
  - `artifact`：需求/策略的整份产物。
- `content_hash`：产物 payload 的哈希，复用生命周期口径
  （排除 `artifact_id`、`status`、`version` 等信封字段）。信封状态变化
  （如 draft → published）不会让评审失效。
- `item_hashes`：评审打开时每个可评审条目的内容哈希。用于返工范围校验和
  stale 判断；整份产物阶段是“产物 key → payload hash”。
- `marks[]`：只记录“有问题”的条目；未出现的条目默认合格。
- `note`：必填非空；`suggestion` 可选。长度上限 4000 字符。
- `content_hash`（mark 内）：标记时该条目的哈希；用于返工后识别是否已改。
- `item_hashes`：条目语义投影的哈希；排除 `version`、`status`、
  `change_status`、`lineage` 等簿记字段。整份产物阶段是“产物 key →
  payload hash”。
- `changed_items`：可选数组；返工后新增或“上一轮未标记但内容变化”的条目，
  用于 UI 提示，不参与通过判定。
- `carried_from`：返工后仍未修复、被带入新一轮的问题标记，指向上轮 review id。
- `status`：`open | changes_requested | approved | cancelled`。
- 评审文件不写 `stale` 字段，也不写 `superseded`；active 轮由
  `round`/`created_at` 派生，stale 是读时计算，避免把时间性判断落盘。

### 5.4 状态机与先提交先赢

```text
(none) --open-review--> open
open --mark/unmark--> open
open --submit(marks=0)--> approved
open --submit(marks>0)--> changes_requested
changes_requested --reopen-review(产物已变)--> 新一轮 open
open --cancel-review--> cancelled
changes_requested --cancel-review--> cancelled
approved --产物 payload 变化--> stale（派生，不写状态）
```

- 同一运行内最多一个“未完成”的评审（`open` 或 `changes_requested`）。
  `open-review` 在另一个阶段已有未完成评审时返回 `another_review_open`，
  避免串行流水线出现两个同时等待的人工点。
- 所有读改写在一个 `runLock(runDir, { timeout: 2 })` 内完成（复用
  `tools/atd/locking.ts`）。控制台和 CLI 同时操作时，先拿到锁的生效。
- `submit-review` 只在 `open` 状态允许；重复提交返回
  `already_submitted`（带当前记录）。两个入口同时提交时，后者拿到
  `already_submitted`，不覆盖。
- `approved` / `changes_requested` / `cancelled` 都是不可变历史；要改只能
  等代理返工后由 `reopen-review` 创建新一轮，或取消。
- **活跃评审**：每个 stage 只有最新一轮（`round` 最大，同时刻按
  `created_at`/`review_id`）是 active；更老的轮次保留为历史，不标记为
  superseded 也仍然可读。`list-reviews` 默认只返回每个 stage 的 active 轮，
  `--all-rounds` 才返回全部历史。`check-review`、`another_review_open`、
  `pending_reviews` 都只看 active 轮。
- `open-review` 幂等与边界：
  - 没有历史评审：创建 round 1；
  - 最新一轮是 `open` 且产物哈希未变：返回该轮；
  - 最新一轮是 `changes_requested` 且产物未变：返回该轮，提示等待返工；
  - 最新一轮是 `approved` 且产物哈希未变：返回该轮；
  - 最新一轮存在但产物哈希变了：**不创建新轮**，返回 `reopen_required`；
    必须由代理调用 `reopen-review`，以保留范围校验和未修复问题的携带；
  - 最新一轮是 `cancelled`：允许创建新一轮（round+1，
    `previous_review_id` 指向被取消轮）。
- `get-review --stage` 返回该阶段 active 轮；`--id` 返回指定轮。
- `cancel-review` 只能作用于 active 轮；取消不改变阶段状态，由编排层决定
  重跑还是终止。

### 5.5 返工与范围内变更

`reopen-review` 是代理在返工后调用的唯一入口：

1. 找到指定评审；必须是 `changes_requested`，或产物已变的 `open`/`approved`。
   有 gate 的阶段必须重新 `pass`，否则返回 `gate_not_passed`。
2. 读取当前产物，计算新的 `targets[].content_hash` 和 `item_hashes`。
3. 产物 payload 必须变化；否则返回 `artifact_unchanged`（避免空返工刷轮次）。
4. 对逐条阶段：
   - **item 哈希口径**：哈希条目的语义投影，排除簿记字段
     `version`、`status`、`change_status`、`lineage`。模块重生成/合并可能
     给未改条目重写这些字段，不应把它们误判为范围外变更。
   - 上一轮标记过的条目：
     - 条目仍存在且语义哈希未变：把问题标记带入新一轮（`carried_from`），
       避免“未修复却默认合格”；
     - 条目已变：不带入，等待人工重新看；
     - 条目已删除：不带入，视为“删除解决”，在历史中保留旧轮记录。
   - 上一轮未标记、但本次哈希变化的条目：默认拒绝，返回
     `out_of_scope_change` 并列出 item id。代理需用 `--items` 显式声明本次
     允许变化的条目（包括新增条目）；声明后这些条目允许变化，并在新一轮的
     `changed_items` 中列出，提示人工重点看。
   - 新增条目没有上一轮哈希：必须出现在 `--items` 中，否则按范围外变更拒绝。
5. 对整份产物阶段：整份产物变化即可，新一轮不携带问题标记，人工整份重看。
6. 创建新一轮：`round+1`、`previous_review_id`、`status=open`、
   新 `item_hashes`、`changed_items`（可为空）。旧轮不变。

**`changed_items`**：评审记录上的可选数组，列出“上一轮已合格、但本轮
语义内容发生变化”的 item id；也包含本轮新增的 item id。它只用于 UI 提示，
不参与“零问题”判定。

说明：

- “只修被标记的条目”是契约，不是启发式。范围外变化被工具面拒绝，防止
  默认合格掩盖意外改动。
- 如果修复一个条目必须连带改另一个已合格条目，代理把它们一起放进
  `--items`，新一轮会显示“以下已合格条目也发生了变化，请一并确认”。
  人仍只需给真正有问题的条目打标；没打标即视为接受这些变化。
- `changed_items` 是评审记录上的可选数组，用于 UI 提示；不参与“零问题”判定。

### 5.6 门禁与推进

**阶段状态**：

- `run-manifest.schema.json` 的 `phases[].status` 枚举增加 `awaiting_review`。
- `open-review` 成功后把 `run.json.phases[phase].status` 置为
  `awaiting_review`，不写 `finished_at`。
- 评审通过后由编排层调用 `update-phase --status passed`；工具面做最终检查。
- `changes_requested` / 返工期间保持 `awaiting_review`。

**`update-phase --status passed` 的强制检查**：

- 仅当 `run.json.hitl` 存在且 `hitl[stage] === true`，且 `phase` 是该阶段
  的触发 phase 时检查。
- 调用 `check-review --stage <stage>`：
  - 未打开评审 → `review_required`；
  - 最新一轮 `open` / `changes_requested` → `review_pending`；
  - 最新一轮 `approved` 但产物哈希变化 → `review_stale`；
  - 最新一轮 `approved` 且哈希一致 → 允许。
- 失败时 `update-phase` 返回非零退出码和结构化错误，不改阶段状态。
- 没有 `hitl` 的旧运行不受影响；`hitl[stage] === false` 的阶段不受影响。

**`check-review`** 同时校验：

- 阶段在映射中存在，且当前 dag 适用；
- 有 gate 的阶段 gate 必须为 `pass`；
- 最新一轮状态与产物哈希；
- 返回 `{ok, required, stage, review_id, status, blockers[]}`。

**状态汇总**：

`buildRunStatus` 增加：

```json
{
  "hitl": { "requirement": false, "strategy": false, "test_points": false, "cases": true },
  "reviews": [ { "review_id": "...", "stage": "cases", "round": 1,
                 "status": "open", "created_at": "...", "submitted_at": null,
                 "mark_count": 3 } ],
  "pending_reviews": [ { "review_id": "...", "stage": "cases", "phase": "A8",
                         "status": "open", "mark_count": 3 } ],
  "review_errors": [ "reviews/REV-...: invalid JSON" ]
}
```

规则：

- `reviews` 读取 `reviews/*.json`，按 `created_at`、`review_id` 排序；
  损坏文件跳过并写入 `review_errors`。
- `pending_reviews` 取每个 stage 的最新一轮，状态为 `open` 或
  `changes_requested`。
- `buildRunStatus` 不在热路径重算产物哈希；stale 由 `get-review` /
  `check-review` 计算。`pending_reviews` 只依据记录状态。
- `current_phase` 把 `awaiting_review` 视为活动阶段。

`buildRunCard` 增加 `pending_reviews` 数量；文案增加“待评审 n”；
`pending_decisions` 与 `pending_reviews` 分开计数，不混为一项。

### 5.7 事件

`EVENT_KINDS` 增加：

```text
review_opened
review_item_marked
review_item_unmarked
review_submitted
review_reopened
review_cancelled
```

可选字段：`review_id`、`stage`、`status`、`item_id`、`message`。
事件写入 `logs/audit.jsonl`，控制台 SSE 转发；事件不替代评审文件。

- `review_opened`：review id、stage、phase、round。
- `review_item_marked` / `unmarked`：item id、verdict；不复制长 note。
- `review_submitted`：status（`approved` / `changes_requested`）、mark 数。
- `review_reopened`：新一轮 id、previous id、changed/carried 数。
- `review_cancelled`：reason。

### 5.8 工具面命令

在 `tools/atd/cli.ts` 增加子命令，并同步 `tool_contract.json`、
`packaging/dsh/lib/tools.js`：

```text
open-review
  --run-dir <dir> --stage requirement|strategy|test_points|cases
  [--phase <phase>] [--json]

get-review
  --run-dir <dir> (--id <review_id> | --stage <stage>)
  [--json]

list-reviews
  --run-dir <dir> [--stage <stage>]
  [--status open|changes_requested|approved|cancelled|all]
  [--all-rounds] [--json]

mark-review-item
  --run-dir <dir> --id <review_id> --item <item_id>
  --note <text> [--suggestion <text>] [--by <name>] [--json]

unmark-review-item
  --run-dir <dir> --id <review_id> --item <item_id> [--json]

submit-review
  --run-dir <dir> --id <review_id> [--by <name>] [--json] [--no-notify]

reopen-review
  --run-dir <dir> --id <review_id>
  [--items <id,id,...>] [--json]

check-review
  --run-dir <dir> --stage <stage> [--json]

cancel-review
  --run-dir <dir> --id <review_id> [--reason <text>] [--json]

get-hitl --root <root> --project <project> [--json]
set-hitl --root <root> --project <project>
         [--enable <stages>] [--disable <stages>] [--json]
```

**错误码**（`--json` 失败时 `{"ok":false,"error":"<code>","message":"..."}`，
退出码非零）：

`invalid_request`、`invalid_stage`、`invalid_item`、`unknown_review`、
`artifact_missing`、`artifact_unchanged`、`gate_not_passed`、
`another_review_open`、`review_not_open`、`review_not_active`、`review_pending`、
`already_submitted`、`review_stale`、`reopen_required`、
`out_of_scope_change`、`locked`、`io_error`。

`review_not_active` 表示目标不是该阶段当前 active 轮。控制台没有
reopen/cancel 路由，所以该错误码目前只在 CLI 的 reopen/cancel 路径出现；
mark/unmark 经控制台返回该码时的 HTTP 映射由后续改动补齐。

**JSON 成功输出**：

- `open/get/list/reopen/cancel` 输出评审记录或 `{items, errors}`；
- `mark/unmark` 输出更新后的评审记录；
- `submit` 输出 `{"ok":true,"review":{...},"notified":true|false}`；
- `check` 输出 `{ok, required, stage, review_id, status, blockers}`；
- `get-hitl` 输出 `{config, exists, path}`；`set-hitl` 输出更新后的配置。

**校验**：

- 写入前用 `schemas/review-record.schema.json` 校验；
- item id 必须存在于当前产物；未知 item 返回 `invalid_item`；
- `mark-review-item` 的 `note` 去空白后必须非空；
- 评审文件损坏 -> `io_error`；列表跳过并记错误；
- 所有写操作在 `runLock` 内完成。

### 5.9 控制台 API

全部走 `runDirFor` 路径校验与现有 token 鉴权；写接口要求 JSON content type
和同源检查（复用 `assertJsonWrite`）。

```text
GET    /api/runs/:projectId/:runId/reviews?stage=&status=
GET    /api/runs/:projectId/:runId/reviews/:reviewId
POST   /api/runs/:projectId/:runId/reviews/:reviewId/marks
       body: { "item_id": "...", "note": "...", "suggestion"?: "..." }
DELETE /api/runs/:projectId/:runId/reviews/:reviewId/marks/:itemId
POST   /api/runs/:projectId/:runId/reviews/:reviewId/submit
       body: {}

GET    /api/projects/:projectId/hitl
PUT    /api/projects/:projectId/hitl
       body: { "requirement"?: bool, "strategy"?: bool,
               "test_points"?: bool, "cases"?: bool }
```

- 写接口不直接写文件，一律经 `console/src/toolPlane.ts` 调用 CLI：
  `mark-review-item`、`unmark-review-item`、`submit-review`、
  `get-hitl`、`set-hitl`。
- `submit-review` 的控制台调用设置 `ATD_REVIEW_NOTIFY=1`，best-effort 通知
  Claude Code 会话。
- 错误映射：
  - 400：`invalid_request`、`invalid_item`、`invalid_stage`；
  - 404：`unknown_review`；
  - 409：`review_not_open`、`already_submitted`、`review_stale`、
    `artifact_unchanged`、`out_of_scope_change`；
  - 423：`locked`；
  - 422/500：工具失败/IO 错误。
- SSE：`review_*` 事件到达时，前端 invalidate run / reviews 查询。
- 评审的条目数据复用现有视图接口：
  - 测试点：`GET /views/test-points`；
  - 用例：`GET /views/test-cases`；
  - 需求：`GET /views/requirements`（业务规则可另行读取原始产物）；
  - 策略：`GET /views/strategy`。
  控制台只做展示拼装，不重算覆盖/门禁。

### 5.10 控制台 UI

**入口**：

- 运行详情新增 `评审` 选项卡（`stage | review | agents | artifacts | logs`）。
- `RunStageView` 在存在未完成评审时显示“待评审”卡，链接到评审页。
- 只有运行的 `hitl` 至少有一个启用阶段，或存在历史评审时才显示该选项卡；
  默认 `cases=true`，所以新运行通常可见。
- 选项卡标签带未完成评审数量徽标。

**评审页结构**（逐条阶段：测试点/用例）：

```text
评审 · 测试点（A5）    第 1 轮    共 128 条 · 已标 3 条问题
[ 搜索 / 模块筛选 / 只看有问题 ]

S1 登录
  ● TP-LOGIN-001  登录成功返回会话        P0  [有问题]
  ○ TP-LOGIN-002  错误密码提示            P1
...
[ 已标 3 条问题 ]                    [ 提交评审（3）]
```

- 列表默认按模块/需求分组，行显示状态点、ID、标题、优先级、风险。
- 默认状态是“合格”（空心/中性）；标记后显示“有问题”徽标。
- 点击行打开详情抽屉：展示现有产物字段；底部是“有问题”开关、
  说明（必填）、建议（可选）。保存即落盘（`mark-review-item`），
  关闭开关即 `unmark-review-item`。
- 顶部显示产物版本/哈希、评审轮次；stale 时显示醒目提示并禁用提交。
- 底栏：`提交评审（n）`；n=0 时文案为 `确认通过并继续`，点击前二次确认
  “本次没有标记问题，确认全部合格并通过？”。
- 提交中禁用；错误就地显示；409 `already_submitted` 时刷新并显示当前状态。
- 提交后：
  - approved：“已确认通过，等待会话继续”；
  - changes_requested：“已提交 n 条问题，等待代理返工；新一轮评审会自动出现”。
- 历史：可展开查看上一轮的问题、提交人/时间、返工结果。
- 无障碍：状态有文字/图标，不只靠颜色；抽屉 `Esc` 关闭；错误 `role=alert`；
  键盘可达。

**评审页结构**（整份阶段：需求/策略）：

- 顶部：阶段、轮次、产物列表（文件名、版本、大小、质量分/摘要）。
- 正文：复用 `RequirementsView` / `StrategyView` 的只读展示；可切换 JSON。
- 每份产物下方/右侧有“有问题”开关 + 说明（必填）+ 建议（可选）。
- 底栏与逐条阶段一致。
- v1 不做逐条需求/策略条目批注。

**项目默认配置**：

- 评审页右上角“项目默认”抽屉：四个开关（需求/策略/测试点/用例），
  显示“只影响之后新建的运行”。
- 保存经 `PUT /api/projects/:id/hitl` → `set-hitl`；失败就地显示。
- 运行创建后修改不会改变当前运行的 `hitl` 快照；抽屉里明确提示。

### 5.11 Claude Code / DSH 接线

#### 5.11.1 编排代理的通用流程

在每个 HITL 阶段的技术门禁通过后：

1. 打开评审：
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" open-review \
     --run-dir "<run_dir>" --stage cases --phase A8 --json
   ```
   如果返回 `reopen_required`，说明产物在上一轮之后发生了变化：
   若变化是本次阶段/返工预期内的，调用 `reopen-review`；
   否则先调查为什么产物被改动，不要直接放行。
2. 在对话里明确告诉用户：
   - 评审已打开；
   - 控制台链接（`run-card` 的 `console_url`，或提示运行
     `/atd-test-design:console`）；
   - “请在控制台『评审』页标记问题后提交；提交后我会继续。”
3. 结束本轮，不轮询。会话可以空闲或关闭；评审记录已落盘。
4. 会话被唤醒或用户输入“继续”后：
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" get-review \
     --run-dir "<run_dir>" --stage cases --json
   ```
   - `open`：仍在等人，提示用户去控制台，再次结束。
   - `changes_requested`：读取 `marks`，按范围返工（见 5.11.2）。
   - `approved`：调用 `update-phase --status passed`，进入下一阶段。
   - stale：调用 `reopen-review`（代理已完成返工且产物已变）或提示用户。
5. 代理绝不自己 `mark-review-item` / `submit-review`；只消费结果。
6. 阶段开始、结束和收到“继续”后，运行
   `list-reviews --status open --json` 与
   `list-reviews --status changes_requested --json`，先处理未完成的评审。

#### 5.11.2 按阶段返工

**需求确认（A1 / C2，整份）**：

- `changes_requested`：把 `marks[].note` 当作对需求分析/变更分析的反馈，
  重新运行 `requirement-analyzer`（或 `change-analyzer`），更新
  `requirement-ir.json` / `business-rule-ir.json`（或 `change-ir.json`）。
- 重跑 `validate`、`check-rules`、`check-gate G1`（或 `check-gate C-G1`）。
- 门禁通过后 `reopen-review`。
- 不要修改其他阶段产物；不要直接改评审记录。

**测试策略确认（A3，整份）**：

- 把反馈交给 `test-strategist`，更新 `strategy-ir.json`；
- 重跑 `validate`、`check-gate G2`，然后 `reopen-review`。

**测试点确认（仅首次设计 A5，逐条）**：

- `changes_requested` 的 item id 是 `TP-...`。按模块分组，只把标记的测试点
  和说明传给 `test-point-designer`。
- 明确要求：保留所有未标记测试点；只修改被标记的条目。
- 重跑 `validate`、`check-coverage`、`check-gate G3`。
- 门禁通过后 `reopen-review --items <标记的 TP id>`。
  如果修复必须连带改某个已合格测试点，把它加入 `--items`；
  工具会允许并在新一轮提示人工确认。
- 若 A7.5/A5.5 在设计流程中改了测试点，A8 前必须
  `check-review --stage test_points`；stale 时 `reopen-review` 或在 A5.5
  完成后重新评审。
- 变更流水线没有独立测试点产物，不执行这一节。

**用例确认（A8 / C6，逐条）**：

- item id 是 `TC-...`。按模块分组，只把标记用例和说明传给对应模块的
  `module-case-designer`（变更流水线是受影响模块的 `incremental-designer`）。
- 明确要求：保留所有未标记用例；只修改被标记的条目。
- 重跑 `merge-cases`、`validate`、`build-traceability`（设计）；
  变更重跑 `merge-incremental`、`revalidate-coverage`、`validate`、
  `build-traceability`。
- 重跑 A8 的独立评审与 `check-gate G4`（变更重跑
  `verify-regression`、回归评审与 `check-gate C-G4`）。自动门禁通过后
  `reopen-review --items <标记的 TC id>`。
- 生命周期封存/发布仍在评审通过后按现有流程执行。

#### 5.11.3 会话唤醒

- 复用决策循环的 Claude Code inbox socket 机制，抽出通用的
  `notifySession(message, envFlag)`：
  - 决策：`ATD_DECISION_NOTIFY=1`，消息格式保持现状；
  - 评审：`ATD_REVIEW_NOTIFY=1`，消息为
    `ATD review <id> submitted: approved|changes_requested (n items). Run <run_id> can continue; use get-review.`
  - socket/token 不存在或投递失败：返回 `notified:false`，不影响提交成功。
- DSH v1 没有验证过的外部唤醒通道：控制台提交后记录落盘，用户在 DSH 里
  发一条消息（例如“继续”）触发下一轮。
- 控制台文案：
  - 唤醒成功：“已提交，会话已收到继续提示。”
  - 未唤醒：“已提交；回到会话输入『继续』即可。”
- 代理收到唤醒消息后必须调用 `get-review` 读取并校验记录，不能把消息
  本身当作通过。

#### 5.11.4 控制台不可用时

- 评审是硬门禁；控制台未启动时 `update-phase --status passed` 仍会被
  `review_required` 拦住。
- 代理提示用户启动控制台（`/atd-test-design:console`），或由人明确要求在
  会话里用 CLI 代记。CLI 代记仍是人给结论，代理不得自行判定。
- 不提供“跳过评审”的环境变量或参数。

### 5.12 DSH 原生 workflow 的 HITL 范围

需求方确认：**不做 G5 人工确认**；设计流水线的 G1–G4、变更流水线的
C-G1 / C-G4 是可配置的 HITL 门禁点。原生 workflow 保留，并按门禁分段执行，
在“已启用 HITL”的门禁后停下；评审通过后用 resume 工具继续下一段。

**门禁分段**：

| 流水线 | 段 | 覆盖阶段 | 段末门禁 | HITL stage |
|---|---|---|---|---|
| 首次设计 | S1 | A1 | G1 | `requirement` |
| 首次设计 | S2 | A2–A3 | G2 | `strategy` |
| 首次设计 | S3 | A4–A5 | G3 | `test_points` |
| 首次设计 | S4 | A6–A8 | G4 | `cases` |
| 首次设计 | S5 | A9 | G5（纯技术，不停） | — |
| 变更 | S1 | C1–C2 | C-G1 | `requirement` |
| 变更 | S2 | C3–C6 | C-G4 | `cases` |
| 变更 | S3 | C6B–C7 | —（不停） | — |

- 变更没有测试点阶段；C5 的增量设计在 S2 内，`test_points` 不适用。
- 设计 S4 包含 A6/A7/A8 的模块并行、风险合并和 G4 修复循环；只有 G4
  最终通过后才考虑停点。S4 内 A7.5/A5.5 可能改测试点：若 `test_points`
  已启用且测试点评审因此 stale，S4 在 A8 前先停一次重审
  （`reopen-review` + `awaiting_review`），通过后再继续 A8。
- 设计 S5（A9）不做 HITL；G5 仍是技术门禁。

**执行规则**：

1. `atd_run_design_workflow` / `atd_run_change_workflow` 从第一个未完成的段
   开始，连续执行各段，直到：
   - 完成一个“该 stage 已启用 HITL”的门禁段：调用
     `open-review --stage <stage> --phase <phase>`，返回
     `{status:'awaiting_review', review_id, stage, phase, next_segment}`；
   - 或全部段完成：返回 `{status:'completed', ...}`。
2. 如果门禁对应的 stage 未启用，段与段之间不停止，继续下一段。
3. 如果全部 HITL 都为 false，一次调用连续跑完，行为与现在一致。
4. 评审通过后调用 `atd_resume_design_workflow` /
   `atd_resume_change_workflow`：
   - 先 `check-review --stage <stage>`；未通过返回 `review_pending`；
   - 对刚通过评审的 phase 调用 `update-phase --status passed`；
   - 从 `next_segment` 继续，直到下一个已启用 HITL 的门禁段或完成。
5. 每段结束前把本段的非 HITL phase 置为 `passed`；HITL phase 保持
   `awaiting_review`，等 resume 通过后再置为 `passed`。这样下一段可以通过
   `run.json.phases` 判断从哪里继续。
6. 如果启动时运行已处于 `awaiting_review`（有 active 评审），
   `atd_run_*_workflow` 不再从头执行，返回 `review_pending`；
   只有 resume 工具可以继续。
7. 人工要求返工时，编排代理在 workflow 之外完成：按
   `changes_requested` 修复、重跑对应门禁、`reopen-review`，再调用
   resume 工具。resume 只检查评审状态，不重跑已完成的段。

**实现方式**：

- 不需要给 DSH workflow engine 增加通用暂停/恢复能力；把
  `design.workflow.js` / `change.workflow.js` 按上表拆成段：
  `design-seg1` … `design-seg5`、`change-seg1` … `change-seg3`
  （或同一个脚本接受 `start_segment` / `stop_after_gate` 参数）。
  推荐显式分段脚本，便于测试和进度展示。
- 主 workflow 与 resume workflow 都通过 `ctx.workflowEngine.start` 启动；
  每段只依赖 run_dir、prompts、max_parallel 等最小参数和磁盘上的产物。
- `packaging/dsh/lib/workflow.js` 负责选择下一段、打开评审、返回结构化停点。
- 工具描述、`skills/atd-pipeline/SKILL.md` 和 DSH README 必须写明：
  原生 workflow 在已启用的 HITL 门禁后返回 `awaiting_review`，
  用 resume 工具继续；顺序技能路径仍是完全手动的替代。
- 原生 workflow 支持所有已配置的 G1–G4 / C-G1 / C-G4 停点；
  不需要额外的“请改用顺序路径”拒绝分支。

**为什么不做 G5**：需求方确认 G5 只是技术门禁，不需要人工确认；
A9 装配完成后直接按现有 G5 规则判定。

## 6. 安全与审计

- 本机单人：控制台只绑 `127.0.0.1`，token 鉴权；写接口 JSON content type、
  同源校验；路径全部经 `runDirFor` / `ATD_ALLOWED_ROOTS`。
- 评审批注是新增的受控写路径：控制台只写 `reviews/*.json` 和项目
  `config.json` 的 `hitl` 子树；不写 `run.json.gates`、生命周期状态或产物正文。
- 门禁结论只由 `check-gate` / `check-review` 计算；控制台不复制门禁逻辑。
- 审计：评审打开、标记、取消标记、提交、重开、取消都追加事件，含
  review id、stage、status、item id、时间；不记录 token 或文档原文。
- `note` 只存在评审文件里；事件不复制长文本。控制台以文本渲染，避免 XSS。
- 代理自答/自批无法从技术上完全禁止：`submit-review --by` 只是描述性字段，
  通过命令文档、技能硬规则和审计（操作者/时间）降低风险；高风险豁免仍由
  waiver 机制兜底。评审通过不是 waiver 批准。
- 评审通过 ≠ 门禁 pass：技术门禁仍必须 pass；评审通过只表示人看过了。
- 评审通过 ≠ 产物生命周期 `approved`：生命周期仍由工具面迁移。

## 7. 失败模式

| 情况 | 行为 |
|---|---|
| 控制台未启动 | 评审保持 open；阶段阻塞；提示启动控制台 |
| 会话空闲/关闭 | 评审记录已落盘；控制台可继续标记；会话回来后 `get-review` |
| 双方同时提交 | `runLock` 串行化；先提交者生效；后者 `already_submitted` |
| 重复提交相同状态 | 返回当前记录，不重复写 |
| 标记未知 item | `invalid_item`，不写 |
| 问题说明为空 | `invalid_request`，不写 |
| 产物在评审中被改 | `get-review` 显示 stale；`submit-review` 返回 `review_stale`；需重开 |
| `open-review` 遇到产物已变 | 返回 `reopen_required`，不创建新轮；代理必须走 `reopen-review` |
| 返工产物未变化 | `reopen-review` 返回 `artifact_unchanged` |
| 返工改了未声明条目 | `reopen-review` 返回 `out_of_scope_change`，列出 id |
| 返工后 gate 未通过 | `reopen-review` 返回 `gate_not_passed` |
| 原生 workflow 完成已启用的 HITL 门禁 | 返回 `awaiting_review` + `next_segment`；resume 继续 |
| 原生 workflow 启动时已有 active 评审 | 返回 `review_pending`，不从头执行 |
| resume 时评审未通过 | 返回 `review_pending`，不继续下一段 |
| 返工未修完一个问题 | 问题标记带入新一轮（`carried_from`），不能默认通过 |
| 另一个阶段已有未完成评审 | `open-review` 返回 `another_review_open` |
| 评审文件损坏 | `list-reviews` 跳过并记 `review_errors`；`get-review` 报 `io_error` |
| 项目配置非法 | `init-run` / `get-hitl` / `set-hitl` 失败并给出路径 |
| 旧运行无 `hitl` | 不检查评审，行为不变 |
| 阶段未启用 HITL | 不打开评审，`update-phase passed` 正常 |
| 代理试图跳过评审推进 | `update-phase` 返回 `review_required` / `review_pending` |
| 唤醒失败 | 提交成功，`notified:false`；UI 提示回会话继续 |

## 8. 测试

### 8.1 工具面（Node）

`tools/atd/tests/test_reviews.test.ts`、`test_hitl_config.test.ts`：

- 配置：缺失默认（仅 cases）；非法 JSON 失败；`set-hitl` 保留其他键、
  允许同时 enable/disable、拒绝同一 stage 同时出现；`init-run` 创建默认配置
  且不覆盖；`run.json` 快照正确。
- `open-review`：四个阶段；缺产物；gate 未通过；另一个未完成评审；
  幂等；显式/自动 ID；产物已变返回 `reopen_required`（不新建轮）。
- `mark/unmark`：逐条/整份；空说明拒绝；未知 item 拒绝；
  重复标记幂等/更新；提交后不可标记。
- `submit`：零问题 approved；有问题 changes_requested；重复提交；
  并发提交先提交先赢；stale 拒绝。
- `reopen`：gate 未通过拒绝；产物未变拒绝；未声明范围变化拒绝；
  携带未修问题；已修条目不带入；删除条目处理；新增条目必须声明；
  新一轮 round/previous 正确；旧轮仍是历史。
- `list-reviews`：默认只返回每个 stage 的 active 轮；`--all-rounds`
  返回历史；status 过滤在 active 集合上生效。
- `check-review`：required/disabled；gate；pending/stale/approved；
  只看 active 轮。
- item 哈希：`version/status/change_status/lineage` 变化不触发
  `out_of_scope_change`；语义字段变化触发。
- `update-phase`：HITL 阶段未评审拒绝；approved 后通过；旧运行不检查；
  未启用阶段不检查。
- `buildRunStatus` / `buildRunCard`：reviews、pending、errors、card 文案。
- 事件：review_* 字段完整。
- 并发：两个进程同时标记/提交，锁串行化。

### 8.2 控制台服务端

`console/test/reviews.test.ts`、`test_hitl.test.ts`：

- 未授权 401；错 token；POST 非 JSON；跨源 Origin 拒绝。
- 列表/详情 happy path；404；400；409（stale/already/submitted）；
  423 locked。
- 写接口经工具面（断言子进程参数）；`submit-review` 设置
  `ATD_REVIEW_NOTIFY=1`。
- GET/PUT hitl；配置非法返回 400。
- 与 CLI 同时提交的集成测试（临时运行目录）。

### 8.3 前端

`console/web/src/features/run/reviews.test.tsx`：

- 评审 tab 显示；无未完成评审时的空态；项目默认抽屉。
- 测试点/用例列表；标记/取消标记；说明必填；提交零问题确认；
  提交有问题；stale 禁用；历史展开。
- 需求/策略整份标记。
- SSE：review 事件触发刷新。
- 键盘/`role=alert`/状态文字。

### 8.4 手动/端到端

- Claude Code 首次设计，默认只有 cases：A8 G4 后打开评审 →
  控制台零问题提交 → 会话收到唤醒 → `update-phase A8 passed` → A9。
- 控制台标记 3 条用例问题 → 提交 → 代理只改这 3 条 →
  `reopen-review` → 新一轮 → 零问题通过。
- 需求/策略/测试点开关逐个打开，确认各自时点与整份/逐条差异。
- 变更流水线 C2/C6；变更启用 `test_points` 时被忽略。
- 控制台未启动时阶段阻塞，启动后可评审。
- DSH 顺序路径：控制台提交后手动“继续”。
- DSH 原生 workflow：逐个启用 G1–G4 停点，确认每次停在对应门禁、
  resume 后继续；全部关闭时一次跑完；G5 不停。
- 旧运行（无 hitl）与未启用阶段行为不变。

## 9. 打包与文档

- 新增 `schemas/review-record.schema.json`。
- 更新 `schemas/run-manifest.schema.json`：`hitl`、`awaiting_review`。
- `tools/atd/tool_contract.json`：新增命令，`contract_version` 递增。
- `versions.lock`：`tool_contract_version`、`core_schema_version` 按需递增。
- `packaging/dsh/lib/tools.js`：新增 `atd_*_review` / `atd_*_hitl` 工具规格，
  以及 `atd_resume_design_workflow` / `atd_resume_change_workflow`。
- `packaging/dsh/workflows/design-seg1..seg5.workflow.js` /
  `change-seg1..seg3.workflow.js`：按门禁切分的原生 workflow 段。
- `packaging/dsh/lib/workflow.js`：段选择、在已启用的 HITL 门禁后打开评审、
  返回 `awaiting_review` + `next_segment`；resume 入口。
- `packaging/claude-code/commands/design.md` / `change.md`：插入评审步骤。
- `skills/atd-pipeline/SKILL.md`：新增“人在环评审”章节与硬规则。
- `README.md`、`packaging/dsh/README.md`：配置、控制台评审、恢复方式。
- `docs/superpowers/specs/2026-12-04-atd-console-design.md`：补充评审是
  新增受控写路径；项目 `hitl` 配置也是受控写路径。
- `docs/superpowers/specs/2026-12-05-atd-decision-loop-design.md`：注明
  评审与决策是两套记录；控制台写路径扩展。
- `node build.mjs --target all` 重新构建控制台 Web 和打包产物。

## 10. 分阶段交付

### Phase 1：工具面核心

- 项目配置读取/写入/快照；`get-hitl` / `set-hitl`。
- `reviews.ts` + schema + CLI 命令 + 事件。
- `update-phase` HITL 检查；`check-review`。
- `buildRunStatus` / `buildRunCard` 集成。
- 工具面测试。

### Phase 2：控制台

- reviews 路由 + toolPlane。
- 评审 tab、评审页面、标记/提交/历史/stale。
- 项目默认抽屉。
- SSE 刷新。
- 控制台服务端/前端测试。

### Phase 3：编排接线

- design.md / change.md 插入评审步骤与返工分支。
- DSH 工具规格与 skill 规则。
- 原生 workflow：按 G1–G4 / C-G1 / C-G4 分段、在已启用门禁后停、
  resume 继续；G5 不停。
- 唤醒消息与降级。
- 端到端手动验证。

### Phase 4：硬化与文档

- 并发、损坏文件、旧运行兼容。
- README/设计注记/打包。
- 全量测试与发布检查。

## 11. 留给实现者的决定

以下是本设计给出的默认，实现者可以推翻但要在计划里写明：

- 配置文件用 `<root>/projects/<project>/config.json` 的 `hitl` 子树，
  不新建独立文件名。
- `init-run` 在缺失时创建默认配置；已有配置不覆盖。
- 评审一条一轮一个文件；不把多轮塞进单个评审文件。
- 评审记录不放进 `artifacts/`，不参与 `validate` 的产物校验。
- `status` 用 `open/changes_requested/approved/cancelled`；stale 读时计算。
- 同一运行最多一个未完成评审；不做并行阶段评审。
- 逐条阶段用 item hash 做范围校验；整份阶段用产物 payload hash。
- `reopen-review` 默认拒绝未声明的范围外变化；`--items` 显式声明例外。
- 未修复的问题标记带入新一轮；已修条目不带入。
- 控制台评审页独立于产物页；不修改现有产物视图的只读语义。
- 项目默认配置的编辑放在评审页抽屉；不新建顶层项目设置页。
- 唤醒复用 decision socket 机制，抽出通用通知函数；评审用
  `ATD_REVIEW_NOTIFY`。
- 事件粒度：标记/取消标记各发一条，note 不写入事件。
- `buildRunStatus` 不在热路径做产物哈希；stale 只在 `get-review` /
  `check-review` 计算。
- 评审通过后由编排层调用 `update-phase passed`；`submit-review` 不直接改
  阶段状态，避免控制台成为推进器。
- 需求/策略整份评审的 item id 用产物文件名（如 `requirement-ir.json`）；
  逐条评审用 `TP-...` / `TC-...`。
- 控制台项目配置保存后只影响新运行；当前运行继续使用快照。
- 变更只映射 `requirement`（C2）与 `cases`（C6）；`test_points` 在变更中
  不适用（变更没有独立测试点产物）。
- DSH 原生 workflow 按门禁分段：G1–G4 / C-G1 / C-G4 都可配置停点；
  G5 不停；不实现通用 workflow 暂停/恢复，用分段 + resume 工具。
- 原生 workflow 在已启用 HITL 的门禁后返回 `awaiting_review` 和
  `next_segment`；resume 前先 `check-review`。
- `open-review` 在产物已变时返回 `reopen_required`，不创建新轮；
  `reopen-review` 是产生新轮的唯一入口。
- active 评审 = 每个 stage 的最新一轮；旧轮只作历史，不写 superseded。
- item 哈希排除 `version/status/change_status/lineage` 等簿记字段。
- 新增/范围外变化必须用 `reopen-review --items` 声明。
- `set-hitl` 允许同时 `--enable` 与 `--disable`，单次原子写。
- 评审目标只含核心产物；冲突 IR、质量报告、方法选择、覆盖处置只作上下文。
- 变更 C2 的 `change-ir.json` 用紧凑摘要视图，原始 JSON 兜底。

## 12. 验收标准

1. 项目配置缺失时默认只有 `cases=true`；四个开关可读写；`init-run`
   快照正确；运行中改配置不影响当前运行。
2. 启用阶段在技术门禁通过后进入 `awaiting_review`；控制台可见待评审卡。
3. 测试点/用例可逐条标记“有问题”+说明；未标记默认合格；需求/策略可整份标记。
4. 零问题提交 → `approved` → `update-phase passed` 成功；
   未提交/有问题 → `update-phase passed` 被工具面拒绝。
5. 有问题提交 → 代理收到反馈；只重生成被标记条目；已合格条目保持不变；
   `reopen-review` 创建新一轮；未修复问题带入新一轮。
6. 产物在评审中变化 → stale；不能提交通过；`reopen-review` 后可重审。
7. 变更流水线 C2/C6 行为一致；变更无策略阶段，也无测试点阶段。
8. 旧运行和未启用阶段行为不变。
9. 控制台写操作经工具面；token/同源/路径校验；审计事件完整。
10. `npm run test:atd`、`npm --prefix console test`、
    `npm --prefix console/web test` 全部通过。
11. 文档、DSH 工具规格、Claude Code 命令、skill、打包产物同步更新。
12. DSH 原生 workflow：在已启用的 G1–G4 / C-G1 / C-G4 门禁后停在评审，
    resume 后继续下一段；G5 不停；全部 HITL 关闭时一次跑完。
13. `open-review` 不能绕过 `reopen-review`；范围外变更、未修复问题、
    stale 产物都不能被静默放行。

## 13. 对现有设计的修改

### 13.1 决策循环设计

`2026-12-05-atd-decision-loop-design.md` 把控制台写路径限定为“回答决策”。
本设计新增：

- 控制台可以标记/取消标记评审条目、提交评审；
- 控制台可以读写项目 `hitl` 配置；
- 这些写操作仍经工具面 CLI，不直接写产物、门禁或生命周期。

评审与决策是两套记录：

- 决策用于点状问题（歧义、冲突、继续/停止）；
- 评审用于阶段产物的整体人工确认和逐条批注。
- 两者共用锁、事件、唤醒模式，但状态机独立，不互相替代。

### 13.2 控制台设计

`2026-12-04-atd-console-design.md` 的非目标“不直接修改产物内容”不变；
新增受控写路径：

- 评审记录 `reviews/*.json`；
- 项目配置 `config.json` 的 `hitl` 子树。

控制台仍不执行 workflow、不调用 LLM、不生成产物、不写门禁或生命周期。
