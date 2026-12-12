// RADA – helpers for live events coming from public.external_events.
// Everything here is pure (no React, no Supabase) so it can be used by any component.
import type { EventItem, TicketTier } from '../types.ts';

export const EVENT_TZ = 'Africa/Nairobi';

/* ------------------------------------------------------------------ */
/* Row -> EventItem                                                    */
/* ------------------------------------------------------------------ */

export interface ExternalEventRow {
  id: string;
  source: string;
  source_url: string;
  title: string;
  categories: string[] | null;
  start_at: string;
  end_at: string | null;
  has_time: boolean | null;
  venue: string | null;
  host: string | null;
  image_url: string | null;
  price_min: number | string | null;
  currency: string | null;
  country: string | null;
  tiers: any;
  description: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  gallery: string[] | null;
  tags: string[] | null;
  place_id: string | null;
}

const SOURCE_LABELS: Record<string, string> = {
  mookh: 'Mookh',
  ticketsasa: 'Ticketsasa',
  tikiti: 'Tikiti',
  ticketyetu: 'Ticketyetu',
  madfun: 'Madfun',
  manual: ''
};

export function getSourceLabel(source?: string | null): string {
  if (!source) return '';
  const key = source.toLowerCase();
  if (key in SOURCE_LABELS) return SOURCE_LABELS[key];
  return source.charAt(0).toUpperCase() + source.slice(1);
}

const dtf = new Intl.DateTimeFormat('en-US', {
  timeZone: EVENT_TZ,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true
});

function nairobiParts(d: Date) {
  const out: Record<string, string> = {};
  for (const p of dtf.formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** "Sat, 24 Oct 2026" – the same format the calendar utils already understand. */
export function formatEventDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = nairobiParts(d);
  return `${p.weekday}, ${p.day} ${p.month} ${p.year}`;
}

/** "09:00 PM" (Nairobi time). */
export function formatEventClock(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = nairobiParts(d);
  return `${p.hour}:${p.minute} ${p.dayPeriod}`;
}

function formatMoney(value: number, currency: string): string {
  if (value === 0) return 'Free';
  return `${currency} ${Math.round(value).toLocaleString('en-US')}`;
}

function titleCase(s: string): string {
  return s.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function mapTiers(raw: any, fallbackCurrency: string): TicketTier[] {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((t) => t && (typeof t.name === 'string' || typeof t.label === 'string' || typeof t.tier === 'string'))
    .map((t) => {
      const name = String(t.name ?? t.label ?? t.tier ?? '').trim();
      const currency = (t.currency || fallbackCurrency || 'KES') as string;
      const rawPrice = t.price ?? t.price_kes ?? t.amount;
      const value =
        typeof rawPrice === 'number'
          ? rawPrice
          : rawPrice != null && rawPrice !== ''
            ? Number(String(rawPrice).replace(/[^\d.]/g, ''))
            : null;
      const priceValue = value != null && !isNaN(value) ? value : null;
      const status = typeof t.status === 'string' ? t.status.toLowerCase() : 'available';
      const perks: string[] = [];
      if (status === 'upcoming') perks.push('Opens soon');
      else if (status !== 'available') perks.push(titleCase(status));
      if (typeof t.left === 'number') perks.push(`${t.left} left`);
      if (t.note || t.perks) perks.push(String(t.note || t.perks));
      return {
        name,
        price:
          priceValue == null
            ? (typeof rawPrice === 'string' && rawPrice.trim() ? rawPrice.trim() : 'See site')
            : formatMoney(priceValue, currency),
        perks: perks.length ? perks.join(' · ') : undefined,
        priceValue,
        currency,
        status
      } as TicketTier;
    });
}

/** Maps the scraped category onto the legacy EventItem category union used by older components. */
const TECH_RE = /\b(tech|gaming|game|gamer|esports?|hackathon|developer|startup|ai|coding|code|robotics|fintech|blockchain|web3)\b/i;

const ONLINE_TEXT_RE = /\b(online|virtual|zoom|google meet|livestream|live stream|webinar|twitch|discord stage|youtube live|teams meeting)\b/i;

export function isOnlineEvent(e?: Partial<EventItem> | null): boolean {
  if (!e) return false;
  if (e.isOnline) return true;
  if (e.category === 'online') return true;
  if (Array.isArray(e.categories) && e.categories.some(c => c.toLowerCase() === 'online')) return true;
  if (e.meetingUrl) return true;
  const hay = `${e.location || ''} ${e.platform || ''} ${e.address || ''}`;
  return ONLINE_TEXT_RE.test(hay);
}

function normalizeCategories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const slug = String(item || '').trim();
    if (!slug) continue;
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(slug);
  }
  return out;
}

