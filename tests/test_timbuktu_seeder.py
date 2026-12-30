import csv
import http.server
import json
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SEEDER_DIR = ROOT / "seeder"
if str(SEEDER_DIR) not in sys.path:
    sys.path.insert(0, str(SEEDER_DIR))

import timbuktu_config as cfg  # noqa: E402
import timbuktu_accommodation_seed as tas  # noqa: E402


class FakeS3:
    def __init__(self):
        self.uploads = []

    def put_object(self, **kwargs):
        self.uploads.append(kwargs)


class FakeSupabase:
    def __init__(self, *, switch_enabled=False, existing_spots=None):
        self.switches = {
            "seeder_enabled": True,  # General seeder switch MUST stay untouched
            cfg.KILL_SWITCH_KEY: switch_enabled,
        }
        self.existing_spots = list(existing_spots or [])
        self.inserted = []
        self.updated = []
        self.details = []
        self.manifests = []
        self.run_logs = []

    def switch_enabled(self):
        return bool(self.switches.get(cfg.KILL_SWITCH_KEY, False))

    def set_switch(self, enabled):
        self.switches[cfg.KILL_SWITCH_KEY] = bool(enabled)

    def load_existing_spots(self):
        return list(self.existing_spots)

    def insert_run_log(self, payload):
        self.run_logs.append(payload)
        return "run-1"

    def upsert_spot_bundle(self, spot_row, details_row, manifest_rows, *, existing_spot_id=None):
        if existing_spot_id:
            self.updated.append((existing_spot_id, spot_row))
        else:
            self.inserted.append(spot_row)
        self.details.append(details_row)
        self.manifests.extend(manifest_rows)


class TestLocationSourceAndRegions(unittest.TestCase):
    def test_reads_real_institutions_csv_without_duplicates(self):
        anchors = tas.load_location_anchors()
        zones = tas.load_location_anchors(zones_only=True)
        self.assertGreater(len(anchors), 100)
        self.assertGreater(len(zones), 30)
        keys = [a.dedup_key for a in anchors]
        self.assertEqual(len(keys), len(set(keys)), "Duplicate geographic anchors must be removed")
        self.assertTrue(all(a.kind == "zone" for a in zones))

    def test_all_five_regions_present_and_exact(self):
        anchors = tas.load_location_anchors()
        found_regions = {a.region for a in anchors}
        expected = {"nairobi_west", "nairobi_north_east", "kiambu", "kajiado", "machakos"}
        self.assertEqual(found_regions, expected)
        self.assertEqual(set(cfg.VALID_REGIONS), expected)
        for region in expected:
            filtered = tas.load_location_anchors(region_filter=region)
            self.assertGreater(len(filtered), 0, f"Expected anchors for region {region}")
            self.assertTrue(all(a.region == region for a in filtered))

    def test_precise_location_preferred_over_broad_county(self):
        anchors = tas.load_location_anchors()
        karen = tas.resolve_location(
            {"country": "Kenya", "county": "Nairobi", "area": "Karen", "physical_address": "Karen Road, Nairobi"},
            anchors,
        )
        self.assertTrue(karen["resolved"])
        self.assertEqual(karen["region"], "nairobi_west")
        self.assertEqual(karen["area"], "Karen")
        self.assertIn(karen["match_precision"], {"zone_exact", "area_exact"})

        juja = tas.resolve_location(
            {"country": "Kenya", "county": "Kiambu", "town": "Juja Town"},
            anchors,
        )
        self.assertTrue(juja["resolved"])
        self.assertEqual(juja["region"], "kiambu")
        self.assertEqual(juja["anchor_name"], "Juja Town")

        ongata = tas.resolve_location(
            {"country": "Kenya", "county": "Kajiado", "town": "Ongata Rongai"},
            anchors,
        )
        self.assertTrue(ongata["resolved"])
        self.assertEqual(ongata["region"], "kajiado")

        machakos = tas.resolve_location(
            {"country": "Kenya", "county": "Machakos", "town": "Machakos Town"},
            anchors,
        )
        self.assertTrue(machakos["resolved"])
        self.assertEqual(machakos["region"], "machakos")

        kahawa = tas.resolve_location(
            {"country": "Kenya", "county": "Nairobi", "area": "Kahawa Sukari"},
            anchors,
        )
        self.assertTrue(kahawa["resolved"])
        self.assertEqual(kahawa["region"], "nairobi_north_east")

    def test_ambiguous_nairobi_county_only_is_not_blindly_assigned(self):
        anchors = tas.load_location_anchors()
        res = tas.resolve_location({"country": "Kenya", "county": "Nairobi"}, anchors)
        self.assertFalse(res["resolved"])
        self.assertEqual(res["reason"], "ambiguous_county_requires_precise_area")

    def test_non_kenya_location_rejected(self):
        anchors = tas.load_location_anchors()
        res = tas.resolve_location({"country": "Tanzania", "town": "Arusha"}, anchors)
        self.assertFalse(res["resolved"])
        self.assertEqual(res["reason"], "non_kenya_country")

    def test_deduplicates_duplicate_rows_in_csv(self):
        with tempfile.TemporaryDirectory() as td:
            csv_file = Path(td) / "dup.csv"
            with csv_file.open("w", encoding="utf-8", newline="") as fh:
                w = csv.writer(fh)
                w.writerow(["institution", "area", "county", "type", "radius_m", "kind", "region"])
                w.writerow(["Karen", "Karen", "Nairobi", "zone", "2000", "zone", "nairobi_west"])
                w.writerow(["Karen", "Karen", "Nairobi", "zone", "2000", "zone", "nairobi_west"])
            anchors = tas.load_location_anchors(csv_file)
            self.assertEqual(len(anchors), 1)


class TestCategoriesAndCategorization(unittest.TestCase):
    def test_all_17_existing_categories_match_typescript_source(self):
        ts_path = ROOT / "src" / "lib" / "spotCategories.ts"
        content = ts_path.read_text(encoding="utf-8")
        block_match = re.search(r"export const SPOT_CATEGORIES[^=]*=\s*\[(.*?)\];", content, re.S)
        self.assertIsNotNone(block_match, "Could not locate SPOT_CATEGORIES array")
        labels = re.findall(r"label:\s*'([^']+)'", block_match.group(1))
        self.assertEqual(len(labels), 17, f"Expected 17 categories in spotCategories.ts, got {len(labels)}")
        self.assertEqual(tuple(labels), cfg.EXISTING_CATEGORIES)
        self.assertIn(cfg.CATEGORY_HOTELS_STAYS, labels)
        self.assertIn(cfg.CATEGORY_GETAWAYS_RESORTS, labels)

    def test_accommodation_categorization_strict_and_dual_tagging(self):
        hotel = tas.categorize_accommodation({
            "property_name": "Westlands Boutique Hotel",
            "property_type": "Boutique Hotel",
            "country": "Kenya",
        })
        self.assertEqual(hotel, ("Hotels & Stays", []))

        lodge = tas.categorize_accommodation({
            "property_name": "Rift Valley Safari Lodge",
            "property_type": "Safari Lodge",
            "country": "Kenya",
            "experiences": {"game_drives": True, "nature_walks": True},
        })
        self.assertIsNotNone(lodge)
        self.assertEqual(lodge[0], "Getaways & Resorts")
        self.assertIn("Hotels & Stays", lodge[1])

        restaurant = tas.categorize_accommodation({
            "property_name": "Downtown Bistro",
            "property_type": "Restaurant",
            "country": "Kenya",
        })
        self.assertIsNone(restaurant)

        tanzania = tas.categorize_accommodation({
            "property_name": "Serengeti Camp",
            "property_type": "Safari Camp",
            "country": "Tanzania",
        })
        self.assertIsNone(tanzania)


