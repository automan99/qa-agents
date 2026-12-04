---
name: requirement-analysis
description: 需求分析：原子化拆分需求、抽取业务规则，并识别角色、输入、输出、状态、边界、异常、歧义与冲突，全部附来源引用（requirement analysis, atomize, business rules, traceability）。
version: 1.0.0
---

# 需求分析（Requirement Analysis）

## 何时使用

把 PRD、设计、API、数据模型或用户补充说明文本转换为 Requirement IR、Business Rule IR、需求质量报告和冲突 IR（conflict IR）时使用。

## 流程

1. 阅读输入文档，并记录稳定的章节引用。
2. 把文本拆成一条条原子化、可测试的需求。
3. 对每条需求识别：
   - 类型和优先级，
   - 角色与权限，
   - 输入、输出和数据约束，
   - 状态与迁移，
   - 数值和逻辑边界，
   - 异常与失败路径，
   - 来源中明确写出的验收标准。
4. 抽取业务规则，并将每条规则关联到需求 ID。
5. 标记歧义和冲突，注明严重级别和 `open` 状态。
6. 指定可信级别（trust level）：
   - `explicit_requirement`、`design_fact`、`user_confirmed`、
   - `historical_experience`、`ai_inference`、`pending_assumption`。
7. 为每条需求和规则附加来源引用。
8. 写出前按产物 schema 校验。

## 规则

- 绝不臆造阈值、超时、限制、角色或业务规则。
- 遇到文档冲突，绝不悄悄挑一个。
- AI 的推断不能伪装成已确认事实。
- 一条需求 = 一项可测试义务。

## 反模式

- 把整段文字复制成一条需求。
- 把描述性的实现细节当作业务需求。
- 用猜测值填充未说明的限制。
- 因为歧义不好处理，就干脆丢掉。

## 输出

产物路径和外层字段见 `runtime/prompts/requirement-analyzer.md`。
