"""
Configuration, permission gates, constants, and URL safety guards for the
RADAA Timbuktu Kenya Accommodation Discovery & Enrichment Seeder.

Automated extraction from Timbuktu Travel is DISABLED by default and cannot
run unless explicit permission flags, robots.txt/terms review markers, and
a documented authorization reference are supplied via environment variables.
"""
from __future__ import annotations

import ipaddress
import os
import socket
from dataclasses import dataclass, field
from datetime import date
from typing import Optional
from urllib.parse import urlparse

# --------------------------------------------------------------------------- provider references

TIMBUKTU_PRIMARY_URL = "https://trips.timbuktutravel.com/"
TIMBUKTU_ALT_URL = "https://www.timbuktutravel.com/"
TIMBUKTU_ALLOWED_HOSTS = frozenset({
    "trips.timbuktutravel.com",
    "www.timbuktutravel.com",
    "timbuktutravel.com",
})
SOURCE_PROVIDER_TIMBUKTU = "timbuktu_travel"
SOURCE_PROVIDER_MANUAL = "manual_submission"
SOURCE_PROVIDER_OFFICIAL = "official_property_website"
SOURCE_PROVIDER_OSM = "openstreetmap_overpass"
SOURCE_PROVIDER_WIKIDATA = "wikidata_sparql"
SOURCE_PROVIDER_WIKIMEDIA_COMMONS = "wikimedia_commons"
SOURCE_PROVIDER_GOOGLE_PLACES = "google_places_api"

APPROVED_AUTO_DISCOVERY_SOURCES = frozenset({
    SOURCE_PROVIDER_OSM,
    SOURCE_PROVIDER_WIKIDATA,
    SOURCE_PROVIDER_GOOGLE_PLACES,
})

ALL_KNOWN_SOURCE_PROVIDERS = frozenset({
    SOURCE_PROVIDER_TIMBUKTU,
    SOURCE_PROVIDER_MANUAL,
    SOURCE_PROVIDER_OFFICIAL,
    SOURCE_PROVIDER_OSM,
    SOURCE_PROVIDER_WIKIDATA,
    SOURCE_PROVIDER_GOOGLE_PLACES,
})

# Public open-data endpoints (require descriptive User-Agent & polite pacing).
OVERPASS_API_URL = "https://overpass-api.de/api/interpreter"
OVERPASS_FALLBACK_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)
WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql"
WIKIMEDIA_COMMONS_API_URL = "https://commons.wikimedia.org/w/api.php"
GOOGLE_PLACES_NEARBY_URL = "https://places.googleapis.com/v1/places:searchNearby"

# Standard required attribution strings.
OSM_ATTRIBUTION = "Data © OpenStreetMap contributors (ODbL) — https://www.openstreetmap.org/copyright"
WIKIDATA_ATTRIBUTION = "Structured data from Wikidata (CC0 1.0) — https://www.wikidata.org"
COMMONS_ATTRIBUTION = "Images from Wikimedia Commons (individual CC0/PD/CC-BY/CC-BY-SA licences verified per file)"

# Independent kill switch in public.feature_switches (MUST stay separate from `seeder_enabled`).
KILL_SWITCH_KEY = "timbuktu_accommodation_seeder_enabled"

# Mandatory existing geographic source of truth (read-only; never modified).
INSTITUTIONS_CSV_RELATIVE = "seeder/institutions.csv"

# --------------------------------------------------------------------------- categories & regions

# Exact 5 existing RADAA region identifiers from seeder/institutions.csv.
VALID_REGIONS = frozenset({
    "nairobi_west",
    "nairobi_north_east",
    "kiambu",
    "kajiado",
    "machakos",
})

# Exact 17 existing RADAA Spot categories from src/lib/spotCategories.ts (read-only mirror for validation).
EXISTING_CATEGORIES = (
    "Restaurants",
    "Hotels & Stays",
    "Clubs & Lounges",
    "Cafes & Bakeries",
    "Date Spots",
    "Outdoors & Nature",
    "Sports & Adventure",
    "Fast Food",
    "Getaways & Resorts",
    "Bars & Chill Spots",
    "Arts & Culture",
    "Gaming & Arcades",
    "Garden Hangouts",
    "Nyama Choma & Grills",
    "Rooftops",
    "Hangouts & Leisure",
    "Desserts & Ice Cream",
)

