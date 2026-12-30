"""
Approved, source-independent automated discovery adapters for the RADAA
accommodation seeder (extension of timbuktu_accommodation_seed.py).

Sources implemented here:
  1. OpenStreetMap Overpass API (ODbL, free, attribution required)
  2. Wikidata Query Service SPARQL (CC0 1.0, free, descriptive User-Agent required)
  3. Wikimedia Commons MediaWiki API (strict commercial CC0/CC-BY/CC-BY-SA image check)
  4. Optional Google Places API (New) — DISABLED by default; requires explicit
     GOOGLE_PLACES_ENABLED=true + GOOGLE_PLACES_API_KEY and only emits ToS-safe
     place_id references (does NOT permanently warehouse proprietary fields).

Every adapter uses Python stdlib only, respects polite rate limits, retries
transient 429/5xx responses with exponential backoff, validates public URLs, and
never bypasses robots.txt, anti-bot walls, or licensing constraints.
"""
from __future__ import annotations

import html
import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional

from timbuktu_config import (
    GOOGLE_PLACES_NEARBY_URL,
    LICENCE_LICENSED,
    OSM_ATTRIBUTION,
    OVERPASS_API_URL,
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

# Approximate reference centroids for existing zone names in seeder/institutions.csv.
# Used strictly as a fallback when an OSM/Wikidata property has coordinates (lat, lng)
# but omits addr:suburb / addr:city tags. Never modifies seeder/institutions.csv.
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
})

_ACCOM_NAME_RE = re.compile(
    r"\b(hotel|hotels|lodge|lodges|resort|resorts|inn|motel|hostel|hostels|guest\s*house|guesthouse|"
    r"b&b|bnb|villa|villas|cottage|cottages|suites|suite|manor|camp|camps|ecolodge|eco-lodge|"
    r"apart\s*hotel|aparthotel|residence|residences|stays|stay|retreat|getaway|homestay|bungalow|sarova|serena|fairmont|radisson|hilton|marriott|novotel|ibis|kempinski|hemingways|sankara)\b",
    re.I,
)

_HTML_TAG_RE = re.compile(r"<[^>]+>")


def _strip_html(text: Optional[str]) -> str:
    if not text:
        return ""
    return " ".join(html.unescape(_HTML_TAG_RE.sub(" ", str(text))).split()).strip()


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def is_in_kenya_bounds(lat: Optional[float], lng: Optional[float]) -> bool:
    if lat is None or lng is None:
        return False
    s, w, n, e = KENYA_BBOX
    return s <= lat <= n and w <= lng <= e


