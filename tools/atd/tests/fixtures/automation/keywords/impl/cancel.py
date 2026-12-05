from __future__ import annotations


def cancel_order(lingce, order_id: str) -> None:
    lingce.delete(f"/orders/{order_id}")
