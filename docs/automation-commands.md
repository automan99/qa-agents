# 自动化交付命令参考（批次 A）

本文档覆盖自动化保障（E1–E13）中批次 A 落地的 CLI 命令、输入、输出、退出码与门禁语义。
所有命令都通过 Node 工具平面运行，不依赖 Python：

```bash
node --import tsx tools/atd/cli.ts <command> [options]
```

通用约定：

- `<run>` 指运行目录（含 `run.json`、`artifacts/`、`gates/`）。
- 退出码 `0` 表示成功/门禁通过；`1` 表示门禁失败或执行错误；`2` 表示用法错误
  （缺少必需参数、未知门禁/选项）。
- `--json` 输出机器可读 JSON；其余情况输出人类可读文本。
- 所有门禁结果写入 `gates/<gate>.json`，并（存在 `run.json` 时）更新
  `run.json.gates`。
- DSH 的 `atd_run_automation_workflow` 顺序工作流执行到 E11/E-G4；E-G5、评审前/后
  审批、封存与发布需按本文命令显式调用。`atd_run_automation_change_workflow`
  已按 E-C1→…→E-C-G5→封存→渲染 `automation-report.md` 执行。

## init-run

创建运行目录，并把 automation profile 与运行级 `assurance_scope` 写入 `run.json`：

```bash
node --import tsx tools/atd/cli.ts init-run \
  --project <project> \
  --doc <doc> \
  [--dag first-design|change] \
  [--automation off|auto|full] \
  [--automation-scope full|incremental] \
  [--assurance-scope assurance|contract]
```

- `--assurance-scope` 默认 `assurance`；`contract` 表示执行证据来自 mock/契约桩，
  只有显式声明后才允许 `E-C-G3`/`E-G5` 按契约范围放行 mock 证据；`E-G3` 当前仍
  没有 assurance-scope 守卫，`--allow-mock` 会直接放行（已知缺口，跟踪于 R-011）；
  发布仍需 `publish-automation-code --allow-contract`。
- 缺省值会写入 `run.json.assurance_scope`，门禁以该字段为权威值，不再依赖
  “字段缺失 = assurance”的隐式回退。

## set-assurance-scope

为既有运行更新运行级保障范围：

```bash
node --import tsx tools/atd/cli.ts set-assurance-scope \
  --run-dir <run> \
  --scope contract|assurance \
  [--force --reason <text>] \
  [--json]
```

- 只写 `run.json.assurance_scope`，不改 automation profile、门禁结果或产物状态。
- 非法 scope 在取锁前拒绝；用于修复旧入口创建、缺少该声明的运行。
- 允许补写缺失值、`contract → assurance`（收紧）与同值幂等；`assurance →
  contract` 是削弱证据要求的降级，必须显式 `--force` 并记录一条决策，不能静默自豁免。

## build-automation-coverage

从 `test-case-ir`、计划、清单与执行报告推导三层覆盖台账。

- assurance scope 下，缺少 `coverage-obligation-ir.json` 会阻断 E-G5；唯一例外是
  交付/测试夹具：必须同时满足 `run.json.obligation_source='synthetic'` 与
  coverage IR 中由工具写入的 `synthetic_obligations=true`。该标记只能通过
  `buildAutomationCoverage({ allowSyntheticObligations: true })` 产生，普通 CLI
  不暴露开关，因此只改 `run.json` 无法自豁免。
- contract scope 的 coverage 恒为 `verified=false`、`summary.verified=0` 且
  `assurance_open=true`；mock 证据只记入契约参考，不冒充正式保障。

## check-automation-gate

运行自动化门禁。完整集合：

```bash
node --import tsx tools/atd/cli.ts check-automation-gate \
  --gate E-G1 \
  --run-dir <run> \
  [--baseline-dir <baseline>] \
  [--change-set <path>] \
  [--assurance-scope contract|assurance] \
  [--allow-mock] [--allow-flaky] [--json]
```

