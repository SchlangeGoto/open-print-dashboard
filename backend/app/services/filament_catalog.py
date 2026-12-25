"""Open Filament Database (OFD) filament catalog.

The Open Filament Database (https://openfilamentdatabase.org) is a public,
MIT-licensed catalog facilitated by SimplyPrint. This module downloads its
bulk dataset, keeps a daily-refreshed copy on the data volume, and builds
compact in-memory indexes for:

- barcode (GTIN/EAN/UPC) lookups used by spool onboarding,
- series disambiguation for AMS-created filaments,
- the Add Filament catalog picker.

When the dataset has never been downloaded and OFD is unreachable, lookups
return no result instead of failing the request.
"""

from __future__ import annotations

import gzip
import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import requests

from app.core.barcodes import normalize_barcode
from app.core.config import settings

logger = logging.getLogger("uvicorn.error")

DATASET_PATH = "/json/all.json.gz"
CACHE_FILENAME = "all.json.gz"
CACHE_TTL_SECONDS = 24 * 60 * 60
FETCH_TIMEOUT_SECONDS = 30
MAX_DATASET_BYTES = 64 * 1024 * 1024
RETRY_AFTER_SECONDS = 60
DEFAULT_COLOR_HEX = "#9ca3af"

BAMBU_BRAND_SLUG = "bambu_lab"
BAMBU_BRAND_NAMES = {"bambu lab", "bambu_lab"}


@dataclass(frozen=True)
class _SearchRecord:
    entry: dict[str, Any]
    brand: str
    material: str
    series: str
    color: str
    haystack: str


@dataclass(frozen=True)
class _Snapshot:
    version: str
    gtins: dict[str, dict[str, Any]]
    series: dict[tuple[str, str, str], frozenset[str]]
    color_names: dict[tuple[str, str, str], str]
    search: tuple[_SearchRecord, ...] = ()


_EMPTY_SNAPSHOT = _Snapshot(version="", gtins={}, series={}, color_names={}, search=())

_lock = threading.Lock()
_snapshot: _Snapshot | None = None
_snapshot_loaded_at = 0.0
_retry_after = 0.0


def reset_catalog_cache() -> None:
    """Drop the in-memory snapshot (tests patch the data source)."""
    global _snapshot, _snapshot_loaded_at, _retry_after
    with _lock:
        _snapshot = None
        _snapshot_loaded_at = 0.0
        _retry_after = 0.0


def _cache_path() -> Path:
    configured = settings.OFD_CACHE_DIR
    base = (
        Path(configured)
        if configured
        else Path(__file__).resolve().parents[3] / "data" / "filament-catalog"
    )
    return base / CACHE_FILENAME


def _parse_dataset(payload: bytes) -> dict[str, Any]:
    raw = gzip.decompress(payload) if payload[:2] == b"\x1f\x8b" else payload
    dataset = json.loads(raw)
    if not isinstance(dataset, dict):
        raise ValueError("Open Filament Database dataset root is not an object")
    return dataset