function legacyCategoryFromCategories(categories: string[], title: string): EventItem['category'] {
  const lower = categories.map(c => c.toLowerCase());
  if (lower.includes('online')) return 'online';
  if (lower.includes('nightlife')) return 'nightlife';
  if (lower.includes('concerts') || lower.includes('music') || lower.includes('live-music')) return 'concerts';
  if (lower.includes('sports') || lower.includes('fitness')) return 'sports';
  if (lower.includes('cinemas') || lower.includes('cinema') || lower.includes('film')) return 'cinemas';
  if (lower.includes('tech') || lower.includes('business')) return 'tech';
  return TECH_RE.test(title) ? 'tech' : 'art';
}

/** Accepts "2026-10-30 18:00:00+00" (raw Postgres) as well as proper ISO strings. */
export function normalizeIso(v: string | null | undefined): string | null {
  if (!v) return null;
  let out = String(v).trim().replace(' ', 'T');
  if (!out) return null;
  if (out.includes('T')) {
    if (/[+-]\d\d$/.test(out)) out += ':00';
    else if (/[+-]\d{4}$/.test(out)) out = `${out.slice(0, -2)}:${out.slice(-2)}`;
  }
  return out;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NAIVE_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Parses an event timestamp using Africa/Nairobi (+03:00) conventions for
 * date-only strings and naive datetimes, plus Postgres offset normalization.
 */
export function parseEventTimestamp(v: string | null | undefined, isEnd = false): number | null {
  const norm = normalizeIso(v);
  if (!norm) return null;
  let candidate = norm;
  if (DATE_ONLY_RE.test(norm)) {
    candidate = isEnd ? `${norm}T23:59:59+03:00` : `${norm}T00:00:00+03:00`;
  } else if (NAIVE_DATETIME_RE.test(norm)) {
    candidate = `${norm}+03:00`;
  }
  const ms = new Date(candidate).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function mapExternalRow(row: ExternalEventRow): EventItem {
  const currency = row.currency || 'KES';
  const startIso = normalizeIso(row.start_at) as string;
  const hasTime = row.has_time !== false;
  const endIso = normalizeIso(row.end_at);

  let time: string | undefined;
  if (hasTime) {
    time = formatEventClock(startIso);
    if (endIso && formatEventDate(endIso) === formatEventDate(startIso)) {
      time = `${time} - ${formatEventClock(endIso)}`;
    }
  }

  const gallery = Array.isArray(row.gallery) ? row.gallery.filter(Boolean) : [];
  const images = Array.from(new Set([row.image_url, ...gallery].filter(Boolean) as string[]));
  const hasCoords = typeof row.lat === 'number' && typeof row.lng === 'number';
  const priceMin = row.price_min == null ? null : Number(row.price_min);

  const categories = normalizeCategories(row.categories);

  return {
    id: row.id,
    title: row.title,
    category: legacyCategoryFromCategories(categories, row.title),
    categories,
    date: formatEventDate(startIso),
    time,
    location: row.venue || row.address || 'Venue on event page',
    lat: hasCoords ? (row.lat as number) : Number.NaN,
    lng: hasCoords ? (row.lng as number) : Number.NaN,
    img: row.image_url || images[0] || '',
    images: images.length ? images : undefined,
    goingCount: 0,
    url: row.source_url,
    artists: [],
    tiers: mapTiers(row.tiers, currency),
    description: row.description || undefined,
    startAt: startIso,
    endAt: endIso || undefined,
    source: row.source,
    host: row.host || undefined,
    address: row.address || undefined,
    currency,
    country: row.country || undefined,
    placeId: row.place_id || undefined,
    priceMin: priceMin != null && !isNaN(priceMin) ? priceMin : null,
    tags: Array.isArray(row.tags) ? row.tags : []
  };
}

/* ------------------------------------------------------------------ */
/* Prices                                                              */
/* ------------------------------------------------------------------ */

/** Cheapest known, still-purchasable price for an event (null = unknown). */
export function getEventMinPrice(e: EventItem): number | null {
  const prices = (e.tiers || [])
    .filter(t => t.status !== 'sold_out' && t.status !== 'soldout' && typeof t.priceValue === 'number')
    .map(t => t.priceValue as number);
  if (prices.length) return Math.min(...prices);
  if (typeof e.priceMin === 'number') return e.priceMin;
  return null;
}

/** Label for badges: "Free", "From KES 500", "KES 500" or "See event page". */
export function getEventPriceLabel(e: EventItem): string {
  const min = getEventMinPrice(e);
  const currency = e.currency || 'KES';
  if (min == null) {
    // legacy / merchant-created events keep their own string prices
    if (e.tiers && e.tiers.length > 0 && e.tiers[0].price) {
      return e.tiers.length > 1 ? `From ${e.tiers[0].price}` : e.tiers[0].price;
    }
    return 'See event page';
  }
  if (min === 0) return 'Free';
  const priced = (e.tiers || []).filter(t => typeof t.priceValue === 'number');
  const distinct = new Set(priced.map(t => t.priceValue)).size;
  return distinct > 1 ? `From ${formatMoney(min, currency)}` : formatMoney(min, currency);
}

export type EventPriceFilter = 'all' | 'free' | 'under1k' | '1k-3k' | '3k+';

export const EVENT_PRICE_FILTERS: { id: EventPriceFilter; label: string }[] = [
  { id: 'all', label: 'Any price' },
  { id: 'free', label: 'Free' },
  { id: 'under1k', label: 'Under 1,000' },
  { id: '1k-3k', label: '1,000 – 3,000' },
  { id: '3k+', label: '3,000+' }
];

export function matchesPriceFilter(e: EventItem, f: string): boolean {
  if (f === 'all') return true;
  const min = getEventMinPrice(e);
  if (min == null) return false;
  if (f === 'free') return min === 0;
  // numeric buckets are KES; other currencies are never forced into them
  if ((e.currency || 'KES') !== 'KES') return false;
  if (f === 'under1k') return min > 0 && min < 1000;
  if (f === '1k-3k') return min >= 1000 && min <= 3000;
  if (f === '3k+') return min > 3000;
  return true;
}

/* ------------------------------------------------------------------ */
/* Dates (all calculated in Nairobi time)                              */
/* ------------------------------------------------------------------ */

const dayFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: EVENT_TZ, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short'
});
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Whole-day number (days since epoch) for the Nairobi calendar date of `d`. */
export function nairobiDayNumber(d: Date): number {
  const p: Record<string, string> = {};
  for (const x of dayFmt.formatToParts(d)) p[x.type] = x.value;
  return Math.floor(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86400000);
}