| 门禁 | 含义 | 主要输入 | 基线要求 |
|---|---|---|---|
| `E-G1` | 自动化设计门禁 | `automation-design-ir`、`keyword-ir`、`test-case-ir` | 不需要 |
| `E-G2` | 代码静态门禁 | `code-manifest`、生成代码、`test-case-ir` | 不需要 |
| `E-G3` | 执行门禁 | `execution-report-ir`、`flake-report-ir`、计划/用例 IR | 不需要 |
| `E-G4` | 独立评审门禁 | `automation-review-report`、`automation-coverage-ir` | 不需要 |
| `E-G5` | 发布/封存门禁 | 评审、覆盖、执行证据 | 不适用（不读取基线） |
| `E-C-G1` | 增量基线可复核 | 封存基线、变更集、增量计划 | 必需 |
| `E-C-G2` | 增量代码门禁 | 增量计划、`validateCode`、保留/移除代码 | 必需 |
| `E-C-G3` | 增量执行门禁 | 增量计划的受影响用例 + 执行结果 | 必需 |
| `E-C-G4` | 增量评审门禁 | 评审报告覆盖受影响代码 | 必需 |
| `E-C-G5` | 增量封存门禁 | E-C-G1–E-C-G4 全部 pass、受影响执行证据 | 必需 |

`E-C-G5` 的额外前置条件：`gates/E-C-G1.json`–`gates/E-C-G4.json` 必须全部
`status=pass`，且 `code-manifest`、`execution-report-ir`、
`automation-review-report`、`automation-coverage-ir` 的状态均为 `approved`。

选项说明：

- `--gate`（必需）：上表任一取值。
- `--run-dir`（必需）：运行目录。
- `--baseline-dir`：`E-C-G1`–`E-C-G5` 必需；`E-G5` 不读取基线（传入无效果），
  发布/封存基线由 `seal-automation-baseline` 写入。
- `--change-set`：增量门禁（`E-C-G1`–`E-C-G5`）可显式指定
  `automation-change-set.json`；缺省读取 `<run>/artifacts/automation-change-set.json`，
  缺失时按基线/运行确定性补建。
- `--required-case-ids`：**对 `E-G5`/`E-C-G5` 无效**。`E-G5` 会忽略并给出
  `required_case_ids_ignored` 警告；`E-C-G5` 不经此选项，必测集合始终由
  `changeSet.cases.added ∪ changed` 推导。不要用它收窄必测集合。
- `--assurance-scope`：仅 `E-G5` 分支接受。只在 `run.json` 已显式声明
  `assurance_scope` 时被采纳；未声明时忽略该选项并给出
  `assurance_scope_option_requires_run_declaration` 警告，按 `assurance` 处理。
  `E-C-G5` 不接受该选项（经变更门禁分支路由，选项不会转发）。
- `--allow-mock`：仅 `E-G3` 会转发给执行门禁，`true` 时直接放行 mock 证据；
  当前 `E-G3` 没有 assurance-scope 守卫（已知缺口，见后续修复）。
  `E-C-G3` 忽略该标志，mock 放行只由 `run.json.assurance_scope=contract` 决定；
  其余门禁忽略 `--allow-mock`。
- `--allow-flaky`：`E-G3` 与 `E-C-G3` 使用，其余门禁忽略。

退出码：`0` 门禁通过；`1` 门禁失败（stderr/JSON 含 blockers）；`2` 用法错误
（如增量门禁缺少 `--baseline-dir`、未知门禁/选项取值）。

### 门禁语义要点

- **E-G3**：未归因失败、blocked、无理由 skip 会被阻断。`--allow-mock` 为 `true`
  时直接允许 mock 证据，不区分 `assurance_scope`（已知缺口，待后续修复）。
- **E-C-G3**：mock 放行由 `run.json.assurance_scope` 权威裁决（仅 `contract`），
  不受 `--allow-mock` 影响。
