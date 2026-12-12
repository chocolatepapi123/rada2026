import { supabase, isSupabaseConfigured, supabaseUrl, supabaseAnonKey } from './supabase';
import { isDemoMode } from './demoMode';
import { DEMO_PROFILE_HITS } from '../data/demoData';
import type { ChatConversation, ChatMessage } from '../types.ts';
import { normalizeStartDirectChatResult, type StartDirectChatResult } from './chatRequests';
import {
  CHAT_MEDIA_BUCKET,
  extractMediaPayloadRefs,
  flagLegacyExternalMediaRef,
} from './chatMedia';
import {
  fetchLiveProfilesByIds,
  type LiveProfileIdentity,
} from './profileDirectory';

/**
 * Real, shared Socials backend (chats, match requests, search, group chats).
 * Everything here runs through Supabase tables protected by row-level security:
 * people only ever read conversations they are a member of, and only ever see
 * other members' @username, avatar and bio (never email or phone).
 */

export const PLACEHOLDER_AVATAR =
  'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=600&auto=format&fit=crop';

export interface CloudMember {
  userId: string;
  handle: string;
  avatar: string;
}

export interface CloudRequest {
  id: string;
  fromUser: string;
  toUser: string;
  fromHandle: string;
  fromAvatar: string;
  toHandle: string;
  toAvatar: string;
  status: 'pending' | 'accepted' | 'declined';
  conversationId?: string | null;
  createdAt: string;
}

export interface CloudProfileHit {
  id: string;
  username: string;
  avatar_url: string | null;
  bio: string | null;
}

export interface CloudSnapshot {
  conversations: ChatConversation[];
  requests: CloudRequest[];
}

const timeLabel = (iso: string): string => {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

const cleanHandle = (h?: string | null): string => {
  const v = String(h || '').trim().replace(/^@+/, '');
  return v ? `@${v}` : '';
};

export const isCloudReady = (): boolean => Boolean(isSupabaseConfigured && supabase);

/** Row from `messages` -> the ChatMessage the UI already knows how to draw. */
export function rowToMessage(row: any, myId: string): ChatMessage {
  const media = row.media || {};
  const kind: string = row.kind || 'text';
  const msg: ChatMessage = {
    id: row.id,
    sender: kind === 'system' ? 'system' : row.sender_id === myId ? 'me' : 'them',
    text: row.content || '',
    time: timeLabel(row.created_at),
  };
  if (row.created_at) msg.createdAt = row.created_at;
  if (media.editedAt || row.edited_at) msg.editedAt = media.editedAt || row.edited_at;
  if (row.media && typeof row.media === 'object') msg.media = row.media;
  if (row.client_id) (msg as any).clientId = row.client_id;
  if (row.sender_id !== myId && row.sender_handle) (msg as any).senderHandle = row.sender_handle;
  if (row.sender_id) (msg as any).senderId = row.sender_id;
  if (row.reply_to) msg.replyTo = row.reply_to;

  const extracted = extractMediaPayloadRefs(kind, media);
  if (extracted.legacyMigrationRefs.length > 0) {
    (msg as any).legacyMigrationRefs = extracted.legacyMigrationRefs;
    extracted.legacyMigrationRefs.forEach(flagLegacyExternalMediaRef);
  }

  if (kind === 'voice' || kind === 'audio') {
    msg.audioUrl = extracted.singleRef ?? media.url;
    msg.audioDuration = media.duration;
  } else if (kind === 'video_note') {
    msg.videoNoteUrl = extracted.singleRef ?? media.url;
    msg.videoDuration = media.duration;
  } else if (kind === 'video') {
    msg.videoUrl = extracted.singleRef ?? media.url;
    msg.videoDuration = media.duration;
  } else if (kind === 'photo' || kind === 'image') {
    msg.photos = extracted.photoRefs ?? (Array.isArray(media.photos) ? media.photos : []);
  } else if (kind === 'date_invite') {
    msg.dateInvite = media.dateInvite;
  }
  return msg;
}

/**
 * Combine messages we already show with a freshly loaded list. Nothing is ever dropped just because
 * a reload returned fewer rows, so a received message can no longer disappear after you reply.
 * A server copy replaces the matching local copy (same client id or id).
 */
export function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const keyOf = (m: any) => (m.clientId ? `c:${m.clientId}` : `i:${m.id}`);
  const byKey = new Map<string, ChatMessage>();
  existing.forEach(m => byKey.set(keyOf(m), m));
  incoming.forEach(m => byKey.set(keyOf(m), m));
  return [...byKey.values()]
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const ta = (a.m as any).createdAt as string | undefined;
      const tb = (b.m as any).createdAt as string | undefined;
      if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
      return a.i - b.i;
    })
    .map(x => x.m);
}

