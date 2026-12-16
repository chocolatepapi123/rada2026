/** Asks: a one-line reason to meet. All changes go through database functions. */
import { supabase } from './supabase';
import { isCloudReady } from './socialsCloud';
import { readVideoSeconds } from './hostVideos';
import { isDemoMode } from './demoMode';
import { demoAcceptReply, demoCloseAsk, demoCreateAsk, demoDeclineReply, demoFetchAsks, demoFetchReplies, demoPassAsk, demoReplyToAsk, demoSearchPlans } from '../data/demoAsks';
import { isSupportedImageFile, isSupportedVideoFile } from '../utils/mediaUtils';
import { fetchLiveProfilesByIds, type LiveProfileFetcher } from './profileDirectory';
import { isStagingEnv, makeStagingId, StagingSafetyError } from './appEnv';
import { getStagingDocumentSync, overlayAsks, stageDeleteRecord, stageMediaFile, stageUpsertRecord } from './stagingStore';

import type { PlaceSelection } from './photon';

export interface Ask {
  id: string; body: string; area: string;
  place_name?: string | null; place_lat?: number | null; place_lng?: number | null; place_osm_id?: string | number | null;
  media_url: string | null; media_type: 'image' | 'video' | null;
  created_at: string; expires_at: string; user_id: string; handle: string | null; avatar: string | null;
  verified: boolean; trusted: boolean; mine: boolean; replies: number; replied: boolean;
  plan_kind: 'event' | 'spot' | null; plan_ref: string | null; plan_title: string | null;
}
export interface AskPlaceInput {
  name: string;
  district?: string | null;
  lat: number;
  lng: number;
  osm_id?: string | number | null;
}
export interface PlanHit { kind: 'event' | 'spot'; ref: string; title: string; subtitle: string | null }
export type PlanLink = { kind: 'event' | 'spot'; ref: string; title: string };
export interface AskReply { id: string; user_id: string; handle: string | null; avatar: string | null; verified: boolean; message: string; status: 'pending' | 'accepted' | 'declined'; created_at: string }

const clean = (m?: string) =>
  String(m || '')
    .replace(/^(?:[A-Z0-9]{5}|ERROR|PostgREST error):\s*/i, '')
    .trim() || 'Something went wrong. Please try again.';
const AREA_KEY = 'rada_asks_area';
export const getMyArea = (): string => { try { return localStorage.getItem(AREA_KEY) || ''; } catch { return ''; } };
export const setMyArea = (a: string) => { try { localStorage.setItem(AREA_KEY, a); } catch { /* private mode */ } };

export const MAX_MEDIA_MB = 25;
export const MAX_VIDEO_SECONDS = 30;

function logAskStage(stage: string, details?: Record<string, unknown>, level: 'info' | 'warn' | 'error' = 'info'): void {
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  if (details) fn(`[RADA Ask] ${stage}`, details);
  else fn(`[RADA Ask] ${stage}`);
}

export interface AskValidationInput {
  body: string;
  area?: string;
  expiresAt: Date;
  hasMedia: boolean;
  requireSelectedPlace?: boolean;
  hasSelectedPlace?: boolean;
}

/** Shared client-side validation run BEFORE uploading media or invoking create_ask. */
export function validateAskInput(input: AskValidationInput): string | null {
  if (!input.hasMedia) return 'Add a photo or video to post your rada.';
  if (input.requireSelectedPlace && !input.hasSelectedPlace) {
    return 'Pick a location from the list to post.';
  }
  if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) {
    return 'Pick a date and time for this rada to expire.';
  }
  if (input.expiresAt.getTime() < Date.now() + 5 * 60000) {
    return 'Pick an expiry at least 5 minutes from now.';
  }
  if (String(input.body || '').trim().length < 5) {
    return 'Say a little more, at least a few words.';
  }
  if (String(input.area || '').trim().length < 2) {
    return 'Pick a location from the list.';
  }
  return null;
}

