# Tripadvisor Terra Discover: implementation spec (Phase 13)

Owner split: Claude = Supabase + Cloudflare (done below). Google AI Studio = GitHub/frontend code. ChatGPT = review.

## 0. Status

| Item | State |
|---|---|
| Migration `20261218073536 ta_terra_discovery_budget` | APPLIED |
| Edge Functions `ta-discover` v1, `ta-review-fetch` v1 (verify_jwt = true) | DEPLOYED by Claude; source in this zip |
| `feature_switches.tripadvisor_discovery` | OFF. Do NOT enable. Claude enables it later, on instruction |
| New Supabase changes needed | NONE |
| Frontend (admin UI) | TO BUILD (section 3) |

Hard rules (do not break):
- Tripadvisor key exists only as Edge secret `TRIPADVISOR_API_KEY`. Never in frontend, env files, logs or responses.
- ID-only storage. Tripadvisor caching policy forbids storing content except the Location ID. Never write Tripadvisor name/address/photos/ratings into any table, localStorage, analytics_events, client_errors or logs.
- Never write to `unclaimedspots` or `spot_details`. "Approve" only changes the queue row status.
- No schedules, no loops, no auto-discovery. Every call is one admin click.
- Do not create a second budget system. Use `ta_plan`, `ta_search_log`, `ta_discovery_queue`, `ta_area_config`, `ta_usage_summary`.

## 1. Already-applied database objects (read-only for you)

| Object | Use |
|---|---|
| `ta_usage_summary` (view, admin RLS) | columns: expires_at, is_expired, total_budget, used, remaining, reserved_free, free_allowance, free_left_incl_reserve, entities_in_flight, used_today, days_remaining, daily_allowed_today, daily_remaining_today, switch_enabled, cooldown_until |
| `ta_discovery_queue` (admin select + update of status, reviewed_by, reviewed_at, review_note) | columns: id, ta_location_id, search_term, area, status (pending/approved/rejected/duplicate), matched_spot_id, log_id, found_at, reviewed_by, reviewed_at, review_note |
| `ta_search_log` (admin select) | columns: id, kind, term, area, ta_location_id, status, entities_returned, http_status, skipped_reason, note, created_at |
| `ta_area_config` (admin select) | areas nairobi, kiambu (approximate boxes) |
| `ta_reserve`, `ta_settle`, `ta_enforce_expiry` | service role only. The frontend must NEVER call them |

## 2. Edge Function contracts

Both: `POST`, header `Authorization: Bearer <user session JWT>`, `Content-Type: application/json`. Call via `supabase.functions.invoke(name, { body })` so the session token is attached. Every response is JSON with `ok`. Non-2xx responses still carry a JSON body with `reason`. Responses are `Cache-Control: no-store`. CORS allows `https://radaa.app` and `https://www.radaa.app` plus `ALLOWED_ORIGINS`.

### 2.1 `ta-discover`

Request: `{ "term": "Carnivore Restaurant", "area": "nairobi" }` (term 2 to 100 chars; area `nairobi` or `kiambu`).

Order of checks: admin auth, validation, switch, existing-spot check (no API call), `ta_reserve`, ONE request `GET /locations/search?query&geo_name&country_code=KE&size=1&page=1`, `ta_settle`, coordinate/area check, dedupe, queue insert. Never retries.

Success (HTTP 200) `status` values:

| status | meaning | entities_used |
|---|---|---|
| `queued` | new pending entry. Has `queue_id`, `ta_location_id`, `remaining_after` | 1 |
| `duplicate_existing_spot` | queued as status `duplicate`, has `matched_spot_id` | 1 |
| `skipped_existing_spot` | term matched an existing Radaa spot, NO Tripadvisor call. Has `matched_spot_id` | 0 |
| `no_result` | nothing found | 0 |
| `out_of_area` | result outside configured box, not queued | 1 |
| `rejected_no_coordinates` | result had no coordinates, not queued | 1 |
| `already_queued` | ID already in queue | 1 |

Example: `{"ok":true,"status":"queued","queue_id":"...","ta_location_id":809397,"matched_spot_id":null,"entities_used":1,"remaining_after":696}`

Failures (`ok:false`, `reason`, HTTP):

