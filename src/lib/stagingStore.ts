/**
 * Staging-only content store & production overlay layer.
 *
 * Strictly active ONLY when `isStagingEnv()` is true (VITE_APP_ENV === "staging").
 * - Writes go to `/.netlify/functions/staging-content` backed by GitHub (`staging-content/content.json` on `development`).
 * - If the remote staging endpoint is unavailable or returns an error, throws `StagingStoreError` visibly
 *   and NEVER falls back to production Supabase tables, RPCs, or Storage.
 * - Provides pure overlay helpers for Spots, Events, Your Next Move collections, Radas (Asks), and Outings.
 */

import {
  isStagingEnv,
  makeStagingId,
  STAGING_CONTENT_TYPES,
  type StagingContentType,
} from './appEnv';

export type StagingRecordStatus = 'new' | 'edited' | 'deleted';

export interface StagingRecord<T = any> {
  id: string;
  type: StagingContentType;
  status: StagingRecordStatus;
  updatedAt: string;
  updatedBy?: string | null;
  /** Full item payload for `new` and `edited` records; optional metadata snapshot for `deleted` tombstones. */
  data: T | null;
  /** Optional human note describing why it was staged or deleted. */
  note?: string;
  /** References to related staged or production IDs (e.g., spotId, businessId, planRef). */
  refs?: Record<string, string>;
}

export interface StagingYnmDayState {
  weekStart: string;
  dow: number;
  status: 'draft' | 'published';
  publishedAt?: string | null;
  publishedBy?: string | null;
}

export interface StagingMediaEntry {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  path?: string;
  createdAt: string;
  storage: 'github' | 'inline-data-url' | 'local-only';
}

export interface StagingDocument {
  version: 1;
  updatedAt: string | null;
  updatedBy: string | null;
  revision: number;
  spots: Record<string, StagingRecord<any>>;
  events: Record<string, StagingRecord<any>>;
  ynmCollections: Record<string, StagingRecord<any>>;
  ynmDayStates: Record<string, StagingYnmDayState>;
  asks: Record<string, StagingRecord<any>>;
  outings: Record<string, StagingRecord<any>>;
  media: Record<string, StagingMediaEntry>;
}

export type StagingStorageMode = 'github' | 'local-only' | 'disabled' | 'error';

export interface StagingSnapshot {
  doc: StagingDocument;
  sha: string | null;
  mode: StagingStorageMode;
  branch?: string | null;
  error?: string | null;
}

export const STAGING_CONTENT_UPDATED_EVENT = 'radaa:staging-content-updated';
export const STAGING_ENDPOINT = '/.netlify/functions/staging-content';
const LOCAL_STAGING_KEY = 'radaa_staging_local_overlay_v1';
const MAX_IMPORT_BYTES = 2_500_000;
const MAX_INLINE_MEDIA_BYTES = 700_000;
const ALLOWED_STATUSES = new Set<StagingRecordStatus>(['new', 'edited', 'deleted']);
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const URL_FIELDS = new Set([
  'img',
  'image',
  'thumbnail',
  'url',
  'media_url',
  'spotImage',
  'cover_image',
  'avatar',
  'hostAvatar',
  'userAvatar',
]);

export class StagingStoreError extends Error {
  readonly status?: number;
  readonly code: string;
  constructor(message: string, opts?: { status?: number; code?: string }) {
    super(message);
    this.name = 'StagingStoreError';
    this.status = opts?.status;
    this.code = opts?.code || 'STAGING_STORE_ERROR';
  }
}

export function emptyStagingDocument(): StagingDocument {
  return {
    version: 1,
    updatedAt: null,
    updatedBy: null,
    revision: 0,
    spots: {},
    events: {},
    ynmCollections: {},
    ynmDayStates: {},
    asks: {},
    outings: {},
    media: {},
  };
}

