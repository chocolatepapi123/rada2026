import { supabase, isSupabaseConfigured } from './supabase.ts';
import { parseExtraCategories } from './spotCategories.ts';
import { isStagingEnv, makeStagingId } from './appEnv.ts';
import {
  getStagingDocumentSync,
  overlayYnmCollections,
  stageDeleteRecord,
  stageSetYnmDayState,
  stageUpsertRecord,
} from './stagingStore.ts';

export interface YnmSpotSummary {
  id: string;
  name: string;
  rating: number | null;
  source: 'manual' | 'category';
  address: string;
  category: string;
  extra_categories?: string[];
  thumbnail: string;
  neighborhood: string;
  reviews_count: number;
}

export interface YnmCollection {
  id: string | null;
  position: number;
  title: string;
  description: string;
  categories: string[];
  image: string;
  spots: YnmSpotSummary[];
}

export type YnmDayStatus = 'published' | 'draft' | 'incomplete';

export interface YnmDayPublicationInfo {
  dow: number;
  date: string;
  status: YnmDayStatus;
  published: boolean;
  published_at: string | null;
  collection_count: number;
  active_count: number;
  is_complete: boolean;
  problems: string[];
}

export interface YnmResponse {
  date: string;
  weekday: number;
  week_start: string;
  source: 'schedule' | 'previous_week' | 'default';
  is_fallback: boolean;
  content_week: string;
  day_status?: YnmDayStatus | 'unpublished';
  collections: YnmCollection[];
}

export interface YnmWeekSummary {
  week_start: string;
  status: 'published' | 'draft' | 'none';
  collections: number;
  published_at: string | null;
  published_days?: number;
}

export interface YnmOverviewResponse {
  today: string;
  current_week_start: string;
  weeks: YnmWeekSummary[];
}

export interface YnmManualSpotRef {
  id: string;
  name: string;
  active: boolean;
  category: string;
  thumbnail: string;
}

export interface YnmAdminCollection {
  id: string;
  dow: number;
  position: number;
  title: string;
  description: string;
  categories: string[];
  cover_image: string | null;
  is_active: boolean;
  auto_fill: boolean;
  max_spots: number;
  image: string;
  spots: YnmSpotSummary[];
  manual_spots: YnmManualSpotRef[];
}

export interface YnmAdminDay {
  dow: number;
  status?: YnmDayStatus;
  is_published?: boolean;
  published_at?: string | null;
  is_complete?: boolean;
  problems?: string[];
  collections: YnmAdminCollection[];
}

export type YnmWeekStatus = 'published' | 'draft' | 'none';

export interface YnmValidationResult {
  ok?: boolean;
  problems: string[];
  warnings: string[];
}

export interface YnmWeekData {
  status?: YnmWeekStatus;
  validation?: YnmValidationResult;
  day_statuses?: YnmDayPublicationInfo[];
  day_publishing_supported?: boolean;
  days: YnmAdminDay[];
}

export interface YnmCategoryOption {
  category: string;
  spots: number;
}

export interface YnmSpotSearchResult {
  id: string;
  name: string;
  rating: number | null;
  category: string;
  thumbnail: string;
  neighborhood: string;
}

function normalizeDayStatusValue(value: unknown): YnmDayStatus | undefined {
  if (value === 'published' || value === 'draft' || value === 'incomplete') {
    return value;
  }
  return undefined;
}

/**
 * Defensive public read filter: never allow draft or incomplete day payloads
 * to leak into public Home surfaces even if a stale/misconfigured response arrives.
 */
export function filterPublicYnmResponse(resp: YnmResponse | null): YnmResponse | null {
  if (!resp) return null;
  if (resp.day_status === 'draft' || resp.day_status === 'incomplete' || resp.day_status === 'unpublished') {
    return {
      ...resp,
      collections: [],
    };
  }
  return resp;
}

