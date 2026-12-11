import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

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

ROOT = Path(__file__).resolve().parents[1]
SEEDER_DIR = ROOT / "seeder"
if str(SEEDER_DIR) not in sys.path:
    sys.path.insert(0, str(SEEDER_DIR))

SPEC = importlib.util.spec_from_file_location(
    "chain_check_region", ROOT / "seeder" / "chain_check_region.py"
)
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class RetryLifecycleTests(unittest.TestCase):
    def test_unresolved_only_queue_does_not_chain(self):
        seen = []

        def get(path):
            seen.append(path)
            if path.startswith("feature_switches"):
                return [{"enabled": True}]
            if "seed_anchors?" in path and "select=id" in path:
                return []  # no resolved anchors ready to scrape
            if "select=spots_added" in path:
                return []
            return []

        result = module.check_region("nairobi_west", get, {})
        self.assertFalse(result["chain"])
        self.assertTrue(any("resolve_status=eq.resolved" in p for p in seen))

    def test_manual_stop_still_prevents_chaining(self):
        def get(path):
            if path.startswith("feature_switches"):
                return [{"enabled": False}]
            if "select=id" in path:
                return [{"id": "ready-anchor"}]
            return []

        result = module.check_region("nairobi_west", get, {})
        self.assertFalse(result["chain"])

    def test_global_chain_check_excludes_unresolved_anchors_and_respects_stop(self):
        calls = []

        def fake_requests_get(url, headers=None, timeout=45):
            calls.append(url)
            resp = mock.MagicMock()
            resp.raise_for_status.return_value = None
            if "feature_switches" in url:
                resp.json.return_value = [{"enabled": True}]
            elif "seed_anchors?" in url:
                resp.json.return_value = []  # only unresolved exist
            else:
                resp.json.return_value = []
            return resp

        req_mod = mock.MagicMock()
        req_mod.get.side_effect = fake_requests_get
        chain_spec = importlib.util.spec_from_file_location(
            "chain_check_test_mod", ROOT / "seeder" / "chain_check.py"
        )
        chain_mod = importlib.util.module_from_spec(chain_spec)
        with (
            mock.patch.dict("os.environ", {"SUPABASE_URL": "https://example.supabase.co", "SUPABASE_SERVICE_ROLE_KEY": "svc"}, clear=False),
            mock.patch.dict(sys.modules, {"requests": req_mod}),
        ):
            chain_spec.loader.exec_module(chain_mod)

        self.assertFalse(chain_mod.chain)
        anchor_urls = [u for u in calls if "seed_anchors?" in u]
        self.assertEqual(len(anchor_urls), 1)
        self.assertIn("resolve_status=eq.resolved", anchor_urls[0])
        self.assertNotIn("unresolved", anchor_urls[0])

    def test_run_region_preserves_regional_retry_scoping_and_switch_authority(self):
        import seed

        old_argv = sys.argv[:]
        old_sb = seed.sb
        old_load = seed.load_institutions
        old_switch = seed.set_switch
        old_pending = seed.pending_work
        old_reset = seed.reset_stale

        def restore():
            sys.argv = old_argv
            seed.sb = old_sb
            seed.load_institutions = old_load
            seed.set_switch = old_switch
            seed.pending_work = old_pending
            seed.reset_stale = old_reset

        self.addCleanup(restore)

        recorded = []

        def fake_sb(method, path, json=None, prefer=None):
            recorded.append((method, path, json, prefer))
            if method == "GET" and path.startswith("seed_anchors?") and "resolve_status=eq.unresolved" in path:
                return [{
                    "id": "kiambu-unres-1",
                    "institution": "Juja Preparatory",
                    "area": "Juja",
                    "region": "kiambu",
                    "note": "no confident match (top result: no result)",
                    "spots_added": 0,
                }]
            return []

        seed.sb = fake_sb
        sys.argv = ["run_region.py", "kiambu"]
        spec = importlib.util.spec_from_file_location("run_region_retry_test", SEEDER_DIR / "run_region.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with (
            mock.patch.object(seed, "nominatim_search", return_value=[]),
            mock.patch.object(seed, "time_ok", return_value=True),
        ):
            seed.retry_unresolved(5)

        patches = [c for c in recorded if c[0] == "PATCH"]
        self.assertEqual(len(patches), 1)
        self.assertIn("region=eq.kiambu", patches[0][1])
        self.assertIn("resolve_status=eq.unresolved", patches[0][1])
        self.assertFalse({"region", "seed_status", "spots_added"} & set(patches[0][2]))

        # Scheduled run without --enable leaves shared switch off when seeder_enabled is false
        mod.regional_set_switch(False)
        self.assertFalse(any(c[1].startswith("feature_switches") and c[0] == "POST" for c in recorded))


if __name__ == "__main__":
    unittest.main()
