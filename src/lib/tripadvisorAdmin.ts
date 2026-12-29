import { isSupabaseConfigured, supabase } from './supabase';

export type TaArea = 'nairobi' | 'kiambu';
export type TaQueueStatus = 'pending' | 'approved' | 'rejected' | 'duplicate';
export type TaReviewDecision = 'approved' | 'rejected';

export const TA_AREAS: ReadonlyArray<{ value: TaArea; label: string }> = [
  { value: 'nairobi', label: 'Nairobi' },
  { value: 'kiambu', label: 'Kiambu' },
];

export const TA_REQUEST_COOLDOWN_MS = 1200;

export interface TaUsageSummary {
  expires_at: string;
  is_expired: boolean;
  total_budget: number;
  used: number;
  remaining: number;
  reserved_free: number;
  free_allowance: number;
  free_left_incl_reserve: number;
  entities_in_flight: number;
  used_today: number;
  days_remaining: number;
  daily_allowed_today: number;
  daily_remaining_today: number;
  switch_enabled: boolean;
  cooldown_until: string | null;
}

export interface TaQueueRow {
  id: number | string;
  ta_location_id: number;
  search_term: string;
  area: string;
  status: TaQueueStatus;
  matched_spot_id: string | null;
  found_at: string;
  reviewed_at: string | null;
  review_note: string | null;
}

export interface TaSearchLogRow {
  id: number | string;
  kind: string;
  term: string | null;
  area: string | null;
  ta_location_id: number | null;
  status: string;
  entities_returned: number;
  http_status: number | null;
  note: string | null;
  created_at: string;
}

export interface TaPossibleDuplicate {
  id: string;
  name: string;
  distance_m: number;
}

export interface TaLocationDetails {
  ta_location_id?: number;
  location_id?: number | string;
  names?: Array<{ name?: string; language?: string; is_primary?: boolean } | string>;
  descriptions?: Array<{ description?: string; text?: string; language?: string } | string>;
  addresses?: Array<{ formatted?: string; street?: string; city?: string; country?: string } | string>;
  coordinates?: {
    latitude?: number | null;
    longitude?: number | null;
    lat?: number | null;
    lng?: number | null;
  } | null;
  phone_numbers?: Array<{ number?: string; phone?: string; type?: string } | string>;
  urls?: {
    tripadvisor?: { main?: string | null; reviews?: string | null } | string | null;
    official?: string | null;
    website?: string | null;
  } | null;
  traveler_ratings?: {
    overall?: {
      rating?: number | null;
      count?: number | null;
    } | null;
  } | null;
  price_level?: string | null;
  opening_hours?: unknown;
  photos?: Array<{
    url?: string;
    caption?: string;
    images?: Record<string, { url?: string; width?: number; height?: number }>;
  } | string>;
  categories?: Array<{ name?: string } | string>;
  [key: string]: unknown;
}

export interface TaDiscoverResult {
  ok: boolean;
  status?:
    | 'queued'
    | 'duplicate_existing_spot'
    | 'skipped_existing_spot'
    | 'no_result'
    | 'out_of_area'
    | 'rejected_no_coordinates'
    | 'already_queued'
    | string;
  reason?: string;
  queue_id?: number | string | null;
  ta_location_id?: number | null;
  matched_spot_id?: string | null;
  entities_used?: number;
  remaining_after?: number | null;
  used_today?: number;
  allowed_today?: number;
  retry_after?: string | null;
  retry_after_ms?: number | null;
  cooldown_minutes?: number | null;
  http_status?: number | null;
  message?: string;
}

export interface TaReviewFetchResult {
  ok: boolean;
  reason?: string;
  ta_location_id?: number;
  queue_id?: number | string;
  queue_status?: string;
  details?: TaLocationDetails;
  possible_duplicates?: TaPossibleDuplicate[];
  attribution?: { text?: string; url?: string } | string | null;
  entities_used?: number;
  remaining_after?: number | null;
  used_today?: number;
  allowed_today?: number;
  retry_after?: string | null;
  retry_after_ms?: number | null;
  cooldown_minutes?: number | null;
  http_status?: number | null;
  message?: string;
}

export interface TaClientLike {
  auth: {
    getUser: () => Promise<{ data: { user: { id: string } | null }; error: unknown }>;
  };
  functions: {
    invoke: (
      fn: string,
      options?: { body?: Record<string, unknown> }
    ) => Promise<{ data: unknown; error: unknown }>;
  };
  from: (table: string) => any;
}

export function normalizeSearchTerm(raw: string): string {
  return String(raw || '').trim().replace(/\s+/g, ' ');
}

