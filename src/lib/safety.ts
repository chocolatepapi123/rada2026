import { supabase, isSupabaseConfigured } from './supabase';

export type ReportReason =
  | 'harassment'
  | 'fake_profile'
  | 'unsafe_meetup'
  | 'inappropriate_content'
  | 'underage'
  | 'spam'
  | 'other';

export type ReportContext = 'profile' | 'chat' | 'outing' | 'status' | 'other';

export const REPORT_REASONS: { id: ReportReason; label: string; hint: string }[] = [
  { id: 'harassment', label: 'Harassment or threats', hint: 'Abusive, threatening or unwanted messages' },
  { id: 'unsafe_meetup', label: 'Made me feel unsafe', hint: 'Pressure to meet privately, or behaviour at an outing' },
  { id: 'fake_profile', label: 'Fake profile or scam', hint: 'Pretending to be someone else, asking for money' },
  { id: 'inappropriate_content', label: 'Inappropriate content', hint: 'Sexual, violent or hateful photos or text' },
  { id: 'underage', label: 'Might be under 18', hint: 'RADAA is for adults only' },
  { id: 'spam', label: 'Spam', hint: 'Ads or repeated unwanted messages' },
  { id: 'other', label: 'Something else', hint: 'Tell us more below' },
];

export interface SafetyResult {
  ok: boolean;
  error?: string;
}

const BLOCKED_KEY = 'rada_blocked_ids';
const BLOCKED_EVENT = 'rada-blocked-changed';

function readCache(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(BLOCKED_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeCache(ids: string[]) {
  try {
    localStorage.setItem(BLOCKED_KEY, JSON.stringify(Array.from(new Set(ids))));
    window.dispatchEvent(new Event(BLOCKED_EVENT));
  } catch {
    /* storage unavailable: the server copy is still the source of truth */
  }
}

/** Ids this device currently knows are blocked (fast, synchronous). */
export function getCachedBlockedIds(): string[] {
  return readCache();
}

/** Lets a component re-render when the blocked list changes. Returns an unsubscribe function. */
export function onBlockedChanged(cb: () => void): () => void {
  window.addEventListener(BLOCKED_EVENT, cb);
  return () => window.removeEventListener(BLOCKED_EVENT, cb);
}

export async function fetchBlockedIds(): Promise<string[]> {
  if (!isSupabaseConfigured) return readCache();
  const { data, error } = await supabase.from('user_blocks').select('blocked_id');
  if (error) return readCache();
  const ids = (data || []).map((r: any) => String(r.blocked_id));
  writeCache(ids);
  return ids;
}

export async function blockUser(blockedId: string): Promise<SafetyResult> {
  if (!isSupabaseConfigured) return { ok: false, error: 'Blocking needs an internet connection.' };
  const { data: sess } = await supabase.auth.getSession();
  if (!sess.session) return { ok: false, error: 'Please sign in first.' };
  if (sess.session.user.id === blockedId) return { ok: false, error: 'You cannot block yourself.' };
  const { error } = await supabase.from('user_blocks').upsert({ blocked_id: blockedId }, { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true });
  if (error) return { ok: false, error: 'Could not block this person. Try again.' };
  writeCache([...readCache(), blockedId]);
  return { ok: true };
}

export async function unblockUser(blockedId: string): Promise<SafetyResult> {
  if (!isSupabaseConfigured) return { ok: false, error: 'Unblocking needs an internet connection.' };
  const { error } = await supabase.from('user_blocks').delete().eq('blocked_id', blockedId);
  if (error) return { ok: false, error: 'Could not unblock. Try again.' };
  writeCache(readCache().filter((id) => id !== blockedId));
  return { ok: true };
}

export interface BlockedUserProfile {
  id: string;
  username?: string;
  displayName?: string;
  handle: string;
  avatar?: string;
}

export async function executeFetchBlockedUsers(deps: {
  isConfigured: boolean;
  client: any;
}): Promise<{ users: BlockedUserProfile[]; error: string | null }> {
  if (!deps.isConfigured) {
    const ids = readCache();
    return {
      users: ids.map((id) => ({ id, handle: `Account ${id.slice(0, 8)}` })),
      error: null,
    };
  }
  const { data: sess } = await deps.client.auth.getSession();
  if (!sess?.session) {
    return { users: [], error: 'Please sign in to manage blocked accounts.' };
  }
  const { data: blockRows, error: blockErr } = await deps.client
    .from('user_blocks')
    .select('blocked_id');
  if (blockErr) {
    return { users: [], error: 'Could not load blocked accounts. Try again.' };
  }
  const ids = Array.from(
    new Set((blockRows || []).map((r: any) => String(r.blocked_id || '')).filter(Boolean))
  ) as string[];
  writeCache(ids);
  if (ids.length === 0) return { users: [], error: null };

  const profileMap = new Map<string, any>();
  try {
    let { data: profs, error: profErr } = await deps.client
      .from('profiles')
      .select('id, username, display_name, full_name, avatar_url')
      .in('id', ids);
    if (profErr) {
      const fallback = await deps.client
        .from('profiles')
        .select('id, username, avatar_url')
        .in('id', ids);
      profs = fallback.data;
    }
    for (const row of (profs || []) as any[]) {
      if (row?.id) profileMap.set(String(row.id), row);
    }
  } catch {
    // Still return blocked IDs so users can always unblock deleted/unavailable profiles.
  }

  const users: BlockedUserProfile[] = ids.map((id) => {
    const row = profileMap.get(id);
    const uname = typeof row?.username === 'string' ? row.username.trim().replace(/^@+/, '') : '';
    const dname = typeof (row?.display_name || row?.full_name) === 'string'
      ? String(row.display_name || row.full_name).trim()
      : '';
    const handle = uname ? `@${uname}` : dname || `Account ${id.slice(0, 8)}`;
    return {
      id,
      ...(uname ? { username: uname } : {}),
      ...(dname ? { displayName: dname } : {}),
      handle,
      ...(typeof row?.avatar_url === 'string' && row.avatar_url.trim()
        ? { avatar: row.avatar_url.trim() }
        : {}),
    };
  });

  return { users, error: null };
}

export async function fetchBlockedUsers(): Promise<{ users: BlockedUserProfile[]; error: string | null }> {
  return executeFetchBlockedUsers({ isConfigured: isSupabaseConfigured, client: supabase });
}

export async function reportUser(input: {
  reportedId: string;
  reason: ReportReason;
  details?: string;
  context?: ReportContext;
  contextId?: string;
}): Promise<SafetyResult> {
  if (!isSupabaseConfigured) return { ok: false, error: 'Reporting needs an internet connection.' };
  const { data: sess } = await supabase.auth.getSession();
  if (!sess.session) return { ok: false, error: 'Please sign in to report someone.' };
  if (sess.session.user.id === input.reportedId) return { ok: false, error: 'You cannot report yourself.' };
  const { error } = await supabase.from('user_reports').insert({
    reported_id: input.reportedId,
    reason: input.reason,
    details: (input.details || '').trim().slice(0, 1000) || null,
    context: input.context || 'profile',
    context_id: input.contextId || null,
  });
  if (error) return { ok: false, error: 'Could not send the report. Try again.' };
  return { ok: true };
}
