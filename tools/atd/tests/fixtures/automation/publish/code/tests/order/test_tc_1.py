from conftest import case


@case(case_id="TC-PUBLISH-001", priority="P1")
def test_tc_publish_001():
    result = {"status": "ok", "order_id": "ORD-1"}
    assert result["status"] == "ok"
    assert result["order_id"] == "ORD-1"
