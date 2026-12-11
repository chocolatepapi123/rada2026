import { supabase, isSupabaseConfigured } from './supabase.ts';
import { parseExtraCategories } from './spotCategories.ts';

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

export interface YnmResponse {
  date: string;
  weekday: number;
  week_start: string;
  source: 'schedule' | 'previous_week' | 'default';
  is_fallback: boolean;
  content_week: string;
  collections: YnmCollection[];
}

export interface YnmWeekSummary {
  week_start: string;
  status: 'published' | 'draft' | 'none';
  collections: number;
  published_at: string | null;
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

function normalizeYnmResponse(data: any): YnmResponse | null {
  if (!data || typeof data !== 'object') return null;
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

  return {
    date: String(data.date || ''),
    weekday: Number(data.weekday ?? 1),
    week_start: String(data.week_start || ''),
    source: data.source || 'default',
    is_fallback: Boolean(data.is_fallback),
    content_week: String(data.content_week || ''),
    collections,
  };
}

function normalizeWeekStatusValue(value: unknown): YnmWeekStatus | undefined {
  if (value === 'published' || value === 'draft' || value === 'none') {
    return value;
  }
  return undefined;
}

export function normalizeYnmWeekData(raw: any): YnmWeekData {
  const daysByDow = new Map<number, YnmAdminCollection[]>();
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
      daysByDow.set(dow, cols);
    }
  }

  const days: YnmAdminDay[] = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({
    dow,
    collections: daysByDow.get(dow) || [],
  }));

  const status = normalizeWeekStatusValue(raw?.status);
  let validation: YnmValidationResult | undefined;
  if (raw?.validation && typeof raw.validation === 'object') {
    validation = {
      ok: typeof raw.validation.ok === 'boolean' ? raw.validation.ok : undefined,
      problems: Array.isArray(raw.validation.problems) ? raw.validation.problems.map(String) : [],
      warnings: Array.isArray(raw.validation.warnings) ? raw.validation.warnings.map(String) : [],
    };
  }

  return {
    ...(status ? { status } : {}),
    ...(validation ? { validation } : {}),
    days,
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

/** Public RPC: fetches today's 5 Nairobi-scheduled collections for Home -> Your Next Move. */
export async function fetchYourNextMoveRpc(): Promise<YnmResponse | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase.rpc('get_your_next_move');
  if (error) {
    console.warn('get_your_next_move failed:', error.message);
    return null;
  }
  return normalizeYnmResponse(data);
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

export async function adminYnmGetWeek(pWeek: string): Promise<YnmWeekData> {
  const data = await callYnmAdminRpc<any>('admin_ynm_get_week', { p_week: pWeek });
  return normalizeYnmWeekData(data);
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

export function adminYnmUpsertCollection(params: {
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
  return callYnmAdminRpc<string>('admin_ynm_upsert_collection', {
    ...params,
    p_cover_image: params.p_cover_image ?? null,
  });
}

export function adminYnmDeleteCollection(pId: string): Promise<void> {
  return callYnmAdminRpc<void>('admin_ynm_delete_collection', { p_id: pId });
}

export function adminYnmReorderDay(params: {
  p_week: string;
  p_dow: number;
  p_ids: string[];
}): Promise<void> {
  return callYnmAdminRpc<void>('admin_ynm_reorder_day', params);
}

export function adminYnmCopyWeek(params: {
  p_from: string;
  p_to: string;
  p_overwrite: boolean;
}): Promise<any> {
  return callYnmAdminRpc<any>('admin_ynm_copy_week', params);
}

export async function adminYnmPreview(pDate: string): Promise<YnmResponse | null> {
  const data = await callYnmAdminRpc<any>('admin_ynm_preview', { p_date: pDate });
  return normalizeYnmResponse(data);
}

export async function adminYnmPublishWeek(pWeek: string): Promise<{
  week_start: string;
  status: string;
  warnings: string[];
}> {
  const res = await callYnmAdminRpc<any>('admin_ynm_publish_week', { p_week: pWeek });
  return {
    week_start: String(res?.week_start || pWeek),
    status: String(res?.status || 'published'),
    warnings: Array.isArray(res?.warnings) ? res.warnings.map(String) : [],
  };
}

export function adminYnmUnpublishWeek(pWeek: string): Promise<void> {
  return callYnmAdminRpc<void>('admin_ynm_unpublish_week', { p_week: pWeek });
}
