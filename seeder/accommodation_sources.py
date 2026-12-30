"""
Approved, source-independent automated discovery, geographic boundary
validation, and licensed image discovery adapters for the RADAA accommodation
seeder (extension of timbuktu_accommodation_seed.py).

Sources implemented here (all free/open-data, zero paid API calls):
  1. OpenStreetMap Overpass API (ODbL, multi-mirror fallback, deterministic tiling/pagination)
  2. Wikidata Query Service SPARQL (CC0 1.0, deterministic OFFSET/LIMIT pagination)
  3. Wikimedia Commons MediaWiki API (property-specific discovery + relevance + quality +
     SHA-1 dedup + strict commercial CC0/PD/CC-BY/CC-BY-SA license verification)
  4. Optional Google Places API (New) — DISABLED by default; requires explicit
     GOOGLE_PLACES_ENABLED=true + GOOGLE_PLACES_API_KEY and emits only ToS-safe
     place_id references.

Every adapter uses Python stdlib only, respects polite rate limits, retries
transient 429/5xx/timeouts with exponential backoff, validates public URLs, and
never bypasses robots.txt, anti-bot walls, or licensing constraints.
"""
from __future__ import annotations

import html
import json
import math
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional

from kenya_boundaries import (
    REGION_TO_COUNTY,
    detect_county_by_polygon,
    distance_to_county_border_m,
    haversine_m,
    match_border_nairobi_ne_zone,
    point_in_county,
)
from timbuktu_config import (
    ALLOWED_IMAGE_MIMES,
    GOOGLE_PLACES_NEARBY_URL,
    LICENCE_LICENSED,
    LICENCE_RESTRICTED,
    MAX_IMAGE_ASPECT_RATIO,
    MIN_IMAGE_ASPECT_RATIO,
    MIN_IMAGE_HEIGHT_PX,
    MIN_IMAGE_WIDTH_PX,
    OSM_ATTRIBUTION,
    OVERPASS_API_URL,
    OVERPASS_FALLBACK_URLS,
    SOURCE_PROVIDER_GOOGLE_PLACES,
    SOURCE_PROVIDER_OSM,
    SOURCE_PROVIDER_WIKIDATA,
    SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
    WIKIDATA_ATTRIBUTION,
    WIKIDATA_SPARQL_URL,
    WIKIMEDIA_COMMONS_API_URL,
    SourcePermissionConfig,
    is_commercial_commons_license,
    validate_public_http_url,
)

# --------------------------------------------------------------------------- geographic bounds

# Kenya outer safety bounding box (rejects malformed/out-of-country coordinates).
KENYA_BBOX = (-4.95, 33.85, 5.55, 41.95)  # (south, west, north, east)

# Bounding boxes covering RADAA's 5 existing regions (from seeder/institutions.csv).
REGION_BBOXES: dict[str, tuple[float, float, float, float]] = {
    "nairobi_west": (-1.385, 36.680, -1.210, 36.865),
    "nairobi_north_east": (-1.275, 36.845, -1.160, 36.980),
    "kiambu": (-1.285, 36.620, -0.945, 37.165),
    "kajiado": (-1.530, 36.615, -1.350, 37.040),
    "machakos": (-1.585, 36.915, -1.330, 37.330),
}

# Approximate reference centroids for all 47 existing zone names in seeder/institutions.csv.
# Used strictly WITHIN the validated county polygon (never crossing county borders).
ZONE_CENTROIDS: dict[str, tuple[float, float, str]] = {
    # nairobi_west
    "Nairobi CBD": (-1.2864, 36.8172, "nairobi_west"),
    "Ngara": (-1.2768, 36.8260, "nairobi_west"),
    "Parklands": (-1.2614, 36.8173, "nairobi_west"),
    "Westlands": (-1.2673, 36.8110, "nairobi_west"),
    "Kileleshwa": (-1.2816, 36.7796, "nairobi_west"),
    "Lang'ata": (-1.3408, 36.7623, "nairobi_west"),
    "Karen": (-1.3226, 36.7069, "nairobi_west"),
    "South B": (-1.3095, 36.8357, "nairobi_west"),
    "South C": (-1.3237, 36.8255, "nairobi_west"),
    "Madaraka": (-1.3085, 36.8141, "nairobi_west"),
    "Kabete": (-1.2533, 36.7376, "nairobi_west"),
    "Riruta": (-1.2855, 36.7408, "nairobi_west"),
    "Kawangware": (-1.2836, 36.7485, "nairobi_west"),
    # nairobi_north_east
    "Kahawa Sukari": (-1.1995, 36.9324, "nairobi_north_east"),
    "Kahawa Wendani": (-1.2030, 36.9219, "nairobi_north_east"),
    "Kahawa West": (-1.1869, 36.9061, "nairobi_north_east"),
    "Githurai 45": (-1.2089, 36.9154, "nairobi_north_east"),
    "Mwiki": (-1.2244, 36.9390, "nairobi_north_east"),
    "Roysambu": (-1.2194, 36.8891, "nairobi_north_east"),
    "Kasarani": (-1.2206, 36.8980, "nairobi_north_east"),
    "Zimmerman": (-1.2121, 36.8942, "nairobi_north_east"),
    "Ruaraka": (-1.2429, 36.8794, "nairobi_north_east"),
    "Eastleigh": (-1.2725, 36.8511, "nairobi_north_east"),
    # kiambu
    "Juja Town": (-1.1018, 37.0144, "kiambu"),
    "Gachororo": (-1.1045, 37.0225, "kiambu"),
    "Kalimoni": (-1.0885, 37.0268, "kiambu"),
    "Witeithie": (-1.0736, 37.0394, "kiambu"),
    "Juja South": (-1.1242, 37.0185, "kiambu"),
    "Juja Farm": (-1.1310, 37.0695, "kiambu"),
    "Ruiru Town": (-1.1486, 36.9597, "kiambu"),
    "Kimbo": (-1.1398, 36.9825, "kiambu"),
    "Membley": (-1.1686, 36.9293, "kiambu"),
    "Thika Town": (-1.0332, 37.0693, "kiambu"),
    "Makongeni": (-1.0454, 37.0980, "kiambu"),
    "Kikuyu Town": (-1.2463, 36.6639, "kiambu"),
    "Kiambu Town": (-1.1714, 36.8356, "kiambu"),
    "Limuru Town": (-1.1112, 36.6425, "kiambu"),
    "Gatundu Town": (-1.0110, 36.9056, "kiambu"),
    "Githunguri Town": (-1.0598, 36.7779, "kiambu"),
    # kajiado
    "Kitengela Town": (-1.4741, 36.9574, "kajiado"),
    "Ongata Rongai": (-1.3982, 36.7579, "kajiado"),
    "Ngong Town": (-1.3618, 36.6566, "kajiado"),
    "Kiserian": (-1.4281, 36.6897, "kajiado"),
    # machakos
    "Syokimau": (-1.3652, 36.9355, "machakos"),
    "Athi River Town": (-1.4543, 36.9783, "machakos"),
    "Mlolongo": (-1.3944, 36.9422, "machakos"),
    "Machakos Town": (-1.5177, 37.2634, "machakos"),
}

BOUNDARY_EDGE_METERS = 1000.0

OSM_TOURISM_TYPES = (
    "hotel",
    "guest_house",
    "hostel",
    "motel",
    "resort",
    "chalet",
    "camp_site",
    "apartment",
    "wilderness_hut",
    "alpine_hut",
)

_OSM_TYPE_LABELS: dict[str, str] = {
    "hotel": "hotel",
    "guest_house": "guest house",
    "hostel": "hostel",
    "motel": "motel",
    "resort": "resort",
    "chalet": "lodge",
    "camp_site": "camp",
    "apartment": "serviced apartment",
    "wilderness_hut": "eco lodge",
    "alpine_hut": "lodge",
}