export function isSafeStagingUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return true;
  if (/^blob:/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function validateUrlsDeep(value: unknown, path = 'root', depth = 0): string | null {
  if (depth > 8) return `Payload nested too deeply at ${path}.`;
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const err = validateUrlsDeep(value[i], `${path}[${i}]`, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' && URL_FIELDS.has(key) && v.trim().length > 0) {
      if (!isSafeStagingUrl(v)) {
        return `Unsafe URL scheme in "${path}.${key}". Only http(s) URLs or safe image data URLs are allowed.`;
      }
    } else if (Array.isArray(v) && (key === 'images' || key === 'photos')) {
      for (let i = 0; i < v.length; i++) {
        if (typeof v[i] === 'string' && !isSafeStagingUrl(v[i])) {
          return `Unsafe image URL in "${path}.${key}[${i}]".`;
        }
      }
    } else if (v && typeof v === 'object') {
      const err = validateUrlsDeep(v, `${path}.${key}`, depth + 1);
      if (err) return err;
    }
  }
  return null;
}

function normalizeSection(
  rawSection: unknown,
  type: StagingContentType
): { map: Record<string, StagingRecord<any>>; error: string | null } {
  const out: Record<string, StagingRecord<any>> = {};
  if (rawSection === undefined || rawSection === null) return { map: out, error: null };
  if (typeof rawSection !== 'object' || Array.isArray(rawSection)) {
    return { map: out, error: `Section "${type}" must be an object.` };
  }
  for (const [key, entry] of Object.entries(rawSection as Record<string, any>)) {
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { map: out, error: `Invalid record key in "${type}".` };
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { map: out, error: `Entry "${type}.${key}" must be an object.` };
    }
    const status = String(entry.status || '') as StagingRecordStatus;
    if (!ALLOWED_STATUSES.has(status)) {
      return { map: out, error: `Entry "${type}.${key}" has invalid status "${entry.status}".` };
    }
    const id = String(entry.id || key);
    const data = entry.data === undefined ? null : entry.data;
    if (status !== 'deleted' && (data === null || typeof data !== 'object')) {
      return { map: out, error: `Entry "${type}.${key}" with status "${status}" must include data object.` };
    }
    const urlErr = validateUrlsDeep(data, `${type}.${key}`);
    if (urlErr) return { map: out, error: urlErr };
    out[id] = {
      id,
      type,
      status,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
      updatedBy: typeof entry.updatedBy === 'string' ? entry.updatedBy : null,
      data,
      ...(typeof entry.note === 'string' ? { note: entry.note.slice(0, 500) } : {}),
      ...(entry.refs && typeof entry.refs === 'object' && !Array.isArray(entry.refs)
        ? { refs: entry.refs as Record<string, string> }
        : {}),
    };
  }
  return { map: out, error: null };
}

export function validateStagingDocument(
  raw: unknown
): { doc: StagingDocument | null; error: string | null } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { doc: null, error: 'Staging document must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== 1) {
    return { doc: null, error: `Unsupported staging document version: ${String(obj.version)}.` };
  }

  const next = emptyStagingDocument();
  next.updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : null;
  next.updatedBy = typeof obj.updatedBy === 'string' ? obj.updatedBy : null;
  next.revision = typeof obj.revision === 'number' && Number.isFinite(obj.revision) ? Math.max(0, Math.floor(obj.revision)) : 0;

  for (const type of STAGING_CONTENT_TYPES) {
    const res = normalizeSection(obj[type], type);
    if (res.error) return { doc: null, error: res.error };
    next[type] = res.map;
  }

  if (obj.ynmDayStates && typeof obj.ynmDayStates === 'object' && !Array.isArray(obj.ynmDayStates)) {
    for (const [key, val] of Object.entries(obj.ynmDayStates as Record<string, any>)) {
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!val || typeof val !== 'object') continue;
      const dow = Number(val.dow);
      if (!Number.isInteger(dow) || dow < 1 || dow > 7) continue;
      const weekStart = String(val.weekStart || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) continue;
      next.ynmDayStates[`${weekStart}:${dow}`] = {
        weekStart,
        dow,
        status: val.status === 'published' ? 'published' : 'draft',
        publishedAt: typeof val.publishedAt === 'string' ? val.publishedAt : null,
        publishedBy: typeof val.publishedBy === 'string' ? val.publishedBy : null,
      };
    }
  }

  if (obj.media && typeof obj.media === 'object' && !Array.isArray(obj.media)) {
    for (const [key, val] of Object.entries(obj.media as Record<string, any>)) {
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!val || typeof val !== 'object') continue;
      const url = String(val.url || '');
      if (!isSafeStagingUrl(url)) {
        return { doc: null, error: `Unsafe media URL in "media.${key}".` };
      }
      next.media[key] = {
        id: String(val.id || key),
        name: String(val.name || 'image'),
        mimeType: String(val.mimeType || 'image/jpeg'),
        sizeBytes: Number(val.sizeBytes || 0),
        url,
        ...(typeof val.path === 'string' ? { path: val.path } : {}),
        createdAt: typeof val.createdAt === 'string' ? val.createdAt : new Date().toISOString(),
        storage: val.storage === 'github' || val.storage === 'local-only' ? val.storage : 'inline-data-url',
      };
    }
  }

  return { doc: next, error: null };
}

