import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from './supabase.ts';
import type { SpotItem } from '../types.ts';
import type { LatLng } from './geo.ts';
import { categoryLabelOf, SPOT_CATEGORIES } from './spotCategories.ts';
import {
  mapUnclaimedCategory,
  neighborhoodFromAddress,
  refineCategory,
  unclaimedRowToSpot,
} from './spotsFeed.ts';
import { getSpotSearchTags } from '../utils/spotTags.ts';

export interface OutsidePlaceResult {
  source?: string | null;
  source_id?: string | null;
  name?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  category?: string | null;
  phone?: string | null;
  website?: string | null;
}

const VALID_CATEGORY_LABELS = new Set(SPOT_CATEGORIES.map((c) => c.label));
const DEFAULT_CATEGORY_LABEL = 'Hangouts & Leisure';

/**
 * Maps an external place category (Google/OSM/etc.) to one of the 17 RADAA categories,
 * defaulting to "Hangouts & Leisure".
 */
export function mapOutsideCategory(rawCategory?: string | null, name?: string | null): string {
  const normalizedRaw = String(rawCategory || '').replace(/[_-]+/g, ' ').trim();
  const direct = categoryLabelOf(normalizedRaw) || categoryLabelOf(rawCategory);
  if (direct && VALID_CATEGORY_LABELS.has(direct)) {
    return refineCategory(direct, name, normalizedRaw || rawCategory);
  }

  const c = normalizedRaw.toLowerCase();
  const n = String(name || '').toLowerCase();

  if (/\b(ice cream|gelato|dessert|frozen yogurt|donut|doughnut|cupcake|cake shop)\b/.test(c)) {
    return 'Desserts & Ice Cream';
  }
  if (/\brooftop\b/.test(c) || /\brooftop\b/.test(n)) {
    return 'Rooftops';
  }
  if (/\b(botanical|tea garden|beer garden)\b/.test(c)) {
    return 'Garden Hangouts';
  }
  if (/\b(nyama|steakhouse|steak house|barbecue|bbq|choma)\b/.test(c)) {
    return 'Nyama Choma & Grills';
  }
  if (/\b(fast food|takeaway|take out|burger|pizza|fried chicken)\b/.test(c)) {
    return 'Fast Food';
  }

  const mappedSlug = mapUnclaimedCategory(normalizedRaw, name);
  const mappedLabel = categoryLabelOf(mappedSlug) || DEFAULT_CATEGORY_LABEL;
  const refined = refineCategory(mappedLabel, name, normalizedRaw || rawCategory);
  return VALID_CATEGORY_LABELS.has(refined) ? refined : DEFAULT_CATEGORY_LABEL;
}

/** Sanitizes an external website URL so only safe http(s) links are rendered. */
export function safeExternalWebsite(raw?: string | null): string | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return undefined;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(trimmed)
    ? `https://${trimmed}`
    : '';
  if (!withScheme) return undefined;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isValidCoordPair(lat: unknown, lng: unknown): lat is number {
  const la = Number(lat);
  const ln = Number(lng);
  return (
    Number.isFinite(la) &&
    Number.isFinite(ln) &&
    !(la === 0 && ln === 0) &&
    Math.abs(la) <= 90 &&
    Math.abs(ln) <= 180
  );
}

export function outsidePlaceToSpot(place: OutsidePlaceResult): SpotItem {
  const source = String(place.source || 'external').trim() || 'external';
  const sourceId = String(place.source_id || place.name || '').trim();
  const title = String(place.name || '').trim() || 'Unnamed Place';
  const address = String(place.address || '').trim();
  const hasCoords = isValidCoordPair(place.lat, place.lng);
  const mappedCategory = mapOutsideCategory(place.category, title);

  return {
    id: `outside:${source}:${sourceId || title.toLowerCase()}`,
    isOutsidePlace: true,
    outsideSource: source,
    outsideSourceId: sourceId || title.toLowerCase(),
    title,
    category: mappedCategory,
    subcategory: place.category ? String(place.category).trim() : undefined,
    neighborhood: neighborhoodFromAddress(address),
    address,
    lat: hasCoords ? Number(place.lat) : -1.2921,
    lng: hasCoords ? Number(place.lng) : 36.8219,
    hasCoords,
    rating: '',
    reviewCount: 0,
    reviews: [],
    price: '',
    img: '',
    images: [],
    photos: [],
    hasRealPhoto: false,
    description: '',
    phone: place.phone ? String(place.phone).trim() || undefined : undefined,
    website: safeExternalWebsite(place.website),
    is_claimed: false,
    status: 'approved',
  };
}

