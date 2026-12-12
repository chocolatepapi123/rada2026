/**
 * Hybrid Weekly Top 10 Ranking Engine for RADAA.
 * Combines genuine category-specific automatic scoring (Africa/Nairobi weeks)
 * with admin editorial drafts, pinning, manual reordering, exclusions, and publishing.
 */
import { supabase, isSupabaseConfigured } from './supabase.ts';
import { SPOT_CATEGORIES, spotInCategory, isAllKey, resolveSpotCategory } from './spotCategories.ts';
import { titleKey, cleanMovieTitle } from './cinemaProviders.ts';
import { isUpcoming, getEventMinPrice } from '../utils/eventUtils.ts';
import { featuredEventOrder } from './featuredEvents.ts';
import type { CinemaMovie, EventItem, SpotItem } from '../types.ts';

export const RANKING_TZ = 'Africa/Nairobi';
export const TOP10_MAX = 10;

export type RankingScopeType = 'spots' | 'movies' | 'events';
export type RankingStatus = 'draft' | 'published' | 'none';
export type RankingEntrySource = 'auto' | 'manual' | 'pinned';

export interface RankingScopeOption {
  scopeType: RankingScopeType;
  scopeKey: string;
  label: string;
  group: 'Core' | 'Spot Categories';
  description: string;
}

export const RANKING_SCOPES: RankingScopeOption[] = [
  {
    scopeType: 'movies',
    scopeKey: 'all',
    label: 'Movies',
    group: 'Core',
    description: 'Now showing in Nairobi cinemas, scored by weekly showtimes, cinema reach, formats, freshness & completeness.',
  },
  {
    scopeType: 'events',
    scopeKey: 'all',
    label: 'Events',
    group: 'Core',
    description: 'Upcoming events scored by real Going counts, Nairobi-week timing, trending/featured status & ticketing readiness.',
  },
  {
    scopeType: 'spots',
    scopeKey: 'all',
    label: 'All Spots (Trending)',
    group: 'Core',
    description: 'City-wide Top 10 spots scored by daily views, weekly visits, Bayes-weighted ratings, reviews, verification & photos.',
  },
  ...SPOT_CATEGORIES.map((c) => ({
    scopeType: 'spots' as const,
    scopeKey: c.id,
    label: c.label,
    group: 'Spot Categories' as const,
    description: `Weekly Top 10 ${c.label} spots scored with real views, visits, ratings, reviews & completeness.`,
  })),
];

export function scopeIdOf(scopeType: RankingScopeType, scopeKey: string): string {
  return `${scopeType}:${normalizeScopeKey(scopeType, scopeKey)}`;
}

export function normalizeScopeKey(scopeType: RankingScopeType, scopeKey?: string | null): string {
  const raw = String(scopeKey || '').trim().toLowerCase();
  if (scopeType !== 'spots') return 'all';
  if (isAllKey(raw)) return 'all';
  return resolveSpotCategory(raw) || raw || 'all';
}

export interface RankingItemSnapshot {
  title: string;
  image: string;
  subtitle: string;
  category: string;
  meta?: string;
}

export interface RankingEntry {
  item_id: string;
  position: number;
  source: RankingEntrySource;
  is_pinned: boolean;
  auto_rank: number | null;
  auto_score: number | null;
  reason: string | null;
  item_snapshot: RankingItemSnapshot;
}

export interface AutoRankedItem {
  item_id: string;
  auto_rank: number;
  auto_score: number;
  reason: string;
  item_snapshot: RankingItemSnapshot;
  metrics: Record<string, number | string | boolean>;
}

export interface RankingWeekRecord {
  id?: string;
  scope_type: RankingScopeType;
  scope_key: string;
  week_start: string;
  week_end: string;
  status: RankingStatus;
  auto_snapshot?: AutoRankedItem[];
  excluded_ids: string[];
  notes?: string | null;
  published_at?: string | null;
  updated_at?: string | null;
  entries: RankingEntry[];
}

export interface RankingWeekSummary {
  id: string;
  scope_type: RankingScopeType;
  scope_key: string;
  week_start: string;
  week_end: string;
  status: RankingStatus;
  entry_count: number;
  excluded_count: number;
  published_at: string | null;
  updated_at: string;
}

export interface Top10AutoSignals {
  week_start: string;
  week_end: string;
  spot_views: Record<string, number>;
  spot_visits: Record<string, number>;
  spot_reviews: Record<string, { count: number; avg: number }>;
  event_going: Record<string, number>;
  movie_showtimes: Record<string, number>;
}

export interface HybridResolution {
  entries: RankingEntry[];
  sourceMode: 'published' | 'draft' | 'auto';
  excludedIds: string[];
}

