// Hangouts: photos / short videos on a person's profile. No likes or comments.
// Drafts are private to the owner; published hangouts are visible to everyone signed in.
// Other people can only do hangout-specific things: join next time, plan it, save the spot, say hi.
import { supabase, isSupabaseConfigured } from './supabase';
import { isDemoMode } from './demoMode';
import { isSupportedImageFile, isSupportedVideoFile } from '../utils/mediaUtils';
import { getCachedBlockedIds } from './safety';
import { toHandle } from './cloudSync';
import { isStagingEnv } from './appEnv';

export type HangoutMediaKind = 'photo' | 'video';
export type HangoutStatus = 'draft' | 'published';

export interface HangoutMedia {
  id: string;
  kind: HangoutMediaKind;
  url: string;
  path: string;
  position: number;
  duration?: number | null;
}

export interface Hangout {
  id: string;
  userId: string;
  status: HangoutStatus;
  caption: string;
  spotId?: string | null;
  spotTitle?: string | null;
  placeName?: string | null;
  placeLat?: number | null;
  placeLng?: number | null;
  placeOsmId?: string | number | null;
  area?: string | null;
  happenedOn?: string | null; // YYYY-MM-DD
  createdAt: string;
  publishedAt?: string | null;
  media: HangoutMedia[];
}

export interface HangoutDraftInput {
  caption?: string;
  spotId?: string | null;
  spotTitle?: string | null;
  placeName?: string | null;
  placeLat?: number | null;
  placeLng?: number | null;
  placeOsmId?: string | number | null;
  area?: string | null;
  happenedOn?: string | null;
}

export interface SpotDiaryAuthor {
  id: string;
  handle: string;
  name: string;
  avatar: string;
  verified: boolean;
}

export interface SpotDiaryEntry extends Hangout {
  author: SpotDiaryAuthor;
}

export interface SpotDiaryPage {
  items: SpotDiaryEntry[];
  hasMore: boolean;
  error: string | null;
  requiresSignIn?: boolean;
}

export const HANGOUT_LIMITS = {
  maxMedia: 8,
  maxPhotoMb: 12,
  maxVideoMb: 50,
  maxVideoSeconds: 60,
  maxCaption: 280,
};

// Limits that depend on the person's plan come from the database (table plan_limits), so changing a
// number there changes the app with no new build. Until they load, the free-plan values are used.
export interface MyHangoutLimits {
  plan: string;
  liveLimit: number | null; // null = unlimited
  liveUsed: number;
  videoSeconds: number;
}
let myVideoSeconds = 30;
export const getHangoutVideoSeconds = () => myVideoSeconds;

export async function loadMyHangoutLimits(): Promise<MyHangoutLimits | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  try {
    const { data, error } = await supabase.rpc('my_plan_limits');
    if (error || !data) return null;
    const vs = Number(data.hangout_video_seconds?.limit);
    if (Number.isFinite(vs) && vs > 0) myVideoSeconds = Math.min(vs, HANGOUT_LIMITS.maxVideoSeconds);
    return {
      plan: String(data.plan || 'free'),
      liveLimit: data.hangouts_live?.limit ?? null,
      liveUsed: Number(data.hangouts_live?.used || 0),
      videoSeconds: myVideoSeconds,
    };
  } catch { return null; }
}

const BUCKET = 'hangout-media';
const LOCAL_HANGOUTS_KEY = 'rada_hangouts_local_v1';
const isLocalId = (id?: string) => !id || id.startsWith('demo-') || id.startsWith('showcase-') || id.startsWith('local-');
const ready = (uidOrId?: string) => Boolean(isSupabaseConfigured && supabase && !isDemoMode() && !isStagingEnv() && !isLocalId(uidOrId));