function previewFor(row: any): string {
  const kind = row.kind || 'text';
  if (kind === 'voice' || kind === 'audio') return 'Voice note';
  if (kind === 'video_note') return 'Video note';
  if (kind === 'video') return 'Video';
  if (kind === 'photo') return 'Photo';
  if (kind === 'date_invite') return row.content || 'Date invitation';
  return row.content || '';
}

/** Applies live `profiles` handles onto chat messages so old sender_handle snapshots never win. */
export function applyLiveHandlesToMessages(
  messages: ChatMessage[],
  profiles: Map<string, LiveProfileIdentity>,
  myId: string
): ChatMessage[] {
  if (profiles.size === 0 || messages.length === 0) return messages;
  return messages.map((m) => {
    const senderId = String((m as any).senderId || '').trim();
    if (!senderId || senderId === myId) return m;
    const live = profiles.get(senderId);
    if (!live?.handle || (m as any).senderHandle === live.handle) return m;
    return { ...(m as any), senderHandle: live.handle };
  });
}

/** Applies live `profiles` usernames/avatars to conversations, members, messages, and match requests. */
export function applyLiveIdentitiesToSnapshot(
  memRows: any[],
  convRows: any[],
  msgRows: any[],
  reqRows: any[],
  profiles: Map<string, LiveProfileIdentity>,
  myId: string
): CloudSnapshot {
  const conversations: ChatConversation[] = convRows.map(c => {
    const members: CloudMember[] = memRows
      .filter(m => m.conversation_id === c.id)
      .map(m => {
        const live = profiles.get(String(m.user_id || '').trim());
        return {
          userId: m.user_id,
          handle: live?.handle || cleanHandle(m.user_handle),
          avatar: live?.avatarUrl || m.user_avatar || PLACEHOLDER_AVATAR,
        };
      });
    const others = members.filter(m => m.userId !== myId);
    const other = others[0];
    const isDirect = c.type === 'direct';
    const rawMsgs = msgRows.filter(m => m.conversation_id === c.id).map(m => rowToMessage(m, myId));
    const msgs = applyLiveHandlesToMessages(rawMsgs, profiles, myId);
    const lastRow = [...msgRows].reverse().find(m => m.conversation_id === c.id);
    const conv: ChatConversation = {
      id: c.id,
      name: isDirect ? other?.handle || 'Member' : c.name || 'Group chat',
      avatar: isDirect ? other?.avatar || PLACEHOLDER_AVATAR : c.avatar || PLACEHOLDER_AVATAR,
      type: isDirect ? 'direct' : 'group',
      lastMessage: lastRow ? previewFor(lastRow) : c.last_message || '',
      theme: c.theme || undefined,
      members: isDirect ? undefined : members.map(m => m.handle).filter(Boolean),
      messages: msgs,
      outingId: c.outing_id || undefined,
      outingTitle: c.outing_title || undefined,
      isTemporary: Boolean(c.is_temporary),
      requestStatus: c.request_status ?? null,
      requestFrom: c.request_from ?? null,
    };
    (conv as any).lastMessageAt = c.last_message_at;
    (conv as any).otherUserId = other?.userId;
    (conv as any).memberProfiles = members;
    return conv;
  });

  const requests: CloudRequest[] = reqRows.map((r: any) => {
    const fromLive = profiles.get(String(r.from_user || '').trim());
    const toLive = profiles.get(String(r.to_user || '').trim());
    return {
      id: r.id,
      fromUser: r.from_user,
      toUser: r.to_user,
      fromHandle: fromLive?.handle || cleanHandle(r.from_handle),
      fromAvatar: fromLive?.avatarUrl || r.from_avatar || PLACEHOLDER_AVATAR,
      toHandle: toLive?.handle || cleanHandle(r.to_handle),
      toAvatar: toLive?.avatarUrl || r.to_avatar || PLACEHOLDER_AVATAR,
      status: r.status,
      conversationId: r.conversation_id,
      createdAt: r.created_at,
    };
  });

  return { conversations, requests };
}