export function serializeStagingExport(doc: StagingDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function parseStagingImportJson(
  jsonText: string
): { doc: StagingDocument | null; error: string | null } {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    return { doc: null, error: 'Import file is empty.' };
  }
  if (jsonText.length > MAX_IMPORT_BYTES) {
    return { doc: null, error: 'Import file is too large (max 2.5 MB).' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { doc: null, error: 'Invalid JSON file. Could not parse staging content.' };
  }
  return validateStagingDocument(parsed);
}

// =====================================================================
// PURE OVERLAY HELPERS (never mutate production arrays)
// =====================================================================

export function overlayCollection<T extends { id?: string | number }>(
  prodItems: T[],
  section: Record<string, StagingRecord<T>> | undefined | null,
  getId: (item: T) => string = (item) => String(item?.id ?? '')
): T[] {
  if (!section || Object.keys(section).length === 0) return prodItems;

  const deletedIds = new Set<string>();
  const editedMap = new Map<string, T>();
  const created: T[] = [];

  for (const [key, rec] of Object.entries(section)) {
    const id = String(rec?.id || key);
    if (rec.status === 'deleted') {
      deletedIds.add(id);
    } else if (rec.status === 'edited' && rec.data) {
      editedMap.set(id, { ...rec.data, __stagingStatus: 'edited' } as T);
    } else if (rec.status === 'new' && rec.data) {
      created.push({ ...rec.data, __stagingStatus: 'new' } as T);
    }
  }

  const out: T[] = [];
  const seen = new Set<string>();

  for (const item of created) {
    const id = getId(item);
    if (!id || deletedIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }

  for (const item of prodItems || []) {
    const id = getId(item);
    if (id && deletedIds.has(id)) continue;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    if (id && editedMap.has(id)) {
      const override = editedMap.get(id)!;
      out.push({ ...item, ...override });
      editedMap.delete(id);
    } else {
      out.push(item);
    }
  }

  // Include edited overrides whose base production record wasn't in this slice
  for (const [id, override] of editedMap.entries()) {
    if (deletedIds.has(id) || seen.has(id)) continue;
    out.unshift(override);
  }

  return out;
}

export function overlaySpots<T extends { id?: string | number }>(prod: T[], doc?: StagingDocument | null): T[] {
  return overlayCollection(prod, doc?.spots);
}

export function overlayEvents<T extends { id?: string | number }>(prod: T[], doc?: StagingDocument | null): T[] {
  return overlayCollection(prod, doc?.events);
}

export function overlayOutings<T extends { id?: string | number }>(prod: T[], doc?: StagingDocument | null): T[] {
  return overlayCollection(prod, doc?.outings);
}

export function overlayAsks<T extends { id?: string | number }>(prod: T[], doc?: StagingDocument | null): T[] {
  return overlayCollection(prod, doc?.asks);
}

export function overlayYnmCollections<T extends { id?: string | number; week_start?: string; dow?: number; position?: number }>(
  prod: T[],
  doc: StagingDocument | null | undefined,
  weekStart?: string,
  dow?: number
): T[] {
  const merged = overlayCollection(prod, doc?.ynmCollections);
  return merged
    .filter((c) => {
      if (weekStart && c.week_start && c.week_start !== weekStart) return false;
      if (dow !== undefined && c.dow !== undefined && Number(c.dow) !== Number(dow)) return false;
      return true;
    })
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
}

export function countStagedRecords(doc: StagingDocument | null | undefined): {
  total: number;
  byType: Record<StagingContentType, number>;
} {
  const byType: Record<StagingContentType, number> = {
    spots: 0,
    events: 0,
    ynmCollections: 0,
    asks: 0,
    outings: 0,
  };
  if (!doc) return { total: 0, byType };
  let total = 0;
  for (const type of STAGING_CONTENT_TYPES) {
    const c = Object.keys(doc[type] || {}).length;
    byType[type] = c;
    total += c;
  }
  return { total, byType };
}

export function getStagedGroups(doc: StagingDocument | null | undefined): Record<StagingContentType, StagingRecord<any>[]> {
  const groups: Record<StagingContentType, StagingRecord<any>[]> = {
    spots: [],
    events: [],
    ynmCollections: [],
    asks: [],
    outings: [],
  };
  if (!doc) return groups;
  for (const type of STAGING_CONTENT_TYPES) {
    groups[type] = Object.values(doc[type] || {}).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }
  return groups;
}

// =====================================================================
// CLIENT STATE & REMOTE PERSISTENCE (GitHub via Netlify Function)
// =====================================================================

let cachedSnapshot: StagingSnapshot = {
  doc: emptyStagingDocument(),
  sha: null,
  mode: 'disabled',
  branch: null,
  error: null,
};
let loadPromise: Promise<StagingSnapshot> | null = null;
let authTokenProvider: (() => Promise<string | null>) | null = null;
let localFallbackAllowed = false;

/** Registers a callback returning the active Supabase session access token for Netlify Function auth. */
export function setStagingAuthTokenProvider(fn: (() => Promise<string | null>) | null): void {
  authTokenProvider = fn;
}

/**
 * Explicitly controls whether an unreachable Netlify staging endpoint may store changes
 * in localStorage (device-only) or must fail immediately.
 * Default is FALSE so misconfigured staging fails visibly instead of faking persistence.
 */
export function setStagingLocalFallbackAllowed(allowed: boolean): void {
  localFallbackAllowed = allowed;
}

export function getStagingSnapshot(): StagingSnapshot {
  return cachedSnapshot;
}

export function getStagingDocumentSync(): StagingDocument | null {
  if (!isStagingEnv()) return null;
  return cachedSnapshot.doc;
}

function notifyStagingUpdated(snapshot: StagingSnapshot): void {
  cachedSnapshot = snapshot;
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(STAGING_CONTENT_UPDATED_EVENT, { detail: snapshot }));
    }
  } catch {
    // Non-browser environment
  }
}