function nairobiWeekday(d: Date): number {
  const w = dayFmt.formatToParts(d).find(x => x.type === 'weekday')?.value || 'Sun';
  return Math.max(0, WEEKDAYS.indexOf(w));
}

export type EventDateFilter = 'all' | 'today' | 'tomorrow' | 'weekend' | 'week' | 'month';

export const EVENT_DATE_FILTERS: { id: EventDateFilter; label: string }[] = [
  { id: 'all', label: 'Any date' },
  { id: 'today', label: 'Today' },
  { id: 'tomorrow', label: 'Tomorrow' },
  { id: 'weekend', label: 'This weekend' },
  { id: 'week', label: 'Next 7 days' },
  { id: 'month', label: 'This month' }
];

function dateRange(filter: string, now: Date): [number, number] | null {
  const today = nairobiDayNumber(now);
  const wd = nairobiWeekday(now);
  switch (filter) {
    case 'today': return [today, today];
    case 'tomorrow': return [today + 1, today + 1];
    case 'week': return [today, today + 6];
    case 'weekend': {
      if (wd === 0) return [today - 1, today];
      if (wd === 6) return [today, today + 1];
      const sat = today + (6 - wd);
      return [sat, sat + 1];
    }
    case 'month': {
      const p: Record<string, string> = {};
      for (const x of dayFmt.formatToParts(now)) p[x.type] = x.value;
      const y = Number(p.year), m = Number(p.month);
      const last = Math.floor(Date.UTC(y, m, 0) / 86400000);
      return [today, last];
    }
    default: return null;
  }
}

