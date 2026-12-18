// deno-lint-ignore-file no-explicit-any
// ta-discover: admin-triggered Tripadvisor Terra search, ONE result per term.
// Stores ONLY the Tripadvisor Location ID + internal metadata (caching policy).
// Never publishes, never writes unclaimedspots/spot_details.
import { createClient } from "jsr:@supabase/supabase-js@2";

const TA_BASE = "https://terra.tripadvisor.com/api";
const SWITCH_KEY = "tripadvisor_discovery";
const AREAS = ["nairobi", "kiambu"];
const TIMEOUT_MS = 10_000;
const COOLDOWN_MINUTES = 5;

const REASON_STATUS: Record<string, number> = {
  disabled: 409,
  expired: 409,
  duplicate_term: 409,
  budget_exhausted: 409,
  cooldown: 429,
  too_fast: 429,
  daily_limit: 429,
  bad_kind: 400,
  bad_term: 400,
  bad_area: 400,
  bad_location: 400,
};

function corsHeaders(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://radaa.app,https://www.radaa.app")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("Origin") ?? "";
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

const norm = (s: string) =>
  String(s ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/^the /, "");
const tokenCount = (s: string) => (s ? s.split(" ").length : 0);

function nameMatch(a: string, b: string, loose: boolean): boolean {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const ok = loose ? short.length >= 4 : tokenCount(short) >= 2;
  return ok && (" " + long + " ").includes(" " + short + " ");
}

function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function fetchSpots(svc: any, cfg: any): Promise<any[]> {
  const out: any[] = [];
  const page = 1000;
  for (let from = 0; from < 10000; from += page) {
    const { data, error } = await svc
      .from("unclaimedspots")
      .select("id,name,latitude,longitude,source,source_id")
      .gte("latitude", cfg.sw_lat).lte("latitude", cfg.ne_lat)
      .gte("longitude", cfg.sw_lon).lte("longitude", cfg.ne_lon)
      .order("id").range(from, from + page - 1);
    if (error) throw new Error("spots_query_failed");
    out.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return out;
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  if (req.method !== "POST") return reply(405, { ok: false, reason: "method_not_allowed" });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const apiKey = Deno.env.get("TRIPADVISOR_API_KEY");
    if (!url || !anon || !service || !apiKey) return reply(500, { ok: false, reason: "config_error" });

    // ---- 1. admin auth (user JWT, is_rada_admin uses auth.uid()) ----
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return reply(401, { ok: false, reason: "unauthenticated" });
    const token = authHeader.slice(7);
    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: u, error: uErr } = await userClient.auth.getUser(token);
    if (uErr || !u?.user) return reply(401, { ok: false, reason: "unauthenticated" });
    const { data: isAdmin, error: aErr } = await userClient.rpc("is_rada_admin");
    if (aErr || isAdmin !== true) return reply(403, { ok: false, reason: "forbidden" });
    const userId = u.user.id;

    // ---- 2. input validation ----
    let body: any;
    try { body = await req.json(); } catch { return reply(400, { ok: false, reason: "bad_json" }); }
    const term = String(body?.term ?? "").replace(/\s+/g, " ").trim();
    const area = String(body?.area ?? "").trim().toLowerCase();
    if (term.length < 2 || term.length > 100 || /[\u0000-\u001f]/.test(term)) {
      return reply(400, { ok: false, reason: "bad_term" });
    }
    if (!AREAS.includes(area)) return reply(400, { ok: false, reason: "bad_area" });

    const svc = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

    // ---- 3. kill switch ----
    const { data: sw } = await svc.from("feature_switches").select("enabled").eq("key", SWITCH_KEY).maybeSingle();
    if (sw?.enabled !== true) return reply(409, { ok: false, reason: "disabled" });

    // ---- 4. area config + existing Radaa spots (BEFORE any Tripadvisor call) ----
    const { data: cfg } = await svc.from("ta_area_config").select("*").eq("area", area).maybeSingle();
    if (!cfg) return reply(500, { ok: false, reason: "config_error" });
    const spots = await fetchSpots(svc, cfg);

    const termHit = spots.find((s) => s.name && nameMatch(s.name, term, false));
    if (termHit) {
      await svc.from("ta_search_log").insert({
        kind: "discover", term, area, status: "skipped", skipped_reason: "existing_spot",
        existing_match_spot_id: termHit.id, requested_by: userId, finished_at: new Date().toISOString(),
      });
      return reply(200, { ok: true, status: "skipped_existing_spot", matched_spot_id: termHit.id, entities_used: 0 });
    }

    // ---- 5. budget guard: reserve BEFORE the API call ----
    const { data: rsv, error: rErr } = await svc.rpc("ta_reserve", {
      p_kind: "discover", p_term: term, p_area: area, p_location_id: null, p_user: userId,
    });
    if (rErr || !rsv) return reply(500, { ok: false, reason: "reserve_failed" });
    if (rsv.ok !== true) {
      const { ok: _ok, ...rest } = rsv;
      const extra = rsv.reason === "too_fast" ? { retry_after_ms: 1100 } : {};
      return reply(REASON_STATUS[rsv.reason] ?? 500, { ok: false, ...rest, ...extra });
    }
    const logId: number = rsv.log_id;
    const settle = async (httpStatus: number, entities: number, note: string | null) => {
      for (let i = 0; i < 2; i++) {
        const { error } = await svc.rpc("ta_settle", {
          p_log_id: logId, p_http_status: httpStatus, p_entities_returned: entities, p_note: note,
        });
        if (!error) return;
      }
      console.error("ta_settle failed; reservation stays counted", logId);
    };

    // ---- 6. ONE Tripadvisor request, size=1, never retried ----
    const q = new URL(TA_BASE + "/locations/search");
    q.searchParams.set("query", term);
    q.searchParams.set("geo_name", cfg.geo_name);
    q.searchParams.set("country_code", "KE");
    q.searchParams.set("size", "1");
    q.searchParams.set("page", "1");

    let status = 0, json: any = null, netErr = false, parseErr = false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(q, { headers: { "X-API-Key": apiKey, Accept: "application/json" }, signal: ctl.signal });
      status = r.status;
      if (r.ok) { try { json = await r.json(); } catch { parseErr = true; } }
      else { await r.body?.cancel(); }
    } catch { netErr = true; } finally { clearTimeout(timer); }

    if (netErr) {
      await settle(599, 0, "network_error");
      return reply(502, { ok: false, reason: "upstream_unreachable", entities_used: 0 });
    }
    if (status < 200 || status > 299) {
      await settle(status, 0, "upstream_" + status);
      if (status === 429) {
        return reply(429, { ok: false, reason: "rate_limited", cooldown_minutes: COOLDOWN_MINUTES, entities_used: 0 });
      }
      return reply(502, { ok: false, reason: "upstream_error", upstream_status: status, entities_used: 0 });
    }
    if (parseErr) {
      await settle(200, 1, "unparsable_response"); // conservative
      return reply(502, { ok: false, reason: "upstream_bad_response", entities_used: 1 });
    }

    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    const entities = items.length;
    await settle(200, entities, null); // settle immediately; outcome note added below
    const logNote = async (note: string, extra: Record<string, unknown> = {}) => {
      await svc.from("ta_search_log").update({ note, ...extra }).eq("id", logId);
    };

    // ---- 7. outcome (Tripadvisor name/coords used in memory only, never stored) ----
    if (entities === 0) {
      await logNote("no_result");
      return reply(200, { ok: true, status: "no_result", entities_used: 0, remaining_after: rsv.remaining_after });
    }
    const loc = items[0]?.location;
    const taId = Number(loc?.id);
    const lat = Number(loc?.coordinates?.latitude);
    const lon = Number(loc?.coordinates?.longitude);
    if (!Number.isSafeInteger(taId) || taId <= 0) {
      await logNote("bad_response");
      return reply(502, { ok: false, reason: "upstream_bad_response", entities_used: entities });
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      await logNote("no_coordinates", { ta_location_id: taId });
      return reply(200, { ok: true, status: "rejected_no_coordinates", entities_used: entities });
    }
    if (lat < cfg.sw_lat || lat > cfg.ne_lat || lon < cfg.sw_lon || lon > cfg.ne_lon) {
      await logNote("out_of_area", { ta_location_id: taId });
      return reply(200, { ok: true, status: "out_of_area", entities_used: entities });
    }

    const { data: already } = await svc.from("ta_discovery_queue").select("id").eq("ta_location_id", taId).maybeSingle();
    if (already) {
      await logNote("already_queued", { ta_location_id: taId });
      return reply(200, { ok: true, status: "already_queued", ta_location_id: taId, entities_used: entities });
    }

    const taName: string = (loc?.names ?? []).find((n: any) => n?.primary)?.value ?? loc?.names?.[0]?.value ?? "";
    const spotHit = spots.find((s) => {
      if (s.source === "tripadvisor" && String(s.source_id) === String(taId)) return true;
      if (!taName || !s.name || s.latitude == null || s.longitude == null) return false;
      const d = distM(lat, lon, Number(s.latitude), Number(s.longitude));
      if (nameMatch(s.name, taName, true) && d <= 500) return true;
      return norm(s.name) === norm(taName) && d <= 3000;
    });

    const row = {
      ta_location_id: taId,
      search_term: term,
      area,
      status: spotHit ? "duplicate" : "pending",
      matched_spot_id: spotHit?.id ?? null,
      log_id: logId,
    };
    const { data: ins, error: iErr } = await svc.from("ta_discovery_queue").insert(row).select("id").single();
    if (iErr) {
      if ((iErr as any).code === "23505") {
        await logNote("already_queued", { ta_location_id: taId });
        return reply(200, { ok: true, status: "already_queued", ta_location_id: taId, entities_used: entities });
      }
      await logNote("queue_insert_failed", { ta_location_id: taId });
      return reply(500, { ok: false, reason: "queue_insert_failed", entities_used: entities });
    }
    await logNote(spotHit ? "duplicate_existing_spot" : "queued", {
      ta_location_id: taId, existing_match_spot_id: spotHit?.id ?? null,
    });
    return reply(200, {
      ok: true,
      status: spotHit ? "duplicate_existing_spot" : "queued",
      queue_id: ins.id,
      ta_location_id: taId,
      matched_spot_id: spotHit?.id ?? null,
      entities_used: entities,
      remaining_after: rsv.remaining_after,
    });
  } catch (e) {
    console.error("ta-discover error:", e instanceof Error ? e.message : "unknown");
    return reply(500, { ok: false, reason: "internal_error" });
  }
});