class TestEnrichmentAndDeduplication(unittest.TestCase):
    def test_missing_fields_stay_none_and_timbuktu_copy_blocked(self):
        perms = cfg.SourcePermissionConfig()
        record = tas.normalize_enrichment_record(
            {
                "property_name": "Karen Manor House",
                "source_provider": cfg.SOURCE_PROVIDER_TIMBUKTU,
                "source_url": "https://trips.timbuktutravel.com/kenya/karen-manor",
                "description": "Timbuktu copyrighted editorial blurb that must not be stored.",
                "official_website": "https://karenmanor.example.com",
            },
            location_match={"region": "nairobi_west", "area": "Karen", "county": "Nairobi", "anchor_name": "Karen", "match_precision": "zone_exact"},
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=perms,
            retrieved_at="2026-12-29T00:00:00Z",
        )
        self.assertIsNone(record["identity"]["description"])
        self.assertTrue(record["provenance"]["description_blocked_for_rights"])
        self.assertIsNone(record["accommodation"]["total_room_count"])
        self.assertIsNone(record["accommodation"]["check_in_time"])
        self.assertIsNone(record["pricing"]["starting_price"])
        self.assertIsNone(record["booking"]["cancellation_policy"])
        self.assertTrue(all(v is None for v in record["facilities"]["flags"].values()))
        self.assertTrue(all(v is None for v in record["experiences"]["flags"].values()))
        self.assertEqual(record["provenance"]["retrieved_at"], "2026-12-29T00:00:00Z")

    def test_duplicate_detection_and_verified_protection(self):
        perms = cfg.SourcePermissionConfig()
        rec = tas.normalize_enrichment_record(
            {
                "property_name": "Karen Manor",
                "official_website": "https://www.karenmanor.example.com",
                "latitude": -1.3201,
                "longitude": 36.7050,
            },
            location_match={"region": "nairobi_west", "area": "Karen", "county": "Nairobi"},
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=perms,
        )
        existing_by_host = [{"id": "s1", "name": "Karen Manor House", "website": "https://karenmanor.example.com/home"}]
        self.assertEqual(tas.detect_duplicate(rec, existing_by_host)["reason"], "matching_official_website")

        existing_by_geo = [{"id": "s2", "name": "Karen Manor", "latitude": -1.3202, "longitude": 36.7051}]
        self.assertEqual(tas.detect_duplicate(rec, existing_by_geo)["reason"], "name_and_proximity")

        existing_booking_host = [{"id": "s3", "name": "Different Hotel", "website": "https://www.booking.com/hotel/ke/other"}]
        rec_booking = tas.normalize_enrichment_record(
            {"property_name": "Another Stay", "official_website": "https://booking.com/hotel/ke/another"},
            location_match={"region": "nairobi_west", "area": "Karen", "county": "Nairobi"},
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=perms,
        )
        self.assertIsNone(tas.detect_duplicate(rec_booking, existing_booking_host))

        self.assertTrue(tas.is_spot_verified({"status": "verified"}))
        self.assertTrue(tas.is_spot_verified({"is_claimed": True}))
        self.assertFalse(tas.is_spot_verified({"status": "unclaimed", "is_claimed": False}))


class TestPermissionsRobotsAndUrlSafety(unittest.TestCase):
    def test_automated_extraction_disabled_by_default(self):
        perms = cfg.SourcePermissionConfig()
        self.assertFalse(perms.can_run_automated_extraction())
        self.assertGreaterEqual(len(perms.automated_extraction_blockers()), 5)
        adapter = tas.TimbuktuSourceAdapter(perms)
        with self.assertRaises(tas.PermissionGateError):
            adapter.discover_timbuktu_directory()

    def test_stops_immediately_on_403_429_and_robots_disallow(self):
        perms = cfg.SourcePermissionConfig(
            automated_extraction_enabled=True,
            robots_reviewed=True,
            terms_reviewed=True,
            authorization_reference="AUTH-2026-001",
            authorized_by="ops-lead",
            authorized_at="2026-12-29T00:00:00Z",
            request_delay_sec=0,
        )

        # Case 1: robots.txt disallow
        def robots_disallow(url, headers, timeout):
            if url.endswith("/robots.txt"):
                return 200, "User-agent: *\nDisallow: /kenya/\n", {}
            return 200, "<html>should never fetch</html>", {}

        adapter = tas.TimbuktuSourceAdapter(perms, http_fetch=robots_disallow, sleep_fn=lambda _: None)
        with self.assertRaises(tas.SourceAccessStopped):
            adapter.fetch_page("https://trips.timbuktutravel.com/kenya/lodge")

        # Case 2: HTTP 403
        def http_403(url, headers, timeout):
            if url.endswith("/robots.txt"):
                return 404, "", {}
            return 403, "Forbidden", {}

        adapter_403 = tas.TimbuktuSourceAdapter(perms, http_fetch=http_403, sleep_fn=lambda _: None)
        with self.assertRaises(tas.SourceAccessStopped) as ctx:
            adapter_403.fetch_page("https://trips.timbuktutravel.com/kenya/lodge")
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIsNotNone(adapter_403.stopped_reason)

        # Case 3: HTTP 429
        def http_429(url, headers, timeout):
            if url.endswith("/robots.txt"):
                return 404, "", {}
            return 429, "Too Many Requests", {}

        adapter_429 = tas.TimbuktuSourceAdapter(perms, http_fetch=http_429, sleep_fn=lambda _: None)
        with self.assertRaises(tas.SourceAccessStopped) as ctx2:
            adapter_429.fetch_page("https://trips.timbuktutravel.com/kenya/lodge")
        self.assertEqual(ctx2.exception.status_code, 429)

    def test_manual_urls_never_infer_name_or_location_from_slug(self):
        adapter = tas.TimbuktuSourceAdapter(cfg.SourcePermissionConfig())
        cands = adapter.build_manual_url_candidates(["https://trips.timbuktutravel.com/kenya/karen-hemingways-nairobi"])
        self.assertEqual(len(cands), 1)
        self.assertEqual(cands[0]["source_provider"], cfg.SOURCE_PROVIDER_TIMBUKTU)
        self.assertIsNone(cands[0]["property_name"])
        self.assertIsNone(cands[0]["county"])
        self.assertIsNone(cands[0].get("area"))
        self.assertIsNone(cands[0].get("town"))
        self.assertIsNone(cands[0]["official_website"])
        self.assertTrue(cands[0]["manual_url_only"])

        report = tas.run_pipeline(mode="dry-run", candidates=cands)
        self.assertEqual(report.candidates_ingested_count, 0)
        self.assertEqual(report.actual_website_enrichment_count, 0)
        self.assertEqual(report.candidates_missing_info_count, 1)
        entry = report.candidates_missing_info[0]
        self.assertEqual(entry["source_url"], "https://trips.timbuktutravel.com/kenya/karen-hemingways-nairobi")
        self.assertEqual(entry["missing_fields"], ["property_name", "location"])
        self.assertEqual(entry["reason"], "missing_property_name_and_location")

    def test_manual_json_candidate_with_valid_location_distinguished_from_enrichment(self):
        cands = [{
            "property_name": "Hemingways Nairobi",
            "property_type": "Boutique Hotel",
            "country": "Kenya",
            "county": "Nairobi",
            "area": "Karen",
            "source_url": "https://trips.timbuktutravel.com/kenya/hemingways-nairobi",
            "source_provider": cfg.SOURCE_PROVIDER_TIMBUKTU,
            "official_website": "https://hemingways-collection.example.com/nairobi",
        }]
        report = tas.run_pipeline(mode="dry-run", candidates=cands)
        payload = report.to_dict()
        self.assertEqual(payload["candidates_ingested_count"], 1)
        self.assertEqual(payload["candidates_missing_info_count"], 0)
        self.assertEqual(payload["actual_website_enrichment_count"], 0)
        self.assertFalse(payload["website_enrichment_performed"])
        self.assertEqual(payload["enriched_count"], 0)
        self.assertEqual(payload["stage_summary"]["candidate_ingestion"]["accepted"], 1)
        self.assertFalse(payload["stage_summary"]["website_enrichment"]["performed"])
        preview = payload["records_preview"][0]
        self.assertEqual(preview["region"], "nairobi_west")
        self.assertEqual(preview["area"], "Karen")
        self.assertEqual(preview["stage"], "candidate_ingestion")
        self.assertFalse(preview["website_enriched"])

    def test_url_safety_blocks_private_loopback_and_metadata_urls(self):
        blocked = [
            "http://localhost/admin",
            "http://127.0.0.1:8080/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
            "http://192.168.1.5/router",
            "http://[::1]/loopback",
            "ftp://example.com/file",
            "https://user:pass@example.com/private",
            "javascript:alert(1)",
        ]
        for url in blocked:
            ok, reason = cfg.validate_public_http_url(url)
            self.assertFalse(ok, f"Expected blocked URL {url}, got ok=True ({reason})")
        ok_good, _ = cfg.validate_public_http_url("https://trips.timbuktutravel.com/")
        self.assertTrue(ok_good)


