import { supabase, isSupabaseConfigured } from './supabase';
import { isPlatformAdmin } from '../types';
import { toHandle } from './cloudSync';

export type ModeratedContentKind = 'status' | 'status_reply';

export interface AdminStatusItem {
  id: string;
  userId: string | null;
  handle: string;
  text: string;
  mediaUrl: string | null;
  locationName: string | null;
  createdAt: string;
  hiddenAt: string | null;
  hiddenBy: string | null;
  hiddenReason: string | null;
}

export interface AdminStatusReplyItem {
  id: string;
  statusId: string;
  userId: string | null;
  handle: string;
  text: string;
  createdAt: string;
  hiddenAt: string | null;
  hiddenBy: string | null;
  hiddenReason: string | null;
}

export interface ModerationActionItem {
  id: string;
  targetType: string;
  normalizedKind: ModeratedContentKind | null;
  targetId: string;
  action: string;
  reason: string | null;
  note: string | null;
  reportId: string | null;
  actorId: string | null;
  createdAt: string;
  restoredAt: string | null;
  restoredBy: string | null;
  restoreNote: string | null;
  status: string | null;
  parentActionId: string | null;
  isActive: boolean;
}

export interface AdminModerationSnapshot {
  statuses: AdminStatusItem[];
  replies: AdminStatusReplyItem[];
  actions: ModerationActionItem[];
  error: string | null;
}

export function normalizeModerationKind(rawType?: unknown): ModeratedContentKind | null {
  const s = String(rawType || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'status' || s === 'rada_status' || s === 'rada_statuses') return 'status';
  if (s === 'status_reply' || s === 'rada_status_reply' || s === 'rada_status_replies' || s === 'reply') {
    return 'status_reply';
  }
  return null;
}

export function getTakedownTypeCandidates(kind: ModeratedContentKind): string[] {
  return kind === 'status'
    ? ['rada_status', 'status', 'rada_statuses']
    : ['rada_status_reply', 'status_reply', 'rada_status_replies'];
}

export function parseReportStatusTarget(
  context?: string | null,
  contextId?: string | null
): { kind: ModeratedContentKind; id: string } | null {
  const ctx = String(context || '').trim().toLowerCase();
  const rawId = String(contextId || '').trim();
  if (!rawId) return null;

  const colonIdx = rawId.indexOf(':');
  if (colonIdx > 0) {
    const prefix = rawId.slice(0, colonIdx).trim().toLowerCase();
    const rest = rawId.slice(colonIdx + 1).trim();
    const prefixKind = normalizeModerationKind(prefix);
    if (prefixKind && rest) {
      return { kind: prefixKind, id: rest };
    }
  }

  const ctxKind = normalizeModerationKind(ctx);
  if (ctxKind) {
    return { kind: ctxKind, id: rawId };
  }

  return null;
}

export function isRpcSignatureMismatch(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202') return true;
  return /could not find the function/i.test(String(error.message || ''));
}

export function isUnsupportedContentTypeError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const msg = String(error.message || '');
  if (error.code === '42501' || /admin only|not authorized|unauthorized|permission denied/i.test(msg)) {
    return false;
  }
  if (error.code === '23514' && /type/i.test(msg)) return true;
  return /(unsupported|unknown|invalid).*type|type.*(invalid|unsupported|not allowed)/i.test(msg);
}

export function mapModerationActionRow(row: any): ModerationActionItem {
  const targetType = String(row?.target_type ?? row?.content_type ?? row?.entity_type ?? row?.type ?? '');
  const normalizedKind = normalizeModerationKind(targetType);
  const targetId = String(row?.target_id ?? row?.content_id ?? row?.entity_id ?? '');
  const action = String(row?.action ?? row?.action_type ?? 'takedown').trim().toLowerCase();
  const restoredAt = row?.restored_at ? String(row.restored_at) : row?.reverted_at ? String(row.reverted_at) : null;
  const status = row?.status ? String(row.status).trim().toLowerCase() : null;
  const parentActionId = row?.parent_action_id ? String(row.parent_action_id) : null;
  const isRestoreRow = action === 'restore' || action === 'restored';
  const isActive = !isRestoreRow && !restoredAt && status !== 'restored' && status !== 'reverted';

  return {
    id: String(row?.id || ''),
    targetType,
    normalizedKind,
    targetId,
    action,
    reason: row?.reason ? String(row.reason) : row?.hidden_reason ? String(row.hidden_reason) : null,
    note: row?.note ? String(row.note) : row?.admin_note ? String(row.admin_note) : null,
    reportId: row?.report_id ? String(row.report_id) : null,
    actorId: row?.actor_id
      ? String(row.actor_id)
      : row?.admin_id
      ? String(row.admin_id)
      : row?.created_by
      ? String(row.created_by)
      : null,
    createdAt: String(row?.created_at || ''),
    restoredAt,
    restoredBy: row?.restored_by ? String(row.restored_by) : row?.reverted_by ? String(row.reverted_by) : null,
    restoreNote: row?.restore_note ? String(row.restore_note) : null,
    status,
    parentActionId,
    isActive,
  };
}

