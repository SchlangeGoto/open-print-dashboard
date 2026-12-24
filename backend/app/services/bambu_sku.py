"""Parse a printed Bambu Lab filament SKU.

The Open Filament Database resolves barcodes, but when a box barcode is not
known yet the printed SKU still tells us the series, colour code, diameter and
spool type for prefilling the create-filament form.
"""

import re
from typing import Any

BAMBU_SERIES: dict[str, str] = {
    "A00": "PLA Basic",
    "A01": "PLA Matte",
    "A02": "PLA Metal",
    "A05": "PLA Silk",
    "A07": "PLA Marble",
    "A08": "PLA Sparkle",
    "A09": "PLA Tough",
    "A11": "PLA Aero",
    "A12": "PLA Glow",
    "A13": "PLA Dynamic",
    "A15": "PLA Galaxy",
    "A50": "PLA-CF",
}

_SKU_RE = re.compile(
    r"^(?P<series>A\d{2})-(?P<color>[A-Z0-9]+)-"
    r"(?P<diameter>\d+(?:\.\d+)?)-(?P<weight>\d+)-(?P<kind>SPLFREE|SPL)$",
    re.IGNORECASE,
)


def parse_bambu_sku(sku: str | None) -> dict[str, Any] | None:
    """Parse the printed Bambu SKU into the fields we can infer."""
    if not sku:
        return None
    match = _SKU_RE.match(sku.strip())
    if not match:
        return None
    series_code = match.group("series").upper()
    return {
        "sku": sku.strip(),
        "series_code": series_code,
        "series": BAMBU_SERIES.get(series_code),
        "color_code": match.group("color").upper(),
        "diameter": float(match.group("diameter")),
        "spool_weight_g": float(match.group("weight")),
        "refill": match.group("kind").upper() == "SPLFREE",
    }