_DISALLOWED_AMENITIES = frozenset({
    "bar",
    "nightclub",
    "pub",
    "stripclub",
    "casino",
    "fast_food",
    "cafe",
    "restaurant",
    "school",
    "college",
    "university",
    "kindergarten",
    "hospital",
    "clinic",
    "place_of_worship",
    "conference_centre",
    "community_centre",
})

_NON_OPERATIONAL_TAGS = (
    "disused:tourism",
    "abandoned:tourism",
    "razed:tourism",
    "was:tourism",
    "proposed:tourism",
    "construction:tourism",
)

_ACCOM_NAME_RE = re.compile(
    r"\b(hotel|hotels|lodge|lodges|resort|resorts|inn|motel|hostel|hostels|guest\s*house|guesthouse|"
    r"b&b|bnb|villa|villas|cottage|cottages|suites|suite|manor|camp|camps|ecolodge|eco-lodge|"
    r"apart\s*hotel|aparthotel|residence|residences|stays|stay|retreat|getaway|homestay|bungalow|"
    r"serviced\s+apartment|furnished\s+apartment|sarova|serena|fairmont|radisson|hilton|marriott|"
    r"novotel|ibis|kempinski|hemingways|sankara|tamarind|safari\s+park|villa\s+rosa|crowne\s+plaza|"
    r"ole\s+sereni|emara|hemingway|fairview|tribe|trademark|palacina|enashipai)\b",
    re.I,
)

_NON_TOURIST_NAME_RE = re.compile(
    r"\b(bar\s+and\s+lounge|bar\s*&\s*lounge|night\s*club|strip\s*club|liquor\s+store|"
    r"motor\s*cross|student\s+apartment|student\s+apartments|student\s+hostel|students?\s+residence|"
    r"transit\s+lounge|conference\s+cent(?:re|er)|convention\s+cent(?:re|er)|"
    r"primary\s+school|secondary\s+school|high\s+school|academy|university|college|campus|"
    r"church|cathedral|mosque|chapel|hospital|clinic|pharmacy|dispensary|"
    r"estate\s+plot|plot\s+\d|plots\b|block\s+[a-z0-9]$|phase\s+\d+$|"
    r"under\s+construction|proposed\s+hotel|demolished|permanently\s+closed|"
    r"shopping\s+mall|supermarket|petrol\s+station|gas\s+station|car\s+wash|"
    r"butchery|bakery|salon|barber|gym\s+only)\b",
    re.I,
)

_COUNTY_ALIAS_MAP: dict[str, str] = {
    "nairobi": "Nairobi",
    "nairobi county": "Nairobi",
    "nairobi city": "Nairobi",
    "nairobi city county": "Nairobi",
    "kiambu": "Kiambu",
    "kiambu county": "Kiambu",
    "kajiado": "Kajiado",
    "kajiado county": "Kajiado",
    "machakos": "Machakos",
    "machakos county": "Machakos",
}

_HTML_TAG_RE = re.compile(r"<[^>]+>")

_GENERIC_NAME_STOPWORDS = frozenset({
    "the", "and", "of", "in", "at", "by", "on", "for", "a", "an",
    "hotel", "hotels", "lodge", "lodges", "resort", "resorts", "inn",
    "guest", "house", "guesthouse", "suites", "suite", "apartments", "apartment",
    "villa", "villas", "camp", "camps", "hostel", "motel", "manor",
    "nairobi", "kenya", "kiambu", "kajiado", "machakos", "africa", "east",
    "restaurant", "spa", "club", "bar", "gardens", "garden", "park", "view",
    "new", "old", "grand", "royal", "best", "city", "town", "place", "home",
})

_BAD_IMAGE_TITLE_TOKENS = (
    "logo", "icon", "map", "flag", "coat of arms", "diagram", "chart", "stamp",
    "menu", "receipt", "ticket", "invoice", "plaque", "road sign", "signboard",
    "construction", "demolition", "floor plan", "blueprint", "portrait of",
    "headshot", "bus ", "aircraft", "airplane", "airline", "newspaper", "book cover",
)


def _strip_html(text: Optional[str]) -> str:
    if not text:
        return ""
    return " ".join(html.unescape(_HTML_TAG_RE.sub(" ", str(text))).split()).strip()


def _norm_tokens(text: Optional[str]) -> list[str]:
    if not text:
        return []
    cleaned = re.sub(r"[^a-z0-9\s]", " ", text.lower())
    return [t for t in cleaned.split() if len(t) >= 2]


def is_in_kenya_bounds(lat: Optional[float], lng: Optional[float]) -> bool:
    if lat is None or lng is None:
        return False
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return False
    s, w, n, e = KENYA_BBOX
    return s <= lat <= n and w <= lng <= e


def normalize_supported_county(raw_county: Optional[str]) -> Optional[str]:
    if not raw_county or not isinstance(raw_county, str):
        return None
    norm = re.sub(r"[^a-z\s]", " ", raw_county.lower())
    norm = re.sub(r"\s+", " ", norm).strip()
    if norm in _COUNTY_ALIAS_MAP:
        return _COUNTY_ALIAS_MAP[norm]
    for alias, canonical in _COUNTY_ALIAS_MAP.items():
        if re.search(rf"(?<![a-z]){re.escape(alias)}(?![a-z])", norm):
            return canonical
    return None


def _extract_county_hint(candidate: dict[str, Any]) -> Optional[str]:
    for field in ("county", "town", "city", "area", "physical_address", "address"):
        val = candidate.get(field)
        if not val:
            continue
        found = normalize_supported_county(str(val))
        if found:
            return found
    return None


def resolve_zone_by_coordinates(
    lat: float,
    lng: float,
    anchors: list[Any],
    *,
    region_filter: Optional[str] = None,
    allowed_county: Optional[str] = None,
    max_distance_m: float = 14000.0,
) -> Optional[dict]:
    """
    Map valid Kenyan (lat, lng) coordinates to the nearest existing RADAA zone
    anchor strictly WITHIN the property's validated administrative county polygon.

    Fixes cross-border misclassifications such as Giraffe Manor (-1.3754, 36.7447)
    being assigned to Kajiado/Ongata Rongai instead of Nairobi/Lang'ata.
    """
    if not is_in_kenya_bounds(lat, lng):
        return None

    polygon_county = detect_county_by_polygon(lat, lng)
    border_ne_hit = match_border_nairobi_ne_zone(lat, lng)

    # Reject coordinates strictly outside all 4 supported counties (unless inside an
    # established Nairobi NE border zone radius from seeder/institutions.csv).
    if polygon_county is None and border_ne_hit is None:
        return None

    effective_county = allowed_county or polygon_county
    border_dist = distance_to_county_border_m(lat, lng, polygon_county) if polygon_county else None
    is_boundary_edge = bool(border_dist is not None and border_dist <= BOUNDARY_EDGE_METERS)

    # Existing Nairobi NE border zones (Kahawa Sukari / Wendani / Githurai 45) legitimately
    # sit just across the Kiambu county line in OSM admin boundaries.
    if (
        polygon_county == "Kiambu"
        and border_ne_hit is not None
        and allowed_county != "Kiambu"
        and (region_filter is None or region_filter == "nairobi_north_east")
    ):
        zname, dist_m = border_ne_hit
        anchor = next((a for a in anchors if getattr(a, "kind", "") == "zone" and a.name == zname), None)
        if anchor is not None:
            return {
                "resolved": True,
                "reason": "coordinate_border_zone_nairobi_ne",
                "region": anchor.region,
                "area": anchor.area or anchor.name,
                "county": anchor.county,
                "anchor_name": anchor.name,
                "anchor_kind": anchor.kind,
                "match_precision": "coordinate_border_zone",
                "distance_m": round(dist_m),
                "polygon_county": polygon_county,
                "distance_to_border_m": border_dist,
                "boundary_edge": True,
                "geo_conflict": False,
            }

    # Filter candidate zones strictly to the effective county (NEVER jump across county lines!).
    allowed_regions = {
        reg for reg, cnty in REGION_TO_COUNTY.items()
        if effective_county is None or cnty == effective_county
    }
    if region_filter:
        allowed_regions &= {region_filter}

    zones = [
        a for a in anchors
        if getattr(a, "kind", "") == "zone" and getattr(a, "region", None) in allowed_regions
    ]

    best: Optional[tuple[float, Any]] = None
    for z in zones:
        centroid = ZONE_CENTROIDS.get(z.name)
        if not centroid:
            continue
        clat, clng, creg = centroid
        if creg != z.region:
            continue
        dist = haversine_m(lat, lng, clat, clng)
        zone_cap = min(max_distance_m, max(float(getattr(z, "radius_m", 2500)) * 3.5, 6500.0))
        if dist <= zone_cap and (best is None or dist < best[0]):
            best = (dist, z)

    # Second pass inside the SAME county with wider rural reach (for remote Machakos/Kajiado/Kiambu lodges).
    if best is None and effective_county is not None:
        rural_cap = 25000.0 if effective_county in {"Kajiado", "Machakos", "Kiambu"} else 15000.0
        for z in zones:
            centroid = ZONE_CENTROIDS.get(z.name)
            if not centroid:
                continue
            clat, clng, creg = centroid
            if creg != z.region:
                continue
            dist = haversine_m(lat, lng, clat, clng)
            if dist <= rural_cap and (best is None or dist < best[0]):
                best = (dist, z)

    if best is None:
        return None

    dist_m, anchor = best
    return {
        "resolved": True,
        "reason": "coordinate_polygon_county_zone",
        "region": anchor.region,
        "area": anchor.area or anchor.name,
        "county": anchor.county,
        "anchor_name": anchor.name,
        "anchor_kind": anchor.kind,
        "match_precision": "coordinate_county_polygon_zone",
        "distance_m": round(dist_m),
        "polygon_county": polygon_county,
        "distance_to_border_m": border_dist,
        "boundary_edge": is_boundary_edge,
        "geo_conflict": False,
    }