/* ------------------------------------------------------------------ */
/* Africa/Nairobi weekly boundaries (Monday -> Sunday)                */
/* ------------------------------------------------------------------ */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Returns YYYY-MM-DD in Africa/Nairobi timezone. */
export function nairobiTodayIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: RANKING_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Shifts an ISO YYYY-MM-DD date by `days` calendar days cleanly in UTC. */
export function addIsoDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Returns ISO day of week (1 = Mon .. 7 = Sun) for a YYYY-MM-DD string. */
export function isoWeekday(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

/** Returns the Monday (YYYY-MM-DD) of the Africa/Nairobi week containing `now`. */
export function nairobiWeekStart(now: Date = new Date()): string {
  const today = nairobiTodayIso(now);
  const dow = isoWeekday(today);
  return addIsoDays(today, -(dow - 1));
}

/** Returns the Sunday (YYYY-MM-DD) of the week starting at `weekStart`. */
export function nairobiWeekEnd(weekStart: string): string {
  return addIsoDays(weekStart, 6);
}

/** Moves a week start Monday forward/backward by `deltaWeeks`. */
export function shiftNairobiWeek(weekStart: string, deltaWeeks: number): string {
  return addIsoDays(weekStart, deltaWeeks * 7);
}

/** Formats a Nairobi week range like "8 Dec – 14 Dec 2026". */
export function formatNairobiWeekLabel(weekStart: string): string {
  if (!ISO_DATE_RE.test(weekStart)) return weekStart;
  const end = nairobiWeekEnd(weekStart);
  const fmt = (iso: string, withYear = false) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    });
  };
  return `${fmt(weekStart)} – ${fmt(end, true)}`;
}

