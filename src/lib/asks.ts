/** Asks: a one-line reason to meet. All changes go through database functions. */
import { supabase } from './supabase';
import { isCloudReady } from './socialsCloud';
import { readVideoSeconds } from './hostVideos';
import { isDemoMode } from './demoMode';
import { demoAcceptReply, demoCloseAsk, demoCreateAsk, demoDeclineReply, demoFetchAsks, demoFetchReplies, demoPassAsk, demoReplyToAsk, demoSearchPlans } from '../data/demoAsks';
import { isSupportedImageFile, isSupportedVideoFile } from '../utils/mediaUtils';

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

const clean = (m?: string) => String(m || '').replace(/^.*?:\s*/, '').trim() || 'Something went wrong. Please try again.';
const AREA_KEY = 'rada_asks_area';
export const getMyArea = (): string => { try { return localStorage.getItem(AREA_KEY) || ''; } catch { return ''; } };
export const setMyArea = (a: string) => { try { localStorage.setItem(AREA_KEY, a); } catch { /* private mode */ } };

export const MAX_MEDIA_MB = 25;
export const MAX_VIDEO_SECONDS = 30;

/** Shrinks a photo to at most 1280px (JPEG) so it loads fast on mobile data. */
async function shrinkImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read this photo.')); i.src = url; });
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not process this photo.'))), 'image/jpeg', 0.8));
  } finally { URL.revokeObjectURL(url); }
}

/** Uploads a photo or short video for an ask. Throws a readable message. */
export async function uploadAskMedia(file: File): Promise<{ url: string; type: 'image' | 'video' }> {
  const isVideo = isSupportedVideoFile(file);
  const isImage = !isVideo && isSupportedImageFile(file);
  if (isDemoMode()) return { url: URL.createObjectURL(file), type: isVideo ? 'video' : 'image' }; // Demo Mode: stays on this device
  const { data: u } = await supabase.auth.getUser();
  const uid = u.user?.id; if (!uid) throw new Error('Sign in first.');
  if (!isVideo && !isImage) throw new Error('Choose a photo or a short video.');
  if (isVideo && file.size > MAX_MEDIA_MB * 1024 * 1024) throw new Error(`That video is too big. Keep it under ${MAX_MEDIA_MB} MB.`);
  let body: Blob = file; let ext = 'mp4'; let type = file.type;
  if (isVideo) {
    const secs = await readVideoSeconds(file);
    if (secs > MAX_VIDEO_SECONDS + 1) throw new Error(`Videos can be up to ${MAX_VIDEO_SECONDS} seconds.`);
    ext = file.type.includes('quicktime') ? 'mov' : file.type.includes('webm') ? 'webm' : 'mp4';
  } else {
    try {
      body = await shrinkImage(file);
      ext = 'jpg';
      type = 'image/jpeg';
    } catch {
      body = file;
      ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
      type = file.type || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'heic' ? 'image/heic' : 'image/jpeg');
    }
  }
  if (body.size > MAX_MEDIA_MB * 1024 * 1024) throw new Error(`That file is too big. Keep it under ${MAX_MEDIA_MB} MB.`);
  const path = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from('ask-media').upload(path, body, { contentType: type, upsert: false });
  if (error) throw new Error('Upload failed. Check your connection and try again.');
  return { url: supabase.storage.from('ask-media').getPublicUrl(path).data.publicUrl, type: isVideo ? 'video' : 'image' };
}

/** Returns null when the request was cancelled or failed, so callers can keep what is already on screen. */
export async function fetchAsks(area: string, signal?: AbortSignal): Promise<Ask[] | null> {
  if (isDemoMode()) return demoFetchAsks(area);
  if (!isCloudReady()) return [];
  let q = supabase.rpc('asks_feed', { p_area: area || null });
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (signal?.aborted) return null;
  return error ? null : ((data as Ask[]) || []);
}
export async function createAsk(
  body: string,
  area: string,
  expiresAt: Date,
  media?: { url: string; type: 'image' | 'video' } | null,
  plan?: PlanLink | null,
  clientKey?: string,
  place?: AskPlaceInput | null
): Promise<string | null> {
  if (!media?.url) return 'Add a photo or video to post your rada.';
  if (body.trim().length < 5) return 'Say a little more, at least a few words.';
  const cleanArea = (place?.district || area || place?.name || '').trim();
  if (cleanArea.length < 2) return 'Pick a location from the list.';
  if (expiresAt.getTime() < Date.now() + 5 * 60000) return 'Pick an expiry at least 5 minutes from now.';
  if (isDemoMode()) { await demoCreateAsk(body, cleanArea, expiresAt, media, plan, place); return null; }
  const { error } = await supabase.rpc('create_ask', {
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
  });
  return error ? clean(error.message) : null;
}
/** Searches events and spots a person can link to their ask. */
export async function searchPlans(q: string): Promise<PlanHit[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  if (isDemoMode()) return demoSearchPlans(term);
  const { data, error } = await supabase.rpc('ask_plan_search', { p_q: term });
  return error ? [] : ((data as PlanHit[]) || []);
}
export async function passAsk(id: string): Promise<void> { if (isDemoMode()) return demoPassAsk(id); await supabase.rpc('pass_ask', { p_ask: id }); }
/** Like an ask. Returns null on success (and leaves the deck) or a readable error message on failure. No count is shown to anyone. */
export async function likeAsk(
  id: string,
  deps?: {
    demo?: boolean;
    rpc?: (fn: string, args: Record<string, any>) => Promise<{ error?: { message?: string } | null }>;
    onDemoPass?: (askId: string) => Promise<void>;
  }
): Promise<string | null> {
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
  if (isDemoMode()) { await demoCloseAsk(id); return null; }
  const { error } = await supabase.rpc('close_ask', { p_ask: id });
  return error ? clean(error.message) : null;
}
export async function replyToAsk(id: string, message: string): Promise<string | null> {
  if (isDemoMode()) { await demoReplyToAsk(id); return null; }
  const { error } = await supabase.rpc('reply_to_ask', { p_ask: id, p_message: message });
  return error ? clean(error.message) : null;
}
export async function fetchReplies(id: string): Promise<AskReply[]> {
  if (isDemoMode()) return demoFetchReplies(id);
  const { data } = await supabase.rpc('ask_replies_for', { p_ask: id });
  return (data as AskReply[]) || [];
}
export async function acceptReply(replyId: string): Promise<{ chatId: string | null; error: string | null }> {
  if (isDemoMode()) return demoAcceptReply(replyId);
  const { data, error } = await supabase.rpc('accept_ask_reply', { p_reply: replyId });
  return error ? { chatId: null, error: clean(error.message) } : { chatId: data as string, error: null };
}
export async function declineReply(replyId: string): Promise<string | null> {
  if (isDemoMode()) { await demoDeclineReply(replyId); return null; }
  const { error } = await supabase.rpc('decline_ask_reply', { p_reply: replyId });
  return error ? clean(error.message) : null;
}
export async function blockUser(userId: string): Promise<string | null> {
  if (isDemoMode()) return null;
  const { data: u } = await supabase.auth.getUser(); if (!u.user) return 'Sign in first.';
  const { error } = await supabase.from('user_blocks').insert({ blocker_id: u.user.id, blocked_id: userId });
  return error && !/duplicate/i.test(error.message) ? clean(error.message) : null;
}
export async function reportAsk(ask: Ask, reason: string): Promise<string | null> {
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