# Accommodation seeder may ONLY emit these two existing category labels.
CATEGORY_HOTELS_STAYS = "Hotels & Stays"
CATEGORY_GETAWAYS_RESORTS = "Getaways & Resorts"
ALLOWED_ACCOMMODATION_CATEGORIES = frozenset({
    CATEGORY_HOTELS_STAYS,
    CATEGORY_GETAWAYS_RESORTS,
})

# --------------------------------------------------------------------------- image rights constants

LICENCE_PENDING = "pending"
LICENCE_LICENSED = "licensed"
LICENCE_RESTRICTED = "restricted"
LICENCE_EXPIRED = "expired"

VALID_LICENCE_STATUSES = frozenset({
    LICENCE_PENDING,
    LICENCE_LICENSED,
    LICENCE_RESTRICTED,
    LICENCE_EXPIRED,
})

# Usage scope tokens that explicitly permit Radaa display and R2 rehosting.
PERMITTED_R2_SCOPES = frozenset({
    "radaa_display_and_rehost",
    "display_and_rehost",
    "r2_rehost",
    "full_commercial_display",
    "partner_media_kit",
    "press_kit_rehost",
})

VALID_IMAGE_CATEGORIES = frozenset({
    "exterior",
    "interior",
    "room",
    "suite",
    "pool",
    "dining",
    "grounds",
    "view",
    "spa",
    "activity",
    "amenity",
    "general",
})

# Strictly acceptable raster MIME types and quality floors for Wikimedia Commons photos.
ALLOWED_IMAGE_MIMES = frozenset({
    "image/jpeg",
    "image/png",
    "image/webp",
})
MIN_IMAGE_WIDTH_PX = 400
MIN_IMAGE_HEIGHT_PX = 250
MIN_IMAGE_ASPECT_RATIO = 0.4
MAX_IMAGE_ASPECT_RATIO = 3.0

# Evidence-based verification tiers (mutually exclusive).
TIER_VERIFIED = "verified"
TIER_INCOMPLETE = "incomplete"
TIER_UNCERTAIN = "uncertain"
TIER_REJECTED = "rejected"
VALID_VERIFICATION_TIERS = frozenset({
    TIER_VERIFIED,
    TIER_INCOMPLETE,
    TIER_UNCERTAIN,
    TIER_REJECTED,
})

# Exact reservation_policy enum accepted by src/lib/spotDetails.ts & public.spot_details.
VALID_RESERVATION_POLICIES = frozenset({
    "not_needed",
    "recommended",
    "required",
})

# Exact allowed DB column sets derived from seeder/seed.py, src/lib/spotDetails.ts,
# and supabase/migrations/20261229120000_timbuktu_accommodation_seeder.sql.
UNCLAIMEDSPOTS_ALLOWED_COLUMNS = frozenset({
    "id",
    "name",
    "category",
    "extra_categories",
    "address",
    "latitude",
    "longitude",
    "thumbnail",
    "gallery",
    "phone",
    "website",
    "rating",
    "reviews_count",
    "is_claimed",
    "status",
    "opening_hours",
    "social_links",
    "neighborhood",
    "google_place_id",
    "photos_mirrored_at",
    "photos_mirror_note",
    "source_provider",
    "source_url",
    "source_retrieved_at",
    "source_region",
    "source_area",
})

SPOT_DETAILS_ALLOWED_COLUMNS = frozenset({
    "spot_id",
    "activities",
    "equipment",
    "pricing",
    "price_min_kes",
    "price_max_kes",
    "payment_methods",
    "menu_url",
    "menu_items",
    "menu_photos",
    "reservation_policy",
    "reservation_url",
    "reservation_phone",
    "reservation_whatsapp",
    "reservation_notes",
    "source",
    "source_urls",
    "verified",
    "last_verified_at",
    "updated_at",
    "accommodation_details",
    "facilities",
    "experiences",
    "pricing_details",
    "booking_details",
    "enrichment_provenance",
    "extraction_confidence",
    "last_enriched_at",
})

