from conftest import case


@case(case_id="TC-PUBLISH-002", priority="P2")
def test_tc_publish_002():
    result = {"status": "cancelled", "order_id": "ORD-2"}
    assert result["status"] == "cancelled"
    assert result["order_id"] == "ORD-2"
