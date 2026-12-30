import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEEDER_DIR = ROOT / "seeder"
if str(SEEDER_DIR) not in sys.path:
    sys.path.insert(0, str(SEEDER_DIR))

import timbuktu_config as cfg  # noqa: E402
import timbuktu_image_source as tis  # noqa: E402
import timbuktu_accommodation_seed as tas  # noqa: E402


def _full_authorized_perms(**overrides) -> cfg.SourcePermissionConfig:
    base = dict(
        automated_extraction_enabled=True,
        robots_reviewed=True,
        terms_reviewed=True,
        authorization_reference="AUTH-2026-TIMBUKTU-01",
        authorized_by="legal-ops",
        authorized_at="2026-12-30T00:00:00Z",
        allow_timbuktu_images=True,
    )
    base.update(overrides)
    return cfg.SourcePermissionConfig(**base)


class TestTimbuktuPermissionGatesAndAssessment(unittest.TestCase):
    def test_existing_six_gates_plus_allow_images_remain_closed_by_default(self):
        perms = cfg.SourcePermissionConfig()
        self.assertFalse(perms.can_run_automated_extraction())
        self.assertEqual(len(perms.automated_extraction_blockers()), 6)
        self.assertFalse(perms.allow_timbuktu_images)
        self.assertFalse(tis.can_extract_timbuktu_images(perms))
        self.assertEqual(len(tis.timbuktu_image_extraction_blockers(perms)), 7)

        adapter = tis.TimbuktuImageAdapter(perms)
        with self.assertRaises(tis.TimbuktuImagePermissionError):
            adapter.discover_property_images(
                ["https://trips.timbuktutravel.com/kenya/giraffe-manor"],
                radaa_candidates=[],
            )

    def test_missing_any_single_gate_blocks_image_extraction(self):
        for field_name, bad_val in (
            ("automated_extraction_enabled", False),
            ("robots_reviewed", False),
            ("terms_reviewed", False),
            ("authorization_reference", ""),
            ("authorized_by", ""),
            ("authorized_at", ""),
            ("allow_timbuktu_images", False),
        ):
            perms = _full_authorized_perms(**{field_name: bad_val})
            self.assertFalse(tis.can_extract_timbuktu_images(perms), f"Gate {field_name} must block extraction")
            with self.assertRaises(tis.TimbuktuImagePermissionError):
                tis.TimbuktuImageAdapter(perms).require_image_permission()

    def test_rights_assessment_and_affiliated_hosts(self):
        a = tis.TIMBUKTU_RIGHTS_ASSESSMENT
        self.assertFalse(a["permission_granted"])
        self.assertFalse(a["open_license_found"])
        self.assertFalse(a["public_api_available"])
        self.assertFalse(a["robots_txt"]["grants_image_reuse_rights"])
        self.assertIn("waybird.com", a["affiliated_platform"])

        for u in (
            "https://www.timbuktutravel.com/kenya",
            "https://trips.timbuktutravel.com/kenya/giraffe-manor",
            "https://assets.timbuktutravel.com/media/123.jpg",
            "https://assets.waybird.com/lodge/hero.jpg",
            "https://www.waybird.com/terms",
        ):
            self.assertTrue(tis.is_timbuktu_or_affiliated_url(u), f"Expected affiliated: {u}")
        self.assertFalse(tis.is_timbuktu_or_affiliated_url("https://commons.wikimedia.org/wiki/File:X.jpg"))
        self.assertFalse(tis.is_timbuktu_or_affiliated_url("https://www.thesafaricollection.com/"))