function normalizeYnmResponse(data: any, options?: { allowDraft?: boolean }): YnmResponse | null {
  if (!data || typeof data !== 'object') return null;
  const rawDayStatus = typeof data.day_status === 'string' ? data.day_status.trim().toLowerCase() : undefined;
  const dayStatus: YnmResponse['day_status'] =
    rawDayStatus === 'published' || rawDayStatus === 'draft' || rawDayStatus === 'incomplete' || rawDayStatus === 'unpublished'
      ? rawDayStatus
      : undefined;

  const collections: YnmCollection[] = Array.isArray(data.collections)
    ? data.collections.map((c: any) => ({
        id: c.id ?? null,
        position: Number(c.position ?? 0),
        title: String(c.title || ''),
        description: String(c.description || ''),
        categories: Array.isArray(c.categories) ? c.categories.map(String) : [],
        image: String(c.image || ''),
        spots: Array.isArray(c.spots)
          ? c.spots.map((s: any) => ({
              id: String(s.id || ''),
              name: String(s.name || ''),
              rating: s.rating != null && Number.isFinite(Number(s.rating)) ? Number(s.rating) : null,
              source: s.source === 'manual' ? 'manual' : 'category',
              address: String(s.address || ''),
              category: String(s.category || ''),
              extra_categories: parseExtraCategories(s.extra_categories),
              thumbnail: String(s.thumbnail || ''),
              neighborhood: String(s.neighborhood || ''),
              reviews_count: Number(s.reviews_count ?? 0),
            }))
          : [],
      }))
    : [];

  const normalized: YnmResponse = {
    date: String(data.date || ''),
    weekday: Number(data.weekday ?? 1),
    week_start: String(data.week_start || ''),
    source: data.source || 'default',
    is_fallback: Boolean(data.is_fallback),
    content_week: String(data.content_week || ''),
    ...(dayStatus ? { day_status: dayStatus } : {}),
    collections,
  };

  return options?.allowDraft ? normalized : filterPublicYnmResponse(normalized);
}

function normalizeWeekStatusValue(value: unknown): YnmWeekStatus | undefined {
  if (value === 'published' || value === 'draft' || value === 'none') {
    return value;
  }
  return undefined;
}

export function normalizeYnmWeekData(raw: any): YnmWeekData {
  const daysByDow = new Map<number, YnmAdminDay>();
  if (Array.isArray(raw?.days)) {
    for (const d of raw.days) {
      const dow = Number(d?.dow);
      if (!Number.isInteger(dow) || dow < 1 || dow > 7) continue;
      const cols: YnmAdminCollection[] = Array.isArray(d?.collections)
        ? d.collections.map((c: any) => ({
            id: String(c.id || ''),
            dow: Number(c.dow ?? dow),
            position: Number(c.position ?? 0),
            title: String(c.title || ''),
            description: String(c.description || ''),
            categories: Array.isArray(c.categories) ? c.categories.map(String) : [],
            cover_image: c.cover_image ?? null,
            is_active: c.is_active !== false,
            auto_fill: c.auto_fill !== false,
            max_spots: Number(c.max_spots ?? 12),
            image: String(c.image || ''),
            spots: Array.isArray(c.spots) ? c.spots : [],
            manual_spots: Array.isArray(c.manual_spots) ? c.manual_spots : [],
          }))
        : [];
      const dayStatus = normalizeDayStatusValue(d?.status);
      daysByDow.set(dow, {
        dow,
        ...(dayStatus ? { status: dayStatus } : {}),
        ...(typeof d?.is_published === 'boolean' || typeof d?.published === 'boolean'
          ? { is_published: Boolean(d?.is_published ?? d?.published) }
          : {}),
        ...(d?.published_at !== undefined ? { published_at: d.published_at ? String(d.published_at) : null } : {}),
        ...(typeof d?.is_complete === 'boolean' ? { is_complete: d.is_complete } : {}),
        ...(Array.isArray(d?.problems) ? { problems: d.problems.map(String) } : {}),
        collections: cols,
      });
    }
  }

  const days: YnmAdminDay[] = [1, 2, 3, 4, 5, 6, 7].map(
    (dow) => daysByDow.get(dow) || { dow, collections: [] },
  );

  const status = normalizeWeekStatusValue(raw?.status);
  let validation: YnmValidationResult | undefined;
  if (raw?.validation && typeof raw.validation === 'object') {
    validation = {
      ok: typeof raw.validation.ok === 'boolean' ? raw.validation.ok : undefined,
      problems: Array.isArray(raw.validation.problems) ? raw.validation.problems.map(String) : [],
      warnings: Array.isArray(raw.validation.warnings) ? raw.validation.warnings.map(String) : [],
    };
  }

  const dayStatuses: YnmDayPublicationInfo[] | undefined = Array.isArray(raw?.day_statuses)
    ? raw.day_statuses
        .filter((d: any) => Number.isInteger(Number(d?.dow)) && Number(d.dow) >= 1 && Number(d.dow) <= 7)
        .map((d: any) => ({
          dow: Number(d.dow),
          date: String(d.date || ''),
          status: normalizeDayStatusValue(d.status) || (d.published ? 'published' : d.is_complete ? 'draft' : 'incomplete'),
          published: Boolean(d.published ?? d.status === 'published'),
          published_at: d.published_at ? String(d.published_at) : null,
          collection_count: Number(d.collection_count ?? 0),
          active_count: Number(d.active_count ?? 0),
          is_complete: Boolean(d.is_complete),
          problems: Array.isArray(d.problems) ? d.problems.map(String) : [],
        }))
    : undefined;

  return {
    ...(status ? { status } : {}),
    ...(validation ? { validation } : {}),
    ...(dayStatuses ? { day_statuses: dayStatuses } : {}),
    ...(typeof raw?.day_publishing_supported === 'boolean'
      ? { day_publishing_supported: raw.day_publishing_supported }
      : {}),
    days,
  };
}