function eventDayBounds(e: EventItem): [number, number] | null {
  if (!e.startAt) return null;
  const s = new Date(e.startAt);
  if (isNaN(s.getTime())) return null;
  const first = nairobiDayNumber(s);
  let last = first;
  if (e.endAt) {
    const en = new Date(e.endAt);
    if (!isNaN(en.getTime())) last = Math.max(first, nairobiDayNumber(en));
  }
  return [first, last];
}

export function matchesDateFilter(e: EventItem, filter: string, now: Date = new Date()): boolean {
  if (filter === 'all') return true;
  const range = dateRange(filter, now);
  const bounds = eventDayBounds(e);
  if (!range || !bounds) return false;
  return bounds[0] <= range[1] && bounds[1] >= range[0];
}

export function isHappeningToday(e: EventItem, now: Date = new Date()): boolean {
  return matchesDateFilter(e, 'today', now);
}

/** True while the event is still upcoming or in progress. */
export function isUpcoming(e: EventItem, now: Date = new Date()): boolean {
  const nowMs = now.getTime();
  const endMs = parseEventTimestamp(e.endAt, true);
  if (!e.startAt) return endMs != null ? endMs >= nowMs : true;

  const startMs = parseEventTimestamp(e.startAt, false);
  if (endMs != null) return endMs >= nowMs;
  if (startMs == null) return true;

  // Date-only start values remain upcoming through the end of that Nairobi day.
  if (DATE_ONLY_RE.test(String(e.startAt).trim())) {
    const endOfDayMs = parseEventTimestamp(e.startAt, true);
    if (endOfDayMs != null) return endOfDayMs >= nowMs;
  }
  return startMs + 6 * 3600 * 1000 >= nowMs;
}

export function compareByStart(a: EventItem, b: EventItem): number {
  const ta = a.startAt ? new Date(a.startAt).getTime() : Number.MAX_SAFE_INTEGER;
  const tb = b.startAt ? new Date(b.startAt).getTime() : Number.MAX_SAFE_INTEGER;
  return ta - tb;
}

/* ------------------------------------------------------------------ */
/* Categories + search                                                 */
/* ------------------------------------------------------------------ */

export type EventCategoryFilter =
  | 'all' | 'online' | 'nightlife' | 'music' | 'arts' | 'food' | 'sports' | 'tech' | 'community' | 'learn' | 'cinema';

export const EVENT_CATEGORY_FILTERS: { id: EventCategoryFilter; label: string; icon: string }[] = [
  { id: 'all', label: 'All', icon: 'all' },
  { id: 'online', label: 'Online Events', icon: 'online' },
  { id: 'nightlife', label: 'Parties & Nightlife', icon: 'nightlife' },
  { id: 'music', label: 'Live Music', icon: 'music' },
  { id: 'arts', label: 'Arts & Culture', icon: 'arts' },
  { id: 'food', label: 'Food & Drink', icon: 'food' },
  { id: 'sports', label: 'Sports & Fitness', icon: 'sports' },
  { id: 'tech', label: 'Tech & Business', icon: 'tech' },
  { id: 'community', label: 'Community & Family', icon: 'community' },
  { id: 'learn', label: 'Workshops & Learning', icon: 'learn' },
  { id: 'cinema', label: 'Cinema', icon: 'cinema' }
];