/** Load every conversation I belong to, with members and recent messages, plus my match requests. */
export async function fetchSnapshot(myId: string): Promise<CloudSnapshot> {
  if (!isCloudReady() || !myId) return { conversations: [], requests: [] };

  const [convRes, memRes, reqRes] = await Promise.all([
    supabase.from('conversations').select('*').order('last_message_at', { ascending: false }),
    supabase.from('conversation_members').select('conversation_id, user_id, user_handle, user_avatar'),
    supabase.from('match_requests').select('*').order('created_at', { ascending: false }),
  ]);

  if (convRes.error) throw new Error(convRes.error.message);
  if (memRes.error) throw new Error(memRes.error.message);
  const convRows: any[] = convRes.data || [];
  const memRows: any[] = memRes.data || [];
  const reqRows: any[] = reqRes.data || [];

  const ids = convRows.map(c => c.id);
  let msgRows: any[] = [];
  if (ids.length > 0) {
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .in('conversation_id', ids)
      .order('created_at', { ascending: false })
      .limit(400);
    // keep the chats we already have on screen rather than replacing them with empty ones
    if (error) throw new Error(error.message);
    msgRows = (data || []).slice().reverse();
  }

  const profileIds: unknown[] = [];
  memRows.forEach(m => profileIds.push(m.user_id));
  msgRows.forEach(m => profileIds.push(m.sender_id));
  reqRows.forEach(r => {
    profileIds.push(r.from_user);
    profileIds.push(r.to_user);
  });
  const liveProfiles = await fetchLiveProfilesByIds(profileIds);

  return applyLiveIdentitiesToSnapshot(memRows, convRows, msgRows, reqRows, liveProfiles, myId);
}

/** Full history for one chat (used when it is opened). */
export async function fetchMessages(conversationId: string, myId: string): Promise<ChatMessage[]> {
  if (!isCloudReady()) return [];
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = data || [];
  const msgs = rows.map(r => rowToMessage(r, myId));
  const senderIds = rows.map(r => r.sender_id).filter(id => id && id !== myId);
  const liveProfiles = await fetchLiveProfilesByIds(senderIds);
  return applyLiveHandlesToMessages(msgs, liveProfiles, myId);
}

export interface OutgoingMessage {
  kind: 'text' | 'voice' | 'audio' | 'video_note' | 'video' | 'photo' | 'date_invite';
  content?: string;
  media?: Record<string, any>;
  replyTo?: { id: string; sender: string; text: string } | null;
  clientId?: string;
  /** Client-only optimistic preview URLs (never sent to database). */
  localPreviewUrl?: string;
  localPreviewPhotos?: string[];
}

