# ATD QA 测试 Agent Harness 定位调整 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 ATD 的产品身份从"验收测试设计"调整为"端到端 QA 测试 agent harness"，首次流水线的人类可读名改为"全新测试设计"，并把最终报告改名为 `test-design-report.md`。

**Architecture:** 纯定位与命名调整，不改流水线节点、门禁语义或 schema。五个并行工作流按文件所有权互斥划分；每个工作流只改自己拥有的文件并在独立工作树提交，最后由 lead 合并、全量验证、统一构建。

**Tech Stack:** Node.js ≥ 20、TypeScript、tsx、esbuild、Vitest、React Testing Library。

**Spec:** `docs/superpowers/specs/2026-12-07-atd-qa-harness-positioning-design.md`

## Global Constraints

- 只改本计划清单内的文件。工作树里已有与本变更无关的未提交改动（如 `console/src/*`、`console/web/src/features/run/*`），不得混入或覆盖。
- **流水线显示名**：所有面向用户/代理的"首次设计""首次验收测试设计""首次测试设计"改为"全新测试设计"。**内部 ID `first-design`、DAG id、run intent 不变。**
- **例外**：`packaging/claude-code/commands/automate.md:200` 的"首次或全量运行"是序号/副词用法，不改；历史 spec 与 plan 中的"首次设计"作为历史记录保留。
- 机器标识符保持不变：流水线 ID（`first-design`、`change`、`automation`）、门禁编号、schema 字段名、插件 id `atd-test-design`（P3 另起）。
- 保留领域术语，禁止全局替换：`acceptance_criteria`、`test_type = acceptance`、"验收标准"、"契约验收"。
- `dist/`、`tools/atd/dist/cli.js` 是构建产物：只改源文件，集成阶段统一 `npm run build`；任何单个工作流不得自行构建。
- 每个工作流只提交自己拥有的文件；提交信息沿用仓库风格（`docs:` / `chore:` / `fix:` / `feat:`）。
- 跨工作流共享值固定：DAG 描述 `全新测试设计 DAG。`；报告名 `test-design-report.md`；报告标题 `# 测试设计报告`。

## 并行工作流与文件所有权

| 工作流 | 拥有文件 | 说明 |
|---|---|---|
| WS1 文档与技能 | `README.md`、两篇历史 spec 的注记、`skills/test-case-standard/SKILL.md`、`skills/automation-design/SKILL.md`、`skills/atd-pipeline/SKILL.md` | 产品身份、术语、流水线显示名 |
| WS2 宿主打包与发布元数据 | `packaging/claude-code/commands/{design,run,change,status}.md`、`packaging/dsh/lib/{workflow,tools,automation-workflow}.js`、`packaging/dsh/workflow-tool.js`、`packaging/dsh/workflows/design-seg1..5.workflow.js`、`packaging/dsh/README.md`、`.claude-plugin/marketplace.json`、`versions.lock`、`build.mjs` | 命令/DSH 文案、安装清单、版本 |
| WS3 编排与运行时 | `orchestration/dag/first-design.yaml`、`orchestration/dag/change.yaml`、`runtime/profiles/document-assembler.agent.yaml`、`runtime/prompts/document-assembler.md`、`runtime/prompts/module-case-designer.md`、`runtime/prompts/automation-designer.md`、`runtime/contracts/model-output-contract.md` | DAG 描述/输出、prompt、契约 |
| WS4 工具平面 | `tools/atd/render.ts`、`tools/atd/cli.ts`、`tools/atd/tool_contract.json`、`tools/atd/tests/test_full_pipeline.test.ts`、`tools/atd/tests/test_e2e_golden.test.ts` | 报告渲染与测试 |
| WS5 控制台 | `console/web/src/features/guide/{GuidePage.tsx,guideData.ts,guide.test.tsx}`、`console/web/src/features/artifacts/assurance.test.tsx` | 用户可见文案与测试 |

没有两个工作流共享文件。`README.md` 的多处改动由 WS1 一并完成；`packaging/dsh` 的所有文案由 WS2 一并完成；`first-design.yaml` 的描述与输出都由 WS3 完成；`render.ts` 的注释与标题都由 WS4 完成。这样并行时不会有同文件冲突。

