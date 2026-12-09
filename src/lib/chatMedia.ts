import { isSupabaseConfigured, supabase, supabaseUrl } from './supabase';
import type { ChatMessage } from '../types.ts';

export const CHAT_MEDIA_BUCKET = 'chat-media';
export const CHAT_MEDIA_IMAGE_TTL_SECONDS = 300;
export const CHAT_MEDIA_AUDIO_VIDEO_TTL_SECONDS = 900;
export const CHAT_MEDIA_SIGNED_URL_TTL_SECONDS = CHAT_MEDIA_AUDIO_VIDEO_TTL_SECONDS;
export const CHAT_MEDIA_REFRESH_BUFFER_MS = 60 * 1000;
const MAX_SIGN_BATCH_SIZE = 50;

const STORAGE_OBJECT_PATH_RE =
  /^\/storage\/v1\/(?:object|render\/image)\/(?:(public|sign|authenticated)\/)?chat-media\/(.+)$/;

const UNSAFE_SCHEME_RE = /^(?:javascript|vbscript|file):/i;
const SAFE_DATA_URI_RE = /^data:(?:image|audio|video)\//i;
const LEGACY_OLD_SUPABASE_HOSTS = new Set(['yobauhydhkptiuwvrntm.supabase.co']);

export type ClassifiedChatMediaRef =
  | { kind: 'empty' }
  | { kind: 'local'; url: string }
  | {
      kind: 'storage-path';
      path: string;
      wasLegacyCurrentUrl: boolean;
      wasSignedUrl: boolean;
    }
  | {
      kind: 'legacy-external';
      url: string;
      needsManualMigration: boolean;
      isOtherSupabaseProject: boolean;
    }
  | { kind: 'invalid'; reason: string };

function safeOriginOf(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('placeholder.supabase.co')) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

export function normalizeStorageObjectPath(rawPath: string): string | null {
  const cleaned = rawPath
    .trim()
    .split(/[?#]/)[0]
    .replace(/^\/+/, '')
    .replace(/^chat-media\/+/, '');
  if (!cleaned) return null;
  const rawSegments = cleaned.split('/');
  const decodedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.' || seg === '..') return null;
    try {
      const dec = decodeURIComponent(seg);
      if (!dec || dec === '.' || dec === '..' || dec.includes('/') || dec.includes('\\')) {
        return null;
      }
      decodedSegments.push(dec);
    } catch {
      return null;
    }
  }
  return decodedSegments.join('/');
}

export function classifyChatMediaRef(
  rawRef: unknown,
  currentSupabaseUrl: string = supabaseUrl
): ClassifiedChatMediaRef {
  if (typeof rawRef !== 'string') return { kind: 'empty' };
  const trimmed = rawRef.trim();
  if (!trimmed) return { kind: 'empty' };

  if (UNSAFE_SCHEME_RE.test(trimmed)) {
    return { kind: 'invalid', reason: 'unsafe-scheme' };
  }

  if (trimmed.startsWith('blob:')) {
    return { kind: 'local', url: trimmed };
  }

  if (trimmed.startsWith('data:')) {
    if (SAFE_DATA_URI_RE.test(trimmed)) {
      return { kind: 'local', url: trimmed };
    }
    return { kind: 'invalid', reason: 'unsafe-data-uri' };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { kind: 'invalid', reason: 'malformed-url' };
    }

    const host = parsed.hostname.toLowerCase();
    if (LEGACY_OLD_SUPABASE_HOSTS.has(host)) {
      return {
        kind: 'legacy-external',
        url: trimmed,
        needsManualMigration: true,
        isOtherSupabaseProject: true,
      };
    }

    const currentOrigin = safeOriginOf(currentSupabaseUrl);
    const match = parsed.pathname.match(STORAGE_OBJECT_PATH_RE);

    if (currentOrigin && parsed.origin === currentOrigin && match) {
      const normalized = normalizeStorageObjectPath(match[2]);
      if (!normalized) return { kind: 'invalid', reason: 'invalid-storage-path' };
      const mode = match[1] || 'authenticated';
      return {
        kind: 'storage-path',
        path: normalized,
        wasLegacyCurrentUrl: mode !== 'sign',
        wasSignedUrl: mode === 'sign',
      };
    }

    const isOtherSupabaseStorage =
      (Boolean(match) || (host.endsWith('.supabase.co') && parsed.pathname.includes('/storage/v1/'))) &&
      (!currentOrigin || parsed.origin !== currentOrigin);

    return {
      kind: 'legacy-external',
      url: trimmed,
      needsManualMigration: isOtherSupabaseStorage,
      isOtherSupabaseProject: isOtherSupabaseStorage,
    };
  }

  if (trimmed.includes('://') || trimmed.startsWith('//')) {
    return { kind: 'invalid', reason: 'unsupported-scheme' };
  }

  const normalized = normalizeStorageObjectPath(trimmed);
  if (!normalized) return { kind: 'invalid', reason: 'invalid-storage-path' };

  return {
    kind: 'storage-path',
    path: normalized,
    wasLegacyCurrentUrl: false,
    wasSignedUrl: false,
  };
}