def validate_location_against_boundaries(
    candidate: dict[str, Any],
    text_loc: dict[str, Any],
    anchors: list[Any],
) -> dict[str, Any]:
    """
    Reconcile text-based anchor resolution with real county polygon boundaries.
    - Rejects points with valid coordinates strictly outside the 4 supported counties.
    - Prevents county-jumping across borders (e.g. Giraffe Manor in Nairobi -> Kajiado).
    - Flags genuine text-vs-coordinate conflicts for review (`geo_conflict=True`).
    - Records `boundary_edge`, `polygon_county`, and `distance_to_border_m`.
    """
    raw_lat = candidate.get("latitude") if "latitude" in candidate else candidate.get("lat")
    raw_lng = candidate.get("longitude") if "longitude" in candidate else candidate.get("lng")
    try:
        lat = float(raw_lat) if raw_lat not in (None, "") else None
        lng = float(raw_lng) if raw_lng not in (None, "") else None
    except (TypeError, ValueError):
        lat, lng = None, None

    coords_present = lat is not None and lng is not None
    coords_valid = is_in_kenya_bounds(lat, lng)

    if coords_present and not coords_valid:
        return {
            "resolved": False,
            "reason": "invalid_or_out_of_kenya_coordinates",
            "region": None,
            "area": None,
            "county": text_loc.get("county"),
            "anchor_name": None,
            "anchor_kind": None,
            "match_precision": "invalid_coordinates",
            "polygon_county": None,
            "distance_to_border_m": None,
            "boundary_edge": False,
            "geo_conflict": True,
            "coordinates_issue": "invalid_or_out_of_kenya_coordinates",
        }

    # No coordinates: fall back to strict text resolution (preserves manual/unit-test behavior).
    if not coords_valid:
        out = dict(text_loc)
        out.setdefault("polygon_county", None)
        out.setdefault("distance_to_border_m", None)
        out.setdefault("boundary_edge", False)
        out.setdefault("geo_conflict", False)
        out.setdefault("coordinates_issue", "missing_coordinates")
        return out

    assert lat is not None and lng is not None
    polygon_county = detect_county_by_polygon(lat, lng)
    border_dist = distance_to_county_border_m(lat, lng, polygon_county) if polygon_county else None
    is_boundary_edge = bool(border_dist is not None and border_dist <= BOUNDARY_EDGE_METERS)
    border_ne_hit = match_border_nairobi_ne_zone(lat, lng)

    # Strictly outside all 4 supported counties (and not inside an established Nairobi NE border zone).
    if polygon_county is None and border_ne_hit is None:
        return {
            "resolved": False,
            "reason": "outside_supported_counties",
            "region": None,
            "area": None,
            "county": _extract_county_hint(candidate) or text_loc.get("county"),
            "anchor_name": None,
            "anchor_kind": None,
            "match_precision": "outside_polygon",
            "polygon_county": None,
            "distance_to_border_m": None,
            "boundary_edge": False,
            "geo_conflict": bool(text_loc.get("resolved")),
            "coordinates_issue": None,
        }

    explicit_text_county = normalize_supported_county(candidate.get("county"))
    hinted_text_county = explicit_text_county or _extract_county_hint(candidate)

    # If text matched an exact/text zone or area, verify it agrees with the polygon county!
    if text_loc.get("resolved"):
        text_region = text_loc.get("region")
        text_county = REGION_TO_COUNTY.get(text_region or "")
        # Border exception: Kahawa Sukari / Wendani / Githurai 45 sit slightly inside Kiambu polygon.
        is_known_ne_border = (
            text_region == "nairobi_north_east"
            and polygon_county == "Kiambu"
            and border_ne_hit is not None
        )
        if polygon_county and text_county and text_county != polygon_county and not is_known_ne_border:
            # Prefer polygon county when text match was weak/county_fallback; flag conflict when strong.
            if text_loc.get("match_precision") == "county_fallback" or (border_dist is not None and border_dist > 1500.0):
                coord_loc = resolve_zone_by_coordinates(lat, lng, anchors, allowed_county=polygon_county)
                if coord_loc:
                    coord_loc["geo_conflict"] = True
                    coord_loc["conflict_detail"] = (
                        f"text_location_county={text_county} disagrees with polygon_county={polygon_county} "
                        f"({border_dist}m inside {polygon_county})"
                    )
                    coord_loc["coordinates_issue"] = None
                    return coord_loc
            out = dict(text_loc)
            out["polygon_county"] = polygon_county
            out["distance_to_border_m"] = border_dist
            out["boundary_edge"] = is_boundary_edge
            out["geo_conflict"] = True
            out["conflict_detail"] = f"border_disagreement:text={text_county},polygon={polygon_county}"
            out["coordinates_issue"] = None
            return out

        out = dict(text_loc)
        out["polygon_county"] = polygon_county
        out["distance_to_border_m"] = border_dist
        out["boundary_edge"] = is_boundary_edge
        out["geo_conflict"] = False
        out["coordinates_issue"] = None
        return out

    # Text didn't resolve to a single zone (e.g. only says "Nairobi", like Giraffe Manor!):
    # use true polygon county to stay strictly on the right side of the border!
    target_county = polygon_county
    geo_conflict = False
    conflict_detail = None
    if explicit_text_county and polygon_county and explicit_text_county != polygon_county:
        if not (explicit_text_county == "Nairobi" and polygon_county == "Kiambu" and border_ne_hit is not None):
            geo_conflict = True
            conflict_detail = (
                f"explicit_county={explicit_text_county} disagrees with polygon_county={polygon_county} "
                f"({border_dist}m inside {polygon_county})"
            )

    # Also honor a Nairobi NE border zone when text explicitly says Nairobi & coords are near Kahawa/Githurai.
    allowed_county = target_county
    if hinted_text_county == "Nairobi" and polygon_county == "Kiambu" and border_ne_hit is not None:
        allowed_county = None  # allow border zone shortcut below

    coord_loc = resolve_zone_by_coordinates(lat, lng, anchors, allowed_county=allowed_county)
    if coord_loc:
        coord_loc["geo_conflict"] = geo_conflict
        if conflict_detail:
            coord_loc["conflict_detail"] = conflict_detail
        coord_loc["coordinates_issue"] = None
        return coord_loc

    return {
        "resolved": False,
        "reason": "no_matching_existing_anchor",
        "region": None,
        "area": None,
        "county": polygon_county or hinted_text_county,
        "anchor_name": None,
        "anchor_kind": None,
        "match_precision": "polygon_no_zone_match",
        "polygon_county": polygon_county,
        "distance_to_border_m": border_dist,
        "boundary_edge": is_boundary_edge,
        "geo_conflict": geo_conflict,
        "coordinates_issue": None,
    }