class TestImageRightsEnforcement(unittest.TestCase):
    def test_blocks_unlicensed_pending_restricted_expired_and_timbuktu_images(self):
        perms = cfg.SourcePermissionConfig()
        today = date(2026, 12, 29)
        images = [
            {
                "image_url": "https://cdn.example-hotel.com/licensed.jpg",
                "source_url": "https://example-hotel.com/media",
                "source_name": "Official Property Media Kit",
                "copyright_owner": "Example Hotel Ltd",
                "licence_status": "licensed",
                "permission_reference": "MEDIA-2026-88",
                "permitted_usage_scope": "radaa_display_and_rehost",
                "licence_expiry": (today + timedelta(days=30)).isoformat(),
                "image_category": "exterior",
            },
            {
                "image_url": "https://trips.timbuktutravel.com/images/lodge.jpg",
                "source_url": "https://trips.timbuktutravel.com/kenya/lodge",
                "source_name": "Timbuktu Travel",
                "copyright_owner": "Timbuktu Travel",
                "licence_status": "licensed",
                "permission_reference": "REF-1",
                "permitted_usage_scope": "radaa_display_and_rehost",
            },
            {
                "image_url": "https://cdn.example-hotel.com/pending.jpg",
                "copyright_owner": "Example Hotel Ltd",
                "licence_status": "pending",
                "permission_reference": "REF-2",
                "permitted_usage_scope": "radaa_display_and_rehost",
            },
            {
                "image_url": "https://cdn.example-hotel.com/restricted.jpg",
                "copyright_owner": "Example Hotel Ltd",
                "licence_status": "restricted",
                "permission_reference": "REF-3",
                "permitted_usage_scope": "radaa_display_and_rehost",
            },
            {
                "image_url": "https://cdn.example-hotel.com/expired.jpg",
                "copyright_owner": "Example Hotel Ltd",
                "licence_status": "licensed",
                "permission_reference": "REF-4",
                "permitted_usage_scope": "radaa_display_and_rehost",
                "licence_expiry": (today - timedelta(days=1)).isoformat(),
            },
            {
                "image_url": "https://cdn.example-hotel.com/wrong-scope.jpg",
                "copyright_owner": "Example Hotel Ltd",
                "licence_status": "licensed",
                "permission_reference": "REF-5",
                "permitted_usage_scope": "editorial_view_only",
            },
        ]
        accepted, blocked = tas.evaluate_property_images(images, property_id="prop-1", permissions=perms, today=today)
        self.assertEqual(len(accepted), 1)
        self.assertEqual(accepted[0]["image_url"], "https://cdn.example-hotel.com/licensed.jpg")
        self.assertTrue(accepted[0]["is_cover"])
        self.assertEqual(len(blocked), 5)

        reasons = {b["reason"] for b in blocked}
        self.assertIn("timbuktu_images_blocked", reasons)
        self.assertTrue(any(r.startswith("licence_status_not_licensed:pending") for r in reasons))
        self.assertTrue(any(r.startswith("licence_status_not_licensed:restricted") for r in reasons))
        self.assertTrue(any(r.startswith("licence_expired:") for r in reasons))
        self.assertTrue(any(r.startswith("usage_scope_disallows_r2:") for r in reasons))

    def test_dry_run_and_unlicensed_never_upload_to_r2(self):
        s3 = FakeS3()
        env = cfg.RuntimeEnvConfig(r2_bucket="rada-media", r2_public_base="https://media.radaa.app")
        accepted = [{"image_url": "https://cdn.example-hotel.com/ok.jpg", "licence_status": "licensed", "permission_reference": "P1", "copyright_owner": "Owner", "permitted_usage_scope": "r2_rehost"}]
        urls, manifest, skipped = tas.upload_licensed_images_to_r2(
            accepted,
            spot_id="spot-1",
            property_name="Test Hotel",
            address="Karen",
            latitude=-1.32,
            longitude=36.70,
            env=env,
            s3_client=s3,
            dry_run=True,
        )
        self.assertEqual(urls, [])
        self.assertEqual(manifest, [])
        self.assertEqual(len(s3.uploads), 0)
        self.assertEqual(skipped[0]["reason"], "dry_run_no_r2_upload")


