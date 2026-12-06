from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-AUTO-002", title="create order at the minimum quantity boundary", priority="P3", obligation_ids=["OBL-AUTO-002"], keyword_ids=[])
def test_tc_auto_002():
    """create order at the minimum quantity boundary"""
    # preconditions
    # - the mock order service is available
    # step 1: 1. call createOrder with quantity 1
    # expected 1: the service accepts the boundary payload
    pytest.skip("stub: not implemented")
