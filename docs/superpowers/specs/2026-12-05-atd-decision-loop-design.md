# ATD 双入口决策（Decision Loop）设计

日期：2026-12-05
状态：待实现的草案（等待 builder check 与需求方确认）
范围：让 ATD 流水线的人工确认/澄清/选择，可以同时在 CLI 会话和控制台 Web 回答；
答案只算一次，先答先赢。

## 1. 意图与背景

ATD 流水线在门禁失败、文档冲突、覆盖豁免请求、发布确认等位置需要人做决定。
现在这些交互只发生在会话里：

- `design.md` / `change.md` 在 G1 失败或 C2 出现 `requires_confirmation` 时，
  先 `emit-event --event decision_required`，再在对话里请用户确认。
- 事件是单向的：`decision_required` 没有对应的“已解决”事件，
  `buildRunStatus` 会把它一直算作待决策。
- 控制台只读运行数据，规则编辑是唯一写操作；用户必须回到终端才能回答。
- 如果用户正在看控制台，看到“待决策”却无法处理，只能切回会话。

本设计把“人的决定”变成一等公民：一条决策记录，多个入口都能回答，
答案落盘并进审计；门禁和生命周期仍由工具面独立计算，控制台不成为第二个编排器。

## 2. 已确认的范围

来自与需求方的讨论：

- **做**：ATD 业务上的人工确认、澄清、选择、审批确认（例如歧义、冲突、
  门禁失败后的处置、发布/继续确认）。
- **不做**：宿主工具权限弹窗（Claude Code 的 Bash/Write 权限确认、
  DSH 的 sandbox approval）、门禁结果覆盖、waiver 签名/批准、产物内容编辑。
- **CLI 呈现方式**：不使用原生 `AskUserQuestion`。代理在会话里用文本列出问题和选项，
  答案写成决策记录。这样 Claude Code 和 DSH 都能做到“两个入口都能回答”。
- **不做**：DSH 原生 workflow（`atd_run_design_workflow`）里的交互式暂停。
  v1 的交互式路径是 Claude Code 命令和 DSH 的 `atd-pipeline` 技能顺序执行路径；
  原生 workflow 保持自动化，后续再评估。

## 3. 目标、非目标、反目标

### 目标

1. 同一条决策在 CLI 会话和控制台 Web 都能回答；先答先赢。
   控制台侧通过 SSE 在 2 秒内更新；CLI 侧在下一次会话活动或唤醒消息到达时更新
   （空闲会话的自动唤醒是 Phase 2，DSH v1 为手动继续）。
2. 回答记录包含 `answered_via`（`cli` / `console`）、`answered_at` 和答案内容，
   并追加审计事件。
3. 控制台的“待决策”变成可操作卡片；已答决策显示“已在会话/控制台回答”。
4. 旧的运行（只有 `decision_required` 事件、没有决策记录）继续按原逻辑显示。
5. 会话空闲时在控制台回答，答案不会丢；Claude Code 最好能自动唤醒会话，
   不能唤醒时明确提示“回到会话继续”。
6. 门禁、覆盖率、生命周期、豁免签名的权威不变。

### 非目标

- 不接管宿主权限审批，不填写 Claude Code 原生 `AskUserQuestion` 弹窗。
- 不通过控制台直接写 `run.json.gates`、生命周期状态或 waiver 签名。
- 不做多用户、远程访问、权限体系；仍是本机单人。
- 不在控制台编辑问题、取消决策或替代理回答；控制台只负责回答。
- 不让子代理创建或回答决策；决策点必须在编排层。
- 不支持 DSH 原生 workflow 的暂停/恢复。

### 反目标

- 控制台成为第二个事实来源（自己算门禁、自己写 pass）。
- 两条独立的决策存储，或 CLI/控制台各答一次、后者静默覆盖前者。
- 决策回答丢失后流水线继续，或答案未审计。
- 代理自己回答本该由人回答的决策。
- 为了做决策面板复制工具面的校验逻辑。

## 4. 现状与改动点