class TestPipelineDryRunAndStop(unittest.TestCase):
    def test_dry_run_makes_no_writes_and_protects_verified_spots(self):
        sb = FakeSupabase(switch_enabled=True)
        s3 = FakeS3()
        candidates = [
            {
                "property_name": "Karen Boutique Hotel",
                "property_type": "Boutique Hotel",
                "country": "Kenya",
                "county": "Nairobi",
                "area": "Karen",
                "official_website": "https://karenboutique.example.com",
                "images": [
                    {
                        "image_url": "https://trips.timbuktutravel.com/no.jpg",
                        "source_name": "Timbuktu Travel",
                        "licence_status": "licensed",
                        "permission_reference": "X",
                        "copyright_owner": "Timbuktu",
                        "permitted_usage_scope": "r2_rehost",
                    },
                    {
                        "image_url": "https://karenboutique.example.com/front.jpg",
                        "source_name": "Official Property",
                        "licence_status": "licensed",
                        "permission_reference": "KM-01",
                        "copyright_owner": "Karen Boutique Ltd",
                        "permitted_usage_scope": "radaa_display_and_rehost",
                    },
                ],
            },
            {
                "property_name": "Already Verified Lodge",
                "property_type": "Safari Lodge",
                "country": "Kenya",
                "county": "Kajiado",
                "town": "Ongata Rongai",
                "official_website": "https://verifiedlodge.example.com",
            },
        ]
        existing = [
            {
                "id": "verified-1",
                "name": "Already Verified Lodge",
                "website": "https://verifiedlodge.example.com",
                "status": "verified",
                "is_claimed": True,
            }
        ]
        report = tas.run_pipeline(
            mode="dry-run",
            candidates=candidates,
            existing_spots=existing,
            sb_client=sb,
            s3_client=s3,
        )
        self.assertTrue(report.dry_run)
        self.assertEqual(report.candidates_ingested_count, 1)
        self.assertEqual(report.actual_website_enrichment_count, 0)
        self.assertEqual(report.enriched_count, 0)
        self.assertEqual(report.verified_protected_count, 1)
        self.assertEqual(report.images_accepted, 1)
        self.assertEqual(report.images_blocked, 1)
        self.assertEqual(len(sb.inserted), 0)
        self.assertEqual(len(sb.updated), 0)
        self.assertEqual(len(s3.uploads), 0)
        payload = report.to_dict()
        self.assertEqual(payload["kill_switch_key"], "timbuktu_accommodation_seeder_enabled")
        self.assertFalse(payload["permission_gate_state"]["automated_extraction_permitted"])
        self.assertFalse(payload["website_enrichment_performed"])
        json.dumps(payload)  # Must be JSON-serializable

    def test_stop_only_disables_accommodation_kill_switch(self):
        sb = FakeSupabase(switch_enabled=True)
        code = tas.stop_accommodation_seeder(sb, retries=2)
        self.assertEqual(code, 0)
        self.assertFalse(sb.switches[cfg.KILL_SWITCH_KEY])
        self.assertTrue(sb.switches["seeder_enabled"], "General seeder switch must remain completely untouched")

    def test_stop_command_works_on_clean_runner_without_third_party_packages(self):
        switches = {
            "seeder_enabled": True,
            cfg.KILL_SWITCH_KEY: True,
        }
        requests_seen = []

        class MockSupabaseHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):  # noqa: A002
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                requests_seen.append(("POST", self.path, body))
                for row in body:
                    switches[row["key"]] = bool(row["enabled"])
                self.send_response(204)
                self.end_headers()

            def do_GET(self):
                requests_seen.append(("GET", self.path, None))
                enabled = switches.get(cfg.KILL_SWITCH_KEY, False)
                resp_bytes = json.dumps([{"enabled": enabled}]).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)

        server = http.server.HTTPServer(("127.0.0.1", 0), MockSupabaseHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            script = (
                "import sys; "
                "sys.modules['requests'] = None; "
                "sys.modules['boto3'] = None; "
                "sys.modules['cv2'] = None; "
                "sys.path.insert(0, 'seeder'); "
                "import timbuktu_accommodation_seed as tas; "
                "sys.exit(tas.main(['--stop']))"
            )
            env = {
                "PATH": "",
                "SUPABASE_URL": f"http://127.0.0.1:{port}",
                "SUPABASE_SERVICE_ROLE_KEY": "test-service-key",
            }
            proc = subprocess.run(
                [sys.executable, "-c", script],
                cwd=str(ROOT),
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
            )
            self.assertEqual(proc.returncode, 0, msg=f"stderr={proc.stderr} stdout={proc.stdout}")
            self.assertFalse(switches[cfg.KILL_SWITCH_KEY])
            self.assertTrue(switches["seeder_enabled"])
            self.assertIn("timbuktu_accommodation_seeder_enabled = false (confirmed)", proc.stdout)
            self.assertTrue(any(m == "POST" and "feature_switches" in p for m, p, _ in requests_seen))
        finally:
            server.shutdown()
            server.server_close()

    def test_cli_dry_run_exits_zero_and_writes_report(self):
        with tempfile.TemporaryDirectory() as td:
            in_file = Path(td) / "candidates.json"
            out_file = Path(td) / "report.json"
            in_file.write_text(json.dumps([
                {
                    "property_name": "Juja Garden Hotel",
                    "property_type": "Hotel",
                    "country": "Kenya",
                    "county": "Kiambu",
                    "town": "Juja Town",
                }
            ]), encoding="utf-8")
            with mock.patch("builtins.print"):
                rc = tas.main(["--mode", "dry-run", "--input", str(in_file), "--output-report", str(out_file)])
            self.assertEqual(rc, 0)
            data = json.loads(out_file.read_text(encoding="utf-8"))
            self.assertTrue(data["dry_run"])
            self.assertEqual(data["candidates_ingested_count"], 1)
            self.assertEqual(data["actual_website_enrichment_count"], 0)
            self.assertFalse(data["website_enrichment_performed"])
            self.assertEqual(data["enriched_count"], 0)
            self.assertEqual(data["records_preview"][0]["region"], "kiambu")


class TestAutomatedMultiSourceDiscovery(unittest.TestCase):
    def setUp(self):
        import accommodation_sources as acc_src
        self.acc_src = acc_src

    def test_verify_osm_accommodation_rejects_nightlife_and_generic_apartments(self):
        ok, reason = self.acc_src.verify_osm_accommodation({"name": "Sankara Nairobi", "tourism": "hotel"})
        self.assertTrue(ok)
        self.assertEqual(reason, "osm_verified_tourism_tag")

        ok_bar, r_bar = self.acc_src.verify_osm_accommodation({"name": "Insomnia Bar and lounge", "tourism": "hotel"})
        self.assertFalse(ok_bar)
        self.assertEqual(r_bar, "nightlife_or_non_tourist_venue")

        ok_stu, r_stu = self.acc_src.verify_osm_accommodation({"name": "Student Apartment 4", "tourism": "hostel"})
        self.assertFalse(ok_stu)
        self.assertEqual(r_stu, "nightlife_or_non_tourist_venue")

        ok_lounge, r_lounge = self.acc_src.verify_osm_accommodation({"name": "Nairobi Transit Lounge", "tourism": "hotel"})
        self.assertFalse(ok_lounge)
        self.assertEqual(r_lounge, "nightlife_or_non_tourist_venue")

        ok_am, r_am = self.acc_src.verify_osm_accommodation({"name": "Club X", "tourism": "hotel", "amenity": "nightclub"})
        self.assertFalse(ok_am)
        self.assertTrue(r_am.startswith("conflicting_osm_amenity:"))

        ok_apt, r_apt = self.acc_src.verify_osm_accommodation({"name": "Oakwood Block B", "tourism": "apartment"})
        self.assertFalse(ok_apt)
        self.assertIn(r_apt, {"generic_apartment_unverified", "nightlife_or_non_tourist_venue"})

        ok_apt2, r_apt2 = self.acc_src.verify_osm_accommodation({"name": "Oakwood Homes", "tourism": "apartment"})
        self.assertFalse(ok_apt2)
        self.assertEqual(r_apt2, "generic_apartment_unverified")

        ok_serv, _ = self.acc_src.verify_osm_accommodation({"name": "Riverside Suites Apartment", "tourism": "apartment"})
        self.assertTrue(ok_serv)

    def test_commercial_commons_license_filter(self):
        for good in ("CC0", "CC0 1.0", "Public domain", "CC BY 4.0", "CC BY-SA 3.0", "CC-BY-SA-4.0"):
            self.assertTrue(cfg.is_commercial_commons_license(good), f"Expected allowed: {good}")
        for bad in ("CC BY-NC 4.0", "CC BY-NC-SA 3.0", "CC BY-ND 2.0", "Fair use", "Copyrighted", "All rights reserved", ""):
            self.assertFalse(cfg.is_commercial_commons_license(bad), f"Expected blocked: {bad}")

    def test_resolve_zone_by_coordinates_all_five_regions(self):
        anchors = tas.load_location_anchors()
        samples = [
            (-1.2670, 36.8112, "nairobi_west"),
            (-1.2200, 36.8980, "nairobi_north_east"),
            (-1.1020, 37.0150, "kiambu"),
            (-1.3985, 36.7580, "kajiado"),
            (-1.5170, 37.2630, "machakos"),
        ]
        for lat, lng, expected_region in samples:
            match = self.acc_src.resolve_zone_by_coordinates(lat, lng, anchors)
            self.assertIsNotNone(match, f"Expected zone match for {(lat, lng)}")
            self.assertEqual(match["region"], expected_region)
            self.assertTrue(match["match_precision"].startswith("coordinate_"))
        # Out of Kenya & far from any anchor
        self.assertIsNone(self.acc_src.resolve_zone_by_coordinates(51.5074, -0.1278, anchors))
        self.assertIsNone(self.acc_src.resolve_zone_by_coordinates(3.1190, 35.5966, anchors))

    def test_http_client_retries_429_and_503(self):
        calls = []
        sleeps = []

        def fake_http(url, headers, timeout, data):
            calls.append(url)
            if len(calls) == 1:
                return 429, "rate limited", {"retry-after": "1"}
            if len(calls) == 2:
                return 503, "unavailable", {}
            return 200, json.dumps({"ok": True}), {}

        perms = cfg.SourcePermissionConfig(max_retries=2, retry_backoff_sec=0.5)
        client = self.acc_src.PoliteHttpClient(perms, http_fn=fake_http, sleep_fn=sleeps.append, min_delay_sec=0)
        data, err = client.request_json("https://query.wikidata.org/sparql")
        self.assertIsNone(err)
        self.assertEqual(data, {"ok": True})
        self.assertEqual(client.stats.requests_made, 3)
        self.assertEqual(client.stats.retries, 2)
        self.assertEqual(len(sleeps), 2)

    def test_automated_dry_run_merges_osm_and_wikidata_with_commons_licenses(self):
        def fake_router(url, headers, timeout, data):
            if "overpass-api.de" in url:
                return 200, json.dumps({
                    "elements": [
                        {
                            "type": "way",
                            "id": 1001,
                            "center": {"lat": -1.3410, "lon": 36.7620},
                            "tags": {
                                "name": "Giraffe Manor",
                                "tourism": "hotel",
                                "phone": "+254 20 889000",
                                "internet_access": "wlan",
                                "swimming_pool": "yes",
                            },
                        },
                        {
                            "type": "node",
                            "id": 1002,
                            "lat": -1.2673,
                            "lon": 36.8110,
                            "tags": {
                                "name": "Insomnia Bar and lounge",
                                "tourism": "hotel",
                            },
                        },
                        {
                            "type": "node",
                            "id": 1003,
                            "lat": -1.1025,
                            "lon": 37.0148,
                            "tags": {
                                "name": "Juja Oasis Hotel",
                                "tourism": "hotel",
                            },
                        },
                    ]
                }), {}
            if "query.wikidata.org" in url:
                return 200, json.dumps({
                    "results": {
                        "bindings": [
                            {
                                "item": {"value": "http://www.wikidata.org/entity/Q5564147"},
                                "itemLabel": {"value": "Giraffe Manor"},
                                "classLabel": {"value": "hotel"},
                                "coord": {"value": "Point(36.7621 -1.3411)"},
                                "website": {"value": "https://www.thesafaricollection.com/properties/giraffe-manor"},
                                "image": {"value": "http://commons.wikimedia.org/wiki/Special:FilePath/Giraffe%20Manor.jpg"},
                                "adminLabel": {"value": "Lang'ata"},
                            },
                            {
                                "item": {"value": "http://www.wikidata.org/entity/Q999999"},
                                "itemLabel": {"value": "Q999999"},
                                "classLabel": {"value": "hotel"},
                                "coord": {"value": "Point(36.81 -1.26)"},
                            },
                            {
                                "item": {"value": "http://www.wikidata.org/entity/Q888888"},
                                "itemLabel": {"value": "Private Family House"},
                                "classLabel": {"value": "house"},
                                "coord": {"value": "Point(36.81 -1.26)"},
                            },
                            {
                                "item": {"value": "http://www.wikidata.org/entity/Q777777"},
                                "itemLabel": {"value": "Karen Eco Lodge"},
                                "classLabel": {"value": "lodge"},
                                "coord": {"value": "Point(36.7069 -1.3226)"},
                                "image": {"value": "http://commons.wikimedia.org/wiki/Special:FilePath/Restricted%20NC.jpg"},
                            },
                        ]
                    }
                }), {}
            if "commons.wikimedia.org" in url:
                return 200, json.dumps({
                    "query": {
                        "pages": {
                            "1": {
                                "title": "File:Giraffe Manor.jpg",
                                "imageinfo": [{
                                    "url": "https://upload.wikimedia.org/wikipedia/commons/a/ab/Giraffe_Manor.jpg",
                                    "descriptionurl": "https://commons.wikimedia.org/wiki/File:Giraffe_Manor.jpg",
                                    "mime": "image/jpeg",
                                    "extmetadata": {
                                        "LicenseShortName": {"value": "CC BY-SA 3.0"},
                                        "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/3.0"},
                                        "Artist": {"value": '<a href="https://example.org">Jane Photographer</a>'},
                                    },
                                }],
                            },
                            "2": {
                                "title": "File:Restricted NC.jpg",
                                "imageinfo": [{
                                    "url": "https://upload.wikimedia.org/wikipedia/commons/c/cd/Restricted_NC.jpg",
                                    "descriptionurl": "https://commons.wikimedia.org/wiki/File:Restricted_NC.jpg",
                                    "mime": "image/jpeg",
                                    "extmetadata": {
                                        "LicenseShortName": {"value": "CC BY-NC 4.0"},
                                        "Artist": {"value": "Restricted Author"},
                                    },
                                }],
                            },
                        }
                    }
                }), {}
            raise AssertionError(f"Unexpected URL: {url}")

        perms = cfg.SourcePermissionConfig(request_delay_sec=0)
        http_client = self.acc_src.PoliteHttpClient(perms, http_fn=fake_router, sleep_fn=lambda _: None, min_delay_sec=0)
        sb = FakeSupabase(switch_enabled=True)
        s3 = FakeS3()

        report = tas.run_pipeline(
            mode="dry-run",
            auto_discover=True,
            sources={"osm", "wikidata"},
            region="nairobi_west",
            env=cfg.RuntimeEnvConfig(permissions=perms),
            sb_client=sb,
            s3_client=s3,
            http_client=http_client,
            image_search_limit=0,
        )
        payload = report.to_dict()
        self.assertTrue(payload["reconciliation"]["is_reconciled"], payload["reconciliation"])
        self.assertEqual(payload["reconciliation"]["delta"], 0)
        self.assertTrue(payload["dry_run"])
        self.assertEqual(len(sb.inserted), 0)
        self.assertEqual(len(s3.uploads), 0)
        self.assertFalse(payload["permission_gate_state"]["automated_extraction_permitted"])
        self.assertEqual(payload["discovered_by_source"]["openstreetmap_overpass"], 2)
        self.assertEqual(payload["discovered_by_source"]["wikidata_sparql"], 2)
        self.assertEqual(payload["cross_source_enriched_count"], 1)
        self.assertEqual(payload["verified_by_region"]["nairobi_west"], 2)
        self.assertEqual(payload["images_accepted"], 1)
        self.assertEqual(payload["images_blocked"], 1)
        self.assertGreaterEqual(payload["rejected_count"], 3)
        self.assertTrue(any("openstreetmap" in a.lower() for a in payload["attributions"]))
        self.assertTrue(any("wikidata" in a.lower() for a in payload["attributions"]))

        giraffe = next(r for r in payload["records_preview"] if r["property_name"] == "Giraffe Manor")
        self.assertEqual(giraffe["official_website"], "https://www.thesafaricollection.com/properties/giraffe-manor")
        self.assertEqual(giraffe["phone"], "+254 20 889000")
        self.assertEqual(giraffe["accepted_images"], 1)
        self.assertEqual(set(giraffe["merged_sources"]), {"openstreetmap_overpass", "wikidata_sparql"})
        self.assertEqual(giraffe["field_provenance"]["identity.official_website"], "wikidata_sparql")
        self.assertEqual(giraffe["field_provenance"]["identity.phone"], "openstreetmap_overpass")

        # Juja Oasis Hotel is in kiambu and must be skipped when region=nairobi_west
        self.assertEqual(payload["skipped_reasons"].get("outside_requested_region"), 1)
        # Karen Eco Lodge had NC image which must be blocked
        karen = next(r for r in payload["records_preview"] if r["property_name"] == "Karen Eco Lodge")
        self.assertEqual(karen["accepted_images"], 0)
        self.assertEqual(karen["blocked_images"], 1)

    def test_google_places_disabled_by_default_and_ids_only_when_enabled(self):
        perms_off = cfg.SourcePermissionConfig()
        self.assertFalse(perms_off.can_run_google_places())
        refs_off, errs_off = self.acc_src.discover_google_places_stub_guard(permissions=perms_off, region="nairobi_west")
        self.assertEqual(refs_off, [])
        self.assertEqual(errs_off, [])

        seen_headers = {}

        def fake_gp(url, headers, timeout, data):
            seen_headers.update(headers)
            return 200, json.dumps({"places": [{"id": "ChIJ123", "location": {"latitude": -1.26, "longitude": 36.81}}]}), {}

        perms_on = cfg.SourcePermissionConfig(google_places_enabled=True, google_places_api_key="test-key")
        client = self.acc_src.PoliteHttpClient(perms_on, http_fn=fake_gp, sleep_fn=lambda _: None, min_delay_sec=0)
        refs_on, errs_on = self.acc_src.discover_google_places_stub_guard(permissions=perms_on, region="nairobi_west", client=client)
        self.assertEqual(errs_on, [])
        self.assertEqual(len(refs_on), 1)
        self.assertEqual(refs_on[0]["google_place_id"], "ChIJ123")
        self.assertEqual(refs_on[0]["storage_policy"], "place_id_only_per_google_tos")
        self.assertEqual(seen_headers["X-Goog-FieldMask"], "places.id,places.location")