def _clean_opt_url(raw: Optional[str]) -> Optional[str]:
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    if "://" not in text and "." in text and " " not in text:
        text = "https://" + text
    ok, _ = validate_public_http_url(text, resolve_dns=False)
    return text if ok else None


def _clean_bool_tag(raw: Optional[str]) -> Optional[bool]:
    if not raw:
        return None
    low = raw.strip().lower()
    if low in {"yes", "true", "1", "wlan", "free", "paid", "customers", "designated", "limited"}:
        return True
    if low in {"no", "false", "0"}:
        return False
    return None


def _parse_wkt_point(wkt: Optional[str]) -> tuple[Optional[float], Optional[float]]:
    if not wkt:
        return None, None
    m = re.match(r"Point\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)", wkt.strip(), re.I)
    if not m:
        return None, None
    lng, lat = float(m.group(1)), float(m.group(2))
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return None, None
    return lat, lng


# --------------------------------------------------------------------------- HTTP helper with retry/backoff


@dataclass
class HttpStats:
    requests_made: int = 0
    retries: int = 0
    errors: int = 0
    timeouts: int = 0
    http_429: int = 0
    http_5xx: int = 0

    def to_dict(self) -> dict[str, int]:
        return {
            "requests_made": self.requests_made,
            "retries": self.retries,
            "errors": self.errors,
            "timeouts": self.timeouts,
            "http_429": self.http_429,
            "http_5xx": self.http_5xx,
        }


HttpGetFn = Callable[[str, dict[str, str], float, Optional[bytes]], tuple[int, str, dict[str, str]]]


class PoliteHttpClient:
    """Rate-limited stdlib HTTP client with retry/backoff for approved open APIs."""

    def __init__(
        self,
        permissions: SourcePermissionConfig,
        *,
        http_fn: Optional[HttpGetFn] = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        min_delay_sec: float = 0.8,
    ):
        self.permissions = permissions
        self._http_fn = http_fn or self._default_http
        self._sleep = sleep_fn
        self.min_delay_sec = max(0.0, min_delay_sec)
        self.last_request_ts = 0.0
        self.stats = HttpStats()

    def _default_http(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
        data: Optional[bytes] = None,
    ) -> tuple[int, str, dict[str, str]]:
        ok, reason = validate_public_http_url(url, resolve_dns=False)
        if not ok:
            raise RuntimeError(f"Blocked unsafe API URL ({reason}): {url}")
        method = "POST" if data is not None else "GET"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = getattr(resp, "status", resp.getcode())
                body = resp.read(12_000_000).decode("utf-8", errors="replace")
                resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                return status, body, resp_headers
        except urllib.error.HTTPError as err:
            body = ""
            try:
                body = err.read(65536).decode("utf-8", errors="replace")
            except Exception:  # noqa: BLE001
                pass
            resp_headers = {k.lower(): v for k, v in (err.headers.items() if err.headers else [])}
            return err.code, body, resp_headers

    def request_json(
        self,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        data: Optional[bytes] = None,
        timeout: Optional[float] = None,
    ) -> tuple[Optional[dict], Optional[str]]:
        req_headers = {
            "User-Agent": self.permissions.user_agent,
            "Accept": "application/json",
        }
        if headers:
            req_headers.update(headers)
        req_timeout = timeout or self.permissions.request_timeout_sec
        max_attempts = max(1, self.permissions.max_retries + 1)

        for attempt in range(max_attempts):
            if self.last_request_ts > 0 and self.min_delay_sec > 0:
                elapsed = time.monotonic() - self.last_request_ts
                if elapsed < self.min_delay_sec:
                    self._sleep(self.min_delay_sec - elapsed)

            self.stats.requests_made += 1
            self.last_request_ts = time.monotonic()
            try:
                status, body, resp_headers = self._http_fn(url, req_headers, req_timeout, data)
            except (TimeoutError, socket.timeout) as exc:
                self.stats.timeouts += 1
                if attempt + 1 < max_attempts:
                    self.stats.retries += 1
                    self._sleep(min(30.0, self.permissions.retry_backoff_sec * (2 ** attempt)))
                    continue
                self.stats.errors += 1
                return None, f"timeout:{exc}"
            except Exception as exc:  # noqa: BLE001
                msg = str(exc)
                if "timed out" in msg.lower():
                    self.stats.timeouts += 1
                if attempt + 1 < max_attempts:
                    self.stats.retries += 1
                    self._sleep(min(30.0, self.permissions.retry_backoff_sec * (2 ** attempt)))
                    continue
                self.stats.errors += 1
                return None, f"network_error:{msg}"

            if status == 200:
                try:
                    parsed = json.loads(body)
                except (json.JSONDecodeError, TypeError, ValueError) as exc:
                    self.stats.errors += 1
                    return None, f"invalid_json:{exc}"
                if not isinstance(parsed, dict):
                    self.stats.errors += 1
                    return None, "invalid_json_root_not_object"
                return parsed, None

            if status == 429:
                self.stats.http_429 += 1
            elif 500 <= status <= 599:
                self.stats.http_5xx += 1

            if status in {429, 502, 503, 504} and attempt + 1 < max_attempts:
                retry_after_raw = resp_headers.get("retry-after", "")
                try:
                    wait_sec = min(30.0, max(1.0, float(retry_after_raw)))
                except ValueError:
                    wait_sec = min(30.0, self.permissions.retry_backoff_sec * (2 ** attempt))
                self.stats.retries += 1
                self._sleep(wait_sec)
                continue

            self.stats.errors += 1
            return None, f"http_{status}:{body[:200]}"

        return None, "max_retries_exceeded"


# --------------------------------------------------------------------------- 1. OpenStreetMap Overpass adapter


def _split_region_tiles(region: str, *, tiles_per_axis: int = 1) -> list[tuple[float, float, float, float]]:
    bbox = REGION_BBOXES[region]
    if tiles_per_axis <= 1:
        return [bbox]
    s, w, n, e = bbox
    lat_step = (n - s) / tiles_per_axis
    lng_step = (e - w) / tiles_per_axis
    tiles: list[tuple[float, float, float, float]] = []
    for r in range(tiles_per_axis):
        for c in range(tiles_per_axis):
            tiles.append((
                round(s + r * lat_step, 5),
                round(w + c * lng_step, 5),
                round(s + (r + 1) * lat_step, 5),
                round(w + (c + 1) * lng_step, 5),
            ))
    return tiles


def build_overpass_query(
    region: str,
    *,
    limit: int = 120,
    bbox_override: Optional[tuple[float, float, float, float]] = None,
) -> str:
    s, w, n, e = bbox_override or REGION_BBOXES[region]
    types_re = "|".join(OSM_TOURISM_TYPES)
    cap = max(10, min(500, int(limit)))
    return (
        f"[out:json][timeout:30];\n"
        f"(\n"
        f'  nwr["tourism"~"^({types_re})$"]["name"]({s},{w},{n},{e});\n'
        f");\n"
        f"out center tags {cap};\n"
    )