## Review Focus

1. **误伤领域术语**：`acceptance_criteria` / "验收标准" 必须保留。任何工作流都不得用 `sed s/验收测试/.../g` 之类全量替换；只改清单里点名的短语。
2. **显示名与内部 ID 脱节**：文案必须是"全新测试设计"，但 `first-design`、`init-run --dag first-design`、run intent 必须保持原样；改错会让 Run Router 找不到流水线。
3. **旧运行兼容**：不要删除、移动或迁移已有 run 里的 `final/acceptance-test-design.md`；旧 `run.json` 记录各自路径，必须继续可读。
4. **构建竞态**：多个工作流同时跑 `npm run build` 会 `rm -rf dist/` 互相破坏；构建只在集成任务执行一次。
5. **控制台与 DAG 文案不一致**：WS3 的 DAG 描述与 WS5 的测试夹具都必须使用 `全新测试设计 DAG。`；WS5 的流水线标题必须是 `全新测试设计`。

---

### Task 1 (WS1): 产品身份、术语、流水线显示名与历史注记

**Files:**
- Modify: `README.md`（标题、1-5 行、11/34/112/222/247/309/440/453 行的"首次设计"）
- Modify: `skills/test-case-standard/SKILL.md:3`
- Modify: `skills/automation-design/SKILL.md:11`
- Modify: `skills/atd-pipeline/SKILL.md:3,93,98`
- Modify: `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`（文首注记）
- Modify: `docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md`（文首注记）

**Interfaces:**
- Produces: 无代码接口；产出统一的用户可见定位与流水线显示名，供发布说明引用。

- [ ] **Step 1: 确认当前状态失败**

Run:
```bash
grep -q "端到端 QA 测试 Agent Harness" README.md || echo "MISSING: new positioning"
grep -n "首次设计" README.md skills/atd-pipeline/SKILL.md
```
Expected: 第一行输出 `MISSING: new positioning`；第二行命中旧流水线名。

- [ ] **Step 2: 改写 README 标题、首段与术语**

把标题改为：
```markdown
# ATD —— 端到端 QA 测试 Agent Harness
```

把第 3 行改为：
```markdown
这是一个跑在 **Claude Code** 和 **DeepSeek Harness (DSH)** 上的 AI 原生 QA 测试 agent harness。
```

把第 5 行改为：
```markdown
它从需求与变更出发，产出可执行、可评审、可追溯的测试资产：测试设计报告、结构化 IR、测试用例、自动化代码与质量门禁证据；也能把文档解析成 Document/Interface IR、选择并检查规则、计算设计与变更指标、按黄金阈值评估运行结果，以及检索或挖掘经验。它还提供可选的自动化保障入口：把已批准的用例导出为 Case YAML v2、导入存量 YAML、生成统一的工作流计划，并能从用例推导自动化设计、生成可导入的 pytest 骨架并做静态校验；支持 `pytest-local` 真实执行与 `mock-pytest` 契约执行，并计算 E-G1–E-G5（含增量 E-C-G1–E-C-G5）。
```

在 `## 状态` 之前新增：
```markdown
## 术语

- **测试资产**：需求与策略、覆盖与测试点、测试用例、自动化代码与证据的统称。
- **验收测试**：测试层级之一（`test_type = acceptance`），不是产品名。
- **测试设计报告**：`final/test-design-report.md`，汇总设计资产与门禁证据。
- **全新测试设计**：首次运行的测试设计流水线（内部 ID `first-design`）。
```

- [ ] **Step 3: README 全文替换流水线显示名**

把 `README.md` 中 8 处"首次设计"改为"全新测试设计"，位置：11、34、112、222、247、309、440、453 行。逐处修改，不要用跨文件全局替换。

- [ ] **Step 4: 更新技能描述**

`skills/test-case-standard/SKILL.md:3` 的 description 改为：
```yaml
description: 测试用例标准：编写符合 ISO/IEC/IEEE 29119-3 字段、满足 ISTQB 九项质量标准和义务证据要求、可执行可判定的测试用例（test case standard, ISO 29119-3, nine criteria）。
```