class TestGeographicBoundariesAndConflicts(unittest.TestCase):
    def setUp(self):
        import accommodation_sources as acc_src
        import kenya_boundaries as kb
        self.acc_src = acc_src
        self.kb = kb
        self.anchors = tas.load_location_anchors()

    def test_giraffe_manor_real_coordinates_resolve_to_nairobi_west_not_kajiado(self):
        item = {
            "property_name": "Giraffe Manor",
            "property_type": "Boutique Hotel",
            "country": "Kenya",
            "county": "Nairobi",
            "physical_address": "Gogo Falls Road, Nairobi",
            "latitude": -1.3753869,
            "longitude": 36.7447,
            "official_website": "https://www.thesafaricollection.com/properties/giraffe-manor",
        }
        text_loc = tas.resolve_location(item, self.anchors)
        loc = self.acc_src.validate_location_against_boundaries(item, text_loc, self.anchors)
        self.assertTrue(loc["resolved"])
        self.assertEqual(loc["polygon_county"], "Nairobi")
        self.assertEqual(loc["region"], "nairobi_west")
        self.assertNotEqual(loc["region"], "kajiado")
        self.assertFalse(loc["geo_conflict"])
        self.assertTrue(loc["boundary_edge"])
        self.assertGreater(loc["distance_to_border_m"], 0)

    def test_outside_supported_counties_rejected(self):
        for label, lat, lng in (
            ("Mombasa", -4.0435, 39.6682),
            ("Nakuru", -0.3031, 36.0800),
            ("Naivasha", -0.7172, 36.4310),
        ):
            item = {
                "property_name": f"{label} Grand Resort",
                "property_type": "Resort",
                "country": "Kenya",
                "latitude": lat,
                "longitude": lng,
            }
            text_loc = tas.resolve_location(item, self.anchors)
            loc = self.acc_src.validate_location_against_boundaries(item, text_loc, self.anchors)
            self.assertFalse(loc["resolved"], f"{label} must be rejected")
            self.assertEqual(loc["reason"], "outside_supported_counties")

    def test_border_zones_and_geo_conflict_detection(self):
        ongata = self.acc_src.resolve_zone_by_coordinates(-1.3982, 36.7579, self.anchors)
        self.assertEqual(ongata["region"], "kajiado")

        membley = self.acc_src.resolve_zone_by_coordinates(-1.1686, 36.9293, self.anchors)
        self.assertEqual(membley["region"], "kiambu")
        self.assertTrue(membley["boundary_edge"])

        kahawa = self.acc_src.resolve_zone_by_coordinates(-1.1982, 36.9288, self.anchors)
        self.assertEqual(kahawa["region"], "nairobi_north_east")
        self.assertEqual(kahawa["anchor_name"], "Kahawa Sukari")

        # Text says Kiambu, coords are deep in Machakos -> geo_conflict flagged!
        conflicting_item = {
            "property_name": "Misplaced Lodge",
            "property_type": "Lodge",
            "country": "Kenya",
            "county": "Kiambu",
            "town": "Juja Town",
            "latitude": -1.5177,
            "longitude": 37.2634,
        }
        text_loc = tas.resolve_location(conflicting_item, self.anchors)
        loc = self.acc_src.validate_location_against_boundaries(conflicting_item, text_loc, self.anchors)
        self.assertTrue(loc["resolved"])
        self.assertEqual(loc["polygon_county"], "Machakos")
        self.assertTrue(loc["geo_conflict"])


