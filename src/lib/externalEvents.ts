// RADA – live loader for public.external_events (Mookh, Ticketsasa, Tikiti scrapes)
// and public.event_categories.
import { useEffect, useMemo, useState } from 'react';
import { supabase, isSupabaseConfigured } from './supabase';
import type { EventItem } from '../types.ts';
import { mapExternalRow, isUpcoming, eventMatchesCategory, type ExternalEventRow } from '../utils/eventUtils.ts';
import { FEATURED_EVENTS, mergeFeaturedEvents } from './featuredEvents.ts';

/** Kenyan listings only. */
export const ONLY_KENYA = true;

export interface EventCategoryRow {
  slug: string;
  label: string;
  sort: number;
}

const COLUMNS =
  'id,source,source_url,title,categories,start_at,end_at,has_time,venue,host,image_url,' +
  'price_min,currency,country,tiers,description,address,lat,lng,gallery,tags,place_id';

const CAT_TTL_MS = 10 * 60 * 1000;
let catCache: { at: number; rows: EventCategoryRow[] } | null = null;
let catInflight: Promise<EventCategoryRow[]> | null = null;

/**
 * Loads event category chips from public.event_categories (slug, label, sort) ordered by sort.
 */
export async function fetchEventCategories(force = false): Promise<EventCategoryRow[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  if (!force && catCache && Date.now() - catCache.at < CAT_TTL_MS) {
    return catCache.rows;
  }
  if (!force && catInflight) return catInflight;

  catInflight = (async () => {
    try {
      const { data, error } = await supabase
        .from('event_categories')
        .select('slug,label,sort')
        .order('sort', { ascending: true });
      if (error) {
        console.warn('event_categories load failed:', error.message);
        return catCache?.rows ?? [];
      }
      const rows: EventCategoryRow[] = (Array.isArray(data) ? data : [])
        .map((r: any) => ({
          slug: String(r?.slug || '').trim(),
          label: String(r?.label || r?.slug || '').trim(),
          sort: Number(r?.sort ?? 0),
        }))
        .filter((r) => r.slug && r.label)
        .sort((a, b) => a.sort - b.sort);
      catCache = { at: Date.now(), rows };
      return rows;
    } catch (err) {
      console.warn('event_categories load error:', err);
      return catCache?.rows ?? [];
    } finally {
      catInflight = null;
    }
  })();

  return catInflight;
}

/**
 * React hook returning DB event_categories ordered by sort plus a slug->label lookup map.
 */
export function useEventCategories() {
  const [categories, setCategories] = useState<EventCategoryRow[]>(() => catCache?.rows ?? []);
  const [loading, setLoading] = useState<boolean>(() => !catCache);

  useEffect(() => {
    let active = true;
    fetchEventCategories().then((rows) => {
      if (!active) return;
      setCategories(rows);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const labelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) {
      map.set(c.slug.toLowerCase(), c.label);
    }
    return map;
  }, [categories]);

  return { categories, labelMap, loading };
}

/**
 * Loads live Kenyan events and adds curated organiser-poster-backed featured events.
 * When `categorySlug` is specified (and not 'all'), filters `external_events`
 * server-side with `.contains('categories', [categorySlug])`.
 */
export async function fetchExternalEvents(opts?: { categorySlug?: string | null }): Promise<EventItem[] | null> {
  const categorySlug = opts?.categorySlug && opts.categorySlug !== 'all' ? opts.categorySlug.trim() : null;
  const featuredForFilter = (now: Date) =>
    FEATURED_EVENTS.filter(
      (event) => isUpcoming(event, now) && (!categorySlug || eventMatchesCategory(event, categorySlug)),
    );

  if (!isSupabaseConfigured || !supabase) return featuredForFilter(new Date());
  const now = new Date();
  try {
    const cutoff = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    let q = supabase
      .from('external_events')
      .select(COLUMNS)
      .gte('start_at', cutoff)
      .order('start_at', { ascending: true })
      .limit(1000);
    if (ONLY_KENYA) q = q.or('country.eq.KE,country.is.null');
    if (categorySlug) q = q.contains('categories', [categorySlug]);
    const { data, error } = await q;
    if (error) {
      console.warn('external_events load failed:', error.message);
      return featuredForFilter(now);
    }
    const live = ((data || []) as unknown as ExternalEventRow[])
      .map(mapExternalRow)
      .filter((event) => isUpcoming(event, now));
    const merged = mergeFeaturedEvents(live).filter(
      (event) => isUpcoming(event, now) && (!categorySlug || eventMatchesCategory(event, categorySlug)),
    );
    return merged;
  } catch (error) {
    console.warn('external_events load error:', error);
    return featuredForFilter(new Date());
  }
}
