# Python → Node/TypeScript 迁移设计

日期：2026-12-05
状态：Node 实现完成（Python 源码与 requirements 已移除）

## 1. 目标

把 ATD 确定性工具平面及其脚本从 Python 迁移到 Node.js/TypeScript，
使仓库不再需要 Python 运行时即可产出与消费同样的资产。

迁移对象：

- `tools/atd/*.py`（43 个模块，约 17k 行）
- `tools/atd/tests/*.py`（76 个测试文件，约 15k 行）
- `build.py`
- `evaluation/run_eval.py`、`run_golden.py`、`run_golden_eval.py`、`run_model_contract.py`
- `conformance/run_conformance.py`
- `console/src/toolPlane.ts` 与 `packaging/dsh/lib/cli.js` 里的 Python 子进程调用
- `requirements.txt`、`requirements-optional.txt` 与 README 中的 Python 环境说明

## 2. 非目标

- 不改资产格式、schema、CLI 子命令与参数、JSON/YAML 文件布局。
- 不改主机打包结构（`dist/claude-code`、`dist/dsh`）与运行时契约。
- 不重新设计业务逻辑；Node 版本必须复刻 Python 版本的判定与错误消息。
- 不在迁移过程中删除 Python 源码；等 Node 测试全绿后再统一移除。

## 3. 目标结构

```text
package.json                    根包（仅工具平面依赖与脚本）
tsconfig.atd.json               工具平面类型检查配置
tools/atd/*.ts                  与 Python 模块同名的 TypeScript 源码
tools/atd/tests/*.test.ts       node:test 测试（与 Python 测试文件一一对应）
tools/atd/dist/                 esbuild 产物（gitignore）
build.mjs                       由 build.py 迁移
evaluation/*.ts / *.mjs         由 evaluation/*.py 迁移
conformance/run_conformance.ts  由 run_conformance.py 迁移
```

运行约定：

- Node >= 20，ESM；相对导入使用 `.js` 后缀（tsx 会解析到 `.ts`）。
- 开发与测试用 `tsx`；发布产物用 `esbuild` 打成单文件。
- `strict` 类型检查；允许在边界处使用 `unknown`，避免大面积 `any`。
- 测试用 `node:test` + `node:assert/strict`，不再使用 unittest。
- 文件读写仍使用原子写（临时文件 + rename），与 Python 行为一致。

## 4. 关键兼容性要求

### 4.1 CLI

- 子命令、参数名、默认值、stdout 内容、stderr 错误、退出码必须一致。
- `--json` 输出必须是合法 JSON；普通输出保持 Python 的 `json.dumps(..., indent=2)` 风格。
- 中文错误消息逐字保留（包括全角冒号、引号与 `!r` 风格）。

### 4.2 JSON 与哈希（关键）

Python 的 `json.dumps` 与 JS `JSON.stringify` 有差异，必须复刻：

- `ensure_ascii=False`：非 ASCII 字符原样输出。
- `indent=2`：两个空格缩进，空对象/数组为 `{}` / `[]`，文件末尾补 `\n`。
- `sort_keys=True, separators=(",", ":")`：用于 `content_hash` / `intent_hash`
  的规范化序列化；键按码点排序，无空格。
- **整数与浮点必须区分**：Python 会把 `1.0` 输出为 `1.0`，JS 会输出 `1`。
  参考运行中的 `coverage-obligation-ir.json` 含 `1.0` 且带 `content_hash`，
  门禁会重新计算哈希。必须实现：

  1. `parseJson`/`loadJson` 在解析时记录“整数值浮点数”出现的位置
     （用不可枚举 Symbol 标记在所属对象/数组上），不要把它变成普通 int。
  2. `canonicalJson`（sort_keys + 紧凑分隔符）与 `writeJsonAtomic`
     （indent=2）在序列化时读取这些标记，整数浮点输出为 `1.0`。
  3. `payloadOf` / 深拷贝必须保留这些标记。
  4. 新增的 `pyFloat(n)` 辅助函数用于 Node 侧显式构造“整数值浮点数”。
  5. 非整数浮点（`199.99`、`0.8`）走普通数字输出；指数格式尽量贴近 Python
     （如 `1e-05`），至少在出现时统一实现。

  验收：`computeContentHash(loadJson(referenceLedger))` 必须等于文件里的
  `content_hash`。

### 4.3 YAML

- 使用 `yaml` 包，读取行为需覆盖 PyYAML 在仓库资产中的用法。
- PyYAML 会把 `1.0` 读成 float；Node 读到 number 后比较语义相同，可接受。
- PyYAML 的 `safe_dump(sort_keys=False, allow_unicode=True)` 输出用于
  `workflows/*.candidate.yaml`；Node 侧只需保证重新解析后的数据一致，
  除非测试断言了具体文本。

### 4.4 路径与环境变量

- 保持 `ATD_ALLOWED_ROOTS`、`ATD_LEDGER_KEY`、`ATD_PDF_PASSWORD`、
  `ATD_REDACTION_PATTERNS`、`DSH_ATD_PYTHON`（迁移后废弃）等语义。
- 仓库根定位：从模块文件向上查找同时包含 `versions.lock` 与 `schemas/`
  的目录，兼容源码运行与打包运行；可用 `ATD_REPO_ROOT` 覆盖。

### 4.5 文档解析

- Markdown / OpenAPI：直接复刻。
- PDF：复刻内置的 literals/hex + FlateDecode 提取器（使用 `node:zlib`）；
  加密 PDF 由 `pdftotext -upw` + `ATD_PDF_PASSWORD` 解密；`.xls` 由内置
  SheetJS 解析。
