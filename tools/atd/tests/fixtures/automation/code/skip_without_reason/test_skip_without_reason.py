import pytest

from conftest import case


@case(case_id="TC-BAD-004")
def test_empty_reason():
    pytest.skip("")


@case(case_id="TC-BAD-005")
def test_missing_reason():
    pytest.skip()
