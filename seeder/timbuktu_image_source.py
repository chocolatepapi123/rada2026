"""
Dedicated, independently permission-gated Timbuktu Travel property & image
source adapter for RADAA's accommodation discovery pipeline.

COMPLIANCE STATUS (verified 2026-12-30):
  - `https://www.timbuktutravel.com/robots.txt` -> HTTP 200 (Disallow: /cdn-cgi/)
  - `https://trips.timbuktutravel.com/robots.txt` -> HTTP 200 (Disallow: */clkn/*, */clkg/*)
  - Legal/media governance: Timbuktu Travel shares corporate roots & legal
    infrastructure with Waybird Inc. (waybird.com). Property photographs are a
    mix of accommodation-partner-supplied media, third-party licensed images,
    and Timbuktu/Waybird-curated assets (e.g. assets.waybird.com /
    assets.timbuktutravel.com). No open license (CC0/CC-BY/CC-BY-SA/PD) and no
    public self-service API exist for commercial image reuse.
  - THEREFORE: Automated Timbuktu extraction and image reuse remain STRICTLY
    DISABLED by default. All six existing permission gates in
    `seeder/timbuktu_config.py` remain untouched and closed.

When permission is unavailable:
  - Never scrapes restricted pages, bypasses protections, or downloads/rehosts
    images into Cloudflare R2.
  - Records publicly supplied property and source-page references only.
  - Marks every referenced Timbuktu photograph as `awaiting_permission`
    (`licence_status='pending'`) so it is never displayed or reused in RADAA.

When explicit written permission is obtained in the future:
  - Requires ALL six existing Timbuktu permission gates AND
    `TIMBUKTU_ALLOW_IMAGES=true` AND per-image rights metadata
    (`permission_reference`, `copyright_owner`, `permitted_usage_scope`).
  - Performs strict multi-signal property matching (never name alone),
    cross-source duplicate detection (Timbuktu / official websites / Wikimedia
    Commons), image quality validation, and full provenance preservation.
"""
from __future__ import annotations

import html
import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from timbuktu_config import (
    ALLOWED_IMAGE_MIMES,
    LICENCE_LICENSED,
    LICENCE_PENDING,
    LICENCE_RESTRICTED,
    MAX_IMAGE_ASPECT_RATIO,
    MIN_IMAGE_ASPECT_RATIO,
    MIN_IMAGE_HEIGHT_PX,
    MIN_IMAGE_WIDTH_PX,
    PERMITTED_R2_SCOPES,
    SOURCE_PROVIDER_TIMBUKTU,
    SourcePermissionConfig,
    is_timbuktu_url,
    normalize_website_host,
    validate_public_http_url,
)

# --------------------------------------------------------------------------- compliance snapshot

TIMBUKTU_AFFILIATED_HOSTS = frozenset({
    "timbuktutravel.com",
    "www.timbuktutravel.com",
    "trips.timbuktutravel.com",
    "assets.timbuktutravel.com",
    "waybird.com",
    "www.waybird.com",
    "assets.waybird.com",
})

PERMISSION_STATUS_AWAITING = "awaiting_permission"
PERMISSION_STATUS_AUTHORIZED = "authorized"
PERMISSION_STATUS_BLOCKED = "blocked_policy"

OWNERSHIP_TIMBUKTU = "timbuktu_owned"
OWNERSHIP_PARTNER = "accommodation_partner_supplied"
OWNERSHIP_THIRD_PARTY = "third_party_licensed"
OWNERSHIP_UNKNOWN = "unknown"
VALID_OWNERSHIP_CATEGORIES = frozenset({
    OWNERSHIP_TIMBUKTU,
    OWNERSHIP_PARTNER,
    OWNERSHIP_THIRD_PARTY,
    OWNERSHIP_UNKNOWN,
})

TIMBUKTU_RIGHTS_ASSESSMENT: dict[str, Any] = {
    "checked_at": "2026-12-30",
    "website": "https://www.timbuktutravel.com/",
    "trips_subdomain": "https://trips.timbuktutravel.com/",
    "affiliated_platform": "https://www.waybird.com/ (Waybird Inc.)",
    "robots_txt": {
        "www": {"status": 200, "disallow": ["/cdn-cgi/"], "sitemap": "https://www.timbuktutravel.com/sitemap.xml"},
        "trips": {"status": 200, "disallow": ["*/clkn/*", "*/clkg/*"]},
        "grants_image_reuse_rights": False,
    },
    "open_license_found": False,
    "public_api_available": False,
    "image_ownership_model": (
        "Mixed: accommodation-partner-supplied photos, third-party licensed media, "
        "and Timbuktu/Waybird-curated assets (assets.waybird.com / assets.timbuktutravel.com)."
    ),
    "permission_granted": False,
    "default_action": "keep_disabled_record_reference_only_mark_images_awaiting_permission",
}

