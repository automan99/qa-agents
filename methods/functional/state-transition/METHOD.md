---
id: state-transition
name: 状态迁移测试（State Transition Testing）
group: functional
description: 覆盖状态、事件、合法和非法迁移。
guidance: 覆盖每个合法迁移、每个状态下的非法事件、取消、终止状态和副作用。
signals:
- states
requires_info: []
status: active
order: 7
---

# 状态迁移测试（State Transition Testing）

## 何时使用

实体具有已定义状态、事件，以及允许或禁止的迁移。

## 流程

1. 建模状态、事件、守卫条件（guard）和迁移。
2. 覆盖所有合法迁移。
3. 覆盖非法迁移以及某状态下不允许的事件。
4. 覆盖终止状态和取消路径。
5. 检查每次迁移后的副作用和数据一致性。

## 规则

- 状态和迁移必须来自来源。
- 不要臆造迁移。
- 非法迁移上的未定义行为属于待定项，不能假设。

## 反模式

- 只测正常路径（happy path）。
- 忽略重复事件、取消或回滚。
- 在没有定义错误行为的情况下，把非法迁移写成“应该失败”。
