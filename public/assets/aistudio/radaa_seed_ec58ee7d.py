#!/usr/bin/env python3
"""
RADA campus-area spot seeder (free: no Google API key, no paid scraper).

Seeds student-area hangout spots (cafes, restaurants, bars, parks, ...) into
`unclaimedspots`. institutions.csv holds campuses AND "zones" (student areas such as
Juja Town, Kahawa Sukari, Kahawa Wendani), each with its own search radius.

Data sources (all free)
  - Coordinates of each campus/zone: OpenStreetMap Nominatim.
  - Places + photo URLs: the open-source gosom/google-maps-scraper, run in Docker on the
    GitHub runner. It reads Google Maps pages directly (no API key). Google can block or
    change this at any time; the seeder stops (does not loop) when results dry up.
  - Photos are downloaded, checked for faces, converted to WebP and stored on Cloudflare R2.
  - Menus/prices come later from the existing spot-details-extract cron (uses each spot's website).

Per run:
  1. kill switch check            (feature_switches.seeder_enabled)
  2. load institutions.csv        -> seed_anchors (idempotent)
  3. resolve names to coordinates (Nominatim; unmatched = 'unresolved'), then retry a few
     unresolved ones (limited retries with cooldowns, tracked at the end of `note`)
  4. cluster anchors              (campuses inside a bigger area share its search)
  5. scrape + seed spots around pending anchors until TIME_BUDGET_MIN is used
  6. write chain=true/false to $GITHUB_OUTPUT; the workflow re-dispatches itself while
     chain=true. Flip the switch off (or run action=stop) to end.

Images: only photos with NO detected face are kept (YuNet + Haar, either detector
rejecting is enough). Blank / letter-only / flat-colour images and images already used by
another spot (generic "no photo" pictures, found by a perceptual hash stored in
photo_manifest.content_hash) are rejected too. A spot needs MIN_CLEAN_PHOTOS clean photos
or it is skipped (and remembered in seed_skipped so it is never re-downloaded).

Usage:  python seeder/seed.py [--enable | --stop]
"""
import argparse
import csv
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone

import requests

# --------------------------------------------------------------------------- config


def _env(name, default=None, cast=str):
    v = os.environ.get(name)
    if v is None or v.strip() == "":
        return default
    return cast(v.strip())


SUPABASE_URL = (_env("SUPABASE_URL", "") or "").rstrip("/")
SERVICE_KEY = _env("SUPABASE_SERVICE_ROLE_KEY", "")
R2_ACCOUNT_ID = _env("R2_ACCOUNT_ID", "")
R2_KEY_ID = _env("R2_ACCESS_KEY_ID", "")
R2_SECRET = _env("R2_SECRET_ACCESS_KEY", "")
R2_BUCKET = _env("R2_BUCKET", "rada-media")
# e.g. https://pub-xxxx.r2.dev  (swap for your custom domain at launch)
R2_PUBLIC_BASE = (_env("R2_PUBLIC_BASE", "") or "").rstrip("/")

GROUPS = [g.strip() for g in (_env("GROUPS", "eat,cafes,nightlife,outdoors,fun,sports,stays") or "").split(",") if g.strip()]
VALID_REGIONS = {"nairobi_west", "nairobi_north_east", "kiambu", "kajiado", "machakos"}
GMAPS_IMAGE = _env("GMAPS_IMAGE", "gosom/google-maps-scraper:latest")
GMAPS_DEPTH = _env("GMAPS_DEPTH", 2, int)           # scroll depth per search term (more = more places, slower)
GMAPS_CONCURRENCY = _env("GMAPS_CONCURRENCY", 3, int)
GMAPS_TIMEOUT_MIN = _env("GMAPS_TIMEOUT_MIN", 25, float)
MAX_EMPTY_ANCHORS = _env("MAX_EMPTY_ANCHORS", 3, int)  # this many empty scrapes in a row = assume blocked
MAX_PHOTOS = _env("MAX_PHOTOS", 4, int)             # kept per spot
MIN_CLEAN_PHOTOS = _env("MIN_CLEAN_PHOTOS", 2, int)  # spot skipped below this
MAX_PHOTO_CANDIDATES = _env("MAX_PHOTO_CANDIDATES", 8, int)  # downloaded per spot at most
TOTAL_SPOT_CAP = _env("TOTAL_SPOT_CAP", 5000, int)  # all seeder spots together; then the switch turns off
MAX_SPOTS_PER_ANCHOR = _env("MAX_SPOTS_PER_ANCHOR", 200, int)  # spots added per place/area
FACE_SCORE = _env("FACE_SCORE", 0.5, float)         # lower = stricter (more rejects)
BLANK_SHARE = _env("BLANK_SHARE", 0.90, float)      # one colour covering this share of the picture = blank / letter-only
MIN_WEBP_BYTES = _env("MIN_WEBP_BYTES", 12000, int)  # a real 1200px photo is never this light
TIME_BUDGET_MIN = _env("TIME_BUDGET_MIN", 45, float)
RESOLVE_PER_RUN = _env("RESOLVE_PER_RUN", 200, int)
DAILY_PLACE_CAP = _env("DAILY_PLACE_CAP", 4000, int)    # places scraped, rolling 24h (keeps volume polite to Google)
DAILY_PHOTO_CAP = _env("DAILY_PHOTO_CAP", 3000, int)    # photo downloads, rolling 24h
MIN_PLACES_PER_SCRAPE = _env("MIN_PLACES_PER_SCRAPE", 200, int)  # daily quota needed to start one area scrape
# Retry policy for unresolved anchors (see retry_unresolved)
RETRY_PER_RUN = _env("RETRY_PER_RUN", 5, int)                    # unresolved anchors retried per run
RETRY_MAX_EMPTY = _env("RETRY_MAX_EMPTY", 3, int)                # retries when the geocoder returned nothing
RETRY_EMPTY_COOLDOWN_H = _env("RETRY_EMPTY_COOLDOWN_H", 24, float)
RETRY_MAX_MISMATCH = _env("RETRY_MAX_MISMATCH", 1, int)          # retries when it returned the wrong place
RETRY_MISMATCH_COOLDOWN_H = _env("RETRY_MISMATCH_COOLDOWN_H", 720, float)
RETRY_TRANSIENT_COOLDOWN_H = _env("RETRY_TRANSIENT_COOLDOWN_H", 1, float)

# Greater Nairobi / Kiambu / Thika / Juja / Kajiado / Machakos bounding box (sanity check for resolved anchors).
# lat_min is -1.60 so Machakos Town (about -1.52) is inside.
BBOX = (-1.60, -0.85, 36.50, 37.30)  # lat_min, lat_max, lng_min, lng_max

NOMINATIM_UA = "rada-seeder/1.0 (https://github.com/chocolatepapi123/rada2026)"

YUNET_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_detection_yunet/face_detection_yunet_2023mar.onnx"
)

# Google Maps search terms per group.
TERMS = {
    "eat": ["restaurant", "fast food", "nyama choma", "pizza"],
    "cafes": ["cafe", "coffee shop", "bakery", "ice cream"],
    "nightlife": ["bar", "pub", "night club", "lounge"],
    "outdoors": ["park", "garden"],
    "fun": ["arcade", "gaming zone", "bowling", "museum", "art gallery"],
    "sports": ["gym", "sports club", "swimming pool"],
    "stays": ["hotel", "hostel", "guest house"],
}

