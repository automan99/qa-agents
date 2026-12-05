from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-ORDER-001", title="Create order", priority="P0", obligation_ids=["COB-ORDER-001"], keyword_ids=["KW-order-create"])
def test_tc_order_001():
    """Create order"""
    # preconditions
    # - user is logged in
    # step 1: submit order
    # expected 1: order is created
    pytest.skip("stub: not implemented")