export function formatAskStorageError(error: { message?: string; statusCode?: string | number; name?: string } | null | undefined): string {
  const raw = clean(error?.message);
  if (/bucket.*not found/i.test(raw)) {
    return 'Media upload failed: the "ask-media" storage bucket is missing or unavailable.';
  }
  if (/row-level security|permission|unauthorized|not authorized|policy|forbidden/i.test(raw)) {
    return 'Media upload was blocked by storage permissions. Please sign in again.';
  }
  if (/mime.*not supported|invalid.*mime|content[- ]type/i.test(raw)) {
    return 'This photo or video format is not supported for upload. Try JPG, PNG, WebP, or MP4.';
  }
  if (/exceeded.*size|maximum.*size|payload too large|413/i.test(raw)) {
    return `That file is too big to upload. Keep it under ${MAX_MEDIA_MB} MB.`;
  }
  if (/failed to fetch|network/i.test(raw)) {
    return 'Media upload failed due to a network error. Check your connection and try again.';
  }
  return `Media upload failed: ${raw}`;
}

export function formatCreateAskRpcError(error: { code?: string; message?: string; details?: string; hint?: string } | null | undefined): string {
  const code = String(error?.code || '').toUpperCase();
  const raw = clean(error?.message);
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(raw)) {
    return 'Could not post rada: the create_ask database function is missing or out of sync.';
  }
  if (code === '42501' || /row-level security|permission denied/i.test(raw)) {
    return 'Could not post rada: blocked by database permissions. Try signing in again.';
  }
  if (code === '42703' || /column .* does not exist/i.test(raw)) {
    return `Could not post rada: ${raw}`;
  }
  return raw;
}

/** Shrinks a photo to at most 1280px (JPEG) so it loads fast on mobile data. */
async function shrinkImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read this photo.')); i.src = url; });
    if (!img.width || !img.height) throw new Error('Could not read this photo.');
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Could not process this photo.');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not process this photo.'))), 'image/jpeg', 0.8));
  } finally { URL.revokeObjectURL(url); }
}

export interface UploadAskMediaDeps {
  demo?: boolean;
  cloudReady?: boolean;
  getUserId?: () => Promise<string | null>;
  shrink?: (file: File) => Promise<Blob>;
  readVideoSecondsFn?: (file: File) => Promise<number>;
  storageUpload?: (path: string, body: Blob, opts: { contentType: string; upsert: boolean }) => Promise<{ error: any }>;
  getPublicUrl?: (path: string) => string | null;
}