| reason | HTTP | UI message |
|---|---|---|
| unauthenticated | 401 | Please sign in again |
| forbidden | 403 | Admin only |
| bad_json / bad_term / bad_area | 400 | Check the search term and area |
| disabled | 409 | Discovery is switched off |
| expired | 409 | Plan expired. Discovery is permanently off |
| duplicate_term | 409 | This term was already searched in this area |
| budget_exhausted | 409 | Planned budget used up |
| daily_limit | 429 | Today's allowance used (`used_today` / `allowed_today`). Try tomorrow |
| cooldown | 429 | Cooling down after a rate limit. Show `retry_after` (timestamp) |
| too_fast | 429 | Wait ~1.1 s (`retry_after_ms`) |
| rate_limited | 429 | Tripadvisor rate limit. 5 minute cooldown started. Do not retry |
| upstream_error / upstream_unreachable / upstream_bad_response | 502 | Tripadvisor problem. Not retried. Show `entities_used` |
| config_error / reserve_failed / queue_insert_failed / internal_error | 500 | Server error |

### 2.2 `ta-review-fetch`

Request: `{ "ta_location_id": 809397 }`. Must be a `pending` queue entry. Each call costs 1 entity.

Success: `{ "ok":true, "ta_location_id":..., "queue_id":"...", "details":{ <live Tripadvisor location object> }, "possible_duplicates":[{"id":"uuid","name":"...","distance_m":120}], "attribution":{"source":"Tripadvisor","link":"https://..."}, "entities_used":1, "remaining_after":695 }`

Extra failure reasons: `not_in_queue` (404), `not_pending` (409, has `queue_status`), `not_found_upstream` (404, not billed), `bad_location` (400). Others as in 2.1.

`details` fields to render (all optional, null-safe): `names[]` (primary), `descriptions[]`, `addresses[0].formatted`, `coordinates`, `phone_numbers[]`, `urls.tripadvisor.main`, `urls.official`, `traveler_ratings.overall.{rating,count}`, `price_level`, `opening_hours`, `photos`.

## 3. Frontend (React/Vite/Tailwind, existing admin design)

Create:
1. `src/lib/tripadvisorAdmin.ts`
   - `discover(term, area)` and `reviewFetch(taLocationId)`: wrap `supabase.functions.invoke`. On non-2xx, read the JSON body from `error.context` (a Response) and return `{ ok:false, reason, ...fields }`. Never throw raw errors into UI or loggers.
   - `loadUsage()`: `from('ta_usage_summary').select('*').maybeSingle()`.
   - `loadQueue(status?)`: `from('ta_discovery_queue').select('id,ta_location_id,search_term,area,status,matched_spot_id,found_at,reviewed_at,review_note').order('found_at',{ascending:false})`.
   - `loadRecentLog(limit=20)`: `from('ta_search_log').select('id,kind,term,area,ta_location_id,status,entities_returned,http_status,note,created_at').order('created_at',{ascending:false}).limit(limit)`.
   - `decideQueue(id, decision, note?)`: `update({ status: decision, reviewed_by: <auth uid>, reviewed_at: new Date().toISOString(), review_note: note ?? null }).eq('id', id).eq('status','pending')` where decision is `'approved' | 'rejected'`. These are the only columns admins may update.
2. `src/components/admin/TripadvisorDiscovery.tsx` (single component, internal sub-components):
   - **Status bar**: switch On/Off badge, plan expiry (UTC, with local time), days remaining, cooldown countdown if `cooldown_until` is in the future, expired banner if `is_expired`.
   - **Usage cards**: used / total_budget, remaining, reserved_free (label "Protected reserve, never spent"), used_today / daily_allowed_today, days_remaining, entities_in_flight if > 0. Refresh after every action.
   - **Search form**: term input (2 to 100), area select (Nairobi / Kiambu), Search button. Disabled while a request is running and for 1.2 s afterwards; one request at a time; no auto-retry on any error. Disabled with explanation if switch is off or expired.
   - **Result toast/banner** for every `status` / `reason` using the tables above, always showing `entities_used`.
   - **Pending list**: rows from queue where status = pending (ID, term, area, found date) with a "Fetch details" button. Tabs or filter for approved / rejected / duplicate (read-only).
   - **Review drawer/modal**: opens after `reviewFetch`; shows details, a "Possible duplicates" list, and the Tripadvisor attribution with a link to `urls.tripadvisor.main` (opens in new tab, `rel="noopener noreferrer"`). Buttons: Approve, Reject (optional note). Copy under Approve: "Approval keeps the ID only. It does not create or change a Spot." On close, discard `details` from component state. Do not persist it anywhere.
   - **Recent activity**: last 20 log rows (kind, term/ID, status, entities, time).