/** Returns a rolling list of week start Mondays centered around the current Nairobi week. */
export function getSelectableWeeks(now: Date = new Date(), pastWeeks = 6, futureWeeks = 2): string[] {
  const current = nairobiWeekStart(now);
  const out: string[] = [];
  for (let w = futureWeeks; w >= -pastWeeks; w--) {
    out.push(shiftNairobiWeek(current, w));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Shared normalisation helpers                                       */
/* ------------------------------------------------------------------ */

export function cleanSpotKey(id: unknown): string {
  return String(id || '').trim().replace(/^unclaimed-/i, '');
}

const GOOD_IMG_RE = /^https?:\/\//i;
const STOCK_IMG_RE = /placehold|unsplash\.com\/photo-1517248135467/i;
const BIG_EVENT_VENUE_RE = /uhuru gardens|kasarani|ask arena|kicc|carnivore|masshouse|nyayo/i;

function isRealImage(url: unknown): boolean {
  return typeof url === 'string' && GOOD_IMG_RE.test(url.trim()) && !STOCK_IMG_RE.test(url.trim());
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function dayDiffFromIso(targetIso: string, baseIso: string): number {
  const [ty, tm, td] = targetIso.split('-').map(Number);
  const [by, bm, bd] = baseIso.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(by, bm - 1, bd)) / 86400000);
}

/* ------------------------------------------------------------------ */
/* 1. Automatic scoring — SPOTS (Overall & per category)              */
/* ------------------------------------------------------------------ */

export function computeAutoSpotRankings(
  spots: SpotItem[],
  scopeKey: string,
  signals?: Partial<Top10AutoSignals> | null,
  limit = 40,
): AutoRankedItem[] {
  const normKey = normalizeScopeKey('spots', scopeKey);
  const seen = new Set<string>();
  const candidates: Array<{ score: number; item: Omit<AutoRankedItem, 'auto_rank'> }> = [];

  for (const sp of spots || []) {
    const title = String(sp?.title || '').trim();
    if (!title) continue;
    const id = cleanSpotKey(sp.id);
    if (!id || seen.has(id)) continue;
    if (normKey !== 'all' && !spotInCategory(sp, normKey)) continue;
    if (!sp.isSavedOutsideSpot && !isRealImage(sp.img) && !(Array.isArray(sp.images) && sp.images.some(isRealImage))) {
      continue;
    }
    seen.add(id);

    const views = Number(signals?.spot_views?.[id] ?? (sp as any).views ?? (sp as any).taps ?? 0) || 0;
    const visits = Number(signals?.spot_visits?.[id] ?? 0) || 0;
    const sigRev = signals?.spot_reviews?.[id];
    const reviewsCount = Math.max(
      Number(sigRev?.count ?? 0) || 0,
      Number((sp as any).reviewCount ?? (sp as any).reviewsCount ?? sp.reviews?.length ?? 0) || 0,
    );
    const rawRating = Number(sigRev?.avg ?? (sp as any).baseRating ?? sp.rating ?? 0) || 0;
    const hasRating = rawRating > 0 && reviewsCount > 0;

    const photoSet = new Set<string>();
    if (isRealImage(sp.img)) photoSet.add(sp.img);
    for (const img of sp.images || []) {
      if (isRealImage(img)) photoSet.add(img);
    }
    const verified = Boolean(
      (sp as any).verified ||
      (sp as any).isVerified ||
      (sp as any).is_verified ||
      (sp as any).is_claimed === true ||
      (sp as any).claimedByBusinessId,
    );
    const hasOffer = Boolean(Array.isArray((sp as any).specialOffers) && (sp as any).specialOffers.length > 0);

    // Bayes-weighted rating (prior 3.8 across 5 pseudo-reviews) avoids 1-review spikes
    const ratingScore = hasRating
      ? ((rawRating * reviewsCount + 3.8 * 5) / (reviewsCount + 5)) * 10
      : 0;
    const viewScore = Math.min(views, 100) * 3;
    const visitScore = Math.min(visits, 5) * 12;
    const reviewVolumeScore = Math.min(Math.log10(1 + reviewsCount) * 18, 40);
    const qualityScore = (verified ? 10 : 0) + Math.min(photoSet.size, 6) * 2 + (hasOffer ? 4 : 0);

    const score = round1(viewScore + visitScore + ratingScore + reviewVolumeScore + qualityScore);

    const reasons: string[] = [];
    if (views > 0) reasons.push(`${views} view${views === 1 ? '' : 's'}`);
    if (visits > 0) reasons.push(`${visits} visit${visits === 1 ? '' : 's'} this wk`);
    if (hasRating) reasons.push(`${rawRating.toFixed(1)}★ (${reviewsCount})`);
    else if (reviewsCount > 0) reasons.push(`${reviewsCount} review${reviewsCount === 1 ? '' : 's'}`);
    if (verified) reasons.push('Verified');
    if (reasons.length === 0) reasons.push(photoSet.size >= 3 ? `${photoSet.size} real photos` : 'Eligible listing');

    candidates.push({
      score,
      item: {
        item_id: id,
        auto_score: score,
        reason: reasons.slice(0, 3).join(' · '),
        item_snapshot: {
          title,
          image: (sp.images && sp.images.find(isRealImage)) || (isRealImage(sp.img) ? sp.img : ''),
          subtitle: [sp.neighborhood, sp.address?.split(',')[0]].filter(Boolean).join(' · ') || 'Nairobi',
          category: String(sp.category || 'Spot'),
          ...(hasRating ? { meta: `${rawRating.toFixed(1)}★` } : {}),
        },
        metrics: { views, visits, reviews: reviewsCount, rating: hasRating ? rawRating : 0, verified, photos: photoSet.size },
      },
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.item.item_snapshot.title.localeCompare(b.item.item_snapshot.title))
    .slice(0, limit)
    .map((entry, idx) => ({ ...entry.item, auto_rank: idx + 1 }));
}

/* ------------------------------------------------------------------ */
/* 2. Automatic scoring — MOVIES                                      */
/* ------------------------------------------------------------------ */

export function computeAutoMovieRankings(
  movies: CinemaMovie[],
  weekStart: string,
  signals?: Partial<Top10AutoSignals> | null,
  limit = 40,
): AutoRankedItem[] {
  const weekEnd = nairobiWeekEnd(weekStart);
  const buckets = new Map<string, CinemaMovie[]>();

  for (const m of movies || []) {
    const title = cleanMovieTitle(m?.title || '');
    if (!title) continue;
    const key = titleKey(title) || String(m.id || '').trim();
    if (!key) continue;
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(m);
  }

  const allKeys = Array.from(buckets.entries());
  const nowShowingExists = allKeys.some(([, entries]) => entries.some((e) => e.status !== 'coming_soon'));
  const candidates: Array<{ score: number; item: Omit<AutoRankedItem, 'auto_rank'> }> = [];

  for (const [key, entries] of allKeys) {
    const isComingSoonOnly = entries.every((e) => e.status === 'coming_soon');
    if (nowShowingExists && isComingSoonOnly) continue;

    const title = cleanMovieTitle([...entries].sort((a, b) => a.title.length - b.title.length)[0].title);
    const venues = new Set<string>();
    const formats = new Set<string>();
    let weeklyShowtimes = 0;
    let totalShowtimes = 0;
    let poster = '';
    let hasSynopsis = false;
    let hasTrailer = false;
    let hasRating = false;
    let hasRuntime = false;
    let bestGenre = '';
    let latestRelease = '';

    for (const e of entries) {
      if (!poster && isRealImage(e.img)) poster = e.img;
      if (e.synopsis && e.synopsis.trim().length > 20) hasSynopsis = true;
      if (e.trailerUrl) hasTrailer = true;
      if (e.rating) hasRating = true;
      if (e.runtimeMin) hasRuntime = true;
      if (!bestGenre && e.genre) bestGenre = e.genre;
      if (e.date && (!latestRelease || e.date > latestRelease)) latestRelease = e.date;
      if (e.format) formats.add(e.format.toUpperCase());
      for (const v of e.venues || []) {
        if (v?.venue) venues.add(v.venue.trim());
      }
      if (e.locationName && !(e.venues && e.venues.length)) venues.add(e.locationName.trim());

      const sigShows = Number(signals?.movie_showtimes?.[String(e.id)] ?? 0) || 0;
      const localShows = Array.isArray(e.showtimes) ? e.showtimes : [];
      const localWeekly = localShows.filter((s) => s.date >= weekStart && s.date <= weekEnd).length;
      weeklyShowtimes += Math.max(sigShows, localWeekly);
      totalShowtimes += Math.max(sigShows, localShows.length);
      for (const s of localShows) {
        if (s.format) formats.add(s.format.toUpperCase());
        if (s.venue) venues.add(s.venue.trim());
      }
    }

    const hasImax = formats.has('IMAX');
    const has3D = formats.has('3D');
    const releaseDaysAgo = latestRelease && ISO_DATE_RE.test(latestRelease)
      ? dayDiffFromIso(weekStart, latestRelease)
      : 999;

    const showtimeScore = Math.min(weeklyShowtimes * 4, 60) + Math.min(totalShowtimes * 1.2, 24);
    const reachScore = Math.min(venues.size * 10, 40);
    const formatScore = (hasImax ? 12 : 0) + (has3D ? 6 : 0);
    const freshnessScore = releaseDaysAgo >= -7 && releaseDaysAgo <= 30 ? 10 : releaseDaysAgo <= 60 ? 5 : 0;
    const metaScore = (poster ? 5 : 0) + (hasSynopsis ? 4 : 0) + (hasTrailer ? 3 : 0) + (hasRating ? 2 : 0) + (hasRuntime ? 2 : 0);

    const score = round1(showtimeScore + reachScore + formatScore + freshnessScore + metaScore);

    const reasons: string[] = [];
    if (weeklyShowtimes > 0) reasons.push(`${weeklyShowtimes} showtime${weeklyShowtimes === 1 ? '' : 's'} this wk`);
    if (venues.size > 0) reasons.push(`${venues.size} cinema${venues.size === 1 ? '' : 's'}`);
    if (hasImax) reasons.push('IMAX');
    else if (has3D) reasons.push('3D');
    if (reasons.length === 0) reasons.push(hasTrailer ? 'Trailer ready' : 'Now showing');

    candidates.push({
      score,
      item: {
        item_id: key,
        auto_score: score,
        reason: reasons.slice(0, 3).join(' · '),
        item_snapshot: {
          title,
          image: poster,
          subtitle: bestGenre || 'Cinema',
          category: 'Movies',
          ...(venues.size > 0 ? { meta: `${venues.size} cinema${venues.size === 1 ? '' : 's'}` } : {}),
        },
        metrics: {
          weeklyShowtimes,
          totalShowtimes,
          cinemas: venues.size,
          hasImax,
          has3D,
        },
      },
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.item.item_snapshot.title.localeCompare(b.item.item_snapshot.title))
    .slice(0, limit)
    .map((entry, idx) => ({ ...entry.item, auto_rank: idx + 1 }));
}

/* ------------------------------------------------------------------ */
/* 3. Automatic scoring — EVENTS                                      */
/* ------------------------------------------------------------------ */

export function computeAutoEventRankings(
  events: EventItem[],
  weekStart: string,
  signals?: Partial<Top10AutoSignals> | null,
  now: Date = new Date(),
  limit = 40,
): AutoRankedItem[] {
  const weekEnd = nairobiWeekEnd(weekStart);
  const seen = new Set<string>();
  const candidates: Array<{ score: number; item: Omit<AutoRankedItem, 'auto_rank'> }> = [];

  for (const e of events || []) {
    const title = String(e?.title || '').trim();
    const id = String(e?.id || '').trim();
    if (!title || !id || seen.has(id)) continue;
    if (!isUpcoming(e, now)) continue;
    seen.add(id);

    const goingCount = Math.max(
      Number(signals?.event_going?.[id] ?? 0) || 0,
      Number(e.goingCount ?? 0) || 0,
    );
    const startIso = e.startAt ? nairobiTodayIso(new Date(e.startAt)) : '';
    const inTargetWeek = Boolean(startIso && startIso >= weekStart && startIso <= weekEnd);
    const daysAway = startIso && ISO_DATE_RE.test(startIso) ? dayDiffFromIso(startIso, nairobiTodayIso(now)) : 999;

    const isTrending = Boolean(e.tags?.includes('trending'));
    const isFeatured = Boolean(e.tags?.includes('rada-featured') || featuredEventOrder(e) < 1000);
    const isBigVenue = BIG_EVENT_VENUE_RE.test(String(e.location || e.address || ''));
    const hasTickets = getEventMinPrice(e) != null || Boolean(e.tiers && e.tiers.length > 0);
    const hasImage = isRealImage(e.img);
    const hasDesc = Boolean(e.description && e.description.trim().length > 25);

    const engagementScore = Math.min(goingCount * 8, 80);
    const timingScore = inTargetWeek ? 28 : daysAway >= 0 && daysAway <= 14 ? 16 : daysAway >= 0 && daysAway <= 30 ? 8 : 0;
    const authorityScore = (isTrending ? 20 : 0) + (isFeatured ? 15 : 0) + (isBigVenue ? 10 : 0);
    const qualityScore = (hasImage ? 10 : 0) + (hasTickets ? 8 : 0) + (hasDesc ? 3 : 0);

    const score = round1(engagementScore + timingScore + authorityScore + qualityScore);

    const reasons: string[] = [];
    if (goingCount > 0) reasons.push(`${goingCount} going`);
    if (inTargetWeek) reasons.push('This week');
    else if (daysAway === 0) reasons.push('Today');
    else if (daysAway > 0 && daysAway <= 7) reasons.push(`In ${daysAway}d`);
    if (isTrending) reasons.push('Trending');
    else if (isFeatured) reasons.push('Featured');
    if (reasons.length === 0) reasons.push(hasTickets ? 'Tickets open' : 'Upcoming');

    candidates.push({
      score,
      item: {
        item_id: id,
        auto_score: score,
        reason: reasons.slice(0, 3).join(' · '),
        item_snapshot: {
          title,
          image: hasImage ? e.img : '',
          subtitle: [e.date, e.location].filter(Boolean).join(' · ') || 'Nairobi',
          category: String(e.category || 'Events'),
          ...(goingCount > 0 ? { meta: `${goingCount} going` } : {}),
        },
        metrics: { goingCount, inTargetWeek, daysAway, isTrending, isFeatured, hasTickets },
      },
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.item.item_snapshot.title.localeCompare(b.item.item_snapshot.title))
    .slice(0, limit)
    .map((entry, idx) => ({ ...entry.item, auto_rank: idx + 1 }));
}

/* ------------------------------------------------------------------ */
/* 4. Hybrid merge: Editorial overrides preserve auto baseline        */
/* ------------------------------------------------------------------ */

export function autoItemToEntry(item: AutoRankedItem, position: number): RankingEntry {
  return {
    item_id: item.item_id,
    position,
    source: 'auto',
    is_pinned: false,
    auto_rank: item.auto_rank,
    auto_score: item.auto_score,
    reason: item.reason,
    item_snapshot: item.item_snapshot,
  };
}

/**
 * Deduplicates entries by item_id, clamps positions to 1..10, removes excluded items,
 * resolves collisions deterministically, and returns strictly ordered entries.
 */
export function normalizeDraftEntries(
  entries: RankingEntry[],
  excludedIds: string[] = [],
  maxCount = TOP10_MAX,
): RankingEntry[] {
  const excluded = new Set(excludedIds.map((x) => String(x).trim()).filter(Boolean));
  const seen = new Set<string>();
  const usedPos = new Set<number>();

  const cleaned = [...entries]
    .filter((e) => e && String(e.item_id || '').trim() && !excluded.has(String(e.item_id).trim()))
    .sort((a, b) => (a.position || 99) - (b.position || 99));

  const pinnedFirst: RankingEntry[] = [];
  const rest: RankingEntry[] = [];

  for (const e of cleaned) {
    const id = String(e.item_id).trim();
    if (seen.has(id)) continue;
    seen.add(id);
    if (e.is_pinned && e.position >= 1 && e.position <= maxCount && !usedPos.has(e.position)) {
      usedPos.add(e.position);
      pinnedFirst.push({ ...e, item_id: id, source: 'pinned', is_pinned: true });
    } else {
      rest.push({ ...e, item_id: id, source: e.source === 'auto' ? 'auto' : 'manual', is_pinned: false });
    }
  }

  const slots: Array<RankingEntry | null> = Array.from({ length: maxCount }, () => null);
  for (const p of pinnedFirst) {
    slots[p.position - 1] = p;
  }

  let cursor = 0;
  for (const r of rest) {
    while (cursor < maxCount && slots[cursor] !== null) cursor++;
    if (cursor >= maxCount) break;
    slots[cursor] = { ...r, position: cursor + 1 };
    cursor++;
  }

  return slots.filter((s): s is RankingEntry => s !== null);
}

/**
 * Computes the effective Top 10 by merging editorial entries (if any) over automatic rankings.
 * Pinned items stay locked to their exact slot; remaining empty slots can auto-fill cleanly.
 */
export function resolveHybridTopTen(params: {
  autoItems: AutoRankedItem[];
  record?: RankingWeekRecord | null;
  requirePublished?: boolean;
  autoFillMissing?: boolean;
}): HybridResolution {
  const { autoItems, record, requirePublished = false, autoFillMissing = false } = params;
  const autoById = new Map(autoItems.map((a) => [a.item_id, a]));

  const canUseRecord = Boolean(
    record &&
    record.entries.length > 0 &&
    (!requirePublished || record.status === 'published'),
  );

  if (!canUseRecord || !record) {
    return {
      entries: autoItems.slice(0, TOP10_MAX).map((a, i) => autoItemToEntry(a, i + 1)),
      sourceMode: 'auto',
      excludedIds: [],
    };
  }

  const excludedIds = Array.isArray(record.excluded_ids) ? record.excluded_ids : [];
  const excludedSet = new Set(excludedIds);

  const enriched: RankingEntry[] = record.entries
    .filter((e) => !excludedSet.has(e.item_id))
    .map((e) => {
      const auto = autoById.get(e.item_id);
      return {
        ...e,
        auto_rank: auto?.auto_rank ?? e.auto_rank ?? null,
        auto_score: auto?.auto_score ?? e.auto_score ?? null,
        reason: auto?.reason ?? e.reason ?? null,
        item_snapshot: {
          title: auto?.item_snapshot.title || e.item_snapshot?.title || e.item_id,
          image: auto?.item_snapshot.image || e.item_snapshot?.image || '',
          subtitle: auto?.item_snapshot.subtitle || e.item_snapshot?.subtitle || '',
          category: auto?.item_snapshot.category || e.item_snapshot?.category || '',
          meta: auto?.item_snapshot.meta ?? e.item_snapshot?.meta,
        },
      };
    });

  let merged = normalizeDraftEntries(enriched, excludedIds, TOP10_MAX);

  if (autoFillMissing && merged.length < TOP10_MAX) {
    const taken = new Set(merged.map((m) => m.item_id));
    const fill = autoItems
      .filter((a) => !excludedSet.has(a.item_id) && !taken.has(a.item_id))
      .slice(0, TOP10_MAX - merged.length)
      .map((a) => autoItemToEntry(a, TOP10_MAX));
    merged = normalizeDraftEntries([...merged, ...fill], excludedIds, TOP10_MAX);
  }

  return {
    entries: merged,
    sourceMode: record.status === 'published' ? 'published' : 'draft',
    excludedIds,
  };
}

/**
 * Reorders an entry list by moving item at `fromIdx` to `toIdx` while keeping pinned items marked.
 */
export function moveRankingEntry(entries: RankingEntry[], fromIdx: number, toIdx: number): RankingEntry[] {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= entries.length || toIdx >= entries.length) {
    return entries;
  }
  const next = [...entries];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, { ...moved, source: moved.is_pinned ? 'pinned' : 'manual' });
  return next.map((e, i) => ({
    ...e,
    position: i + 1,
    source: e.is_pinned ? 'pinned' : e.item_id === moved.item_id ? 'manual' : e.source,
  }));
}

/**
 * Reorders live feed items using a published ranking's ordered item IDs first,
 * keeping eligible items in the exact editorial order and preserving search/category filters.
 */
export function applyPublishedRankingToItems<T>(
  items: T[],
  published: RankingWeekRecord | null | undefined,
  getId: (item: T) => string,
  maxCount = TOP10_MAX,
): { ranked: T[]; usingPublished: boolean } {
  if (!published || published.status !== 'published' || !published.entries?.length) {
    return { ranked: items.slice(0, maxCount), usingPublished: false };
  }
  const excluded = new Set(published.excluded_ids || []);
  const byId = new Map<string, T>();
  for (const item of items) {
    const id = getId(item);
    if (id && !excluded.has(id) && !byId.has(id)) byId.set(id, item);
  }

  const ordered: T[] = [];
  for (const entry of [...published.entries].sort((a, b) => a.position - b.position)) {
    const match = byId.get(entry.item_id);
    if (match) {
      ordered.push(match);
      byId.delete(entry.item_id);
    }
    if (ordered.length >= maxCount) break;
  }

  if (ordered.length === 0) {
    return { ranked: items.slice(0, maxCount), usingPublished: false };
  }
  return { ranked: ordered, usingPublished: true };
}

/* ------------------------------------------------------------------ */
/* 5. Supabase RPC layer (public read + admin-only write)             */
/* ------------------------------------------------------------------ */

function normalizeWeekRecord(raw: any): RankingWeekRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const entries: RankingEntry[] = Array.isArray(raw.entries)
    ? raw.entries
        .map((e: any, idx: number) => ({
          item_id: String(e?.item_id || '').trim(),
          position: Number(e?.position ?? idx + 1),
          source: (e?.source === 'pinned' || e?.source === 'auto' ? e.source : 'manual') as RankingEntrySource,
          is_pinned: Boolean(e?.is_pinned || e?.source === 'pinned'),
          auto_rank: e?.auto_rank != null ? Number(e.auto_rank) : null,
          auto_score: e?.auto_score != null ? Number(e.auto_score) : null,
          reason: e?.reason ?? null,
          item_snapshot: {
            title: String(e?.item_snapshot?.title || e?.item_id || ''),
            image: String(e?.item_snapshot?.image || ''),
            subtitle: String(e?.item_snapshot?.subtitle || ''),
            category: String(e?.item_snapshot?.category || ''),
            ...(e?.item_snapshot?.meta ? { meta: String(e.item_snapshot.meta) } : {}),
          },
        }))
        .filter((e: RankingEntry) => Boolean(e.item_id))
        .sort((a: RankingEntry, b: RankingEntry) => a.position - b.position)
    : [];

  return {
    id: raw.id ? String(raw.id) : undefined,
    scope_type: raw.scope_type as RankingScopeType,
    scope_key: String(raw.scope_key || 'all'),
    week_start: String(raw.week_start || ''),
    week_end: String(raw.week_end || ''),
    status: (raw.status === 'published' ? 'published' : 'draft') as RankingStatus,
    auto_snapshot: Array.isArray(raw.auto_snapshot) ? raw.auto_snapshot : undefined,
    excluded_ids: Array.isArray(raw.excluded_ids) ? raw.excluded_ids.map(String) : [],
    notes: raw.notes ?? null,
    published_at: raw.published_at ?? null,
    updated_at: raw.updated_at ?? null,
    entries,
  };
}

const PUBLISHED_TTL_MS = 2 * 60 * 1000;
const publishedWeekCache = new Map<string, { at: number; map: Map<string, RankingWeekRecord> }>();

export function invalidatePublishedTop10Cache(): void {
  publishedWeekCache.clear();
}

/** Public RPC: fetch a single published ranking for the given scope and Nairobi week. */
export async function fetchPublishedTop10(
  scopeType: RankingScopeType,
  scopeKey = 'all',
  weekStart?: string,
): Promise<RankingWeekRecord | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const wk = weekStart || nairobiWeekStart();
  const key = normalizeScopeKey(scopeType, scopeKey);

  try {
    const cached = publishedWeekCache.get(wk);
    if (cached && Date.now() - cached.at < PUBLISHED_TTL_MS) {
      return cached.map.get(scopeIdOf(scopeType, key)) ?? null;
    }
    const { data, error } = await supabase.rpc('get_published_top10', {
      p_scope_type: scopeType,
      p_scope_key: key,
      p_week_start: wk,
    });
    if (error || !data) return null;
    return normalizeWeekRecord(data);
  } catch {
    return null;
  }
}

/** Public RPC: fetch every published ranking for a Nairobi week in one call. */
export async function fetchAllPublishedTop10ForWeek(
  weekStart?: string,
  force = false,
): Promise<Map<string, RankingWeekRecord>> {
  const empty = new Map<string, RankingWeekRecord>();
  if (!isSupabaseConfigured || !supabase) return empty;
  const wk = weekStart || nairobiWeekStart();

  const cached = publishedWeekCache.get(wk);
  if (!force && cached && Date.now() - cached.at < PUBLISHED_TTL_MS) {
    return cached.map;
  }

  try {
    const { data, error } = await supabase.rpc('get_all_published_top10_for_week', {
      p_week_start: wk,
    });
    if (error || !Array.isArray(data)) return empty;
    const map = new Map<string, RankingWeekRecord>();
    for (const raw of data) {
      const rec = normalizeWeekRecord(raw);
      if (rec) map.set(scopeIdOf(rec.scope_type, rec.scope_key), rec);
    }
    publishedWeekCache.set(wk, { at: Date.now(), map });
    return map;
  } catch {
    return empty;
  }
}

/** Public-safe aggregated engagement signals for automatic scoring. */
export async function fetchTop10AutoSignals(weekStart?: string): Promise<Top10AutoSignals> {
  const wk = weekStart || nairobiWeekStart();
  const base: Top10AutoSignals = {
    week_start: wk,
    week_end: nairobiWeekEnd(wk),
    spot_views: {},
    spot_visits: {},
    spot_reviews: {},
    event_going: {},
    movie_showtimes: {},
  };
  if (!isSupabaseConfigured || !supabase) return base;

  try {
    const [sigRes, trendRes] = await Promise.all([
      supabase.rpc('get_top10_auto_signals', { p_week_start: wk }),
      supabase.rpc('get_trending_spots'),
    ]);

    if (!sigRes.error && sigRes.data && typeof sigRes.data === 'object') {
      const d = sigRes.data as any;
      base.spot_visits = d.spot_visits && typeof d.spot_visits === 'object' ? d.spot_visits : {};
      base.spot_reviews = d.spot_reviews && typeof d.spot_reviews === 'object' ? d.spot_reviews : {};
      base.event_going = d.event_going && typeof d.event_going === 'object' ? d.event_going : {};
      base.movie_showtimes = d.movie_showtimes && typeof d.movie_showtimes === 'object' ? d.movie_showtimes : {};
    }

    if (!trendRes.error && trendRes.data && typeof trendRes.data === 'object') {
      const spots = Array.isArray((trendRes.data as any).spots) ? (trendRes.data as any).spots : [];
      for (const s of spots) {
        const sid = cleanSpotKey(s?.spot_id);
        if (sid) base.spot_views[sid] = Number(s?.views ?? 0) || 0;
      }
    }
  } catch {
    // Graceful fallback: callers still score from available live arrays
  }

  return base;
}

async function callTop10AdminRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured. Connect Supabase to save and publish rankings.');
  }
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const err = new Error(error.message);
    (err as any).code = error.code;
    throw err;
  }
  return data as T;
}