def _download_dataset(url: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    with requests.get(url, timeout=FETCH_TIMEOUT_SECONDS, stream=True) as response:
        response.raise_for_status()
        for chunk in response.iter_content(chunk_size=64 * 1024):
            if not chunk:
                continue
            total += len(chunk)
            if total > MAX_DATASET_BYTES:
                raise ValueError("Open Filament Database dataset is too large")
            chunks.append(chunk)
    return b"".join(chunks)


def _write_cache(path: Path, payload: bytes) -> None:
    tmp_path: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(
            f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
        )
        tmp_path.write_bytes(payload)
        os.replace(tmp_path, path)
    except OSError as exc:
        logger.warning("Could not cache Open Filament Database dataset: %s", exc)
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


def _load_source() -> dict[str, Any]:
    """Load the raw OFD dataset from the on-disk cache or the network."""
    path = _cache_path()
    if path.is_file():
        try:
            age = time.time() - path.stat().st_mtime
            if age < CACHE_TTL_SECONDS:
                return _parse_dataset(path.read_bytes())
        except (OSError, ValueError, gzip.BadGzipFile) as exc:
            logger.warning("Could not read cached filament catalog: %s", exc)

    stale_bytes: bytes | None = None
    if path.is_file():
        try:
            stale_bytes = path.read_bytes()
        except OSError:
            stale_bytes = None

    base_url = (settings.OFD_API_BASE_URL or "").strip().rstrip("/")
    if base_url:
        try:
            payload = _download_dataset(f"{base_url}{DATASET_PATH}")
            _write_cache(path, payload)
            return _parse_dataset(payload)
        except (
            requests.RequestException,
            OSError,
            ValueError,
            gzip.BadGzipFile,
        ) as exc:
            logger.warning("Could not refresh Open Filament Database catalog: %s", exc)

    if stale_bytes is not None:
        try:
            return _parse_dataset(stale_bytes)
        except (ValueError, gzip.BadGzipFile, json.JSONDecodeError) as exc:
            logger.warning("Could not parse cached filament catalog: %s", exc)

    raise RuntimeError("No cached Open Filament Database catalog is available")


def _get_snapshot() -> _Snapshot:
    global _snapshot, _snapshot_loaded_at, _retry_after
    now = time.monotonic()
    current = _snapshot
    if current is not None and now - _snapshot_loaded_at < CACHE_TTL_SECONDS:
        return current
    if now < _retry_after:
        return current or _EMPTY_SNAPSHOT

    with _lock:
        now = time.monotonic()
        current = _snapshot
        if current is not None and now - _snapshot_loaded_at < CACHE_TTL_SECONDS:
            return current
        if now < _retry_after:
            return current or _EMPTY_SNAPSHOT
        try:
            snapshot = _build_snapshot(_load_source())
        except Exception as exc:  # noqa: BLE001
            logger.warning("Open Filament Database catalog unavailable: %s", exc)
            _retry_after = time.monotonic() + RETRY_AFTER_SECONDS
            return current or _EMPTY_SNAPSHOT
        _snapshot = snapshot
        _snapshot_loaded_at = time.monotonic()
        _retry_after = 0.0
        return snapshot


def _as_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _as_positive_float(value: Any, default: float = 1000.0) -> float:
    if value is None or isinstance(value, bool):
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed > 0 else default


def _normalize_hex(value: Any) -> str:
    if isinstance(value, list):
        value = value[0] if value else ""
    raw = str(value or "").strip().lower()
    if not raw:
        return ""
    if not raw.startswith("#"):
        raw = f"#{raw}"
    if len(raw) == 9:
        raw = raw[:7]
    if len(raw) == 4:
        raw = f"#{raw[1] * 2}{raw[2] * 2}{raw[3] * 2}"
    if len(raw) == 7 and all(ch in "0123456789abcdef" for ch in raw[1:]):
        return raw
    return ""


def _color_hex(value: Any) -> str:
    if isinstance(value, list):
        value = value[0] if value else ""
    raw = str(value or "").strip()
    if not raw:
        return DEFAULT_COLOR_HEX
    if not raw.startswith("#"):
        raw = f"#{raw}"
    if len(raw) == 4 and all(ch in "0123456789abcdefABCDEF" for ch in raw[1:]):
        raw = f"#{raw[1] * 2}{raw[2] * 2}{raw[3] * 2}"
    if len(raw) == 9:
        raw = raw[:7]
    if len(raw) == 7 and all(ch in "0123456789abcdefABCDEF" for ch in raw[1:]):
        return raw
    return DEFAULT_COLOR_HEX


def _normalize_gtin(code: Any) -> str | None:
    if code is None:
        return None
    cleaned = normalize_barcode(str(code))
    if not cleaned or any(not (ch.isdigit() or ch in " -") for ch in cleaned):
        return None
    digits = "".join(ch for ch in cleaned if ch.isdigit())
    if not 8 <= len(digits) <= 14:
        return None
    return digits.zfill(14)


def _is_refill(size: dict[str, Any]) -> bool:
    return bool(size.get("spool_refill") or size.get("container_material") == "refill")


def _is_bambu(brand: dict[str, Any]) -> bool:
    slug = str(brand.get("slug") or "").strip().casefold()
    name = str(brand.get("name") or "").strip().casefold()
    return slug == BAMBU_BRAND_SLUG or name in BAMBU_BRAND_NAMES


def _bambu_info_idx(brand: dict[str, Any], filament: dict[str, Any]) -> str | None:
    if not _is_bambu(brand):
        return None
    settings_block = filament.get("slicer_settings")
    if not isinstance(settings_block, dict):
        return None
    bambu = settings_block.get("bambustudio")
    if not isinstance(bambu, dict):
        return None
    value = bambu.get("id")
    if not value:
        return None
    return str(value)[:50]


def _default_weight(sizes: list[dict[str, Any]]) -> float:
    if not sizes:
        return 1000.0
    ordered = sorted(
        sizes,
        key=lambda size: (
            _is_refill(size),
            _as_positive_float(size.get("filament_weight")) != 1000.0,
            _as_positive_float(size.get("filament_weight")),
        ),
    )
    return _as_positive_float(ordered[0].get("filament_weight"))


def _build_snapshot(dataset: dict[str, Any]) -> _Snapshot:
    brands = {
        str(item["id"]): item
        for item in dataset.get("brands", [])
        if isinstance(item, dict) and item.get("id")
    }
    materials = {
        str(item["id"]): item
        for item in dataset.get("materials", [])
        if isinstance(item, dict) and item.get("id")
    }
    filaments = {
        str(item["id"]): item
        for item in dataset.get("filaments", [])
        if isinstance(item, dict) and item.get("id")
    }
    variants = {
        str(item["id"]): item
        for item in dataset.get("variants", [])
        if isinstance(item, dict) and item.get("id")
    }
    sizes_by_variant: dict[str, list[dict[str, Any]]] = {}
    for size in dataset.get("sizes", []):
        if isinstance(size, dict) and size.get("variant_id"):
            sizes_by_variant.setdefault(str(size["variant_id"]), []).append(size)

    series_groups: dict[tuple[str, str, str], set[str]] = {}
    color_groups: dict[tuple[str, str, str], set[str]] = {}
    search_records: list[_SearchRecord] = []
    gtins: dict[str, tuple[tuple[Any, ...], dict[str, Any]]] = {}

    for variant in variants.values():
        filament = filaments.get(str(variant.get("filament_id") or ""))
        if filament is None:
            continue
        material = materials.get(str(filament.get("material_id") or ""))
        if material is None:
            continue
        brand = brands.get(str(material.get("brand_id") or ""))
        if brand is None:
            continue

        brand_name = str(brand.get("name") or "").strip()
        material_name = str(material.get("material") or "").strip()
        filament_name = str(filament.get("name") or "").strip()
        variant_name = str(variant.get("name") or "").strip()
        if not brand_name or not material_name or not variant_name:
            continue

        min_print = _as_int(filament.get("min_print_temperature"))
        max_print = _as_int(filament.get("max_print_temperature"))
        min_bed = _as_int(filament.get("min_bed_temperature"))
        max_bed = _as_int(filament.get("max_bed_temperature"))
        bed_temp = max_bed if max_bed is not None else min_bed
        bambu_info_idx = _bambu_info_idx(brand, filament)
        notes_parts = [brand_name, filament_name]
        notes = " ".join(part for part in notes_parts if part)
        notes = f"{notes} · Open Filament Database".strip()
        catalog_id = str(
            variant.get("uuid")
            or variant.get("id")
            or (
                f"{brand.get('slug')}/{material.get('slug')}/"
                f"{filament.get('slug')}/{variant.get('slug')}"
            )
        )

        sizes = sizes_by_variant.get(str(variant.get("id")), [])
        base_entry = {
            "catalog_id": catalog_id,
            "brand": brand_name,
            "material": material_name,
            "series": filament_name or None,
            "color_name": variant_name,
            "color_hex": _color_hex(variant.get("color_hex")),
            "nozzle_temp_min": min_print,
            "nozzle_temp_max": max_print,
            "bed_temp": bed_temp,
            "bambu_info_idx": bambu_info_idx,
            "spool_weight_g": _default_weight(sizes),
            "notes": notes,
        }

        color_key = _normalize_hex(variant.get("color_hex"))
        if color_key:
            product_key = (
                brand_name.casefold(),
                material_name.casefold(),
                color_key,
            )
            if filament_name:
                series_groups.setdefault(product_key, set()).add(filament_name)
            color_groups.setdefault(product_key, set()).add(variant_name)

        discontinued = bool(filament.get("discontinued") or variant.get("discontinued"))
        if not discontinued:
            brand_l = brand_name.casefold()
            material_l = material_name.casefold()
            series_l = filament_name.casefold()
            color_l = variant_name.casefold()
            filament_slug = str(filament.get("slug") or "").replace("_", " ")
            variant_slug = str(variant.get("slug") or "").replace("_", " ")
            haystack = " ".join(
                part
                for part in (
                    brand_l,
                    material_l,
                    series_l,
                    color_l,
                    filament_slug.casefold(),
                    variant_slug.casefold(),
                )
                if part
            )
            search_records.append(
                _SearchRecord(
                    entry=base_entry,
                    brand=brand_l,
                    material=material_l,
                    series=series_l,
                    color=color_l,
                    haystack=haystack,
                )
            )

        for size in sizes:
            gtin = _normalize_gtin(size.get("gtin"))
            if not gtin:
                continue
            weight = _as_positive_float(size.get("filament_weight"))
            rank = (
                bool(filament.get("discontinued")),
                bool(variant.get("discontinued")),
                _is_refill(size),
                weight != 1000.0,
                catalog_id,
            )
            existing = gtins.get(gtin)
            if existing is None or rank < existing[0]:
                gtins[gtin] = (
                    rank,
                    {**base_entry, "spool_weight_g": weight},
                )

    search_records.sort(
        key=lambda record: (
            record.brand,
            record.material,
            record.series,
            record.color,
        )
    )
    return _Snapshot(
        version=str(dataset.get("version") or ""),
        gtins={gtin: value[1] for gtin, value in gtins.items()},
        series={key: frozenset(values) for key, values in series_groups.items()},
        color_names={
            key: next(iter(values))
            for key, values in color_groups.items()
            if len(values) == 1
        },
        search=tuple(search_records),
    )


def lookup_barcode(code: str) -> dict[str, Any] | None:
    """Return Open Filament Database data for a known packaging barcode."""
    gtin = _normalize_gtin(code)
    if not gtin:
        return None
    entry = _get_snapshot().gtins.get(gtin)
    return dict(entry) if entry is not None else None


def _product_key(brand: Any, material: Any, color_hex: Any) -> tuple[str, str, str]:
    return (
        str(brand or "").strip().casefold(),
        str(material or "").strip().casefold(),
        _normalize_hex(color_hex),
    )


def catalog_series_for(brand: Any, material: Any, color_hex: Any) -> frozenset[str]:
    """Return every OFD product line known for one brand/material/colour group."""
    key = _product_key(brand, material, color_hex)
    if not all(key):
        return frozenset()
    return _get_snapshot().series.get(key, frozenset())


def catalog_color_name(brand: Any, material: Any, color_hex: Any) -> str | None:
    """Return the variant color name when the colour maps to exactly one."""
    key = _product_key(brand, material, color_hex)
    if not all(key):
        return None
    return _get_snapshot().color_names.get(key)


def search_catalog(query: str, *, limit: int = 20) -> list[dict[str, Any]]:
    """Search the catalog picker by brand, material, product line and colour."""
    tokens = [token for token in str(query or "").casefold().split() if token]
    if not tokens:
        return []
    phrase = " ".join(tokens)
    bounded_limit = max(1, min(int(limit), 50))
    ranked: list[tuple[Any, dict[str, Any]]] = []
    for record in _get_snapshot().search:
        if not all(token in record.haystack for token in tokens):
            continue
        if record.color == phrase or record.series == phrase:
            tier = 0
        elif record.color.startswith(phrase) or record.series.startswith(phrase):
            tier = 1
        elif record.brand.startswith(phrase) or record.material.startswith(phrase):
            tier = 2
        elif phrase in record.color or phrase in record.series:
            tier = 3
        else:
            tier = 4
        ranked.append(
            (
                (
                    tier,
                    record.brand,
                    record.material,
                    record.series,
                    record.color,
                ),
                record.entry,
            )
        )
    ranked.sort(key=lambda item: item[0])
    return [dict(entry) for _, entry in ranked[:bounded_limit]]