def resolve_zone_by_coordinates(
    lat: float,
    lng: float,
    anchors: list[Any],
    *,
    region_filter: Optional[str] = None,
    max_distance_m: float = 12000.0,
) -> Optional[dict]:
    """
    Map valid Kenyan (lat, lng) coordinates to the nearest existing RADAA zone
    anchor from seeder/institutions.csv when explicit text area tags are absent.
    Rejects points farther than `max_distance_m` from every anchor.
    """
    if not is_in_kenya_bounds(lat, lng):
        return None
    zones = [a for a in anchors if getattr(a, "kind", "") == "zone"]
    if region_filter:
        zones = [a for a in zones if getattr(a, "region", None) == region_filter]

    best: Optional[tuple[float, Any]] = None
    for z in zones:
        centroid = ZONE_CENTROIDS.get(z.name)
        if not centroid:
            continue
        clat, clng, creg = centroid
        if creg != z.region:
            continue
        dist = _haversine_m(lat, lng, clat, clng)
        # Allow slightly wider reach for rural/peri-urban towns (Kiambu/Kajiado/Machakos).
        zone_cap = min(max_distance_m, max(float(getattr(z, "radius_m", 2500)) * 3.0, 5000.0))
        if dist <= zone_cap and (best is None or dist < best[0]):
            best = (dist, z)

    if best is None:
        return None
    dist_m, anchor = best
    return {
        "resolved": True,
        "reason": "coordinate_nearest_zone",
        "region": anchor.region,
        "area": anchor.area or anchor.name,
        "county": anchor.county,
        "anchor_name": anchor.name,
        "anchor_kind": anchor.kind,
        "match_precision": "coordinate_zone_radius",
        "distance_m": round(dist_m),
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
    if low in {"yes", "true", "1", "wlan", "free", "paid", "customers"}:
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


HttpGetFn = Callable[[str, dict[str, str], float, Optional[bytes]], tuple[int, str, dict[str, str]]]


class PoliteHttpClient:
    """Rate-limited stdlib HTTP client with retry/backoff for approved open APIs."""

    def __init__(
        self,
        permissions: SourcePermissionConfig,
        *,
        http_fn: Optional[HttpGetFn] = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        min_delay_sec: float = 1.2,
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
                body = resp.read(8_000_000).decode("utf-8", errors="replace")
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
            except Exception as exc:  # noqa: BLE001
                if attempt + 1 < max_attempts:
                    self.stats.retries += 1
                    self._sleep(self.permissions.retry_backoff_sec * (attempt + 1))
                    continue
                self.stats.errors += 1
                return None, f"network_error:{exc}"

            if status == 200:
                try:
                    return json.loads(body), None
                except json.JSONDecodeError as exc:
                    self.stats.errors += 1
                    return None, f"invalid_json:{exc}"

            if status in {429, 502, 503, 504} and attempt + 1 < max_attempts:
                retry_after_raw = resp_headers.get("retry-after", "")
                try:
                    wait_sec = min(30.0, max(1.0, float(retry_after_raw)))
                except ValueError:
                    wait_sec = self.permissions.retry_backoff_sec * (attempt + 1)
                self.stats.retries += 1
                self._sleep(wait_sec)
                continue

            self.stats.errors += 1
            return None, f"http_{status}:{body[:200]}"

        return None, "max_retries_exceeded"


# --------------------------------------------------------------------------- 1. OpenStreetMap Overpass adapter


def build_overpass_query(region: str, *, limit: int = 120) -> str:
    bbox = REGION_BBOXES[region]
    s, w, n, e = bbox
    types_re = "|".join(OSM_TOURISM_TYPES)
    cap = max(10, min(500, int(limit)))
    return (
        f"[out:json][timeout:25];\n"
        f"(\n"
        f'  nwr["tourism"~"^({types_re})$"]["name"]({s},{w},{n},{e});\n'
        f");\n"
        f"out center tags {cap};\n"
    )


_NON_TOURIST_NAME_RE = re.compile(
    r"\b(bar and lounge|nightclub|night club|strip club|liquor store|motorcross|motocross|student apartment|student apartments|transit lounge)\b",
    re.I,
)


def verify_osm_accommodation(tags: dict[str, Any]) -> tuple[bool, str]:
    """Verify an OSM element is genuinely an accommodation business (not a nightclub/bar/student block tagged badly)."""
    name = str(tags.get("name") or "").strip()
    if not name or len(name) < 2:
        return False, "missing_name"
    tourism = str(tags.get("tourism") or "").strip().lower()
    if tourism not in OSM_TOURISM_TYPES:
        return False, f"unsupported_osm_tourism_tag:{tourism or 'none'}"
    amenity = str(tags.get("amenity") or "").strip().lower()
    if amenity in _DISALLOWED_AMENITIES:
        return False, f"conflicting_osm_amenity:{amenity}"
    if _NON_TOURIST_NAME_RE.search(name):
        return False, "nightlife_or_non_tourist_venue"
    # Reject vague non-accommodation names tagged generically as 'apartment' without accommodation cue
    if tourism == "apartment" and not _ACCOM_NAME_RE.search(name):
        return False, "generic_apartment_unverified"
    return True, "osm_verified_tourism_tag"


def _osm_element_to_candidate(el: dict[str, Any], region_hint: str, retrieved_at: str) -> tuple[Optional[dict], Optional[str]]:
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
    if (wifi := _clean_bool_tag(tags.get("internet_access"))) is not None:
        facilities["wifi"] = wifi
    if (pool := _clean_bool_tag(tags.get("swimming_pool"))) is not None:
        facilities["swimming_pool"] = pool
    if (ac := _clean_bool_tag(tags.get("air_conditioning"))) is not None:
        facilities["air_conditioning"] = ac
    if (parking := _clean_bool_tag(tags.get("parking"))) is not None:
        facilities["parking"] = parking
    if (restaurant := _clean_bool_tag(tags.get("restaurant"))) is not None:
        facilities["restaurant"] = restaurant
    if (bar := _clean_bool_tag(tags.get("bar"))) is not None:
        facilities["bar"] = bar
    if (spa := _clean_bool_tag(tags.get("spa"))) is not None:
        facilities["spa"] = spa

    total_rooms = None
    rooms_raw = str(tags.get("rooms") or "").strip()
    if rooms_raw.isdigit():
        total_rooms = int(rooms_raw)

    osm_url = f"https://www.openstreetmap.org/{el_type}/{el_id}"
    commons_tag = (tags.get("wikimedia_commons") or "").strip() or None
    wikidata_qid = (tags.get("wikidata") or "").strip() or None

    return {
        "property_name": name,
        "property_type": prop_type,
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
        "verification_signals": ["osm_tourism_tag", f"osm:{el_type}/{el_id}"],
        "region_hint": region_hint,
        "commons_file": commons_tag[5:].strip() if commons_tag and commons_tag.lower().startswith("file:") else None,
        "wikidata_qid": wikidata_qid,
        "osm_stars": (tags.get("stars") or "").strip() or None,
        "images": [],
        "retrieved_at": retrieved_at,
    }, None


def discover_osm_properties(
    *,
    regions: list[str],
    client: PoliteHttpClient,
    per_region_limit: int = 80,
    retrieved_at: str,
) -> tuple[list[dict], list[dict], list[str]]:
    """
    Query OpenStreetMap Overpass API across the requested RADAA regions.
    Returns (candidates, rejected, errors).
    """
    candidates: list[dict] = []
    rejected: list[dict] = []
    errors: list[str] = []
    seen_ids: set[str] = set()

    for region in regions:
        if region not in REGION_BBOXES:
            errors.append(f"osm_unknown_region:{region}")
            continue
        query = build_overpass_query(region, limit=per_region_limit)
        data, err = client.request_json(
            OVERPASS_API_URL,
            data=urllib.parse.urlencode({"data": query}).encode("utf-8"),
            headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"},
            timeout=client.permissions.overpass_timeout_sec,
        )
        if err or not isinstance(data, dict):
            errors.append(f"osm_{region}:{err or 'empty_response'}")
            continue
        elements = data.get("elements") or []
        for el in elements:
            key = f"{el.get('type')}/{el.get('id')}"
            if key in seen_ids:
                continue
            seen_ids.add(key)
            cand, reject_reason = _osm_element_to_candidate(el, region, retrieved_at)
            if cand:
                candidates.append(cand)
            else:
                rejected.append({
                    "source_provider": SOURCE_PROVIDER_OSM,
                    "source_url": f"https://www.openstreetmap.org/{key}",
                    "property_name": (el.get("tags") or {}).get("name"),
                    "reason": reject_reason or "rejected",
                })
    return candidates, rejected, errors


# --------------------------------------------------------------------------- 2. Wikidata SPARQL adapter


def build_wikidata_sparql_query(*, limit: int = 120) -> str:
    cap = max(10, min(300, int(limit)))
    # Use bounded P31/P279? (depth <= 1) rather than unbounded P279* so WDQS returns in <2s.
    return (
        "SELECT DISTINCT ?item ?itemLabel ?coord ?website ?image ?adminLabel ?classLabel WHERE {\n"
        "  VALUES ?class { wd:Q27686 wd:Q11748850 wd:Q36794 wd:Q654772 wd:Q22675015 wd:Q3947 }\n"
        "  ?item wdt:P17 wd:Q114 ;\n"
        "        wdt:P31 ?class ;\n"
        "        wdt:P625 ?coord .\n"
        "  OPTIONAL { ?item wdt:P856 ?website . }\n"
        "  OPTIONAL { ?item wdt:P18 ?image . }\n"
        "  OPTIONAL { ?item wdt:P131 ?admin . }\n"
        '  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }\n'
        f"}} LIMIT {cap}\n"
    )


def discover_wikidata_properties(
    *,
    client: PoliteHttpClient,
    limit: int = 120,
    retrieved_at: str,
) -> tuple[list[dict], list[dict], list[str]]:
    """
    Query Wikidata Query Service (CC0) for Kenyan accommodation entities with coordinates.
    Returns (candidates, rejected, errors).
    """
    sparql = build_wikidata_sparql_query(limit=limit)
    url = f"{WIKIDATA_SPARQL_URL}?{urllib.parse.urlencode({'query': sparql, 'format': 'json'})}"
    data, err = client.request_json(url, headers={"Accept": "application/sparql-results+json"})
    if err or not isinstance(data, dict):
        return [], [], [f"wikidata:{err or 'empty_response'}"]

    rows = (data.get("results") or {}).get("bindings") or []
    candidates: list[dict] = []
    rejected: list[dict] = []
    seen_qids: set[str] = set()

    for row in rows:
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
        # wd:Q3947 is 'house' (too generic unless name indicates accommodation)
        if class_label == "house" and not _ACCOM_NAME_RE.search(name):
            rejected.append({
                "source_provider": SOURCE_PROVIDER_WIKIDATA,
                "source_url": item_uri,
                "property_name": name,
                "reason": "generic_house_not_accommodation",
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
        admin_label = ((row.get("adminLabel") or {}).get("value") or "").strip() or None
        raw_img = ((row.get("image") or {}).get("value") or "").strip()
        commons_file = urllib.parse.unquote(raw_img.rsplit("/", 1)[-1]) if raw_img else None

        candidates.append({
            "property_name": name,
            "property_type": class_label or "hotel",
            "country": "Kenya",
            "area": admin_label if admin_label and admin_label.lower() != "kenya" else None,
            "latitude": lat,
            "longitude": lng,
            "official_website": website,
            "source_provider": SOURCE_PROVIDER_WIKIDATA,
            "source_url": item_uri,
            "source_attribution": WIKIDATA_ATTRIBUTION,
            "extraction_method": "wikidata_sparql_cc0",
            "verification_signals": ["wikidata_accommodation_class", f"wikidata:{qid}"],
            "wikidata_qid": qid,
            "commons_file": commons_file,
            "images": [],
            "retrieved_at": retrieved_at,
        })
    return candidates, rejected, []


# --------------------------------------------------------------------------- 3. Wikimedia Commons license verifier


def resolve_commons_images(
    candidates: list[dict],
    *,
    client: PoliteHttpClient,
    batch_size: int = 20,
) -> tuple[int, int, list[str]]:
    """
    Batch-query Wikimedia Commons API for every candidate carrying `commons_file`.
    Strictly validates LicenseShortName for commercial + derivative reuse (R2 rehosting).
    Mutates candidate['images'] with verified metadata (or blocked entries for auditing).
    Returns (licensed_count, blocked_count, errors).
    """
    files_to_candidates: dict[str, list[dict]] = {}
    for cand in candidates:
        fname = (cand.get("commons_file") or "").strip()
        if not fname:
            continue
        title = fname if fname.lower().startswith("file:") else f"File:{fname}"
        title = title.replace("_", " ")
        files_to_candidates.setdefault(title, []).append(cand)

    if not files_to_candidates:
        return 0, 0, []

    titles = sorted(files_to_candidates.keys())
    licensed_count = 0
    blocked_count = 0
    errors: list[str] = []

    for i in range(0, len(titles), batch_size):
        chunk = titles[i : i + batch_size]
        params = {
            "action": "query",
            "prop": "imageinfo",
            "iiprop": "extmetadata|url|size|mime",
            "titles": "|".join(chunk),
            "format": "json",
        }
        url = f"{WIKIMEDIA_COMMONS_API_URL}?{urllib.parse.urlencode(params)}"
        data, err = client.request_json(url)
        if err or not isinstance(data, dict):
            errors.append(f"wikimedia_commons:{err or 'empty_response'}")
            continue

        # Build redirect/normalization lookup maps so Commons titles match back cleanly.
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

            imageinfo_list = page.get("imageinfo") or []
            if not imageinfo_list:
                blocked_count += len(matched_cands)
                continue
            ii = imageinfo_list[0]
            img_url = str(ii.get("url") or "").strip()
            desc_url = str(ii.get("descriptionurl") or "").strip()
            mime = str(ii.get("mime") or "").lower()
            ext = ii.get("extmetadata") or {}

            license_short = _strip_html((ext.get("LicenseShortName") or {}).get("value"))
            license_url = str((ext.get("LicenseUrl") or {}).get("value") or "").strip()
            artist = _strip_html((ext.get("Artist") or {}).get("value")) or "Wikimedia Commons contributor"

            if not img_url or not mime.startswith("image/") or "svg" in mime:
                blocked_count += len(matched_cands)
                continue

            is_ok = is_commercial_commons_license(license_short)
            if is_ok:
                img_record = {
                    "image_url": img_url,
                    "source_url": desc_url or img_url,
                    "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
                    "image_category": "exterior",
                    "copyright_owner": artist,
                    "photographer": artist,
                    "licence_status": LICENCE_LICENSED,
                    "permission_reference": f"wikimedia_commons:{license_short}",
                    "permitted_usage_scope": "radaa_display_and_rehost",
                    "attribution_requirement": (
                        f"Photo by {artist}, via Wikimedia Commons ({license_short}"
                        + (f", {license_url}" if license_url else "")
                        + ")"
                    ),
                    "is_cover": True,
                }
                for c in matched_cands:
                    c.setdefault("images", []).append(img_record)
                licensed_count += len(matched_cands)
            else:
                blocked_record = {
                    "image_url": img_url,
                    "source_url": desc_url or img_url,
                    "source_name": SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
                    "image_category": "exterior",
                    "copyright_owner": artist,
                    "photographer": artist,
                    "licence_status": "restricted",
                    "permission_reference": f"wikimedia_commons_rejected:{license_short or 'unknown'}",
                    "permitted_usage_scope": "blocked",
                    "is_cover": False,
                }
                for c in matched_cands:
                    c.setdefault("images", []).append(blocked_record)
                blocked_count += len(matched_cands)

    return licensed_count, blocked_count, errors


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
    Because Google Maps Platform ToS restricts permanent warehousing of business
    names/addresses/phones/ratings outside `place_id`, this adapter returns ONLY
    lightweight ToS-safe reference records when explicitly enabled with a key.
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
    # Request IDs-only SKU to remain free and strictly compliant with Google Place ID caching exception.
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
