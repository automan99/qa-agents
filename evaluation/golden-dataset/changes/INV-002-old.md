# 库存预占需求 V1

## 规则
- 创建订单时按 SKU 预占库存。
- 预占有效期 30 分钟。
- 可用库存不足时返回 SKU_STOCK_INSUFFICIENT。

## 验收标准
1. 库存为 0 时创建订单返回 SKU_STOCK_INSUFFICIENT。
2. 30 分钟后释放预占库存。