| 位置 | 现状 | 改动 |
|---|---|---|
| `tools/atd/events.ts` | `EVENT_KINDS` 有 `decision_required` | 增加 `decision_resolved` |
| `tools/atd/status.ts` | 所有 `decision_required` 事件永久计入 pending | 读取 `decisions/*.json`；旧事件作为 legacy 回退 |
| `tools/atd/cli.ts` | 有 `emit-event` | 增加决策子命令 |
| `tools/atd/card.ts` | 统计 `pending_decisions` | 统计 open 结构化决策 + legacy pending |
| `console/src/routes/runs.ts` | 运行数据只读 | 增加决策读取/回答路由（回答经工具面） |
| `console/src/toolPlane.ts` | 已通过子进程调用 CLI | 增加 `answerDecision` / 决策读取 |
| `console/web/src/features/run/PendingDecisions.tsx` | 只读列表 | 替换为可操作决策面板 |
| `packaging/claude-code/commands/*.md` | `emit-event decision_required` + 对话确认 | 改为 `ask-decision` / `answer-decision` |
| `skills/atd-pipeline/SKILL.md` | 没有决策协议 | 增加“人工决策”章节 |
| `packaging/dsh/lib/tools.js` | 没有决策工具 | 增加 `atd_*_decision` 工具规格 |
| `docs/superpowers/specs/2026-12-04-atd-console-design.md` | 控制台运行数据只读 | 注明决策回答是唯一新增写路径 |

## 5. 架构

### 5.1 数据布局

```text
<run_dir>/
  decisions/
    DEC-A1-20261205T101500Z-1a2b.json
    ...
  logs/
    audit.jsonl          # decision_required / decision_resolved
```

- 一条决策一个文件：原子写、无全局文件竞争、便于列表和并发。
- 不放在 `artifacts/`：决策不是模型产物，不参与产物 schema 校验和生命周期哈希。
- `run.json` 不存决策正文，只通过 `decisions/` 和审计事件追溯。

### 5.2 决策记录契约

```json
{
  "schema_version": "1.0",
  "decision_id": "DEC-A1-20261205T101500Z-1a2b",
  "run_id": "RUN-1",
  "project_id": "P1",
  "phase": "A1",
  "agent": "requirement-analyzer",
  "kind": "clarify",
  "question": "R-07 的退款时限应为 7 天还是 15 天？",
  "context": "来源：conflict-ir.json CF-003；原文已脱敏。",
  "options": [
    { "id": "7d", "label": "7 天", "description": "按合同条款 3.2" },
    { "id": "15d", "label": "15 天", "description": "按客服手册" }
  ],
  "allow_custom": true,
  "blocking": true,
  "dedupe_key": null,
  "source_refs": [
    { "artifact": "conflict-ir.json", "ref": "CF-003", "section": "3.2" }
  ],
  "status": "open",
  "answer": null,
  "answered_via": null,
  "answered_by": null,
  "created_at": "2026-12-05T10:15:00Z",
  "answered_at": null,
  "expires_at": null,
  "consumed_at": null
}
```

字段约定：

- `kind`：`clarify`（澄清事实/歧义）、`choose`（在选项间选择）、
  `confirm`（批准/继续，包含业务上的“审批确认”）。不要用 `approval` 以免和
  waiver/权限审批混淆。
- `options`：可为空（纯填空）；每个 `id` 在决策内唯一。`kind=confirm` 且无选项时
  必须 `allow_custom=true`，否则决策不可回答，`ask-decision` 直接拒绝。
- `allow_custom`：是否允许自由文本。
- `blocking`：是否阻塞当前阶段；工具只记录，编排层负责停/等。
- `dedupe_key`：可选的幂等键（如 `A1:conflict-ir:CF-003`）。同一运行内已有同键的
  open 决策时，`ask-decision` 返回已有记录而不是新建。
- `source_refs`：指向冲突 IR、门禁报告、文档章节；只存引用，不复制大段原文。
  推荐稳定格式：`{"artifact":"conflict-ir.json","ref":"CF-003","phase":"A1"}`。
