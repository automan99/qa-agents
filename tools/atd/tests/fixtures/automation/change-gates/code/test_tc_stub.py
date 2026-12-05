import pytest

from conftest import case


@case(case_id="TC-CG-STUB", title="Change gate stub", priority="P1")
def test_tc_cg_stub():
    pytest.skip("stub: not implemented")
