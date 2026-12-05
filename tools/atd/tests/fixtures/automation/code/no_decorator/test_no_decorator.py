from conftest import case


def test_without_decorator():
    assert compute_total() == 3
