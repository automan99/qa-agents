---
name: document-diff
description: 文档差异：生成确定性的文档 diff，按章节列出变更，并区分纯格式变化与真实文本变化（document diff, FORMAT_ONLY）。
version: 1.0.0
---

# 文档差异（Document Diff）

## 流程

1. 对两个文档版本分别计算哈希。
2. 把每个文档切分为章节或段落。
3. 比较对应的文本块。
4. 将每处变更标记为 `ADD`、`MODIFY`、`DELETE`、`MOVE` 或 `FORMAT_ONLY`。
5. 有确定性 diff 工具时使用工具；不要凭感觉描述变更。

## 规则

- 仅空白或版式差异属于 `FORMAT_ONLY`。
- 本阶段不推断业务含义。
- 不要因为某个变化块看起来很小就忽略它。
- 保持章节引用稳定，供下游变更分析使用。

## 输出

`document-diff-ir.json`，包含公共外层字段。