class TestVerificationScoringAndFalsePositiveGuards(unittest.TestCase):
    def setUp(self):
        import accommodation_sources as acc_src
        self.acc_src = acc_src
        self.perms = cfg.SourcePermissionConfig()

    def test_false_positive_osm_tags_and_names_rejected(self):
        cases = [
            {"name": "Closed Inn", "tourism": "hotel", "disused:tourism": "hotel"},
            {"name": "Half Built Suites", "tourism": "hotel", "construction": "yes"},
            {"name": "Abandoned Lodge", "tourism": "lodge", "abandoned:tourism": "lodge"},
            {"name": "Hillside Primary School", "tourism": "hostel"},
            {"name": "Kasarani Conference Centre", "tourism": "hotel"},
            {"name": "St. Mary Church", "tourism": "guest_house"},
            {"name": "Mercy Clinic", "tourism": "guest_house"},
            {"name": "Kilimani Student Apartments", "tourism": "apartment"},
            {"name": "Airport Transit Lounge", "tourism": "hotel"},
            {"name": "Sunrise Cafe", "tourism": "guest_house", "amenity": "cafe"},
            {"name": "Kwa Mama Restaurant", "tourism": "hotel", "amenity": "restaurant"},
            {"name": "Sunset Plot 44", "tourism": "apartment"},
            {"name": "Simple Residential House", "tourism": "guest_house", "building": "house"},
        ]
        for tags in cases:
            ok, reason = self.acc_src.verify_osm_accommodation(tags)
            self.assertFalse(ok, f"Expected rejected for {tags}, got ok=True ({reason})")

    def test_verification_tiers_verified_incomplete_and_uncertain(self):
        loc_ok = {"resolved": True, "region": "nairobi_west", "area": "Karen", "county": "Nairobi", "polygon_county": "Nairobi", "geo_conflict": False, "boundary_edge": False}
        # 1. Verified (multi-source + website + coords)
        rec_verified = tas.normalize_enrichment_record(
            {
                "property_name": "Giraffe Manor",
                "property_type": "Boutique Hotel",
                "country": "Kenya",
                "latitude": -1.3753869,
                "longitude": 36.7447,
                "official_website": "https://www.thesafaricollection.com/properties/giraffe-manor",
                "phone": "+254 20 889000",
                "source_provider": cfg.SOURCE_PROVIDER_OSM,
                "source_url": "https://www.openstreetmap.org/node/1078542346",
                "wikidata_qid": "Q5564105",
            },
            location_match=loc_ok,
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=self.perms,
        )
        v1 = tas.verify_and_score_candidate(rec_verified, loc_ok, accepted_images_count=1)
        self.assertEqual(v1["tier"], cfg.TIER_VERIFIED)
        self.assertGreaterEqual(v1["score"], 0.7)

        # 2. Incomplete (genuine property lacking website is NOT rejected!)
        rec_no_site = tas.normalize_enrichment_record(
            {
                "property_name": "Ngong Hills Guest House",
                "property_type": "Guest House",
                "country": "Kenya",
                "latitude": -1.3618,
                "longitude": 36.6566,
                "source_provider": cfg.SOURCE_PROVIDER_OSM,
                "source_url": "https://www.openstreetmap.org/node/9991",
            },
            location_match={"resolved": True, "region": "kajiado", "area": "Ngong Town", "county": "Kajiado", "polygon_county": "Kajiado", "geo_conflict": False, "boundary_edge": False},
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=self.perms,
        )
        v2 = tas.verify_and_score_candidate(rec_no_site, {"resolved": True, "polygon_county": "Kajiado", "geo_conflict": False, "boundary_edge": False})
        self.assertEqual(v2["tier"], cfg.TIER_INCOMPLETE)
        self.assertIn("missing_official_website", v2["warnings"])

        # 3. Uncertain (geo conflict or ambiguous generic name)
        loc_conflict = {**loc_ok, "geo_conflict": True, "conflict_detail": "text=Kiambu vs polygon=Machakos"}
        v3 = tas.verify_and_score_candidate(rec_verified, loc_conflict)
        self.assertEqual(v3["tier"], cfg.TIER_UNCERTAIN)
        self.assertTrue(v3["geo_conflict"])

        rec_ambig = tas.normalize_enrichment_record(
            {"property_name": "House", "property_type": "Guest House", "country": "Kenya"},
            location_match=loc_ok,
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=self.perms,
        )
        v4 = tas.verify_and_score_candidate(rec_ambig, {"resolved": True, "geo_conflict": False})
        self.assertEqual(v4["tier"], cfg.TIER_UNCERTAIN)