# --------------------------------------------------------------------------- categories

# First match on the place's PRIMARY Google category name wins (exact-category rule).
CATEGORY_RULES = [
    (r"night ?club|disco|karaoke|\blounge\b|hookah", "Clubs & Lounges"),
    (r"\b(bar|pub|tavern|brewery|beer|cocktail|wine|sports bar|taproom)\b", "Bars & Chill Spots"),
    (r"ice cream|gelato|frozen yogurt|dessert|candy|chocolate|donut|doughnut|waffle|crepe", "Desserts & Ice Cream"),
    (r"\bcaf[eé]\b|coffee|bakery|patisserie|tea (house|room)|cake|bagel|pastry", "Cafes & Bakeries"),
    (r"fast food|burger|pizza|sandwich|chicken|fried|takeaway|take out|hot dog|kebab|shawarma|fries|snack", "Fast Food"),
    (r"barbecue|bbq|grill|steak|nyama|butcher", "Nyama Choma & Grills"),
    (r"restaurant|eatery|diner|canteen|food court|buffet|brasserie|bistro|kitchen|dhaba", "Restaurants"),
    (r"resort|campground|camping|safari lodge|eco ?lodge", "Getaways & Resorts"),
    (r"hotel|lodge|guest ?house|hostel|motel|inn\b|bed (&|and) breakfast|apartment", "Hotels & Stays"),
    (r"garden", "Garden Hangouts"),
    (r"\bpark\b|nature|forest|trail|reserve|picnic|botanical|recreation area|lake|hiking", "Outdoors & Nature"),
    (r"arcade|amusement|bowling|video game|gaming|billiard|pool hall|escape room|go.?kart|laser|snooker", "Gaming & Arcades"),
    (r"museum|art gallery|gallery|cultural|theat(er|re)|performing arts|auditorium", "Arts & Culture"),
    (r"gym|fitness|sports|stadium|swimming|golf|yoga|football|tennis|basketball|martial|climbing|adventure|athletic|racket", "Sports & Adventure"),
    (r"tourist attraction|event venue|entertainment|recreation|community center|club\b", "Hangouts & Leisure"),
]
CATEGORY_GROUP = {
    "Restaurants": "eat", "Fast Food": "eat", "Nyama Choma & Grills": "eat",
    "Cafes & Bakeries": "cafes", "Desserts & Ice Cream": "cafes",
    "Bars & Chill Spots": "nightlife", "Clubs & Lounges": "nightlife", "Rooftops": "nightlife",
    "Outdoors & Nature": "outdoors", "Garden Hangouts": "outdoors",
    "Gaming & Arcades": "fun", "Arts & Culture": "fun", "Hangouts & Leisure": "fun",
    "Sports & Adventure": "sports", "Hotels & Stays": "stays", "Getaways & Resorts": "stays",
    "Date Spots": "eat",
}
EXCLUDE_RE = re.compile(
    r"school|universit|college|institute|academy|church|mosque|temple|hospital|clinic|pharmac|chemist|"
    r"\bbank\b|\batm\b|insurance|gas station|petrol|fuel|supermarket|grocery|convenience|mini ?market|wholesale|"
    r"salon|barber|beauty|massage|car wash|car repair|car dealer|garage|real estate|lawyer|advocate|accountant|"
    r"cyber|internet|printing|stationery|book ?(shop|store)|laundry|dry clean|hardware|electronics|"
    r"cell ?phone|mobile|tailor|boutique|clothing|shoe|furniture|cemetery|funeral|police|post office|"
    r"government|embassy|office|sacco|studio apartment|\bngo\b|foundation",
    re.I,
)
_COMPILED_RULES = [(re.compile(p, re.I), c) for p, c in CATEGORY_RULES]

# Date Spots is deliberately narrow. It is set as the MAIN category (the database insert trigger keeps a valid
# main category but rebuilds extra_categories itself, so an extra tag set here would be lost).
# 1) Google primary category that is itself date-oriented (never lodging or fast food):
DATE_CATEGORY_RE = re.compile(r"romantic|candle ?lit", re.I)
DATE_CATEGORY_BLOCK_RE = re.compile(
    r"hotel|lodg|guest ?house|hostel|motel|resort|\binn\b|apartment|fast food|takeaway|take out|burger|pizza|sandwich|chicken",
    re.I)
# 2) An explicit romantic cue in the NAME, only on an eating/drinking place (never hotels, fast food, grills):
DATE_NAME_RE = re.compile(
    r"romantic|candle ?light|candle ?lit|date night|sunset (deck|lounge|terrace|view)|"
    r"lovers'? ?(lane|nest|spot|corner|deck)", re.I)
DATE_NAME_ELIGIBLE = {"Restaurants", "Cafes & Bakeries", "Bars & Chill Spots", "Desserts & Ice Cream", "Garden Hangouts"}
DATE_NAME_BLOCK_RE = re.compile(r"hotel|lodge|\binn\b|guest ?house|hostel|pizza|burger|chicken|nyama|choma|grill|bbq", re.I)


def categorize(name, category_name):
    """Ordered list of RADA categories (main first), from the place's primary category name."""
    cn = (category_name or "").strip()
    if not cn or EXCLUDE_RE.search(cn):
        return []
    main = next((c for rx, c in _COMPILED_RULES if rx.search(cn)), None)
    if DATE_CATEGORY_RE.search(cn) and not DATE_CATEGORY_BLOCK_RE.search(cn):
        main = "Date Spots"
    if not main:
        return []
    n = (name or "").lower()
    cats = [main]
    if re.search(r"nyama|choma", n) and main in ("Restaurants", "Fast Food", "Bars & Chill Spots"):
        cats = ["Nyama Choma & Grills"] + [c for c in cats if c != "Nyama Choma & Grills"]
    if re.search(r"rooftop|roof top|sky ?bar|skyline", n) and "Rooftops" not in cats:
        cats.append("Rooftops")
    if "garden" in n and "Garden Hangouts" not in cats:
        cats.append("Garden Hangouts")
    if cats[0] in DATE_NAME_ELIGIBLE and DATE_NAME_RE.search(n) and not DATE_NAME_BLOCK_RE.search(n):
        cats = ["Date Spots"] + cats
    return cats


# --------------------------------------------------------------------------- small helpers

STATS = {
    "places": 0, "photos_downloaded": 0, "photos_face": 0, "photos_other": 0,
    "photos_blank": 0, "photos_dup": 0, "spots_added": 0, "spots_skipped_photos": 0, "anchors_done": 0, "scrapes": 0,
}
DAY_USED = {"places": 0, "photos": 0}
SEEDED_BASE = {"n": 0}  # spots the seeder had added before this run started
EMPTY = {"n": 0, "ids": []}  # consecutive anchors where the scraper returned nothing
T0 = time.time()


class Fatal(Exception):
    """Stop the whole run and do not chain (bad token, no credit, bad config)."""


class StopRun(Exception):
    """Time budget or daily cap reached mid-anchor; the anchor resumes next run."""


class NominatimTransientError(Exception):
    """Temporary geocoding failure (timeout, 429 rate limit, 5xx, network or parse error)."""


class RetryableAnchorError(Exception):
    """Temporary anchor processing error (scraper timeout, transient scrape error); keep pending."""


