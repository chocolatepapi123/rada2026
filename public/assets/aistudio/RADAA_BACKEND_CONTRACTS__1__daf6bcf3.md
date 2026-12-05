# RADAA Backend Contracts: Trending, Spot Hangouts, Your Next Move

Status: backend deployed and tested on Supabase project `pvgfazctvxwlapalugdr`.
Frontend: NOT yet updated. Everything below is called via `supabase.rpc(name, args)`.
Timezone for all "days": **Africa/Nairobi**. Spot IDs are UUIDs; RPCs that take `p_spot` also accept the legacy form `unclaimed-<uuid>`.

Errors arrive as Postgres errors (`error.message`, `error.code`). Codes used: `28000` sign-in required, `42501` not allowed, `22023` invalid input, `P0002` not found, `54000` rate/limit hit.

---

## 1. Trending on RADAA

Rules: one unique view per signed-in user, spot and Nairobi day. Rankings are computed after midnight Nairobi (cron 00:05, retry 00:35) and shown the following day. Top 10 only. Guests are NOT counted.

### `record_spot_view(p_spot text) -> boolean`
- Auth: signed-in only (guests get `false`, no error).
- Call once when a spot detail page opens. Safe to call on every open or refresh: repeats return `false`.
- `true` = new unique view counted today, `false` = ignored (repeat, guest, inactive spot, suspended user, or rate limit: 40 per 10 min, 300 per day).
- Fire and forget; never block UI on it.

### `get_trending_spots() -> jsonb`  (anon + authenticated)
```json
{
  "ranking_day": "2026-12-04",
  "published_for": "2026-12-05",
  "is_current": true,
  "spots": [
    { "rank": 1, "spot_id": "uuid", "name": "...", "category": "...", "neighborhood": "...",
      "address": "...", "thumbnail": "https://...", "rating": 4.8, "reviews_count": 1580, "views": 12 }
  ]
}
```
- Before any ranking exists: `ranking_day: null`, `spots: []` (hide the section).
- `is_current: false` means yesterday had no run and an older ranking is shown; the UI may show it or hide it.
- `views` = unique viewers that day.

### Admin (authenticated admin account only)
- `admin_trending_runs(p_days int) -> jsonb[]` of `{ranking_day, publish_date, spots_ranked, total_unique_views, computed_at}`.
- `admin_rerun_trending(p_day date) -> {day, status, spots_ranked, total_unique_views}`. Refuses today, and refuses if raw data was pruned (35 days).

---

## 2. Spot Hangouts (reuses `outings`)

A spot hangout is an `outings` row whose `spot_id = 'unclaimed-<uuid>'`. The existing outing join, approval, chat, notification and waitlist flows apply unchanged: joining creates a `pending` attendee, and the host approves with the existing outing approval UI.

Do not confuse with the separate existing `hangouts` table (photo posts).

### Card shape (returned by most RPCs below)
```json
{
  "id": "out-1793957857320",
  "spot_id": "uuid",
  "spot": { "id": "uuid", "name": "...", "address": "...", "category": "...", "image": "https://..." },
  "host": { "id": "uuid", "handle": "@user", "name": "@user", "avatar": "https://...", "verified": false },
  "description": "...", "date": "2026-12-10", "time": "19:00",
  "starts_at": "2026-12-10T16:00:00+00:00",
  "max_attendees": 6, "participant_count": 1, "spots_left": 5, "is_full": false,
  "access_type": "open", "tags": ["All Plans","Group Hangouts"], "created_at": "...",
  "viewer": { "is_host": false, "status": null }
}
```
`participant_count` includes the host. `viewer.status`: `null | pending | approved | joined | ...` (existing attendee statuses).

### `get_spot_hangouts(p_spot text, p_limit int=10, p_cursor_ts timestamptz=null, p_cursor_id text=null, p_include_past bool=false) -> jsonb`  (anon + authenticated)
```json
{ "spot_id": "uuid", "total": 3, "items": [ /* cards, newest first */ ],
  "has_more": true, "next_cursor": { "created_at": "...", "id": "out-..." } }
```
- Limit max 30. For the next page pass `next_cursor.created_at` as `p_cursor_ts` and `next_cursor.id` as `p_cursor_id` (both or neither).
- Hides past hangouts by default, suspended hosts and blocked users. Inactive spot returns empty.

### `get_spot_hangout(p_outing text) -> jsonb`  details (anon + authenticated)
```json
{
  "hangout": { /* card, same shape as above */ },
  "spot_images": ["https://...", "..."],            // up to 6, thumbnail first
  "participants": [ { "user_id": "uuid", "handle": "@user", "avatar": "https://...", "is_host": true, "joined_at": "..." } ],
  "pending_requests": [ { "attendee_id": "att-...", "user_id": "uuid", "handle": "@user", "avatar": "...",
                          "status": "pending", "requested_at": "..." } ]   // host only; null for everyone else
}
```
- Host is always the first participant. Only `joined` / `approved` attendees are listed.
- `pending_requests` includes `pending` and `awaiting_payment`. Approving or declining a request uses the app's EXISTING outing approval flow; no new RPC was added for it.
- Hidden (404-style `P0002`) if the hangout is inactive, the host is suspended, or the viewer is blocked, unless the viewer is the host or already an attendee.