export function formatEventCategorySlug(slug: string, labelMap?: Map<string, string>): string {
  const clean = String(slug || '').trim();
  if (!clean) return '';
  const hit = labelMap?.get(clean.toLowerCase());
  if (hit) return hit;
  return titleCase(clean);
}

/** Category chip labels strictly from event.categories (mapped via event_categories labels when available). */
export function getEventCategoryLabels(
  e: Pick<EventItem, 'categories'>,
  labelMap?: Map<string, string>,
): string[] {
  const cats = Array.isArray(e.categories) ? e.categories : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const slug of cats) {
    const label = formatEventCategorySlug(slug, labelMap);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

export function eventMatchesCategory(e: EventItem, f: string): boolean {
  const slug = String(f || '').trim().toLowerCase();
  if (!slug || slug === 'all') return true;
  if (slug === 'online' && isOnlineEvent(e)) return true;
  const cats = Array.isArray(e.categories) ? e.categories.map(c => String(c || '').trim().toLowerCase()).filter(Boolean) : [];
  if (cats.length > 0) {
    return cats.includes(slug);
  }
  // Legacy fallback only for user-created local events saved before categories[] existed
  switch (slug) {
    case 'nightlife': return e.category === 'nightlife';
    case 'music':
    case 'concerts': return e.category === 'concerts';
    case 'arts':
    case 'art': return e.category === 'art';
    case 'sports': return e.category === 'sports';
    case 'tech':
    case 'business': return e.category === 'tech';
    case 'cinema':
    case 'cinemas': return e.category === 'cinemas';
    default: return e.category === slug;
  }
}

export function eventMatchesSearch(e: EventItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    e.title, e.location, e.address, e.host, e.description, e.date, e.platform,
    isOnlineEvent(e) ? 'online virtual livestream remote' : '',
    ...(e.categories || []),
    ...(e.tags || []),
    ...(e.tiers || []).map(t => t.name),
    ...(e.artists || []).map(a => a.name)
  ].filter(Boolean).join(' ').toLowerCase();
  // "concerts" finds "concert" and the other way round; every word must still match
  return q.split(/\s+/).every(word => {
    if (hay.includes(word)) return true;
    const base = word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
    return hay.includes(base);
  });
}

export interface EventFilterState {
  query: string;
  category: string;
  price: string;
  date: string;
}

export function filterEvents(events: EventItem[], f: EventFilterState, now: Date = new Date()): EventItem[] {
  return events.filter(e =>
    isUpcoming(e, now) &&
    eventMatchesCategory(e, f.category) &&
    matchesPriceFilter(e, f.price) &&
    matchesDateFilter(e, f.date, now) &&
    eventMatchesSearch(e, f.query)
  );
}

export type EventSort = 'smart' | 'date' | 'price';

const BIG_VENUE_RE = /uhuru gardens|kasarani|ask arena|kicc|carnivore|masshouse|nyayo/i;

/**
 * Hidden ranking used for the default event order. Never shown to users.
 * Mirrors the feed_score in the database view public.external_events_feed.
 */
export function getEventRank(e: EventItem, now: number = Date.now()): number {
  const start = e.startAt ? new Date(e.startAt).getTime() : NaN;
  const price = getEventMinPrice(e);
  let score = 0;
  if (e.img) score += 25;
  if (price != null || (e.tiers && e.tiers.length > 0)) score += 15;
  if (e.tags?.includes('trending')) score += 50;
  if (BIG_VENUE_RE.test(e.location || '')) score += 15;
  if (price != null && price >= 3000) score += 10;
  if (e.source === 'ticketsasa' || e.source === 'ticketyetu') score += 5;
  if (!isNaN(start)) {
    const days = Math.floor((start - now) / 86400000);
    score += Math.max(0, 30 - days);
    if (start < now - 6 * 3600000) score -= 1000; // already over: sink to the bottom
  }
  return score;
}