- 决策粒度：一个独立的人类问题一条决策；同一阶段的多个冲突/变更分别建卡，
  不要聚合成一张多选组合卡。代理重入同一阶段时先 `list-decisions --status open`，
  或带 `--dedupe-key`，避免重复创建。
- `answer` 的字段语义是固定的，由工具面生成，客户端不直接写 `text`：
  - 选选项：`{ "option_id": "7d", "text": "7 天", "custom": null }`，
    `text` 由工具面取该 option 的 `label`；
  - 自由文本：`{ "option_id": null, "text": "<原样文本>", "custom": "<原样文本>" }`；
  - 不允许“选项 + 补充文本”；`option_id` 与 `custom` 互斥。
  - 幂等比较只看 `option_id` 和 `custom`（`text` 是派生值）；两者都相同视为同一答案。
- `status`：`open | answered | expired | cancelled`。
- `expires_at`：可选；到期后拒绝回答，状态按 `expired` 展示。
- `consumed_at`：编排层读取答案后设置；只用于 UI 展示，不阻止再次读取。

新增 `schemas/decision-record.schema.json`。工具命令写入前做结构与选项校验；
schema 用于文档和测试。决策不进入 `validate` 的产物校验。

### 5.3 状态机与先答先赢

```text
(none) --ask-decision--> open
open --answer-decision(via=cli|console)--> answered
open --expires_at 到期--> expired（派生，不写文件）
open --cancel-decision--> cancelled
answered --相同答案重复提交--> answered（幂等成功）
answered --不同答案提交--> 409 already_answered（返回获胜答案）
expired --answer--> 410 expired
```

- 所有读改写在一个 `runLock(runDir, { timeout: 2 })` 内完成（复用
  `tools/atd/locking.ts`）。CLI 和控制台进程谁先拿到锁谁赢。
- 第二个回答者拿到 `already_answered` 和获胜记录；控制台刷新并显示
  “已在会话回答”，不覆盖、不报错成 500。
- 相同答案（`option_id` 与 `custom` 都相同）重复提交视为幂等成功，方便网络重试；
  `text` 是派生值，不参与比较。
- `expires_at` 只做读时判断，不需要后台任务。
- `consumed_at` 由 `consume-decision` 设置；重复 setting 幂等。

### 5.4 工具面命令

在 `tools/atd/cli.ts` 增加子命令（同时加入 `packaging/dsh/lib/tools.js` 的工具规格）：

```text
ask-decision
  --run-dir <dir> [--id <id>] --phase <phase>
  --kind clarify|choose|confirm
  --question <text> [--context <text>]
  [--option id=label[:description]]...
  [--allow-custom] [--blocking] [--expires-at <iso>]
  [--source-ref <json>] [--dedupe-key <key>] [--agent <id>] [--json]

answer-decision
  --run-dir <dir> --id <id>
  (--option-id <id> | --custom <text>)
  --via cli|console [--by <name>]
  [--json] [--no-notify]

get-decision
  --run-dir <dir> --id <id> [--json]

list-decisions
  --run-dir <dir> [--status open|answered|expired|cancelled|all] [--json]

consume-decision
  --run-dir <dir> --id <id> [--by <name>] [--json]

cancel-decision
  --run-dir <dir> --id <id> [--reason <text>] [--json]
```

输出约定：

- `--json` 成功：直接输出决策记录（`answer-decision` 输出
  `{"ok":true,"decision":{...}}`）。
- `--json` 失败：输出
  `{"ok":false,"error":"<code>","message":"...","decision":{...}}`，
  退出码非零。错误码：
  `invalid_request`、`invalid_option`、`unknown_decision`、
  `already_answered`、`expired`、`locked`、`io_error`。
- 不带 `--json` 时保持人类可读文本，风格与现有 CLI 一致。
- 命令内部调用 `emitEvent`，不要求调用方再发事件。
- `--via` 只接受 `cli|console`；移除 `tool`，避免出现“代理代答”的合法通道。
  DSH 工具调用也记 `cli`，因为答案是 DSH 聊天里的人给的。