function readLocalStagingDoc(): StagingDocument | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LOCAL_STAGING_KEY);
    if (!raw) return null;
    const res = parseStagingImportJson(raw);
    return res.doc;
  } catch {
    return null;
  }
}

function writeLocalStagingDoc(doc: StagingDocument): void {
  try {
    if (typeof localStorage === 'undefined') {
      throw new StagingStoreError('Browser storage is unavailable for staging.', { code: 'STORAGE_UNAVAILABLE' });
    }
    localStorage.setItem(LOCAL_STAGING_KEY, JSON.stringify(doc));
  } catch (err: any) {
    if (err instanceof StagingStoreError) throw err;
    throw new StagingStoreError(
      `Could not persist staging content locally: ${err?.message || 'storage quota exceeded'}.`,
      { code: 'STORAGE_WRITE_FAILED' }
    );
  }
}

async function getBearerHeader(): Promise<Record<string, string>> {
  if (!authTokenProvider) return {};
  try {
    const token = await authTokenProvider();
    if (token) return { Authorization: `Bearer ${token}` };
  } catch {
    // Missing token will cause the server to respond with 401
  }
  return {};
}

export interface StagingTransport {
  fetchImpl?: typeof fetch;
  endpoint?: string;
  token?: string | null;
}

export async function loadStagingStore(force = false, transport?: StagingTransport): Promise<StagingSnapshot> {
  if (!isStagingEnv()) {
    const disabled: StagingSnapshot = {
      doc: emptyStagingDocument(),
      sha: null,
      mode: 'disabled',
      branch: null,
      error: null,
    };
    cachedSnapshot = disabled;
    return disabled;
  }

  if (!force && loadPromise && !transport) return loadPromise;

  const task = (async (): Promise<StagingSnapshot> => {
    const fetchFn = transport?.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
    const endpoint = transport?.endpoint ?? STAGING_ENDPOINT;

    if (!fetchFn) {
      const localDoc = readLocalStagingDoc();
      if (localFallbackAllowed && localDoc) {
        const snap: StagingSnapshot = { doc: localDoc, sha: null, mode: 'local-only', branch: null, error: null };
        notifyStagingUpdated(snap);
        return snap;
      }
      const errSnap: StagingSnapshot = {
        doc: cachedSnapshot.doc,
        sha: null,
        mode: 'error',
        error: 'Staging endpoint is unavailable (fetch not supported in this environment).',
      };
      notifyStagingUpdated(errSnap);
      return errSnap;
    }

    try {
      const auth = transport?.token ? { Authorization: `Bearer ${transport.token}` } : await getBearerHeader();
      const res = await fetchFn(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json', ...auth },
      });

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new StagingStoreError(
          `Staging content endpoint returned non-JSON response (${res.status}). Configure Netlify staging function & GitHub env vars.`,
          { status: res.status, code: 'ENDPOINT_NOT_CONFIGURED' }
        );
      }

      const payload = await res.json();
      if (!res.ok) {
        throw new StagingStoreError(
          payload?.error || `Failed to load staging content (${res.status}).`,
          { status: res.status, code: payload?.code || 'LOAD_FAILED' }
        );
      }

      const parsed = validateStagingDocument(payload?.content ?? payload?.doc ?? payload);
      if (!parsed.doc) {
        throw new StagingStoreError(parsed.error || 'Staging content document is invalid.', {
          code: 'INVALID_DOCUMENT',
        });
      }

      const snap: StagingSnapshot = {
        doc: parsed.doc,
        sha: typeof payload?.sha === 'string' ? payload.sha : null,
        mode: 'github',
        branch: typeof payload?.branch === 'string' ? payload.branch : 'development',
        error: null,
      };
      notifyStagingUpdated(snap);
      return snap;
    } catch (err: any) {
      const message = err?.message || 'Unable to reach staging content store.';
      if (localFallbackAllowed) {
        const localDoc = readLocalStagingDoc() || emptyStagingDocument();
        const snap: StagingSnapshot = {
          doc: localDoc,
          sha: null,
          mode: 'local-only',
          branch: null,
          error: `${message} Using device-only staging storage until GitHub staging endpoint is configured.`,
        };
        notifyStagingUpdated(snap);
        return snap;
      }
      const errSnap: StagingSnapshot = {
        doc: cachedSnapshot.doc,
        sha: cachedSnapshot.sha,
        mode: 'error',
        branch: null,
        error: message,
      };
      notifyStagingUpdated(errSnap);
      return errSnap;
    } finally {
      if (!transport) loadPromise = null;
    }
  })();

  if (!transport) loadPromise = task;
  return task;
}

