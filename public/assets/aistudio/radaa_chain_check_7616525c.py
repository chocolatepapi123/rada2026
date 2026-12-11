#!/usr/bin/env python3
"""One workflow-level continuation check after all five regional jobs finish."""
import os
from datetime import datetime, timedelta, timezone

import requests

base = (os.getenv("SUPABASE_URL") or "").rstrip("/")
key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""
if not base or not key:
    raise SystemExit("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY")

headers = {"apikey": key, "Authorization": f"Bearer {key}"}


def get(path):
    response = requests.get(f"{base}/rest/v1/{path}", headers=headers, timeout=45)
    response.raise_for_status()
    return response.json()


switch = get("feature_switches?key=eq.seeder_enabled&select=enabled")
enabled = len(switch) == 1 and switch[0].get("enabled") is True
# Unresolved anchors wait for their retry cooldown and the next scheduled run.
pending = get("seed_anchors?seed_status=eq.pending&resolve_status=eq.resolved&select=id&limit=1")
since = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
runs = get(f"seed_runs?started_at=gte.{since}&select=searches,photos_downloaded")
places_used = sum(int(row.get("searches") or 0) for row in runs)
photos_used = sum(int(row.get("photos_downloaded") or 0) for row in runs)
place_cap = int(os.getenv("DAILY_PLACE_CAP") or 4000)
photo_cap = int(os.getenv("DAILY_PHOTO_CAP") or 3000)
chain = (
    enabled and bool(pending)
    and places_used + min(200, place_cap) <= place_cap
    and photos_used + min(2, photo_cap) <= photo_cap
)

output = os.getenv("GITHUB_OUTPUT")
if output:
    with open(output, "a", encoding="utf-8") as handle:
        handle.write(f"chain={'true' if chain else 'false'}\n")
print(f"chain={'true' if chain else 'false'}; enabled={enabled}; pending={bool(pending)}; places={places_used}/{place_cap}; photos={photos_used}/{photo_cap}")
