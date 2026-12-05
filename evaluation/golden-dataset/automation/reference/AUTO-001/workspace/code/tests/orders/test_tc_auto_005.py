from __future__ import annotations

import pytest

from conftest import case


@case(case_id="TC-AUTO-005", title="cancel a pending order", priority="P3", obligation_ids=["OBL-AUTO-005"], keyword_ids=[])
def test_tc_auto_005():
    """cancel a pending order"""
    # preconditions
    # - a pending order exists in the mock store
    # step 1: 1. call cancelOrder for the pending order
    # expected 1: the service marks the order cancelled
    pytest.skip("stub: not implemented")