export function toCanonicalChatMediaRef(
  rawRef: unknown,
  currentSupabaseUrl: string = supabaseUrl
): string {
  const c = classifyChatMediaRef(rawRef, currentSupabaseUrl);
  if (c.kind === 'storage-path') return c.path;
  if (c.kind === 'legacy-external' || c.kind === 'local') return c.url;
  return '';
}

function pickMediaString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const k of ['path', 'storagePath', 'url']) {
      if (typeof obj[k] === 'string' && String(obj[k]).trim()) {
        return String(obj[k]).trim();
      }
    }
  }
  return '';
}

export function extractMediaPayloadRefs(
  kind: string,
  media: unknown,
  currentSupabaseUrl: string = supabaseUrl
): {
  singleRef?: string;
  photoRefs?: string[];
  legacyMigrationRefs: string[];
} {
  const legacyMigrationRefs: string[] = [];
  if (!media || typeof media !== 'object') {
    return { legacyMigrationRefs };
  }
  const m = media as Record<string, unknown>;

  const recordMigration = (raw: string) => {
    const c = classifyChatMediaRef(raw, currentSupabaseUrl);
    if (c.kind === 'legacy-external' && c.needsManualMigration && !legacyMigrationRefs.includes(c.url)) {
      legacyMigrationRefs.push(c.url);
    }
  };

  if (kind === 'photo' || kind === 'image') {
    const rawList = Array.isArray(m.paths)
      ? m.paths
      : Array.isArray(m.photos)
        ? m.photos
        : [];
    const normalized: string[] = [];
    for (const item of rawList) {
      const s = pickMediaString(item);
      if (!s) continue;
      recordMigration(s);
      const canonical = toCanonicalChatMediaRef(s, currentSupabaseUrl);
      if (canonical) normalized.push(canonical);
    }
    if (normalized.length === 0) {
      const fallbackSingle = pickMediaString(m.path ?? m.storagePath ?? m.url);
      if (fallbackSingle) {
        recordMigration(fallbackSingle);
        const canonical = toCanonicalChatMediaRef(fallbackSingle, currentSupabaseUrl);
        if (canonical) normalized.push(canonical);
      }
    }
    return { photoRefs: normalized, legacyMigrationRefs };
  }

  if (kind === 'voice' || kind === 'audio' || kind === 'video_note' || kind === 'video') {
    const rawSingle = pickMediaString(m.path ?? m.storagePath ?? m.url);
    if (!rawSingle) return { legacyMigrationRefs };
    recordMigration(rawSingle);
    const canonical = toCanonicalChatMediaRef(rawSingle, currentSupabaseUrl);
    return { singleRef: canonical || undefined, legacyMigrationRefs };
  }

  return { legacyMigrationRefs };
}

export function getMessageCanonicalSingleRef(
  msg: Partial<ChatMessage> | null | undefined,
  currentSupabaseUrl: string = supabaseUrl
): string {
  if (!msg) return '';
  const fromMedia = pickMediaString(
    msg.media && (msg.media.path ?? msg.media.storagePath ?? msg.media.url)
  );
  const raw = fromMedia || msg.videoNoteUrl || msg.videoUrl || msg.audioUrl || '';
  return toCanonicalChatMediaRef(raw, currentSupabaseUrl);
}