ID：

- 显式 `--id` 必须匹配 `^DEC-[A-Za-z0-9._-]{1,64}$`，且运行内唯一。
- 自动 ID：`DEC-<phase>-<YYYYMMDDTHHMMSSZ>-<4 hex>`；phase 中非 `[A-Za-z0-9._-]`
  替换为 `-`。
- ID 稳定，便于报告和审计引用。

### 5.5 事件与状态汇总

事件：

- 创建：`decision_required`，新增可选字段 `decision_id`、`kind`、`question`。
- 回答/取消：`decision_resolved`，字段 `decision_id`、`kind`、`status`
  （`answered` / `cancelled`）、`via`。
- `EVENT_KINDS` 增加 `decision_resolved`；`RunLogsView` 增加中文标签
  （“已决策”）。
- `emitEvent` 的选项扩展上述可选字段；旧调用不受影响。

`buildRunStatus` 返回：

```json
{
  "decisions": [ { "decision_id": "...", "phase": "A1", "kind": "clarify",
                   "question": "...", "status": "open", "options": [],
                   "allow_custom": true, "blocking": true,
                   "created_at": "...", "answered_at": null,
                   "answered_via": null, "answer": null } ],
  "decision_errors": [ "decisions/DEC-...: invalid JSON" ],
  "pending_decisions": [ { "source": "conflict_ir", "message": "..." } ]
}
```

规则：

- `decisions` 读取 `decisions/*.json`，按 `created_at`、`decision_id` 排序。
  损坏文件跳过并写入 `decision_errors`，不让状态构建崩溃。
- `pending_decisions` 保留原有 legacy 推导（事件、冲突 IR、规则冲突、失败门禁），
  但跳过带 `decision_id` 的 `decision_required` 事件。
- **不做启发式去重**：结构化决策和 legacy 阻塞项是两类东西。控制台把 legacy 项显示为
  “其他阻塞项（非决策）”，不提供回答按钮；它们代表“来源还没修好”，不是“还没人回答”。
- 计数规则：
  - 运行中存在任何结构化决策记录时，运行卡的“待决策”只数 `status=open` 的结构化决策；
    legacy 阻塞项仍在控制台显示，但不计入“待决策”。
  - 运行中没有结构化决策记录（旧运行）时，沿用原 `pending_decisions` 计数。
- 新命令不再发裸 `decision_required`（必须带 `decision_id`）。
- 因此“answered 不再计入待决策”成立；已答但来源未修复时，legacy 阻塞项仍会显示，
  这是预期行为，由代理应用答案并重跑门禁后消失。
- 控制台运行状态类型增加 `decisions`、`decision_errors`。

### 5.6 控制台 API 与 UI

API（`console/src/routes/`，全部走 `runDirFor` 路径校验）：

```text
GET  /api/runs/:projectId/:runId/decisions?status=open|answered|expired|cancelled|all
GET  /api/runs/:projectId/:runId/decisions/:decisionId
POST /api/runs/:projectId/:runId/decisions/:decisionId/answer
     body: { "option_id"?: string, "custom"?: string }
     200 -> 更新后的决策
     400 -> invalid_request / invalid_option
     404 -> unknown_decision
     409 -> already_answered（body 带获胜的 decision）
     410 -> expired
     423 -> locked（工具面等待运行锁超时）
```

`option_id` 与 `custom` 互斥；两者都传返回 400。`answer.text` 由工具面派生，
客户端不提交。

实现约束：

- POST 不直接写文件；通过 `console/src/toolPlane.ts` 新增的 `answerDecision`
  调用 `tools/atd/cli.js answer-decision --via console --json`，解析结构化结果。
- 复用现有 token 鉴权（`x-atd-token`）；POST 要求
  `Content-Type: application/json`，并对存在 `Origin` 的请求做同源校验
  （允许 `http://127.0.0.1:<port>`、`http://localhost:<port>`；
  开发态 Vite 代理来源加入可配置 allowlist）。
