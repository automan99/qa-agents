---
id: transaction-integrity
name: 事务完整性（Transaction Integrity）
group: data
description: 成功则原子生效，失败则回滚。
guidance: 让多步骤操作的每一步失败，验证没有部分持久化残留。
signals:
- data
requires_info: []
status: active
order: 16
---

# 事务完整性（Transaction Integrity）

## 说明

成功则原子生效，失败则回滚。

## 指导

让多步骤操作的每一步失败，验证没有部分持久化残留。
