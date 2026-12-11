import os
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

try:
    import requests  # noqa: F401
except ImportError:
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
import seed  # noqa: E402

EMPTY = "no confident match (top result: no result)"
WRONG = "no confident match (top result: Some Other Place, Nairobi)"
HIT = [{"lat": "-1.28", "lon": "36.82", "display_name": "Alpha College, Nairobi",
        "osm_type": "node", "osm_id": 1}]
MISS = [{"lat": "-1.28", "lon": "36.82", "display_name": "Unrelated, Nairobi"}]


def mark(base, n, hours):
    due = seed.ts_url(datetime.now(timezone.utc) + timedelta(hours=hours))
    return f"{base} [retry n={n} next={due}]"


def row(i=1, note=EMPTY, name="Alpha College"):
    return {"id": f"a{i}", "institution": name, "area": "CBD", "note": note,
            "region": "nairobi_west", "spots_added": 0}


class Base(unittest.TestCase):
    def run_retry(self, rows, results=None, limit=5, region="nairobi_west", error=None):
        calls = []

        def fake_sb(method, path, json=None, prefer=None):
            calls.append((method, path, json))
            return rows if method == "GET" else None

        env = {"RADAA_REGION": region} if region else {}
        search = mock.Mock(side_effect=error) if error else mock.Mock(return_value=results or [])
        with mock.patch.object(seed, "sb", fake_sb), mock.patch.object(seed, "nominatim_search", search), \
                mock.patch.object(seed, "time_ok", lambda: True), mock.patch.dict(os.environ, env, clear=True):
            seed.retry_unresolved(limit)
        return calls, [c for c in calls if c[0] == "PATCH"], search


class Eligibility(Base):
    def due(self, note):
        return seed.retry_due({"note": note}, datetime.now(timezone.utc))

    def test_legacy_notes_are_due(self):
        for note in (EMPTY, WRONG, None, "unresolved geocode"):
            self.assertTrue(self.due(note), note)

    def test_cooldown(self):
        self.assertFalse(self.due(mark(EMPTY, 1, 2)))
        self.assertTrue(self.due(mark(EMPTY, 1, -2)))

    def test_limits_differ_by_kind(self):
        self.assertTrue(self.due(mark(EMPTY, 2, -1)))
        self.assertFalse(self.due(mark(EMPTY, 3, -1)))
        self.assertFalse(self.due(mark(WRONG, 1, -1)))

    def test_query_is_scoped(self):
        calls, _, _ = self.run_retry([])
        path = calls[0][1]
        for part in ("resolve_status=eq.unresolved", "seed_status=eq.pending", "region=eq.nairobi_west"):
            self.assertIn(part, path)

    def test_invalid_region_is_fatal(self):
        with self.assertRaises(seed.Fatal):
            self.run_retry([], region="mombasa")

    def test_per_run_limit(self):
        _, patches, _ = self.run_retry([row(i) for i in range(20)], limit=5)
        self.assertEqual(len(patches), 5)

    def test_cooling_and_exhausted_rows_untouched(self):
        _, patches, search = self.run_retry([row(1, mark(EMPTY, 1, 5)), row(2, mark(EMPTY, 3, -5))])
        self.assertEqual(patches, [])
        search.assert_not_called()


class Outcomes(Base):
    def test_success_preserves_region_status_and_spots(self):
        _, patches, _ = self.run_retry([row()], results=HIT)
        body = patches[0][2]
        self.assertEqual(body["resolve_status"], "resolved")
        self.assertFalse({"region", "seed_status", "spots_added"} & set(body))
        self.assertIn("resolve_status=eq.unresolved", patches[0][1])

    def test_failures_count_and_stop(self):
        note = EMPTY
        for expected in (1, 2, 3):
            _, patches, _ = self.run_retry([row(note=note)])
            note = patches[0][2]["note"]
            self.assertEqual(seed.parse_retry(note)[1], expected)
            note = note.split(" [retry")[0] + mark("", expected, -1)
        self.assertEqual(self.run_retry([row(note=note)])[1], [])

    def test_mismatch_gets_long_cooldown(self):
        _, patches, _ = self.run_retry([row()], results=MISS)
        base, n, due = seed.parse_retry(patches[0][2]["note"])
        self.assertTrue(seed.is_mismatch(base))
        self.assertGreater(due - datetime.now(timezone.utc), timedelta(days=29))
        self.assertLessEqual(len(patches[0][2]["note"]), 200)

    def test_transient_error_keeps_retry_count(self):
        err = seed.NominatimTransientError("nominatim HTTP 503")
        _, patches, _ = self.run_retry([row(note=mark(EMPTY, 2, -1))], error=err)
        body = patches[0][2]
        self.assertEqual(seed.parse_retry(body["note"])[1], 2)
        self.assertNotIn("resolve_status", body)

    def test_rate_limit_stops_pass(self):
        err = seed.NominatimTransientError("nominatim rate limit (429)")
        _, patches, search = self.run_retry([row(1), row(2)], error=err)
        self.assertEqual((len(patches), search.call_count), (1, 1))


class FirstPass(unittest.TestCase):
    def test_new_no_match_is_not_retried_in_same_run(self):
        patches = []

        def fake_sb(method, path, json=None, prefer=None):
            if method == "GET":
                self.assertIn("resolve_status=eq.pending", path)
                return [row(note=None)]
            patches.append(json)

        with mock.patch.object(seed, "sb", fake_sb), \
                mock.patch.object(seed, "nominatim_search", mock.Mock(return_value=[])):
            seed.resolve_pending(10)
        self.assertEqual(patches[0]["resolve_status"], "unresolved")
        self.assertFalse(seed.retry_due({"note": patches[0]["note"]}, datetime.now(timezone.utc)))


if __name__ == "__main__":
    unittest.main()