/** Ensures staging mode is active and persists a full mutated document back to GitHub (or throws). */
async function commitStagingDocument(
  mutate: (draft: StagingDocument) => StagingDocument,
  transport?: StagingTransport,
  actor?: string | null
): Promise<StagingSnapshot> {
  if (!isStagingEnv()) {
    throw new StagingStoreError('Staging store cannot be written outside explicit staging environment.', {
      code: 'NOT_STAGING_ENV',
    });
  }

  const baseDoc = structuredCloneSafe(cachedSnapshot.doc || emptyStagingDocument());
  const nextDoc = mutate(baseDoc);
  nextDoc.version = 1;
  nextDoc.revision = (baseDoc.revision || 0) + 1;
  nextDoc.updatedAt = new Date().toISOString();
  if (actor !== undefined) nextDoc.updatedBy = actor;

  const validated = validateStagingDocument(nextDoc);
  if (!validated.doc) {
    throw new StagingStoreError(validated.error || 'Staging content failed validation.', {
      code: 'VALIDATION_FAILED',
    });
  }

  const fetchFn = transport?.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  const endpoint = transport?.endpoint ?? STAGING_ENDPOINT;

  if (!fetchFn) {
    if (localFallbackAllowed) {
      writeLocalStagingDoc(validated.doc);
      const localSnap: StagingSnapshot = {
        doc: validated.doc,
        sha: null,
        mode: 'local-only',
        branch: null,
        error: null,
      };
      notifyStagingUpdated(localSnap);
      return localSnap;
    }
    throw new StagingStoreError('Staging save failed: remote endpoint is unavailable.', {
      code: 'ENDPOINT_UNAVAILABLE',
    });
  }

  const auth = transport?.token ? { Authorization: `Bearer ${transport.token}` } : await getBearerHeader();
  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...auth,
      },
      body: JSON.stringify({
        baseSha: cachedSnapshot.sha,
        content: validated.doc,
        message: `chore(staging): update staged content rev ${validated.doc.revision}`,
      }),
    });
  } catch (err: any) {
    if (localFallbackAllowed) {
      writeLocalStagingDoc(validated.doc);
      const localSnap: StagingSnapshot = {
        doc: validated.doc,
        sha: null,
        mode: 'local-only',
        branch: null,
        error: `Saved on this device only (staging API unreachable: ${err?.message || 'network error'}).`,
      };
      notifyStagingUpdated(localSnap);
      return localSnap;
    }
    throw new StagingStoreError(
      `Staging save failed (never fell back to production): ${err?.message || 'network error'}.`,
      { code: 'NETWORK_ERROR' }
    );
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (localFallbackAllowed) {
      writeLocalStagingDoc(validated.doc);
      const localSnap: StagingSnapshot = {
        doc: validated.doc,
        sha: null,
        mode: 'local-only',
        branch: null,
        error: 'Saved on this device only (Netlify staging function not configured).',
      };
      notifyStagingUpdated(localSnap);
      return localSnap;
    }
    throw new StagingStoreError(
      `Staging save failed (${res.status}): staging endpoint is not configured on this deployment. Production was NOT modified.`,
      { status: res.status, code: 'ENDPOINT_NOT_CONFIGURED' }
    );
  }

  const payload = await res.json();
  if (res.status === 409) {
    throw new StagingStoreError(
      payload?.error || 'Conflict: staging content was updated elsewhere. Reload staging content and retry.',
      { status: 409, code: 'CONFLICT' }
    );
  }
  if (!res.ok) {
    throw new StagingStoreError(
      payload?.error || `Staging save failed (${res.status}). Production was NOT modified.`,
      { status: res.status, code: payload?.code || 'SAVE_FAILED' }
    );
  }

  const snap: StagingSnapshot = {
    doc: validated.doc,
    sha: typeof payload?.sha === 'string' ? payload.sha : cachedSnapshot.sha,
    mode: 'github',
    branch: typeof payload?.branch === 'string' ? payload.branch : 'development',
    error: null,
  };
  notifyStagingUpdated(snap);
  return snap;
}