- **E-G4**：评审结论、findings、输入哈希、静态校验、flake 与覆盖义务全部由工具平面
  复核；自由文本结论不采信。
- **E-G5**：`contract` scope 允许 mock 与 `verified=0`，但必须 `assurance_open=true`；
  `assurance` scope 要求真实执行证据且不得使用 mock。`E-G5` 只计算门禁，不读取
  `--baseline-dir`；封存由 `seal-automation-baseline` 完成。
- **增量门禁（E-C-\*）**：只要求受影响用例重跑/重评审；未受影响用例绝不当作
  “已重新验证”，其证明来自封存基线 manifest 的哈希。`E-C-G5` 只封存新基线，
  不自动发布。

## approve-automation-artifacts

按各 owning 模块的 `content_hash` 口径批准自动化产物（不经过设计/变更的通用
lifecycle 重封存）：

```bash
node --import tsx tools/atd/cli.ts approve-automation-artifacts \
  --run-dir <run> \
  [--phase pre-review|post-review|all] \
  [--json]
```

- `pre-review`：批准 `code-manifest`（要求 E-G2/E-C-G2 pass）与
  `execution-report-ir`（要求 E-G3/E-C-G3 pass），**必须在写评审报告之前**执行，
  这样评审绑定的 `input_manifest_hash` 在批准后保持稳定。
- `post-review`：批准 `automation-review-report` 与 `automation-coverage-ir`
  （要求 E-G4/E-C-G4 pass），必须在 E-G4 之后、E-G5/E-C-G5 与封存之前执行。
- 哈希口径：`code-manifest` → `manifestContentHash`；`execution-report-ir` →
  `executionReportContentHash`；`automation-coverage-ir` →
  `automationCoverageContentHash`；`automation-review-report` →
  `computeContentHash`。
- `all`（默认）依次执行两个 phase；任一 blocker 存在时不写任何产物（fail closed）。
- 输出：`{ status: "pass"|"fail", approved: string[], blockers: string[] }`。
- 退出码：`0` 全部批准；`1` 存在 blocker 或运行期错误。
- 通用 `transition-artifact` 拒绝 `code_manifest`/`execution_report_ir`/
  `automation_coverage_ir`，必须使用本命令，避免通用重封存破坏 owning 哈希。

## set-automation-profile

设置/更新 `run.json` 的 `capability_profile.automation`：

```bash
node --import tsx tools/atd/cli.ts set-automation-profile \
  --run-dir <run> \
  --enabled true|false \
  [--scope full|incremental] \
  [--scenes common]... \
  [--execution-adapter pytest-local|mock-pytest]
```

- 输入：`--run-dir`、`--enabled`（必需）；`--scope` 默认 `full`（`enabled=false`
  时写 `off`）；`--scenes` 可重复，缺省 `common`；`--execution-adapter` 默认
  `pytest-local`。
- 输出：stdout 打印更新后的 automation profile JSON。
- 退出码：`0` 成功；`1` 运行期写入/校验失败；`2` 参数解析错误
  （如 `--enabled`/`--scope` 取值不在允许枚举内、缺少必需参数）。

## seal-automation-baseline

封存自动化基线，要求对应发布门禁已通过：

```bash
node --import tsx tools/atd/cli.ts seal-automation-baseline \
  --run-dir <run> \
  --baseline-dir <baseline> \
  [--gate E-G5|E-C-G5] \
  [--json]
```

- 输入：`--run-dir`、`--baseline-dir`（必需）；`--gate` 可显式指定，缺省按
  `run.json` 的 automation profile 推导（无法推导时报错）。
- 前置条件：`gates/<gate>.json` 必须存在且 `status=pass`。
- 输出：写 `<baseline>/automation-baseline-manifest.json`；默认打印 manifest 路径，
  `--json` 输出 `{ baseline_dir, manifest_path, manifest }`。