PHOTO_MANIFEST_ALLOWED_COLUMNS = frozenset({
    "path",
    "spot_id",
    "google_place_id",
    "name",
    "address",
    "latitude",
    "longitude",
    "gallery_pos",
    "is_thumbnail",
    "size_bytes",
    "status",
    "content_hash",
    "image_category",
    "source_url",
    "source_name",
    "copyright_owner",
    "photographer",
    "licence_status",
    "permission_reference",
    "permitted_usage_scope",
    "attribution_requirement",
    "licence_expiry",
    "is_cover",
    "display_order",
})

# --------------------------------------------------------------------------- execution defaults

DEFAULT_USER_AGENT = "RADAA-AccommodationDiscovery/1.0 (+https://radaa.app; contact=hello.rada.app@gmail.com)"
DEFAULT_MAX_DAILY_PROPERTIES = 25
DEFAULT_MAX_DAILY_REQUESTS = 60
DEFAULT_REQUEST_DELAY_SEC = 2.5
DEFAULT_REQUEST_TIMEOUT_SEC = 15.0
DEFAULT_OVERPASS_TIMEOUT_SEC = 30.0
DEFAULT_MAX_RETRIES = 2
DEFAULT_RETRY_BACKOFF_SEC = 3.0
DEFAULT_DUPLICATE_RADIUS_M = 200.0
DEFAULT_MIN_PHOTOS = 1
DEFAULT_MAX_PHOTOS = 8
DEFAULT_R2_BUCKET = "rada-media"

# --------------------------------------------------------------------------- env helpers


def _env_str(name: str, default: str = "") -> str:
    val = os.environ.get(name)
    return val.strip() if val is not None else default


def _env_bool(name: str, default: bool = False) -> bool:
    val = os.environ.get(name)
    if val is None or val.strip() == "":
        return default
    return val.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    val = os.environ.get(name)
    if val is None or val.strip() == "":
        return default
    try:
        parsed = int(val.strip())
        return parsed if parsed >= 0 else default
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    val = os.environ.get(name)
    if val is None or val.strip() == "":
        return default
    try:
        parsed = float(val.strip())
        return parsed if parsed >= 0 else default
    except ValueError:
        return default


# --------------------------------------------------------------------------- permission gate config