### `create_spot_hangout(p_spot, p_date, p_time, p_description, p_max_attendees=6, p_access_type='open', p_tags=null) -> card`
- `p_date` `YYYY-MM-DD`, `p_time` `HH:MM` (Nairobi), must be in the future and within 1 year.
- Description 3-500 chars. Max attendees 2-50. Up to 5 tags, each 1-30 chars (default `["All Plans","Group Hangouts"]`).
- Limits: 10 upcoming hangouts per host, 3 per spot per host (`54000`).

### `update_spot_hangout(p_outing, p_date, p_time, p_description, p_max_attendees, p_tags) -> card`  (host or admin)

### `delete_spot_hangout(p_outing) -> void`  (host only; error "Only the host can delete this hangout")

### `join_spot_hangout(p_outing) -> jsonb`
| result | meaning |
|---|---|
| `requested` | pending host approval (`my_status: "pending"`) |
| `already` | existing attendee row (`my_status`) |
| `full` | `can_waitlist: true`, then call existing `join_outing_waitlist(p_outing)` |

Errors: host cannot join own hangout, hangout already happened, blocked or suspended, 20 joins per hour.

### `leave_spot_hangout(p_outing) -> boolean`
`true` if left, `false` if there was nothing to leave. Waitlist: existing `join_outing_waitlist` / `leave_outing_waitlist`.

---

## 3. Your Next Move (admin CMS)

Each Nairobi day shows exactly 5 collections. Admin plans a Monday-start week (`week_start` must be a Monday, else `22023`). Fallback order for a day: published schedule for that week, then the same weekday from the most recent published week (up to 8 back), then built-in defaults. So the page never goes empty.

### Public: `get_your_next_move() -> jsonb`  (anon + authenticated)
```json
{
  "date": "2026-12-05", "weekday": 6, "week_start": "2026-11-30",
  "source": "schedule | previous_week | default",
  "is_fallback": true, "content_week": "2026-12-07",
  "collections": [
    { "id": "uuid|null", "position": 1, "title": "...", "description": "...",
      "categories": ["Date Spots"], "image": "https://...",
      "spots": [ { "id":"uuid","name":"...","rating":4.8,"source":"manual|category",
                   "address":"...","category":"...","thumbnail":"https://...",
                   "neighborhood":"...","reviews_count":42 } ] }
  ]
}
```
- `weekday` is ISO 1=Mon..7=Sun. `id` is `null` for default collections.
- `image` = cover image if set, else the first spot's thumbnail.
- Manual spots appear first, then category auto-fill if `auto_fill` is on, up to `max_spots`. Inactive spots are skipped.

### Admin RPCs (authenticated admin only, else `42501`)
- `admin_ynm_overview() -> {today, current_week_start, weeks:[{week_start,status,collections,published_at}]}`
- `admin_ynm_get_week(p_week date) -> {days:[{dow, collections:[{id,dow,position,title,description,categories,cover_image,is_active,auto_fill,max_spots,image,spots[],manual_spots:[{id,name,active,category,thumbnail}]}]}]}`
- `admin_ynm_upsert_collection(p_id uuid|null, p_week date, p_dow 1-7, p_position 1-5, p_title, p_description, p_categories text[], p_cover_image text|null, p_is_active bool, p_auto_fill bool, p_max_spots int, p_spot_ids uuid[]) -> uuid`
  - Pass `p_id` null to create (or replace the slot by week/dow/position). Max 24 manual spots, order preserved.
- `admin_ynm_delete_collection(p_id uuid) -> void`
- `admin_ynm_reorder_day(p_week, p_dow, p_ids uuid[]) -> void`
- `admin_ynm_copy_week(p_from date, p_to date, p_overwrite bool) -> jsonb`  (copies as draft)
- `admin_ynm_preview(p_date date) -> same shape as get_your_next_move` (includes drafts)
- `admin_ynm_publish_week(p_week) -> {week_start,status:"published",warnings[]}`
  - Fails (`22023`, message lists problems) unless all 7 days have exactly 5 collections and each active collection resolves to at least one active spot.
- `admin_ynm_unpublish_week(p_week) -> void`
- `admin_ynm_search_spots(p_q text, p_category text|null, p_limit int) -> [{id,name,rating,category,thumbnail,neighborhood}]`
- `admin_ynm_categories() -> [{category, spots}]`

Admin identity is decided by the existing `is_rada_admin()` function (not by the frontend).

---

## Frontend checklist
1. Spot detail: call `record_spot_view(spotId)` on open; add a Hangouts section using `get_spot_hangouts`, with create and join buttons.
2. Home: Trending section from `get_trending_spots`, hidden when `spots` is empty. Your Next Move from `get_your_next_move`.
3. Admin screen: week picker (`admin_ynm_overview`), editor (`admin_ynm_get_week` + `upsert`), spot picker (`search_spots`), preview and publish buttons.
4. Never call table endpoints for these features; the new tables have no client policies by design.
