from __future__ import annotations


async def create_order(lingce, payload: dict) -> dict:
    order = await lingce.post("/orders", json=payload)
    assert order["status"] == "created"
    return order
