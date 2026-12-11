import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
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


if __name__ == "__main__":
    unittest.main()