export async function sendMessage(
  conversationId: string,
  myId: string,
  myHandle: string,
  msg: OutgoingMessage
): Promise<{ row: any | null; error: string | null }> {
  if (!isCloudReady()) return { row: null, error: 'You are offline. Try again when you are back online.' };
  try {
    const { data, error } = await supabase
      .from('messages')
      .insert({
        conversation_id: conversationId,
        client_id: msg.clientId || `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        sender_id: myId,
        sender_handle: cleanHandle(myHandle),
        kind: msg.kind,
        content: msg.content || '',
        media: msg.media || null,
        reply_to: msg.replyTo || null,
      })
      .select('*')
      .single();
    if (error) return { row: null, error: error.message };
    return { row: data, error: null };
  } catch (err: any) {
    return { row: null, error: err?.message || 'Message failed to send' };
  }
}

export async function editMessageRow(
  messageId: string,
  myId: string,
  newContent: string
): Promise<{ row: any | null; error: string | null }> {
  if (!isCloudReady()) return { row: null, error: 'You are offline.' };

  try {
    const { data, error } = await supabase
      .from('messages')
      .update({ content: newContent })
      .eq('id', messageId)
      .eq('sender_id', myId)
      .select('*')
      .maybeSingle();

    if (error) return { row: null, error: error.message };
    if (!data) {
      return {
        row: null,
        error: "Couldn't save your edit. Messages can only be edited within 10 minutes of sending.",
      };
    }

    return { row: data, error: null };
  } catch (err: any) {
    return { row: null, error: err?.message || "Couldn't save your edit." };
  }
}

export async function deleteMessagesForEveryoneRows(
  messageIds: string[],
  myId: string
): Promise<{ error: string | null }> {
  if (!isCloudReady()) return { error: 'You are offline.' };
  const ids = messageIds.filter(Boolean);
  if (ids.length === 0) return { error: null };
  const { error } = await supabase
    .from('messages')
    .delete()
    .in('id', ids)
    .eq('sender_id', myId);
  if (error) return { error: error.message };
  return { error: null };
}

/** Upload a recorded/picked file (photo, voice note, video) to the private chat-media bucket and return its storage path. */
export async function uploadChatMedia(
  myId: string,
  blobOrFile: Blob,
  ext: string
): Promise<{ path: string | null; error: string | null }> {
  if (!isCloudReady() || !myId) return { path: null, error: 'Not connected' };
  let authUserId = '';
  try {
    const { data } = await supabase.auth.getSession();
    authUserId = data?.session?.user?.id || '';
  } catch { /* checked below */ }
  if (!authUserId) return { path: null, error: 'Sign in to upload chat media.' };
  if (myId !== authUserId || /[\\/]|\.\./.test(authUserId)) {
    return { path: null, error: 'Authenticated user mismatch for chat upload.' };
  }

  const safeExt = (ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const path = `${authUserId}/chat/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
  // Recorders label files like "audio/webm;codecs=opus"; the bucket checks the plain type
  const plainType = (blobOrFile.type || '').split(';')[0].trim() || undefined;
  const { error } = await supabase.storage
    .from(CHAT_MEDIA_BUCKET)
    .upload(path, blobOrFile, { contentType: plainType, upsert: false });
  if (error) return { path: null, error: error.message };
  return { path, error: null };
}

/** Upload media with live 0–100% progress callback via XHR, falling back to standard upload if needed. */
export async function uploadChatMediaWithProgress(
  myId: string,
  blobOrFile: Blob,
  ext: string,
  onProgress?: (pct: number) => void
): Promise<{ path: string | null; error: string | null }> {
  if (!isCloudReady() || !myId) return { path: null, error: 'Not connected' };
  onProgress?.(0);

  let accessToken = '';
  let authUserId = '';
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) accessToken = data.session.access_token;
    if (data?.session?.user?.id) authUserId = data.session.user.id;
  } catch { /* check below */ }
  if (!accessToken || !authUserId) {
    return { path: null, error: 'Sign in to upload chat media.' };
  }
  if (myId !== authUserId || /[\\/]|\.\./.test(authUserId)) {
    return { path: null, error: 'Authenticated user mismatch for chat upload.' };
  }

  const safeExt = (ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const path = `${authUserId}/chat/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
  const plainType = (blobOrFile.type || '').split(';')[0].trim() || 'application/octet-stream';

  if (typeof XMLHttpRequest === 'undefined') {
    const res = await uploadChatMedia(authUserId, blobOrFile, ext);
    if (res.path) onProgress?.(100);
    return res;
  }

  return await new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    xhr.open('POST', `${supabaseUrl}/storage/v1/object/${CHAT_MEDIA_BUCKET}/${encodedPath}`, true);
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('apikey', supabaseAnonKey);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.setRequestHeader('Content-Type', plainType);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(99, Math.max(1, Math.round((ev.loaded / ev.total) * 100)));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve({ path, error: null });
      } else {
        let msg = `Upload failed (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (parsed?.message || parsed?.error) msg = String(parsed.message || parsed.error);
        } catch { /* ignore */ }
        resolve({ path: null, error: msg });
      }
    };

    xhr.onerror = () => {
      resolve({ path: null, error: 'Network error while uploading media.' });
    };

    xhr.send(blobOrFile);
  });
}

