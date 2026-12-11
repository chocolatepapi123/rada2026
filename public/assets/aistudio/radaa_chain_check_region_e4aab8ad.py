#!/usr/bin/env python3
"""Region-scoped continuation check for independent regional workflows."""
import math
import os
import sys
from datetime import datetime, timedelta, timezone

import requests

REGIONS = {"nairobi_west", "nairobi_north_east", "kiambu", "kajiado", "machakos"}


def check_region(region, get_fn, env=None):
    env = env if env is not None else os.environ
    switch = get_fn("feature_switches?key=eq.seeder_enabled&select=enabled")
    enabled = len(switch) == 1 and switch[0].get("enabled") is True
    # Only resolved anchors are immediately scrapeable. Unresolved anchors are
    # retried by the next scheduled run after their stored cooldown expires.
    pending = get_fn(
        f"seed_anchors?region=eq.{region}&seed_status=eq.pending&resolve_status=eq.resolved&select=id&limit=1"
    )
    anchors = get_fn(f"seed_anchors?region=eq.{region}&select=spots_added&limit=1000")
    spots_used = sum(int(x.get("spots_added") or 0) for x in anchors)
    spot_cap = max(1, int(env.get("TOTAL_SPOT_CAP") or 5000) // 5)

    since = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    runs = get_fn(f"seed_runs?region=eq.{region}&started_at=gte.{since}&select=searches,photos_downloaded")
    legacy = get_fn(f"seed_runs?region=eq.legacy&started_at=gte.{since}&select=searches,photos_downloaded")
    places = sum(int(x.get("searches") or 0) for x in runs) + math.ceil(
        sum(int(x.get("searches") or 0) for x in legacy) / 5
    )
    photos = sum(int(x.get("photos_downloaded") or 0) for x in runs) + math.ceil(
        sum(int(x.get("photos_downloaded") or 0) for x in legacy) / 5
    )
    place_cap = max(1, int(env.get("DAILY_PLACE_CAP") or 4000) // 5)
    photo_cap = max(1, int(env.get("DAILY_PHOTO_CAP") or 3000) // 5)
    chain = (
        enabled
        and bool(pending)
        and spots_used < spot_cap
        and places + min(200, place_cap) <= place_cap
        and photos + min(2, photo_cap) <= photo_cap
    )
    return {
        "region": region,
        "chain": chain,
        "enabled": enabled,
        "pending": bool(pending),
        "spots": spots_used,
        "spot_cap": spot_cap,
        "places": places,
        "place_cap": place_cap,
        "photos": photos,
        "photo_cap": photo_cap,
    }


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in REGIONS:
        raise SystemExit("Pass one valid region")
    region = sys.argv[1]
    base = (os.getenv("SUPABASE_URL") or "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""
    if not base or not key:
        raise SystemExit("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY")
    h = {"apikey": key, "Authorization": f"Bearer {key}"}

    def get(path):
        r = requests.get(f"{base}/rest/v1/{path}", headers=h, timeout=45)
        r.raise_for_status()
        return r.json()

    res = check_region(region, get)
    out = os.getenv("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"chain={'true' if res['chain'] else 'false'}\n")
    print(
        f"region={region}; chain={str(res['chain']).lower()}; enabled={res['enabled']}; "
        f"pending={res['pending']}; spots={res['spots']}/{res['spot_cap']}; "
        f"places={res['places']}/{res['place_cap']}; photos={res['photos']}/{res['photo_cap']}"
    )


if __name__ == "__main__":
    main()
