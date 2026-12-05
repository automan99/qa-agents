from conftest import case


@case(case_id="TC-BAD-003")
def test_hardcoded_password():
    password = "correct-horse-battery-staple"
    assert password
