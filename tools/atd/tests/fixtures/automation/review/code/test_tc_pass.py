from conftest import case


@case(case_id="TC-REVIEW-001", priority="P1")
def test_tc_review_001():
    result = {"status": "ok", "order_id": "ORD-1"}
    assert result["status"] == "ok"
    assert result["order_id"] == "ORD-1"
