export interface PlaceSelection {
  name: string;
  subtitle: string;
  district: string | null;
  lat: number;
  lng: number;
  osm_id: string | number | null;
}

export const NAIROBI_CENTER = { lat: -1.2864, lng: 36.8172 };
export const KENYA_BBOX = '33.9,-4.7,41.9,5.0';
const PHOTON_MIN_INTERVAL_MS = 1000;

const searchCache = new Map<string, PlaceSelection[]>();
let lastNetworkAt = 0;

export function buildGoogleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

export function clearPhotonCacheForTests(): void {
  searchCache.clear();
  lastNetworkAt = 0;
}

export function formatPhotonFeature(feature: any): PlaceSelection | null {
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const props = feature?.properties || {};
  const rawName =
    props.name ||
    props.street ||
    props.district ||
    props.suburb ||
    props.locality ||
    props.city ||
    props.state ||
    '';
  const name = String(rawName).trim();
  if (!name) return null;

  const districtRaw = props.district || props.suburb || props.locality || props.city || '';
  const district = String(districtRaw).trim() || null;

  const parts: string[] = [];
  const addPart = (val?: unknown) => {
    const s = typeof val === 'string' ? val.trim() : '';
    if (!s) return;
    if (s.toLowerCase() === name.toLowerCase()) return;
    if (parts.some((p) => p.toLowerCase() === s.toLowerCase())) return;
    parts.push(s);
  };

  const districtOrSuburb = props.district || props.suburb || props.locality;
  if (districtOrSuburb) {
    addPart(districtOrSuburb);
  } else {
    addPart(props.street);
  }
  addPart(props.city);
  if (!props.city) {
    addPart(props.state);
  }
  if (parts.length === 0) {
    addPart(props.street);
    addPart(props.locality);
    addPart(props.state);
  }

  const rawOsm = props.osm_id;
  const osm_id =
    typeof rawOsm === 'number' || typeof rawOsm === 'string'
      ? rawOsm
      : null;

  return {
    name,
    subtitle: parts.join(', '),
    district,
    lat,
    lng,
    osm_id,
  };
}

export function parsePhotonFeatures(payload: any, limit = 8): PlaceSelection[] {
  const features = Array.isArray(payload?.features) ? payload.features : [];
  const seen = new Set<string>();
  const out: PlaceSelection[] = [];
  for (const f of features) {
    const parsed = formatPhotonFeature(f);
    if (!parsed) continue;
    const dedupeKey = `${parsed.name.toLowerCase()}::${parsed.subtitle.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(parsed);
    if (out.length >= limit) break;
  }
  return out;
}

async function waitForRateSlot(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const waitMs = lastNetworkAt + PHOTON_MIN_INTERVAL_MS - now;
  if (waitMs > 0) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, waitMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  lastNetworkAt = Date.now();
}

export function buildPhotonSearchUrl(
  query: string,
  bias?: { lat: number; lng: number } | null
): string {
  const center =
    bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lng)
      ? bias
      : NAIROBI_CENTER;
  const params = new URLSearchParams({
    q: query.trim(),
    limit: '8',
    lang: 'en',
    lat: String(center.lat),
    lon: String(center.lng),
  });
  // Keep Kenya bbox readable without over-encoding commas unnecessarily
  return `https://photon.komoot.io/api/?${params.toString()}&bbox=${KENYA_BBOX}`;
}

export async function searchPhotonPlaces(
  query: string,
  opts?: {
    bias?: { lat: number; lng: number } | null;
    signal?: AbortSignal;
  }
): Promise<PlaceSelection[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const center =
    opts?.bias && Number.isFinite(opts.bias.lat) && Number.isFinite(opts.bias.lng)
      ? opts.bias
      : NAIROBI_CENTER;
  const cacheKey = `${trimmed.toLowerCase()}@${center.lat.toFixed(2)},${center.lng.toFixed(2)}`;
  const cached = searchCache.get(cacheKey);
  if (cached) return cached;

  await waitForRateSlot(opts?.signal);

  const url = buildPhotonSearchUrl(trimmed, center);
  const res = await fetch(url, { signal: opts?.signal });
  if (!res.ok) {
    throw new Error('Could not search places right now.');
  }
  const json = await res.json();
  const parsed = parsePhotonFeatures(json, 8);
  searchCache.set(cacheKey, parsed);
  return parsed;
}

export async function reversePhotonPlace(
  lat: number,
  lng: number,
  signal?: AbortSignal
): Promise<PlaceSelection> {
  await waitForRateSlot(signal);
  const url = `https://photon.komoot.io/reverse?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}`;
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error('Could not determine place name from your location.');
  }
  const json = await res.json();
  const hits = parsePhotonFeatures(json, 1);
  if (hits.length > 0) {
    return {
      ...hits[0],
      lat,
      lng,
    };
  }
  return {
    name: 'Current Location',
    subtitle: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    district: 'Current Location',
    lat,
    lng,
    osm_id: null,
  };
}
