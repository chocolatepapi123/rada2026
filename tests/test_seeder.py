import csv
import importlib.util
import io
import os
import re
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SEEDER_DIR = ROOT / "seeder"
if str(SEEDER_DIR) not in sys.path:
    sys.path.insert(0, str(SEEDER_DIR))

# Provide minimal offline stubs for third-party libraries if not installed in this sandbox.
if "requests" not in sys.modules:
    req_stub = types.ModuleType("requests")
    req_stub.RequestException = Exception
    req_stub.request = mock.MagicMock()
    req_stub.get = mock.MagicMock()
    sys.modules["requests"] = req_stub

import seed  # noqa: E402
import chain_check_region  # noqa: E402


class FakeS3:
    def __init__(self):
        self.uploads = []

    def put_object(self, **kwargs):
        self.uploads.append(kwargs)


def make_anchor(region="nairobi_west", institution="Test Campus", area="Westlands", radius_m=1500):
    return {
        "id": "anchor-1",
        "institution": institution,
        "area": area,
        "county": "Nairobi",
        "kind": "institution",
        "radius_m": radius_m,
        "lat": -1.2647,
        "lng": 36.8019,
        "region": region,
        "spots_added": 0,
    }


def make_ex():
    return {"hashes": set(), "pids": set(), "names": [], "skipped": set()}


class TestRegionalMappingAndSQLRepair(unittest.TestCase):
    def test_institutions_csv_has_valid_regions_and_matches_repair_sql(self):
        csv_path = SEEDER_DIR / "institutions.csv"
        sql_path = ROOT / "supabase" / "migrations" / "20261210100000_repair_seed_anchors_regions.sql"
        self.assertTrue(sql_path.exists())

        with csv_path.open(encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))

        self.assertEqual(len(rows), 174)
        keys = set()
        csv_map = {}
        for r in rows:
            inst = r["institution"].strip()
            area = r["area"].strip()
            county = r["county"].strip()
            region = r["region"].strip()
            self.assertIn(region, seed.VALID_REGIONS)
            key = (inst, area)
            self.assertNotIn(key, keys, f"Duplicate anchor key {key}")
            keys.add(key)
            csv_map[key] = region

            if county == "Kiambu":
                self.assertEqual(region, "kiambu")
            elif county == "Kajiado":
                self.assertEqual(region, "kajiado")
            elif county == "Machakos":
                self.assertEqual(region, "machakos")
            elif county == "Nairobi":
                self.assertIn(region, {"nairobi_west", "nairobi_north_east"})

        # Verify SQL repair migration values match institutions.csv 1-to-1.
        sql_text = sql_path.read_text(encoding="utf-8")
        pairs = re.findall(
            r"\('((?:[^']|'')*)',\s*'((?:[^']|'')*)',\s*'([^']*)'\)",
            sql_text,
        )
        sql_map = {
            (inst.replace("''", "'"), area.replace("''", "'")): region
            for inst, area, region in pairs
        }
        self.assertEqual(len(sql_map), len(csv_map))
        self.assertEqual(sql_map, csv_map)


class TestNormalizeGosom(unittest.TestCase):
    def test_normalize_handles_gosom_longtitude_web_site_and_categories_fallback(self):
        raw = {
            "place_id": "ChIJ123",
            "title": "Hidden Gem Cafe",
            "latitude": -1.265,
            "longtitude": 36.802,  # gosom's actual JSON key spelling
            "category": "",
            "categories": ["Coffee shop", "Cafe"],
            "web_site": "https://example.co.ke",
            "phone": "+254700000000",
            "review_rating": 0,
            "review_count": 0,
            "images": [{"title": "Front", "image": "https://lh3.googleusercontent.com/p/a=w800"}],
            "thumbnail": "https://lh3.googleusercontent.com/p/thumb=w400",
            "status": "Closed ⋅ Opens 8 AM",
            "complete_address": {"borough": "Westlands"},
        }
        normed = seed.normalize(raw)
        self.assertEqual(normed["placeId"], "ChIJ123")
        self.assertEqual(normed["location"], {"lat": -1.265, "lng": 36.802})
        self.assertEqual(normed["categoryName"], "Coffee shop")
        self.assertEqual(normed["website"], "https://example.co.ke")
        self.assertEqual(len(normed["imageUrls"]), 2)
        self.assertFalse(normed["permanentlyClosed"])
        self.assertFalse(normed["temporarilyClosed"])

    def test_normalize_closed_flags_and_fallback_place_ids(self):
        raw_cid = {
            "cid": "987654321",
            "title": "Closed Lounge",
            "gps_coordinates": {"latitude": -1.27, "longitude": 36.81},
            "category": "Lounge",
            "status": "Temporarily closed",
        }
        normed = seed.normalize(raw_cid)
        self.assertEqual(normed["placeId"], "cid:987654321")
        self.assertTrue(normed["temporarilyClosed"])
        self.assertFalse(normed["permanentlyClosed"])

        raw_link = {
            "link": "https://www.google.com/maps/search/?api=1&query_place_id=ChIJfromLink",
            "title": "Link Spot",
            "location": {"lat": -1.27, "lng": 36.81},
            "category": "Restaurant",
            "status": "Permanently closed",
        }
        normed_link = seed.normalize(raw_link)
        self.assertEqual(normed_link["placeId"], "ChIJfromLink")
        self.assertTrue(normed_link["permanentlyClosed"])