3. Modify (minimal): the existing admin shell / tab registry file, to add a "Tripadvisor" tab that renders `TripadvisorDiscovery`, behind the SAME admin guard the other admin tabs use. No other feature changes.

Frontend must NOT: call `terra.tripadvisor.com`, read/ship any Tripadvisor key, call `ta_reserve`/`ta_settle`, send `details` to analytics/error logging, or add timers/polling that trigger function calls. A manual "Refresh usage" button is fine.

## 4. Environment and deployment

- Edge secrets (Supabase): `TRIPADVISOR_API_KEY` already set. `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are injected automatically. Optional `ALLOWED_ORIGINS` (comma list) is needed ONLY if the admin UI is used from a preview domain (Cloudflare Pages / Netlify). Add that domain there, otherwise the browser blocks the call.
- Frontend env: none new (existing Supabase URL and anon key).
- Functions are already live on project `pvgfazctvxwlapalugdr`. Commit `supabase/functions/ta-discover/index.ts` and `supabase/functions/ta-review-fetch/index.ts` unchanged so the repo matches. If a deploy workflow exists, keep `verify_jwt = true` (never `--no-verify-jwt`). Any function change must be re-deployed by Claude, not by AI Studio.
- Cleanup note: `tripadvisor-probe` is a 410 stub and can be deleted in the dashboard.

## 5. Security requirements

- Gateway verifies the JWT; function also calls `auth.getUser(token)` and `is_rada_admin()` (single admin account). Non-admin gets 403.
- Budget is enforced in Postgres (`ta_reserve` row lock). The UI is never trusted to enforce limits.
- Admin-only RLS on all `ta_*` tables and the view. Non-admins see nothing.
- Error bodies never include upstream bodies, the key, or stack traces.
- Review details are returned only to the admin who requested them and are `no-store`.

## 6. Test checklist (all pass with discovery DISABLED)

1. Unauthenticated POST to either function returns 401 (already verified by Claude).
2. Signed in as admin, search "Test term" / nairobi: UI shows "Discovery is switched off" (409 `disabled`). `ta_usage_summary.used` stays 3 and `ta_search_log` stays at 0 rows.
3. Same for "Fetch details" on any ID: 409 `disabled`; nothing logged.
4. Area `mombasa` (call function directly with the admin token): 400 `bad_area`. Term of 1 character: 400 `bad_term`.
5. Signed in as a non-admin user: functions return 403; the admin tab is hidden; `ta_usage_summary` returns no rows.
6. Usage cards show used 3, remaining 697, reserved 300, today 0, days remaining as per view, expiry 2026-12-31 12:00 UTC, switch Off.
7. Empty queue shows an empty state with no Approve/Reject buttons.
8. Search and Fetch buttons are disabled while the switch is off.
9. Browser Network tab: no request to `terra.tripadvisor.com`; production bundle contains no `TRIPADVISOR` string or `X-API-Key`.
10. No new console errors; no Tripadvisor strings in `client_errors` or `analytics_events`.

Phase 2 (only after Claude turns the switch on, on instruction): one search for a known venue, one fetch, one approve. Expect 2 entities used and the guard messages (`too_fast`, `duplicate_term`) to display correctly.

## 7. Behaviour notes

- Budget: 700 planned (3 used, 697 left), 300 reserved. One discovery + one review of the same venue = 2 entities, so about 348 venues in total. The daily share is dynamic with rollover.
- Hard stop: `2026-12-31 12:00 UTC`. After it every call returns `expired`; a cron job also turns the switch off.
- Stale reservation after a crash keeps counting as used (safe side). Tell Claude if `entities_in_flight` stays above 0.
- Publishing a venue into Spots from Tripadvisor data is NOT part of this build. It needs written permission from Tripadvisor.