export function validateSearchTerm(raw: string): { valid: boolean; normalized: string; error?: string } {
  const normalized = normalizeSearchTerm(raw);
  if (normalized.length < 2) {
    return { valid: false, normalized, error: 'Enter at least 2 characters.' };
  }
  if (normalized.length > 100) {
    return { valid: false, normalized, error: 'Search term must be 100 characters or fewer.' };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    return { valid: false, normalized, error: 'Search term contains invalid control characters.' };
  }
  return { valid: true, normalized };
}

export async function parseEdgeFunctionResult<T extends { ok: boolean; reason?: string; entities_used?: number }>(
  data: unknown,
  error: unknown
): Promise<T> {
  if (!error && data && typeof data === 'object') {
    return data as T;
  }

  const errObj = (error && typeof error === 'object' ? error : {}) as {
    message?: unknown;
    status?: unknown;
    context?: unknown;
  };
  const ctx = errObj.context as {
    status?: number;
    clone?: () => { json: () => Promise<unknown>; text: () => Promise<string> };
    json?: () => Promise<unknown>;
    text?: () => Promise<string>;
  } | null;

  if (ctx) {
    try {
      const readable = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
      if (typeof readable.json === 'function') {
        const parsed = await readable.json();
        if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          return {
            ok: false,
            entities_used: 0,
            ...(typeof ctx.status === 'number' ? { http_status: ctx.status } : {}),
            ...obj,
          } as unknown as T;
        }
      }
    } catch {
      try {
        const readable = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        if (typeof readable.text === 'function') {
          const text = await readable.text();
          if (text) {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object') {
              return {
                ok: false,
                entities_used: 0,
                ...(typeof ctx.status === 'number' ? { http_status: ctx.status } : {}),
                ...(parsed as Record<string, unknown>),
              } as unknown as T;
            }
          }
        }
      } catch {
        // Fall through to generic non-throwing error payload
      }
    }
  }

  if (data && typeof data === 'object') {
    return {
      ok: false,
      entities_used: 0,
      ...(data as Record<string, unknown>),
    } as unknown as T;
  }

  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  const lower = msg.toLowerCase();
  const reason =
    lower.includes('fetch') || lower.includes('network') || lower.includes('timeout')
      ? 'upstream_unreachable'
      : 'internal_error';

  return {
    ok: false,
    reason,
    entities_used: 0,
    ...(typeof ctx?.status === 'number' ? { http_status: ctx.status } : {}),
  } as unknown as T;
}

export function formatDiscoverFeedback(res: TaDiscoverResult): {
  tone: 'success' | 'info' | 'warning' | 'error';
  title: string;
  detail: string;
} {
  const entitiesUsed = typeof res.entities_used === 'number' ? res.entities_used : 0;
  const usageTag = `Entities used: ${entitiesUsed}${
    typeof res.remaining_after === 'number' ? ` · Remaining: ${res.remaining_after}` : ''
  }`;

  if (res.ok) {
    switch (res.status) {
      case 'queued':
        return {
          tone: 'success',
          title: 'Added to review queue',
          detail: `Tripadvisor location ID ${res.ta_location_id ?? '—'} queued for review. ${usageTag}`,
        };
      case 'duplicate_existing_spot':
        return {
          tone: 'info',
          title: 'Already linked to an existing RADAA Spot',
          detail: `Location ID ${res.ta_location_id ?? '—'} matched spot ${res.matched_spot_id ?? '—'}. ${usageTag}`,
        };
      case 'skipped_existing_spot':
        return {
          tone: 'info',
          title: 'Skipped — existing RADAA Spot matched locally',
          detail: `Matched spot ${res.matched_spot_id ?? '—'} before any external search. ${usageTag}`,
        };
      case 'already_queued':
        return {
          tone: 'info',
          title: 'Already in review queue',
          detail: `Location ID ${res.ta_location_id ?? '—'} is already queued (Queue #${res.queue_id ?? '—'}). ${usageTag}`,
        };
      case 'no_result':
        return {
          tone: 'warning',
          title: 'No Tripadvisor match found',
          detail: `No matching location returned in this area. ${usageTag}`,
        };
      case 'out_of_area':
        return {
          tone: 'warning',
          title: 'Outside selected area bounds',
          detail: `Top result fell outside the selected Nairobi/Kiambu area boundary. ${usageTag}`,
        };
      case 'rejected_no_coordinates':
        return {
          tone: 'warning',
          title: 'Rejected — missing coordinates',
          detail: `Result lacked valid coordinates and was not queued. ${usageTag}`,
        };
      default:
        return {
          tone: 'info',
          title: `Discovery status: ${res.status || 'done'}`,
          detail: usageTag,
        };
    }
  }

  return formatFailureFeedback(res.reason, res, usageTag);
}