class TestEligibilityCategoriesAndDiagnostics(unittest.TestCase):
    def test_zero_rating_and_zero_reviews_still_qualify(self):
        a = make_anchor()
        ex = make_ex()
        rejects = seed.new_rejection_counts()
        item = {
            "placeId": "ChIJnewspot",
            "title": "Muthithi Street Rooftop Nyama Choma",
            "location": {"lat": -1.2648, "lng": 36.8020},
            "categoryName": "Restaurant",
            "totalScore": 0.0,
            "reviewsCount": 0,
            "imageUrls": [
                "https://lh3.googleusercontent.com/p/1=w800",
                "https://lh3.googleusercontent.com/p/2=w800",
            ],
            "permanentlyClosed": False,
            "temporarilyClosed": False,
        }
        cand = seed.evaluate(item, a, ex, rejects=rejects)
        self.assertIsNotNone(cand)
        self.assertEqual(cand["cats"], ["Nyama Choma & Grills", "Restaurants", "Rooftops"])
        self.assertEqual(cand["score"], 2)  # image count only, no rating bias
        self.assertEqual(sum(rejects.values()), 0)

    def test_category_exclusions_and_group_filtering(self):
        self.assertEqual(seed.categorize("Strathmore University", "University"), [])
        self.assertEqual(seed.categorize("Carrefour", "Supermarket"), [])
        self.assertEqual(seed.categorize("Java House", "Coffee shop"), ["Cafes & Bakeries"])
        self.assertEqual(seed.categorize("Candlelight Terrace", "Restaurant"), ["Date Spots", "Restaurants"])
        self.assertEqual(seed.categorize("Sunset Hotel", "Hotel"), ["Hotels & Stays"])

        a = make_anchor()
        ex = make_ex()
        rejects = seed.new_rejection_counts()
        item = {
            "placeId": "ChIJbar1",
            "title": "Alchemist",
            "location": {"lat": -1.2648, "lng": 36.8020},
            "categoryName": "Lounge",
            "imageUrls": ["https://a/1", "https://a/2"],
        }
        with mock.patch.object(seed, "GROUPS", ["cafes"]):
            self.assertIsNone(seed.evaluate(item, a, ex, rejects=rejects))
        self.assertEqual(rejects["unsupported_category"], 1)

    def test_rejection_counters_and_no_rating_counter(self):
        a = make_anchor(radius_m=1000)
        ex = make_ex()
        ex["pids"].add("ChIJexisting")
        ex["skipped"].add("ChIJskipped")
        ex["names"].append((seed.norm("Nearby Twin"), -1.2647, 36.8019))

        rejects = seed.new_rejection_counts()
        self.assertNotIn("low_rating", rejects)
        self.assertNotIn("low_reviews", rejects)

        cases = [
            {"title": "No PID", "location": {"lat": -1.2647, "lng": 36.8019}, "categoryName": "Cafe", "imageUrls": ["https://a/1", "https://a/2"]},
            {"placeId": "ChIJexisting", "title": "Existing"},
            {"placeId": "ChIJskipped", "title": "Skipped"},
            {"placeId": "ChIJclosed", "title": "Closed", "permanentlyClosed": True},
            {"placeId": "ChIJnocoord", "title": "No Coord", "location": {"lat": 0.0, "lng": 0.0}},
            {"placeId": "ChIJfar", "title": "Too Far", "location": {"lat": -1.40, "lng": 36.95}, "categoryName": "Cafe", "imageUrls": ["https://a/1", "https://a/2"]},
            {"placeId": "ChIJnoname", "title": "   ", "location": {"lat": -1.2647, "lng": 36.8019}},
            {"placeId": "ChIJexcluded", "title": "Equity Bank", "location": {"lat": -1.2647, "lng": 36.8019}, "categoryName": "Bank", "imageUrls": ["https://a/1", "https://a/2"]},
            {"placeId": "ChIJdupname", "title": "Nearby Twin", "location": {"lat": -1.26475, "lng": 36.80195}, "categoryName": "Cafe", "imageUrls": ["https://a/1", "https://a/2"]},
            {"placeId": "ChIJfewimgs", "title": "One Img Cafe", "location": {"lat": -1.2647, "lng": 36.8019}, "categoryName": "Cafe", "imageUrls": ["https://a/1"]},
        ]
        for c in cases:
            self.assertIsNone(seed.evaluate(c, a, ex, rejects=rejects))

        self.assertEqual(rejects, {
            "missing_place_id": 1,
            "existing_place_id": 1,
            "skipped_place_id": 1,
            "closed_business": 1,
            "missing_coords": 1,
            "outside_radius": 1,
            "missing_name": 1,
            "unsupported_category": 1,
            "duplicate_nearby_name": 1,
            "insufficient_image_urls": 1,
        })

    def test_seed_anchor_deduplicates_duplicate_place_ids_in_same_scrape(self):
        a = make_anchor()
        ex = make_ex()
        s3 = FakeS3()
        dup_item = {
            "placeId": "ChIJdupbatch",
            "title": "Double Matched Bistro",
            "location": {"lat": -1.2647, "lng": 36.8019},
            "categoryName": "Restaurant",
            "totalScore": 4.1,
            "reviewsCount": 5,
            "imageUrls": ["https://img/1", "https://img/2"],
        }
        with (
            mock.patch.object(seed, "scrape_area", return_value=[dup_item, dict(dup_item)]),
            mock.patch.object(seed, "add_spot", return_value=True) as add_mock,
            mock.patch.object(seed, "places_ok", return_value=True),
            mock.patch.object(seed, "photos_ok", return_value=True),
            mock.patch.object(seed, "time_ok", return_value=True),
        ):
            added, finished, scraped = seed.seed_anchor(a, ex, s3)
        self.assertEqual((added, finished, scraped), (1, True, 2))
        self.assertEqual(add_mock.call_count, 1)


