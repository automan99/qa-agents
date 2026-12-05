---
id: idempotency
name: 幂等性（Idempotency）
group: data
description: 重复操作产生相同状态。
guidance: 重复提交/重试/回调操作，验证只有一个有效结果。
signals:
- data
- retry
requires_info: []
status: active
order: 15
---

# 幂等性（Idempotency）

## 说明

重复操作产生相同状态。

## 指导

重复提交/重试/回调操作，验证只有一个有效结果。