@dataclass(frozen=True)
class SourcePermissionConfig:
    """
    Explicit governance gates for accommodation discovery sources.
    - Open-licensed sources (OSM Overpass ODbL, Wikidata CC0, Wikimedia Commons
      verified CC0/CC-BY/CC-BY-SA images) are enabled by default for automated discovery.
    - Proprietary/restricted sources (Timbuktu Travel, official site scraping,
      Google Places API) remain DISABLED by default.
    """
    automated_extraction_enabled: bool = False
    robots_reviewed: bool = False
    terms_reviewed: bool = False
    authorization_reference: str = ""
    authorized_by: str = ""
    authorized_at: str = ""
    allow_timbuktu_images: bool = False
    allow_timbuktu_copy: bool = False
    official_site_extraction_enabled: bool = False
    osm_discovery_enabled: bool = True
    wikidata_discovery_enabled: bool = True
    wikimedia_images_enabled: bool = True
    google_places_enabled: bool = False
    google_places_api_key: str = ""
    user_agent: str = DEFAULT_USER_AGENT
    max_daily_properties: int = DEFAULT_MAX_DAILY_PROPERTIES
    max_daily_requests: int = DEFAULT_MAX_DAILY_REQUESTS
    request_delay_sec: float = DEFAULT_REQUEST_DELAY_SEC
    request_timeout_sec: float = DEFAULT_REQUEST_TIMEOUT_SEC
    overpass_timeout_sec: float = DEFAULT_OVERPASS_TIMEOUT_SEC
    max_retries: int = DEFAULT_MAX_RETRIES
    retry_backoff_sec: float = DEFAULT_RETRY_BACKOFF_SEC

    @classmethod
    def from_env(cls) -> "SourcePermissionConfig":
        return cls(
            automated_extraction_enabled=_env_bool("TIMBUKTU_AUTOMATED_EXTRACTION_ENABLED", False),
            robots_reviewed=_env_bool("TIMBUKTU_ROBOTS_REVIEWED", False),
            terms_reviewed=_env_bool("TIMBUKTU_TERMS_REVIEWED", False),
            authorization_reference=_env_str("TIMBUKTU_AUTHORIZATION_REF", ""),
            authorized_by=_env_str("TIMBUKTU_AUTHORIZED_BY", ""),
            authorized_at=_env_str("TIMBUKTU_AUTHORIZED_AT", ""),
            allow_timbuktu_images=_env_bool("TIMBUKTU_ALLOW_IMAGES", False),
            allow_timbuktu_copy=_env_bool("TIMBUKTU_ALLOW_COPY", False),
            official_site_extraction_enabled=_env_bool("OFFICIAL_SITE_EXTRACTION_ENABLED", False),
            osm_discovery_enabled=_env_bool("OSM_DISCOVERY_ENABLED", True),
            wikidata_discovery_enabled=_env_bool("WIKIDATA_DISCOVERY_ENABLED", True),
            wikimedia_images_enabled=_env_bool("WIKIMEDIA_IMAGES_ENABLED", True),
            google_places_enabled=_env_bool("GOOGLE_PLACES_ENABLED", False),
            google_places_api_key=_env_str("GOOGLE_PLACES_API_KEY", ""),
            user_agent=_env_str("TIMBUKTU_USER_AGENT", DEFAULT_USER_AGENT) or DEFAULT_USER_AGENT,
            max_daily_properties=_env_int("TIMBUKTU_MAX_DAILY_PROPERTIES", DEFAULT_MAX_DAILY_PROPERTIES),
            max_daily_requests=_env_int("TIMBUKTU_MAX_DAILY_REQUESTS", DEFAULT_MAX_DAILY_REQUESTS),
            request_delay_sec=_env_float("TIMBUKTU_REQUEST_DELAY_SEC", DEFAULT_REQUEST_DELAY_SEC),
            request_timeout_sec=_env_float("TIMBUKTU_REQUEST_TIMEOUT_SEC", DEFAULT_REQUEST_TIMEOUT_SEC),
            overpass_timeout_sec=_env_float("OVERPASS_TIMEOUT_SEC", DEFAULT_OVERPASS_TIMEOUT_SEC),
            max_retries=_env_int("TIMBUKTU_MAX_RETRIES", DEFAULT_MAX_RETRIES),
            retry_backoff_sec=_env_float("TIMBUKTU_RETRY_BACKOFF_SEC", DEFAULT_RETRY_BACKOFF_SEC),
        )

    def automated_extraction_blockers(self) -> list[str]:
        blockers: list[str] = []
        if not self.automated_extraction_enabled:
            blockers.append("TIMBUKTU_AUTOMATED_EXTRACTION_ENABLED is false (disabled by default)")
        if not self.robots_reviewed:
            blockers.append("TIMBUKTU_ROBOTS_REVIEWED is false (robots.txt review required)")
        if not self.terms_reviewed:
            blockers.append("TIMBUKTU_TERMS_REVIEWED is false (terms of service review required)")
        if not self.authorization_reference.strip():
            blockers.append("TIMBUKTU_AUTHORIZATION_REF is missing (documented authorization required)")
        if not self.authorized_by.strip():
            blockers.append("TIMBUKTU_AUTHORIZED_BY is missing (approver identity required)")
        if not self.authorized_at.strip():
            blockers.append("TIMBUKTU_AUTHORIZED_AT is missing (approval timestamp required)")
        return blockers

    def can_run_automated_extraction(self) -> bool:
        return len(self.automated_extraction_blockers()) == 0

    def can_run_google_places(self) -> bool:
        return self.google_places_enabled and bool(self.google_places_api_key.strip())

    def to_report_dict(self) -> dict:
        blockers = self.automated_extraction_blockers()
        return {
            "automated_extraction_enabled": self.automated_extraction_enabled,
            "automated_extraction_permitted": len(blockers) == 0,
            "blockers": blockers,
            "robots_reviewed": self.robots_reviewed,
            "terms_reviewed": self.terms_reviewed,
            "authorization_reference_set": bool(self.authorization_reference.strip()),
            "authorized_by_set": bool(self.authorized_by.strip()),
            "authorized_at_set": bool(self.authorized_at.strip()),
            "allow_timbuktu_images": self.allow_timbuktu_images,
            "allow_timbuktu_copy": self.allow_timbuktu_copy,
            "official_site_extraction_enabled": self.official_site_extraction_enabled,
            "osm_discovery_enabled": self.osm_discovery_enabled,
            "wikidata_discovery_enabled": self.wikidata_discovery_enabled,
            "wikimedia_images_enabled": self.wikimedia_images_enabled,
            "google_places_enabled": self.google_places_enabled,
            "google_places_api_key_set": bool(self.google_places_api_key.strip()),
            "max_daily_properties": self.max_daily_properties,
            "max_daily_requests": self.max_daily_requests,
            "request_delay_sec": self.request_delay_sec,
        }