/** Convert a data: URL (photo picked in the composer) into a Blob. */
export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return await res.blob();
}

export function extFromMime(mime: string, fallback: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('mp4') || m.includes('m4a')) return 'mp4';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav')) return 'wav';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('quicktime')) return 'mov';
  return fallback;
}

// ---------------------------------------------------------------------------
// Search + match requests
// ---------------------------------------------------------------------------

export async function searchProfiles(query: string, limit = 20): Promise<CloudProfileHit[]> {
  if (isDemoMode()) {
    const dq = String(query || '').trim().replace(/^@/, '').toLowerCase();
    if (dq.length < 2) return [];
    return DEMO_PROFILE_HITS.filter(p => p.username.toLowerCase().includes(dq) || (p.bio || '').toLowerCase().includes(dq)).slice(0, limit);
  }
  if (!isCloudReady()) return [];
  const q = String(query || '').trim().replace(/^@/, '');
  if (q.length < 2) return [];
  const { data, error } = await supabase.rpc('search_profiles', { p_query: q, p_limit: limit });
  if (error) throw new Error(error.message);
  return (data || []) as CloudProfileHit[];
}

/** People for the Discover swipe deck (same search function, wider net). */
export async function fetchDiscoverPool(letters: string[] = ['a', 'e', 'i', 'o', 'u']): Promise<CloudProfileHit[]> {
  if (isDemoMode()) return DEMO_PROFILE_HITS;
  if (!isCloudReady()) return [];
  const seen = new Map<string, CloudProfileHit>();
  const results = await Promise.all(letters.map(l => searchProfiles(l, 30).catch(() => [] as CloudProfileHit[])));
  results.flat().forEach(p => {
    if (!seen.has(p.id)) seen.set(p.id, p);
  });
  return [...seen.values()];
}

export async function sendMatchRequest(
  toUserId: string
): Promise<{ status: 'sent' | 'already_sent' | 'matched' | 'error'; conversationId?: string; error?: string }> {
  if (!isCloudReady()) return { status: 'error', error: 'You are offline.' };
  const { data, error } = await supabase.rpc('send_match_request', { p_to: toUserId });
  if (error) return { status: 'error', error: error.message.replace(/^.*?:\s*/, '') };
  return { status: (data?.status as any) || 'sent', conversationId: data?.conversation_id };
}

export async function respondMatchRequest(
  requestId: string,
  accept: boolean
): Promise<{ conversationId: string | null; error: string | null }> {
  if (!isCloudReady()) return { conversationId: null, error: 'You are offline.' };
  const { data, error } = await supabase.rpc('respond_match_request', { p_id: requestId, p_accept: accept });
  if (error) return { conversationId: null, error: error.message };
  return { conversationId: (data as string) || null, error: null };
}

