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
        self.assertEqual(r_apt, "generic_apartment_unverified")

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
            self.assertEqual(match["match_precision"], "coordinate_zone_radius")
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
        )
        payload = report.to_dict()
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


if __name__ == "__main__":
    unittest.main()