export function reconcileModerationActions(
  rawActions: ModerationActionItem[],
  hiddenIdsByKind?: { status?: Set<string>; status_reply?: Set<string> }
): ModerationActionItem[] {
  const restoredParentIds = new Set<string>();
  const latestRestoreByTarget = new Map<string, number>();

  for (const a of rawActions) {
    const isRestore = a.action === 'restore' || a.action === 'restored';
    if (!isRestore) continue;
    if (a.parentActionId) restoredParentIds.add(a.parentActionId);
    if (a.normalizedKind && a.targetId) {
      const t = Date.parse(a.createdAt || '') || 0;
      const key = `${a.normalizedKind}:${a.targetId}`;
      const prev = latestRestoreByTarget.get(key) ?? -Infinity;
      if (t >= prev) latestRestoreByTarget.set(key, t);
    }
  }

  return rawActions.map((a) => {
    if (!a.isActive) return a;
    if (restoredParentIds.has(a.id)) {
      return { ...a, isActive: false };
    }
    if (a.normalizedKind && a.targetId) {
      const key = `${a.normalizedKind}:${a.targetId}`;
      const restoreMs = latestRestoreByTarget.get(key);
      const createdMs = Date.parse(a.createdAt || '') || 0;
      if (restoreMs !== undefined && restoreMs >= createdMs) {
        return { ...a, isActive: false };
      }
      if (hiddenIdsByKind) {
        const set = a.normalizedKind === 'status' ? hiddenIdsByKind.status : hiddenIdsByKind.status_reply;
        if (set && !set.has(a.targetId)) {
          return { ...a, isActive: false };
        }
      }
    }
    return a;
  });
}

export function findActiveTakedownAction(
  actions: ModerationActionItem[],
  kind: ModeratedContentKind,
  targetId: string
): ModerationActionItem | undefined {
  return actions.find(
    (a) => a.isActive && a.normalizedKind === kind && a.targetId === String(targetId)
  );
}

async function ensureAuthorizedModerator(): Promise<{ uid: string | null; error: string | null }> {
  if (!isSupabaseConfigured) return { uid: null, error: 'Cloud sync is not configured.' };
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error) return { uid: null, error: error.message || 'Could not verify admin session.' };
    const u: any = data?.user;
    if (!u) return { uid: null, error: 'You must be signed in.' };
    const role = u.app_metadata?.role || u.user_metadata?.role;
    if (!isPlatformAdmin({ email: u.email, role })) {
      return { uid: null, error: 'Admin access required.' };
    }
    return { uid: String(u.id), error: null };
  } catch (e: any) {
    return { uid: null, error: e?.message || 'Could not verify admin access.' };
  }
}