`skills/automation-design/SKILL.md:11`：改为 `- 全新测试设计已通过 G5，准备把测试用例转成自动化。`

`skills/atd-pipeline/SKILL.md` 第 3、93、98 行：把"首次设计"改为"全新测试设计"。

- [ ] **Step 5: 给两篇历史 spec 加取代注记**

在 `2026-12-04-atd-dual-host-plugin-design.md` 的 `范围：` 行之后加：
```markdown
> 注：本文的产品定位与非目标（尤其 §1、§3 中"不生成也不执行测试代码"）已被
> `2026-12-07-atd-qa-harness-positioning-design.md` 取代；正文保留为历史记录。
```

在 `2026-12-05-atd-automation-assurance-design.md` 的 `范围：` 行之后加同一注记。两篇正文其余部分不动。

- [ ] **Step 6: 验证**

Run:
```bash
grep -q "端到端 QA 测试 Agent Harness" README.md && echo OK
grep -q "全新测试设计" README.md skills/atd-pipeline/SKILL.md && echo OK
grep -n "首次设计" README.md skills/atd-pipeline/SKILL.md skills/automation-design/SKILL.md || echo "no stale display name"
grep -q "已被" docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md && echo OK
grep -q "已被" docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md && echo OK
grep -n "acceptance_criteria\|验收标准" README.md skills/automation-design/SKILL.md | head
```
Expected: 四个 `OK`、`no stale display name`；最后一条仍能看到合法的领域术语。

- [ ] **Step 7: 提交**

```bash
git add README.md skills/test-case-standard/SKILL.md skills/automation-design/SKILL.md skills/atd-pipeline/SKILL.md docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md
git commit -m "docs: reposition ATD as QA test agent harness and rename first pipeline"
```

---

### Task 2 (WS2): 宿主打包文案与发布元数据

**Files:**
- Modify: `packaging/claude-code/commands/design.md:2,6,8`
- Modify: `packaging/claude-code/commands/run.md:2,62,95,124`
- Modify: `packaging/claude-code/commands/change.md:104`
- Modify: `packaging/claude-code/commands/status.md:79`
- Modify: `packaging/dsh/lib/workflow.js:60,62,77`
- Modify: `packaging/dsh/lib/tools.js:401`
- Modify: `packaging/dsh/lib/automation-workflow.js:134`
- Modify: `packaging/dsh/workflow-tool.js:112,141,325`
- Modify: `packaging/dsh/workflows/design-seg1.workflow.js` 至 `design-seg5.workflow.js` 第 1 行注释
- Modify: `packaging/dsh/README.md:110-114`
- Modify: `.claude-plugin/marketplace.json`（plugin description、metadata description、version）
- Modify: `versions.lock`（`adapter_claude_code`）
- Modify: `build.mjs:201`

**Interfaces:**
- Produces: 版本 `0.9.0`，供集成任务构建后校验 `dist/claude-code/.claude-plugin/plugin.json`。

- [ ] **Step 1: 确认当前状态失败**

Run:
```bash
grep -n "M4\|首次" .claude-plugin/marketplace.json build.mjs packaging/claude-code/commands/design.md packaging/claude-code/commands/run.md packaging/dsh/lib/workflow.js
```
Expected: 命中旧描述与旧流水线名。

- [ ] **Step 2: 更新 Claude Code 命令文档**

`packaging/claude-code/commands/design.md`：
```yaml
description: 运行 ATD 全新测试设计流水线（A1–A9）
```
```markdown
# ATD Design —— 全新测试设计流水线（A1–A9）
```
```markdown
对提供的文档运行完整的全新测试设计流水线。
```

`packaging/claude-code/commands/run.md` 第 2、62、95、124 行：把"首次设计"改为"全新测试设计"。

`packaging/claude-code/commands/change.md:104`：`每个启用阶段按与全新测试设计相同的流程执行：`

