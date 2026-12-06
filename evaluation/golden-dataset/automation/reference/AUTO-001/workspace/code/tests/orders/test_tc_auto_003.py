from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-AUTO-003", title="reject an order with a non-positive quantity", priority="P3", obligation_ids=["OBL-AUTO-003"], keyword_ids=[])
def test_tc_auto_003():
    """reject an order with a non-positive quantity"""
    # preconditions
    # - the mock order service is available
    # step 1: 1. call createOrder with quantity 0
    # expected 1: the service rejects the payload
    pytest.skip("stub: not implemented")
