import csv
import importlib.util
import os
import re
import subprocess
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

    class _RequestException(Exception):
        pass

    class _Timeout(_RequestException):
        pass

    req_stub.RequestException = _RequestException
    req_stub.Timeout = _Timeout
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


def make_anchor(
    aid="anchor-1",
    region="nairobi_west",
    institution="Test Campus",
    area="Westlands",
    radius_m=1500,
    spots_added=0,
    lat=-1.2647,
    lng=36.8019,
):
    return {
        "id": aid,
        "institution": institution,
        "area": area,
        "county": "Nairobi",
        "kind": "institution",
        "radius_m": radius_m,
        "lat": lat,
        "lng": lng,
        "region": region,
        "spots_added": spots_added,
        "resolve_status": "resolved",
        "seed_status": "pending",
    }


def make_ex():
    return {"hashes": set(), "pids": set(), "names": [], "skipped": set()}


def _make_fake_sb(state):
    """In-memory PostgREST simulator for seed_anchors / feature_switches / seed_runs workflow tests."""
    anchors = state["anchors"]
    switch = state.setdefault("switch", True)
    runs = state.setdefault("runs", [])
    patches = state.setdefault("patches", [])
    gets = state.setdefault("gets", [])

    def _project(row, path):
        q = path.split("?", 1)[1] if "?" in path else ""
        for part in q.split("&"):
            if part.startswith("select="):
                cols = part[7:]
                if cols and cols != "*":
                    wanted = [c.strip() for c in cols.split(",") if c.strip()]
                    return {k: row[k] for k in wanted if k in row}
        return dict(row)

    def _match(row, path):
        q = path.split("?", 1)[1] if "?" in path else ""
        for part in q.split("&"):
            if part.startswith("id=eq."):
                if row.get("id") != part[6:]:
                    return False
            elif part.startswith("id=not.in.(") and part.endswith(")"):
                excluded = set(part[11:-1].split(","))
                if row.get("id") in excluded:
                    return False
            elif part.startswith("region=eq."):
                if row.get("region") != part[10:]:
                    return False
            elif part.startswith("resolve_status=eq."):
                if row.get("resolve_status") != part[18:]:
                    return False
            elif part == "resolve_status=in.(pending,resolved)":
                if row.get("resolve_status") not in ("pending", "resolved"):
                    return False
            elif part.startswith("seed_status=eq."):
                if row.get("seed_status") != part[15:]:
                    return False
            elif part == "seed_status=in.(done,running)":
                if row.get("seed_status") not in ("done", "running"):
                    return False
            elif part == "spots_added=gt.0":
                if not ((row.get("spots_added") or 0) > 0):
                    return False
            elif part == "spots_added=eq.0":
                if (row.get("spots_added") or 0) != 0:
                    return False
        return True

    def _sb(method, path, json=None, prefer=None):
        m = method.upper()
        if m == "GET":
            gets.append(path)
        if m == "GET" and path.startswith("feature_switches"):
            return [{"enabled": switch}]
        if m == "POST" and path.startswith("feature_switches"):
            switch_val = bool(json[0]["enabled"])
            state["switch"] = switch_val
            return None
        if m == "POST" and path == "seed_runs":
            run = {"id": len(runs) + 1, **(json[0] if isinstance(json, list) and json else {})}
            runs.append(run)
            return [run]
        if m == "PATCH" and path.startswith("seed_runs?"):
            return None
        if m == "GET" and path.startswith("seed_runs?"):
            return []
        if m == "GET" and path == "seed_anchors?select=spots_added&limit=1000":
            return [{"spots_added": a.get("spots_added", 0)} for a in anchors]
        if m == "GET" and path.startswith("seed_anchors?"):
            matched = [_project(a, path) for a in anchors if _match(a, path)]
            if "limit=1" in path:
                return matched[:1]
            return matched
        if m == "POST" and path.startswith("seed_anchors?on_conflict=institution,area"):
            rows = json if isinstance(json, list) else [json]
            for incoming in rows:
                existing = next(
                    (a for a in anchors if a["institution"] == incoming["institution"] and a["area"] == incoming["area"]),
                    None,
                )
                if existing:
                    # Preserve seed_status, spots_added, resolve_status, coordinates, covered_by_anchor_id, note
                    for k, v in incoming.items():
                        existing[k] = v
                else:
                    anchors.append({
                        "id": f"auto-{len(anchors) + 1}",
                        "resolve_status": "pending",
                        "seed_status": "pending",
                        "spots_added": 0,
                        **incoming,
                    })
            return None
        if m == "PATCH" and path.startswith("seed_anchors?"):
            patches.append((path, dict(json or {})))
            for a in anchors:
                if _match(a, path):
                    a.update(json)
            return None
        if m == "GET" and (path.startswith("unclaimedspots") or path.startswith("seed_skipped") or path.startswith("photo_manifest")):
            return []
        return []

    return _sb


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

    def test_status_integrity_migration_supports_covered_and_resets_unverified_done(self):
        sql_path = ROOT / "supabase" / "migrations" / "20261211090000_seeder_status_integrity.sql"
        self.assertTrue(sql_path.exists())
        sql_text = sql_path.read_text(encoding="utf-8").lower()
        self.assertIn("'covered'", sql_text)
        self.assertIn("covered_by_anchor_id", sql_text)
        self.assertIn("ilike 'covered by %'", sql_text)
        self.assertIn("set seed_status = 'pending'", sql_text)


