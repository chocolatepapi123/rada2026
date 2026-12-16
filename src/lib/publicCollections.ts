import { supabase, isSupabaseConfigured } from './supabase';
import { fetchUserData, saveUserData } from './cloudSync';
import type {
  CollectionFolder,
  SavedItem,
  SpotItem,
  EventItem,
  BusinessOffer,
} from '../types.ts';

export interface PublicCollectionItem {
  id: string | number;
  kind: 'spot' | 'event' | 'offer' | 'thrift';
  title: string;
  subtitle: string;
  image?: string;
  category?: string;
  folderId?: string;
  savedAt: string;
}

export interface PublicUserCollections {
  userId: string;
  folders: CollectionFolder[];
  items: PublicCollectionItem[];
  updatedAt: string;
}

const LOCAL_KEY = 'rada_public_collections_v1';

const isUuid = (v?: string | null): boolean =>
  Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));

function isLegacyId(id: unknown): boolean {
  const s = String(id ?? '');
  return s.startsWith('demo-') || s.startsWith('showcase-');
}

function readLocalMap(): Record<string, PublicUserCollections> {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, PublicUserCollections> = {};
    for (const [uid, col] of Object.entries(parsed)) {
      if (isLegacyId(uid) || !col || typeof col !== 'object') continue;
      const c = col as PublicUserCollections;
      out[uid] = {
        ...c,
        items: Array.isArray(c.items) ? c.items.filter(it => it && !isLegacyId(it.id)) : [],
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeLocalMap(map: Record<string, PublicUserCollections>): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
  } catch {
    // ignore storage limits
  }
}

export function buildPublicCollectionSnapshot(params: {
  userId: string;
  savedItems: SavedItem[];
  savedFolders: CollectionFolder[];
  spots: SpotItem[];
  events: EventItem[];
  offers?: BusinessOffer[];
}): PublicUserCollections {
  const { userId, savedItems, savedFolders, spots, events, offers = [] } = params;

  const items: PublicCollectionItem[] = savedItems
    .map((saved): PublicCollectionItem | null => {
      if (saved.kind === 'spot') {
        const s = spots.find(
          (x) =>
            String(x.id) === String(saved.id) ||
            String(x.id).replace(/^unclaimed-/, '') === String(saved.id).replace(/^unclaimed-/, '')
        );
        if (!s) return null;
        return {
          id: s.id,
          kind: 'spot',
          title: s.title,
          subtitle: s.neighborhood || s.address || 'Nairobi',
          image: s.img,
          category: s.category,
          folderId: saved.folderId,
          savedAt: saved.savedAt,
        };
      }
      if (saved.kind === 'event') {
        const e = events.find((x) => String(x.id) === String(saved.id));
        if (!e) return null;
        return {
          id: e.id,
          kind: 'event',
          title: e.title,
          subtitle: [e.date, e.location].filter(Boolean).join(' · '),
          image: e.img,
          category: e.genre || e.category,
          folderId: saved.folderId,
          savedAt: saved.savedAt,
        };
      }
      if (saved.kind === 'offer') {
        const o = offers.find((x) => String(x.id) === String(saved.id));
        if (!o) return null;
        return {
          id: o.id,
          kind: 'offer',
          title: o.title,
          subtitle: `${o.businessName}${o.discount ? ` · ${o.discount}` : ''}`,
          image: o.posterUrl,
          category: o.category,
          folderId: saved.folderId,
          savedAt: saved.savedAt,
        };
      }
      return null;
    })
    .filter((x): x is PublicCollectionItem => Boolean(x));

  return {
    userId,
    folders: savedFolders,
    items,
    updatedAt: new Date().toISOString(),
  };
}

export async function publishMyPublicCollections(snapshot: PublicUserCollections): Promise<void> {
  if (!snapshot.userId) return;
  const map = readLocalMap();
  map[snapshot.userId] = snapshot;
  writeLocalMap(map);

  if (isSupabaseConfigured && supabase && isUuid(snapshot.userId)) {
    // Persist into user's synced data + best-effort profile metadata if column exists.
    saveUserData(snapshot.userId, { publicCollections: snapshot } as any).catch(() => {});
  }
}

export async function fetchPublicCollections(userId: string): Promise<PublicUserCollections | null> {
  if (!userId || isLegacyId(userId)) return null;

  const localMap = readLocalMap();
  if (localMap[userId]) {
    return localMap[userId];
  }

  if (isSupabaseConfigured && isUuid(userId)) {
    try {
      const remoteData = await fetchUserData(userId);
      const col = (remoteData as any)?.publicCollections as PublicUserCollections | undefined;
      if (col && Array.isArray(col.items)) {
        const cleaned: PublicUserCollections = {
          ...col,
          items: col.items.filter(it => it && !isLegacyId(it.id)),
        };
        localMap[userId] = cleaned;
        writeLocalMap(localMap);
        return cleaned;
      }
    } catch {
      // fall through
    }
  }

  return null;
}