class TestPhotoQualityAndGlobalDuplicates(unittest.TestCase):
    def setUp(self):
        seed.STATS.update({k: 0 for k in seed.STATS})
        seed.DAY_USED.update({"places": 0, "photos": 0})

    def test_process_image_enforces_size_blank_face_and_webp_bytes(self):
        class FakePILImage:
            def __init__(self, size, webp_size=15000):
                self.size = size
                self.webp_size = webp_size

            def load(self):
                return None

            def convert(self, _mode):
                return self

            def resize(self, new_size, _resample):
                return FakePILImage(new_size, self.webp_size)

            def save(self, buf, _fmt, **_kwargs):
                buf.write(b"x" * self.webp_size)

        pil_mod = types.ModuleType("PIL")
        image_mod = types.ModuleType("PIL.Image")
        image_mod.LANCZOS = 1
        pil_mod.Image = image_mod

        with mock.patch.dict(sys.modules, {"PIL": pil_mod, "PIL.Image": image_mod}):
            # Too small (< 500px) -> photos_other
            image_mod.open = lambda _bio: FakePILImage((400, 400))
            data, rej, _ = seed.process_image(b"small")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_other")

            # Blank / flat image -> photos_blank
            image_mod.open = lambda _bio: FakePILImage((800, 800))
            with mock.patch.object(seed, "is_blank", return_value=True):
                data, rej, _ = seed.process_image(b"blank")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_blank")

            # Face detected -> photos_face
            with (
                mock.patch.object(seed, "is_blank", return_value=False),
                mock.patch.object(seed, "has_face", return_value=True),
            ):
                data, rej, _ = seed.process_image(b"face")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_face")

            # Too light WebP (< MIN_WEBP_BYTES) -> photos_blank
            image_mod.open = lambda _bio: FakePILImage((800, 800), webp_size=2000)
            with (
                mock.patch.object(seed, "is_blank", return_value=False),
                mock.patch.object(seed, "has_face", return_value=False),
                mock.patch.object(seed, "dhash", return_value="abcd1234abcd1234"),
            ):
                data, rej, _ = seed.process_image(b"light")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_blank")

            # Clean real photo -> webp bytes + hash
            image_mod.open = lambda _bio: FakePILImage((1200, 900), webp_size=24000)
            with (
                mock.patch.object(seed, "is_blank", return_value=False),
                mock.patch.object(seed, "has_face", return_value=False),
                mock.patch.object(seed, "dhash", return_value="abcd1234abcd1234"),
            ):
                data, rej, digest = seed.process_image(b"clean")
            self.assertEqual(len(data), 24000)
            self.assertIsNone(rej)
            self.assertEqual(digest, "abcd1234abcd1234")

    def test_add_spot_enforces_photo_quality_hash_dedup_and_preserves_metadata(self):
        a = make_anchor()
        ex = make_ex()
        ex["hashes"].add("deadbeef00000000")
        s3 = FakeS3()
        cand = {
            "item": {
                "placeId": "ChIJphototest",
                "title": "Garden Cafe",
                "totalScore": 0.0,
                "reviewsCount": 0,
                "address": "Westlands Rd",
                "phone": "+254711111111",
                "website": "https://gardencafe.ke",
                "openingHours": [{"day": "Monday", "hours": "8 AM–9 PM"}],
            },
            "pid": "ChIJphototest",
            "name": "Garden Cafe",
            "lat": -1.2647,
            "lng": 36.8019,
            "cats": ["Cafes & Bakeries", "Garden Hangouts"],
            "images": [
                "https://img/face",
                "https://img/dup_hash",
                "https://img/good1",
                "https://img/good2",
            ],
            "score": 4,
        }

        outcomes = {
            b"face": (None, "photos_face", None),
            b"dup": (b"w" * 15000, None, "deadbeef00000000"),
            b"good1": (b"w" * 16000, None, "1111111111111111"),
            b"good2": (b"w" * 17000, None, "2222222222222222"),
        }
        sb_calls = []

        def fake_fetch(url):
            seed.STATS["photos_downloaded"] += 1
            return {
                "https://img/face": b"face",
                "https://img/dup_hash": b"dup",
                "https://img/good1": b"good1",
                "https://img/good2": b"good2",
            }[url]

        with (
            mock.patch.object(seed, "fetch_image", side_effect=fake_fetch),
            mock.patch.object(seed, "process_image", side_effect=lambda raw: outcomes[raw]),
            mock.patch.object(seed, "sb", side_effect=lambda m, p, **kw: sb_calls.append((m, p, kw.get("json"))) or []),
        ):
            ok = seed.add_spot(cand, a, ex, s3)

        self.assertTrue(ok)
        self.assertEqual(len(s3.uploads), 2)
        self.assertEqual(seed.STATS["photos_face"], 1)
        self.assertEqual(seed.STATS["photos_dup"], 1)
        self.assertIn("ChIJphototest", ex["pids"])
        self.assertIn("1111111111111111", ex["hashes"])
        self.assertEqual(sb_calls[0][1], "unclaimedspots")
        self.assertEqual(sb_calls[0][2]["rating"], 0)
        self.assertEqual(sb_calls[0][2]["reviews_count"], 0)

    def test_add_spot_skips_to_seed_skipped_if_under_min_clean_photos_but_not_on_quota_stop(self):
        a = make_anchor()
        ex = make_ex()
        s3 = FakeS3()
        cand = {
            "item": {"placeId": "ChIJblankonly", "title": "Blank Spot"},
            "pid": "ChIJblankonly",
            "name": "Blank Spot",
            "lat": -1.2647,
            "lng": 36.8019,
            "cats": ["Cafes & Bakeries"],
            "images": ["https://img/1", "https://img/2"],
            "score": 2,
        }
        sb_calls = []
        with (
            mock.patch.object(seed, "fetch_image", return_value=b"raw"),
            mock.patch.object(seed, "process_image", return_value=(None, "photos_blank", None)),
            mock.patch.object(seed, "sb", side_effect=lambda m, p, **kw: sb_calls.append((m, p, kw.get("json"))) or []),
        ):
            ok = seed.add_spot(cand, a, ex, s3)
        self.assertFalse(ok)
        self.assertIn("ChIJblankonly", ex["skipped"])
        self.assertEqual(sb_calls[0][1], "seed_skipped?on_conflict=place_id")

        # Quota exhaustion mid-spot must NOT blacklist the place.
        ex2 = make_ex()
        sb_calls2 = []
        cand2 = {**cand, "pid": "ChIJquotastop"}
        with (
            mock.patch.object(seed, "photos_left", return_value=0),
            mock.patch.object(seed, "sb", side_effect=lambda m, p, **kw: sb_calls2.append((m, p)) or []),
        ):
            ok2 = seed.add_spot(cand2, a, ex2, s3)
        self.assertFalse(ok2)
        self.assertNotIn("ChIJquotastop", ex2["skipped"])
        self.assertEqual(sb_calls2, [])