export async function fetchAdminModerationData(): Promise<AdminModerationSnapshot> {
  const guard = await ensureAuthorizedModerator();
  if (guard.error) {
    return { statuses: [], replies: [], actions: [], error: guard.error };
  }

  const [stRes, rpRes, actRes] = await Promise.all([
    supabase.from('rada_statuses').select('*').order('created_at', { ascending: false }).limit(100),
    supabase.from('rada_status_replies').select('*').order('created_at', { ascending: false }).limit(150),
    supabase.from('moderation_actions').select('*').order('created_at', { ascending: false }).limit(150),
  ]);

  const firstError = stRes.error || rpRes.error || actRes.error;
  if (firstError) {
    return {
      statuses: [],
      replies: [],
      actions: [],
      error: firstError.message || 'Could not load moderation data.',
    };
  }

  const stRows = Array.isArray(stRes.data) ? stRes.data : [];
  const rpRows = Array.isArray(rpRes.data) ? rpRes.data : [];
  const actRows = Array.isArray(actRes.data) ? actRes.data : [];

  const userIds = Array.from(
    new Set(
      [...stRows, ...rpRows]
        .map((r: any) => (r?.user_id ? String(r.user_id) : ''))
        .filter(Boolean)
    )
  );
  const usernameMap = new Map<string, string>();
  if (userIds.length > 0) {
    try {
      const { data: profs } = await supabase.from('profiles').select('id, username').in('id', userIds);
      for (const p of profs || []) {
        if (p?.id && p?.username) usernameMap.set(String(p.id), String(p.username));
      }
    } catch {
      // Fall back to embedded handle in row.data
    }
  }

  const statuses: AdminStatusItem[] = stRows.map((row: any) => {
    const uid = row?.user_id ? String(row.user_id) : null;
    const profUsername = uid ? usernameMap.get(uid) : undefined;
    const handle = profUsername ? toHandle(profUsername) : toHandle(row?.data?.handle);
    return {
      id: String(row.id),
      userId: uid,
      handle,
      text: String(row?.data?.text || ''),
      mediaUrl: row?.data?.mediaUrl ? String(row.data.mediaUrl) : null,
      locationName: row?.data?.locationName ? String(row.data.locationName) : null,
      createdAt: String(row?.created_at || row?.data?.createdAt || ''),
      hiddenAt: row?.hidden_at ? String(row.hidden_at) : null,
      hiddenBy: row?.hidden_by ? String(row.hidden_by) : null,
      hiddenReason: row?.hidden_reason ? String(row.hidden_reason) : null,
    };
  });

  const replies: AdminStatusReplyItem[] = rpRows.map((row: any) => {
    const uid = row?.user_id ? String(row.user_id) : null;
    const profUsername = uid ? usernameMap.get(uid) : undefined;
    const handle = profUsername ? toHandle(profUsername) : toHandle(row?.data?.handle);
    return {
      id: String(row.id),
      statusId: String(row?.status_id || ''),
      userId: uid,
      handle,
      text: String(row?.data?.text || ''),
      createdAt: String(row?.created_at || ''),
      hiddenAt: row?.hidden_at ? String(row.hidden_at) : null,
      hiddenBy: row?.hidden_by ? String(row.hidden_by) : null,
      hiddenReason: row?.hidden_reason ? String(row.hidden_reason) : null,
    };
  });

  const hiddenStatusIds = new Set(statuses.filter((s) => Boolean(s.hiddenAt)).map((s) => s.id));
  const hiddenReplyIds = new Set(replies.filter((r) => Boolean(r.hiddenAt)).map((r) => r.id));

  const scopedActions = actRows
    .map(mapModerationActionRow)
    .filter((a) => a.normalizedKind === 'status' || a.normalizedKind === 'status_reply');

  const actions = reconcileModerationActions(scopedActions, {
    status: hiddenStatusIds,
    status_reply: hiddenReplyIds,
  });

  return { statuses, replies, actions, error: null };
}

export async function adminTakedownStatusContent(input: {
  kind: ModeratedContentKind;
  targetId: string;
  reason: string;
  note?: string | null;
  reportId?: string | null;
}): Promise<{ ok: boolean; actionId?: string | null; error?: string }> {
  const guard = await ensureAuthorizedModerator();
  if (guard.error) return { ok: false, error: guard.error };

  const targetId = String(input.targetId || '').trim();
  const reason = String(input.reason || '').trim();
  const note = input.note ? String(input.note).trim() || null : null;
  const reportId = input.reportId ? String(input.reportId).trim() || null : null;

  if (!targetId) return { ok: false, error: 'Missing content ID.' };
  if (!reason) return { ok: false, error: 'Please provide a moderation reason.' };

  const typeCandidates = getTakedownTypeCandidates(input.kind);
  let lastError: string | null = null;

  for (const typeArg of typeCandidates) {
    let { data, error } = await supabase.rpc('admin_takedown_content', {
      type: typeArg,
      id: targetId,
      reason,
      note,
      report_id: reportId,
    });

    if (error && isRpcSignatureMismatch(error)) {
      const retry = await supabase.rpc('admin_takedown_content', {
        p_type: typeArg,
        p_id: targetId,
        p_reason: reason,
        p_note: note,
        p_report_id: reportId,
      });
      data = retry.data;
      error = retry.error;
    }

    if (!error) {
      const actionId =
        typeof data === 'string'
          ? data
          : data && typeof data === 'object' && 'id' in data
          ? String((data as any).id)
          : data && typeof data === 'object' && 'action_id' in data
          ? String((data as any).action_id)
          : null;
      return { ok: true, actionId };
    }

    lastError = error.message || 'Could not take down content.';
    if (!isUnsupportedContentTypeError(error)) {
      return { ok: false, error: lastError };
    }
  }

  return { ok: false, error: lastError || 'Could not take down content.' };
}

export async function adminRestoreStatusContent(input: {
  actionId: string;
  note?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const guard = await ensureAuthorizedModerator();
  if (guard.error) return { ok: false, error: guard.error };

  const actionId = String(input.actionId || '').trim();
  const note = input.note ? String(input.note).trim() || null : null;
  if (!actionId) return { ok: false, error: 'Missing moderation action ID.' };

  let { error } = await supabase.rpc('admin_restore_content', {
    action_id: actionId,
    note,
  });

  if (error && isRpcSignatureMismatch(error)) {
    const retry = await supabase.rpc('admin_restore_content', {
      p_action_id: actionId,
      p_note: note,
    });
    error = retry.error;
  }

  if (error) {
    return { ok: false, error: error.message || 'Could not restore content.' };
  }
  return { ok: true };
}
