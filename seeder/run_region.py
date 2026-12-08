#!/usr/bin/env python3
"""Regional adapter for the existing Radaa seeder.

Keeps seeder/seed.py as the single source of truth for scraping, filtering,
photo processing, R2 uploads, Supabase inserts, and run accounting. This adapter
scopes queue work to one region and uses the database's atomic claim RPC.
"""
import os
import re
import sys
from pathlib import Path

REGIONS = {
    "nairobi_west",
    "nairobi_north_east",
    "kiambu",
    "kajiado",
    "machakos",
}

if len(sys.argv) < 2 or sys.argv[1] not in REGIONS:
    raise SystemExit("Usage: python seeder/run_region.py <nairobi_west|nairobi_north_east|kiambu|kajiado|machakos> [--enable]")

REGION = sys.argv[1]
EXTRA_ARGS = sys.argv[2:]
WORKER = ":".join(filter(None, [os.getenv("GITHUB_RUN_ID", "local"), os.getenv("GITHUB_RUN_ATTEMPT", "1"), REGION]))

sys.path.insert(0, str(Path(__file__).resolve().parent))
import seed  # noqa: E402


def _norm(value):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]+", " ", (value or "").lower())).strip()


def region_for(row):
    county = _norm(row.get("county"))
    area = _norm(row.get("area"))
    if "kiambu" in county:
        return "kiambu"
    if "kajiado" in county:
        return "kajiado"
    if "machakos" in county:
        return "machakos"
    if "nairobi" in county:
        north_east = (
            "kahawa", "kasarani", "roysambu", "githurai", "mwiki",
            "zimmerman", "ruaraka", "eastleigh", "thika road",
        )
        if any(term in area for term in north_east):
            return "nairobi_north_east"
        return "nairobi_west"
    # The current anchor CSV is limited to the Greater Nairobi Metro counties.
    return "nairobi_west"


_original_sb = seed.sb


def regional_sb(method, path, json=None, prefer=None):
    method = method.upper()

    # Upsert region labels for both new and already-existing CSV anchors.
    if method == "POST" and path.startswith("seed_anchors?on_conflict=institution,area"):
        rows = json if isinstance(json, list) else [json]
        for row in rows:
            row["region"] = region_for(row)
        return _original_sb(
            method, path, json=rows,
            prefer="resolution=merge-duplicates,return=minimal",
        )

    if method == "GET" and path.startswith("seed_anchors?"):
        # Replace the old read-then-PATCH anchor selection with one atomic DB claim.
        if (
            "resolve_status=eq.resolved" in path
            and "seed_status=eq.pending" in path
            and "order=kind.asc,radius_m.desc,institution.asc" in path
            and "limit=1" in path
        ):
            return _original_sb(
                "POST", "rpc/seed_claim_anchor",
                json={"p_region": REGION, "p_worker": WORKER, "p_stale_minutes": 180},
            )

        # Scope resolution and clustering to this worker's region. Leave the global
        # pending-work check and global spot-count query unfiltered.
        scoped_prefixes = (
            "seed_anchors?resolve_status=eq.pending",
            "seed_anchors?resolve_status=eq.resolved&seed_status=in.(done,running)",
            "seed_anchors?resolve_status=eq.resolved&seed_status=eq.pending",
        )
        if any(path.startswith(prefix) for prefix in scoped_prefixes) and "region=eq." not in path:
            path += f"&region=eq.{REGION}"

    # Release a claim as soon as an anchor is completed, failed, or paused.
    if method == "PATCH" and path.startswith("seed_anchors?id=eq.") and isinstance(json, dict):
        if json.get("seed_status") in {"pending", "done", "failed"}:
            json = {**json, "claimed_by": None, "claimed_at": None}

    return _original_sb(method, path, json=json, prefer=prefer)


seed.sb = regional_sb
# The original main() keeps all existing seeding behavior. Only its region and
# optional --enable flag are supplied here.
sys.argv = ["seed.py", *EXTRA_ARGS]
raise SystemExit(seed.main())
