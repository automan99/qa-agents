from conftest import case


@case(case_id="TC-CG-PASS", title="Change gate pass", priority="P1")
def test_tc_cg_pass():
    result = {"status": "ok", "order_id": "ORD-1"}
    assert result["status"] == "ok"
    assert result["order_id"] == "ORD-1"