- 增量封存（`E-C-G5`）会写入 `parent_baseline_id` 与 `change_set_hash`；重复封存会
  失败，manifest 哈希可复核。
- 自动化基线只由本命令封存；通用 `publish-baseline` 仅用于设计/变更基线，
  不写 `automation-baseline-manifest.json`，也不参与 E-G5/E-C-G5。
- 退出码：`0` 成功；`1` 门禁未通过、缺少基线或封存失败。

## publish-automation-code

按封存基线把自动化代码复制到目标根（**仅复制，不做 git 提交**）：

```bash
node --import tsx tools/atd/cli.ts publish-automation-code \
  --run-dir <run> \
  --baseline-dir <baseline> \
  --target-root <repo> \
  [--dry-run] [--force] [--allow-contract] [--json]
```

- 输入：`--run-dir`、`--baseline-dir`、`--target-root`（必需）。
- `--dry-run`：只计算动作与漂移，不写目标文件；默认执行复制，`--dry-run` 仅预演。
- `--force`：目标文件哈希与基线不一致时仍覆盖；否则漂移会阻断。
- contract-scope 基线默认阻断发布；`--allow-contract` 显式放行并在发布记录中写入
  `assurance_scope`/`assurance_open`。
- 输出：写发布记录（含 `status`、`files`、`dry_run`、`error`、`assurance_scope`、
  `assurance_open`）；默认打印记录路径与状态，`--json` 输出完整记录。
- 退出码：`0` 记录状态为 `published`；`1` 为 `publish_failed` 或执行错误（含
  未显式允许的 contract 基线）。
- 写目标前被拒绝的发布（如未显式允许的 contract 基线、路径越界、基线被篡改）
  不写 `publish-record.json`、不触碰目标仓库，但会在 `logs/audit.jsonl` 追加
  `automation_publish_refused` 事件（含 `target_writes: false`）。
- 门禁（含 E-G5/E-C-G5）不会自动发布；发布必须显式调用本命令。

## render-doc

渲染运行的人类可读报告。`kind` 缺省为 `design`；自动化链路使用 `--kind automation`。
`render-doc` 不接受 `--json`，传入会按用法错误退出 2：

```bash
node --import tsx tools/atd/cli.ts render-doc \
  --run-dir <run> \
  [--kind design|automation] \
  [--baseline-dir <baseline>]
```

- `render-doc --kind automation` 读取 `<run>/artifacts/*.json`（以及显式提供时的外部基线目录），
  生成 `<run>/final/automation-report.md`；不读取 `run.json`。
- `kind` 缺省为 `design`，写 `<run>/final/test-design-report.md`；未知 `kind` 是用法错误。
- 渲染是只读汇总：**不计算门禁、不新增门禁**，也不改变 E-G5/E-C-G5 结论。
- 控制台“报告”标签可直接查看渲染后的 `automation-report.md`。
- 退出码：`0` 渲染成功；产物缺失时仍写出部分报告并在待定项列出缺失产物（退出 `0`）；`2` 用法错误（如未知 `kind` 或传入 `--json`）；`1` 写入失败。

## 示例：完整自动化链

```bash
node --import tsx tools/atd/cli.ts derive-automation-design --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts plan-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts scaffold-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts validate-code --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G1 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G2 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G3 --run-dir <run> --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase pre-review --json
# 写 automation-review-report.json（绑定 automation-review-input 的哈希）
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G4 --run-dir <run> --json
node --import tsx tools/atd/cli.ts approve-automation-artifacts --run-dir <run> --phase post-review --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G5 --run-dir <run> --json
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --gate E-G5 --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --baseline-dir <baseline> --target-root <repo> --dry-run --json
node --import tsx tools/atd/cli.ts render-doc --run-dir <run> --kind automation --baseline-dir <baseline>
```

环境档案（`environment-profile-ir`，E3.5）、`lingce` 执行适配器以及
browser/mcp/desktop 场景仍未实现，不在批次 A 范围内。
