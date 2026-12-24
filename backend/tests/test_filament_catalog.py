import gzip
import json
import os
import time
from pathlib import Path

import pytest

from app.core.barcodes import ean13_check_digit, is_valid_ean13, normalize_barcode
from app.core.config import settings
from app.services import filament_catalog
from app.services.bambu_sku import parse_bambu_sku
from app.services.filament_catalog import (
    catalog_color_name,
    catalog_series_for,
    lookup_barcode,
    reset_catalog_cache,
    search_catalog,
)

_ORIGINAL_LOAD_SOURCE = filament_catalog._load_source
_FIXTURE_PATH = (
    Path(__file__).resolve().parent / "fixtures" / "ofd_sample.json"
)


def test_normalize_barcode_strips_gtin_wrappers() -> None:
    assert normalize_barcode("06975337032380") == "6975337032380"
    assert normalize_barcode("]E06975337032380") == "6975337032380"
    assert normalize_barcode(" 6975337032380 ") == "6975337032380"
    assert normalize_barcode("036000291452") == "0036000291452"


def test_ean13_check_digit() -> None:
    assert is_valid_ean13("6975337032380")
    assert is_valid_ean13("0036000291452")
    assert not is_valid_ean13("6975337032381")
    assert ean13_check_digit("697533703238") == 0


def test_lookup_barcode_returns_catalog_entry() -> None:
    entry = lookup_barcode("6975337032380")
    assert entry is not None
    assert entry["brand"] == "Bambu Lab"
    assert entry["material"] == "PLA"
    assert entry["series"] == "PLA Matte"
    assert entry["color_name"] == "Mandarin Orange"
    assert entry["color_hex"] == "#F99963"
    assert entry["bambu_info_idx"] == "GFA01"
    assert entry["spool_weight_g"] == 1000
    assert entry["nozzle_temp_min"] == 190
    assert entry["nozzle_temp_max"] == 230
    assert entry["bed_temp"] == 45
    assert "Open Filament Database" in entry["notes"]


def test_lookup_barcode_accepts_gtin14_and_upc_spellings() -> None:
    assert lookup_barcode("06975337032380") is not None
    assert lookup_barcode("]E06975337032380") is not None
    # Hatchbox Terracotta is stored as a 12-digit UPC-A in the dataset.
    entry = lookup_barcode("191314034277")
    assert entry is not None
    assert entry["brand"] == "Hatchbox"
    assert entry["color_name"] == "Terracotta"


def test_lookup_barcode_returns_none_for_unknown_or_non_numeric() -> None:
    assert lookup_barcode("1234567890123") is None
    assert lookup_barcode("UNKNOWN-CODE") is None


def test_lookup_barcode_prefers_the_non_refill_size() -> None:
    entry = lookup_barcode("6975337031376")
    assert entry is not None
    assert entry["color_name"] == "Scarlet Red"
    assert entry["spool_weight_g"] == 1000


def test_catalog_series_for_groups_by_brand_material_and_colour() -> None:
    assert catalog_series_for("Bambu Lab", "PLA", "#F99963") == frozenset(
        {"PLA Matte"}
    )
    white_pla = catalog_series_for("bambu lab", "pla", "ffffff")
    assert {"PLA Matte", "PLA Basic"} <= white_pla
    support = catalog_series_for("Bambu Lab", "PVA", "#FFFFFF")
    assert {
        "Support for ABS",
        "Support for PLA",
        "Support for PLA/PETG",
    } <= support
    assert catalog_series_for("Unknown", "PLA", "#FFFFFF") == frozenset()


def test_catalog_color_name_only_returns_unambiguous_names() -> None:
    assert catalog_color_name("Bambu Lab", "PLA", "#F99963") == "Mandarin Orange"
    assert catalog_color_name("Bambu Lab", "PLA", "#FFFFFF") is None
    assert catalog_color_name("Bambu Lab", "PLA", "#123456") is None