class TestNormalizeGosom(unittest.TestCase):
    def test_normalize_handles_gosom_longtitude_web_site_and_categories_fallback(self):
        raw = {
            "place_id": "ChIJ123",
            "title": "Hidden Gem Cafe",
            "latitude": -1.265,
            "longtitude": 36.802,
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


class TestGeocodingStatusIntegrity(unittest.TestCase):
    def test_geocoding_genuine_no_match_sets_unresolved_without_setting_seed_status_done(self):
        anchor = make_anchor(aid="geo-1", institution="Unknown Place", area="CBD", lat=None, lng=None)
        anchor["resolve_status"] = "pending"
        state = {"anchors": [anchor]}
        fake_sb = _make_fake_sb(state)

        resp_200_empty = mock.MagicMock(status_code=200)
        resp_200_empty.json.return_value = []

        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb),
            mock.patch.object(seed.requests, "get", return_value=resp_200_empty),
            mock.patch.object(seed.time, "sleep"),
        ):
            seed.resolve_pending(10)

        self.assertEqual(anchor["resolve_status"], "unresolved")
        self.assertEqual(anchor["seed_status"], "pending")  # Must NOT be marked done

    def test_geocoding_api_500_error_leaves_resolve_and_seed_pending_for_retry(self):
        anchor = make_anchor(aid="geo-err", institution="Strathmore University", area="", lat=None, lng=None)
        anchor["resolve_status"] = "pending"
        state = {"anchors": [anchor]}
        fake_sb = _make_fake_sb(state)

        resp_503 = mock.MagicMock(status_code=503)
        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb),
            mock.patch.object(seed.requests, "get", return_value=resp_503),
            mock.patch.object(seed.time, "sleep"),
        ):
            seed.resolve_pending(10)

        self.assertEqual(anchor["resolve_status"], "pending")
        self.assertEqual(anchor["seed_status"], "pending")
        self.assertIn("503", anchor["note"])

    def test_geocoding_rate_limit_429_and_timeout_leave_anchors_pending(self):
        a1 = make_anchor(aid="geo-429", institution="Anchor 429", area="CBD", lat=None, lng=None)
        a2 = make_anchor(aid="geo-to", institution="Anchor Timeout", area="CBD", lat=None, lng=None)
        a1["resolve_status"] = "pending"
        a2["resolve_status"] = "pending"
        state = {"anchors": [a1, a2]}
        fake_sb = _make_fake_sb(state)

        resp_429 = mock.MagicMock(status_code=429)
        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb),
            mock.patch.object(seed.requests, "get", return_value=resp_429) as get_mock,
            mock.patch.object(seed.time, "sleep"),
        ):
            seed.resolve_pending(10)

        # Stops resolve pass after 429; both stay pending
        self.assertEqual(get_mock.call_count, 1)
        self.assertEqual(a1["resolve_status"], "pending")
        self.assertEqual(a1["seed_status"], "pending")
        self.assertEqual(a2["resolve_status"], "pending")

        # Now test timeout specifically
        state2 = {"anchors": [a2]}
        fake_sb2 = _make_fake_sb(state2)
        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb2),
            mock.patch.object(seed.requests, "get", side_effect=seed.requests.Timeout("timed out")),
            mock.patch.object(seed.time, "sleep"),
        ):
            seed.resolve_pending(10)

        self.assertEqual(a2["resolve_status"], "pending")
        self.assertEqual(a2["seed_status"], "pending")
        self.assertIn("timeout", a2["note"].lower())