export function formatReviewFetchFeedback(res: TaReviewFetchResult): {
  tone: 'warning' | 'error';
  title: string;
  detail: string;
} {
  const entitiesUsed = typeof res.entities_used === 'number' ? res.entities_used : 0;
  const usageTag = `Entities used: ${entitiesUsed}${
    typeof res.remaining_after === 'number' ? ` · Remaining: ${res.remaining_after}` : ''
  }`;
  return formatFailureFeedback(res.reason, res, usageTag);
}

function formatFailureFeedback(
  reason: string | undefined,
  payload: {
    used_today?: number;
    allowed_today?: number;
    retry_after?: string | null;
    retry_after_ms?: number | null;
    cooldown_minutes?: number | null;
    queue_status?: string;
    http_status?: number | null;
  },
  usageTag: string
): { tone: 'warning' | 'error'; title: string; detail: string } {
  switch (reason) {
    case 'unauthenticated':
      return {
        tone: 'error',
        title: 'Sign-in required',
        detail: `Your admin session could not be verified. Sign in again. ${usageTag}`,
      };
    case 'forbidden':
      return {
        tone: 'error',
        title: 'Admin access required',
        detail: `Only the official RADAA admin account can run Tripadvisor requests. ${usageTag}`,
      };
    case 'bad_json':
    case 'bad_term':
    case 'bad_area':
    case 'bad_location':
      return {
        tone: 'warning',
        title: 'Invalid request input',
        detail: `Check the search term (2–100 chars), area, or queue item ID and try again. ${usageTag}`,
      };
    case 'disabled':
      return {
        tone: 'warning',
        title: 'Discovery switch is OFF',
        detail: `Tripadvisor discovery is currently disabled in Supabase feature switches. ${usageTag}`,
      };
    case 'expired':
      return {
        tone: 'error',
        title: 'Tripadvisor plan expired',
        detail: `The configured Tripadvisor budget window has expired. ${usageTag}`,
      };
    case 'duplicate_term':
      return {
        tone: 'warning',
        title: 'Search term already queried recently',
        detail: `Use a different term or check the review queue / activity log below. ${usageTag}`,
      };
    case 'budget_exhausted':
      return {
        tone: 'error',
        title: 'Spendable budget exhausted',
        detail: `Only the protected free reserve remains and cannot be spent. ${usageTag}`,
      };
    case 'daily_limit':
      return {
        tone: 'warning',
        title: 'Daily allowance reached',
        detail: `Used ${payload.used_today ?? '—'} of ${payload.allowed_today ?? '—'} allowed today. ${usageTag}`,
      };
    case 'cooldown':
      return {
        tone: 'warning',
        title: 'Upstream rate-limit cooldown active',
        detail: `Wait until ${payload.retry_after ? new Date(payload.retry_after).toLocaleTimeString() : 'cooldown ends'} before retrying. ${usageTag}`,
      };
    case 'too_fast':
      return {
        tone: 'warning',
        title: 'Slow down — request sent too fast',
        detail: `Wait ${payload.retry_after_ms ? `${Math.ceil(payload.retry_after_ms / 1000)}s` : 'a moment'} before sending another request. ${usageTag}`,
      };
    case 'rate_limited':
      return {
        tone: 'error',
        title: 'Tripadvisor rate limit hit (429)',
        detail: `Cooldown activated${payload.cooldown_minutes ? ` (${payload.cooldown_minutes} min)` : ''}. Do not retry automatically. ${usageTag}`,
      };
    case 'not_in_queue':
      return {
        tone: 'warning',
        title: 'Location not found in queue',
        detail: `Refresh the queue and try again. ${usageTag}`,
      };
    case 'not_pending':
      return {
        tone: 'warning',
        title: 'Queue item is no longer pending',
        detail: `Current status: ${payload.queue_status || 'reviewed'}. Refresh the queue. ${usageTag}`,
      };
    case 'not_found_upstream':
      return {
        tone: 'warning',
        title: 'Location not found on Tripadvisor',
        detail: `Tripadvisor returned 404 (not billed). ${usageTag}`,
      };
    case 'upstream_error':
    case 'upstream_unreachable':
    case 'upstream_bad_response':
      return {
        tone: 'error',
        title: 'Tripadvisor upstream error',
        detail: `Could not complete the Tripadvisor request (${reason}${payload.http_status ? ` · HTTP ${payload.http_status}` : ''}). ${usageTag}`,
      };
    case 'config_error':
    case 'reserve_failed':
    case 'queue_insert_failed':
    case 'internal_error':
    default:
      return {
        tone: 'error',
        title: `Request failed (${reason || 'internal_error'})`,
        detail: `No automatic retry was attempted. ${usageTag}`,
      };
  }
}

