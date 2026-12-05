import type { BusinessOffer, OfferCategory, SpotItem } from '../types.ts';
import { getSpotCategoryAccent } from './spotAccentTheme.ts';

export interface OfferVisualAccent {
  id: string;
  label: string;
  color: string;
  textOn: string;
  gradient: string;
  kind: 'food' | 'drinks' | 'tickets' | 'apparel' | 'deals' | 'spot';
}

const OFFER_ACCENT_MAP: Record<string, OfferVisualAccent> = {
  food: {
    id: 'food',
    label: 'Food',
    color: '#D95338',
    textOn: '#FFFFFF',
    gradient: 'linear-gradient(135deg, #D95338 0%, #7C2415 100%)',
    kind: 'food',
  },
  drinks: {
    id: 'drinks',
    label: 'Drinks',
    color: '#6D358A',
    textOn: '#FFFFFF',
    gradient: 'linear-gradient(135deg, #6D358A 0%, #311442 100%)',
    kind: 'drinks',
  },
  tickets: {
    id: 'tickets',
    label: 'Tickets',
    color: '#2563EB',
    textOn: '#FFFFFF',
    gradient: 'linear-gradient(135deg, #2563EB 0%, #172554 100%)',
    kind: 'tickets',
  },
  apparel: {
    id: 'apparel',
    label: 'Apparel',
    color: '#BE185D',
    textOn: '#FFFFFF',
    gradient: 'linear-gradient(135deg, #BE185D 0%, #500724 100%)',
    kind: 'apparel',
  },
  'special deals': {
    id: 'special_deals',
    label: 'Special Deals',
    color: '#C25E00',
    textOn: '#FFFFFF',
    gradient: 'linear-gradient(135deg, #E0533C 0%, #7C2D12 100%)',
    kind: 'deals',
  },
};

export function getOfferVisualAccent(category?: string | null): OfferVisualAccent {
  const raw = String(category || '').trim();
  const key = raw.toLowerCase();
  if (key && OFFER_ACCENT_MAP[key]) return OFFER_ACCENT_MAP[key];
  if (key.includes('drink') || key.includes('bar') || key.includes('cocktail')) return OFFER_ACCENT_MAP.drinks;
  if (key.includes('food') || key.includes('dining') || key.includes('brunch') || key.includes('restaurant')) return OFFER_ACCENT_MAP.food;
  if (key.includes('ticket') || key.includes('event') || key.includes('pass')) return OFFER_ACCENT_MAP.tickets;
  if (key.includes('apparel') || key.includes('fashion') || key.includes('merch')) return OFFER_ACCENT_MAP.apparel;
  if (raw) {
    const spotAcc = getSpotCategoryAccent(raw);
    if (spotAcc) {
      return {
        id: spotAcc.id,
        label: raw,
        color: spotAcc.color,
        textOn: spotAcc.textOn,
        gradient: spotAcc.gradient,
        kind: 'spot',
      };
    }
  }
  return OFFER_ACCENT_MAP['special deals'];
}

export function safePosterUrl(raw?: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(s)) return s;
  return '';
}

export function safeExternalUrl(raw?: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (/^(javascript|data|vbscript|file):/i.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) && s.includes('.')) return `https://${s}`;
  return '';
}