def log(*a):
    print(*a, flush=True)


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def ts_url(dt):
    """Timestamp safe to put in a URL query (no '+', which PostgREST reads as a space)."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def haversine(lat1, lng1, lat2, lng2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def norm(s):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower())).strip()


def time_ok():
    return time.time() - T0 < TIME_BUDGET_MIN * 60


def places_left():
    return DAILY_PLACE_CAP - DAY_USED["places"] - STATS["places"]


def photos_left():
    return DAILY_PHOTO_CAP - DAY_USED["photos"] - STATS["photos_downloaded"]


def places_ok():
    """Enough daily place quota left to START one area scrape (a scrape returns hundreds of places).
    Used everywhere a run decides to continue/chain, so a small remainder (1..MIN-1) can never leave
    a job that picks an anchor, refuses to scrape it, and repeats."""
    return places_left() >= min(MIN_PLACES_PER_SCRAPE, DAILY_PLACE_CAP)


def photos_ok():
    """Enough daily photo quota left to complete at least one spot (needs MIN_CLEAN_PHOTOS downloads)."""
    return photos_left() >= min(max(MIN_CLEAN_PHOTOS, 1), DAILY_PHOTO_CAP)


def caps_ok():
    return places_ok() and photos_ok()


def total_cap_reached():
    return SEEDED_BASE["n"] + STATS["spots_added"] >= TOTAL_SPOT_CAP


def write_output(chain):
    p = os.environ.get("GITHUB_OUTPUT")
    if p:
        with open(p, "a") as f:
            f.write(f"chain={'true' if chain else 'false'}\n")
    log(f"chain={'true' if chain else 'false'}")


# --------------------------------------------------------------------------- supabase REST


def sb(method, path, json=None, prefer=None):
    h = {
        "apikey": SERVICE_KEY,
        "Authorization": f"Bearer {SERVICE_KEY}",
        "Content-Type": "application/json",
    }
    if prefer:
        h["Prefer"] = prefer
    for attempt in range(3):
        r = requests.request(method, f"{SUPABASE_URL}/rest/v1/{path}", headers=h, json=json, timeout=60)
        if r.status_code in (502, 503, 504, 429):
            time.sleep(2 * (attempt + 1))
            continue
        if r.status_code >= 300:
            raise RuntimeError(f"supabase {method} {path[:80]} -> {r.status_code}: {r.text[:300]}")
        return r.json() if r.text else None
    raise RuntimeError(f"supabase {method} {path[:80]} failed after retries")


def sb_all(path, order, page=1000):
    out, off = [], 0
    sep = "&" if "?" in path else "?"
    while True:
        rows = sb("GET", f"{path}{sep}order={order}&limit={page}&offset={off}")
        out += rows
        if len(rows) < page:
            return out
        off += page


def switch_enabled():
    rows = sb("GET", "feature_switches?key=eq.seeder_enabled&select=enabled")
    return bool(rows and rows[0].get("enabled"))


def switch_is_explicitly_disabled():
    """Require the kill-switch row to exist and explicitly read enabled=false."""
    rows = sb("GET", "feature_switches?key=eq.seeder_enabled&select=enabled")
    return len(rows) == 1 and rows[0].get("enabled") is False


def set_switch(value):
    sb(
        "POST", "feature_switches?on_conflict=key",
        json=[{"key": "seeder_enabled", "enabled": value, "updated_at": now_iso(),
               "note": "Campus seeder: true = runs keep chaining; false = stop"}],
        prefer="resolution=merge-duplicates,return=minimal",
    )


# --------------------------------------------------------------------------- google maps scraper


def gmaps_zoom(radius_m):
    if radius_m <= 1500:
        return 15
    if radius_m <= 3000:
        return 14
    if radius_m <= 5000:
        return 13
    return 12


def parse_results(path):
    """gosom writes one JSON object per line (or a JSON array). Accept both."""
    if not os.path.exists(path):
        return []
    text = open(path, encoding="utf-8", errors="replace").read().strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            return json.loads(text)
        except ValueError:
            pass
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def gmaps_scrape(queries, lat, lng, radius_m):
    """Run gosom/google-maps-scraper in Docker for these search terms around a point."""
    work = tempfile.mkdtemp(prefix="gmaps_")
    try:
        with open(os.path.join(work, "queries.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(queries) + "\n")
        cmd = [
            "docker", "run", "--rm", "--shm-size=1g", "-v", f"{work}:/work", GMAPS_IMAGE,
            "-input", "/work/queries.txt", "-results", "/work/results.json", "-json",
            "-depth", str(GMAPS_DEPTH), "-c", str(GMAPS_CONCURRENCY), "-lang", "en",
            "-geo", f"{lat},{lng}", "-zoom", str(gmaps_zoom(radius_m)), "-radius", str(int(radius_m)),
            "-exit-on-inactivity", "3m",
        ]
        STATS["scrapes"] += 1
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=GMAPS_TIMEOUT_MIN * 60)
        except FileNotFoundError:
            raise Fatal("docker is not available on this runner")
        except subprocess.TimeoutExpired as e:
            raise RetryableAnchorError(f"scraper exceeded {GMAPS_TIMEOUT_MIN} min") from e
        items = parse_results(os.path.join(work, "results.json"))
        if r.returncode != 0 and not items:
            tail = "\n".join((r.stderr or r.stdout or "").strip().splitlines()[-12:])
            if "Unable to find image" in tail or "pull access denied" in tail or "invalid reference" in tail:
                raise Fatal("could not pull the scraper image: " + tail[-300:])
            raise RetryableAnchorError(f"scraper exit {r.returncode}: {tail[-300:]}")
        return items
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _first_present(*vals):
    for v in vals:
        if v is None:
            continue
        if isinstance(v, str) and not v.strip():
            continue
        return v
    return None


def _extract_place_id(raw):
    pid = _first_present(raw.get("place_id"), raw.get("placeId"))
    if isinstance(pid, str):
        return pid.strip()
    cid = raw.get("cid")
    if cid is not None:
        cid_s = str(cid).strip()
        if cid_s and cid_s != "0":
            return f"cid:{cid_s}"
    did = _first_present(raw.get("data_id"), raw.get("dataId"))
    if did is not None:
        return str(did).strip()
    link = _first_present(raw.get("link"), raw.get("url"))
    if isinstance(link, str):
        m = re.search(r"[?&]query_place_id=([^&]+)", link)
        if m:
            return m.group(1).strip()
    return None


def normalize(raw):
    """gosom place record -> the field names the rest of the seeder uses."""
    gps = raw.get("gps_coordinates") if isinstance(raw.get("gps_coordinates"), dict) else {}
    loc = raw.get("location") if isinstance(raw.get("location"), dict) else {}
    lat = _first_present(
        raw.get("latitude"), raw.get("lat"),
        gps.get("latitude"), gps.get("lat"),
        loc.get("lat"), loc.get("latitude"),
    )
    # Note: gosom/google-maps-scraper Entry uses json:"longtitude" (legacy spelling) in addition to "longitude".
    lng = _first_present(
        raw.get("longitude"), raw.get("longtitude"), raw.get("lng"), raw.get("lon"),
        gps.get("longitude"), gps.get("longtitude"), gps.get("lng"), gps.get("lon"),
        loc.get("lng"), loc.get("longitude"), loc.get("longtitude"), loc.get("lon"),
    )
    imgs = []
    for im in (raw.get("images") or raw.get("imageUrls") or []):
        u = _first_present(im.get("image"), im.get("url")) if isinstance(im, dict) else im
        if isinstance(u, str):
            u = u.strip()
            if u.startswith("http") and u not in imgs:
                imgs.append(u)
    for extra in (raw.get("thumbnail"), raw.get("imageUrl")):
        if isinstance(extra, str):
            extra = extra.strip()
            if extra.startswith("http") and extra not in imgs:
                imgs.append(extra)
    hours = []
    oh = raw.get("open_hours") or {}
    if isinstance(oh, dict):
        for day, v in oh.items():
            hours.append({"day": day, "hours": ", ".join(v) if isinstance(v, list) else str(v)})
    status = str(raw.get("status") or "").lower()
    ca = raw.get("complete_address") or {}
    pid = _extract_place_id(raw)

    cat_name = _first_present(raw.get("category"), raw.get("categoryName"))
    if not cat_name and isinstance(raw.get("categories"), list):
        cat_name = _first_present(*[c for c in raw["categories"] if isinstance(c, str)])

    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    rating = num(_first_present(raw.get("review_rating"), raw.get("totalScore")))
    reviews = int(num(_first_present(raw.get("review_count"), raw.get("reviewsCount"))) or 0)

    return {
        "placeId": pid,
        "title": _first_present(raw.get("title"), raw.get("name")),
        "location": {"lat": num(lat), "lng": num(lng)},
        "categoryName": cat_name,
        "categories": [c for c in (raw.get("categories") or []) if isinstance(c, str) and c.strip()],
        "totalScore": rating,
        "reviewsCount": reviews,
        "imageUrls": imgs,
        "address": raw.get("address"),
        "openingHours": hours,
        "phone": _first_present(raw.get("phone"), raw.get("phoneUnformatted")),
        "website": _first_present(raw.get("web_site"), raw.get("website")),
        "neighborhood": (ca.get("borough") or None) if isinstance(ca, dict) else None,
        "permanentlyClosed": bool(raw.get("permanentlyClosed")) or "permanent" in status,
        "temporarilyClosed": bool(raw.get("temporarilyClosed")) or "temporar" in status,
    }


def scrape_area(a):
    terms = [t for g in GROUPS for t in TERMS.get(g, [])]
    if not terms:
        raise Fatal("GROUPS has no known groups")
    raw = gmaps_scrape(terms, a["lat"], a["lng"], float(a.get("radius_m") or 1500))
    items = [normalize(r) for r in raw if isinstance(r, dict)]
    STATS["places"] += len(items)
    return items


# --------------------------------------------------------------------------- face-free images

_FACE = {}


def _face_models():
    if _FACE:
        return _FACE
    import cv2  # lazy: only the real run needs OpenCV

    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "face_detection_yunet_2023mar.onnx")
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        r = requests.get(YUNET_URL, timeout=60)
        r.raise_for_status()
        if len(r.content) < 100_000:
            raise Fatal("YuNet model download looks wrong; refusing to seed without a face detector")
        with open(path, "wb") as f:
            f.write(r.content)
    try:
        yunet = cv2.FaceDetectorYN.create(path, "", (320, 320), FACE_SCORE, 0.3, 5000)
    except Exception as e:  # noqa: BLE001
        raise Fatal(f"YuNet failed to load: {e}")
    haar = [cv2.CascadeClassifier(cv2.data.haarcascades + f)
            for f in ("haarcascade_frontalface_default.xml", "haarcascade_profileface.xml")]
    if any(c.empty() for c in haar):
        raise Fatal("Haar cascades missing from OpenCV install")
    _FACE.update({"yunet": yunet, "haar": haar})
    return _FACE


def has_face(pil_img):
    import cv2
    import numpy as np

    m = _face_models()
    bgr = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
    h, w = bgr.shape[:2]
    m["yunet"].setInputSize((w, h))
    _, faces = m["yunet"].detect(bgr)
    if faces is not None and len(faces) > 0:
        return True
    gray = cv2.equalizeHist(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))
    for c in m["haar"]:
        if len(c.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=6, minSize=(28, 28))) > 0:
            return True
    return False


def is_blank(pil_img):
    """True for plain-colour pictures and a letter / initials / logo on a flat background:
    one colour (16 levels per channel) covers BLANK_SHARE of a 64x64 copy."""
    import numpy as np

    small = np.array(pil_img.convert("RGB").resize((64, 64)))
    q = (small >> 4).reshape(-1, 3).astype(np.int32)
    codes = q[:, 0] * 256 + q[:, 1] * 16 + q[:, 2]
    top = np.bincount(codes).max()
    return top / codes.size >= BLANK_SHARE


def dhash(pil_img):
    """64-bit difference hash as 16 hex chars; survives resizing and re-compression."""
    import numpy as np

    g = np.array(pil_img.convert("L").resize((9, 8)), dtype=np.int16)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    return f"{int(''.join('1' if b else '0' for b in bits), 2):016x}"


def process_image(raw):
    """bytes -> (webp_bytes, None, hash) or (None, stats_key_for_reject, None)."""
    from PIL import Image

    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
        im = im.convert("RGB")
    except Exception:  # noqa: BLE001
        return None, "photos_other", None
    w, h = im.size
    if min(w, h) < 500:
        return None, "photos_other", None
    scale = 1200.0 / max(w, h)
    if scale < 1:
        im = im.resize((round(w * scale), round(h * scale)), Image.LANCZOS)
    if is_blank(im):
        return None, "photos_blank", None
    if has_face(im):
        return None, "photos_face", None
    digest = dhash(im)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=78, method=4)
    data = buf.getvalue()
    if len(data) > 350_000:
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=62, method=4)
        data = buf.getvalue()
    if len(data) < MIN_WEBP_BYTES:
        return None, "photos_blank", None
    return data, None, digest


def image_url_1200(url):
    """Google photo URLs end in =w1920-h1080-k-no style size flags; ask for 1200 wide."""
    if "googleusercontent.com" in url or "ggpht.com" in url:
        base = re.sub(r"=[^=/]*$", "", url)
        return base + "=w1200"
    return url


def fetch_image(url):
    STATS["photos_downloaded"] += 1
    try:
        r = requests.get(image_url_1200(url), timeout=40)
    except requests.RequestException:
        return None
    if r.status_code != 200 or not r.content:
        return None
    return r.content


# --------------------------------------------------------------------------- queue steps


def default_radius(kind, typ):
    if kind == "zone":
        return 2200
    return 2500 if typ.lower() in ("university", "university college") else 1500


def read_institutions_csv(region=None):
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "institutions.csv")
    with open(path, encoding="utf-8", newline="") as f:
        rows = [r for r in csv.DictReader(f) if (r.get("institution") or "").strip()]
    payload = []
    region_map = {}
    for r in rows:
        institution = r["institution"].strip()
        area = (r.get("area") or "").strip()
        row_region = (r.get("region") or "").strip()
        if row_region not in VALID_REGIONS:
            raise Fatal(f"institutions.csv row ({institution!r}, {area!r}) has invalid region {row_region!r}")
        region_map[(institution, area)] = row_region
        if region is not None and row_region != region:
            continue
        kind = (r.get("kind") or "institution").strip() or "institution"
        typ = (r.get("type") or "").strip()
        radius = int(float(r["radius_m"])) if (r.get("radius_m") or "").strip() else default_radius(kind, typ)
        payload.append({
            "institution": institution,
            "area": area,
            "county": (r.get("county") or "").strip(),
            "inst_type": typ,
            "kind": kind,
            "radius_m": radius,
            "region": row_region,
        })
    return payload, region_map


def load_institutions(region=None):
    payload, _ = read_institutions_csv(region=region)
    if payload:
        sb("POST", "seed_anchors?on_conflict=institution,area", json=payload,
           prefer="resolution=merge-duplicates,return=minimal")
    scope = region or "all"
    log(f"institutions.csv ({scope}): {len(payload)} rows synced")


def reset_stale():
    cutoff = ts_url(datetime.now(timezone.utc) - timedelta(hours=2))
    sb("PATCH", f"seed_anchors?seed_status=eq.running&updated_at=lt.{cutoff}",
       json={"seed_status": "pending", "updated_at": now_iso()}, prefer="return=minimal")


GENERIC = {"campus", "kenya", "nairobi", "the", "and", "of", "for", "in", "at", "college",
           "university", "institute", "centre", "center", "town"}


def name_matches(institution, display_name, address):
    toks = [t for t in norm(institution).split() if len(t) >= 3 and t not in GENERIC]
    if not toks:
        return True
    hay = norm(f"{display_name} {address}")
    hit = sum(1 for t in toks if t in hay)
    return hit / len(toks) >= 0.5


def in_bbox(lat, lng):
    return BBOX[0] <= lat <= BBOX[1] and BBOX[2] <= lng <= BBOX[3]


def nominatim_search(q):
    req_exc = getattr(requests, "RequestException", Exception)
    timeout_exc = getattr(requests, "Timeout", TimeoutError)
    try:
        r = requests.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": q, "format": "jsonv2", "limit": 5, "countrycodes": "ke",
                    "viewbox": f"{BBOX[2]},{BBOX[1]},{BBOX[3]},{BBOX[0]}", "bounded": 1},
            headers={"User-Agent": NOMINATIM_UA}, timeout=30,
        )
    except timeout_exc as e:
        raise NominatimTransientError(f"nominatim timeout: {e}") from e
    except req_exc as e:
        raise NominatimTransientError(f"nominatim request failed: {e}") from e
    time.sleep(1.1)  # Nominatim policy: max 1 request per second
    if r.status_code == 429:
        time.sleep(30)
        raise NominatimTransientError("nominatim rate limit (429)")
    if r.status_code != 200:
        raise NominatimTransientError(f"nominatim HTTP {r.status_code}")
    try:
        data = r.json()
    except ValueError as e:
        raise NominatimTransientError(f"nominatim invalid JSON: {e}") from e
    if not isinstance(data, list):
        raise NominatimTransientError("nominatim unexpected JSON payload")
    return data


RETRY_MARK_RE = re.compile(r"\s*\[retry n=(\d+) next=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\]\s*$")


def parse_retry(note):
    """note -> (base_note, retries_used, next_eligible or None)."""
    m = RETRY_MARK_RE.search(note or "")
    if not m:
        return note or "", 0, None
    due = datetime.strptime(m.group(2), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return note[:m.start()], int(m.group(1)), due


def is_mismatch(base_note):
    """True when the geocoder answered with a place that did not match. An empty answer, or any
    note we do not recognise, is treated as possibly temporary."""
    prefix = "no confident match (top result: "
    return base_note.startswith(prefix) and not base_note.startswith(prefix + "no result")


def retry_note(base_note, retries, cooldown_h):
    due = ts_url(datetime.now(timezone.utc) + timedelta(hours=cooldown_h))
    return f"{base_note[:150]} [retry n={retries} next={due}]"


def no_match_note(results, retries):
    top = (results[0].get("display_name") if results else None) or "no result"
    base = f"no confident match (top result: {top[:90]})"
    return retry_note(base, retries, RETRY_MISMATCH_COOLDOWN_H if results else RETRY_EMPTY_COOLDOWN_H)


def retry_due(row, now):
    base, retries, due = parse_retry(row.get("note"))
    limit = RETRY_MAX_MISMATCH if is_mismatch(base) else RETRY_MAX_EMPTY
    return retries < limit and (due is None or now >= due)


def geocode_anchor(r):
    place_hint = r.get("area") or r.get("county") or ""
    results = nominatim_search(f"{r['institution']}, {place_hint}, Kenya".replace(" ,", ","))
    if not results and place_hint:
        results = nominatim_search(f"{r['institution']}, Kenya")
    return results


def resolved_patch(r, results):
    """Patch fields for the first confident match, or None."""
    for p in results:
        try:
            lat, lng = float(p["lat"]), float(p["lon"])
        except (KeyError, ValueError, TypeError):
            continue
        if not in_bbox(lat, lng):
            continue
        if name_matches(r["institution"], p.get("display_name", ""), ""):
            return {
                "lat": lat,
                "lng": lng,
                "place_id": f"osm:{p.get('osm_type', '')}{p.get('osm_id', '')}",
                "resolved_name": (p.get("display_name") or "")[:200],
                "resolve_status": "resolved",
                "updated_at": now_iso(),
            }
    return None


def resolve_pending(limit):
    rows = sb("GET", f"seed_anchors?resolve_status=eq.pending&select=*&order=institution.asc&limit={limit}")
    ok = bad = transient_errors = 0
    for r in rows:
        try:
            results = geocode_anchor(r)
        except NominatimTransientError as e:
            transient_errors += 1
            log(f"resolve transient error for {r['institution']!r}: {e}")
            sb(
                "PATCH",
                f"seed_anchors?id=eq.{r['id']}",
                json={
                    "resolve_status": "pending",
                    "seed_status": "pending",
                    "note": f"geocoding retry needed: {e}"[:200],
                    "updated_at": now_iso(),
                },
                prefer="return=minimal",
            )
            if "429" in str(e):
                log("nominatim rate limit hit; stopping resolve_pending pass cleanly")
                break
            continue

        patch = resolved_patch(r, results)
        if patch:
            patch["seed_status"] = "pending"
            ok += 1
        else:
            patch = {
                "resolve_status": "unresolved",
                "seed_status": "pending",
                "note": no_match_note(results, 0),
                "updated_at": now_iso(),
            }
            bad += 1
        sb("PATCH", f"seed_anchors?id=eq.{r['id']}", json=patch, prefer="return=minimal")
    log(f"resolve: {ok} resolved, {bad} unresolved, {transient_errors} transient errors")


def retry_unresolved(limit):
    """Retry a few unresolved anchors whose cooldown has passed and retry allowance remains.
    Scoped to RADAA_REGION when set. Never touches region, seed_status or spots_added."""
    if limit <= 0:
        return
    region = os.environ.get("RADAA_REGION")
    if region and region not in VALID_REGIONS:
        raise Fatal(f"invalid RADAA_REGION {region!r}")
    scope = f"&region=eq.{region}" if region else ""
    rows = sb_all(f"seed_anchors?resolve_status=eq.unresolved&seed_status=eq.pending{scope}&select=*",
                  "institution.asc,area.asc")
    now = datetime.now(timezone.utc)
    due = [r for r in rows if retry_due(r, now)]
    due.sort(key=lambda r: parse_retry(r.get("note"))[1])  # least-tried first
    ok = bad = transient_errors = 0
    for r in due[:limit]:
        if not time_ok():
            break
        base, retries, _ = parse_retry(r.get("note"))
        # guard: only write if the row is still unresolved
        path = f"seed_anchors?id=eq.{r['id']}&resolve_status=eq.unresolved"
        try:
            results = geocode_anchor(r)
        except NominatimTransientError as e:
            transient_errors += 1
            log(f"retry transient error for {r['institution']!r}: {e}")
            # does not use up a retry
            sb("PATCH", path, json={"note": retry_note(base, retries, RETRY_TRANSIENT_COOLDOWN_H),
                                    "updated_at": now_iso()}, prefer="return=minimal")
            if "429" in str(e):
                break
            continue
        patch = resolved_patch(r, results)
        if patch:
            patch["note"] = f"resolved on retry {retries + 1}"
            ok += 1
        else:
            patch = {"note": no_match_note(results, retries + 1), "updated_at": now_iso()}
            bad += 1
        sb("PATCH", path, json=patch, prefer="return=minimal")
    log(f"retry unresolved: {len(due)} due, {ok} resolved, {bad} still unresolved, "
        f"{transient_errors} transient errors")


def plan_clusters(centers, pending):
    """centers: [(id, lat, lng, label, radius_m)] of ALREADY PROCESSED valid centers
    (resolve_status='resolved', seed_status='done', spots_added > 0).
    pending: [{id, lat, lng, institution, radius_m}].
    An anchor is covered if it sits well inside a valid processed center's circle (within 40%
    of its radius) or its whole circle fits inside. Pending anchors are NEVER promoted to
    coverage centers before they have actually completed with spots_added > 0.
    Returns [(anchor_id, center_id, covered_by_label)]."""
    valid_centers = list(centers)
    covered = []
    for a in pending:
        if a.get("lat") is None or a.get("lng") is None:
            continue
        ar = a.get("radius_m") or 1500
        hit = None
        for c in valid_centers:
            cid, clat, clng, clabel, cr = c
            d = haversine(clat, clng, a["lat"], a["lng"])
            if d <= 0.4 * cr or d + ar <= cr:
                hit = c
                break
        if hit:
            covered.append((a["id"], hit[0], hit[3]))
    return covered


def cluster():
    done = sb(
        "GET",
        "seed_anchors?resolve_status=eq.resolved&seed_status=eq.done"
        "&spots_added=gt.0&select=id,lat,lng,institution,area,radius_m,spots_added",
    )
    centers = [
        (d["id"], d["lat"], d["lng"], d["institution"], d.get("radius_m") or 1500)
        for d in done
        if d.get("lat") is not None and d.get("lng") is not None and (d.get("spots_added") or 0) > 0
    ]
    pending = sb(
        "GET",
        "seed_anchors?resolve_status=eq.resolved&seed_status=eq.pending"
        "&spots_added=eq.0&select=id,lat,lng,institution,area,radius_m"
        "&order=radius_m.desc,institution.asc",
    )
    covered = plan_clusters(centers, pending)
    for aid, cid, label in covered:
        sb(
            "PATCH",
            f"seed_anchors?id=eq.{aid}",
            json={
                "seed_status": "covered",
                "covered_by_anchor_id": cid,
                "note": f"covered by {label}",
                "updated_at": now_iso(),
            },
            prefer="return=minimal",
        )
    log(f"cluster: {len(covered)} anchors marked covered by processed nearby centers")


# --------------------------------------------------------------------------- seeding


def load_existing():
    spots = sb_all("unclaimedspots?select=google_place_id,name,latitude,longitude", "id.asc")
    skipped = sb_all("seed_skipped?select=place_id", "place_id.asc")
    try:
        seen = sb_all("photo_manifest?select=content_hash&content_hash=not.is.null", "path.asc")
    except Exception as e:  # noqa: BLE001
        log(f"WARN could not load photo hashes (run the content_hash migration): {e}")
        seen = []
    ex = {
        "hashes": {r["content_hash"] for r in seen if r.get("content_hash")},
        "pids": {s["google_place_id"] for s in spots if s.get("google_place_id")},
        "names": [(norm(s["name"]), s["latitude"], s["longitude"]) for s in spots
                  if s.get("latitude") is not None and s.get("longitude") is not None],
        "skipped": {s["place_id"] for s in skipped},
    }
    log(f"existing: {len(spots)} spots, {len(ex['skipped'])} skipped place ids, {len(ex['hashes'])} photo hashes")
    return ex


def hours_list(item):
    out = []
    for h in item.get("openingHours") or []:
        if isinstance(h, dict) and h.get("day"):
            out.append(f"{h['day']}: {h.get('hours', '')}".strip())
    return out


REJECTION_KEYS = (
    "missing_place_id",
    "existing_place_id",
    "skipped_place_id",
    "closed_business",
    "missing_coords",
    "outside_radius",
    "missing_name",
    "unsupported_category",
    "duplicate_nearby_name",
    "insufficient_image_urls",
)


def new_rejection_counts():
    return {k: 0 for k in REJECTION_KEYS}


def evaluate(item, a, ex, rejects=None):
    """Normalized scraped place -> candidate dict, or None if it does not qualify.
    Note: External Google ratings and review counts are never used to disqualify places."""
    def reject(reason):
        if rejects is not None:
            rejects[reason] = rejects.get(reason, 0) + 1
        return None

    pid = item.get("placeId")
    if not pid:
        return reject("missing_place_id")
    if pid in ex["pids"]:
        return reject("existing_place_id")
    if pid in ex["skipped"]:
        return reject("skipped_place_id")
    if item.get("permanentlyClosed") or item.get("temporarilyClosed"):
        return reject("closed_business")
    loc = item.get("location") or {}
    lat, lng = loc.get("lat"), loc.get("lng")
    if lat is None or lng is None or (lat == 0 and lng == 0):
        return reject("missing_coords")
    # a little slack: the scraper's search circle is approximate
    if haversine(a["lat"], a["lng"], lat, lng) > float(a.get("radius_m") or 1500) * 1.1:
        return reject("outside_radius")
    name = (item.get("title") or "").strip()
    if not name:
        return reject("missing_name")
    cats = categorize(name, item.get("categoryName"))
    if not cats or CATEGORY_GROUP.get(cats[0]) not in GROUPS:
        return reject("unsupported_category")
    nk = norm(name)
    for k, la, ln in ex["names"]:
        if k == nk and haversine(la, ln, lat, lng) < 150:
            return reject("duplicate_nearby_name")
    imgs = [u for u in (item.get("imageUrls") or []) if isinstance(u, str) and u.startswith("http")]
    if len(imgs) < MIN_CLEAN_PHOTOS:
        return reject("insufficient_image_urls")
    return {"item": item, "pid": pid, "name": name, "lat": lat, "lng": lng, "cats": cats,
            "images": imgs, "score": len(imgs)}


def r2_client():
    import boto3

    return boto3.client(
        "s3", endpoint_url=f"https://{R2_ACCOUNT_ID}.r2.cloudflarestorage.com",
        aws_access_key_id=R2_KEY_ID, aws_secret_access_key=R2_SECRET, region_name="auto",
    )


def add_spot(c, a, ex, s3):
    p, pid = c["item"], c["pid"]
    if pid in ex["pids"] or pid in ex["skipped"]:
        return False
    kept, kept_hashes = [], []
    candidates = c["images"][:MAX_PHOTO_CANDIDATES]
    tried = 0
    for u in candidates:
        if len(kept) >= MAX_PHOTOS or photos_left() <= 0:
            break
        tried += 1
        raw = fetch_image(u)
        if not raw:
            STATS["photos_other"] += 1
            continue
        data, reject, digest = process_image(raw)
        if data is None:
            STATS[reject] += 1
            continue
        if digest in ex["hashes"] or digest in kept_hashes:  # same picture already used: generic / duplicate
            STATS["photos_dup"] += 1
            continue
        kept.append(data)
        kept_hashes.append(digest)
    if len(kept) < MIN_CLEAN_PHOTOS and photos_left() <= 0 and tried < len(candidates):
        return False  # daily photo cap ran out mid-spot: not the place's fault, so do not blacklist it
    if len(kept) < MIN_CLEAN_PHOTOS:
        STATS["spots_skipped_photos"] += 1
        ex["skipped"].add(pid)
        sb("POST", "seed_skipped?on_conflict=place_id",
           json=[{"place_id": pid, "reason": f"only {len(kept)} usable photos (no faces, not blank, not duplicates)"}],
           prefer="resolution=ignore-duplicates,return=minimal")
        return False

    sid = str(uuid.uuid4())
    urls, manifest = [], []
    for i, data in enumerate(kept):
        key = f"spots/{sid}/{i + 1}.webp"
        s3.put_object(Bucket=R2_BUCKET, Key=key, Body=data, ContentType="image/webp",
                      CacheControl="public, max-age=31536000, immutable")
        urls.append(f"{R2_PUBLIC_BASE}/{key}")
        manifest.append({
            "path": key, "spot_id": sid, "google_place_id": pid, "name": c["name"],
            "address": p.get("address"), "latitude": c["lat"], "longitude": c["lng"],
            "gallery_pos": i, "is_thumbnail": i == 0, "size_bytes": len(data), "status": "keep",
            "content_hash": kept_hashes[i],
        })
    row = {
        "id": sid, "name": c["name"], "category": c["cats"][0], "extra_categories": c["cats"][1:3],
        "address": p.get("address"), "latitude": c["lat"], "longitude": c["lng"],
        "thumbnail": urls[0], "gallery": urls, "phone": p.get("phone") or p.get("phoneUnformatted"),
        "website": p.get("website"), "rating": p.get("totalScore") or 0,
        "reviews_count": p.get("reviewsCount") or 0, "is_claimed": False, "status": "unclaimed",
        "opening_hours": hours_list(p), "social_links": {},
        "neighborhood": p.get("neighborhood") or a.get("area") or a.get("county") or "Nairobi",
        "google_place_id": pid, "photos_mirrored_at": now_iso(),
        "photos_mirror_note": f"campus-seeder:{a['institution']}",
    }
    sb("POST", "unclaimedspots", json=row, prefer="return=minimal")
    try:
        sb("POST", "photo_manifest", json=manifest, prefer="return=minimal")
    except Exception as e:  # noqa: BLE001
        log(f"WARN manifest insert failed for {sid}: {e}")
    ex["pids"].add(pid)
    ex["hashes"].update(kept_hashes)
    ex["names"].append((norm(c["name"]), c["lat"], c["lng"]))
    STATS["spots_added"] += 1
    return True


def interleave_by_category(ranked):
    """Best-first inside each category, then round-robin across categories, so the
    per-place cap keeps a mix (cafes, bars, parks...) instead of 200 restaurants."""
    buckets = {}
    for e in ranked:
        buckets.setdefault(e["cats"][0], []).append(e)
    out = []
    while buckets:
        for cat in list(buckets):
            out.append(buckets[cat].pop(0))
            if not buckets[cat]:
                del buckets[cat]
    return out


def seed_anchor(a, ex, s3):
    """Returns (spots_added, finished, scraped, detail_note).
    finished=False means time, quotas, per-anchor cap, or global spot cap interrupted before
    all eligible candidates could be processed; the anchor must stay pending/retryable."""
    if not places_ok() or not time_ok():
        return 0, False, 0, "paused before scrape due to quota or time budget"
    items = scrape_area(a)
    rejects = new_rejection_counts()
    candidates = [e for e in (evaluate(i, a, ex, rejects=rejects) for i in items) if e]
    candidates.sort(key=lambda e: e["score"], reverse=True)
    deduped, seen_pids = [], set()
    for c in candidates:
        if c["pid"] in seen_pids:
            continue
        seen_pids.add(c["pid"])
        deduped.append(c)
    ranked = interleave_by_category(deduped)
    rej_summary = ", ".join(f"{k}={v}" for k, v in rejects.items() if v) or "none"
    log(f"  radius {int(a.get('radius_m') or 0)} m: scraped {len(items)} places, {len(ranked)} new candidates (rejected: {rej_summary})")
    added = 0
    for idx, c in enumerate(ranked):
        if added >= MAX_SPOTS_PER_ANCHOR:
            return added, False, len(items), f"paused at per-anchor cap ({added}/{MAX_SPOTS_PER_ANCHOR}; {len(ranked) - idx} candidates remaining)"
        if total_cap_reached():
            return added, False, len(items), f"paused at total spot cap ({TOTAL_SPOT_CAP}; {len(ranked) - idx} candidates remaining)"
        if not time_ok() or not photos_ok():
            return added, False, len(items), f"paused on time or photo quota ({len(ranked) - idx} candidates remaining)"
        if add_spot(c, a, ex, s3):
            added += 1
        elif not time_ok() or not photos_ok():
            return added, False, len(items), "paused mid-spot on time or photo quota"
    if len(items) > 0 and added == 0:
        if len(ranked) == 0:
            return 0, True, len(items), f"scraped {len(items)} places with 0 eligible candidates ({rej_summary})"
        return 0, True, len(items), f"scraped {len(items)} places, {len(ranked)} candidates, added 0 spots after photo checks"
    return added, True, len(items), ""


def pending_work():
    rows = sb("GET", "seed_anchors?seed_status=eq.pending&resolve_status=in.(pending,resolved)&select=id&limit=1")
    return bool(rows)


# --------------------------------------------------------------------------- main


def stop_seeder():
    """Turn the kill switch off using Supabase only; retried, then read back to confirm. Returns exit code."""
    last = None
    for attempt in range(4):
        try:
            set_switch(False)
            if switch_is_explicitly_disabled():
                log("seeder_enabled = false (confirmed)")
                write_output(False)
                return 0
            last = "switch still reads true after the update"
        except Exception as e:  # noqa: BLE001  (network errors, 4xx/5xx after sb retries)
            last = str(e)
        time.sleep(3 * (attempt + 1))
    log(f"STOP FAILED: {last}")
    write_output(False)
    return 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--enable", action="store_true", help="turn the kill switch on, then run")
    ap.add_argument("--stop", action="store_true", help="turn the kill switch off and exit")
    args = ap.parse_args()

    # STOP needs only Supabase: no R2 credentials, Docker, OpenCV or scraper image. It is checked first.
    missing = [k for k, v in {"SUPABASE_URL": SUPABASE_URL, "SUPABASE_SERVICE_ROLE_KEY": SERVICE_KEY}.items() if not v]
    if missing:
        log("Missing env: " + ", ".join(missing))
        write_output(False)
        return 1

    if args.stop:
        return stop_seeder()

    missing = [k for k, v in {
        "R2_ACCOUNT_ID": R2_ACCOUNT_ID, "R2_ACCESS_KEY_ID": R2_KEY_ID,
        "R2_SECRET_ACCESS_KEY": R2_SECRET, "R2_PUBLIC_BASE": R2_PUBLIC_BASE,
    }.items() if not v]
    if missing:
        log("Missing env: " + ", ".join(missing))
        write_output(False)
        return 1

    if os.environ.get("MIN_RATING") or os.environ.get("MIN_REVIEWS"):
        log("note: MIN_RATING/MIN_REVIEWS env vars are ignored; Radaa manages ratings/reviews internally")

    if args.enable:
        set_switch(True)
    if not switch_enabled():
        log("seeder_enabled is false; nothing to do")
        write_output(False)
        return 0

    run = sb("POST", "seed_runs", json=[{}], prefer="return=representation")[0]
    note = ""
    code = 0
    chain = False
    try:
        since = ts_url(datetime.now(timezone.utc) - timedelta(hours=24))
        for r in sb("GET", f"seed_runs?started_at=gte.{since}&select=searches,photos_downloaded"):
            DAY_USED["places"] += r.get("searches") or 0   # column `searches` stores places scraped
            DAY_USED["photos"] += r.get("photos_downloaded") or 0

        SEEDED_BASE["n"] = sum(r.get("spots_added") or 0 for r in
                               sb("GET", "seed_anchors?select=spots_added&limit=1000"))
        log(f"seeded so far: {SEEDED_BASE['n']} / {TOTAL_SPOT_CAP}")
        if total_cap_reached():
            set_switch(False)
            if os.environ.get("RADAA_REGION"):
                note = f"regional spot cap {TOTAL_SPOT_CAP} already reached for {os.environ['RADAA_REGION']}"
                log(note)
                sb("PATCH", f"seed_runs?id=eq.{run['id']}", json={"finished_at": now_iso(), "note": note[:300]},
                   prefer="return=minimal")
                write_output(False)
                return 0
            raise Fatal(f"total spot cap {TOTAL_SPOT_CAP} already reached; raise TOTAL_SPOT_CAP to continue")
        load_institutions()
        reset_stale()
        _face_models()  # fail fast, before spending any money
        resolve_pending(RESOLVE_PER_RUN)
        retry_unresolved(RETRY_PER_RUN)
        cluster()
        ex = load_existing()
        s3 = r2_client()

        deferred_ids = set()
        while time_ok() and caps_ok() and switch_enabled() and not total_cap_reached():
            excl = ""
            if deferred_ids and not os.environ.get("RADAA_REGION"):
                excl = "&id=not.in.(" + ",".join(sorted(deferred_ids)) + ")"
            rows = sb("GET", "seed_anchors?resolve_status=eq.resolved&seed_status=eq.pending"
                             f"{excl}&select=*&order=kind.asc,radius_m.desc,institution.asc&limit=1")
            if not rows:
                break
            a = rows[0]
            if a["id"] in deferred_ids:
                sb("PATCH", f"seed_anchors?id=eq.{a['id']}",
                   json={"seed_status": "pending", "updated_at": now_iso()}, prefer="return=minimal")
                break
            log(f"anchor [{a.get('kind')}]: {a['institution']} ({a.get('area') or a.get('county')})")
            sb("PATCH", f"seed_anchors?id=eq.{a['id']}",
               json={"seed_status": "running", "updated_at": now_iso()}, prefer="return=minimal")
            try:
                added, finished, scraped, detail_note = seed_anchor(a, ex, s3)
            except Fatal:
                raise
            except RetryableAnchorError as e:
                deferred_ids.add(a["id"])
                sb("PATCH", f"seed_anchors?id=eq.{a['id']}",
                   json={"seed_status": "pending", "note": f"retryable: {e}"[:300], "updated_at": now_iso()},
                   prefer="return=minimal")
                log(f"  RETRYABLE: {e}")
                continue
            except Exception as e:  # noqa: BLE001
                sb("PATCH", f"seed_anchors?id=eq.{a['id']}",
                   json={"seed_status": "failed", "note": str(e)[:300], "updated_at": now_iso()},
                   prefer="return=minimal")
                log(f"  FAILED: {e}")
                continue
            if finished and scraped == 0:
                EMPTY["n"] += 1
                EMPTY["ids"].append(a["id"])
                sb("PATCH", f"seed_anchors?id=eq.{a['id']}",
                   json={"seed_status": "failed", "note": "scraper returned no places (blocked or nothing there)",
                         "updated_at": now_iso()}, prefer="return=minimal")
                log("  scraper returned nothing")
                if EMPTY["n"] >= MAX_EMPTY_ANCHORS:
                    for aid in EMPTY["ids"]:  # put them back so a later run retries them
                        sb("PATCH", f"seed_anchors?id=eq.{aid}",
                           json={"seed_status": "pending", "note": "retry: scraper was blocked",
                                 "updated_at": now_iso()}, prefer="return=minimal")
                    raise Fatal(f"scraper returned nothing {EMPTY['n']} anchors in a row; Google is probably "
                                "blocking this runner. Stopping instead of looping; the cron will try again "
                                "later, or run the workflow again.")
                time.sleep(20)
                continue
            if scraped:
                EMPTY["n"] = 0
                EMPTY["ids"] = []
            total = (a.get("spots_added") or 0) + added
            if not finished:
                next_status = "pending"
                status_note = detail_note or "paused before completing all candidates"
                deferred_ids.add(a["id"])
            elif scraped > 0 and added == 0 and total == 0:
                # Scraper returned places but zero eligible spots were added; do not mark as done.
                next_status = "failed"
                status_note = detail_note or f"scraped {scraped} places but added 0 eligible spots"
            else:
                next_status = "done"
                status_note = detail_note or (a.get("note") if total > 0 else "")
            patch = {"seed_status": next_status, "spots_added": total, "updated_at": now_iso()}
            if status_note:
                patch["note"] = status_note[:300]
            sb("PATCH", f"seed_anchors?id=eq.{a['id']}", json=patch, prefer="return=minimal")
            if next_status == "done":
                STATS["anchors_done"] += 1
                if total > 0:
                    cluster()
            log(f"  +{added} spots ({next_status}{': ' + status_note if status_note and next_status != 'done' else ''})")
            if not finished and not caps_ok():
                break
            time.sleep(10)  # be gentle with Google between areas

        more = pending_work()
        if total_cap_reached():
            set_switch(False)
            note = f"total spot cap {TOTAL_SPOT_CAP} reached; switch turned off"
            more = False
        elif not more:
            set_switch(False)
            note = "queue empty; switch turned off"
        chain = more and switch_enabled() and caps_ok()
        if more and not caps_ok():
            note = "daily cap reached; cron will resume after the 24h window moves"
    except Fatal as e:
        note, chain, code = f"FATAL: {e}", False, 1
        log(note)
    except Exception as e:  # noqa: BLE001
        note, chain, code = f"ERROR: {e}", False, 1
        log(note)

    try:
        sb("PATCH", f"seed_runs?id=eq.{run['id']}", json={
            "finished_at": now_iso(), "anchors_done": STATS["anchors_done"], "spots_added": STATS["spots_added"],
            "searches": STATS["places"], "photos_downloaded": STATS["photos_downloaded"],
            "photos_face_rejected": STATS["photos_face"], "photos_other_rejected": STATS["photos_other"] + STATS["photos_blank"] + STATS["photos_dup"],
            "note": note[:300],
        }, prefer="return=minimal")
    except Exception as e:  # noqa: BLE001
        log(f"WARN could not write run log: {e}")
    log("run summary:", STATS, note)
    write_output(chain)
    return code


if __name__ == "__main__":
    sys.exit(main())