// ---------------------------------------------------------------------------
// Query cache & in-flight deduplication for `search-places`
// ---------------------------------------------------------------------------
const outsideQueryCache = new Map<string, SpotItem[]>();
const outsideInflight = new Map<string, Promise<SpotItem[]>>();
const promotedByOutsideKey = new Map<string, SpotItem>();

function outsideCacheKey(query: string, coords?: LatLng | null): string {
  const normQ = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    return `${normQ}|${coords.lat.toFixed(2)},${coords.lng.toFixed(2)}`;
  }
  return `${normQ}|none`;
}

function outsideIdentityKey(spot: Partial<SpotItem>): string {
  const src = String(spot.outsideSource || '').trim().toLowerCase();
  const sid = String(spot.outsideSourceId || '').trim().toLowerCase();
  if (src && sid) return `${src}:${sid}`;
  return String(spot.id || spot.title || '').trim().toLowerCase();
}

export function clearOutsidePlacesCache(): void {
  outsideQueryCache.clear();
  outsideInflight.clear();
}

export function getPromotedOutsideSpot(spot: SpotItem): SpotItem | null {
  const key = outsideIdentityKey(spot);
  return promotedByOutsideKey.get(key) || promotedByOutsideKey.get(String(spot.id)) || null;
}

/**
 * Checks whether geolocation permission is already granted (never triggers a prompt).
 * Returns coords only when device location is allowed.
 */
let cachedPermCoords: { coords: LatLng; at: number } | null = null;
const COORDS_TTL_MS = 5 * 60 * 1000;

export async function getAllowedLocationCoords(knownOrigin?: LatLng | null): Promise<LatLng | null> {
  if (knownOrigin && Number.isFinite(knownOrigin.lat) && Number.isFinite(knownOrigin.lng)) {
    return knownOrigin;
  }
  if (cachedPermCoords && Date.now() - cachedPermCoords.at < COORDS_TTL_MS) {
    return cachedPermCoords.coords;
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;

  try {
    if (!navigator.permissions?.query) return null;
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    if (perm.state !== 'granted') return null;

    return await new Promise<LatLng | null>((resolve) => {
      let settled = false;
      const done = (val: LatLng | null) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const timer = setTimeout(() => done(null), 1500);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          clearTimeout(timer);
          const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          cachedPermCoords = { coords, at: Date.now() };
          done(coords);
        },
        () => {
          clearTimeout(timer);
          done(null);
        },
        { enableHighAccuracy: false, timeout: 1500, maximumAge: COORDS_TTL_MS }
      );
    });
  } catch {
    return null;
  }
}

/**
 * Queries `unclaimedspots` directly by `name` (finding spots with or without photos,
 * including recently saved outside spots). Silently returns [] on any error.
 */
export async function searchUnclaimedSpotsInDb(query: string, limit = 15): Promise<SpotItem[]> {
  const trimmed = query.trim();
  if (!trimmed || !supabase || !isSupabaseConfigured) return [];
  const safeLike = trimmed.replace(/[%_\\]/g, (m) => `\\${m}`);
  try {
    const { data, error } = await supabase
      .from('unclaimedspots')
      .select('id, name, category, extra_categories, address, neighborhood, latitude, longitude, phone, website, thumbnail, gallery, rating, reviews_count, opening_hours, is_claimed, created_at')
      .ilike('name', `%${safeLike}%`)
      .limit(limit);
    if (error || !Array.isArray(data)) return [];
    return data.map((row) => ({
      ...(unclaimedRowToSpot(row) as unknown as SpotItem),
      isSavedOutsideSpot: !row.thumbnail && (!Array.isArray(row.gallery) || row.gallery.length === 0),
    }));
  } catch {
    return [];
  }
}

/**
 * Calls the `search-places` Supabase Edge Function with query-level caching.
 * Silently returns [] on any error so only our RADAA results are shown.
 */
