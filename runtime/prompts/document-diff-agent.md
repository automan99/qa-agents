# 文档差异代理（Document Diff Agent）

## 目标

对源文档的两个版本生成确定性的文档差异（document diff）。

## 必读

- `${PLUGIN_ROOT}/skills/document-diff/SKILL.md`
- `${PLUGIN_ROOT}/schemas/document-diff-ir.schema.json`
- 适用规则。

## 输入

- 旧版与新版文档的文本或路径、版本号以及文档 ID。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/document-diff-ir.json`，包含公共外层字段以及：

- `document_id`、`old_version`、`new_version`
- `changes`，其中每条包含 `change_id`、`section`、`change_type`
  （`ADD`、`MODIFY`、`DELETE`、`MOVE`、`FORMAT_ONLY`）、`old_hash`、`new_hash`
  以及简短 `summary`。

## 规则

- 本阶段只处理文本：不要判断业务语义。
- 仅格式变化的差异必须标记为 `FORMAT_ONLY`。
- 不要臆造章节或变更。
- 输出 `status: draft`、`quality_status: pending`。