class TestCommonsQualityRelevanceAndDedup(unittest.TestCase):
    def setUp(self):
        import accommodation_sources as acc_src
        self.acc_src = acc_src

    def test_commons_rejects_svg_tiny_logo_unrelated_and_dedups_sha1(self):
        def fake_search(url, headers, timeout, data):
            return 200, json.dumps({
                "query": {
                    "pages": {
                        "1": {
                            "title": "File:Sankara Nairobi logo.png",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/logo.png",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Sankara_Nairobi_logo.png",
                                "mime": "image/png",
                                "width": 800,
                                "height": 600,
                                "sha1": "aaa111",
                                "extmetadata": {"LicenseShortName": {"value": "CC BY 4.0"}, "Artist": {"value": "A"}},
                            }],
                        },
                        "2": {
                            "title": "File:Sankara Nairobi map.svg",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/map.svg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Sankara_Nairobi_map.svg",
                                "mime": "image/svg+xml",
                                "width": 1000,
                                "height": 1000,
                                "sha1": "bbb222",
                                "extmetadata": {"LicenseShortName": {"value": "CC0"}, "Artist": {"value": "B"}},
                            }],
                        },
                        "3": {
                            "title": "File:Sankara Nairobi Hotel thumb.jpg",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/tiny.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Sankara_Nairobi_Hotel_thumb.jpg",
                                "mime": "image/jpeg",
                                "width": 200,
                                "height": 120,
                                "sha1": "ccc333",
                                "extmetadata": {"LicenseShortName": {"value": "CC BY-SA 4.0"}, "Artist": {"value": "C"}},
                            }],
                        },
                        "4": {
                            "title": "File:Hilton Downtown View.jpg",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/hilton.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Hilton_Downtown_View.jpg",
                                "mime": "image/jpeg",
                                "width": 1200,
                                "height": 800,
                                "sha1": "ddd444",
                                "extmetadata": {"LicenseShortName": {"value": "CC BY 4.0"}, "Artist": {"value": "D"}},
                            }],
                        },
                        "5": {
                            "title": "File:Sankara Nairobi Hotel Exterior.jpg",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/sankara.jpg",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:Sankara_Nairobi_Hotel_Exterior.jpg",
                                "mime": "image/jpeg",
                                "width": 1600,
                                "height": 1067,
                                "sha1": "eee555",
                                "extmetadata": {
                                    "LicenseShortName": {"value": "CC BY-SA 4.0"},
                                    "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/4.0"},
                                    "Artist": {"value": "Jane Doe"},
                                },
                            }],
                        },
                    }
                }
            }), {}

        perms = cfg.SourcePermissionConfig(request_delay_sec=0)
        client = self.acc_src.PoliteHttpClient(perms, http_fn=fake_search, sleep_fn=lambda _: None, min_delay_sec=0)
        seen_sha1s = set()
        cands = [{"property_name": "Sankara Nairobi Hotel", "images": []}]
        stats, errs = self.acc_src.discover_commons_images_for_candidates(cands, client=client, max_searches=5, seen_sha1s=seen_sha1s)
        self.assertEqual(errs, [])
        self.assertEqual(stats["searches_performed"], 1)
        self.assertEqual(stats["accepted"], 1)
        self.assertEqual(stats["rejected_quality"], 2)  # svg + tiny
        self.assertEqual(stats["rejected_relevance"], 2)  # logo + Hilton
        accepted = [img for img in cands[0]["images"] if img["licence_status"] == cfg.LICENCE_LICENSED]
        self.assertEqual(len(accepted), 1)
        self.assertEqual(accepted[0]["content_hash"], "eee555")
        self.assertEqual(accepted[0]["photographer"], "Jane Doe")
        self.assertIn("CC BY-SA 4.0", accepted[0]["attribution_requirement"])

        # Same SHA-1 on a second property record must be rejected as duplicate
        cands2 = [{"property_name": "Sankara Nairobi Hotel", "images": []}]
        stats2, _ = self.acc_src.discover_commons_images_for_candidates(cands2, client=client, max_searches=5, seen_sha1s=seen_sha1s)
        self.assertEqual(stats2["accepted"], 0)
        self.assertEqual(stats2["rejected_duplicate"], 1)