function structuredCloneSafe<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

// =====================================================================
// HIGH-LEVEL STAGING MUTATIONS
// =====================================================================

export async function stageUpsertRecord<T = any>(
  type: StagingContentType,
  item: T & { id?: string | number },
  opts?: {
    isNew?: boolean;
    note?: string;
    actor?: string | null;
    refs?: Record<string, string>;
    transport?: StagingTransport;
  }
): Promise<StagingRecord<T>> {
  const rawId = item?.id !== undefined && item?.id !== null && String(item.id).trim() !== ''
    ? String(item.id)
    : makeStagingId(type);
  const existing = cachedSnapshot.doc[type]?.[rawId];
  const status: StagingRecordStatus = opts?.isNew
    ? 'new'
    : existing?.status === 'new'
    ? 'new'
    : 'edited';

  const record: StagingRecord<T> = {
    id: rawId,
    type,
    status,
    updatedAt: new Date().toISOString(),
    updatedBy: opts?.actor ?? null,
    data: { ...item, id: rawId },
    ...(opts?.note ? { note: opts.note } : {}),
    ...(opts?.refs ? { refs: opts.refs } : {}),
  };

  await commitStagingDocument(
    (draft) => {
      draft[type] = { ...draft[type], [rawId]: record };
      return draft;
    },
    opts?.transport,
    opts?.actor
  );

  return record;
}