def verify_osm_accommodation(tags: dict[str, Any]) -> tuple[bool, str]:
    """Verify an OSM element is genuinely an operational accommodation business."""
    if not isinstance(tags, dict):
        return False, "invalid_tags"
    name = str(tags.get("name") or "").strip()
    if not name or len(name) < 2:
        return False, "missing_name"
    # Non-operational / demolished / proposed / under-construction guards.
    for key in _NON_OPERATIONAL_TAGS:
        if tags.get(key):
            return False, f"non_operational:{key}"
    if str(tags.get("construction") or "").strip().lower() in {"yes", "hotel", "building"}:
        return False, "non_operational:under_construction"
    if str(tags.get("building") or "").strip().lower() in {"construction", "ruins", "demolished"}:
        return False, "non_operational:building_state"
    if str(tags.get("disused") or tags.get("abandoned") or "").strip().lower() == "yes":
        return False, "non_operational:disused_or_abandoned"

    tourism = str(tags.get("tourism") or "").strip().lower()
    if tourism not in OSM_TOURISM_TYPES:
        return False, f"unsupported_osm_tourism_tag:{tourism or 'none'}"
    amenity = str(tags.get("amenity") or "").strip().lower()
    if amenity in _DISALLOWED_AMENITIES:
        return False, f"conflicting_osm_amenity:{amenity}"
    if _NON_TOURIST_NAME_RE.search(name):
        return False, "nightlife_or_non_tourist_venue"
    if tourism == "apartment" and not _ACCOM_NAME_RE.search(name):
        return False, "generic_apartment_unverified"
    if re.search(r"\b(plot|flat|flats|house)\b", name, re.I) and not _ACCOM_NAME_RE.search(name):
        return False, "generic_residential_unverified"
    return True, "osm_verified_tourism_tag"


def _osm_element_to_candidate(el: dict[str, Any], region_hint: str, retrieved_at: str) -> tuple[Optional[dict], Optional[str]]:
    if not isinstance(el, dict):
        return None, "malformed_osm_element"
    tags = el.get("tags") or {}
    ok, reason = verify_osm_accommodation(tags)
    if not ok:
        return None, reason

    el_type = str(el.get("type") or "node")
    el_id = el.get("id")
    if el_id is None:
        return None, "missing_osm_id"

    lat = el.get("lat") if el.get("lat") is not None else (el.get("center") or {}).get("lat")
    lng = el.get("lon") if el.get("lon") is not None else (el.get("center") or {}).get("lon")
    try:
        lat_f = float(lat) if lat is not None else None
        lng_f = float(lng) if lng is not None else None
    except (TypeError, ValueError):
        lat_f, lng_f = None, None
    if not is_in_kenya_bounds(lat_f, lng_f):
        return None, "invalid_or_out_of_kenya_coordinates"

    name = str(tags.get("name")).strip()
    tourism = str(tags.get("tourism") or "").strip().lower()
    prop_type = _OSM_TYPE_LABELS.get(tourism, tourism)

    addr_parts = [
        str(tags.get("addr:housenumber") or "").strip(),
        str(tags.get("addr:street") or "").strip(),
        str(tags.get("addr:suburb") or tags.get("addr:neighbourhood") or "").strip(),
        str(tags.get("addr:city") or "").strip(),
    ]
    physical_address = ", ".join(p for p in addr_parts if p) or None

    website = _clean_opt_url(tags.get("website") or tags.get("contact:website") or tags.get("url"))
    phone = (tags.get("phone") or tags.get("contact:phone") or "").strip() or None
    email = (tags.get("email") or tags.get("contact:email") or "").strip() or None
    whatsapp = (tags.get("contact:whatsapp") or tags.get("whatsapp") or "").strip() or None

    facilities: dict[str, Optional[bool]] = {}
    for osm_key, rad_key in (
        ("internet_access", "wifi"),
        ("swimming_pool", "swimming_pool"),
        ("air_conditioning", "air_conditioning"),
        ("parking", "parking"),
        ("restaurant", "restaurant"),
        ("bar", "bar"),
        ("spa", "spa"),
        ("fitness_centre", "gym"),
    ):
        if (flag := _clean_bool_tag(tags.get(osm_key))) is not None:
            facilities[rad_key] = flag

    total_rooms = None
    rooms_raw = str(tags.get("rooms") or "").strip()
    if rooms_raw.isdigit():
        total_rooms = int(rooms_raw)

    osm_url = f"https://www.openstreetmap.org/{el_type}/{el_id}"
    commons_tag = (tags.get("wikimedia_commons") or "").strip() or None
    wikidata_qid = (tags.get("wikidata") or "").strip() or None
    signals = ["osm_tourism_tag", f"osm:{el_type}/{el_id}"]
    if website:
        signals.append("osm_official_website")
    if phone or email or whatsapp:
        signals.append("osm_contact_present")
    if physical_address:
        signals.append("osm_address_present")
    if total_rooms is not None:
        signals.append("osm_rooms_count")
    if tags.get("stars"):
        signals.append("osm_star_rating")
    if wikidata_qid:
        signals.append(f"wikidata_link:{wikidata_qid}")
    if tags.get("brand") or tags.get("operator"):
        signals.append("osm_operator_or_brand")

    return {
        "property_name": name,
        "property_type": prop_type,
        "description": (tags.get("description") or "").strip() or None,
        "country": "Kenya",
        "county": (tags.get("addr:county") or tags.get("addr:province") or "").strip() or None,
        "town": (tags.get("addr:city") or "").strip() or None,
        "area": (tags.get("addr:suburb") or tags.get("addr:neighbourhood") or tags.get("addr:quarter") or "").strip() or None,
        "physical_address": physical_address,
        "latitude": lat_f,
        "longitude": lng_f,
        "official_website": website,
        "phone": phone,
        "email": email,
        "whatsapp": whatsapp,
        "total_room_count": total_rooms,
        "check_in_time": (tags.get("check_in") or "").strip() or None,
        "check_out_time": (tags.get("check_out") or "").strip() or None,
        "facilities": facilities,
        "source_provider": SOURCE_PROVIDER_OSM,
        "source_url": osm_url,
        "source_attribution": OSM_ATTRIBUTION,
        "extraction_method": "overpass_api_odbl",
        "verification_signals": signals,
        "region_hint": region_hint,
        "commons_file": commons_tag[5:].strip() if commons_tag and commons_tag.lower().startswith("file:") else None,
        "wikidata_qid": wikidata_qid,
        "osm_stars": (tags.get("stars") or "").strip() or None,
        "osm_operator": (tags.get("operator") or tags.get("brand") or "").strip() or None,
        "images": [],
        "retrieved_at": retrieved_at,
    }, None


def _post_overpass_with_mirrors(
    client: PoliteHttpClient,
    query: str,
    mirrors: tuple[str, ...] = OVERPASS_FALLBACK_URLS,
) -> tuple[Optional[dict], Optional[str]]:
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last_err = "no_overpass_mirrors_configured"
    for endpoint in mirrors:
        data, err = client.request_json(
            endpoint,
            data=payload,
            headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
            timeout=client.permissions.overpass_timeout_sec,
        )
        if not err and isinstance(data, dict) and isinstance(data.get("elements"), list):
            return data, None
        last_err = f"{endpoint}:{err or 'missing_elements'}"
    return None, last_err