export function mapOfferRow(row: any): BusinessOffer & { status?: string } {
  const d = (row && typeof row.data === 'object' && row.data !== null) ? row.data : (row || {});
  const posterUrl = safePosterUrl(
    d.posterUrl ?? d.poster_url ?? d.imageUrl ?? d.image_url ?? d.img ?? ''
  );
  const area = String(
    d.area ?? row?.area ?? d.neighborhood ?? d.location ?? d.venue ?? ''
  ).trim();
  const venue = String(d.venue ?? '').trim() || undefined;
  const location = String(d.location ?? row?.area ?? d.area ?? '').trim() || undefined;
  const discount = String(d.discount ?? d.highlight ?? '').trim();
  const businessName = String(d.businessName ?? d.business_name ?? d.venue ?? '').trim();
  const title = String(d.title ?? row?.title ?? 'Special Offer').trim();
  const description = String(d.description ?? row?.description ?? '').trim();

  return {
    id: String(d.id ?? row?.id ?? ''),
    businessId: String(d.businessId ?? d.business_id ?? row?.business_id ?? ''),
    businessName,
    businessCategory: (d.businessCategory ?? d.business_category ?? 'hospitality') as BusinessOffer['businessCategory'],
    title,
    description,
    category: (d.category || 'Special Deals') as OfferCategory,
    discount,
    highlight: String(d.highlight ?? discount).trim() || undefined,
    posterUrl: posterUrl || undefined,
    validUntil: typeof (d.validUntil ?? d.valid_until) === 'string' ? String(d.validUntil ?? d.valid_until).trim() : undefined,
    actionUrl: safeExternalUrl(d.actionUrl ?? d.action_url) || undefined,
    bookingUrl: safeExternalUrl(d.bookingUrl ?? d.booking_url ?? d.actionUrl ?? d.action_url) || undefined,
    createdAt: String(d.createdAt ?? d.created_at ?? row?.created_at ?? '').trim() || undefined,
    endsAt: typeof (d.endsAt ?? d.ends_at) === 'string' ? String(d.endsAt ?? d.ends_at).trim() : undefined,
    startsAt: typeof (d.startsAt ?? d.starts_at) === 'string' ? String(d.startsAt ?? d.starts_at).trim() : undefined,
    startTime: typeof (d.startTime ?? d.start_time) === 'string' ? String(d.startTime ?? d.start_time).trim() : undefined,
    endTime: typeof (d.endTime ?? d.end_time) === 'string' ? String(d.endTime ?? d.end_time).trim() : undefined,
    daysOfWeek: Array.isArray(d.daysOfWeek) ? d.daysOfWeek : undefined,
    maxRedemptions: typeof d.maxRedemptions === 'number' ? d.maxRedemptions : undefined,
    terms: typeof d.terms === 'string' ? d.terms.trim() || undefined : undefined,
    venue,
    area: area || undefined,
    location,
    spotId: d.spotId ?? d.spot_id ?? undefined,
    audience: typeof d.audience === 'string' ? d.audience.trim() || undefined : undefined,
    contactPhone: typeof (d.contactPhone ?? d.contact_phone) === 'string' ? String(d.contactPhone ?? d.contact_phone).trim() || undefined : undefined,
    ...(row?.status ? { status: String(row.status) } : {}),
  };
}

/**
 * Parses an expiry string into epoch milliseconds.
 * Returns null for empty strings or recurring human schedule labels without a concrete year/date.
 */
export function parseOfferExpiryMs(raw?: string | null, fallbackEndTime?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // Date-only ISO: YYYY-MM-DD
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    const hm = fallbackEndTime ? /^(\d{1,2}):(\d{2})/.exec(fallbackEndTime.trim()) : null;
    const d = hm
      ? new Date(year, month, day, Number(hm[1]), Number(hm[2]), 59, 999)
      : new Date(year, month, day, 23, 59, 59, 999);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }

  // ISO datetime or date+time with explicit 4-digit year
  if (/^\d{4}-\d{2}-\d{2}[T\s]\d{1,2}:\d{2}/.test(s)) {
    const ms = Date.parse(s);
    return Number.isNaN(ms) ? null : ms;
  }

  // Only attempt free-form parsing when an explicit 4-digit year is present
  if (!/\b(19|20)\d{2}\b/.test(s)) return null;

  const cleaned = s.replace(/^(until|valid\s*(until|thru|through)|ends?)\s*[:\-]?\s*/i, '').trim();
  const parsed = Date.parse(cleaned);
  if (Number.isNaN(parsed)) return null;

  const hasExplicitTime = /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(am|pm)\b/i.test(cleaned);
  if (hasExplicitTime) return parsed;

  const d = new Date(parsed);
  const hm = fallbackEndTime ? /^(\d{1,2}):(\d{2})/.exec(fallbackEndTime.trim()) : null;
  if (hm) {
    d.setHours(Number(hm[1]), Number(hm[2]), 59, 999);
  } else {
    d.setHours(23, 59, 59, 999);
  }
  return d.getTime();
}