class TestAnchorStatusLifecycleAndCaps(unittest.TestCase):
    def setUp(self):
        seed.STATS.update({k: 0 for k in seed.STATS})
        seed.DAY_USED.update({"places": 0, "photos": 0})
        seed.SEEDED_BASE["n"] = 0
        seed.EMPTY.update({"n": 0, "ids": []})

    def _run_main_with_state(self, state):
        fake_sb = _make_fake_sb(state)
        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb),
            mock.patch.object(seed, "load_institutions"),
            mock.patch.object(seed, "reset_stale"),
            mock.patch.object(seed, "_face_models"),
            mock.patch.object(seed, "resolve_pending"),
            mock.patch.object(seed, "r2_client", return_value=FakeS3()),
            mock.patch.object(seed, "SUPABASE_URL", "https://example.supabase.co"),
            mock.patch.object(seed, "SERVICE_KEY", "svc-key"),
            mock.patch.object(seed, "R2_ACCOUNT_ID", "acc"),
            mock.patch.object(seed, "R2_KEY_ID", "kid"),
            mock.patch.object(seed, "R2_SECRET", "sec"),
            mock.patch.object(seed, "R2_PUBLIC_BASE", "https://cdn.example.com"),
            mock.patch.object(seed, "time_ok", return_value=True),
            mock.patch.object(seed.time, "sleep"),
            mock.patch.object(sys, "argv", ["seed.py"]),
        ):
            return seed.main()

    def test_scraper_timeout_leaves_anchor_pending_and_does_not_loop_in_same_run(self):
        a = make_anchor(aid="to-1", institution="Timeout Campus")
        state = {"anchors": [a]}
        with (
            mock.patch.object(seed.subprocess, "run", side_effect=subprocess.TimeoutExpired(cmd="docker", timeout=60)),
            mock.patch.object(seed, "parse_results", return_value=[]),
        ):
            code = self._run_main_with_state(state)

        self.assertEqual(code, 0)
        self.assertEqual(a["seed_status"], "pending")
        self.assertIn("retryable", a["note"].lower())

    def test_zero_eligible_candidates_does_not_mark_anchor_done(self):
        a = make_anchor(aid="zero-1", institution="Unqualified Zone")
        state = {"anchors": [a]}
        # Scraper returns real places, but none qualify (e.g. unsupported categories)
        scraped_raw = [
            {"placeId": "p1", "title": "Equity Bank", "location": {"lat": -1.2647, "lng": 36.8019}, "categoryName": "Bank", "imageUrls": ["https://x/1", "https://x/2"]},
            {"placeId": "p2", "title": "City Hospital", "location": {"lat": -1.2647, "lng": 36.8019}, "categoryName": "Hospital", "imageUrls": ["https://x/1", "https://x/2"]},
        ]
        with mock.patch.object(seed, "scrape_area", return_value=scraped_raw):
            code = self._run_main_with_state(state)

        self.assertEqual(code, 0)
        self.assertNotEqual(a["seed_status"], "done")
        self.assertEqual(a["seed_status"], "failed")
        self.assertIn("0 eligible", a["note"])

    def test_per_anchor_cap_interruption_leaves_anchor_pending_not_done(self):
        a = make_anchor(aid="cap-anchor", institution="Busy Hub")
        state = {"anchors": [a]}
        candidates = [
            {
                "placeId": f"ChIJc{i}",
                "title": f"Cafe {i}",
                "location": {"lat": -1.2647, "lng": 36.8019},
                "categoryName": "Cafe",
                "imageUrls": ["https://img/1", "https://img/2"],
            }
            for i in range(4)
        ]
        with (
            mock.patch.object(seed, "scrape_area", return_value=candidates),
            mock.patch.object(seed, "add_spot", return_value=True) as add_mock,
            mock.patch.object(seed, "MAX_SPOTS_PER_ANCHOR", 2),
        ):
            code = self._run_main_with_state(state)

        self.assertEqual(code, 0)
        self.assertEqual(add_mock.call_count, 2)
        self.assertEqual(a["spots_added"], 2)
        self.assertEqual(a["seed_status"], "pending")  # Remaining candidates still unprocessed!
        self.assertIn("per-anchor cap", a["note"])

    def test_global_total_cap_interruption_leaves_anchor_pending_not_done(self):
        a = make_anchor(aid="gcap-anchor", institution="Global Capped Hub")
        state = {"anchors": [a]}
        candidates = [
            {
                "placeId": f"ChIJg{i}",
                "title": f"Spot {i}",
                "location": {"lat": -1.2647, "lng": 36.8019},
                "categoryName": "Restaurant",
                "imageUrls": ["https://img/1", "https://img/2"],
            }
            for i in range(3)
        ]

        def fake_add(c, _a, _ex, _s3):
            seed.STATS["spots_added"] += 1
            return True

        with (
            mock.patch.object(seed, "scrape_area", return_value=candidates),
            mock.patch.object(seed, "add_spot", side_effect=fake_add),
            mock.patch.object(seed, "TOTAL_SPOT_CAP", 1),
        ):
            code = self._run_main_with_state(state)

        self.assertEqual(code, 0)
        self.assertEqual(a["spots_added"], 1)
        self.assertEqual(a["seed_status"], "pending")  # Candidate 2 & 3 never processed -> NOT done!
        self.assertIn("total spot cap", a["note"])