`packaging/claude-code/commands/status.md:79`：`  - 全新测试设计或变更计划未执行：\`/atd-test-design:run\`（用户确认后）；`

- [ ] **Step 3: 更新 DSH 文案**

`packaging/dsh/lib/workflow.js:60`：
```js
  description: '运行 ATD 全新测试设计流水线（A1–A9）。',
```

`packaging/dsh/lib/workflow.js:62`：
```js
    '当需要为需求文档完成一次完整、带门禁的全新测试设计时使用。',
```

`packaging/dsh/lib/workflow.js:77`：注释里的"首次设计"改为"全新测试设计"。

`packaging/dsh/lib/tools.js:401`：
```js
    description: '为运行渲染测试设计报告。',
```

`packaging/dsh/lib/automation-workflow.js:134`：
```js
    '当全新测试设计已批准，需要生成自动化代码、执行并完成自动化评审时使用。',
```

`packaging/dsh/workflow-tool.js` 第 112、141、325 行：把"首次设计"改为"全新测试设计"。

`packaging/dsh/workflows/design-seg1..5.workflow.js` 第 1 行注释：把"首次设计流水线"改为"全新测试设计流水线"。

`packaging/dsh/README.md:110-114`：表格中的"首次设计"改为"全新测试设计"。

- [ ] **Step 4: 更新 marketplace、build.mjs 与版本锁**

`.claude-plugin/marketplace.json` 的 `metadata.description` 改为：
```json
"description": "本地 ATD 插件市场（安装 dist/claude-code 构建产物）。"
```

`plugins[0]` 改为：
```json
"description": "ATD QA 测试 agent harness：从需求与变更到可执行、可评审的测试资产（M6）。",
"version": "0.9.0",
```

`build.mjs:201` 改为：
```js
    description: 'ATD QA 测试 agent harness：从需求与变更到可执行、可评审的测试资产（M6）。',
```

`versions.lock` 改为：
```toml
adapter_claude_code = "0.9.0"
```

- [ ] **Step 5: 验证**

Run:
```bash
node -e "const j=JSON.parse(require('fs').readFileSync('.claude-plugin/marketplace.json','utf8')); if(j.plugins[0].version!=='0.9.0') process.exit(1); console.log('marketplace OK')"
grep -q 'adapter_claude_code = "0.9.0"' versions.lock && echo "versions OK"
grep -rn "首次设计\|验收测试设计" packaging/claude-code/commands/design.md packaging/claude-code/commands/run.md packaging/claude-code/commands/change.md packaging/claude-code/commands/status.md packaging/dsh/lib/ packaging/dsh/workflow-tool.js packaging/dsh/workflows/ packaging/dsh/README.md || echo "no stale display name"
grep -q "M4" .claude-plugin/marketplace.json build.mjs && echo "STALE M4" || echo "M6 OK"
```
Expected: `marketplace OK`、`versions OK`、`no stale display name`、`M6 OK`。注意 `automate.md` 的"首次或全量运行"不在检查范围。

- [ ] **Step 6: 提交**

```bash
git add .claude-plugin/marketplace.json versions.lock build.mjs packaging/claude-code/commands/design.md packaging/claude-code/commands/run.md packaging/claude-code/commands/change.md packaging/claude-code/commands/status.md packaging/dsh/lib/workflow.js packaging/dsh/lib/tools.js packaging/dsh/lib/automation-workflow.js packaging/dsh/workflow-tool.js packaging/dsh/workflows/design-seg1.workflow.js packaging/dsh/workflows/design-seg2.workflow.js packaging/dsh/workflows/design-seg3.workflow.js packaging/dsh/workflows/design-seg4.workflow.js packaging/dsh/workflows/design-seg5.workflow.js packaging/dsh/README.md
git commit -m "chore: align packaging metadata and rename first pipeline to full test design"
```

---

### Task 3 (WS3): DAG、Profile、运行时 Prompt 与契约