_GENERIC_BOOKING_HOSTS = frozenset({
    "booking.com", "tripadvisor.com", "tripadvisor.co.uk", "expedia.com",
    "hotels.com", "airbnb.com", "agoda.com", "facebook.com", "instagram.com",
    "twitter.com", "x.com", "timbuktutravel.com", "trips.timbuktutravel.com",
    "waybird.com", "wikipedia.org", "wikidata.org", "openstreetmap.org",
})

_GENERIC_NAME_STOPWORDS = frozenset({
    "the", "and", "of", "in", "at", "by", "on", "for", "a", "an",
    "hotel", "hotels", "lodge", "lodges", "resort", "resorts", "inn",
    "guest", "house", "guesthouse", "suites", "suite", "apartments", "apartment",
    "villa", "villas", "camp", "camps", "hostel", "motel", "manor", "boutique",
    "nairobi", "kenya", "kiambu", "kajiado", "machakos", "africa", "east",
})

_GENERIC_IMAGE_STEMS = frozenset({
    "image", "img", "photo", "picture", "cover", "hero", "banner", "main",
    "default", "thumb", "thumbnail", "exterior", "interior", "room", "suite",
    "pool", "lodge", "hotel", "resort", "gallery", "untitled", "download",
    "1", "2", "3", "01", "02", "03", "dsc", "img001", "file",
})

_BAD_IMAGE_TOKENS = (
    "logo", "icon", "map", "flag", "diagram", "chart", "menu", "receipt",
    "invoice", "watermark", "placeholder", "avatar", "headshot", "coat of arms",
    "floor plan", "blueprint", "sprite", "pixel", "tracking", "badge",
)

_TRACKING_QUERY_PARAMS = frozenset({
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "fbclid", "gclid", "mc_eid", "ref", "w", "h", "width", "height", "q",
    "quality", "fit", "auto", "dpr", "fm", "crop", "s", "v", "ver",
})

_IMG_TAG_RE = re.compile(r"<img\b([^>]+)>", re.I | re.S)
_ATTR_RE = re.compile(r'([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s"\'>]+))')
_OG_IMAGE_RE = re.compile(
    r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
    re.I,
)
_OG_TITLE_RE = re.compile(
    r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']',
    re.I,
)


class TimbuktuImagePermissionError(PermissionError):
    """Raised whenever Timbuktu image extraction is attempted without all required permissions."""


# --------------------------------------------------------------------------- URL & permission helpers


def is_timbuktu_or_affiliated_url(url: Optional[str]) -> bool:
    """Detect Timbuktu Travel and affiliated Waybird domains/asset CDNs."""
    if not url or not isinstance(url, str):
        return False
    if is_timbuktu_url(url):
        return True
    try:
        host = (urlparse(url.strip()).hostname or "").strip().lower().rstrip(".")
    except ValueError:
        return False
    return (
        host in TIMBUKTU_AFFILIATED_HOSTS
        or host.endswith(".timbuktutravel.com")
        or host.endswith(".waybird.com")
    )


def timbuktu_image_extraction_blockers(permissions: SourcePermissionConfig) -> list[str]:
    """
    Combine ALL SIX existing Timbuktu permission gates (unchanged in
    `timbuktu_config.py`) with the independent image reuse gate
    `TIMBUKTU_ALLOW_IMAGES`.
    """
    blockers = list(permissions.automated_extraction_blockers())
    if not permissions.allow_timbuktu_images:
        blockers.append("TIMBUKTU_ALLOW_IMAGES is false (Timbuktu image reuse disabled)")
    return blockers


def can_extract_timbuktu_images(permissions: SourcePermissionConfig) -> bool:
    return len(timbuktu_image_extraction_blockers(permissions)) == 0


def _clean_str(value: Any) -> Optional[str]:
    if value is None:
        return None
    s = " ".join(str(value).split()).strip()
    return s or None