- 读取接口返回 `decisions`，SSE 复用 `/api/events`：
  `decision_required` / `decision_resolved` 到达时，前端 invalidate
  decisions 和 run 查询。
- 控制台不能删除、编辑、取消决策；这些只属于工具面/编排层。

UI（`console/web/src/features/run/`）：

- 用 `DecisionsPanel` 替换现有 `PendingDecisions` 的只读列表。
- open 决策卡：
  - 标题：`kind` 中文标签 + 阶段 + 来源引用；
  - 问题正文；
  - 选项用 radio group（可键盘操作）；`allow_custom` 时显示文本框；
  - 提交按钮；提交中禁用；错误就地显示（已被回答、已过期、选项非法）；
  - 提示：“也可以在会话中回答；两边先答先赢。”
- answered 决策：显示答案、`answered_via`、时间；默认折叠。
- legacy `pending_decisions` 单独显示为“其他待处理（请在会话处理）”，
  不提供回答按钮，避免误导。
- SSE 更新后自动刷新；已答卡片显示“已在会话/控制台回答”。
- 复用 `Card` / `Badge` / `Button`，不引入新设计系统。
- 无障碍：radio group 有 `aria-labelledby`，错误用 `role="alert"`，
  键盘可达。

### 5.7 CLI / DSH 接线

Claude Code 命令（`packaging/claude-code/commands/design.md`、`change.md`）：

1. 到达决策点，先创建决策：
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" ask-decision \
     --run-dir "<run_dir>" --phase A1 --kind clarify \
     --question "<问题>" --option "7d=7 天" --option "15d=15 天" \
     --allow-custom --source-ref '{"artifact":"conflict-ir.json","ref":"CF-003"}' \
     --agent requirement-analyzer --json
   ```
2. 在对话里用文本列出问题与选项，等待用户回答。
3. 用户回答后：
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" answer-decision \
     --run-dir "<run_dir>" --id "<decision_id>" --option-id 7d \
     --via cli --json
   ```
   自由文本用 `--custom "<文本>"`。
4. 如果返回 `already_answered`，说明控制台已答：使用返回的 `decision`，不要覆盖。
5. 无论答案来自哪一侧，代理都必须把答案应用到来源产物（见 5.7.1），
   再重跑 `validate` / `check-gate`；决策记录本身不改变门禁结论。
6. 在阶段开始、阶段结束、以及“继续”指令后，运行
   `list-decisions --status open --json`；有 open 就先处理，有 answered 未消费就读取并
   `consume-decision`。
7. 代理绝不自答；用户不回答时，保留 open 决策并停止，不猜测。

### 5.7.1 回答之后：应用答案与重跑

决策记录是“人的决定”，不是“门禁结果”。回答之后仍由编排代理执行现有流程：

- **G1 歧义/冲突**：代理按答案更新 `conflict-ir.json` 的冲突状态/解决说明，
  重跑 `validate`、`check-rules`、`check-gate G1`。
- **C2 `requires_confirmation`**：代理按答案更新 `change-ir.json` 的确认字段，
  重跑 `check-gate C-G1`。
- **G4 两轮修复后仍失败**：决策选项只能是“继续修复 / 转人工豁免 / 停止”，
  不能出现“忽略门禁继续”。选“转人工豁免”时仍走独立操作员进程的 waiver 流程。
- **G5/发布确认**：代理按答案继续装配/发布；门禁仍要 pass。
- **HIGH/CRITICAL N/A 是否转 waiver**：决策只记录“请求/不请求豁免”，
  实际 waiver 签名仍在独立进程完成。

代理写的是草稿产物，工具面负责校验和状态迁移，这与现有边界一致；
不新增“apply-decision”工具。若答案涉及 waiver，控制台和决策记录都不能代替签名。

`skills/atd-pipeline/SKILL.md` 增加“人工决策”章节，重复以上规则，
并明确“决策点只在编排层，不在子代理”。

DSH：