def discover_osm_properties(
    *,
    regions: list[str],
    client: PoliteHttpClient,
    per_region_limit: int = 80,
    region_offsets: Optional[dict[str, int]] = None,
    tiles_per_axis: int = 1,
    mirrors: tuple[str, ...] = OVERPASS_FALLBACK_URLS,
    retrieved_at: str,
) -> tuple[list[dict], list[dict], list[str], dict[str, int]]:
    """
    Query OpenStreetMap Overpass API across the requested RADAA regions with
    automatic mirror fallback, deterministic ID sorting, and offset pagination
    so resumed runs progress beyond the same first records.

    Returns (candidates, rejected, errors, next_region_offsets).
    """
    candidates: list[dict] = []
    rejected: list[dict] = []
    errors: list[str] = []
    seen_ids: set[str] = set()
    next_offsets: dict[str, int] = dict(region_offsets or {})

    for region in regions:
        if region not in REGION_BBOXES:
            errors.append(f"osm_unknown_region:{region}")
            continue
        tiles = _split_region_tiles(region, tiles_per_axis=tiles_per_axis)
        raw_elements: list[dict] = []
        region_err: Optional[str] = None
        for tile in tiles:
            # Fetch slightly more than limit to allow deterministic paging & dedup across tiles.
            fetch_cap = min(500, max(per_region_limit + next_offsets.get(region, 0), per_region_limit))
            query = build_overpass_query(region, limit=fetch_cap, bbox_override=tile)
            data, err = _post_overpass_with_mirrors(client, query, mirrors=mirrors)
            if err or not isinstance(data, dict):
                region_err = err or "empty_response"
                continue
            raw_elements.extend(data.get("elements") or [])

        if not raw_elements and region_err:
            errors.append(f"osm_{region}:{region_err}")
            continue

        # Sort deterministically by (type, id) and slice using offset for repeatable pagination.
        dedup_elements: dict[str, dict] = {}
        for el in raw_elements:
            if not isinstance(el, dict) or el.get("id") is None:
                continue
            key = f"{el.get('type', 'node')}/{el.get('id')}"
            dedup_elements[key] = el

        ordered_keys = sorted(dedup_elements.keys())
        start = max(0, int(next_offsets.get(region, 0)))
        if start >= len(ordered_keys):
            start = 0
        page_keys = ordered_keys[start : start + per_region_limit]
        next_offsets[region] = start + len(page_keys) if (start + len(page_keys)) < len(ordered_keys) else 0

        for key in page_keys:
            if key in seen_ids:
                continue
            seen_ids.add(key)
            el = dedup_elements[key]
            cand, reject_reason = _osm_element_to_candidate(el, region, retrieved_at)
            if cand:
                candidates.append(cand)
            else:
                rejected.append({
                    "source_provider": SOURCE_PROVIDER_OSM,
                    "source_url": f"https://www.openstreetmap.org/{key}",
                    "property_name": (el.get("tags") or {}).get("name") if isinstance(el, dict) else None,
                    "reason": reject_reason or "rejected",
                })
    return candidates, rejected, errors, next_offsets


# --------------------------------------------------------------------------- 2. Wikidata SPARQL adapter


def build_wikidata_sparql_query(*, limit: int = 120, offset: int = 0) -> str:
    cap = max(10, min(300, int(limit)))
    off = max(0, int(offset))
    # Fast direct P31 query (no unbounded P279* traversal) with deterministic ORDER BY + OFFSET.
    # Classes: hotel (Q27686), boutique hotel/resort (Q875157, Q11748850), hostel (Q654772),
    # guest house (Q22675015), motel (Q211690), inn (Q36794), house (Q3947 - filtered strictly).
    return (
        "SELECT DISTINCT ?item ?itemLabel ?coord ?website ?image ?phone ?street ?adminLabel ?classLabel WHERE {\n"
        "  VALUES ?class { wd:Q27686 wd:Q875157 wd:Q11748850 wd:Q36794 wd:Q654772 wd:Q22675015 wd:Q211690 wd:Q3947 }\n"
        "  ?item wdt:P17 wd:Q114 ;\n"
        "        wdt:P31 ?class ;\n"
        "        wdt:P625 ?coord .\n"
        "  OPTIONAL { ?item wdt:P856 ?website . }\n"
        "  OPTIONAL { ?item wdt:P18 ?image . }\n"
        "  OPTIONAL { ?item wdt:P1329 ?phone . }\n"
        "  OPTIONAL { ?item wdt:P6375 ?street . }\n"
        "  OPTIONAL { ?item wdt:P131 ?admin . }\n"
        '  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }\n'
        f"}} ORDER BY ?item LIMIT {cap} OFFSET {off}\n"
    )


def discover_wikidata_properties(
    *,
    client: PoliteHttpClient,
    limit: int = 120,
    offset: int = 0,
    retrieved_at: str,
) -> tuple[list[dict], list[dict], list[str], int]:
    """
    Query Wikidata Query Service (CC0) for Kenyan accommodation entities with coordinates
    using deterministic OFFSET/LIMIT pagination.
    Returns (candidates, rejected, errors, next_offset).
    """
    sparql = build_wikidata_sparql_query(limit=limit, offset=offset)
    url = f"{WIKIDATA_SPARQL_URL}?{urllib.parse.urlencode({'query': sparql, 'format': 'json'})}"
    data, err = client.request_json(url, headers={"Accept": "application/sparql-results+json"})
    if err or not isinstance(data, dict):
        return [], [], [f"wikidata:{err or 'empty_response'}"], offset

    rows = (data.get("results") or {}).get("bindings") or []
    candidates: list[dict] = []
    rejected: list[dict] = []
    seen_qids: set[str] = set()

    for row in rows:
        if not isinstance(row, dict):
            continue
        item_uri = ((row.get("item") or {}).get("value") or "").strip()
        qid = item_uri.rsplit("/", 1)[-1] if item_uri else ""
        if not qid or qid in seen_qids:
            continue
        seen_qids.add(qid)

        name = ((row.get("itemLabel") or {}).get("value") or "").strip()
        if not name or re.match(r"^Q\d+$", name):
            rejected.append({
                "source_provider": SOURCE_PROVIDER_WIKIDATA,
                "source_url": item_uri or None,
                "property_name": name or None,
                "reason": "missing_english_label",
            })
            continue

        class_label = ((row.get("classLabel") or {}).get("value") or "").strip().lower()
        if class_label == "house" and not _ACCOM_NAME_RE.search(name):
            rejected.append({
                "source_provider": SOURCE_PROVIDER_WIKIDATA,
                "source_url": item_uri,
                "property_name": name,
                "reason": "generic_house_not_accommodation",
            })
            continue

        if _NON_TOURIST_NAME_RE.search(name):
            rejected.append({
                "source_provider": SOURCE_PROVIDER_WIKIDATA,
                "source_url": item_uri,
                "property_name": name,
                "reason": "nightlife_or_non_tourist_venue",
            })
            continue

        lat, lng = _parse_wkt_point((row.get("coord") or {}).get("value"))
        if not is_in_kenya_bounds(lat, lng):
            rejected.append({
                "source_provider": SOURCE_PROVIDER_WIKIDATA,
                "source_url": item_uri,
                "property_name": name,
                "reason": "invalid_or_out_of_kenya_coordinates",
            })
            continue

        website = _clean_opt_url((row.get("website") or {}).get("value"))
        phone = ((row.get("phone") or {}).get("value") or "").strip() or None
        street = ((row.get("street") or {}).get("value") or "").strip() or None
        admin_label = ((row.get("adminLabel") or {}).get("value") or "").strip() or None
        raw_img = ((row.get("image") or {}).get("value") or "").strip()
        commons_file = urllib.parse.unquote(raw_img.rsplit("/", 1)[-1]) if raw_img else None

        signals = ["wikidata_accommodation_class", f"wikidata:{qid}"]
        if website:
            signals.append("wikidata_official_website")
        if commons_file:
            signals.append("wikidata_commons_image_ref")
        if phone:
            signals.append("wikidata_phone")

        candidates.append({
            "property_name": name,
            "property_type": class_label or "hotel",
            "country": "Kenya",
            "county": normalize_supported_county(admin_label),
            "area": admin_label if admin_label and admin_label.lower() not in {"kenya", "nairobi", "kiambu", "kajiado", "machakos"} else None,
            "physical_address": street,
            "latitude": lat,
            "longitude": lng,
            "official_website": website,
            "phone": phone,
            "source_provider": SOURCE_PROVIDER_WIKIDATA,
            "source_url": item_uri,
            "source_attribution": WIKIDATA_ATTRIBUTION,
            "extraction_method": "wikidata_sparql_cc0",
            "verification_signals": signals,
            "wikidata_qid": qid,
            "commons_file": commons_file,
            "images": [],
            "retrieved_at": retrieved_at,
        })

    next_offset = offset + len(rows) if len(rows) >= limit else 0
    return candidates, rejected, [], next_offset