def is_commercial_commons_license(license_short: str) -> bool:
    """
    Validate a Wikimedia Commons LicenseShortName for commercial display and
    R2 resizing/rehosting. Strictly permits CC0, Public Domain, CC BY, and CC BY-SA.
    Rejects NonCommercial (NC), NoDerivatives (ND), Fair Use, and unknown licenses.
    """
    if not license_short or not isinstance(license_short, str):
        return False
    norm = " ".join(license_short.strip().lower().replace("-", " ").split())
    if not norm:
        return False
    # Explicitly reject NonCommercial, NoDerivatives, Fair Use, Copyrighted
    for banned in ("nc", "noncommercial", "non commercial", "nd", "noderiv", "fair use", "copyright", "all rights reserved"):
        tokens = set(norm.split())
        if " " in banned:
            if banned in norm:
                return False
        elif banned in tokens:
            return False
    if norm in {"cc0", "cc zero", "cc0 1.0", "public domain", "pd", "pdm", "pd self", "pd user"}:
        return True
    if norm.startswith("public domain") or norm.startswith("cc0"):
        return True
    if norm.startswith("cc by sa ") or norm == "cc by sa" or norm.startswith("cc by ") or norm == "cc by":
        return True
    return False


@dataclass(frozen=True)
class RuntimeEnvConfig:
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    r2_account_id: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket: str = DEFAULT_R2_BUCKET
    r2_public_base: str = ""
    spot_details_function_url: str = ""
    spot_details_cron_token: str = ""
    permissions: SourcePermissionConfig = field(default_factory=SourcePermissionConfig)

    @classmethod
    def from_env(cls) -> "RuntimeEnvConfig":
        supa = _env_str("SUPABASE_URL").rstrip("/")
        default_fn = f"{supa}/functions/v1/spot-details-extract" if supa else ""
        return cls(
            supabase_url=supa,
            supabase_service_role_key=_env_str("SUPABASE_SERVICE_ROLE_KEY"),
            r2_account_id=_env_str("R2_ACCOUNT_ID"),
            r2_access_key_id=_env_str("R2_ACCESS_KEY_ID"),
            r2_secret_access_key=_env_str("R2_SECRET_ACCESS_KEY"),
            r2_bucket=_env_str("R2_BUCKET", DEFAULT_R2_BUCKET) or DEFAULT_R2_BUCKET,
            r2_public_base=_env_str("R2_PUBLIC_BASE").rstrip("/"),
            spot_details_function_url=_env_str("SPOT_DETAILS_FUNCTION_URL", default_fn),
            spot_details_cron_token=_env_str("SPOT_DETAILS_CRON_TOKEN"),
            permissions=SourcePermissionConfig.from_env(),
        )


# --------------------------------------------------------------------------- URL safety validation

