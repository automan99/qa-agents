---
id: retry
name: 重试（Retry）
group: exception
description: 测试重试行为和次数限制。
guidance: 只有当来源定义了重试次数、退避和最终失败时才覆盖。
signals:
- retry
requires_info:
- retry_policy
status: active
order: 24
---

# 重试（Retry）

## 说明

测试重试行为和次数限制。

## 指导

只有当来源定义了重试次数、退避和最终失败时才覆盖。
