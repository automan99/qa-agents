"""Automated test for TC-ORD-002."""

from conftest import case
from keywords.order.checkout.create import create_order


@case("TC-ORD-002", priority="P2")
def test_create_order_echoes_quantity():
    order = create_order(sku="SKU-002", quantity=2)
    assert order["quantity"] == 2
    assert order["status"] == "created"