export function sortEvents(events: EventItem[], by: EventSort): EventItem[] {
  const copy = [...events];
  if (by === 'smart') {
    const now = Date.now();
    return copy.sort((a, b) => getEventRank(b, now) - getEventRank(a, now) || compareByStart(a, b));
  }
  if (by === 'price') {
    return copy.sort((a, b) => {
      const pa = getEventMinPrice(a), pb = getEventMinPrice(b);
      if (pa == null && pb == null) return compareByStart(a, b);
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pa - pb || compareByStart(a, b);
    });
  }
  return copy.sort(compareByStart);
}

/* ------------------------------------------------------------------ */
/* Map / venue helpers (rows have no lat/lng yet → geocode on demand)  */
/* ------------------------------------------------------------------ */

export function hasEventCoords(e: Pick<EventItem, 'lat' | 'lng'>): boolean {
  return Number.isFinite(e.lat) && Number.isFinite(e.lng);
}

export function eventVenueQuery(e: EventItem): string {
  const base = e.address || e.location;
  return /kenya|uganda|tanzania|rwanda/i.test(base) ? base : `${base}, Nairobi, Kenya`;
}

export function eventGoogleMapsUrl(e: EventItem): string {
  const q = encodeURIComponent(eventVenueQuery(e));
  return `https://www.google.com/maps/search/?api=1&query=${q}${e.placeId ? `&query_place_id=${encodeURIComponent(e.placeId)}` : ''}`;
}

const GEO_CACHE_KEY = 'rada_geocode_cache_v1';

function readGeoCache(): Record<string, { lat: number; lng: number } | null> {
  try { return JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || '{}') || {}; } catch { return {}; }
}

/** Resolves coordinates: stored lat/lng first, then a cached/OpenStreetMap lookup of the venue. */
export async function resolveEventCoords(e: EventItem): Promise<{ lat: number; lng: number } | null> {
  if (hasEventCoords(e)) return { lat: e.lat, lng: e.lng };
  if (isOnlineEvent(e)) return null;
  const query = eventVenueQuery(e);
  const cache = readGeoCache();
  if (query in cache) return cache[query];
  const tryQuery = async (q: string) => {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error('geocode failed');
    const json = await res.json();
    if (Array.isArray(json) && json[0]) return { lat: Number(json[0].lat), lng: Number(json[0].lon) };
    return null;
  };
  try {
    let hit = await tryQuery(query);
    if (!hit && e.location && e.location !== e.address) {
      hit = await tryQuery(/kenya/i.test(e.location) ? e.location : `${e.location}, Nairobi, Kenya`);
    }
    cache[query] = hit;
    try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache)); } catch { /* storage full */ }
    return hit;
  } catch {
    return null; // network error – do not cache so we retry next time
  }
}

/* ------------------------------------------------------------------ */
/* Calendar helpers (real "today", per-day matching)                   */
/* ------------------------------------------------------------------ */

/** Today's Nairobi calendar date: month is 0-based like Date. */
export function getTodayParts(now: Date = new Date()): { year: number; month: number; day: number } {
  const p: Record<string, string> = {};
  for (const x of dayFmt.formatToParts(now)) p[x.type] = x.value;
  return { year: Number(p.year), month: Number(p.month) - 1, day: Number(p.day) };
}

export function isRealToday(year: number, month0: number, day: number, now: Date = new Date()): boolean {
  const t = getTodayParts(now);
  return t.year === year && t.month === month0 && t.day === day;
}

/**
 * Does a live event fall on this calendar day (multi-day events count on every day)?
 * Returns null when the event has no startAt (merchant-created events) so callers can fall back to string matching.
 */
export function eventOccursOnDay(e: EventItem, year: number, month0: number, day: number): boolean | null {
  const bounds = eventDayBounds(e);
  if (!bounds) return null;
  const target = Math.floor(Date.UTC(year, month0, day) / 86400000);
  return bounds[0] <= target && target <= bounds[1];
}
