from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-AUTO-001", title="create order with a valid payload", priority="P3", obligation_ids=["OBL-AUTO-001"], keyword_ids=[])
def test_tc_auto_001():
    """create order with a valid payload"""
    # preconditions
    # - the mock order service is available
    # step 1: 1. call createOrder with the valid payload
    # expected 1: the service returns a created order
    pytest.skip("stub: not implemented")