- `packaging/dsh/lib/tools.js` 增加 `atd_ask_decision`、`atd_answer_decision`、
  `atd_get_decision`、`atd_list_decisions`、`atd_consume_decision`、
  `atd_cancel_decision`（`transport` 默认 CLI 包装）。
- DSH 的 `atd-pipeline` 技能顺序执行路径使用同一套命令；
  在 DSH 聊天里用文本提问，用户回答后调用 `atd_answer_decision --via cli`。
- `design.workflow.js` / `change.workflow.js` 的自动化路径 v1 不暂停；
  如果门禁失败，工作流仍按现有逻辑失败并报告。交互式决策只在顺序技能路径生效。
- 控制台在 DSH 下由 `atd_console` 启动，行为不变。

### 5.8 会话唤醒

Claude Code：

- 控制台从会话的 Bash 启动时，会继承
  `CLAUDE_CODE_MESSAGING_SOCKET` 和 `CLAUDE_CODE_MESSAGING_TOKEN`。
- `answer-decision --via console` 记录答案后，如果这两个变量存在且未传
  `--no-notify`，尝试通过 inbox socket 投递一条纯文本消息：
  `ATD decision <id> answered in console: <answer text>. Run <run_id> can continue; use get-decision.`
- 这条消息只负责唤醒/提示，不算同意；代理必须调用 `get-decision` 读取并校验记录。
- wire 格式除文档给出的 auth 行外未公开，属于验证项。实现时加
  `ATD_DECISION_NOTIFY` 开关与失败降级：投递失败不影响回答成功，返回
  `notified:false`。
- 控制台手动独立启动、没有继承 socket 时，同样降级为“回到会话继续”。

DSH：

- v1 没有验证过的外部唤醒通道。控制台回答后记录落盘；DSH 会话在下一个
  工具边界调用 `list-decisions` 读取。会话完全空闲时，用户需要在 DSH 里发一条
  消息（例如“继续”）触发下一轮。
- 后续可评估 DSH 的 session API / answerer 桥；本设计不承诺。

控制台 UI 文案：

- 自动唤醒成功：“已提交，会话已收到继续提示。”
- 未唤醒：“已提交；回到会话输入『继续』即可。”

## 6. 安全与审计

- 本机单人：控制台只绑 `127.0.0.1`，token 鉴权；POST 要求 JSON content type
  和同源检查（含开发态 allowlist）。
- 路径：控制台所有读写经 `runDirFor`；工具面 CLI 经 `ATD_ALLOWED_ROOTS`。
- 不存密钥；决策 `context` 只放已脱敏摘要，不复制文档原文。
- 审计：创建和回答都追加事件，含 `decision_id`、`kind`、`via`、时间；
  不记录 token。
- 分离职责：
  - 决策回答 ≠ waiver 批准。CRITICAL/HIGH 豁免仍走独立操作员进程和
    `ATD_LEDGER_KEY`；控制台不持有该密钥。
  - 决策回答 ≠ 门禁 pass。`check-gate` 仍是唯一门禁结论写入者。
- 代理自答无法从技术上完全禁止；`--via` 不接受 `tool`，没有“代理代答”的合法通道。
  通过命令文档、技能约束和审计（`answered_via=cli` + 时间）降低风险。
  高风险动作仍由 waiver 机制兜底。

## 7. 失败模式

| 情况 | 行为 |
|---|---|
| 控制台离线 | 流水线照常；决策留在 run 目录；CLI 可回答 |
| 会话离线 | 控制台可回答；答案落盘；会话回来读 `list-decisions` |
| 双方同时回答 | `runLock` 串行化；先答者赢；后答者收到 409 + 获胜答案 |
| 重复提交相同答案 | 幂等成功 |
| 决策过期 | 回答返回 `expired`；控制台显示已过期；编排层可新建决策 |
| 决策文件损坏 | 状态构建跳过并写 `decision_errors`；控制台显示错误，不崩溃 |
| 显式 ID 冲突 | `ask-decision` 失败，要求换 ID |
| 唤醒失败 | 回答成功，`notified:false`；UI 提示回到会话 |
| 代理忘记创建决策 | 该交互不会出现在控制台；命令/技能文档和测试清单约束 |
| 旧运行无决策文件 | 沿用现有 legacy pending 逻辑 |