export async function adminTop10ListWeeks(
  scopeType?: RankingScopeType,
  scopeKey?: string,
  limit = 24,
): Promise<RankingWeekSummary[]> {
  const data = await callTop10AdminRpc<any[]>('admin_top10_list_weeks', {
    p_scope_type: scopeType ?? null,
    p_scope_key: scopeKey ? normalizeScopeKey(scopeType || 'spots', scopeKey) : null,
    p_limit: limit,
  });
  return Array.isArray(data) ? (data as RankingWeekSummary[]) : [];
}

export async function adminTop10GetWeek(
  scopeType: RankingScopeType,
  scopeKey: string,
  weekStart: string,
): Promise<RankingWeekRecord | null> {
  const data = await callTop10AdminRpc<any>('admin_top10_get_week', {
    p_scope_type: scopeType,
    p_scope_key: normalizeScopeKey(scopeType, scopeKey),
    p_week_start: weekStart,
  });
  return normalizeWeekRecord(data);
}

export async function adminTop10SaveDraft(params: {
  scopeType: RankingScopeType;
  scopeKey: string;
  weekStart: string;
  entries: RankingEntry[];
  excludedIds: string[];
  autoSnapshot: AutoRankedItem[];
  notes?: string | null;
}): Promise<RankingWeekRecord | null> {
  const normalized = normalizeDraftEntries(params.entries, params.excludedIds, TOP10_MAX);
  const data = await callTop10AdminRpc<any>('admin_top10_save_draft', {
    p_scope_type: params.scopeType,
    p_scope_key: normalizeScopeKey(params.scopeType, params.scopeKey),
    p_week_start: params.weekStart,
    p_entries: normalized,
    p_excluded_ids: params.excludedIds,
    p_auto_snapshot: params.autoSnapshot.slice(0, 25),
    p_notes: params.notes ?? null,
  });
  return normalizeWeekRecord(data);
}

