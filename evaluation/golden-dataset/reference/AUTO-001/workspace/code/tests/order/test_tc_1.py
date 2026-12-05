"""Automated test for TC-ORD-001."""

from conftest import case
from keywords.order.checkout.create import create_order


@case("TC-ORD-001", priority="P1")
def test_create_order_returns_order_id():
    order = create_order(sku="SKU-001", quantity=1)
    assert order["status"] == "created"
    assert order["order_id"] == "ORD-001"
