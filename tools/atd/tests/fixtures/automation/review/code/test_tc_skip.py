import pytest
from conftest import case


@case(case_id="TC-REVIEW-SKIP", priority="P0")
def test_tc_review_skip():
    pytest.skip("keyword implementation not ready")
