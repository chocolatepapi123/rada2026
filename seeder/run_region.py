#!/usr/bin/env python3
"""Run the existing Radaa seeder for one region with isolated shared quotas."""
import os, re, sys, math
from pathlib import Path

REGIONS = {"nairobi_west", "nairobi_north_east", "kiambu", "kajiado", "machakos"}
if len(sys.argv) < 2 or sys.argv[1] not in REGIONS:
    raise SystemExit("Usage: python seeder/run_region.py <region> [--enable]")
REGION = sys.argv[1]
ARGS = sys.argv[2:]

# Partition the configured global ceilings evenly. This is conservative and
# prevents five independent workers from each spending the entire global cap.
def _int_env(name, default):
    try: return max(1, int(os.getenv(name, str(default))))
    except (TypeError, ValueError): return default
os.environ["TOTAL_SPOT_CAP"] = str(max(1, _int_env("TOTAL_SPOT_CAP", 5000) // 5))
os.environ["DAILY_PLACE_CAP"] = str(max(1, _int_env("DAILY_PLACE_CAP", 4000) // 5))
os.environ["DAILY_PHOTO_CAP"] = str(max(1, _int_env("DAILY_PHOTO_CAP", 3000) // 5))

WORKER = ":".join(filter(None, [os.getenv("GITHUB_RUN_ID", "local"), os.getenv("GITHUB_RUN_ATTEMPT", "1"), REGION]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import seed  # noqa: E402

_original_sb = seed.sb

def regional_sb(method, path, json=None, prefer=None):
    method = method.upper()
    if method == "POST" and path.startswith("seed_anchors?on_conflict=institution,area"):
        rows = json if isinstance(json, list) else [json]
        for row in rows:
            row["region"] = REGION
        return _original_sb(method, path, json=rows, prefer="resolution=merge-duplicates,return=minimal")
    if method == "POST" and path == "seed_runs":
        rows = json if isinstance(json, list) else [json or {}]
        for row in rows: row["region"] = REGION
        return _original_sb(method, path, json=rows, prefer=prefer)
    if method == "GET" and path.startswith("seed_runs?"):
        # Preserve quota accounting for pre-region history. Legacy usage is
        # apportioned evenly so the five workers still respect the old global cap.
        regional_path = path + ("&" if "?" in path else "?") + f"region=eq.{REGION}"
        legacy_path = path + ("&" if "?" in path else "?") + "region=eq.legacy"
        regional_rows = _original_sb("GET", regional_path)
        legacy_rows = _original_sb("GET", legacy_path)
        legacy_places = sum(int(r.get("searches") or 0) for r in legacy_rows)
        legacy_photos = sum(int(r.get("photos_downloaded") or 0) for r in legacy_rows)
        if legacy_places or legacy_photos:
            regional_rows.append({"searches": math.ceil(legacy_places / 5),
                                  "photos_downloaded": math.ceil(legacy_photos / 5)})
        return regional_rows
    if method == "GET" and path.startswith("seed_anchors?"):
        # Atomic claim replaces the old GET-then-PATCH selection.
        if ("resolve_status=eq.resolved" in path and "seed_status=eq.pending" in path
                and "order=kind.asc,radius_m.desc,institution.asc" in path and "limit=1" in path):
            return _original_sb("POST", "rpc/seed_claim_anchor",
                json={"p_region": REGION, "p_worker": WORKER, "p_stale_minutes": 180})
        scoped = (
            "resolve_status=eq.pending",
            "resolve_status=eq.resolved&seed_status=in.(done,running)",
            "resolve_status=eq.resolved&seed_status=eq.pending",
            "seed_status=eq.pending&resolve_status=in.(pending,resolved)",
            "select=spots_added&limit=1000",
        )
        if any(part in path for part in scoped) and "region=eq." not in path:
            path += f"&region=eq.{REGION}"
    if method == "PATCH" and path.startswith("seed_anchors?") and "region=eq." not in path:
        # Stale-running recovery and all anchor state changes stay within this region.
        if "seed_status=eq.running" in path and "updated_at=lt." in path:
            path += f"&region=eq.{REGION}"
    if method == "PATCH" and path.startswith("seed_anchors?id=eq.") and isinstance(json, dict):
        if json.get("seed_status") in {"pending", "done", "failed"}:
            json = {**json, "claimed_by": None, "claimed_at": None}
    return _original_sb(method, path, json=json, prefer=prefer)

seed.sb = regional_sb

# A region exhausting its own queue must never turn off the shared global switch.
# The dedicated STOP workflow calls seed.py --stop directly and remains authoritative.
_original_set_switch = seed.set_switch
def regional_set_switch(value):
    if value:
        return _original_set_switch(True)
    print(f"[{REGION}] local queue/cap ended; leaving shared seeder switch unchanged", flush=True)
seed.set_switch = regional_set_switch

def regional_pending_work():
    rows = seed.sb("GET", "seed_anchors?seed_status=eq.pending&resolve_status=in.(pending,resolved)&select=id&limit=1&region=eq." + REGION)
    return bool(rows)
seed.pending_work = regional_pending_work

# Region-specific stale recovery; the adapter scopes the REST update.
def regional_reset_stale():
    from datetime import datetime, timedelta, timezone
    cutoff = seed.ts_url(datetime.now(timezone.utc) - timedelta(hours=2))
    seed.sb("PATCH", f"seed_anchors?seed_status=eq.running&updated_at=lt.{cutoff}",
            json={"seed_status":"pending", "updated_at":seed.now_iso()}, prefer="return=minimal")
seed.reset_stale = regional_reset_stale

sys.argv = ["seed.py", *ARGS]
raise SystemExit(seed.main())
