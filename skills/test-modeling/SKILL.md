---
name: test-modeling
description: 测试建模：在能够提升测试覆盖率时构建业务流、状态迁移、决策表、角色权限、交互、数据关系和依赖模型（test modeling）。
version: 1.0.0
---

# 测试建模（Test Modeling）

## 何时建模

只有当需求足够复杂，且模型能揭示线性测试点设计容易遗漏的组合、状态或依赖时才建模。

## 模型类型

- 业务流（business flow）：步骤、分支、备选路径。
- 状态迁移（state transition）：状态、事件、守卫条件（guard）、非法迁移。
- 决策表（decision table）：条件、动作、不可达或冲突的组合。
- 角色/权限（role/permission）：角色、允许和拒绝的动作。
- 交互（interaction）：系统、接口、时序。
- 数据关系（data relation）：实体、基数、约束。
- 依赖（dependency）：模块、上下游影响。

## 规则

- 每个模型都引用其来源需求。
- 不要臆造状态、迁移、角色或决策。
- 如果某个模型没有充分理由，就省略它，并在摘要中说明原因。

## 输出

`test-model-ir.json`，包含公共外层字段。