export async function loadUsage(client: TaClientLike = supabase): Promise<TaUsageSummary | null> {
  if (client === supabase && !isSupabaseConfigured) return null;
  const { data, error } = await client
    .from('ta_usage_summary')
    .select(
      'expires_at,is_expired,total_budget,used,remaining,reserved_free,free_allowance,free_left_incl_reserve,entities_in_flight,used_today,days_remaining,daily_allowed_today,daily_remaining_today,switch_enabled,cooldown_until'
    )
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to load Tripadvisor usage summary.');
  }
  return (data as TaUsageSummary | null) ?? null;
}

export async function loadQueue(
  status?: TaQueueStatus | 'all',
  client: TaClientLike = supabase
): Promise<TaQueueRow[]> {
  if (client === supabase && !isSupabaseConfigured) return [];
  let query = client
    .from('ta_discovery_queue')
    .select('id,ta_location_id,search_term,area,status,matched_spot_id,found_at,reviewed_at,review_note')
    .order('found_at', { ascending: false });

  if (status && status !== 'all') {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message || 'Unable to load Tripadvisor review queue.');
  }
  return Array.isArray(data) ? (data as TaQueueRow[]) : [];
}

export async function loadRecentLog(
  limit = 20,
  client: TaClientLike = supabase
): Promise<TaSearchLogRow[]> {
  if (client === supabase && !isSupabaseConfigured) return [];
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const { data, error } = await client
    .from('ta_search_log')
    .select('id,kind,term,area,ta_location_id,status,entities_returned,http_status,note,created_at')
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  if (error) {
    throw new Error(error.message || 'Unable to load Tripadvisor activity log.');
  }
  return Array.isArray(data) ? (data as TaSearchLogRow[]) : [];
}

export async function discover(
  term: string,
  area: TaArea,
  client: TaClientLike = supabase
): Promise<TaDiscoverResult> {
  const check = validateSearchTerm(term);
  if (!check.valid) {
    return { ok: false, reason: 'bad_term', entities_used: 0, message: check.error };
  }
  if (area !== 'nairobi' && area !== 'kiambu') {
    return { ok: false, reason: 'bad_area', entities_used: 0 };
  }
  if (client === supabase && !isSupabaseConfigured) {
    return { ok: false, reason: 'config_error', entities_used: 0 };
  }

  try {
    const { data, error } = await client.functions.invoke('ta-discover', {
      body: { term: check.normalized, area },
    });
    return await parseEdgeFunctionResult<TaDiscoverResult>(data, error);
  } catch (err) {
    return await parseEdgeFunctionResult<TaDiscoverResult>(null, err);
  }
}

export async function reviewFetch(
  taLocationId: number,
  client: TaClientLike = supabase
): Promise<TaReviewFetchResult> {
  if (!Number.isInteger(taLocationId) || taLocationId <= 0) {
    return { ok: false, reason: 'bad_location', entities_used: 0 };
  }
  if (client === supabase && !isSupabaseConfigured) {
    return { ok: false, reason: 'config_error', entities_used: 0 };
  }

  try {
    const { data, error } = await client.functions.invoke('ta-review-fetch', {
      body: { ta_location_id: taLocationId },
    });
    return await parseEdgeFunctionResult<TaReviewFetchResult>(data, error);
  } catch (err) {
    return await parseEdgeFunctionResult<TaReviewFetchResult>(null, err);
  }
}

export async function decideQueue(
  id: number | string,
  decision: TaReviewDecision,
  note?: string,
  client: TaClientLike = supabase
): Promise<{ id: number | string; status: TaReviewDecision; reviewed_at: string; review_note: string | null }> {
  if (decision !== 'approved' && decision !== 'rejected') {
    throw new Error('Decision must be approved or rejected.');
  }
  if (client === supabase && !isSupabaseConfigured) {
    throw new Error('Supabase is not configured.');
  }

  const { data: userData, error: userErr } = await client.auth.getUser();
  const userId = userData?.user?.id;
  if (userErr || !userId) {
    throw new Error('Admin session expired. Sign in again to save your decision.');
  }

  const reviewedAt = new Date().toISOString();
  const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null;

  const { data, error } = await client
    .from('ta_discovery_queue')
    .update({
      status: decision,
      reviewed_by: userId,
      reviewed_at: reviewedAt,
      review_note: cleanNote,
    })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id,status,reviewed_at,review_note')
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Could not update queue item.');
  }
  if (!data) {
    throw new Error('Queue item was already reviewed or no longer exists.');
  }

  return data as { id: number | string; status: TaReviewDecision; reviewed_at: string; review_note: string | null };
}