# --------------------------------------------------------------------------- 3. Wikimedia Commons image discovery, relevance & license verifier


def is_distinctive_property_name(property_name: str) -> bool:
    """Return True if a property name is distinctive enough for Commons file search."""
    tokens = [t for t in _norm_tokens(property_name) if t not in _GENERIC_NAME_STOPWORDS]
    return len(tokens) >= 1 and (len(tokens) >= 2 or len(tokens[0]) >= 6)


def verify_image_relevance(
    file_title: str,
    description: str,
    property_name: str,
    *,
    from_explicit_wikidata_p18: bool = False,
) -> tuple[bool, float, str]:
    """
    Validate that a Wikimedia Commons photograph genuinely depicts the target
    accommodation property (blocking logos, maps, plaques, and unrelated hotels).
    """
    title_low = (file_title or "").lower()
    desc_low = (description or "").lower()
    blob = f"{title_low} {desc_low}"

    for bad in _BAD_IMAGE_TITLE_TOKENS:
        if bad in title_low:
            return False, 0.0, f"non_photo_asset:{bad.strip()}"

    prop_tokens = [t for t in _norm_tokens(property_name) if t not in _GENERIC_NAME_STOPWORDS]
    if from_explicit_wikidata_p18:
        # P18 is curated directly on the property's Wikidata entity item.
        if not prop_tokens:
            return True, 0.85, "wikidata_p18_direct_match"
        hits = sum(1 for t in prop_tokens if t in blob)
        if hits >= 1:
            return True, 1.0, "wikidata_p18_and_name_match"
        return True, 0.85, "wikidata_p18_entity_link"

    if not prop_tokens:
        return False, 0.0, "property_name_too_generic_for_search"

    # For free-text Commons search results, require strong distinctive token match in the file title!
    title_tokens = set(_norm_tokens(file_title))
    hits = [t for t in prop_tokens if t in title_tokens]
    ratio = len(hits) / len(prop_tokens)
    if len(prop_tokens) == 1:
        if len(hits) == 1 and len(hits[0]) >= 6:
            return True, 0.8, f"commons_title_match:{hits[0]}"
        return False, 0.0, "insufficient_title_match"
    if ratio >= 0.75 or (len(hits) >= 2 and ratio >= 0.5):
        return True, round(min(1.0, ratio), 2), f"commons_title_tokens:{','.join(hits)}"
    return False, round(ratio, 2), "title_does_not_match_property"


def _evaluate_commons_page(
    page: dict[str, Any],
    cand: dict[str, Any],
    *,
    from_p18: bool,
    seen_sha1s: set[str],
) -> tuple[Optional[dict], str]:
    """
    Evaluate a single Wikimedia Commons page/imageinfo dict for license, relevance,
    MIME/resolution quality, and SHA-1 duplicate prevention.
    Returns (image_record_or_None, outcome_bucket) where outcome_bucket is one of:
      'accepted', 'rejected_license', 'rejected_relevance', 'rejected_quality',
      'rejected_duplicate', 'verification_failure'
    """
    title = str(page.get("title") or "")
    imageinfo_list = page.get("imageinfo") or []
    if not imageinfo_list:
        return None, "verification_failure"
    ii = imageinfo_list[0]
    img_url = str(ii.get("url") or "").strip()
    desc_url = str(ii.get("descriptionurl") or "").strip()
    mime = str(ii.get("mime") or "").lower()
    width = ii.get("width")
    height = ii.get("height")
    sha1 = str(ii.get("sha1") or "").strip().lower() or None
    ext = ii.get("extmetadata") or {}

    if not img_url or not validate_public_http_url(img_url, resolve_dns=False)[0]:
        return None, "verification_failure"

    license_short = _strip_html((ext.get("LicenseShortName") or {}).get("value"))
    license_url = str((ext.get("LicenseUrl") or {}).get("value") or "").strip()
    artist = _strip_html((ext.get("Artist") or {}).get("value")) or "Wikimedia Commons contributor"
    img_desc = _strip_html((ext.get("ImageDescription") or {}).get("value"))

    # 1. Quality / MIME / dimension check
    if mime not in ALLOWED_IMAGE_MIMES:
        return {
            "image_url": img_url,
            "source_url": desc_url or img_url,
            "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
            "image_category": "exterior",
            "copyright_owner": artist,
            "photographer": artist,
            "licence_status": LICENCE_RESTRICTED,
            "permission_reference": f"commons_rejected_mime:{mime or 'unknown'}",
            "permitted_usage_scope": "blocked",
            "is_cover": False,
        }, "rejected_quality"

    try:
        w_int = int(width) if width is not None else 0
        h_int = int(height) if height is not None else 0
    except (TypeError, ValueError):
        w_int, h_int = 0, 0
    if w_int and h_int:
        aspect = w_int / max(1, h_int)
        if w_int < MIN_IMAGE_WIDTH_PX or h_int < MIN_IMAGE_HEIGHT_PX or not (MIN_IMAGE_ASPECT_RATIO <= aspect <= MAX_IMAGE_ASPECT_RATIO):
            return {
                "image_url": img_url,
                "source_url": desc_url or img_url,
                "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
                "image_category": "exterior",
                "copyright_owner": artist,
                "photographer": artist,
                "licence_status": LICENCE_RESTRICTED,
                "permission_reference": f"commons_rejected_dimensions:{w_int}x{h_int}",
                "permitted_usage_scope": "blocked",
                "is_cover": False,
            }, "rejected_quality"

    # 2. Image-to-property relevance check
    rel_ok, rel_score, rel_reason = verify_image_relevance(
        title,
        img_desc,
        str(cand.get("property_name") or ""),
        from_explicit_wikidata_p18=from_p18,
    )
    if not rel_ok:
        return {
            "image_url": img_url,
            "source_url": desc_url or img_url,
            "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
            "image_category": "exterior",
            "copyright_owner": artist,
            "photographer": artist,
            "licence_status": LICENCE_RESTRICTED,
            "permission_reference": f"commons_rejected_relevance:{rel_reason}",
            "permitted_usage_scope": "blocked",
            "is_cover": False,
        }, "rejected_relevance"

    # 3. Commercial + derivative license check
    if not is_commercial_commons_license(license_short):
        return {
            "image_url": img_url,
            "source_url": desc_url or img_url,
            "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
            "image_category": "exterior",
            "copyright_owner": artist,
            "photographer": artist,
            "licence_status": LICENCE_RESTRICTED,
            "permission_reference": f"wikimedia_commons_rejected:{license_short or 'unknown'}",
            "permitted_usage_scope": "blocked",
            "is_cover": False,
        }, "rejected_license"

    # 4. Duplicate photo check (SHA-1)
    if sha1 and sha1 in seen_sha1s:
        return None, "rejected_duplicate"
    if sha1:
        seen_sha1s.add(sha1)

    attribution = (
        f"Photo by {artist}, via Wikimedia Commons ({license_short}"
        + (f", {license_url}" if license_url else "")
        + ")"
    )
    return {
        "image_url": img_url,
        "original_image_url": img_url,
        "source_url": desc_url or img_url,
        "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
        "image_category": "exterior",
        "copyright_owner": artist,
        "photographer": artist,
        "licence_name": license_short,
        "licence_url": license_url or None,
        "licence_status": LICENCE_LICENSED,
        "permission_reference": f"wikimedia_commons:{license_short}",
        "permitted_usage_scope": "radaa_display_and_rehost",
        "attribution_requirement": attribution,
        "width": w_int or None,
        "height": h_int or None,
        "mime": mime,
        "content_hash": sha1,
        "relevance_score": rel_score,
        "relevance_reason": rel_reason,
        "is_cover": True,
    }, "accepted"