def test_search_catalog_matches_tokens_across_fields() -> None:
    results = search_catalog("mandarin")
    assert results
    assert results[0]["color_name"] == "Mandarin Orange"
    assert results[0]["series"] == "PLA Matte"
    assert results[0]["bambu_info_idx"] == "GFA01"

    assert search_catalog("bambu orange")
    hatchbox = search_catalog("hatchbox terracotta")
    assert hatchbox and hatchbox[0]["brand"] == "Hatchbox"
    assert hatchbox[0]["material"] == "PLA"
    assert hatchbox[0]["bed_temp"] == 70
    assert hatchbox[0]["bambu_info_idx"] is None


def test_search_catalog_defaults_to_a_non_refill_weight() -> None:
    results = search_catalog("sunlu pla+ black")
    assert results
    assert results[0]["spool_weight_g"] == 1000


def test_search_catalog_handles_empty_query_and_limit() -> None:
    assert search_catalog("") == []
    assert search_catalog("   ") == []
    assert len(search_catalog("pla", limit=2)) == 2


def test_parse_bambu_sku_infers_series_and_package() -> None:
    parsed = parse_bambu_sku("A01-A2-1.75-1000-SPL")
    assert parsed is not None
    assert parsed["series"] == "PLA Matte"
    assert parsed["spool_weight_g"] == 1000
    assert parsed["refill"] is False
    assert parse_bambu_sku("not-a-sku") is None
    assert parse_bambu_sku(None) is None


def test_catalog_cache_downloads_and_reuses_the_dataset(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(filament_catalog, "_load_source", _ORIGINAL_LOAD_SOURCE)
    monkeypatch.setattr(settings, "OFD_CACHE_DIR", tmp_path)
    monkeypatch.setattr(
        settings, "OFD_API_BASE_URL", "https://catalog.example.test"
    )
    payload = gzip.compress(_FIXTURE_PATH.read_bytes())
    calls: list[str] = []

    def fake_download(url: str) -> bytes:
        calls.append(url)
        return payload

    monkeypatch.setattr(filament_catalog, "_download_dataset", fake_download)
    reset_catalog_cache()
    try:
        first = filament_catalog._load_source()
        assert first["version"] == "fixture"
        assert calls == [
            "https://catalog.example.test/json/all.json.gz"
        ]
        assert (tmp_path / "all.json.gz").read_bytes() == payload

        # A fresh cached copy answers without another download.
        second = filament_catalog._load_source()
        assert second["version"] == "fixture"
        assert len(calls) == 1

        # A stale cache survives an upstream failure.
        cache_file = tmp_path / "all.json.gz"
        old = time.time() - filament_catalog.CACHE_TTL_SECONDS - 60
        os.utime(cache_file, (old, old))

        def failing_download(_url: str) -> bytes:
            raise filament_catalog.requests.ConnectionError("offline")

        monkeypatch.setattr(
            filament_catalog, "_download_dataset", failing_download
        )
        assert filament_catalog._load_source()["version"] == "fixture"
    finally:
        reset_catalog_cache()


def test_build_snapshot_ignores_discontinued_picker_entries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = json.loads(_FIXTURE_PATH.read_text(encoding="utf-8"))
    for filament in dataset["filaments"]:
        if filament["slug"] == "matte":
            filament["discontinued"] = True
    monkeypatch.setattr(filament_catalog, "_load_source", lambda: dataset)
    reset_catalog_cache()
    try:
        assert search_catalog("mandarin orange") == []
        # Barcode lookups still resolve a discontinued product.
        assert lookup_barcode("6975337032380") is not None
    finally:
        reset_catalog_cache()


def test_catalog_unavailable_degrades_without_raising(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable() -> dict:
        raise RuntimeError("offline")

    monkeypatch.setattr(filament_catalog, "_load_source", unavailable)
    reset_catalog_cache()
    try:
        assert lookup_barcode("6975337032380") is None
        assert search_catalog("pla") == []
        assert catalog_series_for("Bambu Lab", "PLA", "#F99963") == frozenset()
    finally:
        reset_catalog_cache()
