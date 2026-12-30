#!/usr/bin/env python3
"""
RADAA standalone Timbuktu Kenya accommodation discovery & enrichment seeder.

Integrates with RADAA's existing Spots infrastructure:
  - public.unclaimedspots
  - public.spot_details
  - public.photo_manifest
  - public.feature_switches (dedicated key: timbuktu_accommodation_seeder_enabled)
  - public.accommodation_seed_runs (isolated from general public.seed_runs)

Reads geographic anchors dynamically from seeder/institutions.csv (read-only).
Automated extraction from Timbuktu Travel is DISABLED by default and gated by
explicit permission configuration, robots.txt review, terms review, and
documented authorization.

Default execution mode is --mode dry-run (no database writes, no R2 uploads,
no automated external extraction).

Usage:
  python seeder/timbuktu_accommodation_seed.py --mode dry-run --input candidates.json
  python seeder/timbuktu_accommodation_seed.py --mode enrich --input candidates.json --output-report report.json
  python seeder/timbuktu_accommodation_seed.py --stop
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
import urllib.robotparser
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import urlparse

SEEDER_DIR = Path(__file__).resolve().parent
REPO_ROOT = SEEDER_DIR.parent
if str(SEEDER_DIR) not in sys.path:
    sys.path.insert(0, str(SEEDER_DIR))

from timbuktu_config import (  # noqa: E402
    ALL_KNOWN_SOURCE_PROVIDERS,
    ALLOWED_ACCOMMODATION_CATEGORIES,
    CATEGORY_GETAWAYS_RESORTS,
    CATEGORY_HOTELS_STAYS,
    COMMONS_ATTRIBUTION,
    DEFAULT_DUPLICATE_RADIUS_M,
    DEFAULT_MAX_PHOTOS,
    INSTITUTIONS_CSV_RELATIVE,
    KILL_SWITCH_KEY,
    LICENCE_PENDING,
    OSM_ATTRIBUTION,
    PHOTO_MANIFEST_ALLOWED_COLUMNS,
    SOURCE_PROVIDER_GOOGLE_PLACES,
    SOURCE_PROVIDER_MANUAL,
    SOURCE_PROVIDER_OFFICIAL,
    SOURCE_PROVIDER_OSM,
    SOURCE_PROVIDER_TIMBUKTU,
    SOURCE_PROVIDER_WIKIDATA,
    SPOT_DETAILS_ALLOWED_COLUMNS,
    TIER_INCOMPLETE,
    TIER_REJECTED,
    TIER_UNCERTAIN,
    TIER_VERIFIED,
    TIMBUKTU_ALT_URL,
    TIMBUKTU_PRIMARY_URL,
    UNCLAIMEDSPOTS_ALLOWED_COLUMNS,
    VALID_IMAGE_CATEGORIES,
    VALID_LICENCE_STATUSES,
    VALID_REGIONS,
    VALID_RESERVATION_POLICIES,
    WIKIDATA_ATTRIBUTION,
    RuntimeEnvConfig,
    SourcePermissionConfig,
    is_image_r2_eligible,
    is_timbuktu_url,
    normalize_website_host,
    validate_public_http_url,
)
from accommodation_sources import (  # noqa: E402
    PoliteHttpClient,
    discover_commons_images_for_candidates,
    discover_google_places_stub_guard,
    discover_osm_properties,
    discover_wikidata_properties,
    is_in_kenya_bounds,
    resolve_commons_images,
    resolve_zone_by_coordinates,
    validate_location_against_boundaries,
)

# --------------------------------------------------------------------------- errors


class SeederError(RuntimeError):
    """Base error for the accommodation seeder."""


class PermissionGateError(SeederError):
    """Raised when automated extraction is attempted while permission gates are closed."""


class SourceAccessStopped(SeederError):
    """Raised immediately on HTTP 403, 429, robots.txt disallow, or explicit denial."""

    def __init__(self, message: str, *, status_code: Optional[int] = None, url: str = ""):
        super().__init__(message)
        self.status_code = status_code
        self.url = url


# --------------------------------------------------------------------------- time & math helpers


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def normalize_text(value: Optional[str]) -> str:
    if not value:
        return ""
    cleaned = re.sub(r"[^a-z0-9\s]", " ", value.lower())
    return re.sub(r"\s+", " ", cleaned).strip()


def _clean_str(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def _clean_float(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        parsed = float(value)
        return parsed if math.isfinite(parsed) else None
    except (TypeError, ValueError):
        return None


def _clean_int(value: Any) -> Optional[int]:
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _clean_bool(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    if value is None or value == "":
        return None
    if isinstance(value, str):
        low = value.strip().lower()
        if low in {"true", "yes", "1"}:
            return True
        if low in {"false", "no", "0"}:
            return False
    return None


def _clean_str_list(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    if isinstance(value, list):
        out: list[str] = []
        seen: set[str] = set()
        for item in value:
            text = _clean_str(item)
            if not text:
                continue
            key = text.lower()
            if key not in seen:
                seen.add(key)
                out.append(text)
        return out
    return []


# --------------------------------------------------------------------------- location source (seeder/institutions.csv)


@dataclass(frozen=True)
class LocationAnchor:
    name: str
    area: str
    county: str
    kind: str
    region: str
    radius_m: int
    institution_type: str = ""

    @property
    def dedup_key(self) -> tuple[str, str, str, str]:
        return (
            normalize_text(self.name),
            normalize_text(self.area),
            normalize_text(self.county),
            self.region,
        )


def default_institutions_csv_path() -> Path:
    return REPO_ROOT / INSTITUTIONS_CSV_RELATIVE


def load_location_anchors(
    csv_path: Optional[Path | str] = None,
    *,
    region_filter: Optional[str] = None,
    zones_only: bool = False,
) -> list[LocationAnchor]:
    """
    Dynamically load geographic anchors from seeder/institutions.csv.
    Preserves exact region identifiers, avoids duplicate anchors, and
    never invents new neighbourhoods or modifies the CSV.
    """
    if region_filter and region_filter not in VALID_REGIONS:
        raise ValueError(f"Unknown region '{region_filter}'. Expected one of: {sorted(VALID_REGIONS)}")

    path = Path(csv_path) if csv_path else default_institutions_csv_path()
    if not path.is_file():
        raise FileNotFoundError(f"Mandatory location source not found: {path}")

    anchors: list[LocationAnchor] = []
    seen_keys: set[tuple[str, str, str, str]] = set()
    with path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        required_cols = {"institution", "area", "county", "type", "radius_m", "kind", "region"}
        if not reader.fieldnames or not required_cols.issubset(set(reader.fieldnames)):
            raise ValueError(f"institutions.csv missing required columns: {required_cols}")
        for row in reader:
            name = (row.get("institution") or "").strip()
            area = (row.get("area") or "").strip()
            county = (row.get("county") or "").strip()
            kind = (row.get("kind") or "institution").strip().lower()
            region = (row.get("region") or "").strip()
            inst_type = (row.get("type") or "").strip()
            if not name:
                continue
            if region not in VALID_REGIONS:
                raise ValueError(f"Invalid region '{region}' for row '{name}' in {path}")
            if region_filter and region != region_filter:
                continue
            if zones_only and kind != "zone":
                continue
            radius_raw = row.get("radius_m") or "1500"
            try:
                radius_m = int(float(radius_raw))
            except ValueError:
                radius_m = 1500

            anchor = LocationAnchor(
                name=name,
                area=area,
                county=county,
                kind=kind,
                region=region,
                radius_m=radius_m,
                institution_type=inst_type,
            )
            if anchor.dedup_key in seen_keys:
                continue
            seen_keys.add(anchor.dedup_key)
            anchors.append(anchor)

    return anchors


def _token_boundary_match(needle: str, haystack: str) -> bool:
    if not needle or not haystack:
        return False
    return re.search(rf"(?<![a-z0-9]){re.escape(needle)}(?![a-z0-9])", haystack) is not None


def _is_kenya(candidate: dict) -> bool:
    country = _clean_str(candidate.get("country"))
    if not country:
        return True  # Kenya-targeted directory default when omitted, validated further by region/county match
    norm_country = normalize_text(country)
    return norm_country in {"kenya", "ke", "republic of kenya"}


def resolve_location(candidate: dict, anchors: list[LocationAnchor]) -> dict:
    """
    Resolve a property record to an existing RADAA geographic anchor from
    seeder/institutions.csv.

    Matching precedence (most precise first; avoids broad county fallback when
    a more precise zone/area/town match exists):
      1. Exact match on zone name (kind=zone)
      2. Exact match on existing area name
      3. Boundary match of zone name inside address/area/town/name
      4. Boundary match of existing area name inside address/area/town
      5. County fallback ONLY when no more precise match is available AND
         county uniquely identifies a region in the anchors list.
    """
    if not _is_kenya(candidate):
        return {
            "resolved": False,
            "reason": "non_kenya_country",
            "region": None,
            "area": None,
            "county": _clean_str(candidate.get("county")),
            "anchor_name": None,
            "anchor_kind": None,
            "match_precision": "none",
        }

    raw_area = normalize_text(candidate.get("area") or candidate.get("neighbourhood") or candidate.get("neighborhood"))
    raw_town = normalize_text(candidate.get("town") or candidate.get("city"))
    raw_address = normalize_text(candidate.get("physical_address") or candidate.get("address"))
    raw_county = normalize_text(candidate.get("county"))

    specific_fields = [f for f in (raw_area, raw_town, raw_address) if f]
    specific_blob = " | ".join(specific_fields)

    zones = [a for a in anchors if a.kind == "zone"]
    zones_by_len = sorted(zones, key=lambda a: len(normalize_text(a.name)), reverse=True)
    anchors_with_area = [a for a in anchors if normalize_text(a.area)]
    area_by_len = sorted(anchors_with_area, key=lambda a: len(normalize_text(a.area)), reverse=True)

    # 1. Exact zone name match against area/town
    for anchor in zones_by_len:
        zn = normalize_text(anchor.name)
        if not zn:
            continue
        if raw_area == zn or raw_town == zn:
            return {
                "resolved": True,
                "reason": "exact_zone_match",
                "region": anchor.region,
                "area": anchor.area or anchor.name,
                "county": anchor.county,
                "anchor_name": anchor.name,
                "anchor_kind": anchor.kind,
                "match_precision": "zone_exact",
            }

    # 2. Exact existing area match against area/town
    for anchor in area_by_len:
        an = normalize_text(anchor.area)
        if raw_area == an or raw_town == an:
            return {
                "resolved": True,
                "reason": "exact_area_match",
                "region": anchor.region,
                "area": anchor.area,
                "county": anchor.county,
                "anchor_name": anchor.name,
                "anchor_kind": anchor.kind,
                "match_precision": "area_exact",
            }

    # 3. Zone name boundary match inside area/town/address
    if specific_blob:
        for anchor in zones_by_len:
            zn = normalize_text(anchor.name)
            if len(zn) >= 4 and _token_boundary_match(zn, specific_blob):
                return {
                    "resolved": True,
                    "reason": "zone_text_match",
                    "region": anchor.region,
                    "area": anchor.area or anchor.name,
                    "county": anchor.county,
                    "anchor_name": anchor.name,
                    "anchor_kind": anchor.kind,
                    "match_precision": "zone_text",
                }

    # 4. Existing area boundary match inside area/town/address
    if specific_blob:
        for anchor in area_by_len:
            an = normalize_text(anchor.area)
            if len(an) >= 4 and _token_boundary_match(an, specific_blob):
                return {
                    "resolved": True,
                    "reason": "area_text_match",
                    "region": anchor.region,
                    "area": anchor.area,
                    "county": anchor.county,
                    "anchor_name": anchor.name,
                    "anchor_kind": anchor.kind,
                    "match_precision": "area_text",
                }

    # 5. County fallback ONLY when no precise area/town match exists and county maps cleanly
    if raw_county:
        county_matches = [a for a in anchors if normalize_text(a.county) == raw_county]
        distinct_regions = sorted({a.region for a in county_matches})
        if len(distinct_regions) == 1:
            picked = next((a for a in county_matches if a.kind == "zone"), county_matches[0])
            return {
                "resolved": True,
                "reason": "county_fallback_unique_region",
                "region": distinct_regions[0],
                "area": picked.area or picked.county,
                "county": picked.county,
                "anchor_name": picked.name,
                "anchor_kind": picked.kind,
                "match_precision": "county_fallback",
            }
        if len(distinct_regions) > 1:
            return {
                "resolved": False,
                "reason": "ambiguous_county_requires_precise_area",
                "region": None,
                "area": None,
                "county": county_matches[0].county,
                "anchor_name": None,
                "anchor_kind": None,
                "match_precision": "ambiguous_county",
            }

    return {
        "resolved": False,
        "reason": "no_matching_existing_anchor",
        "region": None,
        "area": None,
        "county": _clean_str(candidate.get("county")),
        "anchor_name": None,
        "anchor_kind": None,
        "match_precision": "none",
    }


# --------------------------------------------------------------------------- categorization

_RESORT_KEYWORDS = (
    "resort",
    "safari lodge",
    "safari camp",
    "tented camp",
    "luxury camp",
    "eco lodge",
    "ecolodge",
    "lodge",
    "camp",
    "conservancy",
    "ranch",
    "getaway",
    "retreat",
    "bush camp",
    "game lodge",
    "wilderness",
    "beach resort",
    "glamping",
    "farmstay",
    "farm stay",
    "private reserve",
)

_HOTEL_KEYWORDS = (
    "hotel",
    "boutique hotel",
    "city hotel",
    "business hotel",
    "aparthotel",
    "serviced apartment",
    "apartment hotel",
    "inn",
    "motel",
    "guesthouse",
    "guest house",
    "bed and breakfast",
    "b&b",
    "bnb",
    "villa",
    "cottage",
    "homestay",
    "home stay",
    "hostel",
    "manor",
    "townhouse",
    "residence",
    "suite",
    "suites",
    "house",
    "bungalow",
    "stay",
    "accommodation",
)

_NON_ACCOMMODATION_TYPES = frozenset({
    "restaurant",
    "cafe",
    "coffee shop",
    "bar",
    "nightclub",
    "club",
    "tour operator",
    "travel agency",
    "airline",
    "museum",
    "national park",
    "shopping mall",
})

_EXPERIENCE_RESORT_SIGNALS = frozenset({
    "safari",
    "game drives",
    "game drive",
    "bush walks",
    "nature walks",
    "conservancy",
    "horse riding",
})


def categorize_accommodation(candidate: dict) -> Optional[tuple[str, list[str]]]:
    """
    Map an accommodation candidate strictly to RADAA's existing category labels:
      - "Hotels & Stays"
      - "Getaways & Resorts"
    Returns (primary_category, extra_categories) or None if the record is
    non-Kenyan or not an accommodation property.
    """
    if not _is_kenya(candidate):
        return None

    prop_type = normalize_text(candidate.get("property_type"))
    if prop_type in _NON_ACCOMMODATION_TYPES:
        return None

    name_norm = normalize_text(candidate.get("property_name") or candidate.get("name"))
    style_norm = normalize_text(candidate.get("accommodation_style"))
    desc_norm = normalize_text(candidate.get("description"))
    primary_blob = " ".join(p for p in (prop_type, style_norm, name_norm) if p)
    full_blob = " ".join(p for p in (primary_blob, desc_norm) if p)

    experiences = {normalize_text(x) for x in _clean_str_list(candidate.get("experiences") or [])}
    if isinstance(candidate.get("experiences"), dict):
        for k, v in candidate["experiences"].items():
            if v:
                experiences.add(normalize_text(k))

    is_resort = any(_token_boundary_match(kw, primary_blob) for kw in _RESORT_KEYWORDS)
    is_hotel = any(_token_boundary_match(kw, primary_blob) for kw in _HOTEL_KEYWORDS)
    has_resort_exp = bool(experiences & _EXPERIENCE_RESORT_SIGNALS)

    # Check description only if primary fields were ambiguous
    if not is_resort and not is_hotel:
        is_resort = any(_token_boundary_match(kw, full_blob) for kw in _RESORT_KEYWORDS)
        is_hotel = any(_token_boundary_match(kw, full_blob) for kw in _HOTEL_KEYWORDS)

    if not is_resort and not is_hotel and not has_resort_exp:
        return None

    if is_resort or (has_resort_exp and not is_hotel):
        primary = CATEGORY_GETAWAYS_RESORTS
        extras: list[str] = []
        if is_hotel or "boutique" in primary_blob or "lodge" in primary_blob or "villa" in primary_blob:
            extras.append(CATEGORY_HOTELS_STAYS)
    else:
        primary = CATEGORY_HOTELS_STAYS
        extras = []
        if has_resort_exp or any(_token_boundary_match(kw, full_blob) for kw in ("getaway", "retreat", "resort", "conservancy", "safari")):
            extras.append(CATEGORY_GETAWAYS_RESORTS)

    # Guarantee strictly allowed existing labels
    if primary not in ALLOWED_ACCOMMODATION_CATEGORIES:
        return None
    extras = [c for c in extras if c in ALLOWED_ACCOMMODATION_CATEGORIES and c != primary]
    return primary, extras


# --------------------------------------------------------------------------- enrichment schema normalization

FACILITY_KEYS = (
    "swimming_pool",
    "spa",
    "gym",
    "restaurant",
    "bar",
    "garden",
    "terrace",
    "parking",
    "wifi",
    "air_conditioning",
    "room_service",
    "laundry",
    "conference_facilities",
)

EXPERIENCE_KEYS = (
    "safari",
    "game_drives",
    "nature_walks",
    "hiking",
    "birdwatching",
    "horse_riding",
    "water_sports",
    "boat_cruises",
    "cultural_experiences",
    "spa_experiences",
    "private_dining",
)

_GENERIC_BOOKING_HOSTS = frozenset({
    "booking.com",
    "expedia.com",
    "tripadvisor.com",
    "airbnb.com",
    "agoda.com",
    "hotels.com",
    "facebook.com",
    "instagram.com",
    "x.com",
    "twitter.com",
    "linkedin.com",
    "timbuktutravel.com",
    "trips.timbuktutravel.com",
})


def _normalize_bool_map(raw: Any, known_keys: tuple[str, ...]) -> tuple[dict[str, Optional[bool]], list[str]]:
    """Return (known_flag_dict, other_list) without inventing missing booleans."""
    flags: dict[str, Optional[bool]] = {k: None for k in known_keys}
    others: list[str] = []
    if isinstance(raw, dict):
        for k, v in raw.items():
            nk = normalize_text(str(k)).replace(" ", "_")
            if nk == "wi_fi":
                nk = "wifi"
            if nk == "other":
                others.extend(_clean_str_list(v))
            elif nk in flags:
                flags[nk] = _clean_bool(v)
            elif _clean_bool(v) is True:
                others.append(str(k).strip())
    elif isinstance(raw, list):
        for item in raw:
            text = _clean_str(item)
            if not text:
                continue
            nk = normalize_text(text).replace(" ", "_")
            if nk == "wi_fi":
                nk = "wifi"
            if nk in flags:
                flags[nk] = True
            else:
                others.append(text)
    dedup_others: list[str] = []
    seen: set[str] = set()
    for o in others:
        ko = o.lower()
        if ko not in seen:
            seen.add(ko)
            dedup_others.append(o)
    return flags, dedup_others


def _compute_confidence(sections: dict[str, Any]) -> float:
    """Estimate factual completeness confidence (0.0–1.0) strictly from populated fields."""
    checks = [
        bool(sections["identity"].get("property_name")),
        bool(sections["identity"].get("official_website")),
        sections["identity"].get("latitude") is not None and sections["identity"].get("longitude") is not None,
        bool(sections["identity"].get("physical_address") or sections["identity"].get("area")),
        bool(sections["identity"].get("phone") or sections["identity"].get("email") or sections["identity"].get("whatsapp")),
        bool(sections["accommodation"].get("room_types") or sections["accommodation"].get("total_room_count") is not None),
        any(v is not None for v in sections["facilities"]["flags"].values()) or bool(sections["facilities"]["other"]),
        any(v is not None for v in sections["experiences"]["flags"].values()) or bool(sections["experiences"]["other"]),
        sections["pricing"].get("starting_price") is not None or bool(sections["pricing"].get("room_rates")),
        bool(sections["booking"].get("reservation_url") or sections["booking"].get("reservation_phone") or sections["booking"].get("reservation_whatsapp")),
    ]
    return round(sum(1 for c in checks if c) / len(checks), 2)


def normalize_enrichment_record(
    raw: dict,
    *,
    location_match: dict,
    primary_category: str,
    extra_categories: list[str],
    permissions: SourcePermissionConfig,
    retrieved_at: Optional[str] = None,
) -> dict:
    """
    Build a complete, strictly factual accommodation enrichment record covering
    Identity, Accommodation, Facilities, Experiences, Pricing, and Booking.
    Missing fields remain None / empty (never fabricated).
    Timbuktu editorial descriptions are stripped unless allow_timbuktu_copy=True.
    """
    ts = retrieved_at or now_iso()
    source_url = _clean_str(raw.get("source_url")) or _clean_str(raw.get("official_website"))
    source_provider = _clean_str(raw.get("source_provider")) or (
        SOURCE_PROVIDER_TIMBUKTU if (source_url and is_timbuktu_url(source_url)) else SOURCE_PROVIDER_MANUAL
    )
    if source_provider not in ALL_KNOWN_SOURCE_PROVIDERS:
        source_provider = SOURCE_PROVIDER_MANUAL

    # Enforce copyright rule: do not store Timbuktu editorial copy without explicit authorization.
    raw_description = _clean_str(raw.get("description"))
    description_source = _clean_str(raw.get("description_source_url")) or source_url
    description_blocked = False
    if raw_description and description_source and is_timbuktu_url(description_source) and not permissions.allow_timbuktu_copy:
        raw_description = None
        description_blocked = True

    identity = {
        "property_name": _clean_str(raw.get("property_name") or raw.get("name")),
        "official_website": _clean_str(raw.get("official_website") or raw.get("website")),
        "official_booking_url": _clean_str(raw.get("official_booking_url") or raw.get("booking_url")),
        "property_type": _clean_str(raw.get("property_type")),
        "accommodation_style": _clean_str(raw.get("accommodation_style")),
        "description": raw_description,
        "highlights": _clean_str_list(raw.get("highlights")),
        "country": _clean_str(raw.get("country")) or "Kenya",
        "county": location_match.get("county") or _clean_str(raw.get("county")),
        "town": _clean_str(raw.get("town") or raw.get("city")),
        "area": location_match.get("area") or _clean_str(raw.get("area") or raw.get("neighbourhood") or raw.get("neighborhood")),
        "region": location_match.get("region"),
        "anchor_name": location_match.get("anchor_name"),
        "match_precision": location_match.get("match_precision"),
        "physical_address": _clean_str(raw.get("physical_address") or raw.get("address")),
        "latitude": _clean_float(raw.get("latitude") if "latitude" in raw else raw.get("lat")),
        "longitude": _clean_float(raw.get("longitude") if "longitude" in raw else raw.get("lng")),
        "phone": _clean_str(raw.get("phone")),
        "whatsapp": _clean_str(raw.get("whatsapp")),
        "email": _clean_str(raw.get("email")),
    }

    acc_raw = raw.get("accommodation") if isinstance(raw.get("accommodation"), dict) else raw
    accommodation = {
        "total_room_count": _clean_int(acc_raw.get("total_room_count")),
        "room_types": _clean_str_list(acc_raw.get("room_types")),
        "room_descriptions": acc_raw.get("room_descriptions") if isinstance(acc_raw.get("room_descriptions"), list) else [],
        "room_amenities": _clean_str_list(acc_raw.get("room_amenities")),
        "private_use_availability": _clean_bool(acc_raw.get("private_use_availability")),
        "check_in_time": _clean_str(acc_raw.get("check_in_time")),
        "check_out_time": _clean_str(acc_raw.get("check_out_time")),
        "family_suitability": _clean_str(acc_raw.get("family_suitability")),
        "pet_policy": _clean_str(acc_raw.get("pet_policy")),
    }

    fac_flags, fac_other = _normalize_bool_map(raw.get("facilities"), FACILITY_KEYS)
    facilities = {"flags": fac_flags, "other": fac_other}

    exp_flags, exp_other = _normalize_bool_map(raw.get("experiences"), EXPERIENCE_KEYS)
    experiences = {"flags": exp_flags, "other": exp_other}

    pr_raw = raw.get("pricing") if isinstance(raw.get("pricing"), dict) else {}
    pricing = {
        "starting_price": _clean_float(pr_raw.get("starting_price")),
        "currency": _clean_str(pr_raw.get("currency")),
        "price_unit": _clean_str(pr_raw.get("price_unit")),
        "room_rates": pr_raw.get("room_rates") if isinstance(pr_raw.get("room_rates"), list) else [],
        "per_person_rates": pr_raw.get("per_person_rates") if isinstance(pr_raw.get("per_person_rates"), list) else [],
        "day_pass_availability": _clean_bool(pr_raw.get("day_pass_availability")),
        "package_prices": pr_raw.get("package_prices") if isinstance(pr_raw.get("package_prices"), list) else [],
        "seasonal_offers": pr_raw.get("seasonal_offers") if isinstance(pr_raw.get("seasonal_offers"), list) else [],
        "pricing_notes": _clean_str(pr_raw.get("pricing_notes")),
        "date_checked": _clean_str(pr_raw.get("date_checked")),
    }

    bk_raw = raw.get("booking") if isinstance(raw.get("booking"), dict) else {}
    booking = {
        "reservation_url": _clean_str(bk_raw.get("reservation_url")) or identity["official_booking_url"],
        "reservation_phone": _clean_str(bk_raw.get("reservation_phone")) or identity["phone"],
        "reservation_whatsapp": _clean_str(bk_raw.get("reservation_whatsapp")) or identity["whatsapp"],
        "reservation_requirements": _clean_str(bk_raw.get("reservation_requirements")),
        "cancellation_policy": _clean_str(bk_raw.get("cancellation_policy")),
        "direct_booking_availability": _clean_bool(bk_raw.get("direct_booking_availability")),
    }

    sections = {
        "identity": identity,
        "accommodation": accommodation,
        "facilities": facilities,
        "experiences": experiences,
        "pricing": pricing,
        "booking": booking,
    }
    confidence = _compute_confidence(sections)

    field_provenance: dict[str, str] = {}
    for k, v in identity.items():
        if v not in (None, "", []):
            field_provenance[f"identity.{k}"] = source_provider
    for k, v in accommodation.items():
        if v not in (None, "", []):
            field_provenance[f"accommodation.{k}"] = source_provider
    for k, v in facilities["flags"].items():
        if v is not None:
            field_provenance[f"facilities.{k}"] = source_provider
    for k, v in experiences["flags"].items():
        if v is not None:
            field_provenance[f"experiences.{k}"] = source_provider
    for k, v in pricing.items():
        if v not in (None, "", []):
            field_provenance[f"pricing.{k}"] = source_provider
    for k, v in booking.items():
        if v not in (None, "", []):
            field_provenance[f"booking.{k}"] = source_provider

    source_attribution = _clean_str(raw.get("source_attribution"))
    verification_signals = _clean_str_list(raw.get("verification_signals"))
    wikidata_qid = _clean_str(raw.get("wikidata_qid"))
    osm_stars = _clean_str(raw.get("osm_stars"))

    provenance = {
        "source_provider": source_provider,
        "source_url": source_url,
        "source_attribution": source_attribution,
        "official_website": identity["official_website"],
        "retrieved_at": ts,
        "description_blocked_for_rights": description_blocked,
        "extraction_method": _clean_str(raw.get("extraction_method")) or "structured_input",
        "verification_signals": verification_signals,
        "wikidata_qid": wikidata_qid,
        "osm_stars": osm_stars,
        "merged_sources": [{
            "source_provider": source_provider,
            "source_url": source_url,
            "source_attribution": source_attribution,
            "retrieved_at": ts,
        }],
        "field_provenance": field_provenance,
        "section_sources": {
            "identity": source_url,
            "accommodation": _clean_str(acc_raw.get("source_url")) or identity["official_website"] or source_url,
            "facilities": identity["official_website"] or source_url,
            "experiences": identity["official_website"] or source_url,
            "pricing": _clean_str(pr_raw.get("source_url")) or identity["official_website"] or source_url,
            "booking": _clean_str(bk_raw.get("source_url")) or booking["reservation_url"] or identity["official_website"] or source_url,
        },
        "confidence": confidence,
    }

    return {
        "primary_category": primary_category,
        "extra_categories": extra_categories,
        "identity": identity,
        "accommodation": accommodation,
        "facilities": facilities,
        "experiences": experiences,
        "pricing": pricing,
        "booking": booking,
        "provenance": provenance,
        "confidence": confidence,
        "images": list(raw.get("images")) if isinstance(raw.get("images"), list) else [],
        "retrieved_at": ts,
    }


def merge_normalized_records(primary: dict, secondary: dict) -> list[str]:
    """
    Merge missing non-null fields from a duplicate same-batch record (`secondary`)
    into `primary` while preserving per-field provenance and source attributions.
    Returns the list of field paths enriched from `secondary`.
    """
    sec_prov = secondary["provenance"]
    pri_prov = primary["provenance"]
    sec_provider = sec_prov.get("source_provider") or SOURCE_PROVIDER_MANUAL
    merged_fields: list[str] = []

    for section_name in ("identity", "accommodation", "pricing", "booking"):
        pri_sec = primary[section_name]
        sec_sec = secondary[section_name]
        for key, val in sec_sec.items():
            if val in (None, "", []):
                continue
            cur = pri_sec.get(key)
            if cur in (None, "", []):
                pri_sec[key] = val
                pri_prov.setdefault("field_provenance", {})[f"{section_name}.{key}"] = sec_provider
                merged_fields.append(f"{section_name}.{key}")
            elif isinstance(cur, list) and isinstance(val, list) and key in {"highlights", "room_types", "room_amenities"}:
                seen_low = {str(x).lower() for x in cur}
                added = False
                for item in val:
                    if str(item).lower() not in seen_low:
                        cur.append(item)
                        seen_low.add(str(item).lower())
                        added = True
                if added:
                    merged_fields.append(f"{section_name}.{key}")

    for map_name in ("facilities", "experiences"):
        pri_flags = primary[map_name]["flags"]
        sec_flags = secondary[map_name]["flags"]
        for key, val in sec_flags.items():
            if pri_flags.get(key) is None and val is not None:
                pri_flags[key] = val
                pri_prov.setdefault("field_provenance", {})[f"{map_name}.{key}"] = sec_provider
                merged_fields.append(f"{map_name}.{key}")
        seen_other = {str(x).lower() for x in primary[map_name]["other"]}
        for item in secondary[map_name]["other"]:
            if str(item).lower() not in seen_other:
                primary[map_name]["other"].append(item)
                seen_other.add(str(item).lower())
                merged_fields.append(f"{map_name}.other")

    # Merge distinct image candidates without duplicating URLs.
    existing_img_urls = {str(img.get("image_url") or "").strip().lower() for img in primary["images"] if isinstance(img, dict)}
    for img in secondary.get("images") or []:
        if not isinstance(img, dict):
            continue
        url_key = str(img.get("image_url") or "").strip().lower()
        if url_key and url_key not in existing_img_urls:
            primary["images"].append(img)
            existing_img_urls.add(url_key)
            merged_fields.append("images")

    # Union categories strictly within ALLOWED_ACCOMMODATION_CATEGORIES.
    for extra in [secondary["primary_category"], *secondary.get("extra_categories", [])]:
        if extra in ALLOWED_ACCOMMODATION_CATEGORIES and extra != primary["primary_category"] and extra not in primary["extra_categories"]:
            primary["extra_categories"].append(extra)
            merged_fields.append("extra_categories")

    # Preserve provenance metadata from both sources.
    pri_sources = pri_prov.setdefault("merged_sources", [])
    existing_src_keys = {(s.get("source_provider"), s.get("source_url")) for s in pri_sources}
    for s in sec_prov.get("merged_sources") or []:
        sk = (s.get("source_provider"), s.get("source_url"))
        if sk not in existing_src_keys:
            pri_sources.append(s)
            existing_src_keys.add(sk)

    pri_sigs = pri_prov.setdefault("verification_signals", [])
    seen_sigs = set(pri_sigs)
    for sig in sec_prov.get("verification_signals") or []:
        if sig not in seen_sigs:
            pri_sigs.append(sig)
            seen_sigs.add(sig)

    if not pri_prov.get("wikidata_qid") and sec_prov.get("wikidata_qid"):
        pri_prov["wikidata_qid"] = sec_prov["wikidata_qid"]
        merged_fields.append("provenance.wikidata_qid")
    if not pri_prov.get("osm_stars") and sec_prov.get("osm_stars"):
        pri_prov["osm_stars"] = sec_prov["osm_stars"]
        merged_fields.append("provenance.osm_stars")

    primary["confidence"] = _compute_confidence({
        "identity": primary["identity"],
        "accommodation": primary["accommodation"],
        "facilities": primary["facilities"],
        "experiences": primary["experiences"],
        "pricing": primary["pricing"],
        "booking": primary["booking"],
    })
    pri_prov["confidence"] = primary["confidence"]
    return merged_fields


# --------------------------------------------------------------------------- deduplication


def _non_generic_host(url: Optional[str]) -> Optional[str]:
    host = normalize_website_host(url)
    if not host:
        return None
    if host in _GENERIC_BOOKING_HOSTS:
        return None
    return host


def detect_duplicate(
    record: dict,
    existing_spots: list[dict],
    *,
    radius_m: float = DEFAULT_DUPLICATE_RADIUS_M,
) -> Optional[dict]:
    """
    Detect whether a normalized accommodation record matches an existing spot in
    public.unclaimedspots (or already seen in this batch).
    Match precedence:
      1. Exact (source_provider, source_url)
      2. Matching official website host (excluding shared booking/social platforms)
      3. Normalized name match + coordinate proximity (<= radius_m), or
         exact normalized name + same area/region when coordinates are absent.
    """
    ident = record["identity"]
    prov = record["provenance"]
    rec_provider = prov.get("source_provider")
    rec_source_url = (prov.get("source_url") or "").strip().lower()
    rec_host = _non_generic_host(ident.get("official_website"))
    rec_name = normalize_text(ident.get("property_name"))
    rec_lat = ident.get("latitude")
    rec_lng = ident.get("longitude")
    rec_area = normalize_text(ident.get("area"))
    rec_region = ident.get("region")

    for spot in existing_spots:
        spot_prov = spot.get("source_provider")
        spot_url = (spot.get("source_url") or "").strip().lower()
        if rec_provider and rec_source_url and spot_prov == rec_provider and spot_url == rec_source_url:
            return {"spot": spot, "reason": "exact_source_url"}

        spot_host = _non_generic_host(spot.get("website"))
        if rec_host and spot_host and rec_host == spot_host:
            return {"spot": spot, "reason": "matching_official_website"}

        spot_name = normalize_text(spot.get("name"))
        if rec_name and spot_name and rec_name == spot_name:
            spot_lat = _clean_float(spot.get("latitude"))
            spot_lng = _clean_float(spot.get("longitude"))
            if rec_lat is not None and rec_lng is not None and spot_lat is not None and spot_lng is not None:
                if haversine_m(rec_lat, rec_lng, spot_lat, spot_lng) <= radius_m:
                    return {"spot": spot, "reason": "name_and_proximity"}
            else:
                spot_area = normalize_text(spot.get("neighborhood") or spot.get("source_area"))
                spot_region = spot.get("source_region")
                if (rec_area and spot_area and rec_area == spot_area) or (rec_region and spot_region and rec_region == spot_region):
                    return {"spot": spot, "reason": "name_and_area"}
    return None


def is_spot_verified(spot: dict) -> bool:
    """Never overwrite verified existing properties."""
    return bool(spot.get("verified") or spot.get("is_claimed") or str(spot.get("status") or "").lower() == "verified")


# --------------------------------------------------------------------------- Timbuktu source adapter (permission-gated)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Stop redirects manually so every destination URL is re-validated before following.
        return None


class TimbuktuSourceAdapter:
    """
    Permission-gated adapter for Timbuktu Travel's Kenya accommodation directory
    and optional official property websites.

    Safety rules:
      - Automated extraction is DISABLED by default.
      - Requires robots.txt review, terms review, and documented authorization.
      - Checks robots.txt before every fetch.
      - Stops immediately on HTTP 403, 429, or explicit denial.
      - Never bypasses CAPTCHA, logins, or anti-bot controls.
      - Never downloads Timbuktu photos or copies Timbuktu editorial descriptions.
      - Supports manually supplied URLs / candidate JSON records entering the same pipeline.
    """

    def __init__(
        self,
        permissions: SourcePermissionConfig,
        *,
        http_fetch: Optional[Callable[[str, dict[str, str], float], tuple[int, str, dict[str, str]]]] = None,
        sleep_fn: Callable[[float], None] = time.sleep,
    ):
        self.permissions = permissions
        self._http_fetch = http_fetch or self._default_http_fetch
        self._sleep = sleep_fn
        self._robots_cache: dict[str, urllib.robotparser.RobotFileParser] = {}
        self.requests_made = 0
        self.last_request_ts = 0.0
        self.stopped_reason: Optional[str] = None

    def _default_http_fetch(self, url: str, headers: dict[str, str], timeout: float) -> tuple[int, str, dict[str, str]]:
        ok, reason = validate_public_http_url(url, resolve_dns=True)
        if not ok:
            raise SourceAccessStopped(f"Blocked unsafe URL ({reason}): {url}", url=url)
        opener = urllib.request.build_opener(_NoRedirectHandler)
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with opener.open(req, timeout=timeout) as resp:
                status = getattr(resp, "status", resp.getcode())
                body = resp.read(2_000_000).decode("utf-8", errors="replace")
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

    def require_automated_permission(self) -> None:
        blockers = self.permissions.automated_extraction_blockers()
        if blockers:
            raise PermissionGateError(
                "Automated extraction from Timbuktu Travel is disabled. Blockers: " + "; ".join(blockers)
            )

    def _rate_limit(self) -> None:
        if self.requests_made >= self.permissions.max_daily_requests:
            self.stopped_reason = f"daily_request_cap_reached:{self.permissions.max_daily_requests}"
            raise SourceAccessStopped(self.stopped_reason)
        if self.last_request_ts > 0 and self.permissions.request_delay_sec > 0:
            elapsed = time.monotonic() - self.last_request_ts
            if elapsed < self.permissions.request_delay_sec:
                self._sleep(self.permissions.request_delay_sec - elapsed)

    def _check_robots(self, url: str) -> None:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        rp = self._robots_cache.get(origin)
        if rp is None:
            robots_url = f"{origin}/robots.txt"
            ok, reason = validate_public_http_url(robots_url, resolve_dns=False)
            if not ok:
                raise SourceAccessStopped(f"Invalid robots.txt URL ({reason})", url=robots_url)
            self._rate_limit()
            self.requests_made += 1
            self.last_request_ts = time.monotonic()
            status, body, _ = self._http_fetch(
                robots_url,
                {"User-Agent": self.permissions.user_agent, "Accept": "text/plain"},
                self.permissions.request_timeout_sec,
            )
            if status in {403, 429}:
                self.stopped_reason = f"robots_fetch_denied_http_{status}"
                raise SourceAccessStopped(f"Stopping on robots.txt HTTP {status} for {origin}", status_code=status, url=robots_url)
            rp = urllib.robotparser.RobotFileParser()
            if status == 200:
                rp.parse(body.splitlines())
            elif status == 404:
                rp.parse([])
            else:
                # Fail closed on unexpected robots status
                self.stopped_reason = f"robots_fetch_unexpected_http_{status}"
                raise SourceAccessStopped(f"Stopping: unexpected robots.txt HTTP {status} for {origin}", status_code=status, url=robots_url)
            self._robots_cache[origin] = rp
        if not rp.can_fetch(self.permissions.user_agent, url):
            self.stopped_reason = f"robots_disallowed:{url}"
            raise SourceAccessStopped(f"Disallowed by robots.txt: {url}", url=url)

    def fetch_page(self, url: str, *, require_timbuktu_gate: bool = True) -> dict:
        if self.stopped_reason:
            raise SourceAccessStopped(f"Adapter stopped: {self.stopped_reason}", url=url)
        ok, reason = validate_public_http_url(url, resolve_dns=False)
        if not ok:
            raise SourceAccessStopped(f"Blocked URL ({reason}): {url}", url=url)
        if is_timbuktu_url(url) and require_timbuktu_gate:
            self.require_automated_permission()
        elif not is_timbuktu_url(url) and not self.permissions.official_site_extraction_enabled:
            raise PermissionGateError("OFFICIAL_SITE_EXTRACTION_ENABLED is false; automated website fetches are disabled.")

        self._check_robots(url)
        self._rate_limit()
        self.requests_made += 1
        self.last_request_ts = time.monotonic()

        status, body, headers = self._http_fetch(
            url,
            {"User-Agent": self.permissions.user_agent, "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"},
            self.permissions.request_timeout_sec,
        )
        if status in {403, 429}:
            self.stopped_reason = f"http_{status}_access_stopped"
            raise SourceAccessStopped(f"Stopping immediately on HTTP {status} for {url}", status_code=status, url=url)
        if status >= 400:
            raise SeederError(f"HTTP {status} fetching {url}")

        # Never bypass CAPTCHA or login walls
        body_lower = body[:20000].lower()
        if any(marker in body_lower for marker in ("cf-challenge", "g-recaptcha", "hcaptcha", "captcha-delivery", "verify you are human")):
            self.stopped_reason = "anti_bot_challenge_detected"
            raise SourceAccessStopped(f"Stopping: anti-bot/CAPTCHA challenge detected at {url}", status_code=status, url=url)

        return {"url": url, "status": status, "html": body, "headers": headers, "retrieved_at": now_iso()}

    def discover_timbuktu_directory(self) -> list[dict]:
        """
        Automated discovery entry point for Timbuktu Kenya directory.
        Always blocked while permission gates are disabled.
        """
        self.require_automated_permission()
        page = self.fetch_page(TIMBUKTU_PRIMARY_URL, require_timbuktu_gate=True)
        # Keep parser conservative: extract only candidate references pointing to Kenya property URLs.
        # Full extraction must be explicitly enabled only after documented authorization.
        _ = page
        return []

    def build_manual_url_candidates(self, urls: list[str], *, default_county: str = "") -> list[dict]:
        """
        Accept manually supplied property URLs (Timbuktu references or official property URLs)
        so they enter the exact same validation and reporting pipeline.
        Never infers a property name or geographic location from the URL slug.
        """
        candidates: list[dict] = []
        for raw_url in urls:
            cleaned = (raw_url or "").strip()
            if not cleaned:
                continue
            ok, reason = validate_public_http_url(cleaned, resolve_dns=False)
            if not ok:
                raise ValueError(f"Invalid manual URL '{cleaned}': {reason}")
            timbuktu_ref = is_timbuktu_url(cleaned)
            candidates.append({
                "property_name": None,
                "country": "Kenya",
                "county": default_county or None,
                "source_provider": SOURCE_PROVIDER_TIMBUKTU if timbuktu_ref else SOURCE_PROVIDER_MANUAL,
                "source_url": cleaned,
                "official_website": None if timbuktu_ref else cleaned,
                "extraction_method": "manual_url_reference",
                "manual_url_only": True,
                "images": [],
            })
        return candidates

    def reference_urls(self) -> dict[str, str]:
        return {"primary": TIMBUKTU_PRIMARY_URL, "additional": TIMBUKTU_ALT_URL}


# --------------------------------------------------------------------------- image rights & R2 pipeline


def normalize_image_record(raw: dict, *, property_id: str, display_order: int = 0) -> dict:
    category = normalize_text(raw.get("image_category") or "general").replace(" ", "_") or "general"
    if category not in VALID_IMAGE_CATEGORIES:
        category = "general"
    licence_status = str(raw.get("licence_status") or LICENCE_PENDING).strip().lower()
    if licence_status not in VALID_LICENCE_STATUSES:
        licence_status = LICENCE_PENDING
    raw_source_url = _clean_str(raw.get("source_page_url") or raw.get("source_url"))
    raw_img_url = _clean_str(raw.get("image_url") or raw.get("url")) or ""
    raw_orig_url = _clean_str(raw.get("original_image_url") or raw_img_url)
    return {
        "image_url": raw_img_url,
        "original_image_url": raw_orig_url,
        "property_id": property_id,
        "original_property_id": _clean_str(raw.get("original_property_id")),
        "image_category": category,
        "source_url": raw_source_url,
        "source_page_url": raw_source_url,
        "source_name": _clean_str(raw.get("source_name")),
        "source_provider": _clean_str(raw.get("source_provider")),
        "copyright_owner": _clean_str(raw.get("copyright_owner")),
        "photographer": _clean_str(raw.get("photographer")),
        "creator": _clean_str(raw.get("creator") or raw.get("photographer")),
        "ownership_category": _clean_str(raw.get("ownership_category")),
        "licence_name": _clean_str(raw.get("licence_name")),
        "licence_url": _clean_str(raw.get("licence_url")),
        "licence_status": licence_status,
        "permission_status": _clean_str(raw.get("permission_status")),
        "permission_reference": _clean_str(raw.get("permission_reference")),
        "permitted_usage_scope": _clean_str(raw.get("permitted_usage_scope")),
        "attribution_requirement": _clean_str(raw.get("attribution_requirement")),
        "licence_expiry": _clean_str(raw.get("licence_expiry")),
        "content_hash": _clean_str(raw.get("content_hash")),
        "width": _clean_int(raw.get("width")),
        "height": _clean_int(raw.get("height")),
        "mime": _clean_str(raw.get("mime")),
        "relevance_score": _clean_float(raw.get("relevance_score")),
        "relevance_reason": _clean_str(raw.get("relevance_reason")),
        "is_cover": bool(raw.get("is_cover", False)),
        "display_order": _clean_int(raw.get("display_order")) if raw.get("display_order") is not None else display_order,
    }


def evaluate_property_images(
    raw_images: list[dict],
    *,
    property_id: str,
    permissions: SourcePermissionConfig,
    max_photos: int = DEFAULT_MAX_PHOTOS,
    today: Optional[date] = None,
) -> tuple[list[dict], list[dict]]:
    """
    Validate image metadata and rights strictly.
    Returns (accepted_for_r2, blocked_with_reasons).
    Unlicensed, pending, restricted, expired, or Timbuktu images NEVER enter R2.
    """
    accepted: list[dict] = []
    blocked: list[dict] = []
    for idx, raw in enumerate(raw_images):
        if not isinstance(raw, dict):
            blocked.append({"image_url": None, "reason": "invalid_image_record"})
            continue
        meta = normalize_image_record(raw, property_id=property_id, display_order=idx)
        eligible, reason = is_image_r2_eligible(meta, permissions=permissions, today=today)
        if not eligible:
            blocked.append({**meta, "reason": reason})
            continue
        if len(accepted) >= max_photos:
            blocked.append({**meta, "reason": "max_photos_per_property_reached"})
            continue
        accepted.append(meta)

    # Ensure deterministic cover flag only on accepted licensed images
    if accepted and not any(img["is_cover"] for img in accepted):
        accepted[0]["is_cover"] = True
    return accepted, blocked


def build_photo_manifest_row(
    *,
    spot_id: str,
    key: str,
    property_name: str,
    address: Optional[str],
    latitude: Optional[float],
    longitude: Optional[float],
    gallery_pos: int,
    size_bytes: int,
    content_hash: Optional[str],
    image_meta: dict,
) -> dict:
    return {
        "path": key,
        "spot_id": spot_id,
        "name": property_name,
        "address": address,
        "latitude": latitude,
        "longitude": longitude,
        "gallery_pos": gallery_pos,
        "is_thumbnail": bool(image_meta.get("is_cover") or gallery_pos == 0),
        "size_bytes": size_bytes,
        "status": "keep",
        "content_hash": content_hash,
        "image_category": image_meta.get("image_category"),
        "source_url": image_meta.get("source_url"),
        "source_name": image_meta.get("source_name"),
        "copyright_owner": image_meta.get("copyright_owner"),
        "photographer": image_meta.get("photographer"),
        "licence_status": image_meta.get("licence_status"),
        "permission_reference": image_meta.get("permission_reference"),
        "permitted_usage_scope": image_meta.get("permitted_usage_scope"),
        "attribution_requirement": image_meta.get("attribution_requirement"),
        "licence_expiry": image_meta.get("licence_expiry"),
        "is_cover": bool(image_meta.get("is_cover")),
        "display_order": int(image_meta.get("display_order") or gallery_pos),
    }


def upload_licensed_images_to_r2(
    accepted_images: list[dict],
    *,
    spot_id: str,
    property_name: str,
    address: Optional[str],
    latitude: Optional[float],
    longitude: Optional[float],
    env: RuntimeEnvConfig,
    s3_client: Any,
    dry_run: bool = True,
    fetch_bytes: Optional[Callable[[str], Optional[bytes]]] = None,
    process_fn: Optional[Callable[[bytes], tuple[Optional[bytes], Optional[str], Optional[str]]]] = None,
) -> tuple[list[str], list[dict], list[dict]]:
    """
    Copy ONLY licensed, non-expired, permitted images to Cloudflare R2 using
    RADAA's existing `spots/{spot_id}/{index}.webp` convention.
    In dry-run mode this strictly performs zero uploads and zero network downloads.
    """
    if dry_run:
        return [], [], [{"image_url": img["image_url"], "reason": "dry_run_no_r2_upload"} for img in accepted_images]

    if not fetch_bytes:
        import requests

        def _default_fetch(url: str) -> Optional[bytes]:
            ok, _ = validate_public_http_url(url, resolve_dns=True)
            if not ok:
                return None
            resp = requests.get(url, timeout=env.permissions.request_timeout_sec, headers={"User-Agent": env.permissions.user_agent})
            if resp.status_code != 200:
                return None
            return resp.content

        fetch_bytes = _default_fetch

    if not process_fn:
        import seed as general_seed

        process_fn = general_seed.process_image

    urls: list[str] = []
    manifest_rows: list[dict] = []
    skipped: list[dict] = []
    seen_hashes: set[str] = set()

    for idx, img in enumerate(accepted_images):
        eligible, reason = is_image_r2_eligible(img, permissions=env.permissions)
        if not eligible:
            skipped.append({"image_url": img.get("image_url"), "reason": reason})
            continue
        raw = fetch_bytes(img["image_url"])
        if not raw:
            skipped.append({"image_url": img["image_url"], "reason": "download_failed"})
            continue
        webp_bytes, reject_reason, digest = process_fn(raw)
        if webp_bytes is None:
            skipped.append({"image_url": img["image_url"], "reason": f"image_rejected:{reject_reason}"})
            continue
        if digest and digest in seen_hashes:
            skipped.append({"image_url": img["image_url"], "reason": "duplicate_image_hash"})
            continue
        if digest:
            seen_hashes.add(digest)
        pos = len(urls)
        key = f"spots/{spot_id}/{pos + 1}.webp"
        s3_client.put_object(
            Bucket=env.r2_bucket,
            Key=key,
            Body=webp_bytes,
            ContentType="image/webp",
            CacheControl="public, max-age=31536000, immutable",
        )
        urls.append(f"{env.r2_public_base}/{key}")
        manifest_rows.append(build_photo_manifest_row(
            spot_id=spot_id,
            key=key,
            property_name=property_name,
            address=address,
            latitude=latitude,
            longitude=longitude,
            gallery_pos=pos,
            size_bytes=len(webp_bytes),
            content_hash=digest,
            image_meta=img,
        ))
    return urls, manifest_rows, skipped


# --------------------------------------------------------------------------- Supabase PostgREST client


class SupabaseClient:
    def __init__(self, url: str, service_role_key: str):
        self.base_url = url.rstrip("/")
        self.key = service_role_key

    def request(self, method: str, path: str, *, json_body: Any = None, prefer: str = "") -> Any:
        parsed_base = urlparse(self.base_url)
        if parsed_base.scheme.lower() not in {"http", "https"} or not parsed_base.netloc:
            raise SeederError(f"Invalid Supabase URL configured: {self.base_url}")

        headers = {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer

        data_bytes: Optional[bytes] = None
        if json_body is not None:
            data_bytes = json.dumps(json_body).encode("utf-8")

        url = f"{self.base_url}/rest/v1/{path}"
        req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw_text = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            err_text = ""
            try:
                err_text = err.read(65536).decode("utf-8", errors="replace")
            except Exception:  # noqa: BLE001
                pass
            raise SeederError(f"Supabase {method} {path} failed ({err.code}): {err_text[:300]}") from err
        except urllib.error.URLError as err:
            raise SeederError(f"Supabase {method} {path} network error: {err.reason}") from err

        if not raw_text.strip():
            return None
        return json.loads(raw_text)

    def switch_enabled(self) -> bool:
        rows = self.request("GET", f"feature_switches?key=eq.{KILL_SWITCH_KEY}&select=enabled")
        return bool(rows and rows[0].get("enabled") is True)

    def set_switch(self, enabled: bool) -> None:
        self.request(
            "POST",
            "feature_switches?on_conflict=key",
            json_body=[{
                "key": KILL_SWITCH_KEY,
                "enabled": enabled,
                "updated_at": now_iso(),
                "note": "Independent kill switch for Timbuktu accommodation seeder",
            }],
            prefer="resolution=merge-duplicates,return=minimal",
        )

    def load_existing_spots(self) -> list[dict]:
        rows = self.request(
            "GET",
            "unclaimedspots?select=id,name,website,latitude,longitude,neighborhood,status,is_claimed,source_provider,source_url,source_region,source_area&limit=5000",
        )
        return rows if isinstance(rows, list) else []

    def insert_run_log(self, payload: dict) -> Optional[str]:
        rows = self.request("POST", "accommodation_seed_runs", json_body=[payload], prefer="return=representation")
        if rows and isinstance(rows, list):
            return rows[0].get("id")
        return None

    def patch_run_log(self, run_id: str, payload: dict) -> None:
        self.request("PATCH", f"accommodation_seed_runs?id=eq.{run_id}", json_body=payload, prefer="return=minimal")

    def upsert_spot_bundle(self, spot_row: dict, details_row: dict, manifest_rows: list[dict], *, existing_spot_id: Optional[str] = None) -> None:
        if existing_spot_id:
            patch = {k: v for k, v in spot_row.items() if k != "id"}
            self.request("PATCH", f"unclaimedspots?id=eq.{existing_spot_id}", json_body=patch, prefer="return=minimal")
        else:
            self.request("POST", "unclaimedspots", json_body=spot_row, prefer="return=minimal")
        self.request(
            "POST",
            "spot_details?on_conflict=spot_id",
            json_body=[details_row],
            prefer="resolution=merge-duplicates,return=minimal",
        )
        if manifest_rows:
            self.request("POST", "photo_manifest", json_body=manifest_rows, prefer="return=minimal")


def stop_accommodation_seeder(sb: SupabaseClient, *, retries: int = 3) -> int:
    """Turn off ONLY the dedicated accommodation kill switch (`timbuktu_accommodation_seeder_enabled`)."""
    last_err = ""
    for attempt in range(retries):
        try:
            sb.set_switch(False)
            if not sb.switch_enabled():
                print(f"[timbuktu-seeder] {KILL_SWITCH_KEY} = false (confirmed)")
                return 0
            last_err = "switch still reads true after update"
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc)
        time.sleep(min(2 * (attempt + 1), 6))
    print(f"[timbuktu-seeder] STOP FAILED: {last_err}", file=sys.stderr)
    return 1


# --------------------------------------------------------------------------- payload builders


def build_unclaimedspot_row(record: dict, *, spot_id: str, image_urls: list[str]) -> dict:
    ident = record["identity"]
    prov = record["provenance"]
    return {
        "id": spot_id,
        "name": ident["property_name"],
        "category": record["primary_category"],
        "extra_categories": record["extra_categories"],
        "address": ident.get("physical_address"),
        "latitude": ident.get("latitude"),
        "longitude": ident.get("longitude"),
        "thumbnail": image_urls[0] if image_urls else None,
        "gallery": image_urls,
        "phone": ident.get("phone"),
        "website": ident.get("official_website"),
        "is_claimed": False,
        "status": "unclaimed",
        "social_links": {},
        "neighborhood": ident.get("area") or ident.get("county"),
        "source_provider": prov.get("source_provider"),
        "source_url": prov.get("source_url"),
        "source_retrieved_at": prov.get("retrieved_at"),
        "source_region": ident.get("region"),
        "source_area": ident.get("area"),
    }


def build_spot_details_row(record: dict, *, spot_id: str) -> dict:
    ident = record["identity"]
    booking = record["booking"]
    pricing = record["pricing"]
    prov = record["provenance"]
    source_urls = sorted({
        u for u in (
            prov.get("source_url"),
            ident.get("official_website"),
            booking.get("reservation_url"),
        )
        if u
    })
    raw_res_policy = _clean_str(booking.get("reservation_policy"))
    res_policy = raw_res_policy.lower() if raw_res_policy and raw_res_policy.lower() in VALID_RESERVATION_POLICIES else None
    return {
        "spot_id": spot_id,
        "source": prov.get("source_provider") or SOURCE_PROVIDER_MANUAL,
        "source_urls": source_urls,
        "reservation_url": booking.get("reservation_url"),
        "reservation_phone": booking.get("reservation_phone"),
        "reservation_whatsapp": booking.get("reservation_whatsapp"),
        "reservation_policy": res_policy,
        "reservation_notes": booking.get("reservation_requirements") or booking.get("cancellation_policy"),
        "accommodation_details": record["accommodation"],
        "facilities": record["facilities"],
        "experiences": record["experiences"],
        "pricing_details": pricing,
        "booking_details": booking,
        "enrichment_provenance": prov,
        "extraction_confidence": record["confidence"],
        "last_enriched_at": prov.get("retrieved_at"),
    }


def validate_radaa_bundle(
    spot_row: dict[str, Any],
    details_row: dict[str, Any],
    manifest_rows: Optional[list[dict[str, Any]]] = None,
) -> list[str]:
    """
    Validate prepared database payloads against RADAA's real Supabase schemas
    (unclaimedspots, spot_details, photo_manifest). Never invents columns and
    catches invalid categories, regions, URLs, coordinates, enums, or bounds.
    """
    errors: list[str] = []
    if not isinstance(spot_row, dict):
        return ["spot_row_not_dict"]
    if not isinstance(details_row, dict):
        return ["details_row_not_dict"]

    extra_spot_cols = sorted(set(spot_row.keys()) - UNCLAIMEDSPOTS_ALLOWED_COLUMNS)
    if extra_spot_cols:
        errors.append(f"unclaimedspots_unknown_columns:{','.join(extra_spot_cols)}")
    extra_detail_cols = sorted(set(details_row.keys()) - SPOT_DETAILS_ALLOWED_COLUMNS)
    if extra_detail_cols:
        errors.append(f"spot_details_unknown_columns:{','.join(extra_detail_cols)}")

    if not _clean_str(spot_row.get("id")):
        errors.append("unclaimedspots_missing_id")
    if not _clean_str(spot_row.get("name")):
        errors.append("unclaimedspots_missing_name")
    if spot_row.get("category") not in ALLOWED_ACCOMMODATION_CATEGORIES:
        errors.append(f"unclaimedspots_invalid_category:{spot_row.get('category')}")
    for ec in spot_row.get("extra_categories") or []:
        if ec not in ALLOWED_ACCOMMODATION_CATEGORIES:
            errors.append(f"unclaimedspots_invalid_extra_category:{ec}")
    src_reg = spot_row.get("source_region")
    if src_reg is not None and src_reg not in VALID_REGIONS:
        errors.append(f"unclaimedspots_invalid_source_region:{src_reg}")

    lat, lng = _clean_float(spot_row.get("latitude")), _clean_float(spot_row.get("longitude"))
    if (lat is not None) != (lng is not None):
        errors.append("unclaimedspots_partial_coordinates")
    elif lat is not None and lng is not None and not is_in_kenya_bounds(lat, lng):
        errors.append("unclaimedspots_out_of_kenya_coordinates")

    for url_key in ("website", "source_url"):
        uval = spot_row.get(url_key)
        if uval is not None:
            ok, reason = validate_public_http_url(str(uval), resolve_dns=False)
            if not ok:
                errors.append(f"unclaimedspots_invalid_{url_key}:{reason}")

    if details_row.get("spot_id") != spot_row.get("id"):
        errors.append("spot_details_spot_id_mismatch")
    res_pol = details_row.get("reservation_policy")
    if res_pol is not None and res_pol not in VALID_RESERVATION_POLICIES:
        errors.append(f"spot_details_invalid_reservation_policy:{res_pol}")
    conf = details_row.get("extraction_confidence")
    if conf is not None:
        try:
            cf = float(conf)
            if not (0.0 <= cf <= 1.0) or not math.isfinite(cf):
                errors.append(f"spot_details_confidence_out_of_range:{conf}")
        except (TypeError, ValueError):
            errors.append(f"spot_details_invalid_confidence:{conf}")

    for idx, mrow in enumerate(manifest_rows or []):
        extra_m_cols = sorted(set(mrow.keys()) - PHOTO_MANIFEST_ALLOWED_COLUMNS)
        if extra_m_cols:
            errors.append(f"photo_manifest[{idx}]_unknown_columns:{','.join(extra_m_cols)}")
        lstat = mrow.get("licence_status")
        if lstat not in VALID_LICENCE_STATUSES:
            errors.append(f"photo_manifest[{idx}]_invalid_licence_status:{lstat}")
        if mrow.get("spot_id") != spot_row.get("id"):
            errors.append(f"photo_manifest[{idx}]_spot_id_mismatch")
    return errors


# --------------------------------------------------------------------------- persistent checkpointing


@dataclass
class CheckpointStore:
    """Atomic JSON checkpoint supporting resumable pagination and idempotent repeat runs."""
    path: Optional[Path] = None
    osm_region_offsets: dict[str, int] = field(default_factory=dict)
    wikidata_offset: int = 0
    processed_source_keys: set[str] = field(default_factory=set)
    seen_image_sha1s: set[str] = field(default_factory=set)
    runs_completed: int = 0
    last_updated_at: Optional[str] = None

    @classmethod
    def load(cls, path: Optional[str | Path], *, reset: bool = False) -> "CheckpointStore":
        if not path:
            return cls()
        p = Path(path)
        if reset or not p.is_file():
            return cls(path=p)
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return cls(path=p)
        if not isinstance(raw, dict):
            return cls(path=p)
        return cls(
            path=p,
            osm_region_offsets={str(k): int(v) for k, v in (raw.get("osm_region_offsets") or {}).items()},
            wikidata_offset=max(0, int(raw.get("wikidata_offset") or 0)),
            processed_source_keys={str(x) for x in (raw.get("processed_source_keys") or []) if x},
            seen_image_sha1s={str(x).lower() for x in (raw.get("seen_image_sha1s") or []) if x},
            runs_completed=max(0, int(raw.get("runs_completed") or 0)),
            last_updated_at=_clean_str(raw.get("last_updated_at")),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "osm_region_offsets": dict(sorted(self.osm_region_offsets.items())),
            "wikidata_offset": self.wikidata_offset,
            "processed_source_keys": sorted(self.processed_source_keys),
            "seen_image_sha1s": sorted(self.seen_image_sha1s),
            "runs_completed": self.runs_completed,
            "last_updated_at": self.last_updated_at or now_iso(),
        }

    def save(self) -> None:
        if not self.path:
            return
        self.last_updated_at = now_iso()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(self.to_dict(), indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.path)


# --------------------------------------------------------------------------- evidence-based verification & scoring


def verify_and_score_candidate(
    record: dict[str, Any],
    loc: dict[str, Any],
    *,
    accepted_images_count: int = 0,
) -> dict[str, Any]:
    """
    Compute an evidence-based verification score (0.0–1.0) and mutually exclusive
    classification tier:
      - 'verified': credible genuine accommodation with strong corroboration/contact/website
      - 'incomplete': credible genuine accommodation lacking website/contact/media (NOT rejected!)
      - 'uncertain': conflicting county/polygon data, missing coords with weak signal, or ambiguous identity
      - 'rejected': non-accommodation / invalid / outside supported regions
    """
    ident = record["identity"]
    acc = record["accommodation"]
    prov = record["provenance"]
    fac = record["facilities"]

    score = 0.0
    evidence: list[str] = []
    conflicts: list[str] = []
    warnings: list[str] = []

    name = ident.get("property_name") or ""
    prop_type = (ident.get("property_type") or "").lower()
    distinct_providers = {
        s.get("source_provider") for s in (prov.get("merged_sources") or []) if s.get("source_provider")
    }
    has_wikidata_link = bool(prov.get("wikidata_qid"))
    has_website = bool(_non_generic_host(ident.get("official_website")))
    has_contact = bool(ident.get("phone") or ident.get("email") or ident.get("whatsapp"))
    has_address = bool(ident.get("physical_address"))
    has_details = bool(
        acc.get("total_room_count") is not None
        or prov.get("osm_stars")
        or any(v is not None for v in fac["flags"].values())
        or bool(fac["other"])
        or acc.get("check_in_time")
        or acc.get("check_out_time")
    )
    lat, lng = ident.get("latitude"), ident.get("longitude")
    has_coords = lat is not None and lng is not None and is_in_kenya_bounds(lat, lng)
    geo_conflict = bool(loc.get("geo_conflict"))
    boundary_edge = bool(loc.get("boundary_edge"))

    # 1. Identity & accommodation type clarity
    ambiguous_name = bool(re.match(r"^(home|house|place|villa|suites|stay|lodge|hotel|rooms?)$", name.strip(), re.I))
    if name and not ambiguous_name:
        score += 0.20
        evidence.append("clear_accommodation_identity")
    elif name:
        score += 0.05
        warnings.append("ambiguous_generic_property_name")

    # 2. Geographic validity
    if has_coords and loc.get("polygon_county"):
        score += 0.20
        evidence.append(f"coords_inside_{loc['polygon_county'].lower()}_polygon")
    elif loc.get("resolved"):
        score += 0.10
        warnings.append("missing_coordinates_text_anchor_only")

    if loc.get("resolved") and not geo_conflict:
        score += 0.10
        evidence.append("geographic_consistency_ok")
    if geo_conflict:
        score -= 0.25
        conflicts.append(loc.get("conflict_detail") or "county_polygon_disagreement")
    if boundary_edge:
        warnings.append(f"near_county_border:{loc.get('distance_to_border_m')}m")

    # 3. Corroboration across sources
    if len(distinct_providers) >= 2 or (has_wikidata_link and SOURCE_PROVIDER_OSM in distinct_providers):
        score += 0.20
        evidence.append("corroborated_multi_source")

    # 4. Operational signals (do NOT auto-reject genuine properties lacking websites!)
    if has_website:
        score += 0.12
        evidence.append("official_website_present")
    else:
        warnings.append("missing_official_website")
    if has_contact:
        score += 0.10
        evidence.append("direct_contact_present")
    if has_address or has_details:
        score += 0.08
        evidence.append("structured_details_or_address_present")
    if accepted_images_count > 0:
        score += 0.08
        evidence.append(f"licensed_images:{accepted_images_count}")

    score = round(max(0.0, min(1.0, score)), 2)

    # Determine mutually exclusive tier
    if geo_conflict:
        tier = TIER_UNCERTAIN
    elif ambiguous_name and not (has_website or has_contact or len(distinct_providers) >= 2 or accepted_images_count > 0):
        tier = TIER_UNCERTAIN
    elif not has_coords and not (has_website or has_contact or has_address or len(distinct_providers) >= 2):
        tier = TIER_UNCERTAIN
    elif score >= 0.55 and has_coords and (len(distinct_providers) >= 2 or has_wikidata_link or has_website or (has_contact and (has_address or has_details))):
        tier = TIER_VERIFIED
    elif score >= 0.30 and (prop_type or name):
        tier = TIER_INCOMPLETE
    else:
        tier = TIER_UNCERTAIN

    return {
        "tier": tier,
        "score": score,
        "evidence": evidence,
        "conflicts": conflicts,
        "warnings": warnings,
        "has_website": has_website,
        "has_contact": has_contact,
        "has_coords": has_coords,
        "geo_conflict": geo_conflict,
        "boundary_edge": boundary_edge,
    }


# --------------------------------------------------------------------------- pipeline runner


@dataclass
class RunReport:
    mode: str
    region: Optional[str]
    started_at: str = field(default_factory=now_iso)
    finished_at: Optional[str] = None
    dry_run: bool = True
    anchors_loaded: int = 0
    zones_loaded: int = 0
    raw_discovered_total: int = 0
    raw_by_source: dict[str, int] = field(default_factory=dict)
    discovered_count: int = 0
    auto_discovered_count: int = 0
    manual_candidates_count: int = 0
    candidates_ingested_count: int = 0
    candidates_missing_info_count: int = 0
    verified_count: int = 0
    incomplete_candidates_count: int = 0
    uncertain_count: int = 0
    rejected_count: int = 0
    duplicate_in_batch_count: int = 0
    duplicate_existing_count: int = 0
    outside_requested_region_count: int = 0
    skipped_checkpoint_count: int = 0
    unprocessed_cap_count: int = 0
    invalid_input_count: int = 0
    cross_source_enriched_count: int = 0
    actual_website_enrichment_count: int = 0
    enriched_count: int = 0
    inserted_count: int = 0
    updated_count: int = 0
    new_record_candidates: int = 0
    update_record_candidates: int = 0
    duplicate_count: int = 0
    verified_protected_count: int = 0
    skipped_count: int = 0
    payload_validation_failures: int = 0
    payload_validation_samples: list[dict[str, Any]] = field(default_factory=list)
    images_accepted: int = 0
    images_blocked: int = 0
    image_stats: dict[str, int] = field(default_factory=lambda: {
        "discovered": 0,
        "accepted": 0,
        "rejected_license": 0,
        "rejected_relevance": 0,
        "rejected_quality": 0,
        "rejected_duplicate": 0,
        "verification_failures": 0,
        "searches_performed": 0,
        "missing_for_eligible_properties": 0,
    })
    google_places_refs_count: int = 0
    boundary_edge_count: int = 0
    geo_conflict_count: int = 0
    missing_coordinates_count: int = 0
    with_official_website_count: int = 0
    with_phone_count: int = 0
    with_email_count: int = 0
    with_licensed_image_count: int = 0
    http_stats: dict[str, int] = field(default_factory=dict)
    checkpoint_state: dict[str, Any] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)
    source_errors: list[str] = field(default_factory=list)
    skipped_reasons: dict[str, int] = field(default_factory=dict)
    discovered_by_source: dict[str, int] = field(default_factory=dict)
    verified_by_region: dict[str, int] = field(default_factory=dict)
    verified_by_source: dict[str, int] = field(default_factory=dict)
    by_region: dict[str, dict[str, int]] = field(default_factory=dict)
    by_category: dict[str, dict[str, int]] = field(default_factory=dict)
    rejected_by_reason: dict[str, int] = field(default_factory=dict)
    rejected_samples: list[dict[str, Any]] = field(default_factory=list)
    uncertain_samples: list[dict[str, Any]] = field(default_factory=list)
    attributions: list[str] = field(default_factory=list)
    candidates_missing_info: list[dict[str, Any]] = field(default_factory=list)
    permission_gate_state: dict[str, Any] = field(default_factory=dict)
    timbuktu_image_source: dict[str, Any] = field(default_factory=dict)
    records_preview: list[dict[str, Any]] = field(default_factory=list)

    def _bump_region(self, reg: str, field_name: str) -> None:
        bucket = self.by_region.setdefault(reg, {
            "verified": 0,
            "incomplete": 0,
            "uncertain": 0,
            "rejected": 0,
            "with_image": 0,
            "with_website": 0,
            "with_phone": 0,
            "boundary_edge": 0,
        })
        bucket[field_name] = bucket.get(field_name, 0) + 1

    def _bump_category(self, cat: str, field_name: str) -> None:
        bucket = self.by_category.setdefault(cat, {
            "verified": 0,
            "incomplete": 0,
            "uncertain": 0,
            "with_image": 0,
            "with_website": 0,
        })
        bucket[field_name] = bucket.get(field_name, 0) + 1

    def skip(self, reason: str) -> None:
        self.skipped_count += 1
        self.skipped_reasons[reason] = self.skipped_reasons.get(reason, 0) + 1

    def record_rejection(
        self,
        *,
        source_provider: Optional[str],
        source_url: Optional[str],
        property_name: Optional[str],
        reason: str,
        region_key: str = "unresolved",
    ) -> None:
        self.rejected_count += 1
        self.rejected_by_reason[reason] = self.rejected_by_reason.get(reason, 0) + 1
        self._bump_region(region_key, "rejected")
        if len(self.rejected_samples) < 80:
            self.rejected_samples.append({
                "source_provider": source_provider,
                "source_url": source_url,
                "property_name": property_name,
                "reason": reason,
            })

    def record_missing_info(
        self,
        *,
        source_url: Optional[str],
        property_name: Optional[str],
        missing_fields: list[str],
        reason: str,
        extraction_method: Optional[str] = None,
    ) -> None:
        self.candidates_missing_info_count += 1
        self.candidates_missing_info.append({
            "source_url": source_url,
            "property_name": property_name,
            "missing_fields": missing_fields,
            "reason": reason,
            "extraction_method": extraction_method or "structured_input",
        })
        self.skip(reason)

    def reconciliation(self) -> dict[str, Any]:
        outcomes = {
            "verified": self.verified_count,
            "incomplete": self.incomplete_candidates_count,
            "uncertain": self.uncertain_count,
            "rejected": self.rejected_count,
            "duplicate_in_batch": self.duplicate_in_batch_count,
            "duplicate_existing": self.duplicate_existing_count,
            "verified_protected": self.verified_protected_count,
            "outside_requested_region": self.outside_requested_region_count,
            "skipped_checkpoint_seen": self.skipped_checkpoint_count,
            "unprocessed_cap": self.unprocessed_cap_count,
            "invalid_input": self.invalid_input_count,
        }
        total = sum(outcomes.values())
        return {
            "raw_discovered_total": self.raw_discovered_total,
            "raw_by_source": self.raw_by_source,
            "mutually_exclusive_outcomes": outcomes,
            "sum_of_outcomes": total,
            "delta": self.raw_discovered_total - total,
            "is_reconciled": total == self.raw_discovered_total,
        }

    def to_dict(self) -> dict[str, Any]:
        recon = self.reconciliation()
        return {
            "mode": self.mode,
            "region": self.region,
            "dry_run": self.dry_run,
            "started_at": self.started_at,
            "finished_at": self.finished_at or now_iso(),
            "kill_switch_key": KILL_SWITCH_KEY,
            "anchors_loaded": self.anchors_loaded,
            "zones_loaded": self.zones_loaded,
            "raw_discovered_total": self.raw_discovered_total,
            "discovered_count": self.discovered_count,
            "auto_discovered_count": self.auto_discovered_count,
            "manual_candidates_count": self.manual_candidates_count,
            "discovered_by_source": self.discovered_by_source,
            "candidates_ingested_count": self.candidates_ingested_count,
            "candidates_missing_info_count": self.candidates_missing_info_count,
            "verified_count": self.verified_count,
            "incomplete_candidates_count": self.incomplete_candidates_count,
            "uncertain_count": self.uncertain_count,
            "rejected_count": self.rejected_count,
            "cross_source_enriched_count": self.cross_source_enriched_count,
            "verified_by_region": self.verified_by_region,
            "verified_by_source": self.verified_by_source,
            "by_region": self.by_region,
            "by_category": self.by_category,
            "rejected_by_reason": self.rejected_by_reason,
            "rejected_samples": self.rejected_samples[:80],
            "uncertain_samples": self.uncertain_samples[:50],
            "actual_website_enrichment_count": self.actual_website_enrichment_count,
            "website_enrichment_performed": self.actual_website_enrichment_count > 0,
            "enriched_count": self.enriched_count,
            "inserted_count": self.inserted_count,
            "updated_count": self.updated_count,
            "new_record_candidates": self.new_record_candidates,
            "update_record_candidates": self.update_record_candidates,
            "duplicate_count": self.duplicate_count,
            "verified_protected_count": self.verified_protected_count,
            "skipped_count": self.skipped_count,
            "skipped_reasons": self.skipped_reasons,
            "candidates_missing_info": self.candidates_missing_info[:50],
            "payload_validation_failures": self.payload_validation_failures,
            "payload_validation_samples": self.payload_validation_samples[:30],
            "images_accepted": self.images_accepted,
            "images_blocked": self.images_blocked,
            "image_stats": self.image_stats,
            "google_places_refs_count": self.google_places_refs_count,
            "attributions": self.attributions,
            "reconciliation": recon,
            "overlapping_metrics": {
                "cross_source_enriched_count": self.cross_source_enriched_count,
                "with_official_website": self.with_official_website_count,
                "with_phone": self.with_phone_count,
                "with_email": self.with_email_count,
                "with_licensed_image": self.with_licensed_image_count,
                "boundary_edge_count": self.boundary_edge_count,
                "geo_conflict_count": self.geo_conflict_count,
                "missing_coordinates_count": self.missing_coordinates_count,
                "new_record_candidates": self.new_record_candidates,
                "update_record_candidates": self.update_record_candidates,
                "payload_validation_failures": self.payload_validation_failures,
            },
            "http_stats": self.http_stats,
            "checkpoint_state": self.checkpoint_state,
            "source_errors": self.source_errors,
            "stage_summary": {
                "automated_discovery": {
                    "raw_total": self.raw_discovered_total,
                    "discovered_eligible_for_pipeline": self.auto_discovered_count,
                    "by_source": self.discovered_by_source,
                    "source_errors": len(self.source_errors),
                },
                "verification_outcomes": recon["mutually_exclusive_outcomes"],
                "candidate_ingestion": {
                    "accepted": self.candidates_ingested_count,
                    "verified": self.verified_count,
                    "incomplete": self.incomplete_candidates_count,
                    "uncertain": self.uncertain_count,
                    "missing_info": self.candidates_missing_info_count,
                    "rejected": self.rejected_count,
                    "cross_source_enriched": self.cross_source_enriched_count,
                },
                "website_enrichment": {
                    "performed": self.actual_website_enrichment_count > 0,
                    "enriched": self.actual_website_enrichment_count,
                },
            },
            "production_safety": {
                "dry_run": self.dry_run,
                "supabase_writes_performed": self.inserted_count + self.updated_count,
                "r2_uploads_performed": 0 if self.dry_run else self.images_accepted,
                "timbuktu_automated_extraction_permitted": bool(self.permission_gate_state.get("automated_extraction_permitted")),
                "google_places_called": self.google_places_refs_count > 0,
                "paid_api_calls": 0,
            },
            "error_count": len(self.errors),
            "errors": self.errors,
            "permission_gate_state": self.permission_gate_state,
            "timbuktu_image_source": self.timbuktu_image_source,
            "records_preview": self.records_preview[:250],
        }


def generate_markdown_summary(payload: dict[str, Any]) -> str:
    """Render a concise Markdown execution summary for GitHub Actions $GITHUB_STEP_SUMMARY."""
    recon = payload.get("reconciliation") or {}
    outcomes = recon.get("mutually_exclusive_outcomes") or {}
    imgs = payload.get("image_stats") or {}
    http = payload.get("http_stats") or {}
    lines = [
        "## RADAA Automated Accommodation Discovery Summary",
        "",
        f"- **Mode:** `{payload.get('mode')}` (`dry_run={payload.get('dry_run')}`)",
        f"- **Region filter:** `{payload.get('region') or 'all'}`",
        f"- **Reconciled:** `{'YES' if recon.get('is_reconciled') else 'NO'}` "
        f"({recon.get('sum_of_outcomes')} / {recon.get('raw_discovered_total')}, delta={recon.get('delta')})",
        f"- **Production writes:** Supabase=`{(payload.get('production_safety') or {}).get('supabase_writes_performed', 0)}`, "
        f"R2=`{(payload.get('production_safety') or {}).get('r2_uploads_performed', 0)}`, "
        f"Timbuktu allowed=`{(payload.get('production_safety') or {}).get('timbuktu_automated_extraction_permitted')}`",
        "",
        "### Mutually Exclusive Outcomes",
        "| Outcome | Count |",
        "| --- | ---: |",
    ]
    for k, v in outcomes.items():
        lines.append(f"| `{k}` | {v} |")
    lines.extend([
        "",
        "### By Region",
        "| Region | Verified | Incomplete | Uncertain | Rejected | With Image | With Website |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ])
    for reg, stats in sorted((payload.get("by_region") or {}).items()):
        lines.append(
            f"| `{reg}` | {stats.get('verified', 0)} | {stats.get('incomplete', 0)} | "
            f"{stats.get('uncertain', 0)} | {stats.get('rejected', 0)} | "
            f"{stats.get('with_image', 0)} | {stats.get('with_website', 0)} |"
        )
    lines.extend([
        "",
        "### By Category",
        "| Category | Verified | Incomplete | Uncertain | With Image | With Website |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ])
    for cat, stats in sorted((payload.get("by_category") or {}).items()):
        lines.append(
            f"| {cat} | {stats.get('verified', 0)} | {stats.get('incomplete', 0)} | "
            f"{stats.get('uncertain', 0)} | {stats.get('with_image', 0)} | {stats.get('with_website', 0)} |"
        )
    lines.extend([
        "",
        "### Images & Resilience",
        f"- Discovered: **{imgs.get('discovered', 0)}**, Accepted (licensed & verified): **{imgs.get('accepted', 0)}**, "
        f"Rejected license: **{imgs.get('rejected_license', 0)}**, Rejected relevance: **{imgs.get('rejected_relevance', 0)}**, "
        f"Rejected quality: **{imgs.get('rejected_quality', 0)}**, Duplicates: **{imgs.get('rejected_duplicate', 0)}**",
        f"- HTTP requests: **{http.get('requests_made', 0)}**, retries: **{http.get('retries', 0)}**, "
        f"429s: **{http.get('http_429', 0)}**, 5xx: **{http.get('http_5xx', 0)}**, timeouts: **{http.get('timeouts', 0)}**",
        f"- Source errors: **{len(payload.get('source_errors') or [])}**, fatal errors: **{payload.get('error_count', 0)}**",
    ])
    t_img = payload.get("timbuktu_image_source") or {}
    if t_img:
        lines.extend([
            "",
            "### Timbuktu Travel Image Source Status",
            f"- Permission granted: **`{t_img.get('permission_granted', False)}`** "
            f"(matched refs: **{t_img.get('matched_references_count', 0)}**, "
            f"awaiting permission: **{t_img.get('awaiting_permission_images_count', 0)}**, "
            f"authorized: **{t_img.get('authorized_images_count', 0)}**, "
            f"duplicates: **{t_img.get('duplicate_images_count', 0)}**, "
            f"rejected matches: **{t_img.get('rejected_matches_count', 0)}**)",
        ])
    if payload.get("source_errors"):
        lines.append("")
        lines.append("#### Source Warnings / Partial Failures")
        for err in (payload.get("source_errors") or [])[:10]:
            lines.append(f"- `{err}`")
    return "\n".join(lines) + "\n"


def _add_image_stats(total: dict[str, int], delta: dict[str, int]) -> None:
    for k, v in delta.items():
        total[k] = total.get(k, 0) + int(v or 0)


def run_pipeline(
    *,
    mode: str = "dry-run",
    candidates: Optional[list[dict]] = None,
    region: Optional[str] = None,
    csv_path: Optional[Path | str] = None,
    existing_spots: Optional[list[dict]] = None,
    env: Optional[RuntimeEnvConfig] = None,
    sb_client: Optional[SupabaseClient] = None,
    s3_client: Any = None,
    adapter: Optional[TimbuktuSourceAdapter] = None,
    today: Optional[date] = None,
    auto_discover: bool = False,
    sources: Optional[set[str]] = None,
    include_timbuktu: bool = False,
    http_client: Optional[PoliteHttpClient] = None,
    per_region_limit: int = 80,
    image_search_limit: int = 20,
    checkpoint: Optional[CheckpointStore] = None,
    tiles_per_axis: int = 1,
    timbuktu_references: Optional[list[dict]] = None,
) -> RunReport:
    """
    Execute the complete automated accommodation discovery/enrichment pipeline:
      - dry-run (default): zero DB writes, zero R2 uploads, zero paid API calls.
      - discover: approved automated discovery (Timbuktu remains strictly gated).
      - enrich: enrich supplied/discovered candidates (DB writes require switch ON).
      - extract: permission-gated automated extraction.
    """
    runtime = env or RuntimeEnvConfig.from_env()
    dry_run = mode == "dry-run"
    report = RunReport(
        mode=mode,
        region=region,
        dry_run=dry_run,
        permission_gate_state=runtime.permissions.to_report_dict(),
    )
    ckpt = checkpoint or CheckpointStore()

    all_anchors = load_location_anchors(csv_path)
    anchors = [a for a in all_anchors if not region or a.region == region]
    report.anchors_loaded = len(anchors)
    report.zones_loaded = sum(1 for a in anchors if a.kind == "zone")

    src_adapter = adapter or TimbuktuSourceAdapter(runtime.permissions)
    manual_items: list[dict] = list(candidates or [])
    report.manual_candidates_count = len(manual_items)
    if manual_items:
        report.discovered_by_source["manual_or_supplied"] = len(manual_items)
        report.raw_by_source["manual_or_supplied"] = len(manual_items)

    auto_items: list[dict] = []
    enabled_sources = set(sources) if sources is not None else {"osm", "wikidata", "google_places"}
    target_regions = [region] if region else sorted(VALID_REGIONS)
    http = http_client or PoliteHttpClient(runtime.permissions)

    if auto_discover:
        run_ts = now_iso()

        if "osm" in enabled_sources and runtime.permissions.osm_discovery_enabled:
            osm_cands, osm_rej, osm_errs, next_osm_offsets = discover_osm_properties(
                regions=target_regions,
                client=http,
                per_region_limit=per_region_limit,
                region_offsets=ckpt.osm_region_offsets,
                tiles_per_axis=tiles_per_axis,
                retrieved_at=run_ts,
            )
            ckpt.osm_region_offsets.update(next_osm_offsets)
            auto_items.extend(osm_cands)
            report.discovered_by_source[SOURCE_PROVIDER_OSM] = len(osm_cands)
            report.raw_by_source[SOURCE_PROVIDER_OSM] = len(osm_cands) + len(osm_rej)
            report.source_errors.extend(osm_errs)
            if osm_cands and OSM_ATTRIBUTION not in report.attributions:
                report.attributions.append(OSM_ATTRIBUTION)
            for rej in osm_rej:
                report.record_rejection(
                    source_provider=rej.get("source_provider"),
                    source_url=rej.get("source_url"),
                    property_name=rej.get("property_name"),
                    reason=rej.get("reason") or "osm_rejected",
                )

        if "wikidata" in enabled_sources and runtime.permissions.wikidata_discovery_enabled:
            wd_limit = max(per_region_limit * 2, 120)
            wd_cands, wd_rej, wd_errs, next_wd_offset = discover_wikidata_properties(
                client=http,
                limit=wd_limit,
                offset=ckpt.wikidata_offset,
                retrieved_at=run_ts,
            )
            ckpt.wikidata_offset = next_wd_offset
            auto_items.extend(wd_cands)
            report.discovered_by_source[SOURCE_PROVIDER_WIKIDATA] = len(wd_cands)
            report.raw_by_source[SOURCE_PROVIDER_WIKIDATA] = len(wd_cands) + len(wd_rej)
            report.source_errors.extend(wd_errs)
            if wd_cands and WIKIDATA_ATTRIBUTION not in report.attributions:
                report.attributions.append(WIKIDATA_ATTRIBUTION)
            for rej in wd_rej:
                report.record_rejection(
                    source_provider=rej.get("source_provider"),
                    source_url=rej.get("source_url"),
                    property_name=rej.get("property_name"),
                    reason=rej.get("reason") or "wikidata_rejected",
                )

        if "google_places" in enabled_sources and runtime.permissions.can_run_google_places():
            gp_refs = 0
            for reg in target_regions:
                refs, gp_errs = discover_google_places_stub_guard(
                    permissions=runtime.permissions,
                    region=reg,
                    client=http,
                )
                gp_refs += len(refs)
                report.source_errors.extend(gp_errs)
            report.google_places_refs_count = gp_refs
            if gp_refs:
                report.discovered_by_source[SOURCE_PROVIDER_GOOGLE_PLACES] = gp_refs

    report.auto_discovered_count = len(auto_items)

    # Timbuktu extraction stays strictly gated and opt-in only.
    if include_timbuktu or (mode in {"discover", "extract"} and not auto_discover):
        try:
            discovered = src_adapter.discover_timbuktu_directory()
            auto_items.extend(discovered)
            if discovered:
                report.discovered_by_source[SOURCE_PROVIDER_TIMBUKTU] = (
                    report.discovered_by_source.get(SOURCE_PROVIDER_TIMBUKTU, 0) + len(discovered)
                )
                report.raw_by_source[SOURCE_PROVIDER_TIMBUKTU] = (
                    report.raw_by_source.get(SOURCE_PROVIDER_TIMBUKTU, 0) + len(discovered)
                )
        except (PermissionGateError, SourceAccessStopped) as exc:
            report.errors.append(str(exc))
            report.http_stats = http.stats.to_dict()
            report.checkpoint_state = ckpt.to_dict()
            report.finished_at = now_iso()
            return report

    raw_items: list[dict] = [*manual_items, *auto_items]
    report.discovered_count = len(raw_items)
    report.raw_discovered_total = sum(report.raw_by_source.values()) if report.raw_by_source else len(raw_items)

    known_spots: list[dict] = list(existing_spots or [])
    if not dry_run and sb_client is not None and not existing_spots:
        known_spots = sb_client.load_existing_spots()

    limit = runtime.permissions.max_daily_properties
    batch_entries: list[dict[str, Any]] = []
    batch_lookup_spots: list[dict[str, Any]] = []
    batch_by_id: dict[str, dict[str, Any]] = {}

    # Phase A: boundary-validated geolocation, categorization, normalization, dedup, cross-source merge.
    for item in raw_items:
        if not isinstance(item, dict):
            report.invalid_input_count += 1
            report.skip("invalid_candidate_object")
            continue

        name = _clean_str(item.get("property_name") or item.get("name"))
        source_url = _clean_str(item.get("source_url")) or _clean_str(item.get("official_website"))
        source_provider = _clean_str(item.get("source_provider")) or SOURCE_PROVIDER_MANUAL
        extraction_method = _clean_str(item.get("extraction_method")) or "structured_input"
        source_key = f"{source_provider}:{source_url.lower()}" if source_url else ""

        # Skip records already fully processed in a prior checkpointed run (idempotent resumption).
        if source_key and source_key in ckpt.processed_source_keys:
            report.skipped_checkpoint_count += 1
            report.skip("already_processed_in_checkpoint")
            continue

        if not _is_kenya(item):
            report.skip("non_kenya_property")
            report.record_rejection(
                source_provider=source_provider,
                source_url=source_url,
                property_name=name,
                reason="non_kenya_property",
            )
            continue

        # Reconcile text anchors against real county polygons (prevents Giraffe Manor -> Kajiado!).
        text_loc = resolve_location(item, all_anchors)
        loc = validate_location_against_boundaries(item, text_loc, all_anchors)

        if loc.get("coordinates_issue") == "missing_coordinates":
            report.missing_coordinates_count += 1
        if loc.get("boundary_edge"):
            report.boundary_edge_count += 1
        if loc.get("geo_conflict"):
            report.geo_conflict_count += 1

        missing_fields: list[str] = []
        if not name:
            missing_fields.append("property_name")
        if not loc["resolved"]:
            missing_fields.append("location")

        if missing_fields:
            if missing_fields == ["property_name", "location"]:
                reason = "missing_property_name_and_location"
            elif missing_fields == ["property_name"]:
                reason = "missing_property_name"
            else:
                reason = loc["reason"]
            report.record_missing_info(
                source_url=source_url,
                property_name=name,
                missing_fields=missing_fields,
                reason=reason,
                extraction_method=extraction_method,
            )
            report.record_rejection(
                source_provider=source_provider,
                source_url=source_url,
                property_name=name,
                reason=reason,
                region_key="outside_supported" if reason == "outside_supported_counties" else "unresolved",
            )
            continue

        if region and loc["region"] != region:
            report.outside_requested_region_count += 1
            report.skip("outside_requested_region")
            continue

        cats = categorize_accommodation(item)
        if not cats:
            report.skip("not_an_accommodation_category")
            report.record_rejection(
                source_provider=source_provider,
                source_url=source_url,
                property_name=name,
                reason="not_an_accommodation_category",
                region_key=loc["region"] or "unresolved",
            )
            continue
        primary_cat, extra_cats = cats

        record = normalize_enrichment_record(
            item,
            location_match=loc,
            primary_category=primary_cat,
            extra_categories=extra_cats,
            permissions=runtime.permissions,
        )
        # Keep raw commons_file hint for Phase B image resolution.
        if item.get("commons_file"):
            record["commons_file"] = item["commons_file"]

        # 1. Cross-source duplicate merge within this run batch.
        batch_dup = detect_duplicate(record, batch_lookup_spots)
        if batch_dup:
            target_id = batch_dup["spot"]["id"]
            report.duplicate_count += 1
            report.duplicate_in_batch_count += 1
            target_entry = batch_by_id[target_id]
            enriched_fields = merge_normalized_records(target_entry["record"], record)
            if not target_entry["record"].get("commons_file") and record.get("commons_file"):
                target_entry["record"]["commons_file"] = record["commons_file"]
            if enriched_fields:
                report.cross_source_enriched_count += 1
                target_entry["merged_fields"].extend(enriched_fields)
            merged_ident = target_entry["record"]["identity"]
            if not batch_dup["spot"].get("website") and merged_ident.get("official_website"):
                batch_dup["spot"]["website"] = merged_ident["official_website"]
            if source_key:
                target_entry["source_keys"].append(source_key)
            report.skip(f"merged_cross_source:{batch_dup['reason']}")
            continue

        # 2. Check against existing DB spots (never mutate verified/claimed spots).
        dup = detect_duplicate(record, known_spots)
        existing_spot_id: Optional[str] = None
        if dup:
            matched_spot = dup["spot"]
            report.duplicate_count += 1
            if is_spot_verified(matched_spot):
                report.verified_protected_count += 1
                report.skip(f"verified_existing_protected:{dup['reason']}")
                continue
            existing_spot_id = matched_spot.get("id")
            if mode == "discover":
                report.duplicate_existing_count += 1
                report.skip(f"duplicate:{dup['reason']}")
                continue

        if limit > 0 and len(batch_entries) >= limit:
            report.unprocessed_cap_count += 1
            report.skip("daily_property_cap_reached")
            continue

        spot_id = existing_spot_id or str(uuid.uuid4())
        entry = {
            "spot_id": spot_id,
            "existing_spot_id": existing_spot_id,
            "record": record,
            "loc": loc,
            "merged_fields": [],
            "source_keys": [source_key] if source_key else [],
        }
        batch_entries.append(entry)
        batch_by_id[spot_id] = entry
        batch_lookup_spots.append(build_unclaimedspot_row(record, spot_id=spot_id, image_urls=[]))

    # Phase B: resolve & discover property-specific Wikimedia Commons images (strictly zero R2 uploads!).
    if auto_discover and runtime.permissions.wikimedia_images_enabled and batch_entries:
        img_candidates = [
            {
                "property_name": e["record"]["identity"]["property_name"],
                "source_provider": e["record"]["provenance"]["source_provider"],
                "wikidata_qid": e["record"]["provenance"].get("wikidata_qid"),
                "commons_file": e["record"].get("commons_file"),
                "images": e["record"]["images"],
            }
            for e in batch_entries
        ]
        # B1: verify explicit Wikidata P18 / OSM wikimedia_commons references.
        p18_stats, p18_errs = resolve_commons_images(
            img_candidates,
            client=http,
            seen_sha1s=ckpt.seen_image_sha1s,
        )
        _add_image_stats(report.image_stats, p18_stats)
        report.source_errors.extend(p18_errs)

        # B2: prioritize notable candidates with websites/wikidata/contact for bounded Commons search.
        if image_search_limit > 0:
            ranked_for_search = sorted(
                zip(batch_entries, img_candidates),
                key=lambda pair: (
                    0 if pair[0]["record"]["provenance"].get("wikidata_qid") else 1,
                    0 if pair[0]["record"]["identity"].get("official_website") else 1,
                    0 if pair[0]["record"]["identity"].get("phone") else 1,
                ),
            )
            search_stats, search_errs = discover_commons_images_for_candidates(
                [p[1] for p in ranked_for_search],
                client=http,
                max_searches=image_search_limit,
                seen_sha1s=ckpt.seen_image_sha1s,
            )
            _add_image_stats(report.image_stats, search_stats)
            report.source_errors.extend(search_errs)

        if report.image_stats.get("accepted", 0) > 0 and COMMONS_ATTRIBUTION not in report.attributions:
            report.attributions.append(COMMONS_ATTRIBUTION)

    # Phase B3: dedicated permission-gated Timbuktu image source integration (zero scraping/downloads when blocked).
    from timbuktu_image_source import (
        CrossSourceImageDeduper,
        TimbuktuImageAdapter,
    )
    img_deduper = CrossSourceImageDeduper(existing_sha1s=ckpt.seen_image_sha1s)
    for e in batch_entries:
        for existing_img in e["record"].get("images") or []:
            if isinstance(existing_img, dict):
                img_deduper.register_existing_image(
                    existing_img,
                    source_provider=existing_img.get("source_name") or e["record"]["provenance"].get("source_provider"),
                )
    t_adapter = TimbuktuImageAdapter(runtime.permissions)
    t_candidate_views = [
        {
            "spot_id": e["spot_id"],
            "property_name": e["record"]["identity"]["property_name"],
            "county": e["loc"].get("county"),
            "polygon_county": e["loc"].get("polygon_county"),
            "area": e["loc"].get("area"),
            "region": e["loc"].get("region"),
            "latitude": e["record"]["identity"].get("latitude"),
            "longitude": e["record"]["identity"].get("longitude"),
            "official_website": e["record"]["identity"].get("official_website"),
            "phone": e["record"]["identity"].get("phone"),
        }
        for e in batch_entries
    ]
    t_result = t_adapter.register_source_references(
        list(timbuktu_references or []),
        radaa_candidates=t_candidate_views,
        deduper=img_deduper,
    )
    report.timbuktu_image_source = t_result.to_dict()

    # Phase C: evaluate image rights, run evidence-based verification, validate DB schemas, emit writes if non-dry-run.
    for entry in batch_entries:
        spot_id = entry["spot_id"]
        existing_spot_id = entry["existing_spot_id"]
        record = entry["record"]
        loc = entry["loc"]
        ident = record["identity"]
        prov = record["provenance"]
        name = ident["property_name"]

        accepted_imgs, blocked_imgs = evaluate_property_images(
            record["images"],
            property_id=spot_id,
            permissions=runtime.permissions,
            today=today,
        )
        report.images_accepted += len(accepted_imgs)
        report.images_blocked += len(blocked_imgs)
        if not accepted_imgs:
            report.image_stats["missing_for_eligible_properties"] += 1
        else:
            report.with_licensed_image_count += 1

        # Evidence-based verification scoring & mutually exclusive classification!
        verif = verify_and_score_candidate(record, loc, accepted_images_count=len(accepted_imgs))
        record["confidence"] = verif["score"]
        prov["confidence"] = verif["score"]
        prov["verification"] = verif

        if ident.get("official_website"):
            report.with_official_website_count += 1
        if ident.get("phone"):
            report.with_phone_count += 1
        if ident.get("email"):
            report.with_email_count += 1

        image_urls: list[str] = []
        manifest_rows: list[dict] = []
        if not dry_run and accepted_imgs and s3_client is not None:
            image_urls, manifest_rows, upload_skipped = upload_licensed_images_to_r2(
                accepted_imgs,
                spot_id=spot_id,
                property_name=name,
                address=ident.get("physical_address"),
                latitude=ident.get("latitude"),
                longitude=ident.get("longitude"),
                env=runtime,
                s3_client=s3_client,
                dry_run=False,
            )
            report.images_blocked += len(upload_skipped)

        # Build dry-run preview manifest rows so validation verifies photo_manifest schema even without R2!
        preview_manifest = manifest_rows if manifest_rows else [
            build_photo_manifest_row(
                spot_id=spot_id,
                key=f"spots/{spot_id}/{i + 1}.webp",
                property_name=name,
                address=ident.get("physical_address"),
                latitude=ident.get("latitude"),
                longitude=ident.get("longitude"),
                gallery_pos=i,
                size_bytes=0,
                content_hash=img.get("content_hash"),
                image_meta=img,
            )
            for i, img in enumerate(accepted_imgs)
        ]

        spot_row = build_unclaimedspot_row(record, spot_id=spot_id, image_urls=image_urls)
        details_row = build_spot_details_row(record, spot_id=spot_id)
        schema_errs = validate_radaa_bundle(spot_row, details_row, preview_manifest)
        if schema_errs:
            report.payload_validation_failures += 1
            if len(report.payload_validation_samples) < 30:
                report.payload_validation_samples.append({
                    "spot_id": spot_id,
                    "property_name": name,
                    "errors": schema_errs,
                })

        action = "dry_run_preview" if dry_run else ("update" if existing_spot_id else "insert")
        if existing_spot_id:
            report.update_record_candidates += 1
        else:
            report.new_record_candidates += 1

        # Never write schema-invalid or uncertain/rejected records in live mode.
        if not dry_run and sb_client is not None and not schema_errs and verif["tier"] in {TIER_VERIFIED, TIER_INCOMPLETE}:
            sb_client.upsert_spot_bundle(spot_row, details_row, manifest_rows, existing_spot_id=existing_spot_id)
            if existing_spot_id:
                report.updated_count += 1
            else:
                report.inserted_count += 1

        website_enriched = False
        report.candidates_ingested_count += 1
        report.enriched_count = report.actual_website_enrichment_count

        reg_key = loc["region"] or "unresolved"
        prov_key = prov.get("source_provider") or SOURCE_PROVIDER_MANUAL
        primary_cat = record["primary_category"]

        if verif["tier"] == TIER_VERIFIED:
            report.verified_count += 1
            self_bump = "verified"
        elif verif["tier"] == TIER_INCOMPLETE:
            report.incomplete_candidates_count += 1
            self_bump = "incomplete"
        else:
            report.uncertain_count += 1
            self_bump = "uncertain"
            if len(report.uncertain_samples) < 50:
                report.uncertain_samples.append({
                    "property_name": name,
                    "region": reg_key,
                    "score": verif["score"],
                    "conflicts": verif["conflicts"],
                    "warnings": verif["warnings"],
                    "source_url": prov.get("source_url"),
                })

        report._bump_region(reg_key, self_bump)
        report._bump_category(primary_cat, self_bump)
        if accepted_imgs:
            report._bump_region(reg_key, "with_image")
            report._bump_category(primary_cat, "with_image")
        if ident.get("official_website"):
            report._bump_region(reg_key, "with_website")
            report._bump_category(primary_cat, "with_website")
        if ident.get("phone"):
            report._bump_region(reg_key, "with_phone")
        if loc.get("boundary_edge"):
            report._bump_region(reg_key, "boundary_edge")

        report.verified_by_region[reg_key] = report.verified_by_region.get(reg_key, 0) + 1
        report.verified_by_source[prov_key] = report.verified_by_source.get(prov_key, 0) + 1

        # Record processed source keys into checkpoint for idempotent resumption.
        for sk in entry["source_keys"]:
            ckpt.processed_source_keys.add(sk)

        known_spots.append(spot_row)
        report.records_preview.append({
            "spot_id": spot_id,
            "property_name": name,
            "source_provider": prov_key,
            "source_url": prov.get("source_url"),
            "merged_sources": sorted({s.get("source_provider") for s in prov.get("merged_sources") or [] if s.get("source_provider")}),
            "primary_category": primary_cat,
            "extra_categories": record["extra_categories"],
            "region": loc["region"],
            "area": loc["area"],
            "county": loc.get("county"),
            "polygon_county": loc.get("polygon_county"),
            "distance_to_border_m": loc.get("distance_to_border_m"),
            "boundary_edge": bool(loc.get("boundary_edge")),
            "geo_conflict": bool(loc.get("geo_conflict")),
            "anchor_name": loc["anchor_name"],
            "match_precision": loc["match_precision"],
            "latitude": ident.get("latitude"),
            "longitude": ident.get("longitude"),
            "official_website": ident.get("official_website"),
            "phone": ident.get("phone"),
            "email": ident.get("email"),
            "wikidata_qid": prov.get("wikidata_qid"),
            "verification_tier": verif["tier"],
            "confidence": verif["score"],
            "evidence": verif["evidence"],
            "conflicts": verif["conflicts"],
            "warnings": verif["warnings"],
            "record_intent": "update" if existing_spot_id else "new",
            "schema_valid": len(schema_errs) == 0,
            "schema_errors": schema_errs,
            "stage": "website_enrichment" if website_enriched else "candidate_ingestion",
            "website_enriched": website_enriched,
            "action": action,
            "accepted_images": len(accepted_imgs),
            "blocked_images": len(blocked_imgs),
            "licensed_image_attributions": [
                {
                    "original_image_url": img.get("image_url"),
                    "source_url": img.get("source_url"),
                    "licence": img.get("permission_reference"),
                    "photographer": img.get("photographer"),
                    "attribution_requirement": img.get("attribution_requirement"),
                    "content_hash": img.get("content_hash"),
                }
                for img in accepted_imgs
            ],
            "description_blocked_for_rights": prov["description_blocked_for_rights"],
            "merged_fields": sorted(set(entry["merged_fields"])),
            "field_provenance": prov.get("field_provenance") or {},
        })

    ckpt.runs_completed += 1
    if ckpt.path:
        ckpt.save()

    report.http_stats = http.stats.to_dict()
    report.checkpoint_state = {
        "checkpoint_file": str(ckpt.path) if ckpt.path else None,
        "osm_region_offsets": dict(sorted(ckpt.osm_region_offsets.items())),
        "wikidata_offset": ckpt.wikidata_offset,
        "processed_source_keys_count": len(ckpt.processed_source_keys),
        "seen_image_sha1s_count": len(ckpt.seen_image_sha1s),
        "runs_completed": ckpt.runs_completed,
    }
    report.finished_at = now_iso()
    return report


# --------------------------------------------------------------------------- CLI


def _load_candidates_file(path: str) -> list[dict]:
    file_path = Path(path)
    if not file_path.is_file():
        raise FileNotFoundError(f"Candidates file not found: {file_path}")
    data = json.loads(file_path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        return data
    if isinstance(data, dict) and isinstance(data.get("properties"), list):
        return data["properties"]
    raise ValueError("Candidates JSON must be a list of property objects or {\"properties\": [...]}.")


def _create_r2_client(env: RuntimeEnvConfig) -> Any:
    import boto3

    return boto3.client(
        "s3",
        endpoint_url=f"https://{env.r2_account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=env.r2_access_key_id,
        aws_secret_access_key=env.r2_secret_access_key,
        region_name="auto",
    )


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="RADAA Timbuktu Kenya accommodation discovery & enrichment seeder")
    parser.add_argument("--mode", choices=("dry-run", "discover", "enrich", "extract"), default="dry-run")
    parser.add_argument("--input", dest="input_file", default="", help="Path to manually supplied JSON candidate file")
    parser.add_argument("--timbuktu-refs", dest="timbuktu_refs_file", default="", help="Optional JSON file of supplied Timbuktu property & image metadata references (marked awaiting_permission while gates are closed)")
    parser.add_argument("--manual-urls", nargs="*", default=[], help="Manually supplied property reference URLs")
    parser.add_argument("--region", choices=sorted(VALID_REGIONS), default=None)
    parser.add_argument("--csv", dest="csv_path", default=None, help="Optional path override for institutions.csv")
    parser.add_argument("--output-report", default="", help="Write JSON run report to this file path")
    parser.add_argument("--output-summary", default="", help="Write Markdown execution summary to this file path")
    parser.add_argument("--checkpoint", default="", help="Path to persistent JSON checkpoint file for resumable/idempotent runs")
    parser.add_argument("--resume", action="store_true", help="Resume offsets and skip already-processed source keys from --checkpoint")
    parser.add_argument("--reset-checkpoint", action="store_true", help="Reset checkpoint state before running")
    parser.add_argument("--max-daily-properties", type=int, default=None)
    parser.add_argument("--max-daily-requests", type=int, default=None)
    parser.add_argument("--sources", choices=("approved", "osm", "wikidata", "none"), default="approved",
                        help="Automated discovery sources to run (default: approved = OSM + Wikidata + Commons license check)")
    parser.add_argument("--auto-discover", action="store_true", help="Force automated discovery even if manual candidates are supplied")
    parser.add_argument("--no-auto-discover", action="store_true", help="Disable automated discovery for this run")
    parser.add_argument("--include-timbuktu", action="store_true", help="Attempt gated Timbuktu directory check (blocked unless all env flags pass)")
    parser.add_argument("--per-region-limit", type=int, default=80, help="Max Overpass elements fetched per RADAA region")
    parser.add_argument("--tiles-per-axis", type=int, default=1, help="Sub-bbox grid tiling per region for large Overpass pulls (1=no split, 2=2x2)")
    parser.add_argument("--image-search-limit", type=int, default=20, help="Max Wikimedia Commons property-name searches per run")
    parser.add_argument("--enable", action="store_true", help="Turn dedicated kill switch ON before non-dry-run")
    parser.add_argument("--stop", action="store_true", help="Turn dedicated kill switch OFF and exit immediately")
    args = parser.parse_args(argv)

    if args.max_daily_properties is not None:
        os.environ["TIMBUKTU_MAX_DAILY_PROPERTIES"] = str(max(0, args.max_daily_properties))
    if args.max_daily_requests is not None:
        os.environ["TIMBUKTU_MAX_DAILY_REQUESTS"] = str(max(0, args.max_daily_requests))

    env = RuntimeEnvConfig.from_env()

    if args.stop:
        if not env.supabase_url or not env.supabase_service_role_key:
            print("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for --stop", file=sys.stderr)
            return 1
        return stop_accommodation_seeder(SupabaseClient(env.supabase_url, env.supabase_service_role_key))

    candidates: list[dict] = []
    if args.input_file:
        candidates.extend(_load_candidates_file(args.input_file))
    if args.manual_urls:
        candidates.extend(TimbuktuSourceAdapter(env.permissions).build_manual_url_candidates(args.manual_urls))

    manual_supplied = bool(candidates)
    if args.sources == "approved":
        selected_sources: set[str] = {"osm", "wikidata", "google_places"}
    elif args.sources == "osm":
        selected_sources = {"osm"}
    elif args.sources == "wikidata":
        selected_sources = {"wikidata"}
    else:
        selected_sources = set()

    auto_discover = (
        not args.no_auto_discover
        and bool(selected_sources)
        and (args.auto_discover or (args.mode in {"dry-run", "discover"} and not manual_supplied))
    )

    checkpoint = CheckpointStore.load(
        args.checkpoint or None,
        reset=bool(args.reset_checkpoint or (args.checkpoint and not args.resume)),
    )

    sb_client: Optional[SupabaseClient] = None
    s3_client: Any = None
    if args.mode != "dry-run":
        if not env.supabase_url or not env.supabase_service_role_key:
            print("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for non-dry-run mode", file=sys.stderr)
            return 1
        sb_client = SupabaseClient(env.supabase_url, env.supabase_service_role_key)
        if args.enable:
            sb_client.set_switch(True)
        if not sb_client.switch_enabled():
            print(f"{KILL_SWITCH_KEY} is false; exiting without making changes.")
            return 0
        if env.r2_account_id and env.r2_access_key_id and env.r2_secret_access_key and env.r2_public_base:
            s3_client = _create_r2_client(env)

    timbuktu_refs: list[dict] = []
    if args.timbuktu_refs_file:
        timbuktu_refs = _load_candidates_file(args.timbuktu_refs_file)

    report = run_pipeline(
        mode=args.mode,
        candidates=candidates,
        region=args.region,
        csv_path=args.csv_path,
        env=env,
        sb_client=sb_client,
        s3_client=s3_client,
        auto_discover=auto_discover,
        sources=selected_sources,
        include_timbuktu=args.include_timbuktu,
        per_region_limit=max(10, args.per_region_limit),
        image_search_limit=max(0, args.image_search_limit),
        checkpoint=checkpoint,
        tiles_per_axis=max(1, min(3, args.tiles_per_axis)),
        timbuktu_references=timbuktu_refs,
    )
    payload = report.to_dict()

    if sb_client is not None:
        try:
            sb_client.insert_run_log({
                "mode": report.mode,
                "region": report.region,
                "started_at": report.started_at,
                "finished_at": report.finished_at,
                "permission_gate_state": report.permission_gate_state,
                "discovered_count": report.discovered_count,
                "enriched_count": report.actual_website_enrichment_count,
                "inserted_count": report.inserted_count,
                "updated_count": report.updated_count,
                "duplicate_count": report.duplicate_count,
                "skipped_count": report.skipped_count,
                "images_accepted": report.images_accepted,
                "images_blocked": report.images_blocked,
                "error_count": len(report.errors),
                "report": payload,
                "note": "; ".join(report.errors)[:300] if report.errors else None,
            })
        except Exception as exc:  # noqa: BLE001
            print(f"[timbuktu-seeder] WARN could not write accommodation_seed_runs log: {exc}", file=sys.stderr)

    rendered = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.output_report:
        out_path = Path(args.output_report)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered + "\n", encoding="utf-8")
    if args.output_summary:
        sum_path = Path(args.output_summary)
        sum_path.parent.mkdir(parents=True, exist_ok=True)
        sum_path.write_text(generate_markdown_summary(payload), encoding="utf-8")
    print(rendered)
    return 1 if report.errors else 0


if __name__ == "__main__":
    sys.exit(main())
