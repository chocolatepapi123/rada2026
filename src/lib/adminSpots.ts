import { supabase, isSupabaseConfigured } from './supabase.ts';
import { categoryLabelOf, parseExtraCategories, SPOT_CATEGORIES } from './spotCategories.ts';

export type SpotFlagAction = 'apply' | 'dismiss' | 'hide' | 'unhide';

export interface SpotFlagItem {
  id: string;
  spot_id: string;
  name: string;
  category: string;
  extra_categories: string[];
  thumbnail: string;
  flag: string;
  severity: string;
  reason: string;
  suggested_extra: string | null;
  status: string;
}

const SEVERITY_ORDER: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function sortSpotFlagsHighFirst(items: SpotFlagItem[]): SpotFlagItem[] {
  return [...items].sort((a, b) => {
    const sa = SEVERITY_ORDER[(a.severity || '').toLowerCase()] ?? 3;
    const sb = SEVERITY_ORDER[(b.severity || '').toLowerCase()] ?? 3;
    return sa - sb;
  });
}

export function normalizeSpotUuid(spotId: string | number): string {
  return String(spotId ?? '').replace(/^unclaimed-/i, '').trim();
}

export function normalizeSpotCategoriesPayload(primary: string, extras: string[]) {
  const validLabels = new Set(SPOT_CATEGORIES.map((c) => c.label));
  const resolvedPrimary = categoryLabelOf(primary) || (validLabels.has(primary) ? primary : SPOT_CATEGORIES[0].label);
  const seen = new Set<string>([resolvedPrimary]);
  const cleanExtras: string[] = [];

  for (const raw of extras) {
    const label = categoryLabelOf(raw) || (validLabels.has(raw) ? raw : null);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    cleanExtras.push(label);
    if (cleanExtras.length >= 4) break;
  }

  return { p_primary: resolvedPrimary, p_extra: cleanExtras };
}

export async function adminSetSpotCategories(
  spotId: string | number,
  primary: string,
  extra: string[]
): Promise<{ primary: string; extra: string[] }> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const p_spot = normalizeSpotUuid(spotId);
  const { p_primary, p_extra } = normalizeSpotCategoriesPayload(primary, extra);
  const { error } = await supabase.rpc('admin_set_spot_categories', {
    p_spot,
    p_primary,
    p_extra,
  });
  if (error) {
    throw new Error(error.message);
  }
  return { primary: p_primary, extra: p_extra };
}

export async function adminListSpotFlags(params: {
  status?: string | null;
  severity?: string | null;
  limit?: number;
  offset?: number;
} = {}): Promise<SpotFlagItem[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const p_status = !params.status || params.status === 'all' ? null : params.status;
  const p_severity = !params.severity || params.severity === 'all' ? null : params.severity;
  const p_limit = params.limit ?? 50;
  const p_offset = params.offset ?? 0;

  const { data, error } = await supabase.rpc('admin_list_spot_flags', {
    p_status,
    p_severity,
    p_limit,
    p_offset,
  });
  if (error) {
    throw new Error(error.message);
  }

  const rawList = Array.isArray(data) ? data : [];
  const mapped: SpotFlagItem[] = rawList.map((r: any) => ({
    id: String(r.id ?? ''),
    spot_id: String(r.spot_id ?? ''),
    name: String(r.name ?? 'Untitled Spot'),
    category: String(r.category ?? ''),
    extra_categories: parseExtraCategories(r.extra_categories),
    thumbnail: String(r.thumbnail ?? ''),
    flag: String(r.flag ?? ''),
    severity: String(r.severity ?? ''),
    reason: String(r.reason ?? ''),
    suggested_extra: r.suggested_extra != null && String(r.suggested_extra).trim() ? String(r.suggested_extra).trim() : null,
    status: String(r.status ?? ''),
  }));

  return sortSpotFlagsHighFirst(mapped);
}

export async function adminApplySpotFlag(
  flagId: string,
  action: SpotFlagAction
): Promise<unknown> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.rpc('admin_apply_spot_flag', {
    p_flag: flagId,
    p_action: action,
  });
  if (error) {
    throw new Error(error.message);
  }
  return data;
}