## 8. 测试

工具面（`tools/atd/tests/test_decisions.test.ts`）：

- `ask-decision`：创建记录 + 事件；显式/自动 ID；非法 kind/option；重复 ID。
- `answer-decision`：选项回答；自定义回答；`allow_custom=false` 拒绝自定义；
  幂等；不同答案冲突；过期；未知 ID；`--via` 校验。
- 并发：两个进程同时回答，只有一个成功，另一个拿到 `already_answered`。
- `get/list/consume/cancel` 的状态与过滤。
- 事件：`decision_required` / `decision_resolved` 字段完整。
- `buildRunStatus`：open 决策出现；answered 不再 pending；legacy 事件仍工作；
  损坏文件进 `decision_errors`；无重复计数。
- `buildRunCard`：open + legacy 计数正确。
- 唤醒：消息构造纯函数测试；socket 投递失败降级。

控制台（`console/test/decisions.test.ts`）：

- 未授权 401；错 token；POST 非 JSON；跨源 Origin 拒绝。
- 回答 happy path；404；400 非法选项；409 冲突返回获胜答案；410 过期。
- 回答经工具面（可断言子进程参数）。
- 与 CLI 同时回答的集成测试（临时 run 目录 + 两个回答）。

前端（`console/web/src/features/run/decisions.test.tsx`）：

- 渲染 open 决策、选项、自定义输入；提交调用 API；错误显示。
- answered 卡片显示 via/时间；SSE 事件触发刷新。
- legacy pending 显示为“其他待处理”，无回答按钮。
- 键盘与 `role=alert`。

手动/端到端（写入实施计划的验收项）：

- Claude Code：会话创建决策 → 控制台回答 → 会话收到唤醒并继续；
  无 socket 时回会话输入“继续”。
- DSH 技能路径：DSH 聊天创建决策 → 控制台回答 → DSH 下一轮读取；
  DSH 聊天回答 → 控制台刷新。
- 旧运行：仅有 `decision_required` 事件时，控制台仍显示 legacy pending。

## 9. 打包与文档

- `node build.mjs --target all` 会重新构建控制台 Web 并复制到
  `dist/claude-code/console` / `dist/dsh/console`；新增文件自动包含。
- 新增 `schemas/decision-record.schema.json`；确认打包包含 `schemas/`。
- `README.md`：
  - 控制台章节说明“运行数据只读”的例外：决策回答经工具面写入；
  - 新 CLI 子命令；
  - Claude Code / DSH 的决策流程与“先答先赢”。
- `packaging/dsh/README.md`：工具列表增加决策工具。
- `packaging/claude-code/commands/design.md` / `change.md`：插入决策循环。
- `skills/atd-pipeline/SKILL.md`：人工决策规则。
- `docs/superpowers/specs/2026-12-04-atd-console-design.md`：在非目标/约束处
  注明“决策回答”是新增的受控写路径，引用本设计。

## 10. 分阶段交付

### Phase 1（核心）

- 决策记录 + schema + 工具面子命令 + 事件 + 状态汇总。
- 控制台决策 API + 面板 + SSE。
- Claude Code 命令/技能接线；DSH 工具规格 + 技能路径。
- 测试与文档。
- 会话空闲时控制台回答后，手动“回会话继续”即可生效。

### Phase 2（Claude Code 自动唤醒）

- inbox socket 投递；验证 auth 行之外的 wire 格式。
- `notified` 状态与 UI 文案。
- 失败降级测试。

### Phase 3（DSH 唤醒评估）

- 调研 DSH session API / answerer 桥，决定是否自动唤醒。
- 不改 DSH 原生 workflow 的自动化语义。

## 11. 留给实现者的决定

以下是本设计已经给出的默认，实现者可以推翻但要在计划里写明：