def resolve_commons_images(
    candidates: list[dict],
    *,
    client: PoliteHttpClient,
    batch_size: int = 20,
    seen_sha1s: Optional[set[str]] = None,
) -> tuple[dict[str, int], list[str]]:
    """
    Batch-query Wikimedia Commons API for every candidate carrying `commons_file`.
    Strictly validates license, relevance, quality, and SHA-1 uniqueness.
    Returns (stats_dict, errors).
    """
    stats = {
        "discovered": 0,
        "accepted": 0,
        "rejected_license": 0,
        "rejected_relevance": 0,
        "rejected_quality": 0,
        "rejected_duplicate": 0,
        "verification_failures": 0,
    }
    sha1_pool = seen_sha1s if seen_sha1s is not None else set()
    files_to_candidates: dict[str, list[dict]] = {}
    for cand in candidates:
        fname = (cand.get("commons_file") or "").strip()
        if not fname:
            continue
        title = fname if fname.lower().startswith("file:") else f"File:{fname}"
        title = title.replace("_", " ")
        files_to_candidates.setdefault(title, []).append(cand)
        stats["discovered"] += 1

    if not files_to_candidates:
        return stats, []

    titles = sorted(files_to_candidates.keys())
    errors: list[str] = []

    for i in range(0, len(titles), batch_size):
        chunk = titles[i : i + batch_size]
        params = {
            "action": "query",
            "prop": "imageinfo",
            "iiprop": "extmetadata|url|size|mime|sha1",
            "titles": "|".join(chunk),
            "format": "json",
        }
        url = f"{WIKIMEDIA_COMMONS_API_URL}?{urllib.parse.urlencode(params)}"
        data, err = client.request_json(url)
        if err or not isinstance(data, dict):
            errors.append(f"wikimedia_commons:{err or 'empty_response'}")
            stats["verification_failures"] += len(chunk)
            continue

        norm_map: dict[str, str] = {}
        query_block = data.get("query") or {}
        for item in query_block.get("normalized") or []:
            norm_map[item.get("to", "")] = item.get("from", "")
        for item in query_block.get("redirects") or []:
            src = norm_map.get(item.get("from", ""), item.get("from", ""))
            norm_map[item.get("to", "")] = src

        pages = query_block.get("pages") or {}
        for page in pages.values():
            page_title = str(page.get("title") or "")
            original_title = norm_map.get(page_title, page_title)
            matched_cands = files_to_candidates.get(original_title) or files_to_candidates.get(page_title) or []
            if not matched_cands:
                continue
            for c in matched_cands:
                from_p18 = bool(c.get("source_provider") == SOURCE_PROVIDER_WIKIDATA or c.get("wikidata_qid"))
                img_rec, outcome = _evaluate_commons_page(page, c, from_p18=from_p18, seen_sha1s=sha1_pool)
                stats[outcome] = stats.get(outcome, 0) + 1
                if img_rec is not None:
                    c.setdefault("images", []).append(img_rec)

    return stats, errors


def discover_commons_images_for_candidates(
    candidates: list[dict],
    *,
    client: PoliteHttpClient,
    max_searches: int = 20,
    seen_sha1s: Optional[set[str]] = None,
) -> tuple[dict[str, int], list[str]]:
    """
    Search Wikimedia Commons (namespace 6: File:) for property-specific photos
    for verified/credible Kenyan accommodation candidates that currently lack any
    licensed image. Bounded by `max_searches` to keep API calls polite and fast.
    """
    stats = {
        "discovered": 0,
        "accepted": 0,
        "rejected_license": 0,
        "rejected_relevance": 0,
        "rejected_quality": 0,
        "rejected_duplicate": 0,
        "verification_failures": 0,
        "searches_performed": 0,
    }
    errors: list[str] = []
    sha1_pool = seen_sha1s if seen_sha1s is not None else set()
    if max_searches <= 0:
        return stats, errors

    searched = 0
    for cand in candidates:
        if searched >= max_searches:
            break
        existing_licensed = [
            img for img in (cand.get("images") or [])
            if isinstance(img, dict) and img.get("licence_status") == LICENCE_LICENSED
        ]
        if existing_licensed:
            continue
        name = str(cand.get("property_name") or "").strip()
        if not name or not is_distinctive_property_name(name):
            continue

        # Prefer properties with websites/wikidata/strong accommodation cues first.
        searched += 1
        stats["searches_performed"] += 1
        params = {
            "action": "query",
            "generator": "search",
            "gsrnamespace": "6",
            "gsrsearch": f'"{name}" Kenya',
            "gsrlimit": "3",
            "prop": "imageinfo",
            "iiprop": "extmetadata|url|size|mime|sha1",
            "format": "json",
        }
        url = f"{WIKIMEDIA_COMMONS_API_URL}?{urllib.parse.urlencode(params)}"
        data, err = client.request_json(url)
        if err or not isinstance(data, dict):
            errors.append(f"wikimedia_search({name}):{err or 'empty_response'}")
            stats["verification_failures"] += 1
            continue

        pages = ((data.get("query") or {}).get("pages")) or {}
        if not pages:
            continue
        for page in pages.values():
            stats["discovered"] += 1
            img_rec, outcome = _evaluate_commons_page(page, cand, from_p18=False, seen_sha1s=sha1_pool)
            stats[outcome] = stats.get(outcome, 0) + 1
            if img_rec is not None:
                cand.setdefault("images", []).append(img_rec)
                if outcome == "accepted":
                    break  # One high-quality verified photo per search hit is plenty for discovery pass

    return stats, errors


# --------------------------------------------------------------------------- 4. Optional Google Places API (New) — OFF by default


def discover_google_places_stub_guard(
    *,
    permissions: SourcePermissionConfig,
    region: str,
    client: Optional[PoliteHttpClient] = None,
) -> tuple[list[dict], list[str]]:
    """
    Optional Google Places API (New) discovery reference lookup.
    DISABLED by default (`GOOGLE_PLACES_ENABLED=false`).
    """
    if not permissions.can_run_google_places():
        return [], []
    if region not in REGION_BBOXES:
        return [], [f"google_places_unknown_region:{region}"]
    s, w, n, e = REGION_BBOXES[region]
    center_lat, center_lng = (s + n) / 2.0, (w + e) / 2.0
    body = json.dumps({
        "includedTypes": ["lodging", "hotel", "resort_hotel", "bed_and_breakfast", "guest_house"],
        "maxResultCount": 20,
        "locationRestriction": {
            "circle": {
                "center": {"latitude": center_lat, "longitude": center_lng},
                "radius": 15000.0,
            }
        },
    }).encode("utf-8")
    http = client or PoliteHttpClient(permissions)
    data, err = http.request_json(
        GOOGLE_PLACES_NEARBY_URL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Goog-Api-Key": permissions.google_places_api_key,
            "X-Goog-FieldMask": "places.id,places.location",
        },
    )
    if err or not isinstance(data, dict):
        return [], [f"google_places_{region}:{err or 'empty_response'}"]
    refs = []
    for place in data.get("places") or []:
        pid = place.get("id")
        if not pid:
            continue
        refs.append({
            "source_provider": SOURCE_PROVIDER_GOOGLE_PLACES,
            "google_place_id": pid,
            "region_hint": region,
            "storage_policy": "place_id_only_per_google_tos",
        })
    return refs, []