function readLocalHangouts(): Hangout[] {
  try {
    const raw = localStorage.getItem(LOCAL_HANGOUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalHangouts(items: Hangout[]): void {
  try {
    localStorage.setItem(LOCAL_HANGOUTS_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function seedDemoHangoutsFor(userId: string): Hangout[] {
  if (!userId.startsWith('demo-') && !userId.startsWith('showcase-')) return [];
  const d1 = new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10);
  const d2 = new Date(Date.now() - 24 * 86400000).toISOString().slice(0, 10);
  const d3 = new Date(Date.now() - 48 * 86400000).toISOString().slice(0, 10);
  const lower = userId.toLowerCase();

  if (lower.includes('mwende')) {
    return [
      {
        id: `local-ho-${userId}-1`,
        userId,
        status: 'published',
        caption: 'Early Saturday loops in Karura followed by iced matcha on the deck.',
        spotId: '2',
        spotTitle: 'Karura Forest Cafe',
        area: 'Karura, Nairobi',
        happenedOn: d1,
        createdAt: new Date(Date.now() - 8 * 86400000).toISOString(),
        publishedAt: new Date(Date.now() - 8 * 86400000).toISOString(),
        media: [{ id: `local-hm-${userId}-1`, kind: 'photo', url: 'https://images.unsplash.com/photo-1448375240586-882707db888b?w=800&auto=format&fit=crop', path: 'local/mw1.jpg', position: 0 }],
      },
      {
        id: `local-ho-${userId}-2`,
        userId,
        status: 'published',
        caption: 'Golden hour cocktails before the live DJ set picked up.',
        spotId: '1',
        spotTitle: 'The Alchemist Bar',
        area: 'Westlands, Nairobi',
        happenedOn: d2,
        createdAt: new Date(Date.now() - 24 * 86400000).toISOString(),
        publishedAt: new Date(Date.now() - 24 * 86400000).toISOString(),
        media: [{ id: `local-hm-${userId}-2`, kind: 'photo', url: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop', path: 'local/mw2.jpg', position: 0 }],
      },
    ];
  }

  if (lower.includes('tito') || lower.includes('brian') || lower.includes('dennis')) {
    return [
      {
        id: `local-ho-${userId}-1`,
        userId,
        status: 'published',
        caption: 'Sunday brunch platters and acoustic covers out on the courtyard.',
        spotId: '3',
        spotTitle: 'K1 Klub House',
        area: 'Parklands, Nairobi',
        happenedOn: d1,
        createdAt: new Date(Date.now() - 10 * 86400000).toISOString(),
        publishedAt: new Date(Date.now() - 10 * 86400000).toISOString(),
        media: [{ id: `local-hm-${userId}-1`, kind: 'photo', url: 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&auto=format&fit=crop', path: 'local/tb1.jpg', position: 0 }],
      },
      {
        id: `local-ho-${userId}-2`,
        userId,
        status: 'published',
        caption: 'Taco runs and street market plates with the crew on Friday night.',
        spotId: '4',
        spotTitle: 'Nairobi Street Kitchen',
        area: 'Westlands, Nairobi',
        happenedOn: d3,
        createdAt: new Date(Date.now() - 32 * 86400000).toISOString(),
        publishedAt: new Date(Date.now() - 32 * 86400000).toISOString(),
        media: [{ id: `local-hm-${userId}-2`, kind: 'photo', url: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&auto=format&fit=crop', path: 'local/tb2.jpg', position: 0 }],
      },
    ];
  }

  return [
    {
      id: `local-ho-${userId}-1`,
      userId,
      status: 'published',
      caption: 'Sundowners and Afrobeats above Westlands. Best golden hour energy.',
      spotId: '1',
      spotTitle: 'The Alchemist Bar',
      area: 'Westlands, Nairobi',
      happenedOn: d1,
      createdAt: new Date(Date.now() - 14 * 86400000).toISOString(),
      publishedAt: new Date(Date.now() - 14 * 86400000).toISOString(),
      media: [{ id: `local-hm-${userId}-1`, kind: 'photo', url: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop', path: 'local/1.jpg', position: 0 }],
    },
    {
      id: `local-ho-${userId}-2`,
      userId,
      status: 'published',
      caption: 'Morning hike through Karura and hot chai after.',
      spotId: '2',
      spotTitle: 'Karura Forest Cafe',
      area: 'Limuru Road, Nairobi',
      happenedOn: d2,
      createdAt: new Date(Date.now() - 40 * 86400000).toISOString(),
      publishedAt: new Date(Date.now() - 40 * 86400000).toISOString(),
      media: [{ id: `local-hm-${userId}-2`, kind: 'photo', url: 'https://images.unsplash.com/photo-1448375240586-882707db888b?w=800&auto=format&fit=crop', path: 'local/2.jpg', position: 0 }],
    },
    {
      id: `local-ho-${userId}-3`,
      userId,
      status: 'published',
      caption: 'Slow coffee and courtyard bites before heading home.',
      spotId: '4',
      spotTitle: 'Nairobi Street Kitchen',
      area: 'Westlands, Nairobi',
      happenedOn: d3,
      createdAt: new Date(Date.now() - 55 * 86400000).toISOString(),
      publishedAt: new Date(Date.now() - 55 * 86400000).toISOString(),
      media: [{ id: `local-hm-${userId}-3`, kind: 'photo', url: 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800&auto=format&fit=crop', path: 'local/3.jpg', position: 0 }],
    },
  ];
}

const rowToHangout = (r: any): Hangout => ({
  id: r.id,
  userId: r.user_id,
  status: r.status,
  caption: r.caption || '',
  spotId: r.spot_id,
  spotTitle: r.spot_title,
  placeName: r.place_name ?? null,
  placeLat: r.place_lat != null ? Number(r.place_lat) : null,
  placeLng: r.place_lng != null ? Number(r.place_lng) : null,
  placeOsmId: r.place_osm_id ?? null,
  area: r.area,
  happenedOn: r.happened_on,
  createdAt: r.created_at,
  publishedAt: r.published_at,
  media: ((r.hangout_media || []) as any[])
    .map((m) => ({ id: m.id, kind: m.kind, url: m.url, path: m.path, position: m.position ?? 0, duration: m.duration }))
    .sort((a, b) => a.position - b.position),
});

/**
 * A person's hangouts, newest first. Drafts only come back for the owner (the database enforces it too).
 * `drafts: 'only'` is for the "My drafts" list.
 */
export async function listHangouts(
  userId: string,
  opts: { drafts?: 'include' | 'only' | 'exclude' } = {}
): Promise<Hangout[]> {
  if (!userId) return [];
  const mode = opts.drafts || 'exclude';
  const readLocalList = () => {
    const local = readLocalHangouts().filter((h) => h.userId === userId);
    const all = local.length > 0 ? local : seedDemoHangoutsFor(userId);
    return all
      .filter((h) => (mode === 'only' ? h.status === 'draft' : mode === 'exclude' ? h.status === 'published' : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

  if (!ready(userId)) {
    return readLocalList();
  }
  let q = supabase
    .from('hangouts')
    .select('*, hangout_media(*)')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(60);
  if (mode === 'only') q = q.eq('status', 'draft');
  else if (mode === 'exclude') q = q.eq('status', 'published');
  const { data, error } = await q;
  if (error) {
    console.warn('listHangouts cloud failed, falling back to local:', error.message);
    return readLocalList();
  }
  const remote = (data || []).map(rowToHangout);
  const localOnly = readLocalHangouts().filter(
    (h) =>
      h.userId === userId &&
      h.id.startsWith('local-ho-') &&
      (mode === 'only' ? h.status === 'draft' : mode === 'exclude' ? h.status === 'published' : true)
  );
  return [...localOnly, ...remote].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const UUID_ONLY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns every ID representation a RADAA spot may have been saved under in `hangouts.spot_id`
 * (e.g. raw UUID and `unclaimed-<uuid>`).
 */
export function buildSpotIdVariants(spotId: string | number | null | undefined): string[] {
  const raw = String(spotId ?? '').trim();
  if (!raw) return [];
  const bare = raw.replace(/^unclaimed-/i, '');
  if (UUID_ONLY_RE.test(bare)) {
    return Array.from(new Set([raw, bare, `unclaimed-${bare}`]));
  }
  return [raw];
}

export function matchesSpotId(
  candidateSpotId: string | number | null | undefined,
  targetSpotId: string | number | null | undefined
): boolean {
  const candidate = String(candidateSpotId ?? '').trim();
  if (!candidate) return false;
  const variants = buildSpotIdVariants(targetSpotId);
  if (variants.length === 0) return false;
  const candidateBare = candidate.replace(/^unclaimed-/i, '');
  return variants.some((v) => v === candidate || v.replace(/^unclaimed-/i, '') === candidateBare);
}

const DEMO_DIARY_PROFILES: Record<string, SpotDiaryAuthor> = {
  'demo-mwende': {
    id: 'demo-mwende',
    handle: '@mwende_n',
    name: 'Mwende',
    avatar: '',
    verified: true,
  },
  'demo-tito': {
    id: 'demo-tito',
    handle: '@tito_ke',
    name: 'Tito',
    avatar: '',
    verified: false,
  },
};

function getLocalSpotDiaryEntries(spotId: string | number, blockedIds: Set<string>): SpotDiaryEntry[] {
  const local = readLocalHangouts().filter(
    (h) => h.status === 'published' && matchesSpotId(h.spotId, spotId) && !blockedIds.has(h.userId)
  );
  const demoEntries: Hangout[] = isDemoMode()
    ? ['demo-mwende', 'demo-tito'].flatMap((uid) =>
        seedDemoHangoutsFor(uid).filter((h) => h.status === 'published' && matchesSpotId(h.spotId, spotId))
      )
    : [];

  const merged: Hangout[] = [];
  const seen = new Set<string>();
  for (const h of [...local, ...demoEntries]) {
    if (seen.has(h.id) || blockedIds.has(h.userId)) continue;
    seen.add(h.id);
    merged.push(h);
  }

  return merged
    .sort((a, b) => (b.publishedAt || b.createdAt).localeCompare(a.publishedAt || a.createdAt))
    .map((h) => ({
      ...h,
      author: DEMO_DIARY_PROFILES[h.userId] || {
        id: h.userId,
        handle: '@radaa_member',
        name: 'RADAA Member',
        avatar: '',
        verified: false,
      },
    }));
}

/**
 * Loads published user diary entries tagged with a specific RADAA spot, newest first,
 * enriched with author profile info and excluding blocked users.
 */
export async function listSpotDiaryEntries(params: {
  spotId: string | number;
  limit?: number;
  offset?: number;
}): Promise<SpotDiaryPage> {
  const variants = buildSpotIdVariants(params.spotId);
  if (variants.length === 0) {
    return { items: [], hasMore: false, error: null };
  }
  const limit = Math.min(30, Math.max(1, params.limit ?? 12));
  const offset = Math.max(0, params.offset ?? 0);
  const blockedIds = new Set(getCachedBlockedIds());

  const localFallback = getLocalSpotDiaryEntries(params.spotId, blockedIds);

  if (!isSupabaseConfigured || !supabase || isDemoMode()) {
    const slice = localFallback.slice(offset, offset + limit);
    return {
      items: slice,
      hasMore: offset + slice.length < localFallback.length,
      error: null,
    };
  }

  const { data, error } = await supabase
    .from('hangouts')
    .select('*, hangout_media(*)')
    .eq('status', 'published')
    .in('spot_id', variants)
    .order('published_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit);

  if (error) {
    let signedIn = true;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      signedIn = Boolean(sessionData?.session?.user?.id);
    } catch {
      signedIn = true;
    }
    const isAuthBlocked =
      !signedIn ||
      error.code === '42501' ||
      /permission denied|row-level security|jwt|not authenticated/i.test(error.message || '');
    return {
      items: offset === 0 ? localFallback.slice(0, limit) : [],
      hasMore: false,
      error: isAuthBlocked ? null : error.message || 'Could not load diary entries for this spot.',
      requiresSignIn: isAuthBlocked && !signedIn,
    };
  }

  const rows = Array.isArray(data) ? data : [];
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit).map(rowToHangout).filter((h) => !blockedIds.has(h.userId));

  const userIds = Array.from(new Set(pageRows.map((h) => h.userId).filter(Boolean)));
  const profileMap = new Map<string, SpotDiaryAuthor>();
  if (userIds.length > 0) {
    try {
      const { data: profs } = await supabase
        .from('profiles')
        .select('*')
        .in('id', userIds);
      for (const p of (profs || []) as any[]) {
        if (!p?.id) continue;
        const handle = toHandle(p.username || p.display_name || p.full_name || 'member');
        profileMap.set(String(p.id), {
          id: String(p.id),
          handle,
          name: String(p.display_name || p.full_name || p.username || handle),
          avatar: String(p.avatar_url || ''),
          verified: Boolean(p.is_verified ?? p.verified),
        });
      }
    } catch {
      // Fall back to default author stub when profile lookup fails
    }
  }

  const remoteItems: SpotDiaryEntry[] = pageRows.map((h) => ({
    ...h,
    author: profileMap.get(h.userId) || {
      id: h.userId,
      handle: '@member',
      name: 'RADAA Member',
      avatar: '',
      verified: false,
    },
  }));

  if (offset === 0 && localFallback.length > 0) {
    const seen = new Set(remoteItems.map((i) => i.id));
    const localUnsynced = localFallback.filter((i) => !seen.has(i.id));
    return {
      items: [...localUnsynced, ...remoteItems],
      hasMore,
      error: null,
    };
  }

  if (remoteItems.length === 0 && offset === 0) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.user?.id) {
        return { items: [], hasMore: false, error: null, requiresSignIn: true };
      }
    } catch {
      // ignore
    }
  }

  return {
    items: remoteItems,
    hasMore,
    error: null,
  };
}

function createLocalHangoutRecord(userId: string, input: HangoutDraftInput & { status?: HangoutStatus }): Hangout {
  const item: Hangout = {
    id: `local-ho-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    userId,
    status: input.status || 'draft',
    caption: (input.caption || '').trim().slice(0, HANGOUT_LIMITS.maxCaption),
    spotId: input.spotId ?? null,
    spotTitle: input.spotTitle ?? null,
    placeName: input.placeName ?? null,
    placeLat: input.placeLat ?? null,
    placeLng: input.placeLng ?? null,
    placeOsmId: input.placeOsmId ?? null,
    area: input.area ?? null,
    happenedOn: input.happenedOn ?? null,
    createdAt: new Date().toISOString(),
    publishedAt: input.status === 'published' ? new Date().toISOString() : null,
    media: [],
  };
  writeLocalHangouts([item, ...readLocalHangouts()]);
  return item;
}

export async function createHangout(
  userId: string,
  input: HangoutDraftInput & { status?: HangoutStatus }
): Promise<{ hangout: Hangout | null; error: string | null }> {
  if (!ready(userId)) {
    return { hangout: createLocalHangoutRecord(userId, input), error: null };
  }
  const { data, error } = await supabase
    .from('hangouts')
    .insert({
      user_id: userId,
      status: input.status || 'draft',
      caption: (input.caption || '').trim().slice(0, HANGOUT_LIMITS.maxCaption) || null,
      spot_id: input.spotId ?? null,
      spot_title: input.spotTitle ?? null,
      place_name: input.placeName ?? null,
      place_lat: input.placeLat ?? null,
      place_lng: input.placeLng ?? null,
      place_osm_id: input.placeOsmId ?? null,
      area: input.area ?? null,
      happened_on: input.happenedOn ?? null,
    })
    .select('*, hangout_media(*)')
    .single();
  if (error) {
    // Only reject explicit user quota errors; otherwise fall back to local diary storage so the user never loses their entry
    if (error.message?.toLowerCase().includes('hangout_limit') || error.message?.includes('12 live hangouts')) {
      return { hangout: null, error: error.message };
    }
    console.warn('createHangout cloud failed, saving locally:', error.message);
    return { hangout: createLocalHangoutRecord(userId, input), error: null };
  }
  return { hangout: rowToHangout(data), error: null };
}

export async function updateHangout(id: string, input: HangoutDraftInput): Promise<string | null> {
  if (!ready(id)) {
    const all = readLocalHangouts();
    const idx = all.findIndex((h) => h.id === id);
    if (idx === -1) return 'Hangout not found.';
    const cur = all[idx];
    all[idx] = {
      ...cur,
      caption: input.caption !== undefined ? input.caption.trim().slice(0, HANGOUT_LIMITS.maxCaption) : cur.caption,
      spotId: input.spotId !== undefined ? input.spotId : cur.spotId,
      spotTitle: input.spotTitle !== undefined ? input.spotTitle : cur.spotTitle,
      placeName: input.placeName !== undefined ? input.placeName : cur.placeName,
      placeLat: input.placeLat !== undefined ? input.placeLat : cur.placeLat,
      placeLng: input.placeLng !== undefined ? input.placeLng : cur.placeLng,
      placeOsmId: input.placeOsmId !== undefined ? input.placeOsmId : cur.placeOsmId,
      area: input.area !== undefined ? input.area : cur.area,
      happenedOn: input.happenedOn !== undefined ? input.happenedOn : cur.happenedOn,
    };
    writeLocalHangouts(all);
    return null;
  }
  const patch: Record<string, unknown> = {};
  if (input.caption !== undefined) patch.caption = input.caption.trim().slice(0, HANGOUT_LIMITS.maxCaption) || null;
  if (input.spotId !== undefined) patch.spot_id = input.spotId;
  if (input.spotTitle !== undefined) patch.spot_title = input.spotTitle;
  if (input.placeName !== undefined) patch.place_name = input.placeName;
  if (input.placeLat !== undefined) patch.place_lat = input.placeLat;
  if (input.placeLng !== undefined) patch.place_lng = input.placeLng;
  if (input.placeOsmId !== undefined) patch.place_osm_id = input.placeOsmId;
  if (input.area !== undefined) patch.area = input.area;
  if (input.happenedOn !== undefined) patch.happened_on = input.happenedOn;
  const { error } = await supabase.from('hangouts').update(patch).eq('id', id);
  return error ? error.message : null;
}

/** Publish a draft. A hangout needs at least one photo or video. */
export async function publishHangout(id: string): Promise<string | null> {
  if (!ready(id)) {
    const all = readLocalHangouts();
    const idx = all.findIndex((h) => h.id === id);
    if (idx === -1) return 'Hangout not found.';
    if (all[idx].media.length === 0) return 'Add at least one photo or video first.';
    all[idx] = { ...all[idx], status: 'published', publishedAt: new Date().toISOString() };
    writeLocalHangouts(all);
    return null;
  }
  const { count } = await supabase.from('hangout_media').select('id', { count: 'exact', head: true }).eq('hangout_id', id);
  if (!count) return 'Add at least one photo or video first.';
  const { error } = await supabase.from('hangouts').update({ status: 'published' }).eq('id', id);
  return error ? error.message : null;
}

/** Take a published hangout back to drafts (hides it from the profile without deleting it). */
export async function unpublishHangout(id: string): Promise<string | null> {
  if (!ready(id)) {
    const all = readLocalHangouts();
    const idx = all.findIndex((h) => h.id === id);
    if (idx === -1) return null;
    all[idx] = { ...all[idx], status: 'draft' };
    writeLocalHangouts(all);
    return null;
  }
  const { error } = await supabase.from('hangouts').update({ status: 'draft' }).eq('id', id);
  return error ? error.message : null;
}

export async function deleteHangout(h: Hangout): Promise<string | null> {
  if (!ready(h.id)) {
    writeLocalHangouts(readLocalHangouts().filter((x) => x.id !== h.id));
    return null;
  }
  const paths = h.media.map((m) => m.path).filter(Boolean);
  if (paths.length) await supabase.storage.from(BUCKET).remove(paths);
  const { error } = await supabase.from('hangouts').delete().eq('id', h.id);
  return error ? error.message : null;
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

/** Shrink a photo before uploading (long side 1600px, JPEG). Falls back to the original file. */
async function shrinkPhoto(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.84));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Failed to read media'));
    r.readAsDataURL(blob);
  });
}

function videoSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { URL.revokeObjectURL(v.src); resolve(isFinite(v.duration) ? v.duration : 0); };
    v.onerror = () => resolve(0);
    v.src = URL.createObjectURL(file);
  });
}

/** Check a picked file against the limits. Returns a friendly message, or null when it is fine. */
export async function checkHangoutFile(file: File): Promise<string | null> {
  const isVideo = isSupportedVideoFile(file);
  const isPhoto = isSupportedImageFile(file);
  if (!isVideo && !isPhoto) return 'Only photos and videos can be added.';
  const mb = file.size / 1048576;
  if (isPhoto && mb > HANGOUT_LIMITS.maxPhotoMb) return `That photo is too big (max ${HANGOUT_LIMITS.maxPhotoMb} MB).`;
  if (isVideo && mb > HANGOUT_LIMITS.maxVideoMb) return `That video is too big (max ${HANGOUT_LIMITS.maxVideoMb} MB).`;
  if (isVideo) {
    const s = await videoSeconds(file);
    if (s > myVideoSeconds + 0.5) return `Videos can be up to ${myVideoSeconds} seconds on your plan.`;
  }
  return null;
}

/** Upload one photo/video and attach it to a hangout. */
export async function addHangoutMedia(
  userId: string,
  hangoutId: string,
  file: File,
  position: number
): Promise<{ media: HangoutMedia | null; error: string | null }> {
  const problem = await checkHangoutFile(file);
  if (problem) return { media: null, error: problem };

  const isVideo = isSupportedVideoFile(file);
  const body: Blob = isVideo ? file : await shrinkPhoto(file);

  if (!ready(hangoutId) || !ready(userId)) {
    const url = await blobToDataUrl(body);
    const media: HangoutMedia = {
      id: `local-hm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: isVideo ? 'video' : 'photo',
      url,
      path: `local/${hangoutId}/${Date.now()}`,
      position,
      duration: isVideo ? Math.round(await videoSeconds(file)) : null,
    };
    const all = readLocalHangouts();
    const idx = all.findIndex((h) => h.id === hangoutId);
    if (idx !== -1) {
      all[idx] = { ...all[idx], media: [...all[idx].media, media] };
      writeLocalHangouts(all);
    }
    return { media, error: null };
  }

  const rawType = (file.type || '').toLowerCase();
  const bodyType = (body.type || '').toLowerCase();
  const type = isVideo
    ? (rawType || 'video/mp4')
    : (bodyType || (rawType.startsWith('image/') ? rawType : 'image/jpeg'));
  const ext = isVideo
    ? (type.includes('quicktime') ? 'mov' : type.includes('webm') ? 'webm' : 'mp4')
    : (type.includes('png') ? 'png'
      : type.includes('webp') ? 'webp'
      : type.includes('gif') ? 'gif'
      : type.includes('avif') ? 'avif'
      : type.includes('heic') ? 'heic'
      : type.includes('heif') ? 'heif'
      : type.includes('svg') ? 'svg'
      : 'jpg');
  const path = `${userId}/${hangoutId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const up = await supabase.storage.from(BUCKET).upload(path, body, { contentType: type, cacheControl: '31536000', upsert: false });
  if (up.error) return { media: null, error: up.error.message };
  const url = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  const duration = isVideo ? Math.round(await videoSeconds(file)) : null;

  const { data, error } = await supabase
    .from('hangout_media')
    .insert({ hangout_id: hangoutId, user_id: userId, kind: isVideo ? 'video' : 'photo', url, path, position, duration })
    .select('*')
    .single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    return { media: null, error: error.message };
  }
  return { media: { id: data.id, kind: data.kind, url, path, position, duration }, error: null };
}

export async function removeHangoutMedia(m: HangoutMedia): Promise<string | null> {
  if (!ready(m.id) || m.path.startsWith('local/')) {
    const all = readLocalHangouts().map((h) => ({
      ...h,
      media: h.media.filter((x) => x.id !== m.id),
    }));
    writeLocalHangouts(all);
    return null;
  }
  await supabase.storage.from(BUCKET).remove([m.path]);
  const { error } = await supabase.from('hangout_media').delete().eq('id', m.id);
  return error ? error.message : null;
}