- 每决策一个文件（而非单个 `decisions.json`）。
- 复用 `runLock`（短超时 2s）做先答先赢；如果和生命周期锁竞争明显，
  可换成独立的 `.decision.lock`。
- 不设置默认过期时间；由编排层按需传 `--expires-at`。
- `decisions` 作为新的状态字段，`pending_decisions` 保留 legacy 语义；
  两者不做启发式去重，按 5.5 的计数规则处理。
- 控制台只允许“回答”，不允许取消/编辑。
- `confirm` 承载业务审批确认；不新增 `approval` kind。
- `--via` 只允许 `cli|console`；`tool` 已移除。`answer.text` 由工具面派生，
  幂等只比较 `option_id` 与 `custom`。
- 决策粒度为一问题一决策；同 `source_ref` 重入用 `--dedupe-key` 防重复。
- 回答后的产物修改由编排代理执行；不新增 `apply-decision` 工具。
- 唤醒使用 `answer-decision` 内的 best-effort 实现，而不是控制台服务端单独实现。
- 决策点清单：A1/G1 歧义、C2 `requires_confirmation`、G4 修复两轮后仍失败、
  G5/发布确认、需要人工决定是否转 waiver 的 HIGH/CRITICAL N/A。
  不在确定性可修复的失败上创建决策；G4 的“继续”必须经过修复或 waiver，
  不提供“忽略门禁”选项。

## 12. 验收标准

1. CLI 和控制台都能回答同一条 open 决策；先答先赢。控制台在 2 秒内更新；
   Claude Code 会话在下一轮或唤醒消息到达时更新；DSH 在下一轮更新。
2. 回答记录包含 `answered_via` / `answered_at` / 答案；审计有对应事件。
3. 重复相同答案幂等；不同答案返回 409 并展示获胜答案。
4. open 决策出现在控制台和运行卡；answered 不再计入“待决策”；
   未修复的来源仍作为“其他阻塞项”显示，不计入决策数。
5. 旧运行（只有事件）行为不变。
6. 门禁和生命周期结果只由工具面写；控制台不写 gates/lifecycle。
7. 宿主权限弹窗、waiver 批准、原生 AskUserQuestion 未被接管。
8. `npm run test:atd`、`npm --prefix console test`、
   `npm --prefix console/web test` 全部通过。
9. 文档：README、DSH/Claude Code 命令、pipeline 技能、控制台设计注记更新。

## 13. 对现有设计的修改

`docs/superpowers/specs/2026-12-04-atd-console-design.md` 的非目标写着
“控制台不直接修改产物内容；产物仍由代理写草稿、工具面转状态”，
约束写着“控制台不执行 workflow、不调用 LLM、不生成产物”。

本设计不推翻这些约束，只增加一个受控例外：

- 控制台可以**回答**已存在的人工决策；
- 回答经工具面写入 `decisions/*.json`，不写产物、不写 gate、不写生命周期；
- 决策正文由编排层创建，控制台不能创建、编辑或取消；
- 控制台仍不执行 workflow、不调用 LLM、不生成产物。

如果需求方接受该例外，控制台的角色从“只读观察 + 规则编辑”扩展为
“只读观察 + 规则编辑 + 决策回答”，其余边界不变。

### 13.1 评审与决策是两套记录（2026-12-05 补充）

HITL 评审设计（`2026-12-05-atd-human-in-loop-review-design.md`）进一步把控制台写路径
扩展为评审条目标记/取消标记/提交与项目 HITL 配置读写。评审与决策保持独立：

- 决策用于点状问题：歧义、冲突、继续/停止；
- 评审用于阶段产物的整体人工确认和逐条批注；
- 两者共用 `runLock`、审计事件和会话唤醒模式，但状态机独立，不能互相替代；
- 决策回答不满足评审门禁，评审通过也不等于回答决策或门禁 pass。

控制台新增写路径仍经工具面 CLI（`mark-review-item` / `unmark-review-item` /
`submit-review` / `get-hitl` / `set-hitl`），不直接写产物、门禁或生命周期。
