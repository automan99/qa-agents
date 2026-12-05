# 自动化交付命令参考（批次 A）

本文档覆盖自动化保障（E1–E12）中批次 A 落地的 CLI 命令、输入、输出、退出码与门禁语义。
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

## check-automation-gate

运行自动化门禁。完整集合：

```bash
node --import tsx tools/atd/cli.ts check-automation-gate \
  --gate E-G1 \
  --run-dir <run> \
  [--baseline-dir <baseline>] \
  [--change-set <path>] \
  [--required-case-ids a,b] \
  [--assurance-scope contract|assurance] \
  [--allow-mock] [--allow-flaky] [--json]
```

| 门禁 | 含义 | 主要输入 | 基线要求 |
|---|---|---|---|
| `E-G1` | 自动化设计门禁 | `automation-design-ir`、`keyword-ir`、`test-case-ir` | 不需要 |
| `E-G2` | 代码静态门禁 | `code-manifest`、生成代码、`test-case-ir` | 不需要 |
| `E-G3` | 执行门禁 | `execution-report-ir`、`flake-report-ir`、计划/用例 IR | 不需要 |
| `E-G4` | 独立评审门禁 | `automation-review-report`、`automation-coverage-ir` | 不需要 |
| `E-G5` | 发布/封存门禁 | 评审、覆盖、执行证据、`automation-baseline-manifest` | 可选 |
| `E-C-G1` | 增量基线可复核 | 封存基线、变更集、增量计划 | 必需 |
| `E-C-G2` | 增量代码门禁 | 增量计划、`validateCode`、保留/移除代码 | 必需 |
| `E-C-G3` | 增量执行门禁 | 增量计划的受影响用例 + 执行结果 | 必需 |
| `E-C-G4` | 增量评审门禁 | 评审报告覆盖受影响代码 | 必需 |
| `E-C-G5` | 增量封存门禁 | E-C-G4 通过、受影响执行证据 | 必需 |

选项说明：

- `--gate`（必需）：上表任一取值。
- `--run-dir`（必需）：运行目录。
- `--baseline-dir`：`E-C-G1`–`E-C-G5` 必需；`E-G5` 可选（用于绑定发布基线）。
- `--change-set`：增量门禁可显式指定 `automation-change-set.json`；缺省读取
  `<run>/artifacts/automation-change-set.json`，缺失时按基线/运行确定性补建。
- `--required-case-ids`：仅 `E-G5`/`E-C-G5` 使用，把必测集合收窄到给定用例。
- `--assurance-scope`：仅 `E-G5`/`E-C-G5` 使用；`run.json` 显式声明优先。
- `--allow-mock`/`--allow-flaky`：仅执行类门禁（`E-G3`/`E-C-G3`）使用；
  `contract` scope 才允许 mock，`assurance` scope 下即使传入也会阻断。

退出码：`0` 门禁通过；`1` 门禁失败（stderr/JSON 含 blockers）；`2` 用法错误
（如增量门禁缺少 `--baseline-dir`、未知门禁）。

### 门禁语义要点

- **E-G3**：未归因失败、blocked、无理由 skip 会被阻断；`contract` scope 允许
  `mock-pytest`，`assurance` scope 禁止 mock 证据。
- **E-G4**：评审结论、findings、输入哈希、静态校验、flake 与覆盖义务全部由工具平面
  复核；自由文本结论不采信。
- **E-G5**：`contract` scope 允许 mock 与 `verified=0`，但必须 `assurance_open=true`；
  `assurance` scope 要求真实执行证据且不得使用 mock。
- **增量门禁（E-C-\*）**：只要求受影响用例重跑/重评审；未受影响用例绝不当作
  “已重新验证”，其证明来自封存基线 manifest 的哈希。`E-C-G5` 只封存新基线，
  不自动发布。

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
- 退出码：`0` 成功；`1` 参数非法或写入失败。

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
- 退出码：`0` 成功；`1` 门禁未通过、缺少基线或封存失败。

## publish-automation-code

按封存基线把自动化代码复制到目标根（**仅复制，不做 git 提交**）：

```bash
node --import tsx tools/atd/cli.ts publish-automation-code \
  --run-dir <run> \
  --baseline-dir <baseline> \
  --target-root <repo> \
  [--dry-run] [--force] [--json]
```

- 输入：`--run-dir`、`--baseline-dir`、`--target-root`（必需）。
- `--dry-run`：只计算动作与漂移，不写目标文件。
- `--force`：目标文件哈希与基线不一致时仍覆盖；否则漂移会阻断。
- 输出：写发布记录（含 `status`、`files`、`dry_run`、`error`）；默认打印记录路径与
  状态，`--json` 输出完整记录。
- 退出码：`0` 记录状态为 `published`；`1` 为 `publish_failed` 或执行错误。
- 门禁（含 E-G5/E-C-G5）不会自动发布；发布必须显式调用本命令。

## 示例：完整自动化链

```bash
node --import tsx tools/atd/cli.ts derive-automation-design --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts plan-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts scaffold-automation --run-dir <run> --project order --json
node --import tsx tools/atd/cli.ts validate-code --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G1 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G2 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G3 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G4 --run-dir <run> --json
node --import tsx tools/atd/cli.ts check-automation-gate --gate E-G5 --run-dir <run> --json
node --import tsx tools/atd/cli.ts seal-automation-baseline --run-dir <run> --baseline-dir <baseline> --gate E-G5 --json
node --import tsx tools/atd/cli.ts publish-automation-code --run-dir <run> --baseline-dir <baseline> --target-root <repo> --dry-run --json
```

环境档案（`environment-profile-ir`，E3.5）、`lingce` 执行适配器以及
browser/mcp/desktop 场景仍未实现，不在批次 A 范围内。
