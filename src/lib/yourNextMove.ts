import { supabase, isSupabaseConfigured } from './supabase.ts';

export interface YnmSpotSummary {
  id: string;
  name: string;
  rating: number | null;
  source: 'manual' | 'category';
  address: string;
  category: string;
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

export interface YnmWeekData {
  status: 'published' | 'draft' | 'none';
  validation: {
    ok: boolean;
    problems: string[];
    warnings: string[];
  };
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

export function adminYnmOverview(): Promise<YnmOverviewResponse> {
  return callYnmAdminRpc<YnmOverviewResponse>('admin_ynm_overview');
}

export function adminYnmGetWeek(pWeek: string): Promise<YnmWeekData> {
  return callYnmAdminRpc<YnmWeekData>('admin_ynm_get_week', { p_week: pWeek });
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
  p_cover_image: string | null;
  p_is_active: boolean;
  p_auto_fill: boolean;
  p_max_spots: number;
  p_spot_ids: string[];
}): Promise<string> {
  return callYnmAdminRpc<string>('admin_ynm_upsert_collection', params);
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

export function adminYnmPublishWeek(pWeek: string): Promise<{
  week_start: string;
  status: string;
  warnings: string[];
}> {
  return callYnmAdminRpc('admin_ynm_publish_week', { p_week: pWeek });
}

export function adminYnmUnpublishWeek(pWeek: string): Promise<void> {
  return callYnmAdminRpc<void>('admin_ynm_unpublish_week', { p_week: pWeek });
}