export async function adminTop10PublishWeek(
  scopeType: RankingScopeType,
  scopeKey: string,
  weekStart: string,
): Promise<RankingWeekRecord | null> {
  const data = await callTop10AdminRpc<any>('admin_top10_publish_week', {
    p_scope_type: scopeType,
    p_scope_key: normalizeScopeKey(scopeType, scopeKey),
    p_week_start: weekStart,
  });
  invalidatePublishedTop10Cache();
  return normalizeWeekRecord(data);
}

export async function adminTop10UnpublishWeek(
  scopeType: RankingScopeType,
  scopeKey: string,
  weekStart: string,
): Promise<RankingWeekRecord | null> {
  const data = await callTop10AdminRpc<any>('admin_top10_unpublish_week', {
    p_scope_type: scopeType,
    p_scope_key: normalizeScopeKey(scopeType, scopeKey),
    p_week_start: weekStart,
  });
  invalidatePublishedTop10Cache();
  return normalizeWeekRecord(data);
}

export async function adminTop10DeleteDraft(
  scopeType: RankingScopeType,
  scopeKey: string,
  weekStart: string,
): Promise<void> {
  await callTop10AdminRpc<void>('admin_top10_delete_draft', {
    p_scope_type: scopeType,
    p_scope_key: normalizeScopeKey(scopeType, scopeKey),
    p_week_start: weekStart,
  });
}