class TestResiliencePaginationCheckpointAndSchema(unittest.TestCase):
    def setUp(self):
        import accommodation_sources as acc_src
        self.acc_src = acc_src

    def test_overpass_mirror_fallback_and_malformed_json_handling(self):
        seen_urls = []

        def fake_mirrors(url, headers, timeout, data):
            seen_urls.append(url)
            if "overpass-api.de" in url:
                return 503, "busy", {}
            if "overpass.kumi.systems" in url:
                return 200, "{not valid json", {}
            return 200, json.dumps({
                "elements": [{
                    "type": "node",
                    "id": 77,
                    "lat": -1.2670,
                    "lon": 36.8112,
                    "tags": {"name": "Mirror Fallback Hotel", "tourism": "hotel"},
                }]
            }), {}

        perms = cfg.SourcePermissionConfig(max_retries=0, request_delay_sec=0)
        client = self.acc_src.PoliteHttpClient(perms, http_fn=fake_mirrors, sleep_fn=lambda _: None, min_delay_sec=0)
        cands, rej, errs, next_offsets = self.acc_src.discover_osm_properties(
            regions=["nairobi_west"],
            client=client,
            per_region_limit=10,
            retrieved_at="2026-12-29T00:00:00Z",
        )
        self.assertEqual(len(cands), 1)
        self.assertEqual(cands[0]["property_name"], "Mirror Fallback Hotel")
        self.assertEqual(len(errs), 0)
        self.assertEqual(len(seen_urls), 3)
        # All 1 element consumed -> pagination wraps cleanly to 0
        self.assertEqual(next_offsets["nairobi_west"], 0)

        # Also verify offset advances when more elements exist than per_region_limit
        def fake_multi(url, headers, timeout, data):
            return 200, json.dumps({
                "elements": [
                    {"type": "node", "id": i, "lat": -1.267, "lon": 36.811, "tags": {"name": f"Hotel {i}", "tourism": "hotel"}}
                    for i in (1, 2, 3)
                ]
            }), {}

        client_multi = self.acc_src.PoliteHttpClient(perms, http_fn=fake_multi, sleep_fn=lambda _: None, min_delay_sec=0)
        c1, _, _, off1 = self.acc_src.discover_osm_properties(
            regions=["nairobi_west"], client=client_multi, per_region_limit=2, retrieved_at="2026-12-29T00:00:00Z",
        )
        self.assertEqual(len(c1), 2)
        self.assertEqual(off1["nairobi_west"], 2)
        c2, _, _, off2 = self.acc_src.discover_osm_properties(
            regions=["nairobi_west"], client=client_multi, per_region_limit=2, region_offsets=off1, retrieved_at="2026-12-29T00:00:00Z",
        )
        self.assertEqual(len(c2), 1)
        self.assertEqual(off2["nairobi_west"], 0)

    def test_timeout_and_partial_region_failure_recovery(self):
        def fake_partial(url, headers, timeout, data):
            body = data.decode("utf-8") if data else ""
            if "-1.385" in body:  # nairobi_west bbox
                raise TimeoutError("simulated timeout")
            return 200, json.dumps({
                "elements": [{
                    "type": "node",
                    "id": 10,
                    "lat": -1.1025,
                    "lon": 37.0148,
                    "tags": {"name": "Kiambu Survivor Hotel", "tourism": "hotel"},
                }]
            }), {}

        perms = cfg.SourcePermissionConfig(max_retries=0, request_delay_sec=0)
        client = self.acc_src.PoliteHttpClient(perms, http_fn=fake_partial, sleep_fn=lambda _: None, min_delay_sec=0)
        cands, _, errs, _ = self.acc_src.discover_osm_properties(
            regions=["nairobi_west", "kiambu"],
            client=client,
            per_region_limit=10,
            retrieved_at="2026-12-29T00:00:00Z",
        )
        self.assertGreaterEqual(len(cands), 1)
        self.assertTrue(any("nairobi_west" in e for e in errs))
        self.assertGreaterEqual(client.stats.timeouts, 1)

    def test_checkpoint_pagination_and_repeat_run_idempotency(self):
        with tempfile.TemporaryDirectory() as td:
            ckpt_path = Path(td) / "ckpt.json"
            items = [
                {
                    "property_name": f"Karen Test Hotel {i}",
                    "property_type": "Hotel",
                    "country": "Kenya",
                    "county": "Nairobi",
                    "area": "Karen",
                    "latitude": -1.320 + i * 0.001,
                    "longitude": 36.705 + i * 0.001,
                    "source_provider": cfg.SOURCE_PROVIDER_OSM,
                    "source_url": f"https://www.openstreetmap.org/node/{i}",
                }
                for i in range(1, 5)
            ]
            # Run 1 with cap=2 -> 2 ingested, 2 unprocessed_cap, fully reconciled!
            env_cap2 = cfg.RuntimeEnvConfig(permissions=cfg.SourcePermissionConfig(max_daily_properties=2))
            ckpt1 = tas.CheckpointStore.load(ckpt_path, reset=True)
            r1 = tas.run_pipeline(mode="dry-run", candidates=items, env=env_cap2, checkpoint=ckpt1)
            p1 = r1.to_dict()
            self.assertTrue(p1["reconciliation"]["is_reconciled"])
            self.assertEqual(p1["reconciliation"]["mutually_exclusive_outcomes"]["unprocessed_cap"], 2)
            self.assertEqual(p1["candidates_ingested_count"], 2)
            self.assertTrue(ckpt_path.is_file())

            # Run 2 resumes from checkpoint -> skips first 2, ingests remaining 2!
            ckpt2 = tas.CheckpointStore.load(ckpt_path, reset=False)
            r2 = tas.run_pipeline(mode="dry-run", candidates=items, env=env_cap2, checkpoint=ckpt2)
            p2 = r2.to_dict()
            self.assertTrue(p2["reconciliation"]["is_reconciled"])
            self.assertEqual(p2["reconciliation"]["mutually_exclusive_outcomes"]["skipped_checkpoint_seen"], 2)
            self.assertEqual(p2["candidates_ingested_count"], 2)

            # Run 3 repeats -> all 4 skipped (idempotent)!
            ckpt3 = tas.CheckpointStore.load(ckpt_path, reset=False)
            r3 = tas.run_pipeline(mode="dry-run", candidates=items, env=env_cap2, checkpoint=ckpt3)
            p3 = r3.to_dict()
            self.assertTrue(p3["reconciliation"]["is_reconciled"])
            self.assertEqual(p3["reconciliation"]["mutually_exclusive_outcomes"]["skipped_checkpoint_seen"], 4)
            self.assertEqual(p3["candidates_ingested_count"], 0)

    def test_validate_radaa_bundle_and_reservation_policy_fix(self):
        perms = cfg.SourcePermissionConfig()
        rec = tas.normalize_enrichment_record(
            {
                "property_name": "Policy Test Hotel",
                "property_type": "Hotel",
                "country": "Kenya",
                "latitude": -1.2670,
                "longitude": 36.8112,
                "official_website": "https://policytest.example.com",
                "booking": {"cancellation_policy": "Free cancellation 48h prior"},
                "source_provider": cfg.SOURCE_PROVIDER_OSM,
                "source_url": "https://www.openstreetmap.org/node/555",
            },
            location_match={"region": "nairobi_west", "area": "Westlands", "county": "Nairobi"},
            primary_category="Hotels & Stays",
            extra_categories=[],
            permissions=perms,
        )
        spot_row = tas.build_unclaimedspot_row(rec, spot_id="sp-1", image_urls=[])
        details_row = tas.build_spot_details_row(rec, spot_id="sp-1")
        self.assertIsNone(details_row["reservation_policy"], "Free-text cancellation policy must NOT enter enum reservation_policy!")
        self.assertEqual(details_row["reservation_notes"], "Free cancellation 48h prior")
        self.assertEqual(tas.validate_radaa_bundle(spot_row, details_row, []), [])

        # Inject invalid columns/values -> caught strictly!
        bad_spot = {**spot_row, "fake_col": 123, "category": "Invalid Category", "source_region": "mars", "latitude": -1.26, "longitude": None}
        bad_details = {**details_row, "reservation_policy": "free_cancellation", "extraction_confidence": 2.5}
        bad_manifest = [{"spot_id": "wrong", "licence_status": "stolen", "bogus": True}]
        errs = tas.validate_radaa_bundle(bad_spot, bad_details, bad_manifest)
        self.assertTrue(any("unclaimedspots_unknown_columns:fake_col" in e for e in errs))
        self.assertTrue(any("unclaimedspots_invalid_category" in e for e in errs))
        self.assertTrue(any("unclaimedspots_invalid_source_region" in e for e in errs))
        self.assertTrue(any("unclaimedspots_partial_coordinates" in e for e in errs))
        bad_oob = tas.validate_radaa_bundle({**spot_row, "latitude": 12.0, "longitude": 36.8}, details_row, [])
        self.assertTrue(any("unclaimedspots_out_of_kenya_coordinates" in e for e in bad_oob))
        self.assertTrue(any("spot_details_invalid_reservation_policy" in e for e in errs))
        self.assertTrue(any("spot_details_confidence_out_of_range" in e for e in errs))
        self.assertTrue(any("photo_manifest[0]_unknown_columns:bogus" in e for e in errs))
        self.assertTrue(any("photo_manifest[0]_invalid_licence_status:stolen" in e for e in errs))

    def test_live_mode_blocks_uncertain_records_and_markdown_summary_renders(self):
        sb = FakeSupabase(switch_enabled=True)
        items = [
            {
                "property_name": "House",  # ambiguous generic name -> uncertain -> must NOT insert in live mode!
                "property_type": "Guest House",
                "country": "Kenya",
                "county": "Nairobi",
                "area": "Karen",
                "source_provider": cfg.SOURCE_PROVIDER_OSM,
                "source_url": "https://www.openstreetmap.org/node/801",
            },
            {
                "property_name": "Confirmed Karen Hotel",
                "property_type": "Hotel",
                "country": "Kenya",
                "latitude": -1.320,
                "longitude": 36.705,
                "official_website": "https://confirmedkaren.example.com",
                "source_provider": cfg.SOURCE_PROVIDER_OSM,
                "source_url": "https://www.openstreetmap.org/node/802",
            },
        ]
        report = tas.run_pipeline(mode="enrich", candidates=items, sb_client=sb)
        payload = report.to_dict()
        self.assertTrue(payload["reconciliation"]["is_reconciled"])
        self.assertEqual(len(sb.inserted), 1)
        self.assertEqual(sb.inserted[0]["name"], "Confirmed Karen Hotel")
        md = tas.generate_markdown_summary(payload)
        self.assertIn("## RADAA Automated Accommodation Discovery Summary", md)
        self.assertIn("### Mutually Exclusive Outcomes", md)
        self.assertIn("### By Region", md)
        self.assertIn("### Images & Resilience", md)
        self.assertIn("`YES`", md)


if __name__ == "__main__":
    unittest.main()