export async function stageDeleteRecord(
  type: StagingContentType,
  id: string | number,
  opts?: {
    snapshot?: any;
    note?: string;
    actor?: string | null;
    transport?: StagingTransport;
  }
): Promise<void> {
  const key = String(id);
  const existing = cachedSnapshot.doc[type]?.[key];

  await commitStagingDocument(
    (draft) => {
      const nextSection = { ...draft[type] };
      if (existing?.status === 'new') {
        // Brand-new staged item removed completely before ever reaching prod
        delete nextSection[key];
      } else {
        // Existing prod item marked with a tombstone so it disappears on staging only
        nextSection[key] = {
          id: key,
          type,
          status: 'deleted',
          updatedAt: new Date().toISOString(),
          updatedBy: opts?.actor ?? null,
          data: opts?.snapshot ? structuredCloneSafe(opts.snapshot) : (existing?.data ?? null),
          ...(opts?.note ? { note: opts.note } : {}),
        };
      }
      draft[type] = nextSection;
      return draft;
    },
    opts?.transport,
    opts?.actor
  );
}

/** Discards a single staging record/override/tombstone (restoring the underlying production record on staging). */
export async function stageDiscardRecord(
  type: StagingContentType,
  id: string | number,
  opts?: { actor?: string | null; transport?: StagingTransport }
): Promise<void> {
  const key = String(id);
  await commitStagingDocument(
    (draft) => {
      const nextSection = { ...draft[type] };
      delete nextSection[key];
      draft[type] = nextSection;
      return draft;
    },
    opts?.transport,
    opts?.actor
  );
}

export async function stageSetYnmDayState(
  weekStart: string,
  dow: number,
  status: 'draft' | 'published',
  opts?: { actor?: string | null; transport?: StagingTransport }
): Promise<StagingYnmDayState> {
  const state: StagingYnmDayState = {
    weekStart: weekStart.slice(0, 10),
    dow,
    status,
    publishedAt: status === 'published' ? new Date().toISOString() : null,
    publishedBy: status === 'published' ? (opts?.actor ?? null) : null,
  };
  await commitStagingDocument(
    (draft) => {
      draft.ynmDayStates = { ...draft.ynmDayStates, [`${state.weekStart}:${dow}`]: state };
      return draft;
    },
    opts?.transport,
    opts?.actor
  );
  return state;
}

export async function stageImportDocument(
  importedDoc: StagingDocument,
  opts?: { actor?: string | null; transport?: StagingTransport }
): Promise<StagingSnapshot> {
  return commitStagingDocument(
    () => structuredCloneSafe(importedDoc),
    opts?.transport,
    opts?.actor
  );
}

export function _resetStagingStoreForTest(snapshot?: Partial<StagingSnapshot>): void {
  cachedSnapshot = {
    doc: snapshot?.doc ?? emptyStagingDocument(),
    sha: snapshot?.sha ?? null,
    mode: snapshot?.mode ?? (isStagingEnv() ? 'github' : 'disabled'),
    branch: snapshot?.branch ?? null,
    error: snapshot?.error ?? null,
  };
  loadPromise = null;
  localFallbackAllowed = false;
  authTokenProvider = null;
}

// =====================================================================
// STAGING MEDIA HANDLING (NEVER uploads to production Supabase Storage)
// =====================================================================

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('FileReader unavailable in this environment.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read staged image file.'));
    reader.readAsDataURL(blob);
  });
}