/** Uploads a photo or short video for an ask. Throws a readable message. */
export async function uploadAskMedia(
  file: File,
  deps?: UploadAskMediaDeps
): Promise<{ url: string; type: 'image' | 'video' }> {
  const isVideo = isSupportedVideoFile(file);
  const isImage = !isVideo && isSupportedImageFile(file);
  const extFromName = (file.name?.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  logAskStage('upload:start', {
    isVideo,
    isImage,
    fileType: file.type || '(empty)',
    ext: extFromName || '(none)',
    sizeBytes: file.size,
  });

  if (isStagingEnv()) {
    if (isVideo) {
      throw new Error('Video uploads are disabled on staging to protect production storage. Choose a JPG, PNG, WebP, or GIF image instead.');
    }
    const staged = await stageMediaFile(file);
    logAskStage('upload:done', { bucket: 'staging', type: 'image' });
    return { url: staged.url, type: 'image' };
  }

  if (deps?.demo ?? isDemoMode()) {
    logAskStage('upload:done', { bucket: 'demo', type: isVideo ? 'video' : 'image' });
    return { url: URL.createObjectURL(file), type: isVideo ? 'video' : 'image' }; // Demo Mode: stays on this device
  }

  if (!(deps?.cloudReady ?? isCloudReady())) {
    logAskStage('upload:error', { reason: 'cloud_not_configured' }, 'error');
    throw new Error('Could not upload media: cloud connection is not configured.');
  }

  let uid: string | null = null;
  if (deps?.getUserId) {
    uid = await deps.getUserId();
  } else {
    const { data: u, error: authErr } = await supabase.auth.getUser();
    if (authErr) {
      logAskStage('upload:auth_error', { message: authErr.message }, 'error');
      throw new Error(`Sign in required before posting (${clean(authErr.message)}).`);
    }
    uid = u.user?.id ?? null;
  }
  if (!uid) {
    logAskStage('upload:auth_missing', undefined, 'warn');
    throw new Error('Sign in first.');
  }

  if (!isVideo && !isImage) {
    logAskStage('upload:unsupported_media', { fileType: file.type || '(empty)', ext: extFromName || '(none)' }, 'warn');
    throw new Error('Choose a photo or a short video.');
  }
  if (file.size <= 0) {
    logAskStage('upload:empty_file', undefined, 'warn');
    throw new Error('The selected photo or video file appears to be empty.');
  }
  if (isVideo && file.size > MAX_MEDIA_MB * 1024 * 1024) {
    throw new Error(`That video is too big. Keep it under ${MAX_MEDIA_MB} MB.`);
  }

  let body: Blob = file;
  let ext = 'mp4';
  let type = file.type;
  if (isVideo) {
    const secs = await (deps?.readVideoSecondsFn ?? readVideoSeconds)(file);
    if (secs > MAX_VIDEO_SECONDS + 1) throw new Error(`Videos can be up to ${MAX_VIDEO_SECONDS} seconds.`);
    ext = file.type.includes('quicktime') ? 'mov' : file.type.includes('webm') ? 'webm' : 'mp4';
    type = type || (ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4');
  } else {
    try {
      body = await (deps?.shrink ?? shrinkImage)(file);
      ext = 'jpg';
      type = 'image/jpeg';
      logAskStage('upload:compress_ok', { outSizeBytes: body.size, outType: type });
    } catch (compressErr: any) {
      body = file;
      ext = extFromName || 'jpg';
      type = file.type || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'heic' ? 'image/heic' : ext === 'heif' ? 'image/heif' : 'image/jpeg');
      logAskStage('upload:compress_fallback', {
        reason: compressErr?.message || 'decode_failed',
        fallbackExt: ext,
        fallbackType: type,
      }, 'warn');
    }
  }
  if (body.size > MAX_MEDIA_MB * 1024 * 1024) throw new Error(`That file is too big. Keep it under ${MAX_MEDIA_MB} MB.`);

  const path = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  logAskStage('upload:storage_start', { bucket: 'ask-media', ext, contentType: type, sizeBytes: body.size });

  const uploadRes = deps?.storageUpload
    ? await deps.storageUpload(path, body, { contentType: type, upsert: false })
    : await supabase.storage.from('ask-media').upload(path, body, { contentType: type, upsert: false });

  if (uploadRes.error) {
    logAskStage('upload:storage_error', {
      bucket: 'ask-media',
      statusCode: uploadRes.error?.statusCode ?? uploadRes.error?.status ?? null,
      name: uploadRes.error?.name ?? null,
      message: uploadRes.error?.message ?? String(uploadRes.error),
    }, 'error');
    throw new Error(formatAskStorageError(uploadRes.error));
  }

  const publicUrl = deps?.getPublicUrl
    ? deps.getPublicUrl(path)
    : supabase.storage.from('ask-media').getPublicUrl(path).data.publicUrl;

  if (!publicUrl) {
    logAskStage('upload:public_url_missing', { bucket: 'ask-media' }, 'error');
    throw new Error('Media upload finished, but no public media URL was returned.');
  }

  const mediaType = isVideo ? 'video' : 'image';
  logAskStage('upload:done', { bucket: 'ask-media', type: mediaType });
  return { url: publicUrl, type: mediaType };
}

/** Replaces snapshotted ask author handle (bare, no @) and avatar with live `public.profiles` data. */
export async function hydrateAskIdentities<T extends { user_id?: string | null; handle?: string | null; avatar?: string | null }>(
  items: T[],
  fetchProfiles?: LiveProfileFetcher
): Promise<T[]> {
  if (!Array.isArray(items) || items.length === 0) return items;
  const profiles = await fetchLiveProfilesByIds(items.map((x) => x.user_id), fetchProfiles);
  if (profiles.size === 0) return items;
  return items.map((item) => {
    const live = profiles.get(String(item.user_id || '').trim());
    if (!live) return item;
    const nextHandle = live.username || item.handle;
    const nextAvatar = live.avatarUrl || item.avatar;
    if (nextHandle === item.handle && nextAvatar === item.avatar) return item;
    return { ...item, handle: nextHandle, avatar: nextAvatar };
  });
}

/** Returns null when the request was cancelled or failed, so callers can keep what is already on screen. */
export async function fetchAsks(area: string, signal?: AbortSignal): Promise<Ask[] | null> {
  if (isDemoMode()) return demoFetchAsks(area);
  if (!isCloudReady()) return [];
  let q = supabase.rpc('asks_feed', { p_area: area || null });
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (signal?.aborted) return null;
  if (error) {
    logAskStage('feed:fetch_error', { code: error.code ?? null, message: error.message }, 'warn');
    return null;
  }
  const hydrated = await hydrateAskIdentities((data as Ask[]) || []);
  if (isStagingEnv()) {
    return overlayAsks(hydrated, getStagingDocumentSync());
  }
  return hydrated;
}

export interface CreateAskDeps {
  demo?: boolean;
  cloudReady?: boolean;
  rpc?: (fn: string, args: Record<string, any>) => Promise<{ error?: { code?: string; message?: string; details?: string; hint?: string } | null }>;
}

export async function createAsk(
  body: string,
  area: string,
  expiresAt: Date,
  media?: { url: string; type: 'image' | 'video' } | null,
  plan?: PlanLink | null,
  clientKey?: string,
  place?: AskPlaceInput | null,
  deps?: CreateAskDeps
): Promise<string | null> {
  const cleanArea = (place?.district || area || place?.name || '').trim();
  const validationErr = validateAskInput({
    body,
    area: cleanArea,
    expiresAt,
    hasMedia: Boolean(media?.url),
  });
  if (validationErr) {
    logAskStage('validate:rejected', { reason: validationErr }, 'warn');
    return validationErr;
  }

  if (isStagingEnv()) {
    try {
      const stagedAsk: Ask = {
        id: makeStagingId('asks'),
        body: body.trim(),
        area: cleanArea,
        place_name: place?.name ?? null,
        place_lat: place?.lat ?? null,
        place_lng: place?.lng ?? null,
        place_osm_id: place?.osm_id ?? null,
        media_url: media?.url ?? null,
        media_type: media?.type ?? null,
        created_at: new Date().toISOString(),
        expires_at: expiresAt.toISOString(),
        user_id: 'staging-user',
        handle: 'staging',
        avatar: null,
        verified: false,
        trusted: true,
        mine: true,
        replies: 0,
        replied: false,
        plan_kind: plan?.kind ?? null,
        plan_ref: plan?.ref ?? null,
        plan_title: plan?.title ?? null,
      };
      await stageUpsertRecord('asks', stagedAsk, {
        isNew: true,
        refs: plan ? { planKind: plan.kind, planRef: plan.ref } : undefined,
      });
      logAskStage('rpc:create_ask:done', { outcome: 'staging' });
      return null;
    } catch (err: any) {
      return clean(err?.message);
    }
  }

  if (deps?.demo ?? isDemoMode()) {
    await demoCreateAsk(body, cleanArea, expiresAt, media, plan, place);
    logAskStage('rpc:create_ask:done', { outcome: 'demo' });
    return null;
  }

  if (!(deps?.cloudReady ?? isCloudReady())) {
    logAskStage('rpc:create_ask:error', { reason: 'cloud_not_configured' }, 'error');
    return 'Could not post rada: cloud connection is not configured.';
  }

  const rpcPayload = {
    p_body: body,
    p_area: cleanArea,
    p_expires_at: expiresAt.toISOString(),
    p_media_url: media?.url ?? null,
    p_media_type: media?.type ?? null,
    p_plan_kind: plan?.kind ?? null,
    p_plan_ref: plan?.ref ?? null,
    p_plan_title: plan?.title ?? null,
    p_client_key: clientKey ?? null,
    p_place_name: place?.name ?? null,
    p_place_lat: place?.lat ?? null,
    p_place_lng: place?.lng ?? null,
    p_place_osm_id: place?.osm_id ?? null,
  };

  logAskStage('rpc:create_ask:start', {
    hasMedia: Boolean(rpcPayload.p_media_url),
    mediaType: rpcPayload.p_media_type,
    areaLen: cleanArea.length,
    hasPlan: Boolean(rpcPayload.p_plan_kind && rpcPayload.p_plan_ref),
    hasPlace: Boolean(rpcPayload.p_place_name),
    hasCoords: rpcPayload.p_place_lat != null && rpcPayload.p_place_lng != null,
    osmIdType: rpcPayload.p_place_osm_id == null ? 'null' : typeof rpcPayload.p_place_osm_id,
    hasClientKey: Boolean(rpcPayload.p_client_key),
  });

  try {
    const rpc = deps?.rpc ?? ((fn: string, args: Record<string, any>) => supabase.rpc(fn, args));
    const { error } = await rpc('create_ask', rpcPayload);
    if (error) {
      logAskStage('rpc:create_ask:error', {
        code: error.code ?? null,
        details: error.details ?? null,
        hint: error.hint ?? null,
        message: error.message ?? null,
      }, 'error');
      return formatCreateAskRpcError(error);
    }
    logAskStage('rpc:create_ask:done', { outcome: 'ok' });
    return null;
  } catch (err: any) {
    logAskStage('rpc:create_ask:exception', { message: err?.message ?? String(err) }, 'error');
    return clean(err?.message);
  }
}
/** Searches events and spots a person can link to their ask. */
export async function searchPlans(q: string): Promise<PlanHit[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  if (isDemoMode()) return demoSearchPlans(term);
  const { data, error } = await supabase.rpc('ask_plan_search', { p_q: term });
  return error ? [] : ((data as PlanHit[]) || []);
}
export async function passAsk(id: string): Promise<void> {
  if (isStagingEnv()) throw new StagingSafetyError('passAsk');
  if (isDemoMode()) return demoPassAsk(id);
  await supabase.rpc('pass_ask', { p_ask: id });
}
/** Like an ask. Returns null on success (and leaves the deck) or a readable error message on failure. No count is shown to anyone. */
export async function likeAsk(
  id: string,
  deps?: {
    demo?: boolean;
    rpc?: (fn: string, args: Record<string, any>) => Promise<{ error?: { message?: string } | null }>;
    onDemoPass?: (askId: string) => Promise<void>;
  }
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('likeAsk').message;
  const demo = deps?.demo ?? isDemoMode();
  if (demo) {
    await (deps?.onDemoPass ?? demoPassAsk)(id);
    return null;
  }
  try {
    const rpc = deps?.rpc ?? ((fn: string, args: Record<string, any>) => supabase.rpc(fn, args));
    const { error } = await rpc('like_ask', { p_ask: id });
    if (!error) return null;
    const raw = String(error.message || '');
    if (/row-level security|permission denied/i.test(raw)) {
      return "You can't like this rada.";
    }
    return clean(raw);
  } catch (err: any) {
    return clean(err?.message);
  }
}

export function restoreAskToFeed(list: Ask[] | null, ask: Ask, index: number): Ask[] | null {
  if (!list) return [ask];
  if (list.some((a) => a.id === ask.id)) return list;
  const insertAt = index >= 0 ? Math.min(index, list.length) : 0;
  return [...list.slice(0, insertAt), ask, ...list.slice(insertAt)];
}
/** Same rules the server enforces, so people get a friendly message before sending. */
export function pullUpLineProblem(text: string): string | null {
  const m = text.trim();
  if (m.length < 1) return 'Write a short line.';
  if (m.length > 140) return 'Keep it under 140 characters.';
  if (/(https?:\/\/|www\.)/i.test(m) || /(\+?\d[\s-]?){9,}/.test(m)) return 'No phone numbers or links. You can chat in RADAA once they let you in.';
  return null;
}
export async function closeAsk(id: string): Promise<string | null> {
  if (isStagingEnv()) {
    try {
      await stageDeleteRecord('asks', id, { note: 'Closed rada in staging only' });
      return null;
    } catch (err: any) {
      return clean(err?.message);
    }
  }
  if (isDemoMode()) { await demoCloseAsk(id); return null; }
  const { error } = await supabase.rpc('close_ask', { p_ask: id });
  return error ? clean(error.message) : null;
}
export async function replyToAsk(id: string, message: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('replyToAsk').message;
  if (isDemoMode()) { await demoReplyToAsk(id); return null; }
  const { error } = await supabase.rpc('reply_to_ask', { p_ask: id, p_message: message });
  return error ? clean(error.message) : null;
}
export async function fetchReplies(id: string): Promise<AskReply[]> {
  if (isDemoMode()) return demoFetchReplies(id);
  const { data } = await supabase.rpc('ask_replies_for', { p_ask: id });
  return hydrateAskIdentities((data as AskReply[]) || []);
}
export async function acceptReply(replyId: string): Promise<{ chatId: string | null; error: string | null }> {
  if (isStagingEnv()) return { chatId: null, error: new StagingSafetyError('acceptReply').message };
  if (isDemoMode()) return demoAcceptReply(replyId);
  const { data, error } = await supabase.rpc('accept_ask_reply', { p_reply: replyId });
  return error ? { chatId: null, error: clean(error.message) } : { chatId: data as string, error: null };
}
export async function declineReply(replyId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('declineReply').message;
  if (isDemoMode()) { await demoDeclineReply(replyId); return null; }
  const { error } = await supabase.rpc('decline_ask_reply', { p_reply: replyId });
  return error ? clean(error.message) : null;
}
export async function blockUser(userId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('blockUser').message;
  if (isDemoMode()) return null;
  const { data: u } = await supabase.auth.getUser(); if (!u.user) return 'Sign in first.';
  const { error } = await supabase.from('user_blocks').insert({ blocker_id: u.user.id, blocked_id: userId });
  return error && !/duplicate/i.test(error.message) ? clean(error.message) : null;
}
export async function reportAsk(ask: Ask, reason: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('reportAsk').message;
  if (isDemoMode()) return null;
  const { data: u } = await supabase.auth.getUser(); if (!u.user) return 'Sign in first.';
  const { error } = await supabase.from('user_reports').insert({ reporter_id: u.user.id, reported_id: ask.user_id, context: 'other', context_id: `ask:${ask.id}`, reason, details: ask.body.slice(0, 300) });
  return error ? clean(error.message) : null;
}
/** One id per posting attempt, so a retry after a dropped connection never creates a second ask. */
export const newAttemptKey = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

/** Draft survives a closed sheet, a dropped connection or a failed post. */
const DRAFT_KEY = 'rada_ask_draft';
export interface AskDraft { body: string; area: string; plan: PlanLink | null; place?: PlaceSelection | null }
export const loadDraft = (): AskDraft | null => { try { const r = localStorage.getItem(DRAFT_KEY); return r ? (JSON.parse(r) as AskDraft) : null; } catch { return null; } };
export const saveDraft = (d: AskDraft) => { try { if (!d.body.trim() && !d.plan && !d.place) localStorage.removeItem(DRAFT_KEY); else localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { /* private mode */ } };
export const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* private mode */ } };

export const timeLeft = (iso: string) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m left`;
  const h = Math.round(m / 60);
  return h >= 24 ? `${Math.round(h / 24)}d left` : `${h}h left`;
};