export function getMessageCanonicalPhotoRefs(
  msg: Partial<ChatMessage> | null | undefined,
  currentSupabaseUrl: string = supabaseUrl
): string[] {
  if (!msg) return [];
  const rawList =
    msg.media && Array.isArray(msg.media.paths)
      ? msg.media.paths
      : msg.media && Array.isArray(msg.media.photos)
        ? msg.media.photos
        : Array.isArray(msg.photos)
          ? msg.photos
          : [];
  const out: string[] = [];
  for (const item of rawList) {
    const s = pickMediaString(item);
    if (!s) continue;
    const c = toCanonicalChatMediaRef(s, currentSupabaseUrl);
    if (c) out.push(c);
  }
  return out;
}

export function parseSignedUrlExpiryMs(signedUrl: string, fallbackExpiresAtMs: number): number {
  try {
    const parsed = new URL(signedUrl);
    const token = parsed.searchParams.get('token');
    if (!token) return fallbackExpiresAtMs;
    const parts = token.split('.');
    if (parts.length < 2) return fallbackExpiresAtMs;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const jsonStr =
      typeof atob === 'function'
        ? atob(base64 + pad)
        : Buffer.from(base64 + pad, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr);
    if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
      return Math.min(fallbackExpiresAtMs, payload.exp * 1000);
    }
  } catch {
    /* ignore malformed JWT token */
  }
  return fallbackExpiresAtMs;
}

export interface SignedUrlBatchItem {
  path: string | null;
  signedUrl: string | null;
  error?: string | null;
}

export type SignBatchFn = (
  paths: string[],
  expiresInSeconds: number
) => Promise<{ items: SignedUrlBatchItem[]; error: string | null }>;

export interface ResolveConversationMediaInput {
  userId?: string | null;
  conversationId: string;
  isParticipant: boolean;
  messages: ChatMessage[];
  forceRefreshRefs?: Iterable<string>;
}

export interface ResolveConversationMediaResult {
  urlsByRef: Record<string, string>;
  legacyMigrationRefs: string[];
  failedRefs: string[];
  nextRefreshAtMs: number | null;
}

interface CacheEntry {
  signedUrl: string;
  expiresAtMs: number;
  createdAtMs: number;
  ttlSeconds: number;
}

const LEGACY_MIGRATION_FLAG_WARNED = new Set<string>();

export function flagLegacyExternalMediaRef(url: string): void {
  if (!url || LEGACY_MIGRATION_FLAG_WARNED.has(url)) return;
  LEGACY_MIGRATION_FLAG_WARNED.add(url);
  if (typeof console !== 'undefined' && typeof console.info === 'function') {
    console.info('[chat-media] Preserved legacy external Supabase media URL (manual migration required):', url);
  }
}

