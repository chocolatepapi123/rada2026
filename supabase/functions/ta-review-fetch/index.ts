// deno-lint-ignore-file no-explicit-any
// ta-review-fetch: admin-only LIVE fetch of one queued Tripadvisor location.
// Returns details to the authenticated admin only. Nothing from Tripadvisor is persisted.
import { createClient } from "jsr:@supabase/supabase-js@2";

const TA_BASE = "https://terra.tripadvisor.com/api";
const SWITCH_KEY = "tripadvisor_discovery";
const TIMEOUT_MS = 10_000;
const COOLDOWN_MINUTES = 5;

const REASON_STATUS: Record<string, number> = {
  disabled: 409,
  expired: 409,
  budget_exhausted: 409,
  cooldown: 429,
  too_fast: 429,
  daily_limit: 429,
  bad_kind: 400,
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

function nameMatch(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && (" " + long + " ").includes(" " + short + " ");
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
      .select("id,name,latitude,longitude")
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

    // ---- admin auth ----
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

    // ---- input ----
    let body: any;
    try { body = await req.json(); } catch { return reply(400, { ok: false, reason: "bad_json" }); }
    const taId = Number(body?.ta_location_id);
    if (!Number.isSafeInteger(taId) || taId <= 0 || taId > 2147483647) {
      return reply(400, { ok: false, reason: "bad_location" });
    }

    const svc = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

    const { data: sw } = await svc.from("feature_switches").select("enabled").eq("key", SWITCH_KEY).maybeSingle();
    if (sw?.enabled !== true) return reply(409, { ok: false, reason: "disabled" });

    // must be a pending queue entry (never fetch arbitrary IDs)
    const { data: qrow } = await svc.from("ta_discovery_queue")
      .select("id,area,status").eq("ta_location_id", taId).maybeSingle();
    if (!qrow) return reply(404, { ok: false, reason: "not_in_queue" });
    if (qrow.status !== "pending") return reply(409, { ok: false, reason: "not_pending", queue_status: qrow.status });

    // ---- budget guard ----
    const { data: rsv, error: rErr } = await svc.rpc("ta_reserve", {
      p_kind: "review_fetch", p_term: null, p_area: null, p_location_id: taId, p_user: userId,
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

    // ---- ONE live request, never retried ----
    let status = 0, json: any = null, netErr = false, parseErr = false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(`${TA_BASE}/locations/${taId}`, {
        headers: { "X-API-Key": apiKey, Accept: "application/json" }, signal: ctl.signal,
      });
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
      if (status === 404) return reply(404, { ok: false, reason: "not_found_upstream", entities_used: 0 });
      return reply(502, { ok: false, reason: "upstream_error", upstream_status: status, entities_used: 0 });
    }
    if (parseErr || !json || typeof json !== "object" || Array.isArray(json)) {
      await settle(200, 1, "unparsable_response"); // conservative: count it
      return reply(502, { ok: false, reason: "upstream_bad_response", entities_used: 1 });
    }
    await settle(200, 1, "review_fetch");

    // ---- helper: possible duplicates among existing Radaa spots (in memory only) ----
    let possible: any[] = [];
    try {
      const { data: cfg } = await svc.from("ta_area_config").select("*").eq("area", qrow.area).maybeSingle();
      const lat = Number(json?.coordinates?.latitude), lon = Number(json?.coordinates?.longitude);
      const name: string = (json?.names ?? []).find((n: any) => n?.primary)?.value ?? json?.names?.[0]?.value ?? "";
      if (cfg && name && Number.isFinite(lat) && Number.isFinite(lon)) {
        const spots = await fetchSpots(svc, cfg);
        possible = spots
          .filter((s) => s.latitude != null && s.longitude != null)
          .map((s) => ({ id: s.id, name: s.name, distance_m: Math.round(distM(lat, lon, Number(s.latitude), Number(s.longitude))) }))
          .filter((s) => (nameMatch(s.name, name) && s.distance_m <= 1000) || s.distance_m <= 40)
          .sort((a, b) => a.distance_m - b.distance_m)
          .slice(0, 5);
      }
    } catch { possible = []; }

    return reply(200, {
      ok: true,
      ta_location_id: taId,
      queue_id: qrow.id,
      details: json, // live Tripadvisor content: display only, do not store
      possible_duplicates: possible,
      attribution: { source: "Tripadvisor", link: json?.urls?.tripadvisor?.main ?? null },
      entities_used: 1,
      remaining_after: rsv.remaining_after,
    });
  } catch (e) {
    console.error("ta-review-fetch error:", e instanceof Error ? e.message : "unknown");
    return reply(500, { ok: false, reason: "internal_error" });
  }
});