class TestCoverageHandlingAndWorkflowReruns(unittest.TestCase):
    def setUp(self):
        seed.STATS.update({k: 0 for k in seed.STATS})
        seed.DAY_USED.update({"places": 0, "photos": 0})
        seed.SEEDED_BASE["n"] = 0
        seed.EMPTY.update({"n": 0, "ids": []})

    def test_coverage_uses_explicit_covered_status_and_only_valid_completed_centers(self):
        # Pending large center (spots_added=0) and running center MUST NOT cover smaller anchors.
        pending_zone = make_anchor(
            aid="pending-big",
            institution="Karen Pending",
            area="Karen",
            radius_m=3000,
            spots_added=0,
            lat=-1.3192,
            lng=36.7063,
        )
        running_zone = make_anchor(aid="running-big", institution="Westlands Running", radius_m=3000, spots_added=20)
        running_zone["seed_status"] = "running"
        zero_done = make_anchor(aid="zero-done", institution="Zero Done", radius_m=3000, spots_added=0)
        zero_done["seed_status"] = "done"

        small_campus = make_anchor(aid="small-1", institution="Graffins Westlands", radius_m=1500, spots_added=0)
        state = {"anchors": [pending_zone, running_zone, zero_done, small_campus]}
        fake_sb = _make_fake_sb(state)

        with mock.patch.object(seed, "sb", side_effect=fake_sb):
            seed.cluster()

        # None of pending/running/0-spot-done may cover small-1
        self.assertEqual(small_campus["seed_status"], "pending")

        # Once a genuine center completes (seed_status='done', spots_added > 0), cluster marks small-1 as 'covered'
        completed_center = make_anchor(aid="done-big", institution="Westlands", radius_m=2500, spots_added=35)
        completed_center["seed_status"] = "done"
        state["anchors"].append(completed_center)

        with mock.patch.object(seed, "sb", side_effect=fake_sb):
            seed.cluster()
            # Re-check pending_work(): covered anchor must NOT be selected again
            has_pending = seed.pending_work()

        self.assertEqual(small_campus["seed_status"], "covered")
        self.assertEqual(small_campus["covered_by_anchor_id"], "done-big")
        self.assertEqual(small_campus["note"], "covered by Westlands")
        # Pending Karen zone is still pending, while covered small_campus is excluded
        self.assertTrue(has_pending)
        state["anchors"].remove(pending_zone)
        with mock.patch.object(seed, "sb", side_effect=fake_sb):
            self.assertFalse(seed.pending_work())

    def test_cluster_query_selects_spots_added_and_enforces_positive_spots_center(self):
        zero_done = make_anchor(aid="zero-center", institution="Empty Center", radius_m=3000, spots_added=0)
        zero_done["seed_status"] = "done"
        valid_done = make_anchor(aid="valid-center", institution="Westlands Valid", radius_m=2500, spots_added=12)
        valid_done["seed_status"] = "done"
        nearby_pending = make_anchor(aid="nearby-1", institution="Nearby College", radius_m=1200, spots_added=0)

        # Simulate PostgREST returning only requested select= fields, even if a 0-spot row slipped into centers query.
        gets = []

        def strict_select_sb(method, path, json=None, prefer=None):
            if method == "GET":
                gets.append(path)
                cols = []
                for part in (path.split("?", 1)[1] if "?" in path else "").split("&"):
                    if part.startswith("select="):
                        cols = [c.strip() for c in part[7:].split(",") if c.strip()]
                if "seed_status=eq.done" in path:
                    rows = [zero_done, valid_done]
                    return [{k: r[k] for k in cols if k in r} for r in rows]
                if "seed_status=eq.pending" in path:
                    rows = [nearby_pending]
                    return [{k: r[k] for k in cols if k in r} for r in rows]
            if method == "PATCH" and path == f"seed_anchors?id=eq.{nearby_pending['id']}":
                nearby_pending.update(json)
            return None

        # First verify only the zero-spot center cannot cover nearby_pending even if returned by the query.
        with mock.patch.object(seed, "sb", side_effect=strict_select_sb):
            valid_done["spots_added"] = 0
            seed.cluster()
        self.assertEqual(nearby_pending["seed_status"], "pending")
        self.assertIsNone(nearby_pending.get("covered_by_anchor_id"))

        # Check the completed-centers query explicitly requested spots_added in select=...
        center_queries = [q for q in gets if "seed_status=eq.done" in q]
        self.assertTrue(center_queries)
        select_part = next(p[7:] for p in center_queries[0].split("&") if p.startswith("select="))
        self.assertIn("spots_added", select_part.split(","))

        # Now set spots_added > 0 on valid_done; strict select= returns spots_added so coverage succeeds.
        valid_done["spots_added"] = 12
        with mock.patch.object(seed, "sb", side_effect=strict_select_sb):
            seed.cluster()
        self.assertEqual(nearby_pending["seed_status"], "covered")
        self.assertEqual(nearby_pending["covered_by_anchor_id"], "valid-center")
        self.assertEqual(nearby_pending["note"], "covered by Westlands Valid")

    def test_rerun_workflow_preserves_completed_and_covered_work(self):
        done_anchor = make_anchor(aid="done-1", institution="Machakos Town", area="Machakos", region="machakos", radius_m=3100, spots_added=28)
        done_anchor["seed_status"] = "done"
        done_anchor["lat"] = -1.5177
        done_anchor["lng"] = 37.2634
        covered_anchor = make_anchor(aid="cov-1", institution="Machakos Sub", area="Machakos", region="machakos", radius_m=1200, spots_added=0)
        covered_anchor["seed_status"] = "covered"
        covered_anchor["covered_by_anchor_id"] = "done-1"

        state = {"anchors": [done_anchor, covered_anchor]}
        fake_sb = _make_fake_sb(state)

        with (
            mock.patch.object(seed, "sb", side_effect=fake_sb),
            mock.patch.object(seed, "load_institutions"),
            mock.patch.object(seed, "reset_stale"),
            mock.patch.object(seed, "resolve_pending"),
            mock.patch.object(seed, "_face_models"),
            mock.patch.object(seed, "r2_client", return_value=FakeS3()),
            mock.patch.object(seed, "scrape_area") as scrape_mock,
            mock.patch.object(seed.time, "sleep"),
            mock.patch.object(seed, "SUPABASE_URL", "https://example.supabase.co"),
            mock.patch.object(seed, "SERVICE_KEY", "svc-key"),
            mock.patch.object(seed, "R2_ACCOUNT_ID", "acc"),
            mock.patch.object(seed, "R2_KEY_ID", "kid"),
            mock.patch.object(seed, "R2_SECRET", "sec"),
            mock.patch.object(seed, "R2_PUBLIC_BASE", "https://cdn.example.com"),
            mock.patch.object(sys, "argv", ["seed.py"]),
        ):
            code = seed.main()

        self.assertEqual(code, 0)
        scrape_mock.assert_not_called()
        self.assertEqual(done_anchor["seed_status"], "done")
        self.assertEqual(done_anchor["spots_added"], 28)
        self.assertEqual(covered_anchor["seed_status"], "covered")
        self.assertEqual(covered_anchor["covered_by_anchor_id"], "done-1")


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
        self.assertEqual(cand["score"], 2)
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
            added, finished, scraped, _ = seed.seed_anchor(a, ex, s3)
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
            image_mod.open = lambda _bio: FakePILImage((400, 400))
            data, rej, _ = seed.process_image(b"small")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_other")

            image_mod.open = lambda _bio: FakePILImage((800, 800))
            with mock.patch.object(seed, "is_blank", return_value=True):
                data, rej, _ = seed.process_image(b"blank")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_blank")

            with (
                mock.patch.object(seed, "is_blank", return_value=False),
                mock.patch.object(seed, "has_face", return_value=True),
            ):
                data, rej, _ = seed.process_image(b"face")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_face")

            image_mod.open = lambda _bio: FakePILImage((800, 800), webp_size=2000)
            with (
                mock.patch.object(seed, "is_blank", return_value=False),
                mock.patch.object(seed, "has_face", return_value=False),
                mock.patch.object(seed, "dhash", return_value="abcd1234abcd1234"),
            ):
                data, rej, _ = seed.process_image(b"light")
            self.assertIsNone(data)
            self.assertEqual(rej, "photos_blank")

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

        with self.assertRaises(seed.Fatal):
            mod.regional_sb(
                "POST",
                "seed_anchors?on_conflict=institution,area",
                json=[{"institution": "Strathmore University", "area": "", "region": "machakos"}],
            )

    def test_regional_get_and_patch_isolation_across_queries(self):
        mod, recorded = self._load_run_region("kiambu")
        mod.regional_sb("GET", "seed_anchors?resolve_status=eq.resolved&seed_status=eq.done&spots_added=gt.0&select=id,lat,lng,institution,area,radius_m")
        mod.regional_sb("PATCH", "seed_anchors?id=eq.abc-123", json={"seed_status": "covered", "covered_by_anchor_id": "center-1"})

        get_call = [c for c in recorded if c[0] == "GET"][0]
        self.assertIn("region=eq.kiambu", get_call[1])

        patch_call = [c for c in recorded if c[0] == "PATCH"][0]
        self.assertIn("region=eq.kiambu", patch_call[1])
        self.assertIsNone(patch_call[2]["claimed_by"])
        self.assertIsNone(patch_call[2]["claimed_at"])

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

        res_spot_cap = chain_check_region.check_region("nairobi_west", make_get(spots=1000), env=env)
        self.assertFalse(res_spot_cap["chain"])

        res_legacy_cap = chain_check_region.check_region(
            "kajiado", make_get(places=600, legacy_places=100), env=env
        )
        self.assertFalse(res_legacy_cap["chain"])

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
        self.assertFalse(any(c[1].startswith("feature_switches") and c[0] == "POST" for c in recorded))


if __name__ == "__main__":
    unittest.main()