/**
 * Computes authoritative status for a single day (Monday=1 .. Sunday=7) in Africa/Nairobi.
 * A day is only marked 'published' when the backend explicitly reports it as published.
 */
export function computeYnmDayStatus(
  day: Partial<YnmAdminDay> | null | undefined,
  dow: number,
  weekStart: string,
  dayMeta?: Partial<YnmDayPublicationInfo> | null,
  legacyWeekPublished = false,
): YnmDayPublicationInfo {
  const safeDow = Math.max(1, Math.min(7, Math.floor(dow)));
  const date = dayMeta?.date || (weekStart ? addDaysIso(weekStart, safeDow - 1) : '');
  const collections = Array.isArray(day?.collections) ? day!.collections : [];
  const collectionCount = collections.length;
  const activeCollections = collections.filter((c) => c.is_active !== false);
  const problems: string[] = [];

  if (collectionCount !== 5) {
    problems.push(`${YNM_DAYS[safeDow - 1]} needs 5 collections (${collectionCount}/5).`);
  }
  for (const col of activeCollections) {
    if (!Array.isArray(col.spots) || col.spots.length < 1) {
      problems.push(`${YNM_DAYS[safeDow - 1]} #${col.position} ("${col.title || 'Untitled'}") has no active spots.`);
    }
  }
  for (const extra of [...(dayMeta?.problems || []), ...(day?.problems || [])]) {
    const clean = String(extra || '').trim();
    if (clean && !problems.includes(clean)) problems.push(clean);
  }

  const isComplete =
    typeof dayMeta?.is_complete === 'boolean'
      ? dayMeta.is_complete && problems.length === 0
      : typeof day?.is_complete === 'boolean'
        ? day.is_complete && problems.length === 0
        : collectionCount === 5 && problems.length === 0;

  const isPublished =
    dayMeta?.published !== undefined
      ? Boolean(dayMeta.published)
      : dayMeta?.status !== undefined
        ? dayMeta.status === 'published'
        : day?.is_published !== undefined
          ? Boolean(day.is_published)
          : day?.status !== undefined
            ? day.status === 'published'
            : legacyWeekPublished;

  const status: YnmDayStatus = isPublished ? 'published' : isComplete ? 'draft' : 'incomplete';

  return {
    dow: safeDow,
    date,
    status,
    published: isPublished,
    published_at: isPublished ? (dayMeta?.published_at ?? day?.published_at ?? null) : null,
    collection_count: collectionCount,
    active_count: activeCollections.length,
    is_complete: isComplete,
    problems,
  };
}

/**
 * Resolves the authoritative status of a week from admin_ynm_get_week + admin_ynm_overview
 * without assuming optional fields exist on either payload.
 */