class TestStrictPropertyMatching(unittest.TestCase):
    def setUp(self):
        self.radaa_cand = {
            "spot_id": "spot-gm-1",
            "property_name": "Giraffe Manor",
            "county": "Nairobi",
            "polygon_county": "Nairobi",
            "area": "Lang'ata",
            "region": "nairobi_west",
            "latitude": -1.3753869,
            "longitude": 36.7447,
            "official_website": "https://www.thesafaricollection.com/properties/giraffe-manor",
            "phone": "+254 20 889000",
        }

    def test_rejects_name_similarity_alone(self):
        t_only_name = {"property_name": "Giraffe Manor"}
        res = tis.match_timbuktu_to_candidate(t_only_name, self.radaa_cand)
        self.assertFalse(res["matched"])
        self.assertEqual(res["reason"], "name_similarity_alone_disallowed")

    def test_rejects_coordinate_and_county_conflicts(self):
        t_far = {"property_name": "Giraffe Manor", "latitude": -1.5000, "longitude": 37.2000}
        res_far = tis.match_timbuktu_to_candidate(t_far, self.radaa_cand)
        self.assertFalse(res_far["matched"])
        self.assertEqual(res_far["reason"], "coordinate_conflict")

        t_wrong_county = {"property_name": "Giraffe Manor", "county": "Kajiado", "area": "Lang'ata"}
        res_county = tis.match_timbuktu_to_candidate(t_wrong_county, self.radaa_cand)
        self.assertFalse(res_county["matched"])
        self.assertEqual(res_county["reason"], "county_conflict")

    def test_matches_with_multi_signal_corroboration(self):
        t_web = {"property_name": "Giraffe Manor", "official_website": "https://thesafaricollection.com/gm"}
        self.assertTrue(tis.match_timbuktu_to_candidate(t_web, self.radaa_cand)["matched"])

        t_coords = {"property_name": "Giraffe Manor", "latitude": -1.3755, "longitude": 36.7448}
        self.assertTrue(tis.match_timbuktu_to_candidate(t_coords, self.radaa_cand)["matched"])

        t_area = {"property_name": "Giraffe Manor", "county": "Nairobi", "area": "Lang'ata"}
        self.assertTrue(tis.match_timbuktu_to_candidate(t_area, self.radaa_cand)["matched"])

        t_phone = {"property_name": "Giraffe Manor", "phone": "020889000"}
        self.assertTrue(tis.match_timbuktu_to_candidate(t_phone, self.radaa_cand)["matched"])


class TestCrossSourceDeduplicationAndQuality(unittest.TestCase):
    def test_dedup_across_commons_official_and_timbuktu(self):
        deduper = tis.CrossSourceImageDeduper()
        # 1. Register Wikimedia Commons photo with SHA-1
        deduper.register_existing_image(
            {
                "original_image_url": "https://upload.wikimedia.org/wikipedia/commons/b/bb/Giraffe_Manor.jpg",
                "source_page_url": "https://commons.wikimedia.org/wiki/File:Giraffe_Manor.jpg",
                "content_hash": "0d3d645230ac2688ca70aa836d8d86e1e8a4b9b7",
                "width": 1600,
                "height": 1067,
            },
            source_provider="wikimedia_commons",
        )
        # 2. Register official website photo
        deduper.register_existing_image(
            {
                "original_image_url": "https://www.thesafaricollection.com/media/giraffe_manor_facade.jpg?w=1200&utm_source=site",
                "source_page_url": "https://www.thesafaricollection.com/properties/giraffe-manor",
                "width": 1200,
                "height": 800,
            },
            source_provider="official_property_website",
        )
        # Same SHA-1 from Timbuktu -> caught!
        dup_sha = deduper.check_and_register(
            {
                "original_image_url": "https://assets.waybird.com/other_name.jpg",
                "content_hash": "0D3D645230AC2688CA70AA836D8D86E1E8A4B9B7",
            },
            source_provider="timbuktu_travel",
        )
        self.assertIsNotNone(dup_sha)
        self.assertEqual(dup_sha["match_basis"], "content_hash")
        self.assertEqual(dup_sha["source_provider"], "wikimedia_commons")

        # Same canonical URL ignoring tracking/resize params -> caught!
        dup_url = deduper.check_and_register(
            {"original_image_url": "https://thesafaricollection.com/media/giraffe_manor_facade.jpg?q=80&w=600"},
            source_provider="timbuktu_travel",
        )
        self.assertIsNotNone(dup_url)
        self.assertEqual(dup_url["match_basis"], "canonical_url")
        self.assertEqual(dup_url["source_provider"], "official_property_website")

        # Same distinctive filename stem + dimensions across CDN -> caught!
        dup_stem = deduper.check_and_register(
            {"original_image_url": "https://assets.waybird.com/resized/giraffe_manor_facade.jpg", "width": 1200, "height": 800},
            source_provider="timbuktu_travel",
        )
        self.assertIsNotNone(dup_stem)
        self.assertEqual(dup_stem["match_basis"], "filename_stem_and_dimensions")

        # Generic filename `cover.jpg` must NOT falsely collide!
        deduper.register_existing_image(
            {"original_image_url": "https://hotel-a.example.com/cover.jpg", "width": 1200, "height": 800},
            source_provider="official_property_website",
        )
        self.assertIsNone(
            deduper.check_and_register(
                {"original_image_url": "https://assets.waybird.com/hotel-b/cover.jpg", "width": 1200, "height": 800},
                source_provider="timbuktu_travel",
            )
        )

    def test_image_quality_checks(self):
        self.assertTrue(tis.validate_timbuktu_image_quality({"original_image_url": "https://assets.waybird.com/gm_lawn.jpg", "mime": "image/jpeg", "width": 1200, "height": 800})[0])
        self.assertFalse(tis.validate_timbuktu_image_quality({"original_image_url": "https://assets.waybird.com/gm_logo.png", "width": 1200, "height": 800})[0])
        self.assertFalse(tis.validate_timbuktu_image_quality({"original_image_url": "https://assets.waybird.com/map.svg"})[0])
        self.assertFalse(tis.validate_timbuktu_image_quality({"original_image_url": "https://assets.waybird.com/tiny.jpg", "width": 200, "height": 150})[0])
        self.assertFalse(tis.validate_timbuktu_image_quality({"original_image_url": "https://assets.waybird.com/strip.jpg", "width": 2000, "height": 300})[0])


