import { supabase, isSupabaseConfigured } from './supabase.ts';
import { parseExtraCategories } from './spotCategories.ts';

export interface TrendingSpotItem {
  rank: number;
  spot_id: string;
  name: string;
  category: string;
  extra_categories?: string[];
  neighborhood: string;
  address: string;
  thumbnail: string;
  rating: number | null;
  reviews_count: number;
  views: number;
}

export interface TrendingSpotsResponse {
  ranking_day: string | null;
  published_for: string | null;
  is_current: boolean;
  spots: TrendingSpotItem[];
}

export interface AdminTrendingRun {
  ranking_day: string;
  publish_date: string;
  spots_ranked: number;
  total_unique_views: number;
  computed_at: string;
}

const UUID_OR_UNCLAIMED_RE = /^(?:unclaimed-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTrackableSpotId(spotId: unknown): boolean {
  return UUID_OR_UNCLAIMED_RE.test(String(spotId || '').trim());
}

/**
 * Records a unique daily spot view (Nairobi day, signed-in users only).
 * Fire-and-forget safe: never throws or blocks UI.
 */
export async function recordSpotViewRpc(spotId: string | number): Promise<boolean> {
  try {
    if (!isSupabaseConfigured || !supabase) return false;
    const raw = String(spotId || '').trim();
    if (!isTrackableSpotId(raw)) return false;
    const { data, error } = await supabase.rpc('record_spot_view', { p_spot: raw });
    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
}

/**
 * Fetches yesterday's top-10 ranked spots on RADAA via get_trending_spots().
 * Returns null if Supabase is unavailable or RPC errors; returns { ranking_day: null, spots: [] } when empty.
 */
export async function fetchTrendingSpotsRpc(): Promise<TrendingSpotsResponse | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase.rpc('get_trending_spots');
  if (error) {
    console.warn('get_trending_spots failed:', error.message);
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const raw = data as any;
  const spots: TrendingSpotItem[] = Array.isArray(raw.spots)
    ? raw.spots.slice(0, 10).map((s: any, idx: number) => ({
        rank: Number(s.rank ?? idx + 1),
        spot_id: String(s.spot_id || ''),
        name: String(s.name || ''),
        category: String(s.category || ''),
        extra_categories: parseExtraCategories(s.extra_categories),
        neighborhood: String(s.neighborhood || ''),
        address: String(s.address || ''),
        thumbnail: String(s.thumbnail || ''),
        rating: s.rating != null && Number.isFinite(Number(s.rating)) ? Number(s.rating) : null,
        reviews_count: Number(s.reviews_count ?? 0),
        views: Number(s.views ?? 0),
      }))
    : [];

  return {
    ranking_day: raw.ranking_day ?? null,
    published_for: raw.published_for ?? null,
    is_current: Boolean(raw.is_current),
    spots,
  };
}

export async function adminTrendingRuns(pDays = 14): Promise<AdminTrendingRun[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc('admin_trending_runs', { p_days: pDays });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as AdminTrendingRun[]) : [];
}

export async function adminRerunTrending(pDay: string): Promise<{
  day: string;
  status: string;
  spots_ranked: number;
  total_unique_views: number;
}> {
  if (!isSupabaseConfigured || !supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc('admin_rerun_trending', { p_day: pDay });
  if (error) throw new Error(error.message);
  return data as any;
}