export async function startDirectChat(toUserId: string): Promise<StartDirectChatResult> {
  if (!isCloudReady()) {
    return { conversationId: null, status: null, requestFrom: null, error: 'You are offline.' };
  }
  const { data, error } = await supabase.rpc('start_direct_chat', { p_to: toUserId });
  return normalizeStartDirectChatResult(data, error);
}

export async function respondMessageRequest(
  conversationId: string,
  accept: boolean
): Promise<{ error: string | null }> {
  if (!isCloudReady()) return { error: 'You are offline.' };
  const { error } = await supabase.rpc('respond_message_request', {
    p_conversation: conversationId,
    p_accept: accept,
  });
  if (error) return { error: error.message };
  return { error: null };
}

// ---------------------------------------------------------------------------
// Group chats
// ---------------------------------------------------------------------------

export async function createGroupChat(
  name: string,
  handles: string[],
  avatar?: string
): Promise<{ id: string | null; missing: string[]; error: string | null }> {
  if (!isCloudReady()) return { id: null, missing: [], error: 'You are offline.' };
  const id = `grp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { data, error } = await supabase.rpc('create_group_chat', {
    p_id: id,
    p_name: name,
    p_avatar: avatar || 'https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=500&auto=format&fit=crop',
    p_handles: handles.map(h => h.replace(/^@/, '').toLowerCase()),
  });
  if (error) return { id: null, missing: [], error: error.message };
  return { id, missing: (data?.missing as string[]) || [], error: null };
}

/** Host-only: creates (or refreshes) the temporary group chat for an outing and adds every approved guest. */
export async function unlockOutingChat(outingId: string): Promise<{ id: string | null; error: string | null }> {
  if (!isCloudReady()) return { id: null, error: 'You are offline.' };
  const { data, error } = await supabase.rpc('unlock_outing_chat', { p_outing_id: outingId });
  if (error) return { id: null, error: error.message };
  return { id: (data as string) || null, error: null };
}

// ---------------------------------------------------------------------------
// Realtime: any change to my messages / chats / requests triggers onChange.
// RLS applies to realtime too, so only rows I am allowed to read are delivered.
// ---------------------------------------------------------------------------

export function subscribeSocials(
  myId: string,
  handlers: {
    onMessage: (row: any) => void;
    onMessageUpdate?: (row: any) => void;
    onMessageDelete?: (oldRow: any) => void;
    onConversationChange?: (eventType: 'INSERT' | 'UPDATE' | 'DELETE', row: any) => void;
    onStructure: () => void;
  }
): () => void {
  if (!isCloudReady() || !myId) return () => {};
  let channel: any = null;
  let stopped = false;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (channel || stopped) return;
    channel = supabase
      .channel(`socials-${myId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, payload =>
        handlers.onMessage(payload.new)
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, payload =>
        handlers.onMessageUpdate?.(payload.new)
      )
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, payload =>
        handlers.onMessageDelete?.(payload.old)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, payload => {
        const ev = payload.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
        handlers.onConversationChange?.(ev, ev === 'DELETE' ? payload.old : payload.new);
        handlers.onStructure();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversation_members' }, () =>
        handlers.onStructure()
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'match_requests' }, () => handlers.onStructure())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'public_profiles' }, () => handlers.onStructure())
      .subscribe();
  };
  const close = () => {
    if (!channel) return;
    try {
      supabase.removeChannel(channel);
    } catch {
      /* ignore */
    }
    channel = null;
  };

  // Free the Realtime connection when the app has been in the background for a minute.
  // (Free plan allows ~200 simultaneous connections; idle phones should not hold one.)
  const onVisibility = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (!hiddenTimer) hiddenTimer = setTimeout(close, 60_000);
    } else {
      if (hiddenTimer) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      if (!channel) {
        open();
        handlers.onStructure(); // catch up on anything that arrived while disconnected
      }
    }
  };

  open();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    if (hiddenTimer) clearTimeout(hiddenTimer);
    close();
  };
}