_BLOCKED_HOSTNAMES = frozenset({
    "localhost",
    "localhost.localdomain",
    "metadata.google.internal",
    "metadata",
    "instance-data",
})


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_disallowed_ip(ip_obj.ipv4_mapped)
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def validate_public_http_url(url: str, *, resolve_dns: bool = False) -> tuple[bool, str]:
    """
    Validate that a URL uses http/https and targets a public web address rather
    than local, private, link-local, or cloud metadata networks.
    """
    if not url or not isinstance(url, str):
        return False, "empty_url"
    cleaned = url.strip()
    if len(cleaned) > 2048:
        return False, "url_too_long"
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False, "invalid_url"
    if parsed.scheme.lower() not in {"http", "https"}:
        return False, f"unsupported_scheme:{parsed.scheme or 'none'}"
    if parsed.username or parsed.password:
        return False, "embedded_credentials_not_allowed"
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return False, "missing_host"
    if host in _BLOCKED_HOSTNAMES or host.endswith(".localhost") or host.endswith(".local"):
        return False, f"blocked_host:{host}"
    try:
        ip_literal = ipaddress.ip_address(host)
    except ValueError:
        ip_literal = None
    if ip_literal is not None:
        if _is_disallowed_ip(ip_literal):
            return False, f"blocked_ip:{ip_literal}"
        return True, ""
    if resolve_dns:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
        except OSError:
            return False, f"dns_resolution_failed:{host}"
        if not infos:
            return False, f"dns_empty:{host}"
        for info in infos:
            addr = info[4][0]
            try:
                resolved_ip = ipaddress.ip_address(addr)
            except ValueError:
                return False, f"dns_invalid_ip:{addr}"
            if _is_disallowed_ip(resolved_ip):
                return False, f"dns_blocked_ip:{resolved_ip}"
    return True, ""


def is_timbuktu_url(url: str) -> bool:
    if not url or not isinstance(url, str):
        return False
    try:
        host = (urlparse(url.strip()).hostname or "").strip().lower().rstrip(".")
    except ValueError:
        return False
    return host in TIMBUKTU_ALLOWED_HOSTS or host.endswith(".timbuktutravel.com")


def normalize_website_host(url: Optional[str]) -> Optional[str]:
    if not url or not isinstance(url, str):
        return None
    raw = url.strip()
    if not raw:
        return None
    if "://" not in raw:
        raw = f"https://{raw}"
    try:
        host = (urlparse(raw).hostname or "").strip().lower().rstrip(".")
    except ValueError:
        return None
    if not host:
        return None
    if host.startswith("www."):
        host = host[4:]
    return host or None


def is_image_r2_eligible(
    image_record: dict,
    *,
    permissions: SourcePermissionConfig,
    today: Optional[date] = None,
) -> tuple[bool, str]:
    """
    Strictly gate whether an image record may be copied into Cloudflare R2 and displayed.
    A verified property does NOT automatically grant image rights.
    """
    url = str(image_record.get("image_url") or "").strip()
    ok_url, reason = validate_public_http_url(url, resolve_dns=False)
    if not ok_url:
        return False, f"invalid_image_url:{reason}"

    source_url = str(image_record.get("source_url") or "").strip()
    source_name = str(image_record.get("source_name") or "").strip().lower()

    # Never download or rehost Timbuktu photos unless explicitly authorized by config.
    if (is_timbuktu_url(url) or is_timbuktu_url(source_url) or "timbuktu" in source_name) and not permissions.allow_timbuktu_images:
        return False, "timbuktu_images_blocked"

    status = str(image_record.get("licence_status") or LICENCE_PENDING).strip().lower()
    if status != LICENCE_LICENSED:
        return False, f"licence_status_not_licensed:{status}"

    permission_ref = str(image_record.get("permission_reference") or "").strip()
    if not permission_ref:
        return False, "missing_permission_reference"

    copyright_owner = str(image_record.get("copyright_owner") or "").strip()
    if not copyright_owner:
        return False, "missing_copyright_owner"

    usage_scope = str(image_record.get("permitted_usage_scope") or "").strip().lower()
    normalized_scope = usage_scope.replace("-", "_").replace(" ", "_")
    if normalized_scope not in PERMITTED_R2_SCOPES:
        return False, f"usage_scope_disallows_r2:{usage_scope or 'empty'}"

    expiry_raw = image_record.get("licence_expiry")
    if expiry_raw:
        if isinstance(expiry_raw, date):
            expiry_date = expiry_raw
        else:
            try:
                expiry_date = date.fromisoformat(str(expiry_raw).strip()[:10])
            except ValueError:
                return False, "invalid_licence_expiry"
        check_day = today or date.today()
        if expiry_date < check_day:
            return False, f"licence_expired:{expiry_date.isoformat()}"

    return True, "ok"