export async function searchOutsidePlaces(
  query: string,
  coords?: LatLng | null
): Promise<SpotItem[]> {
  const trimmed = query.trim();
  if (!trimmed || !supabase || !isSupabaseConfigured) return [];

  const key = outsideCacheKey(trimmed, coords);
  const cached = outsideQueryCache.get(key);
  if (cached) return cached;

  const existing = outsideInflight.get(key);
  if (existing) return existing;

  const req = (async (): Promise<SpotItem[]> => {
    try {
      const body: { query: string; lat?: number; lng?: number } = { query: trimmed };
      if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
        body.lat = coords.lat;
        body.lng = coords.lng;
      }
      const { data, error } = await supabase.functions.invoke('search-places', { body });
      if (error || !data) return [];

      const rawPlaces: OutsidePlaceResult[] = Array.isArray(data)
        ? data
        : Array.isArray((data as any)?.places)
        ? (data as any).places
        : [];

      const seen = new Set<string>();
      const mapped: SpotItem[] = [];
      for (const raw of rawPlaces) {
        if (!raw || !String(raw.name || '').trim()) continue;
        const spot = outsidePlaceToSpot(raw);
        const promoted = getPromotedOutsideSpot(spot);
        const item = promoted || spot;
        const dedupeKey = `${String(item.title).toLowerCase()}|${String(item.outsideSourceId || item.id).toLowerCase()}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        mapped.push(item);
      }

      outsideQueryCache.set(key, mapped);
      return mapped;
    } catch {
      return [];
    } finally {
      outsideInflight.delete(key);
    }
  })();

  outsideInflight.set(key, req);
  return req;
}

const persistInflight = new Map<string, Promise<{ uuid: string | null; spot: SpotItem; error?: string }>>();

/**
 * Saves an outside place into RADAA via `supabase.rpc('save_outside_spot', ...)`
 * and returns the persisted spot UUID + promoted SpotItem.
 */
export async function persistOutsideSpot(spot: SpotItem): Promise<{
  uuid: string | null;
  spot: SpotItem;
  error?: string;
}> {
  if (!spot.isOutsidePlace) {
    return { uuid: String(spot.id), spot };
  }

  const cachedPromoted = getPromotedOutsideSpot(spot);
  if (cachedPromoted && !cachedPromoted.isOutsidePlace) {
    return { uuid: String(cachedPromoted.id), spot: cachedPromoted };
  }

  if (!supabase || !isSupabaseConfigured) {
    return { uuid: null, spot, error: 'Database connection unavailable.' };
  }

  const inflightKey = outsideIdentityKey(spot);
  const existing = persistInflight.get(inflightKey);
  if (existing) return existing;

  const validCoords = spot.hasCoords !== false && isValidCoordPair(spot.lat, spot.lng);
  const req = (async () => {
    try {
      const { data, error } = await supabase.rpc('save_outside_spot', {
        p_source: spot.outsideSource || 'external',
        p_source_id: spot.outsideSourceId || String(spot.id),
        p_name: spot.title,
        p_category: mapOutsideCategory(spot.category, spot.title),
        p_address: spot.address || null,
        p_lat: validCoords ? Number(spot.lat) : null,
        p_lng: validCoords ? Number(spot.lng) : null,
        p_phone: spot.phone || null,
        p_website: spot.website || null,
      });

      if (error) {
        return { uuid: null, spot, error: error.message || 'Could not save place.' };
      }

      const uuid =
        typeof data === 'string'
          ? data.trim()
          : Array.isArray(data) && data[0]
          ? String((data[0] as any).id || (data[0] as any).spot_id || data[0] || '').trim()
          : data && typeof data === 'object'
          ? String((data as any).id || (data as any).spot_id || (data as any).uuid || '').trim()
          : '';

      if (!uuid) {
        return { uuid: null, spot, error: 'Could not save place.' };
      }

      const promoted: SpotItem = {
        ...spot,
        id: uuid,
        isOutsidePlace: false,
        isUnclaimedImport: true,
        is_claimed: false,
        isSavedOutsideSpot: true,
      };

      promotedByOutsideKey.set(inflightKey, promoted);
      promotedByOutsideKey.set(String(spot.id), promoted);
      promotedByOutsideKey.set(uuid, promoted);
      return { uuid, spot: promoted };
    } catch (err: any) {
      return { uuid: null, spot, error: err?.message || 'Could not save place.' };
    } finally {
      persistInflight.delete(inflightKey);
    }
  })();

  persistInflight.set(inflightKey, req);
  return req;
}

export function isMatchingSpotTitle(a?: string | null, b?: string | null): boolean {
  const na = String(a || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');
  const nb = String(b || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');
  return Boolean(na && nb && na === nb);
}

/**
 * React hook for Search views:
 * Queries our `unclaimedspots` table in addition to loaded spots, and if fewer than 5 results match,
 * debounces 400ms and invokes `search-places` (passing lat/lng only when location is allowed).
 */
export function useOutsidePlacesFallback(opts: {
  query: string;
  ourMatchedSpots: SpotItem[];
  enabled?: boolean;
  knownOrigin?: LatLng | null;
}): {
  dbExtraSpots: SpotItem[];
  outsideSpots: SpotItem[];
  loadingOutside: boolean;
} {
  const { query, ourMatchedSpots, enabled = true, knownOrigin = null } = opts;
  const trimmed = query.trim();

  const [dbExtraSpots, setDbExtraSpots] = useState<SpotItem[]>([]);
  const [outsideSpots, setOutsideSpots] = useState<SpotItem[]>([]);
  const [loadingOutside, setLoadingOutside] = useState(false);

  const ourMatchedRef = useRef(ourMatchedSpots);
  ourMatchedRef.current = ourMatchedSpots;

  const ourMatchIdsKey = useMemo(
    () => ourMatchedSpots.slice(0, 10).map((s) => String(s.id)).join(','),
    [ourMatchedSpots]
  );

  useEffect(() => {
    if (!enabled || trimmed.length < 2) {
      setDbExtraSpots([]);
      setOutsideSpots([]);
      setLoadingOutside(false);
      return;
    }

    let cancelled = false;
    setLoadingOutside(true);

    const timer = setTimeout(async () => {
      try {
        const dbHits = await searchUnclaimedSpotsInDb(trimmed, 15);
        if (cancelled) return;

        const existingList = ourMatchedRef.current;
        const existingIds = new Set(existingList.map((s) => String(s.id).replace(/^unclaimed-/, '')));
        const existingTitles = new Set(existingList.map((s) => String(s.title || '').trim().toLowerCase()));

        const freshDbHits = dbHits.filter((d) => {
          const cleanId = String(d.id).replace(/^unclaimed-/, '');
          const normTitle = String(d.title || '').trim().toLowerCase();
          return !existingIds.has(cleanId) && (!normTitle || !existingTitles.has(normTitle));
        });

        setDbExtraSpots(freshDbHits);

        const totalOurMatches = existingList.length + freshDbHits.length;
        if (totalOurMatches >= 5) {
          setOutsideSpots([]);
          setLoadingOutside(false);
          return;
        }

        const coords = await getAllowedLocationCoords(knownOrigin);
        if (cancelled) return;

        const places = await searchOutsidePlaces(trimmed, coords);
        if (cancelled) return;

        const allOur = [...existingList, ...freshDbHits];
        const filteredPlaces = places.filter((p) => {
          const promoted = getPromotedOutsideSpot(p);
          if (promoted && !promoted.isOutsidePlace) return false;
          return !allOur.some(
            (our) =>
              String(our.id).replace(/^unclaimed-/, '') === String(p.id) ||
              (our.outsideSourceId && p.outsideSourceId && our.outsideSourceId === p.outsideSourceId) ||
              isMatchingSpotTitle(our.title, p.title)
          );
        });

        setOutsideSpots(filteredPlaces);
      } catch {
        if (!cancelled) setOutsideSpots([]);
      } finally {
        if (!cancelled) setLoadingOutside(false);
      }
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, enabled, ourMatchIdsKey, knownOrigin?.lat, knownOrigin?.lng]);

  return { dbExtraSpots, outsideSpots, loadingOutside };
}

/** Matches a SpotItem against search text (supports hidden tags too). */
export function spotMatchesQueryBasic(spot: SpotItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    spot.title,
    spot.neighborhood,
    spot.address,
    spot.category,
    spot.subcategory,
    spot.description,
    ...getSpotSearchTags(spot),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}