- DOCX/XLSX：用 `fflate` 解压，`fast-xml-parser` 解析 XML，复刻
  `documents.py` 的字段与 `parse_warnings`。
- `.xls` / `.doc` 的旧式拒绝消息保持不变。

## 5. 依赖

运行时：`yaml`、`ajv`、`ajv-formats`、`fflate`、`fast-xml-parser`。
开发：`typescript`、`tsx`、`esbuild`、`@types/node`。

## 6. 模块映射与并行分片

所有分片都只允许修改自己名下的文件；共享的 `common.ts` 等基础模块由
基础分片一次完成。禁止 git commit，禁止改 `package.json`/`tsconfig`。

| 分片 | 源文件 | 测试文件 |
|---|---|---|
| W0 基础 | common, versions, validate, locking, lifecycle, artifacts, audit, events, status, run_state, progress, init_run, modules, card, scheduler, experience | test_audit, test_lifecycle, test_locking, test_validate, test_status, test_run_state, test_progress, test_init_run, test_modules, test_card, test_versions, test_events, test_experience, test_scheduler, test_m1_schemas, test_m2_schemas, test_console_schemas |
| W1 覆盖 | coverage, metrics, render, traceability, evaluate | test_coverage_catalog, test_coverage_generator, test_coverage_ledger, test_coverage_metrics, test_coverage_schemas, test_metrics, test_traceability, test_eval |
| W2 规则 | rules, redaction, security, hook_guard | test_rules, test_quality_rules, test_rule_layering, test_security, test_review_fixes |
| W3 文档 | documents, doc_diff, impact, methods, method_catalog, model_output, workflow_gen | test_documents, test_doc_diff, test_impact, test_methods, test_method_catalog, test_model_output, test_workflow_gen |
| W4 门禁/变更 | gate, waiver, baseline, migrate, change_plan, change_set, incremental_merge, merge, regression | test_gate, test_gate_m1, test_waiver, test_baseline, test_migrate, test_change_plan, test_change_set, test_change_set_from_run, test_incremental_merge, test_merge, test_regression, test_review_independence |
| W5 CLI | cli | test_cli, test_cli_m1, test_cli_m2, test_progress_cli, test_coverage_cli, test_coverage_gates, test_coverage_migration |
| W6 集成/资产 | build.mjs, evaluation/*, conformance/* | test_build, test_smoke, test_content_assets, test_m1_assets, test_m2_assets, test_m2_tools, test_m2_change_conformance, test_m3_assets, test_m3_conformance, test_full_pipeline, test_e2e_golden, test_change_flow, test_console_command_wiring, test_console_packaging, test_dsh_skeleton, test_dsh_bundle, test_skill_assets, test_conformance_script |

依赖顺序：W0 与 W1 可并行；W2/W3/W4 依赖 W0（W2/W4 另依赖 W1）；
W5 依赖 W0–W4；W6 依赖 W5。

## 7. 验收标准

1. `npm run typecheck` 通过。
2. `npm run test:atd` 全部通过；测试文件与 Python 版一一对应。
3. `node --import tsx conformance/run_conformance.ts` 与 Python 版报告一致。
4. `node --import tsx evaluation/run_golden.ts` 通过。
5. `node --import tsx evaluation/run_golden_eval.ts --runs-root
   evaluation/golden-dataset/reference --sample ORD-001` 通过（含门禁哈希校验）。
6. `console` 的 `npm test` 通过，且不再 spawn Python。
7. `node build.mjs --target all --out dist` 产出与 Python 版相同的文件树。
8. 全绿后再删除 Python 源码、`requirements*.txt`，并更新 README。

## 8. 回滚

迁移期间 Python 源码保持不动；每个分片是新增文件。若出现无法收敛的
差异，删除新增 `.ts` 文件即可回滚，不影响现有 Python 流程。

## 9. 迁移结果（2026-12-05）

- 源码：43 个 Python 模块全部迁移为 `.ts`（`coverage` 拆为
  `coverage-core/generators/ledger` 并由 `coverage.ts` 重导出）。
- 测试：迁移时 77 个 Python 测试文件 ↔ 77 个 `.test.ts`；删除 Python 后
  全量 `npm run test:atd` 为 **678 通过 / 0 失败 / 0 跳过**。
- 可选引擎：`.xls` 由内置 SheetJS（`xlsx`）解析，engine 名为 `sheetjs`；
  加密 PDF 由 `pdftotext -upw` + `ATD_PDF_PASSWORD` 处理。
- 脚本：`build.mjs`、`evaluation/*.ts`、`conformance/run_conformance.ts`
  已迁移；`run_golden`、`run_golden_eval`、`conformance` 输出与 Python
  逐字节一致。
- 宿主：console 与 DSH 均改为启动 Node CLI；打包产物同时包含
  `tools/atd/cli.js` 与 `tools/atd/hook_guard.js`，不含 `.py` 或
  `requirements*.txt`。
- 哈希兼容：`common.ts` 保留 JSON 数字种类，参考运行
  `coverage-obligation-ir.json` 的 `content_hash` 重算一致。
- 清理：`tools/atd/**/*.py`、`build.py`、`evaluation/*.py`、
  `conformance/run_conformance.py`、`requirements*.txt` 已删除；
  console 的 `pythonBin` / `cli.py` 兜底已移除。
- 回滚：Python 源码已在当前提交中删除，如需回滚请使用 git 历史。