class TestRegionalExecutionAndQuotas(unittest.TestCase):
    def _load_run_region(self, region):
        old_argv = sys.argv[:]
        old_sb = seed.sb
        old_load = seed.load_institutions
        old_switch = seed.set_switch
        old_pending = seed.pending_work
        old_reset = seed.reset_stale
        old_env = {k: os.environ.get(k) for k in ("RADAA_REGION", "TOTAL_SPOT_CAP", "DAILY_PLACE_CAP", "DAILY_PHOTO_CAP")}
        recorded = []

        def fake_sb(method, path, json=None, prefer=None):
            recorded.append((method, path, json, prefer))
            return []

        def restore():
            sys.argv = old_argv
            seed.sb = old_sb
            seed.load_institutions = old_load
            seed.set_switch = old_switch
            seed.pending_work = old_pending
            seed.reset_stale = old_reset
            for k, v in old_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        self.addCleanup(restore)
        seed.sb = fake_sb
        sys.argv = ["run_region.py", region]
        spec = importlib.util.spec_from_file_location(
            f"run_region_{region}", str(SEEDER_DIR / "run_region.py")
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod, recorded

    def test_machakos_only_syncs_machakos_anchors_and_never_steals_nairobi(self):
        mod, recorded = self._load_run_region("machakos")
        mod.seed.load_institutions()
        posts = [c for c in recorded if c[0] == "POST" and c[1].startswith("seed_anchors?on_conflict=institution,area")]
        self.assertEqual(len(posts), 1)
        payload = posts[0][2]
        self.assertEqual(len(payload), 4)
        self.assertTrue(all(r["region"] == "machakos" for r in payload))
        self.assertEqual(
            {r["institution"] for r in payload},
            {"Syokimau", "Athi River Town", "Mlolongo", "Machakos Town"},
        )

        # Attempting to upsert a Nairobi anchor under machakos must fail loudly.
        with self.assertRaises(seed.Fatal):
            mod.regional_sb(
                "POST",
                "seed_anchors?on_conflict=institution,area",
                json=[{"institution": "Strathmore University", "area": "", "region": "machakos"}],
            )

    def test_claim_recovers_misassigned_anchor_without_scraping(self):
        mod, recorded = self._load_run_region("machakos")
        claim_responses = [
            [{"id": "uon-id", "institution": "University of Nairobi - Main Campus", "area": "CBD", "region": "machakos", "spots_added": 42}],
            [{"id": "mach-id", "institution": "Machakos Town", "area": "Machakos", "region": "machakos", "spots_added": 3}],
        ]

        def fake_orig_sb(method, path, json=None, prefer=None):
            recorded.append((method, path, json, prefer))
            if path == "rpc/seed_claim_anchor":
                return claim_responses.pop(0)
            return []

        mod._original_sb = fake_orig_sb
        claimed = mod.regional_sb(
            "GET",
            "seed_anchors?resolve_status=eq.resolved&seed_status=eq.pending&select=*&order=kind.asc,radius_m.desc,institution.asc&limit=1",
        )
        self.assertEqual(len(claimed), 1)
        self.assertEqual(claimed[0]["institution"], "Machakos Town")
        patches = [c for c in recorded if c[0] == "PATCH" and c[1] == "seed_anchors?id=eq.uon-id"]
        self.assertEqual(len(patches), 1)
        self.assertEqual(patches[0][2]["region"], "nairobi_west")
        self.assertEqual(patches[0][2]["seed_status"], "pending")
        self.assertIsNone(patches[0][2]["claimed_by"])
        self.assertNotIn("spots_added", patches[0][2])

    def test_regional_set_switch_false_leaves_shared_switch_on(self):
        mod, recorded = self._load_run_region("kiambu")
        mod.regional_set_switch(False)
        self.assertEqual(recorded, [])
        mod.regional_set_switch(True)
        self.assertTrue(any(c[1].startswith("feature_switches") and c[2][0]["enabled"] is True for c in recorded))

    def test_chain_check_region_respects_spot_cap_and_daily_quotas(self):
        def make_get(enabled=True, pending=True, spots=100, places=100, photos=50, legacy_places=0, legacy_photos=0):
            def _get(path):
                if path.startswith("feature_switches"):
                    return [{"enabled": enabled}]
                if "seed_status=eq.pending" in path:
                    return [{"id": "a1"}] if pending else []
                if "select=spots_added" in path:
                    return [{"spots_added": spots}]
                if "region=eq.legacy" in path:
                    return [{"searches": legacy_places, "photos_downloaded": legacy_photos}]
                return [{"searches": places, "photos_downloaded": photos}]
            return _get

        env = {"TOTAL_SPOT_CAP": "5000", "DAILY_PLACE_CAP": "4000", "DAILY_PHOTO_CAP": "3000"}
        res_ok = chain_check_region.check_region("kiambu", make_get(), env=env)
        self.assertTrue(res_ok["chain"])

        # Regional spot cap reached (1000 of 1000) stops chaining even when anchors remain.
        res_spot_cap = chain_check_region.check_region("nairobi_west", make_get(spots=1000), env=env)
        self.assertFalse(res_spot_cap["chain"])

        # Legacy usage apportioned / 5 pushes region over 800 place cap -> stops chaining.
        res_legacy_cap = chain_check_region.check_region(
            "kajiado", make_get(places=600, legacy_places=100), env=env
        )
        self.assertFalse(res_legacy_cap["chain"])

        # Kill switch off -> stops chaining.
        res_off = chain_check_region.check_region("machakos", make_get(enabled=False), env=env)
        self.assertFalse(res_off["chain"])

    def test_regional_spot_cap_at_startup_exits_cleanly_without_killing_switch(self):
        mod, recorded = self._load_run_region("nairobi_west")
        seed.STATS.update({k: 0 for k in seed.STATS})
        seed.DAY_USED.update({"places": 0, "photos": 0})
        seed.SEEDED_BASE["n"] = 0

        def fake_orig_sb(method, path, json=None, prefer=None):
            recorded.append((method, path, json, prefer))
            if method == "GET" and path.startswith("feature_switches"):
                return [{"enabled": True}]
            if method == "POST" and path == "seed_runs":
                return [{"id": 99}]
            if method == "GET" and "select=spots_added" in path:
                return [{"spots_added": 1000}]
            return []

        mod._original_sb = fake_orig_sb
        with (
            mock.patch.object(seed, "SUPABASE_URL", "https://example.supabase.co"),
            mock.patch.object(seed, "SERVICE_KEY", "svc-key"),
            mock.patch.object(seed, "R2_ACCOUNT_ID", "acc"),
            mock.patch.object(seed, "R2_KEY_ID", "kid"),
            mock.patch.object(seed, "R2_SECRET", "sec"),
            mock.patch.object(seed, "R2_PUBLIC_BASE", "https://cdn.example.com"),
            mock.patch.object(seed, "TOTAL_SPOT_CAP", 1000),
        ):
            sys.argv = ["seed.py"]
            code = seed.main()
        self.assertEqual(code, 0)
        # Switch was NOT turned off for other regions.
        self.assertFalse(any(c[1].startswith("feature_switches") and c[0] == "POST" for c in recorded))


if __name__ == "__main__":
    unittest.main()