def _clean_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        f = float(value)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _clean_int(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _norm_text(text: Optional[str]) -> str:
    if not text:
        return ""
    return " ".join(re.sub(r"[^a-z0-9\s]", " ", text.lower()).split())


def _distinctive_tokens(name: Optional[str]) -> set[str]:
    return {t for t in _norm_text(name).split() if len(t) >= 2 and t not in _GENERIC_NAME_STOPWORDS}


def _norm_phone(phone: Optional[str]) -> Optional[str]:
    if not phone:
        return None
    digits = re.sub(r"\D", "", str(phone))
    if digits.startswith("254") and len(digits) >= 10:
        digits = digits[3:]
    digits = digits.lstrip("0")
    if len(digits) < 7:
        return None
    return digits


def _non_generic_host(url: Optional[str]) -> Optional[str]:
    host = normalize_website_host(url)
    if not host or host in _GENERIC_BOOKING_HOSTS:
        return None
    if host.endswith(".timbuktutravel.com") or host.endswith(".waybird.com"):
        return None
    return host


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


# --------------------------------------------------------------------------- image quality validation


def validate_timbuktu_image_quality(image_meta: dict[str, Any]) -> tuple[bool, str]:
    """
    Validate URL safety, MIME type, raster dimensions, aspect ratio, and
    non-photo filename tokens before any Timbuktu image may be accepted or
    staged for authorized reuse.
    """
    url = _clean_str(image_meta.get("original_image_url") or image_meta.get("image_url"))
    if not url:
        return False, "missing_image_url"
    ok_url, url_reason = validate_public_http_url(url, resolve_dns=False)
    if not ok_url:
        return False, f"invalid_image_url:{url_reason}"

    parsed = urlparse(url)
    path_low = parsed.path.lower()
    if any(path_low.endswith(ext) for ext in (".svg", ".gif", ".ico", ".bmp", ".tif", ".tiff")):
        return False, f"disallowed_image_extension:{path_low.rsplit('.', 1)[-1]}"

    mime = (_clean_str(image_meta.get("mime")) or "").lower()
    if mime and mime not in ALLOWED_IMAGE_MIMES:
        return False, f"disallowed_mime:{mime}"

    width = _clean_int(image_meta.get("width"))
    height = _clean_int(image_meta.get("height"))
    if width is not None and height is not None and width > 0 and height > 0:
        if width < MIN_IMAGE_WIDTH_PX or height < MIN_IMAGE_HEIGHT_PX:
            return False, f"dimensions_too_small:{width}x{height}"
        aspect = width / height
        if not (MIN_IMAGE_ASPECT_RATIO <= aspect <= MAX_IMAGE_ASPECT_RATIO):
            return False, f"bad_aspect_ratio:{aspect:.2f}"

    blob = " ".join([
        path_low.replace("_", " ").replace("-", " "),
        (_clean_str(image_meta.get("alt")) or "").lower(),
        (_clean_str(image_meta.get("caption")) or "").lower(),
    ])
    for tok in _BAD_IMAGE_TOKENS:
        if tok in blob:
            return False, f"non_photo_asset:{tok}"
    return True, "ok"


# --------------------------------------------------------------------------- cross-source image deduplication


def canonicalize_image_url(url: Optional[str]) -> Optional[str]:
    """Canonicalize an image URL by removing fragments and resizing/tracking query params."""
    if not url or not isinstance(url, str):
        return None
    raw = url.strip()
    if not raw:
        return None
    try:
        parsed = urlparse(raw)
    except ValueError:
        return None
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        return None
    scheme = "https"
    host = parsed.netloc.lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    path = re.sub(r"/+", "/", parsed.path).rstrip("/")
    kept_params = sorted(
        (k.lower(), v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in _TRACKING_QUERY_PARAMS
    )
    query = urlencode(kept_params)
    return urlunparse((scheme, host, path, "", query, ""))


def _image_stem(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    try:
        filename = urlparse(url).path.rsplit("/", 1)[-1]
    except ValueError:
        return None
    stem = filename.rsplit(".", 1)[0].lower()
    stem = re.sub(r"[^a-z0-9]+", "_", stem).strip("_")
    # Strip trailing resize suffixes such as _1200x800 or _large
    stem = re.sub(r"(_\d{2,5}x\d{2,5}|_thumb|_small|_medium|_large|_scaled)$", "", stem)
    if len(stem) < 6 or stem in _GENERIC_IMAGE_STEMS:
        return None
    return stem


class CrossSourceImageDeduper:
    """
    Detect duplicate accommodation photographs across Timbuktu Travel,
    official property websites, and Wikimedia Commons.
    """

    def __init__(self, existing_sha1s: Optional[set[str]] = None):
        self._by_sha1: dict[str, dict[str, Any]] = {}
        self._by_url: dict[str, dict[str, Any]] = {}
        self._by_stem_dim: dict[tuple[str, int, int], dict[str, Any]] = {}
        for h in existing_sha1s or set():
            if h:
                self._by_sha1[str(h).strip().lower()] = {"source_provider": "checkpoint", "match_basis": "content_hash"}

    def register_existing_image(self, image_meta: dict[str, Any], *, source_provider: Optional[str] = None) -> None:
        ref = {
            "source_provider": source_provider or image_meta.get("source_provider") or image_meta.get("source_name") or "unknown",
            "original_image_url": image_meta.get("original_image_url") or image_meta.get("image_url"),
            "source_page_url": image_meta.get("source_page_url") or image_meta.get("source_url"),
            "property_name": image_meta.get("property_name"),
        }
        sha1 = (_clean_str(image_meta.get("content_hash")) or "").lower()
        if sha1:
            self._by_sha1.setdefault(sha1, ref)
        canon = canonicalize_image_url(ref["original_image_url"])
        if canon:
            self._by_url.setdefault(canon, ref)
        stem = _image_stem(ref["original_image_url"])
        w = _clean_int(image_meta.get("width"))
        h = _clean_int(image_meta.get("height"))
        if stem and w and h:
            self._by_stem_dim.setdefault((stem, w, h), ref)

    def check_and_register(
        self,
        image_meta: dict[str, Any],
        *,
        source_provider: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """
        Return duplicate match metadata if already seen in Timbuktu, official
        property websites, or Wikimedia Commons; otherwise register and return None.
        """
        url = image_meta.get("original_image_url") or image_meta.get("image_url")
        sha1 = (_clean_str(image_meta.get("content_hash")) or "").lower()
        if sha1 and sha1 in self._by_sha1:
            return {**self._by_sha1[sha1], "match_basis": "content_hash"}

        canon = canonicalize_image_url(url)
        if canon and canon in self._by_url:
            return {**self._by_url[canon], "match_basis": "canonical_url"}

        stem = _image_stem(url)
        w = _clean_int(image_meta.get("width"))
        h = _clean_int(image_meta.get("height"))
        if stem and w and h and (stem, w, h) in self._by_stem_dim:
            return {**self._by_stem_dim[(stem, w, h)], "match_basis": "filename_stem_and_dimensions"}

        self.register_existing_image(image_meta, source_provider=source_provider)
        return None


# --------------------------------------------------------------------------- strict multi-signal property matching


def match_timbuktu_to_candidate(
    timbuktu_prop: dict[str, Any],
    candidate: dict[str, Any],
    *,
    max_distance_m: float = 250.0,
    conflict_distance_m: float = 1000.0,
) -> dict[str, Any]:
    """
    Strictly match a Timbuktu property record to a RADAA candidate using
    property name PLUS at least one independent corroborating signal
    (official website host, coordinate proximity, matching phone, or matching
    area/town within the same county/region).

    NEVER matches on property name similarity alone.
    """
    t_name = _clean_str(timbuktu_prop.get("property_name") or timbuktu_prop.get("name"))
    c_name = _clean_str(candidate.get("property_name") or candidate.get("name"))
    if not t_name or not c_name:
        return {"matched": False, "confidence": 0.0, "signals": [], "reason": "missing_property_name"}

    t_norm = _norm_text(t_name)
    c_norm = _norm_text(c_name)
    t_toks = _distinctive_tokens(t_name)
    c_toks = _distinctive_tokens(c_name)

    exact_name = bool(t_norm and t_norm == c_norm)
    overlap = len(t_toks & c_toks) / max(1, min(len(t_toks), len(c_toks))) if (t_toks and c_toks) else 0.0
    name_ok = exact_name or (bool(t_toks and c_toks) and overlap >= 0.75)

    signals: list[str] = []
    if exact_name:
        signals.append("exact_property_name")
    elif name_ok:
        signals.append(f"distinctive_name_overlap:{overlap:.2f}")

    # Hard geographic conflict checks first
    t_lat, t_lng = _clean_float(timbuktu_prop.get("latitude")), _clean_float(timbuktu_prop.get("longitude"))
    c_lat, c_lng = _clean_float(candidate.get("latitude")), _clean_float(candidate.get("longitude"))
    distance_m: Optional[float] = None
    if t_lat is not None and t_lng is not None and c_lat is not None and c_lng is not None:
        distance_m = _haversine_m(t_lat, t_lng, c_lat, c_lng)
        if distance_m > conflict_distance_m:
            return {
                "matched": False,
                "confidence": 0.0,
                "signals": signals,
                "distance_m": round(distance_m, 1),
                "reason": "coordinate_conflict",
            }

    t_county = _norm_text(_clean_str(timbuktu_prop.get("county"))).replace(" county", "")
    c_county = _norm_text(_clean_str(candidate.get("county") or candidate.get("polygon_county"))).replace(" county", "")
    if t_county and c_county and t_county != c_county:
        return {
            "matched": False,
            "confidence": 0.0,
            "signals": signals,
            "reason": "county_conflict",
        }

    # Independent corroborating signals
    corroborating: list[str] = []

    t_host = _non_generic_host(timbuktu_prop.get("official_website") or timbuktu_prop.get("website"))
    c_host = _non_generic_host(candidate.get("official_website") or candidate.get("website"))
    if t_host and c_host and t_host == c_host:
        corroborating.append("official_website_host_match")

    t_phone = _norm_phone(timbuktu_prop.get("phone"))
    c_phone = _norm_phone(candidate.get("phone"))
    if t_phone and c_phone and t_phone == c_phone:
        corroborating.append("phone_match")

    if distance_m is not None and distance_m <= max_distance_m:
        corroborating.append(f"coordinate_proximity:{round(distance_m, 1)}m")

    t_area = _norm_text(_clean_str(timbuktu_prop.get("area") or timbuktu_prop.get("town")))
    c_area = _norm_text(_clean_str(candidate.get("area") or candidate.get("neighborhood") or candidate.get("town")))
    t_region = _clean_str(timbuktu_prop.get("region"))
    c_region = _clean_str(candidate.get("region") or candidate.get("source_region"))
    same_county_or_region = bool(
        (t_county and c_county and t_county == c_county)
        or (t_region and c_region and t_region == c_region)
    )
    if t_area and c_area and t_area == c_area and (same_county_or_region or not (t_county and c_county)):
        corroborating.append(f"area_match:{t_area}")

    if not name_ok:
        # Only allow non-name match when BOTH official website host AND close coordinates match.
        if "official_website_host_match" in corroborating and any(s.startswith("coordinate_proximity:") for s in corroborating):
            return {
                "matched": True,
                "confidence": 0.9,
                "signals": corroborating,
                "distance_m": round(distance_m, 1) if distance_m is not None else None,
                "reason": "matched_website_and_coordinates",
            }
        return {"matched": False, "confidence": 0.0, "signals": signals + corroborating, "reason": "name_mismatch"}

    # HARD REQUIREMENT: never associate Timbuktu records/photos on name similarity alone!
    if not corroborating:
        return {
            "matched": False,
            "confidence": 0.35 if exact_name else 0.2,
            "signals": signals,
            "reason": "name_similarity_alone_disallowed",
        }

    score = 0.45 if exact_name else 0.35
    if "official_website_host_match" in corroborating:
        score += 0.35
    if any(s.startswith("coordinate_proximity:") for s in corroborating):
        score += 0.30
    if "phone_match" in corroborating:
        score += 0.20
    if any(s.startswith("area_match:") for s in corroborating):
        score += 0.15
    score = round(min(1.0, score), 2)

    return {
        "matched": True,
        "confidence": score,
        "signals": signals + corroborating,
        "distance_m": round(distance_m, 1) if distance_m is not None else None,
        "reason": "matched_multi_signal",
    }


def match_timbuktu_records_to_candidates(
    timbuktu_prop: dict[str, Any],
    candidates: list[dict[str, Any]],
) -> tuple[Optional[dict[str, Any]], dict[str, Any]]:
    """Return the highest-confidence valid multi-signal match among RADAA candidates."""
    best_cand: Optional[dict[str, Any]] = None
    best_result: dict[str, Any] = {"matched": False, "confidence": 0.0, "signals": [], "reason": "no_candidates"}
    for cand in candidates:
        res = match_timbuktu_to_candidate(timbuktu_prop, cand)
        if res["matched"] and res["confidence"] > best_result.get("confidence", 0.0):
            best_cand = cand
            best_result = res
        elif not best_cand and res.get("confidence", 0.0) > best_result.get("confidence", 0.0):
            best_result = res
    return best_cand, best_result


# --------------------------------------------------------------------------- image metadata record builder


def build_timbuktu_image_record(
    raw_image: dict[str, Any],
    *,
    property_name: str,
    source_page_url: str,
    permissions: SourcePermissionConfig,
    original_property_id: Optional[str] = None,
    match_result: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Build a provenance-rich Timbuktu image metadata record.

    If Timbuktu image reuse permission is NOT granted (default), this ALWAYS
    forces:
      - `licence_status = 'pending'`
      - `permission_status = 'awaiting_permission'`
      - `permitted_usage_scope = 'reference_only_awaiting_permission'`
      - `is_cover = False`
    so the image can never be displayed in RADAA or uploaded to Cloudflare R2.
    """
    original_url = _clean_str(raw_image.get("original_image_url") or raw_image.get("image_url") or raw_image.get("url")) or ""
    photographer = _clean_str(raw_image.get("photographer") or raw_image.get("creator"))
    copyright_owner = _clean_str(raw_image.get("copyright_owner"))
    ownership_raw = (_clean_str(raw_image.get("ownership_category")) or OWNERSHIP_UNKNOWN).lower()
    ownership = ownership_raw if ownership_raw in VALID_OWNERSHIP_CATEGORIES else OWNERSHIP_UNKNOWN
    licence_name = _clean_str(raw_image.get("licence_name") or raw_image.get("license"))
    licence_url = _clean_str(raw_image.get("licence_url"))
    permission_ref = _clean_str(raw_image.get("permission_reference"))
    requested_scope = (_clean_str(raw_image.get("permitted_usage_scope")) or "").lower().replace("-", "_").replace(" ", "_")

    # Determine effective permission status strictly against all gates + image metadata.
    authorized = (
        can_extract_timbuktu_images(permissions)
        and bool(permission_ref)
        and bool(copyright_owner)
        and requested_scope in PERMITTED_R2_SCOPES
    )

    if authorized:
        licence_status = LICENCE_LICENSED
        permission_status = PERMISSION_STATUS_AUTHORIZED
        effective_scope = requested_scope
    else:
        licence_status = LICENCE_PENDING
        permission_status = PERMISSION_STATUS_AWAITING
        effective_scope = "reference_only_awaiting_permission"

    attribution = _clean_str(raw_image.get("attribution_requirement"))
    if not attribution:
        parts = [f"Property: {property_name}"]
        if photographer:
            parts.append(f"Photographer/Creator: {photographer}")
        if copyright_owner:
            parts.append(f"Copyright: {copyright_owner}")
        parts.append(f"Source: Timbuktu Travel ({source_page_url})")
        if licence_name:
            parts.append(f"Licence: {licence_name}")
        else:
            parts.append(f"Permission status: {permission_status}")
        attribution = " | ".join(parts)

    return {
        "image_url": original_url,
        "original_image_url": original_url,
        "source_url": source_page_url,
        "source_page_url": source_page_url,
        "source_provider": SOURCE_PROVIDER_TIMBUKTU,
        "source_name": SOURCE_PROVIDER_TIMBUKTU,
        "property_name": property_name,
        "original_property_id": original_property_id or _clean_str(raw_image.get("original_property_id")),
        "image_category": _clean_str(raw_image.get("image_category")) or "general",
        "photographer": photographer,
        "creator": photographer,
        "copyright_owner": copyright_owner,
        "ownership_category": ownership,
        "licence_name": licence_name,
        "licence_url": licence_url,
        "licence_status": licence_status,
        "permission_status": permission_status,
        "permission_reference": permission_ref,
        "permitted_usage_scope": effective_scope,
        "attribution_requirement": attribution,
        "licence_expiry": _clean_str(raw_image.get("licence_expiry")),
        "content_hash": (_clean_str(raw_image.get("content_hash")) or "").lower() or None,
        "width": _clean_int(raw_image.get("width")),
        "height": _clean_int(raw_image.get("height")),
        "mime": _clean_str(raw_image.get("mime")),
        "match_confidence": match_result.get("confidence") if match_result else None,
        "match_signals": list(match_result.get("signals") or []) if match_result else [],
        "is_cover": False,  # Never auto-promote Timbuktu media to cover without authorized review.
        "reusable_in_radaa": authorized,
    }


# --------------------------------------------------------------------------- HTML metadata parser (authorized mode only)


def extract_image_metadata_from_html(page_html: str, *, source_page_url: str) -> list[dict[str, Any]]:
    """
    Conservatively extract image URLs and visible caption/creator metadata from
    an ALREADY-AUTHORIZED fetched Timbuktu page. Never downloads image bytes.
    """
    found: list[dict[str, Any]] = []
    seen: set[str] = set()

    for m in _OG_IMAGE_RE.finditer(page_html or ""):
        img_url = html.unescape(m.group(1)).strip()
        if img_url and img_url not in seen:
            seen.add(img_url)
            found.append({"original_image_url": img_url, "image_category": "exterior"})

    for m in _IMG_TAG_RE.finditer(page_html or ""):
        attrs = {}
        for am in _ATTR_RE.finditer(m.group(1)):
            attrs[am.group(1).lower()] = html.unescape(am.group(2) or am.group(3) or am.group(4) or "").strip()
        img_url = attrs.get("src") or attrs.get("data-src") or ""
        if not img_url or img_url.startswith("data:") or img_url in seen:
            continue
        ok, _ = validate_public_http_url(img_url, resolve_dns=False)
        if not ok:
            continue
        seen.add(img_url)
        found.append({
            "original_image_url": img_url,
            "alt": attrs.get("alt") or None,
            "width": _clean_int(attrs.get("width")),
            "height": _clean_int(attrs.get("height")),
            "source_page_url": source_page_url,
        })
    return found


# --------------------------------------------------------------------------- dedicated gated adapter


@dataclass
class TimbuktuImageResult:
    permission_granted: bool
    blockers: list[str] = field(default_factory=list)
    matched_references: list[dict[str, Any]] = field(default_factory=list)
    awaiting_permission_images: list[dict[str, Any]] = field(default_factory=list)
    authorized_images: list[dict[str, Any]] = field(default_factory=list)
    rejected_matches: list[dict[str, Any]] = field(default_factory=list)
    rejected_quality: list[dict[str, Any]] = field(default_factory=list)
    duplicate_images: list[dict[str, Any]] = field(default_factory=list)
    rights_assessment: dict[str, Any] = field(default_factory=lambda: dict(TIMBUKTU_RIGHTS_ASSESSMENT))

    def to_dict(self) -> dict[str, Any]:
        return {
            "permission_granted": self.permission_granted,
            "blockers": self.blockers,
            "matched_references_count": len(self.matched_references),
            "awaiting_permission_images_count": len(self.awaiting_permission_images),
            "authorized_images_count": len(self.authorized_images),
            "rejected_matches_count": len(self.rejected_matches),
            "rejected_quality_count": len(self.rejected_quality),
            "duplicate_images_count": len(self.duplicate_images),
            "matched_references": self.matched_references,
            "awaiting_permission_images": self.awaiting_permission_images,
            "authorized_images": self.authorized_images,
            "rejected_matches": self.rejected_matches,
            "rejected_quality": self.rejected_quality,
            "duplicate_images": self.duplicate_images,
            "rights_assessment": self.rights_assessment,
        }


class TimbuktuImageAdapter:
    """
    First-class, independently permission-gated adapter for Timbuktu Travel
    property references and accommodation photographs.

    - `register_source_references(...)` performs ZERO network requests and
      records supplied references safely with `permission_status='awaiting_permission'`.
    - `discover_property_images(...)` enforces ALL six existing Timbuktu
      permission gates PLUS `TIMBUKTU_ALLOW_IMAGES=true` and raises
      `TimbuktuImagePermissionError` if any gate is closed.
    """

    def __init__(
        self,
        permissions: SourcePermissionConfig,
        *,
        page_fetcher: Optional[Callable[[str], dict[str, Any]]] = None,
    ):
        self.permissions = permissions
        self._page_fetcher = page_fetcher

    def require_image_permission(self) -> None:
        blockers = timbuktu_image_extraction_blockers(self.permissions)
        if blockers:
            raise TimbuktuImagePermissionError(
                "Timbuktu image extraction is disabled. Blockers: " + "; ".join(blockers)
            )

    def register_source_references(
        self,
        timbuktu_records: list[dict[str, Any]],
        *,
        radaa_candidates: list[dict[str, Any]],
        deduper: Optional[CrossSourceImageDeduper] = None,
    ) -> TimbuktuImageResult:
        """
        Process supplied/permitted Timbuktu property & image metadata references
        with ZERO scraping, ZERO downloads, and ZERO R2 uploads.
        """
        blockers = timbuktu_image_extraction_blockers(self.permissions)
        result = TimbuktuImageResult(
            permission_granted=len(blockers) == 0,
            blockers=blockers,
        )
        img_deduper = deduper or CrossSourceImageDeduper()

        for rec in timbuktu_records:
            if not isinstance(rec, dict):
                continue
            prop_name = _clean_str(rec.get("property_name") or rec.get("name")) or ""
            source_page_url = _clean_str(rec.get("source_page_url") or rec.get("source_url")) or ""
            ok_src, src_reason = validate_public_http_url(source_page_url, resolve_dns=False)
            if not prop_name or not ok_src or not is_timbuktu_or_affiliated_url(source_page_url):
                result.rejected_matches.append({
                    "property_name": prop_name or None,
                    "source_page_url": source_page_url or None,
                    "reason": "invalid_timbuktu_source_reference" if ok_src else f"invalid_source_url:{src_reason}",
                })
                continue

            matched_cand, match_info = match_timbuktu_records_to_candidates(rec, radaa_candidates)
            if not matched_cand:
                result.rejected_matches.append({
                    "property_name": prop_name,
                    "source_page_url": source_page_url,
                    "reason": match_info.get("reason") or "no_multi_signal_match",
                    "signals": match_info.get("signals") or [],
                })
                continue

            ref_entry = {
                "timbuktu_property_name": prop_name,
                "matched_property_name": matched_cand.get("property_name") or matched_cand.get("name"),
                "matched_spot_id": matched_cand.get("spot_id") or matched_cand.get("id"),
                "source_provider": SOURCE_PROVIDER_TIMBUKTU,
                "source_page_url": source_page_url,
                "match_confidence": match_info["confidence"],
                "match_signals": match_info["signals"],
                "permission_status": PERMISSION_STATUS_AUTHORIZED if result.permission_granted else PERMISSION_STATUS_AWAITING,
            }
            result.matched_references.append(ref_entry)

            for raw_img in rec.get("images") or []:
                if not isinstance(raw_img, dict):
                    continue
                q_ok, q_reason = validate_timbuktu_image_quality(raw_img)
                if not q_ok:
                    result.rejected_quality.append({
                        "property_name": prop_name,
                        "original_image_url": raw_img.get("original_image_url") or raw_img.get("image_url"),
                        "source_page_url": source_page_url,
                        "reason": q_reason,
                    })
                    continue

                img_rec = build_timbuktu_image_record(
                    raw_img,
                    property_name=prop_name,
                    source_page_url=source_page_url,
                    permissions=self.permissions,
                    original_property_id=_clean_str(rec.get("original_property_id") or rec.get("timbuktu_id")),
                    match_result=match_info,
                )

                dup_hit = img_deduper.check_and_register(img_rec, source_provider=SOURCE_PROVIDER_TIMBUKTU)
                if dup_hit:
                    result.duplicate_images.append({
                        "property_name": prop_name,
                        "original_image_url": img_rec["original_image_url"],
                        "source_page_url": source_page_url,
                        "duplicate_of": dup_hit,
                    })
                    continue

                if img_rec["permission_status"] == PERMISSION_STATUS_AUTHORIZED and img_rec["licence_status"] == LICENCE_LICENSED:
                    result.authorized_images.append(img_rec)
                else:
                    result.awaiting_permission_images.append(img_rec)

        return result

    def discover_property_images(
        self,
        source_page_urls: list[str],
        *,
        radaa_candidates: list[dict[str, Any]],
        deduper: Optional[CrossSourceImageDeduper] = None,
    ) -> TimbuktuImageResult:
        """
        Authorized-only automated Timbuktu image discovery entry point.
        Strictly blocked unless ALL SIX existing permission gates AND
        `TIMBUKTU_ALLOW_IMAGES=true` are enabled.
        """
        self.require_image_permission()
        if not self._page_fetcher:
            raise TimbuktuImagePermissionError("No authorized Timbuktu page_fetcher configured.")

        extracted_records: list[dict[str, Any]] = []
        for url in source_page_urls:
            ok, reason = validate_public_http_url(url, resolve_dns=False)
            if not ok or not is_timbuktu_or_affiliated_url(url):
                continue
            page = self._page_fetcher(url)
            if not isinstance(page, dict):
                continue
            page_html = str(page.get("html") or "")
            prop_name = _clean_str(page.get("property_name"))
            if not prop_name:
                og_t = _OG_TITLE_RE.search(page_html)
                if og_t:
                    prop_name = _clean_str(html.unescape(og_t.group(1)).split("|")[0].split("-")[0])
            images = page.get("images")
            if images is None:
                images = extract_image_metadata_from_html(page_html, source_page_url=url)
            extracted_records.append({
                "property_name": prop_name,
                "source_page_url": url,
                "county": page.get("county"),
                "area": page.get("area"),
                "town": page.get("town"),
                "region": page.get("region"),
                "latitude": page.get("latitude"),
                "longitude": page.get("longitude"),
                "official_website": page.get("official_website"),
                "phone": page.get("phone"),
                "images": images,
            })

        return self.register_source_references(
            extracted_records,
            radaa_candidates=radaa_candidates,
            deduper=deduper,
        )
