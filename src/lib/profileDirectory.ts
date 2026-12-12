/**
 * Shared live profile identity reader backed by `public.profiles`.
 * Keeps `profiles.username` and `profiles.avatar_url` as the single source of truth
 * across outings, chats, reviews, statuses, asks, and profile modals.
 */
import { supabase, isSupabaseConfigured } from './supabase';

export interface LiveProfileRow {
  id?: string | null;
  username?: string | null;
  avatar_url?: string | null;
  bio?: string | null;
}

export interface LiveProfileIdentity {
  id: string;
  /** Bare username without leading "@". */
  username: string | null;
  /** Display handle formatted as "@username". */
  handle: string | null;
  avatarUrl: string | null;
  bio: string | null;
}

export type LiveProfileFetcher = (
  ids: string[]
) => Promise<{ data: LiveProfileRow[] | null; error?: any }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** In-memory mirror updated only from live DB reads or confirmed saves of the signed-in user. */
const knownProfiles = new Map<string, LiveProfileIdentity>();

export function isProfileUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id.trim());
}

export function normalizeBareUsername(value?: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/^@+/, '')
    .trim();
}

export function normalizeHandle(value?: unknown): string {
  const bare = normalizeBareUsername(value);
  return bare ? `@${bare}` : '';
}

export function cleanProfileAvatar(value?: unknown): string {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v) return '';
  if (/^(https?:\/\/|data:image\/|blob:)/i.test(v)) return v;
  return '';
}

export function normalizeLiveProfileRow(row: LiveProfileRow | null | undefined): LiveProfileIdentity | null {
  const id = row?.id ? String(row.id).trim() : '';
  if (!id) return null;
  const username = normalizeBareUsername(row?.username) || null;
  const avatarUrl = cleanProfileAvatar(row?.avatar_url) || null;
  const bio = typeof row?.bio === 'string' ? row.bio : null;
  return {
    id,
    username,
    handle: username ? `@${username}` : null,
    avatarUrl,
    bio,
  };
}

/** Updates the in-memory live mirror immediately after a confirmed profile save or avatar upload. */
export function rememberLiveProfile(
  id: string,
  patch: { username?: string | null; avatarUrl?: string | null; bio?: string | null }
): void {
  const key = String(id || '').trim();
  if (!key) return;
  const prev = knownProfiles.get(key) || {
    id: key,
    username: null,
    handle: null,
    avatarUrl: null,
    bio: null,
  };
  const nextUsername =
    patch.username !== undefined ? normalizeBareUsername(patch.username) || null : prev.username;
  const nextAvatar =
    patch.avatarUrl !== undefined ? cleanProfileAvatar(patch.avatarUrl) || null : prev.avatarUrl;
  const nextBio = patch.bio !== undefined ? (typeof patch.bio === 'string' ? patch.bio : null) : prev.bio;
  knownProfiles.set(key, {
    id: key,
    username: nextUsername,
    handle: nextUsername ? `@${nextUsername}` : null,
    avatarUrl: nextAvatar,
    bio: nextBio,
  });
}

export function getKnownLiveProfile(id: unknown): LiveProfileIdentity | undefined {
  if (typeof id !== 'string') return undefined;
  return knownProfiles.get(id.trim());
}

export function clearKnownLiveProfilesForTests(): void {
  knownProfiles.clear();
}

/** Deduplicates and keeps only valid UUID strings so `.in('id', ids)` never raises 22P02. */
export function collectProfileUuids(ids: Array<unknown>): string[] {
  const out = new Set<string>();
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (UUID_RE.test(trimmed)) out.add(trimmed);
  }
  return Array.from(out);
}

/**
 * Always queries `public.profiles` for fresh `username`, `avatar_url`, and `bio`.
 * Fails soft (returns empty Map) on unconfigured client, network errors, or RLS restrictions
 * so callers preserve fallback snapshots without crashing.
 */
export async function fetchLiveProfilesByIds(
  ids: Array<unknown>,
  fetchProfiles?: LiveProfileFetcher
): Promise<Map<string, LiveProfileIdentity>> {
  const result = new Map<string, LiveProfileIdentity>();
  const validIds = collectProfileUuids(ids);
  if (validIds.length === 0) return result;
  if (!fetchProfiles && (!isSupabaseConfigured || !supabase)) return result;

  try {
    let res: { data: LiveProfileRow[] | null; error?: any };
    if (fetchProfiles) {
      res = await fetchProfiles(validIds);
    } else {
      res = await supabase.from('public_profiles').select('id, username, avatar_url, bio').in('id', validIds);
      if (res?.error && /column .*bio|42703/i.test(`${res.error?.code || ''} ${res.error?.message || ''}`)) {
        res = await supabase.from('public_profiles').select('id, username, avatar_url').in('id', validIds);
      }
    }
    if (res?.error || !Array.isArray(res?.data) || res.data.length === 0) {
      return result;
    }
    for (const row of res.data) {
      const normalized = normalizeLiveProfileRow(row);
      if (!normalized) continue;
      result.set(normalized.id, normalized);
      knownProfiles.set(normalized.id, normalized);
    }
  } catch {
    return result;
  }
  return result;
}