export function resolveYnmWeekStatus(
  weekData: Partial<YnmWeekData> | null | undefined,
  overview: Partial<YnmOverviewResponse> | null | undefined,
  targetWeek: string
): YnmWeekStatus {
  const direct = normalizeWeekStatusValue(weekData?.status);
  if (direct === 'published' || direct === 'draft') {
    return direct;
  }

  const overviewEntry = overview?.weeks?.find((w) => w.week_start === targetWeek);
  const fromOverview = normalizeWeekStatusValue(overviewEntry?.status);
  if (fromOverview === 'published' || fromOverview === 'draft') {
    return fromOverview;
  }

  const hasAnyCollections = Boolean(weekData?.days?.some((d) => (d.collections?.length || 0) > 0));
  if (hasAnyCollections) {
    return 'draft';
  }

  return direct || fromOverview || 'none';
}

export function parseYnmPublishError(err: unknown): string[] {
  const raw = err instanceof Error ? err.message : String(err || 'Unable to publish week.');
  const cleaned = raw.trim();
  if (!cleaned) return ['Unable to publish week.'];

  const parts = cleaned
    .split(/\r?\n|;\s*(?=[A-Z0-9•-])/)
    .map((s) => s.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);

  return parts.length > 0 ? parts : [cleaned];
}

export const YNM_UPDATED_EVENT = 'rada-ynm-updated';
const YNM_PUBLIC_CACHE_TTL_MS = 60 * 1000;
let ynmPublicCache: { at: number; dateKey: string; data: YnmResponse | null } | null = null;

/** Current YYYY-MM-DD date in Africa/Nairobi. */
export function nairobiTodayIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType: Record<string, string> = {};
  for (const p of parts) byType[p.type] = p.value;
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function invalidateYourNextMoveCache(): void {
  ynmPublicCache = null;
}

export function emitYourNextMoveUpdated(detail?: { weekStart?: string; dow?: number }): void {
  invalidateYourNextMoveCache();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(YNM_UPDATED_EVENT, { detail }));
  }
}

export function _setYnmPublicCacheForTest(entry: { at: number; dateKey: string; data: YnmResponse | null } | null): void {
  ynmPublicCache = entry;
}

export function _getYnmPublicCacheForTest(): { at: number; dateKey: string; data: YnmResponse | null } | null {
  return ynmPublicCache;
}

/** Public RPC: fetches today's published Nairobi-scheduled collections for Home -> Your Next Move. */
export async function fetchYourNextMoveRpc(force = false): Promise<YnmResponse | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const todayKey = nairobiTodayIso();
  if (
    !force &&
    ynmPublicCache &&
    ynmPublicCache.dateKey === todayKey &&
    Date.now() - ynmPublicCache.at < YNM_PUBLIC_CACHE_TTL_MS
  ) {
    return filterPublicYnmResponse(ynmPublicCache.data);
  }
  const { data, error } = await supabase.rpc('get_your_next_move');
  if (error) {
    console.warn('get_your_next_move failed:', error.message);
    return null;
  }
  const normalized = normalizeYnmResponse(data, { allowDraft: false });
  ynmPublicCache = { at: Date.now(), dateKey: todayKey, data: normalized };
  if (isStagingEnv() && normalized) {
    const doc = getStagingDocumentSync();
    const dow = isoDow(todayKey);
    const weekStart = addDaysIso(todayKey, -(dow - 1));
    const dayState = doc?.ynmDayStates?.[`${weekStart}:${dow}`];
    if (dayState?.status === 'published') {
      const merged = overlayYnmCollections(normalized.collections as any[], doc, weekStart, dow)
        .filter((c: any) => c.is_active !== false);
      return { ...normalized, collections: merged as any };
    }
    if (dayState?.status === 'draft') {
      return { ...normalized, collections: [] };
    }
  }
  return normalized;
}

function isMissingRpcError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as any).code || '').toUpperCase();
  const msg = String((err as any).message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

async function callYnmAdminRpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) {
    const err = new Error(error.message);
    (err as any).code = error.code;
    throw err;
  }
  return data as T;
}

export const YNM_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

