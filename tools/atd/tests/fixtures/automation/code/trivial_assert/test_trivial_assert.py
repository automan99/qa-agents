from conftest import case


@case(case_id="TC-BAD-006")
def test_trivial():
    value = 1
    assert True
    assert value == value
    assert value is value