export function isOfferExpired(
  offer: Pick<BusinessOffer, 'endsAt' | 'validUntil' | 'endTime'>,
  now: Date = new Date()
): boolean {
  const nowMs = now.getTime();
  const endsMs = parseOfferExpiryMs(offer.endsAt, offer.endTime);
  if (endsMs !== null && endsMs < nowMs) return true;

  const validMs = parseOfferExpiryMs(offer.validUntil, offer.endTime);
  if (validMs !== null && validMs < nowMs) return true;

  return false;
}

export function isOfferActive(
  offer: BusinessOffer & { status?: string },
  now: Date = new Date()
): boolean {
  if (!offer) return false;
  if (offer.status && offer.status !== 'published') return false;
  return !isOfferExpired(offer, now);
}

const fmtClock = (t?: string): string => {
  if (!t) return '';
  const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
  if (!m) return t.trim();
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return t.trim();
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${hh >= 12 ? 'PM' : 'AM'}`;
};

const fmtDatePart = (iso?: string): { day: string; time: string } => {
  if (!iso) return { day: '', time: '' };
  const s = iso.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    const d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    if (Number.isNaN(d.getTime())) return { day: s, time: '' };
    return {
      day: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      time: '',
    };
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return { day: s, time: '' };
  const hasTime = /[T\s]\d{1,2}:\d{2}/.test(s);
  return {
    day: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
    time: hasTime
      ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
      : '',
  };
};

export function formatOfferTimeRange(
  offer: Pick<BusinessOffer, 'startsAt' | 'endsAt' | 'startTime' | 'endTime' | 'validUntil' | 'daysOfWeek'>
): string {
  const startD = fmtDatePart(offer.startsAt);
  const endD = fmtDatePart(offer.endsAt);
  const startClock = offer.startTime ? fmtClock(offer.startTime) : startD.time;
  const endClock = offer.endTime ? fmtClock(offer.endTime) : endD.time;

  const timeRange =
    startClock && endClock
      ? `${startClock} – ${endClock}`
      : startClock
        ? `Starts ${startClock}`
        : endClock
          ? `Ends ${endClock}`
          : '';

  const dateRange =
    startD.day && endD.day
      ? startD.day === endD.day
        ? startD.day
        : `${startD.day} – ${endD.day}`
      : startD.day && endD.day === ''
        ? `From ${startD.day}`
        : endD.day
          ? `Until ${endD.day}`
          : '';

  const combined = [dateRange, timeRange].filter(Boolean).join(' · ');
  if (combined) return combined;
  if (offer.validUntil) return offer.validUntil;
  return '';
}

export function findSpotForOffer(offer: BusinessOffer, spots: SpotItem[]): SpotItem | undefined {
  if (!spots || spots.length === 0) return undefined;
  if (offer.spotId !== undefined && offer.spotId !== null && String(offer.spotId).trim() !== '') {
    const byId = spots.find((s) => String(s.id) === String(offer.spotId));
    if (byId) return byId;
  }

  const offerBizId = String(offer.businessId || '').trim();
  if (offerBizId) {
    const byBiz = spots.find((s) => s.businessId && String(s.businessId) === offerBizId);
    if (byBiz) return byBiz;
  }

  const candidates = [offer.venue, offer.businessName]
    .map((v) => String(v || '').toLowerCase().trim())
    .filter(Boolean);

  if (candidates.length === 0) return undefined;

  return spots.find((s) => {
    const spotTitle = String(s.title || '').toLowerCase().trim();
    if (!spotTitle) return false;
    return candidates.some(
      (c) => spotTitle === c || (c.length >= 4 && spotTitle.includes(c)) || (spotTitle.length >= 4 && c.includes(spotTitle))
    );
  });
}