**Files:**
- Modify: `orchestration/dag/first-design.yaml:3,102`
- Modify: `orchestration/dag/change.yaml:71`
- Modify: `runtime/profiles/document-assembler.agent.yaml:38`
- Modify: `runtime/prompts/document-assembler.md:5,11,34`
- Modify: `runtime/prompts/module-case-designer.md:5`
- Modify: `runtime/prompts/automation-designer.md:5`
- Modify: `runtime/contracts/model-output-contract.md:56-58`

**Interfaces:**
- Produces: DAG 描述固定为 `全新测试设计 DAG。`；产物名固定为 `test-design-report.md`（WS4/WS5 依赖这两个值）。

- [ ] **Step 1: 确认当前状态失败**

Run:
```bash
grep -n "验收测试设计\|首次设计\|acceptance-test-design.md" orchestration/dag/first-design.yaml orchestration/dag/change.yaml runtime/profiles/document-assembler.agent.yaml runtime/prompts/*.md runtime/contracts/model-output-contract.md
```
Expected: 命中旧描述与旧文件名。

- [ ] **Step 2: 更新 DAG 描述与输出**

`orchestration/dag/first-design.yaml:3`：
```yaml
description: 全新测试设计 DAG。
```

`orchestration/dag/first-design.yaml:102` 与 `orchestration/dag/change.yaml:71` 的 outputs 条目改为：
```yaml
      - test-design-report.md
```

- [ ] **Step 3: 更新 Profile 输出 schema**

`runtime/profiles/document-assembler.agent.yaml:38`：
```yaml
    schema: test-design-report.md
```

- [ ] **Step 4: 更新三个 Prompt**

`runtime/prompts/document-assembler.md:5` 改为：
```markdown
生成测试设计报告中的叙述性章节。确定性的文档骨架和覆盖率表格由工具平面渲染；你只负责撰写引用产物的叙述。
```

删除第 11 行的整条：
```markdown
- 如果存在，读取 `${PLUGIN_ROOT}/templates/acceptance-test-design.md.tmpl`。
```

第 34 行改为：
```markdown
`<run_dir>/final/test-design-report.md`。
```

`runtime/prompts/module-case-designer.md:5` 改为：
```markdown
把分配给你的模块的测试点转换为可执行、可判定的测试用例。
```

`runtime/prompts/automation-designer.md:5` 改为：
```markdown
把已批准的测试用例转换为自动化能力清单、用例绑定与未解析项，推导并校验
```

- [ ] **Step 5: 更新运行时契约**

`runtime/contracts/model-output-contract.md` 第 56-58 行：把"首次设计"改为"全新测试设计"。

- [ ] **Step 6: 验证**

Run:
```bash
node --input-type=module -e "import {parse} from 'yaml'; import {readFileSync} from 'node:fs'; for (const f of ['orchestration/dag/first-design.yaml','orchestration/dag/change.yaml','runtime/profiles/document-assembler.agent.yaml']) { parse(readFileSync(f,'utf8')); console.log('YAML OK', f) }"
grep -rn "验收测试设计\|首次设计\|acceptance-test-design.md\|templates/acceptance" orchestration/ runtime/profiles/ runtime/prompts/ runtime/contracts/ || echo "no stale references"
grep -q "description: 全新测试设计 DAG。" orchestration/dag/first-design.yaml && echo "DAG desc OK"
grep -q "test-design-report.md" runtime/profiles/document-assembler.agent.yaml && echo "profile OK"
```
Expected: 三行 `YAML OK`、`no stale references`、`DAG desc OK`、`profile OK`。

- [ ] **Step 7: 提交**

```bash
git add orchestration/dag/first-design.yaml orchestration/dag/change.yaml runtime/profiles/document-assembler.agent.yaml runtime/prompts/document-assembler.md runtime/prompts/module-case-designer.md runtime/prompts/automation-designer.md runtime/contracts/model-output-contract.md
git commit -m "docs(runtime): rename final report and first pipeline display name"
```

---

### Task 4 (WS4): 工具平面报告渲染与测试

**Files:**
- Modify: `tools/atd/tests/test_full_pipeline.test.ts:363`
- Modify: `tools/atd/tests/test_e2e_golden.test.ts:230`
- Modify: `tools/atd/render.ts:1,147`
- Modify: `tools/atd/cli.ts:1455`
- Modify: `tools/atd/tool_contract.json:32`

