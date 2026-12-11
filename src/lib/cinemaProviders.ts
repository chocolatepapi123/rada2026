// Single source of truth shared by the seed script AND the UI.
// Keep this file free of browser/Vite-only imports so `tsx` can load it.

export interface ProviderInfo {
  id: string;
  label: string;         // "Anga Cinemas"
  short: string;         // "Anga"
  color: string;         // accent used for chips / buttons
  textColor: string;
  bookLabel: string;     // CTA text
  hint: string;          // one line telling the user what happens when they tap
  hasShowtimes: boolean; // true = individual showtimes are seeded with direct links
}

export const PROVIDERS: Record<string, ProviderInfo> = {
  anga: {
    id: 'anga', label: 'Anga Cinemas', short: 'Anga',
    color: '#E11D48', textColor: '#FFFFFF',
    bookLabel: 'Book on Anga',
    hint: 'Each time opens Anga’s seat picker directly.',
    hasShowtimes: true,
  },
  century: {
    id: 'century', label: 'Century Cinemax', short: 'Century',
    color: '#DA532C', textColor: '#FFFFFF',
    bookLabel: 'Book on Century Cinemax',
    hint: 'Opens the film at your cinema. Pick date & time there, pay with M-Pesa.',
    hasShowtimes: false,
  },
  kenyabuzz: {
    id: 'kenyabuzz', label: 'KenyaBuzz', short: 'KenyaBuzz',
    color: '#CA1B37', textColor: '#FFFFFF',
    bookLabel: 'Book on KenyaBuzz',
    hint: 'Opens KenyaBuzz ticketing for this film.',
    hasShowtimes: false,
  },
  unseen: {
    id: 'unseen', label: 'Unseen Nairobi', short: 'Unseen',
    color: '#111827', textColor: '#FFFFFF',
    bookLabel: 'Showtimes (Mookh)',
    hint: 'Independent rooftop cinema. Details and booking are on Mookh.',
    hasShowtimes: false,
  },
  westgate: {
    id: 'westgate', label: 'Westgate Cinema', short: 'Westgate',
    color: '#0F766E', textColor: '#FFFFFF',
    bookLabel: 'Showtimes (Westgate)',
    hint: 'Opens Westgate Cinema showtimes and seat booking in Westlands.',
    hasShowtimes: true,
  },
  gig: {
    id: 'gig', label: 'GiG Cinema', short: 'GiG',
    color: '#1D4ED8', textColor: '#FFFFFF',
    bookLabel: 'View on GiG',
    hint: 'Opens Century Cinemax showtimes and M-Pesa booking via GiG.',
    hasShowtimes: false,
  },
  visitnairobi: {
    id: 'visitnairobi', label: 'Visit Nairobi Films', short: 'Visit Nairobi',
    color: '#047857', textColor: '#FFFFFF',
    bookLabel: 'Film details & showtimes',
    hint: 'Opens the Nairobi cinema guide and booking links.',
    hasShowtimes: false,
  },
  mydorpie: {
    id: 'mydorpie', label: 'MyDorpie Cinemas', short: 'MyDorpie',
    color: '#B45309', textColor: '#FFFFFF',
    bookLabel: 'Cinema schedule',
    hint: 'Opens Kenyan cinema directory and box-office details.',
    hasShowtimes: false,
  },
};

export const GENERIC_PROVIDER: ProviderInfo = {
  id: 'other', label: 'Cinema', short: 'Cinema',
  color: '#2D6A4F', textColor: '#FFFFFF',
  bookLabel: 'View showtimes', hint: 'Opens the cinema page.', hasShowtimes: false,
};

export const providerOf = (id?: string): ProviderInfo =>
  (id && PROVIDERS[id]) || GENERIC_PROVIDER;

/** venue_key → display label (this label is what search and area-matching see). */
export const VENUE_LABELS: Record<string, string> = {
  century_garden_city: 'Century Cinemax Garden City',
  century_sarit: 'Century Cinemax Sarit',
  century_junction: 'Century Cinemax Junction',
  century_two_rivers: 'Century Cinemax Two Rivers',
  anga_diamond: 'Anga Diamond Plaza',
  anga_panari: 'Anga Sky Panari',
  anga_cbd: 'Anga CBD',
  unseen: 'Unseen Nairobi (Yaya Centre)',
  westgate: 'Westgate Cinema (Westgate Mall)',
  prestige: 'Prestige Plaza Cinema (Ngong Rd)',
  '20th_century': '20th Century IMAX (CBD)',
  nyali: 'Nyali Cinemax (Mombasa)',
  megacity: 'Mega City Cinema (Kisumu)',
};

export interface Area {
  id: string;
  label: string;
  keywords: string[];
  coords: { lat: number; lng: number };
}

