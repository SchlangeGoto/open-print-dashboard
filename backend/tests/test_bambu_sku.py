from app.services.bambu_sku import parse_bambu_sku


def test_parse_bambu_sku_infers_series_and_package() -> None:
    parsed = parse_bambu_sku("A01-A2-1.75-1000-SPL")
    assert parsed is not None
    assert parsed["sku"] == "A01-A2-1.75-1000-SPL"
    assert parsed["series_code"] == "A01"
    assert parsed["series"] == "PLA Matte"
    assert parsed["color_code"] == "A2"
    assert parsed["diameter"] == 1.75
    assert parsed["spool_weight_g"] == 1000
    assert parsed["refill"] is False

    refill = parse_bambu_sku("a00-w1-1.75-500-SPLFREE")
    assert refill is not None
    assert refill["series"] == "PLA Basic"
    assert refill["refill"] is True


def test_parse_bambu_sku_rejects_unknown_values() -> None:
    assert parse_bambu_sku("not-a-sku") is None
    assert parse_bambu_sku("Z99-A2-1.75-1000-SPL") is None
    assert parse_bambu_sku(None) is None
    assert parse_bambu_sku("") is None