**Interfaces:**
- Consumes: WS3 约定的产物名 `test-design-report.md`、标题 `# 测试设计报告`。
- Produces: `render-doc` 写 `<run_dir>/final/test-design-report.md`。

- [ ] **Step 1: 先改测试（失败测试）**

`tools/atd/tests/test_full_pipeline.test.ts:363` 的期望标题改为：
```ts
      '# 测试设计报告',
```

`tools/atd/tests/test_e2e_golden.test.ts:230` 改为：
```ts
  assert.ok(existsSync(join(runDir, 'final', 'test-design-report.md')));
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
node --import tsx --test tools/atd/tests/test_full_pipeline.test.ts tools/atd/tests/test_e2e_golden.test.ts
```
Expected: 失败，原因是渲染标题仍是 `# 验收测试设计`、输出仍是 `final/acceptance-test-design.md`。

- [ ] **Step 3: 改实现**

`tools/atd/render.ts:1`：
```ts
/** 确定性测试设计报告渲染器。 */
```

`tools/atd/render.ts:147`：
```ts
    '# 测试设计报告',
```

`tools/atd/cli.ts:1455`：
```ts
  const output = join(runDir, 'final', 'test-design-report.md');
```

`tools/atd/tool_contract.json:32`：
```json
      "outputs": ["final/test-design-report.md"]
```

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
node --import tsx --test tools/atd/tests/test_full_pipeline.test.ts tools/atd/tests/test_e2e_golden.test.ts
npm run typecheck
```
Expected: 两个测试文件 PASS；typecheck 无错误。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/render.ts tools/atd/tool_contract.json tools/atd/tests/test_full_pipeline.test.ts tools/atd/tests/test_e2e_golden.test.ts
git add -p tools/atd/cli.ts
git commit -m "feat(atd): emit test-design-report.md as final report"
```

注意：`tools/atd/cli.ts` 里已有与本任务无关的未提交改动；只提交本任务修改的 1455 行所在文件时，用 `git add -p` 或先确认 diff 只包含本任务的改动，避免把无关工作带进提交。如果工作流在独立工作树中运行，则不受此影响。

---

### Task 5 (WS5): 控制台 Guide 文案与测试

**Files:**
- Modify: `console/web/src/features/guide/GuidePage.tsx:64,67,166`
- Modify: `console/web/src/features/guide/guideData.ts:12,61`
- Modify: `console/web/src/features/guide/guide.test.tsx:55,91,97`（并新增断言）
- Modify: `console/web/src/features/artifacts/assurance.test.tsx:50`

**Interfaces:**
- Consumes: WS3 的 DAG 描述 `全新测试设计 DAG。`；流水线标题 `全新测试设计`。

- [ ] **Step 1: 先改测试（失败测试）**

`console/web/src/features/guide/guide.test.tsx`：
- 第 55 行夹具 `description` 改为 `'全新测试设计 DAG。'`；
- 第 91 行断言改为 `screen.findByRole('heading', { name: '全新测试设计' })`；
- 第 97 行断言改为 `screen.getByText('全新测试设计 DAG。')`；
- 在同一个 `it` 中增加：
```tsx
    expect(
      screen.getByRole('heading', { name: /到可执行、可评审的测试资产/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/不生成、也不执行测试代码/),
    ).not.toBeInTheDocument();
```

`console/web/src/features/artifacts/assurance.test.tsx:50` 的夹具理由改为 `'没有基线，先做全新测试设计'`。

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
cd console/web && npm test -- src/features/guide/guide.test.tsx
```
Expected: 失败——界面仍是旧标题，且仍包含"不生成、也不执行测试代码"。

- [ ] **Step 3: 改文案**

`GuidePage.tsx` 的 h1 内容改为：
```tsx
                从需求与变更
                <br />
                到可执行、可评审的测试资产。
```

第 67 行的副文案改为：
```tsx
                ATD 用设计、变更与自动化链路组织代理、规则与覆盖义务，在每次发布前留下完整证据。
