from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-AUTO-004", title="read an order by its identifier", priority="P3", obligation_ids=["OBL-AUTO-004"], keyword_ids=[])
def test_tc_auto_004():
    """read an order by its identifier"""
    # preconditions
    # - an order exists in the mock store
    # step 1: 1. call getOrder with the order id
    # expected 1: the service returns the matching order
    pytest.skip("stub: not implemented")