class TestTimbuktuReferenceStagingAndPipelineIntegration(unittest.TestCase):
    def test_unauthorized_references_marked_awaiting_permission_and_blocked_from_r2(self):
        perms = cfg.SourcePermissionConfig()  # default closed
        adapter = tis.TimbuktuImageAdapter(perms)
        radaa = [{
            "spot_id": "s1",
            "property_name": "Giraffe Manor",
            "county": "Nairobi",
            "area": "Lang'ata",
            "region": "nairobi_west",
            "latitude": -1.3753869,
            "longitude": 36.7447,
            "official_website": "https://www.thesafaricollection.com/properties/giraffe-manor",
        }]
        refs = [
            {
                "property_name": "Giraffe Manor",
                "original_property_id": "tt-gm-1",
                "source_page_url": "https://trips.timbuktutravel.com/kenya/giraffe-manor",
                "county": "Nairobi",
                "area": "Lang'ata",
                "images": [{
                    "original_image_url": "https://assets.waybird.com/giraffe-manor/exterior.jpg",
                    "photographer": "Partner Studio",
                    "copyright_owner": "The Safari Collection",
                    "ownership_category": tis.OWNERSHIP_PARTNER,
                    "width": 1600,
                    "height": 1067,
                    "mime": "image/jpeg",
                }],
            },
            {
                # Name-only -> must be rejected!
                "property_name": "Giraffe Manor",
                "source_page_url": "https://trips.timbuktutravel.com/kenya/giraffe-manor-dup",
                "images": [{"original_image_url": "https://assets.waybird.com/other/exterior.jpg"}],
            },
        ]
        res = adapter.register_source_references(refs, radaa_candidates=radaa)
        self.assertFalse(res.permission_granted)
        self.assertEqual(len(res.matched_references), 1)
        self.assertEqual(len(res.rejected_matches), 1)
        self.assertEqual(res.rejected_matches[0]["reason"], "name_similarity_alone_disallowed")
        self.assertEqual(len(res.authorized_images), 0)
        self.assertEqual(len(res.awaiting_permission_images), 1)
        img = res.awaiting_permission_images[0]
        self.assertEqual(img["licence_status"], cfg.LICENCE_PENDING)
        self.assertEqual(img["permission_status"], tis.PERMISSION_STATUS_AWAITING)
        self.assertEqual(img["original_image_url"], "https://assets.waybird.com/giraffe-manor/exterior.jpg")
        self.assertEqual(img["source_page_url"], "https://trips.timbuktutravel.com/kenya/giraffe-manor")
        self.assertEqual(img["photographer"], "Partner Studio")
        self.assertEqual(img["copyright_owner"], "The Safari Collection")
        self.assertEqual(img["ownership_category"], tis.OWNERSHIP_PARTNER)
        self.assertFalse(img["reusable_in_radaa"])
        self.assertFalse(img["is_cover"])

        # Double-check R2 eligibility gate rejects it unconditionally
        eligible, reason = cfg.is_image_r2_eligible(img, permissions=perms)
        self.assertFalse(eligible)
        self.assertEqual(reason, "timbuktu_images_blocked")

    def test_authorized_adapter_discovers_and_preserves_metadata(self):
        perms = _full_authorized_perms()

        def fake_fetcher(url):
            return {
                "html": (
                    '<meta property="og:title" content="Giraffe Manor | Timbuktu Travel">'
                    '<meta property="og:image" content="https://assets.waybird.com/gm_garden.jpg">'
                    '<img src="https://assets.waybird.com/gm_logo.png" width="500" height="500">'
                ),
                "county": "Nairobi",
                "area": "Lang'ata",
                "images": [{
                    "original_image_url": "https://assets.waybird.com/gm_garden.jpg",
                    "photographer": "Authorized Photog",
                    "copyright_owner": "Timbuktu Travel Ltd",
                    "ownership_category": tis.OWNERSHIP_TIMBUKTU,
                    "permission_reference": "TT-LIC-2026-99",
                    "permitted_usage_scope": "radaa_display_and_rehost",
                    "licence_name": "Written Partner License",
                    "width": 1600,
                    "height": 1000,
                    "mime": "image/jpeg",
                }],
            }

        radaa = [{"spot_id": "s1", "property_name": "Giraffe Manor", "county": "Nairobi", "area": "Lang'ata"}]
        adapter = tis.TimbuktuImageAdapter(perms, page_fetcher=fake_fetcher)
        res = adapter.discover_property_images(
            ["https://trips.timbuktutravel.com/kenya/giraffe-manor"],
            radaa_candidates=radaa,
        )
        self.assertTrue(res.permission_granted)
        self.assertEqual(len(res.authorized_images), 1)
        self.assertEqual(res.authorized_images[0]["permission_status"], tis.PERMISSION_STATUS_AUTHORIZED)
        self.assertEqual(res.authorized_images[0]["licence_status"], cfg.LICENCE_LICENSED)
        self.assertTrue(res.authorized_images[0]["reusable_in_radaa"])

    def test_pipeline_integration_dedups_and_stays_reconciled(self):
        candidates = [{
            "property_name": "Giraffe Manor",
            "property_type": "Boutique Hotel",
            "country": "Kenya",
            "county": "Nairobi",
            "area": "Lang'ata",
            "latitude": -1.3753869,
            "longitude": 36.7447,
            "official_website": "https://www.thesafaricollection.com/properties/giraffe-manor",
            "images": [{
                "image_url": "https://upload.wikimedia.org/wikipedia/commons/b/bb/Giraffe_Manor.jpg",
                "source_url": "https://commons.wikimedia.org/wiki/File:Giraffe_Manor.jpg",
                "source_name": cfg.SOURCE_PROVIDER_WIKIMEDIA_COMMONS,
                "copyright_owner": "Push the button",
                "licence_status": cfg.LICENCE_LICENSED,
                "permission_reference": "wikimedia_commons:CC BY-SA 3.0",
                "permitted_usage_scope": "radaa_display_and_rehost",
                "content_hash": "0d3d645230ac2688ca70aa836d8d86e1e8a4b9b7",
            }],
        }]
        t_refs = [{
            "property_name": "Giraffe Manor",
            "source_page_url": "https://trips.timbuktutravel.com/kenya/giraffe-manor",
            "county": "Nairobi",
            "area": "Lang'ata",
            "images": [
                {
                    # Duplicate of Commons photo by SHA-1
                    "original_image_url": "https://assets.waybird.com/gm_copy.jpg",
                    "content_hash": "0d3d645230ac2688ca70aa836d8d86e1e8a4b9b7",
                    "width": 1600,
                    "height": 1067,
                    "mime": "image/jpeg",
                },
                {
                    # Unique Timbuktu-referenced photo -> marked awaiting_permission
                    "original_image_url": "https://assets.waybird.com/gm_breakfast.jpg",
                    "photographer": "Unknown Partner",
                    "width": 1600,
                    "height": 1067,
                    "mime": "image/jpeg",
                },
            ],
        }]
        report = tas.run_pipeline(mode="dry-run", candidates=candidates, timbuktu_references=t_refs)
        payload = report.to_dict()
        self.assertTrue(payload["reconciliation"]["is_reconciled"])
        self.assertEqual(payload["reconciliation"]["delta"], 0)
        self.assertEqual(payload["production_safety"]["r2_uploads_performed"], 0)
        self.assertEqual(payload["production_safety"]["supabase_writes_performed"], 0)
        t_src = payload["timbuktu_image_source"]
        self.assertFalse(t_src["permission_granted"])
        self.assertEqual(t_src["matched_references_count"], 1)
        self.assertEqual(t_src["duplicate_images_count"], 1)
        self.assertEqual(t_src["awaiting_permission_images_count"], 1)
        self.assertEqual(t_src["authorized_images_count"], 0)
        md = tas.generate_markdown_summary(payload)
        self.assertIn("### Timbuktu Travel Image Source Status", md)


if __name__ == "__main__":
    unittest.main()