```

第 166 行的说明改为：
```tsx
              ATD 负责把需求与变更转化为可评审、可执行的测试资产，并用门禁留下可追溯的证据。
```

`guideData.ts:12` 改为：
```ts
  'first-design': { title: '全新测试设计' },
```

`guideData.ts:61` 改为：
```ts
  'document-render': '渲染测试设计报告',
```

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
cd console/web && npm test -- src/features/guide/guide.test.tsx src/features/artifacts/assurance.test.tsx
```
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/guide/GuidePage.tsx console/web/src/features/guide/guideData.ts console/web/src/features/guide/guide.test.tsx console/web/src/features/artifacts/assurance.test.tsx
git commit -m "feat(console-web): align guide copy and pipeline name with QA harness positioning"
```

---

### Task 6 (Lead, integration): 合并、全量验证与构建

**Files:** 无新增；验证所有工作流产物。

**Interfaces:**
- Consumes: 五个工作流的提交。

- [ ] **Step 1: 合并并按文件所有权复核**

确认没有工作流越界修改他人文件：
```bash
git status --short
git diff --stat
```
Expected: 只有本计划清单内文件发生变化；无关的既有改动保持原样。

- [ ] **Step 2: 全量测试**

```bash
npm run typecheck
npm run test:atd
(cd console && npm test)
(cd console/web && npm test)
```
Expected: 全部 PASS。

- [ ] **Step 3: 构建并校验安装清单**

```bash
npm run build
node -e "const j=JSON.parse(require('fs').readFileSync('dist/claude-code/.claude-plugin/plugin.json','utf8')); console.log(j.description, j.version)"
```
Expected: 描述为 `ATD QA 测试 agent harness：从需求与变更到可执行、可评审的测试资产（M6）。`，版本为 `0.9.0`。

- [ ] **Step 4: 定向 grep 复核**

```bash
grep -rn "验收测试设计\|验收测试用例\|测试设计与变更保障" README.md packaging/ runtime/ orchestration/ skills/ tools/atd/*.ts console/web/src/features/guide/ build.mjs .claude-plugin/ || echo "no stale product wording"
grep -rn "首次设计" README.md packaging/ runtime/ orchestration/ skills/ console/web/src/features/ || echo "no stale pipeline display name"
grep -rn "acceptance_criteria" schemas/ runtime/prompts/ tools/atd/*.ts | head
grep -rn "test_type.*acceptance\|acceptance.*test_type" . --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist | head
```
Expected: 第一条输出 `no stale product wording` 或只命中合法历史注记；第二条允许命中 `automate.md:200` 的"首次或全量运行"；后两条仍能命中合法的领域术语。`first-design`（连字符）不受影响。

- [ ] **Step 5: 旧运行兼容抽查**

取一个已有 run 目录（若存在）：
```bash
ls .atd/*/final/acceptance-test-design.md 2>/dev/null | head
```
Expected: 旧文件仍在；不删除、不迁移。

- [ ] **Step 6: 控制台构建同步（如仓库流程要求）**

按项目记忆 `console-plugin-build-sync`：如果需要在控制台/插件中看到新前端文案，运行控制台前端构建并把产物同步到插件缓存与 marketplace dist。此步骤不改源码。

- [ ] **Step 7: 集成提交（如有构建产物需要提交）**

```bash
git add dist/
git commit -m "chore: rebuild dist for QA harness positioning"
```

若仓库约定不提交 `dist/`，跳过此步。

---

## 完成标准

- 所有用户可见文案与代理提示使用 QA harness / 测试资产定位，不再把"验收测试设计"当产品名。
- 首次流水线的人类可读名统一为"全新测试设计"，内部 ID `first-design` 保持不变。
- 新运行的最终报告为 `final/test-design-report.md`，标题为 `# 测试设计报告`。
- 旧运行仍可读，领域术语 `acceptance_criteria` / `test_type = acceptance` / "验收标准"未被误改。
- `npm run typecheck`、`npm run test:atd`、控制台前后端测试全部通过。
- `npm run build` 生成的安装清单描述与版本正确（`0.9.0`）。