export function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function fmtIsoDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function isoDow(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

export async function adminYnmOverview(): Promise<YnmOverviewResponse> {
  const data = await callYnmAdminRpc<any>('admin_ynm_overview');
  return {
    today: String(data?.today || ''),
    current_week_start: String(data?.current_week_start || ''),
    weeks: Array.isArray(data?.weeks) ? data.weeks : [],
  };
}

export async function adminYnmGetDayStatuses(pWeek: string): Promise<YnmDayPublicationInfo[] | null> {
  try {
    const data = await callYnmAdminRpc<any>('admin_ynm_get_day_statuses', { p_week: pWeek });
    if (!Array.isArray(data?.days)) return null;
    return data.days
      .filter((d: any) => Number.isInteger(Number(d?.dow)) && Number(d.dow) >= 1 && Number(d.dow) <= 7)
      .map((d: any) => ({
        dow: Number(d.dow),
        date: String(d.date || addDaysIso(pWeek, Number(d.dow) - 1)),
        status: normalizeDayStatusValue(d.status) || (d.published ? 'published' : d.is_complete ? 'draft' : 'incomplete'),
        published: Boolean(d.published ?? d.status === 'published'),
        published_at: d.published_at ? String(d.published_at) : null,
        collection_count: Number(d.collection_count ?? 0),
        active_count: Number(d.active_count ?? 0),
        is_complete: Boolean(d.is_complete),
        problems: Array.isArray(d.problems) ? d.problems.map(String) : [],
      }));
  } catch (err) {
    if (isMissingRpcError(err)) return null;
    throw err;
  }
}

export async function adminYnmGetWeek(pWeek: string): Promise<YnmWeekData> {
  const [data, dayStatuses] = await Promise.all([
    callYnmAdminRpc<any>('admin_ynm_get_week', { p_week: pWeek }),
    adminYnmGetDayStatuses(pWeek),
  ]);
  const normalized = normalizeYnmWeekData(data);
  const applyStagingOverlay = (base: YnmWeekData): YnmWeekData => {
    if (!isStagingEnv()) return base;
    const doc = getStagingDocumentSync();
    const days = base.days.map((d) => {
      const mergedCols = overlayYnmCollections(d.collections as any[], doc, pWeek, d.dow) as YnmAdminCollection[];
      const st = doc?.ynmDayStates?.[`${pWeek}:${d.dow}`];
      const isPublished = st ? st.status === 'published' : Boolean(d.is_published);
      const isComplete = mergedCols.filter((c) => c.is_active !== false).length >= 5;
      return {
        ...d,
        collections: mergedCols,
        status: (isPublished ? 'published' : isComplete ? 'draft' : 'incomplete') as YnmDayStatus,
        is_published: isPublished,
        published_at: st?.publishedAt ?? d.published_at ?? null,
        is_complete: isComplete,
      };
    });
    const nextDayStatuses: YnmDayPublicationInfo[] = days.map((d) => ({
      dow: d.dow,
      date: addDaysIso(pWeek, d.dow - 1),
      status: (d.status || (d.is_published ? 'published' : d.is_complete ? 'draft' : 'incomplete')) as YnmDayStatus,
      published: Boolean(d.is_published),
      published_at: d.published_at || null,
      collection_count: d.collections.length,
      active_count: d.collections.filter((c) => c.is_active !== false).length,
      is_complete: Boolean(d.is_complete),
      problems: d.problems || [],
    }));
    return {
      ...base,
      day_publishing_supported: true,
      day_statuses: nextDayStatuses,
      days,
    };
  };

  if (dayStatuses) {
    const byDow = new Map(dayStatuses.map((ds) => [ds.dow, ds]));
    return applyStagingOverlay({
      ...normalized,
      day_statuses: dayStatuses,
      day_publishing_supported: true,
      days: normalized.days.map((d) => {
        const meta = byDow.get(d.dow);
        if (!meta) return d;
        return {
          ...d,
          status: meta.status,
          is_published: meta.published,
          published_at: meta.published_at,
          is_complete: meta.is_complete,
          problems: meta.problems,
        };
      }),
    });
  }
  return applyStagingOverlay({
    ...normalized,
    day_publishing_supported: Boolean(normalized.day_statuses),
  });
}

export function adminYnmCategories(): Promise<YnmCategoryOption[]> {
  return callYnmAdminRpc<YnmCategoryOption[]>('admin_ynm_categories');
}

export function adminYnmSearchSpots(params: {
  p_q: string;
  p_category?: string | null;
  p_limit?: number;
}): Promise<YnmSpotSearchResult[]> {
  return callYnmAdminRpc<YnmSpotSearchResult[]>('admin_ynm_search_spots', {
    p_q: params.p_q,
    p_category: params.p_category ?? null,
    p_limit: params.p_limit ?? 20,
  });
}

export async function adminYnmUpsertCollection(params: {
  p_id: string | null;
  p_week: string;
  p_dow: number;
  p_position: number;
  p_title: string;
  p_description: string;
  p_categories: string[];
  p_cover_image?: string | null;
  p_is_active: boolean;
  p_auto_fill: boolean;
  p_max_spots: number;
  p_spot_ids: string[];
}): Promise<string> {
  if (isStagingEnv()) {
    const id = params.p_id || makeStagingId('ynmCollections', params.p_title);
    const colRecord = {
      id,
      week_start: params.p_week,
      dow: params.p_dow,
      position: params.p_position,
      title: params.p_title,
      description: params.p_description,
      categories: params.p_categories,
      cover_image: params.p_cover_image ?? null,
      is_active: params.p_is_active,
      auto_fill: params.p_auto_fill,
      max_spots: params.p_max_spots,
      manual_spots: (params.p_spot_ids || []).map((sid) => ({ id: sid, name: sid, category: '', thumbnail: '', active: true })),
    };
    await stageUpsertRecord('ynmCollections', colRecord, { isNew: !params.p_id });
    emitYourNextMoveUpdated({ weekStart: params.p_week, dow: params.p_dow });
    return id;
  }
  return callYnmAdminRpc<string>('admin_ynm_upsert_collection', {
    ...params,
    p_cover_image: params.p_cover_image ?? null,
  });
}

export async function adminYnmDeleteCollection(pId: string): Promise<void> {
  if (isStagingEnv()) {
    await stageDeleteRecord('ynmCollections', pId, { note: 'Deleted YNM collection in staging only' });
    emitYourNextMoveUpdated();
    return;
  }
  return callYnmAdminRpc<void>('admin_ynm_delete_collection', { p_id: pId });
}

export async function adminYnmReorderDay(params: {
  p_week: string;
  p_dow: number;
  p_ids: string[];
}): Promise<void> {
  if (isStagingEnv()) {
    const doc = getStagingDocumentSync();
    for (let i = 0; i < params.p_ids.length; i++) {
      const id = params.p_ids[i];
      const existing = doc?.ynmCollections?.[id]?.data || { id, week_start: params.p_week, dow: params.p_dow };
      await stageUpsertRecord('ynmCollections', { ...existing, id, week_start: params.p_week, dow: params.p_dow, position: i + 1 }, { isNew: false });
    }
    emitYourNextMoveUpdated({ weekStart: params.p_week, dow: params.p_dow });
    return;
  }
  return callYnmAdminRpc<void>('admin_ynm_reorder_day', params);
}

export async function adminYnmCopyWeek(params: {
  p_from: string;
  p_to: string;
  p_overwrite: boolean;
}): Promise<any> {
  if (isStagingEnv()) {
    const src = await adminYnmGetWeek(params.p_from);
    for (const day of src.days) {
      for (const col of day.collections) {
        const id = makeStagingId('ynmCollections', col.title);
        await stageUpsertRecord(
          'ynmCollections',
          { ...col, id, week_start: params.p_to, dow: day.dow },
          { isNew: true, note: `Copied from ${params.p_from} in staging` }
        );
      }
      await stageSetYnmDayState(params.p_to, day.dow, 'draft');
    }
    emitYourNextMoveUpdated({ weekStart: params.p_to });
    return { copied: true, staging: true };
  }
  return callYnmAdminRpc<any>('admin_ynm_copy_week', params);
}

export async function adminYnmPreview(pDate: string): Promise<YnmResponse | null> {
  const data = await callYnmAdminRpc<any>('admin_ynm_preview', { p_date: pDate });
  return normalizeYnmResponse(data, { allowDraft: true });
}

export async function adminYnmPublishDay(
  pWeek: string,
  pDow: number,
): Promise<{
  week_start: string;
  dow: number;
  date: string;
  status: 'published';
  published_at: string | null;
  warnings: string[];
}> {
  if (isoDow(pWeek) !== 1) {
    throw new Error('Week start must be a Monday (Africa/Nairobi).');
  }
  if (!Number.isInteger(pDow) || pDow < 1 || pDow > 7) {
    throw new Error('Day of week must be between 1 (Monday) and 7 (Sunday).');
  }
  if (isStagingEnv()) {
    const state = await stageSetYnmDayState(pWeek, pDow, 'published');
    emitYourNextMoveUpdated({ weekStart: pWeek, dow: pDow });
    return {
      week_start: state.weekStart,
      dow: state.dow,
      date: addDaysIso(pWeek, pDow - 1),
      status: 'published',
      published_at: state.publishedAt || null,
      warnings: ['Stage published only — NOT published to live RADAA.'],
    };
  }
  const res = await callYnmAdminRpc<any>('admin_ynm_publish_day', { p_week: pWeek, p_dow: pDow });
  emitYourNextMoveUpdated({ weekStart: pWeek, dow: pDow });
  return {
    week_start: String(res?.week_start || pWeek),
    dow: Number(res?.dow ?? pDow),
    date: String(res?.date || addDaysIso(pWeek, pDow - 1)),
    status: 'published',
    published_at: res?.published_at ? String(res.published_at) : null,
    warnings: Array.isArray(res?.warnings) ? res.warnings.map(String) : [],
  };
}

export async function adminYnmUnpublishDay(
  pWeek: string,
  pDow: number,
): Promise<{
  week_start: string;
  dow: number;
  date: string;
  status: 'draft';
}> {
  if (isoDow(pWeek) !== 1) {
    throw new Error('Week start must be a Monday (Africa/Nairobi).');
  }
  if (!Number.isInteger(pDow) || pDow < 1 || pDow > 7) {
    throw new Error('Day of week must be between 1 (Monday) and 7 (Sunday).');
  }
  if (isStagingEnv()) {
    const state = await stageSetYnmDayState(pWeek, pDow, 'draft');
    emitYourNextMoveUpdated({ weekStart: pWeek, dow: pDow });
    return {
      week_start: state.weekStart,
      dow: state.dow,
      date: addDaysIso(pWeek, pDow - 1),
      status: 'draft',
    };
  }
  const res = await callYnmAdminRpc<any>('admin_ynm_unpublish_day', { p_week: pWeek, p_dow: pDow });
  emitYourNextMoveUpdated({ weekStart: pWeek, dow: pDow });
  return {
    week_start: String(res?.week_start || pWeek),
    dow: Number(res?.dow ?? pDow),
    date: String(res?.date || addDaysIso(pWeek, pDow - 1)),
    status: 'draft',
  };
}

export async function adminYnmPublishWeek(pWeek: string): Promise<{
  week_start: string;
  status: string;
  warnings: string[];
}> {
  if (isStagingEnv()) {
    for (let dow = 1; dow <= 7; dow++) {
      await stageSetYnmDayState(pWeek, dow, 'published');
    }
    emitYourNextMoveUpdated({ weekStart: pWeek });
    return {
      week_start: pWeek,
      status: 'published',
      warnings: ['Stage published only — NOT published to live RADAA.'],
    };
  }
  let res: any;
  try {
    res = await callYnmAdminRpc<any>('admin_ynm_publish_week_atomic', { p_week: pWeek });
  } catch (err) {
    if (!isMissingRpcError(err)) throw err;
    res = await callYnmAdminRpc<any>('admin_ynm_publish_week', { p_week: pWeek });
  }
  emitYourNextMoveUpdated({ weekStart: pWeek });
  return {
    week_start: String(res?.week_start || pWeek),
    status: String(res?.status || 'published'),
    warnings: Array.isArray(res?.warnings) ? res.warnings.map(String) : [],
  };
}

export async function adminYnmUnpublishWeek(pWeek: string): Promise<void> {
  if (isStagingEnv()) {
    for (let dow = 1; dow <= 7; dow++) {
      await stageSetYnmDayState(pWeek, dow, 'draft');
    }
    emitYourNextMoveUpdated({ weekStart: pWeek });
    return;
  }
  try {
    await callYnmAdminRpc<any>('admin_ynm_unpublish_week_atomic', { p_week: pWeek });
  } catch (err) {
    if (!isMissingRpcError(err)) throw err;
    await callYnmAdminRpc<void>('admin_ynm_unpublish_week', { p_week: pWeek });
  }
  emitYourNextMoveUpdated({ weekStart: pWeek });
}
