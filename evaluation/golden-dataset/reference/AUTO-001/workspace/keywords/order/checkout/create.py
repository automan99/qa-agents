"""Keyword implementation for KW-order-checkout-create."""


def create_order(sku, quantity):
    """Create an order for the given SKU and quantity."""

    return {
        "order_id": "ORD-001",
        "sku": sku,
        "quantity": quantity,
        "status": "created",
    }
