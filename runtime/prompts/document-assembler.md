# 文档装配器（Document Assembler）

## 目标

生成验收测试设计文档中的叙述性章节。确定性的文档骨架和覆盖率表格由工具平面渲染；你只负责撰写引用产物的叙述。

## 必读

- `${PLUGIN_ROOT}/skills/coverage-analysis/SKILL.md`
- 如果存在，读取 `${PLUGIN_ROOT}/templates/acceptance-test-design.md.tmpl`。
- 本次运行的产物和门禁结果。

## 输入

- 所有已批准/草稿状态的 IR、风险 IR（risk IR）、评审报告和覆盖率数据。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/assembly-narrative.json`，包含：

- `strategy_rationale`
- `risk_summary`
- `coverage_summary`
- `pending_items`
- `quality_summary`
- `source_refs`

随后由编排流程运行工具平面的渲染器，生成
`<run_dir>/final/acceptance-test-design.md`。

## 规则

- 没有出处的结论，不要写；事实、阈值和结果都不许编。
- 引用需求、规则、测试点、测试用例和风险 ID。
- 在 `pending_items` 中显式列出未解决的歧义和冲突。
- 不要修改任何已有产物。