const AV_EXTENSION_RE = /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac|webm|mp4|mov|m4v)(?:[?#]|$)/i;
const IMAGE_EXTENSION_RE = /\.(?:jpg|jpeg|png|webp|gif|heic|heif|avif)(?:[?#]|$)/i;

function inferMediaPayloadKind(msg: ChatMessage, singleRef?: string): 'photo' | 'video' {
  if (msg.audioUrl || msg.videoUrl || msg.videoNoteUrl) return 'video';
  if (Array.isArray(msg.photos) && msg.photos.length > 0) return 'photo';
  const m = (msg.media && typeof msg.media === 'object' ? msg.media : {}) as Record<string, unknown>;
  if (Array.isArray(m.photos) || Array.isArray(m.paths)) return 'photo';
  const explicitKind = String((msg as any).kind || m.kind || '').toLowerCase();
  if (explicitKind === 'voice' || explicitKind === 'audio' || explicitKind === 'video' || explicitKind === 'video_note') {
    return 'video';
  }
  if (explicitKind === 'photo' || explicitKind === 'image') return 'photo';
  if (
    typeof m.duration === 'number' ||
    typeof msg.audioDuration === 'number' ||
    typeof msg.videoDuration === 'number'
  ) {
    return 'video';
  }
  if (singleRef) {
    if (AV_EXTENSION_RE.test(singleRef)) return 'video';
    if (IMAGE_EXTENSION_RE.test(singleRef)) return 'photo';
  }
  return 'photo';
}

export function createChatMediaResolver(options?: {
  signBatch?: SignBatchFn;
  getCurrentSupabaseUrl?: () => string;
  now?: () => number;
  ttlSeconds?: number;
  imageTtlSeconds?: number;
  audioVideoTtlSeconds?: number;
  refreshBufferMs?: number;
}) {
  const imageTtlSeconds =
    options?.imageTtlSeconds ?? options?.ttlSeconds ?? CHAT_MEDIA_IMAGE_TTL_SECONDS;
  const audioVideoTtlSeconds =
    options?.audioVideoTtlSeconds ?? options?.ttlSeconds ?? CHAT_MEDIA_AUDIO_VIDEO_TTL_SECONDS;
  const refreshBufferMs = options?.refreshBufferMs ?? CHAT_MEDIA_REFRESH_BUFFER_MS;
  const now = options?.now ?? (() => Date.now());
  const getCurrentSupabaseUrl = options?.getCurrentSupabaseUrl ?? (() => supabaseUrl);

  const defaultSignBatch: SignBatchFn = async (paths, expiresInSeconds) => {
    if (!isSupabaseConfigured || !supabase) {
      return { items: [], error: 'Not connected' };
    }
    const { data, error } = await supabase.storage
      .from(CHAT_MEDIA_BUCKET)
      .createSignedUrls(paths, expiresInSeconds);
    if (error) {
      return { items: [], error: error.message };
    }
    const items: SignedUrlBatchItem[] = (data || []).map((row: any) => ({
      path: typeof row?.path === 'string' ? row.path : null,
      signedUrl: typeof row?.signedUrl === 'string' ? row.signedUrl : null,
      error: row?.error ? String(row.error) : null,
    }));
    return { items, error: null };
  };

  const signBatch = options?.signBatch ?? defaultSignBatch;

  // Keyed by `${userId}::${conversationId}::${storagePath}` so users & conversations stay strictly isolated.
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<string | null>>();

  const cacheKey = (userId: string, conversationId: string, storagePath: string) =>
    `${userId}::${conversationId}::${storagePath}`;

  const pruneUser = (activeUserId?: string | null) => {
    if (!activeUserId) {
      cache.clear();
      return;
    }
    const prefix = `${activeUserId}::`;
    for (const k of cache.keys()) {
      if (!k.startsWith(prefix)) cache.delete(k);
    }
  };

  const pruneConversations = (
    userId: string | null | undefined,
    activeConversationIds: Iterable<string>
  ) => {
    if (!userId) {
      cache.clear();
      return;
    }
    const activeSet = new Set(activeConversationIds);
    const prefix = `${userId}::`;
    for (const k of cache.keys()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const sep = rest.indexOf('::');
      const convId = sep >= 0 ? rest.slice(0, sep) : rest;
      if (!activeSet.has(convId)) cache.delete(k);
    }
  };

  const evictConversation = (userId: string | null | undefined, conversationId: string) => {
    if (!userId || !conversationId) return;
    const prefix = `${userId}::${conversationId}::`;
    for (const k of cache.keys()) {
      if (k.startsWith(prefix)) cache.delete(k);
    }
  };

  const invalidateRef = (
    userId: string | null | undefined,
    conversationId: string,
    rawRef: string
  ) => {
    if (!userId || !conversationId || !rawRef) return;
    const c = classifyChatMediaRef(rawRef, getCurrentSupabaseUrl());
    if (c.kind === 'storage-path') {
      cache.delete(cacheKey(userId, conversationId, c.path));
    }
  };

  const resolveForConversation = async (
    input: ResolveConversationMediaInput
  ): Promise<ResolveConversationMediaResult> => {
    const { userId, conversationId, isParticipant, messages, forceRefreshRefs } = input;
    const currentSupaUrl = getCurrentSupabaseUrl();

    if (!userId || !conversationId || !isParticipant) {
      if (userId && conversationId) evictConversation(userId, conversationId);
      return {
        urlsByRef: {},
        legacyMigrationRefs: [],
        failedRefs: [],
        nextRefreshAtMs: null,
      };
    }

    const forcePaths = new Set<string>();
    if (forceRefreshRefs) {
      for (const r of forceRefreshRefs) {
        const c = classifyChatMediaRef(r, currentSupaUrl);
        if (c.kind === 'storage-path') forcePaths.add(c.path);
      }
    }

    const urlsByRef: Record<string, string> = {};
    const legacyMigrationSet = new Set<string>();
    const failedSet = new Set<string>();
    const pathToRawRefs = new Map<string, Set<string>>();
    const pathToTtlSeconds = new Map<string, number>();

    const registerRawRef = (raw: unknown, requiredTtlSeconds: number) => {
      if (typeof raw !== 'string' || !raw.trim()) return;
      const trimmed = raw.trim();
      const c = classifyChatMediaRef(trimmed, currentSupaUrl);
      if (c.kind === 'local') {
        urlsByRef[trimmed] = c.url;
        return;
      }
      if (c.kind === 'legacy-external') {
        urlsByRef[trimmed] = c.url;
        if (c.needsManualMigration) {
          legacyMigrationSet.add(c.url);
          flagLegacyExternalMediaRef(c.url);
        }
        return;
      }
      if (c.kind === 'storage-path') {
        let set = pathToRawRefs.get(c.path);
        if (!set) {
          set = new Set<string>();
          pathToRawRefs.set(c.path, set);
        }
        set.add(trimmed);
        set.add(c.path);
        const prevTtl = pathToTtlSeconds.get(c.path);
        pathToTtlSeconds.set(
          c.path,
          prevTtl === undefined ? requiredTtlSeconds : Math.min(prevTtl, requiredTtlSeconds)
        );
      }
    };

    for (const msg of messages) {
      registerRawRef(msg.audioUrl, audioVideoTtlSeconds);
      registerRawRef(msg.videoNoteUrl, audioVideoTtlSeconds);
      registerRawRef(msg.videoUrl, audioVideoTtlSeconds);
      if (Array.isArray(msg.photos)) {
        for (const p of msg.photos) registerRawRef(p, imageTtlSeconds);
      }
      if (msg.media && typeof msg.media === 'object') {
        const rawMediaSingle = pickMediaString(
          (msg.media as any).path ?? (msg.media as any).storagePath ?? (msg.media as any).url
        );
        const payloadKind = inferMediaPayloadKind(msg, rawMediaSingle || undefined);
        const extracted = extractMediaPayloadRefs(payloadKind, msg.media, currentSupaUrl);
        if (extracted.singleRef) {
          registerRawRef(
            extracted.singleRef,
            payloadKind === 'photo' ? imageTtlSeconds : audioVideoTtlSeconds
          );
        }
        if (extracted.photoRefs) {
          for (const p of extracted.photoRefs) registerRawRef(p, imageTtlSeconds);
        }
      }
    }

    const currentNow = now();
    const uncachedByTtl = new Map<number, string[]>();
    const inflightWaiters: Array<{ path: string; promise: Promise<string | null> }> = [];
    let nextRefreshAtMs: number | null = null;

    const recordNextRefresh = (expiresAtMs: number) => {
      const refreshAt = Math.max(currentNow + 1000, expiresAtMs - refreshBufferMs);
      if (nextRefreshAtMs === null || refreshAt < nextRefreshAtMs) {
        nextRefreshAtMs = refreshAt;
      }
    };

    for (const path of pathToRawRefs.keys()) {
      const key = cacheKey(userId, conversationId, path);
      const requiredTtl = pathToTtlSeconds.get(path) ?? imageTtlSeconds;
      if (!forcePaths.has(path)) {
        const cached = cache.get(key);
        if (cached) {
          const effectiveExpiresAtMs =
            cached.ttlSeconds > requiredTtl
              ? Math.min(cached.expiresAtMs, cached.createdAtMs + requiredTtl * 1000)
              : cached.expiresAtMs;
          if (effectiveExpiresAtMs - refreshBufferMs > currentNow) {
            const refs = pathToRawRefs.get(path)!;
            for (const r of refs) urlsByRef[r] = cached.signedUrl;
            recordNextRefresh(effectiveExpiresAtMs);
            continue;
          }
        }
      } else {
        cache.delete(key);
      }

      const existingInflight = inflight.get(key);
      if (existingInflight && !forcePaths.has(path)) {
        inflightWaiters.push({ path, promise: existingInflight });
      } else {
        const list = uncachedByTtl.get(requiredTtl) || [];
        list.push(path);
        uncachedByTtl.set(requiredTtl, list);
      }
    }

    if (uncachedByTtl.size > 0) {
      for (const [groupTtlSeconds, groupPaths] of uncachedByTtl.entries()) {
        for (let i = 0; i < groupPaths.length; i += MAX_SIGN_BATCH_SIZE) {
          const chunk = groupPaths.slice(i, i + MAX_SIGN_BATCH_SIZE);
          const batchPromise = (async () => {
            try {
              const { items, error } = await signBatch(chunk, groupTtlSeconds);
              if (error || !Array.isArray(items)) {
                return new Map<string, { signedUrl: string; expiresAtMs: number }>();
              }
              const signedMap = new Map<string, { signedUrl: string; expiresAtMs: number }>();
              const fallbackExp = now() + groupTtlSeconds * 1000;
              for (const item of items) {
                if (!item.path || !item.signedUrl || item.error) continue;
                const normalized = normalizeStorageObjectPath(item.path) || item.path;
                const expiresAtMs = parseSignedUrlExpiryMs(item.signedUrl, fallbackExp);
                signedMap.set(normalized, { signedUrl: item.signedUrl, expiresAtMs });
              }
              return signedMap;
            } catch {
              return new Map<string, { signedUrl: string; expiresAtMs: number }>();
            }
          })();

          for (const p of chunk) {
            const key = cacheKey(userId, conversationId, p);
            const itemPromise = batchPromise.then((signedMap) => {
              const hit = signedMap.get(p);
              if (!hit) return null;
              cache.set(key, {
                signedUrl: hit.signedUrl,
                expiresAtMs: hit.expiresAtMs,
                createdAtMs: now(),
                ttlSeconds: groupTtlSeconds,
              });
              return hit.signedUrl;
            });
            inflight.set(key, itemPromise);
            inflightWaiters.push({ path: p, promise: itemPromise });
            void itemPromise.finally(() => {
              if (inflight.get(key) === itemPromise) {
                inflight.delete(key);
              }
            });
          }
        }
      }
    }

    if (inflightWaiters.length > 0) {
      const settled = await Promise.all(
        inflightWaiters.map(async ({ path, promise }) => ({
          path,
          signedUrl: await promise,
        }))
      );
      for (const { path, signedUrl } of settled) {
        const refs = pathToRawRefs.get(path);
        if (!refs) continue;
        if (signedUrl) {
          for (const r of refs) urlsByRef[r] = signedUrl;
          const entry = cache.get(cacheKey(userId, conversationId, path));
          if (entry) {
            const requiredTtl = pathToTtlSeconds.get(path) ?? entry.ttlSeconds;
            const effectiveExpiresAtMs =
              entry.ttlSeconds > requiredTtl
                ? Math.min(entry.expiresAtMs, entry.createdAtMs + requiredTtl * 1000)
                : entry.expiresAtMs;
            recordNextRefresh(effectiveExpiresAtMs);
          }
        } else {
          failedSet.add(path);
        }
      }
    }

    return {
      urlsByRef,
      legacyMigrationRefs: [...legacyMigrationSet],
      failedRefs: [...failedSet],
      nextRefreshAtMs,
    };
  };

  return {
    resolveForConversation,
    pruneUser,
    pruneConversations,
    evictConversation,
    invalidateRef,
    getCacheSize: () => cache.size,
    hasCachedEntry: (userId: string, conversationId: string, rawRef: string) => {
      const c = classifyChatMediaRef(rawRef, getCurrentSupabaseUrl());
      if (c.kind !== 'storage-path') return false;
      return cache.has(cacheKey(userId, conversationId, c.path));
    },
  };
}

export const chatMediaResolver = createChatMediaResolver();