/** Area filter. A venue belongs to the first area whose keyword appears in its label. */
export const AREAS: Area[] = [
  { id: 'sarit', label: 'Sarit Centre', keywords: ['sarit'], coords: { lat: -1.2635, lng: 36.8028 } },
  { id: 'westgate', label: 'Westgate', keywords: ['westgate'], coords: { lat: -1.2582, lng: 36.8041 } },
  { id: 'two_rivers', label: 'Two Rivers', keywords: ['two rivers'], coords: { lat: -1.2057, lng: 36.7745 } },
  { id: 'garden_city', label: 'Garden City', keywords: ['garden city'], coords: { lat: -1.2322, lng: 36.8778 } },
  { id: 'junction', label: 'Junction Mall', keywords: ['junction'], coords: { lat: -1.2989, lng: 36.7618 } },
  { id: 'prestige', label: 'Prestige Plaza', keywords: ['prestige'], coords: { lat: -1.2982, lng: 36.7865 } },
  { id: 'diamond', label: 'Diamond Plaza', keywords: ['diamond'], coords: { lat: -1.2585, lng: 36.8145 } },
  { id: 'cbd', label: 'Nairobi CBD', keywords: ['anga cbd', '20th century'], coords: { lat: -1.2857, lng: 36.8202 } },
  { id: 'panari', label: 'Panari Sky', keywords: ['panari'], coords: { lat: -1.3288, lng: 36.8533 } },
  { id: 'yaya', label: 'Unseen / Yaya', keywords: ['unseen', 'yaya'], coords: { lat: -1.2937, lng: 36.7878 } },
];

export const areaOf = (venueLabel: string): Area | undefined => {
  const l = venueLabel.toLowerCase();
  return AREAS.find(a => a.keywords.some(k => l.includes(k)));
};

// ---------------------------------------------------------------------
// Title normalisation: "Dune: Part Three -2D IMAX" and "Dune: Part Three"
// become the same key, so one film = one card across all providers.
// ---------------------------------------------------------------------
const FORMAT_WORDS = /\b(?:dolby\s+atmos|imax|3d|2d|4dx|atmos|screenx|vip|subbed|dubbed|hindi|encore)\b/gi;

export function titleKey(title: string): string {
  return cleanMovieTitle(title)
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(FORMAT_WORDS, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function detectFormat(...hints: (string | undefined)[]): '2D' | '3D' | 'IMAX' {
  const s = hints.filter(Boolean).join(' ').toLowerCase();
  if (/imax/.test(s)) return 'IMAX';
  if (/3d/.test(s)) return '3D';
  return '2D';
}

const MONTH_NAME = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const WEEKDAY_PREFIX = '(?:(?:mon|tue(?:s)?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\\s+)?';
const SEP_OR_SPACE = '(?:[-:|·•–—,/]+\\s*|\\s+(?=\\S))';

const LEADING_DATE_PATTERNS: RegExp[] = [
  // e.g. "2026-12-05 - Title", "2026/12/05: Title", "05/12/2026 Title"
  /^\s*(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\s*(?:[-:|·•–—,]+\s*|\s+(?=\S))/,
  // e.g. "15 Jan 2027 Children of Blood", "Fri, 5th Dec 2026 - Title", "5 Dec Title"
  new RegExp(`^\\s*${WEEKDAY_PREFIX}\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_NAME}(?:,?\\s+\\d{4})?\\s*${SEP_OR_SPACE}`, 'i'),
  // e.g. "Dec 18, 2026 Dune: Part Three", "Fri, Dec 5: Title", "Dec 5 Title"
  new RegExp(`^\\s*${WEEKDAY_PREFIX}${MONTH_NAME}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\s*${SEP_OR_SPACE}`, 'i'),
  // e.g. "Jan 2027 - Title" or "Jan 2027 Title"
  new RegExp(`^\\s*${MONTH_NAME}\\s+\\d{4}\\s*${SEP_OR_SPACE}`, 'i'),
  // e.g. "Today - Title" or "Tomorrow: Title"
  /^\s*(?:today|tomorrow|tonight)\s*[-:|·•–—]+\s*/i,
];

/** Ensures a movie title starts with the film's name rather than a scraped show-date prefix. */
export function cleanMovieTitle(rawTitle?: string | null): string {
  const original = String(rawTitle || '').trim();
  if (!original) return '';
  let out = original;
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const re of LEADING_DATE_PATTERNS) {
      const next = out.replace(re, '').trim();
      if (next && next !== out) {
        out = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out || original;
}

/** Formats "YYYY-MM-DD" as "Today", "Tomorrow", or "Fri, 5 Dec". */
export function formatCinemaShortDate(isoDate?: string | null): string {
  if (!isoDate) return '';
  const m = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(isoDate).trim();
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime())) return String(isoDate).trim();
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const tmr = new Date(now);
  tmr.setDate(tmr.getDate() + 1);
  const tmrStr = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, '0')}-${String(tmr.getDate()).padStart(2, '0')}`;
  if (m[0] === todayStr) return 'Today';
  if (m[0] === tmrStr) return 'Tomorrow';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

