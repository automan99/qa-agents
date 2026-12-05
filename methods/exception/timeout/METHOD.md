---
id: timeout
name: 超时（Timeout）
group: exception
description: 测试操作和依赖超时。
guidance: 只有当来源定义了超时值时才覆盖；否则记录为待定项。
signals:
- timeout
requires_info:
- timeout_threshold
status: active
order: 22
---

# 超时（Timeout）

## 说明

测试操作和依赖超时。

## 指导

只有当来源定义了超时值时才覆盖；否则记录为待定项。