async function compressImageIfPossible(file: File, maxDim = 1024, quality = 0.78): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number }> {
  if (typeof document !== 'undefined' && typeof createImageBitmap === 'function' && file.type.startsWith('image/')) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, maxDim / Math.max(bmp.width || 1, bmp.height || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
        if (blob && blob.size > 0) {
          const dataUrl = await blobToDataUrl(blob);
          return { dataUrl, mimeType: 'image/jpeg', sizeBytes: blob.size };
        }
      }
    } catch {
      // Fall through to raw data URL
    }
  }
  const dataUrl = await blobToDataUrl(file);
  return { dataUrl, mimeType: file.type || 'image/jpeg', sizeBytes: file.size || dataUrl.length };
}

/**
 * Stages an image file WITHOUT ever touching production Supabase Storage.
 * - Compresses the image when possible.
 * - Uploads to `staging-content/media/` via the Netlify staging endpoint when available.
 * - If remote media upload isn't available and image fits inline limits, stores safe data URL in staging doc.
 * - Fails loudly if oversized or disallowed MIME type (e.g. SVG / video > limit).
 */
export async function stageMediaFile(
  file: File,
  opts?: { transport?: StagingTransport; actor?: string | null }
): Promise<{ url: string; entry: StagingMediaEntry; warning?: string }> {
  if (!isStagingEnv()) {
    throw new StagingStoreError('stageMediaFile can only be used in explicit staging environment.', {
      code: 'NOT_STAGING_ENV',
    });
  }
  const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
  if (!allowedMimes.has((file.type || '').toLowerCase())) {
    throw new StagingStoreError(
      `Unsupported staging media type "${file.type || 'unknown'}". Use JPG, PNG, WebP, or GIF (videos are not uploaded on staging to protect production storage).`,
      { code: 'UNSUPPORTED_MEDIA_TYPE' }
    );
  }

  const compressed = await compressImageIfPossible(file);
  if (!isSafeStagingUrl(compressed.dataUrl)) {
    throw new StagingStoreError('Compressed staging image did not pass safety validation.', {
      code: 'UNSAFE_MEDIA_URL',
    });
  }

  const mediaId = `stg-media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const fetchFn = opts?.transport?.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  const endpoint = opts?.transport?.endpoint ?? STAGING_ENDPOINT;

  // Attempt isolated GitHub staging-content/media/ upload via Netlify function
  if (fetchFn) {
    try {
      const auth = opts?.transport?.token ? { Authorization: `Bearer ${opts.transport.token}` } : await getBearerHeader();
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth },
        body: JSON.stringify({
          action: 'upload-media',
          id: mediaId,
          fileName: file.name || 'image.jpg',
          mimeType: compressed.mimeType,
          dataUrl: compressed.dataUrl,
        }),
      });
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json') && res.ok) {
        const data = await res.json();
        if (typeof data?.url === 'string' && isSafeStagingUrl(data.url)) {
          const entry: StagingMediaEntry = {
            id: mediaId,
            name: file.name || 'image.jpg',
            mimeType: compressed.mimeType,
            sizeBytes: compressed.sizeBytes,
            url: data.url,
            path: data.path,
            createdAt: new Date().toISOString(),
            storage: 'github',
          };
          return { url: data.url, entry };
        }
      }
    } catch {
      // Fall through to inline staging check below — never Supabase Storage!
    }
  }

  if (compressed.sizeBytes > MAX_INLINE_MEDIA_BYTES) {
    throw new StagingStoreError(
      'Staging image is too large for inline staging storage (max 700 KB after compression) and remote staging media upload is unavailable. Production storage was NOT touched.',
      { code: 'MEDIA_TOO_LARGE' }
    );
  }

  const entry: StagingMediaEntry = {
    id: mediaId,
    name: file.name || 'image.jpg',
    mimeType: compressed.mimeType,
    sizeBytes: compressed.sizeBytes,
    url: compressed.dataUrl,
    createdAt: new Date().toISOString(),
    storage: localFallbackAllowed ? 'local-only' : 'inline-data-url',
  };

  return {
    url: compressed.dataUrl,
    entry,
    warning: 'Stored as compressed staging data URL (production Supabase Storage was NOT used).',
  };
}
