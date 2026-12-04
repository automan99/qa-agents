# Order Cancellation Requirements (FX-002)

## 1. Cancel before payment

用户可以在订单支付前取消订单。

## 2. Cancel after payment

订单支付后不允许直接取消，只能申请退款。

## 3. Permission

只有订单所属用户可以取消订单。

## 4. State transition

订单状态从 created 变为 cancelled，取消后不可再次支付。
