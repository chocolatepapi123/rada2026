import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  EyeOff,
  History,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { isStagingEnv, StagingSafetyError } from '../lib/appEnv';
import { setUserSuspension } from '../lib/cloudSync';
import { REPORT_REASONS } from '../lib/safety';
import {
  adminRestoreStatusContent,
  adminTakedownStatusContent,
  fetchAdminModerationData,
  findActiveTakedownAction,
  parseReportStatusTarget,
  type AdminStatusItem,
  type AdminStatusReplyItem,
  type ModeratedContentKind,
  type ModerationActionItem,
} from '../lib/moderation';
import type { ToastOptions } from './Toast.tsx';

type Status = 'open' | 'reviewing' | 'actioned' | 'dismissed';
type PanelTab = 'reports' | 'statuses' | 'actions';
type ContentVisibilityFilter = 'all' | 'active' | 'hidden';
type ContentKindFilter = 'all' | 'status' | 'status_reply';
type ActionLogFilter = 'active' | 'restored' | 'all';

interface ReportRow {
  id: string;
  reporter_id: string;
  reported_id: string;
  context: string;
  context_id?: string | null;
  reason: string;
  details: string | null;
  status: Status;
  created_at: string;
  reporter_username?: string;
  reported_username?: string;
  reported_suspended?: boolean;
}

interface TakedownModalState {
  kind: ModeratedContentKind;
  targetId: string;
  authorHandle?: string;
  previewText?: string;
  reportId?: string | null;
  defaultReason?: string;
}

interface RestoreModalState {
  actionId: string;
  kind: ModeratedContentKind;
  targetId: string;
  authorHandle?: string;
  previewText?: string;
  originalReason?: string | null;
}

export interface AdminReportsPanelProps {
  toast: (m: string, options?: ToastOptions) => void;
  canModerate?: boolean;
  onContentModerated?: (event: {
    action: 'takedown' | 'restore';
    kind: ModeratedContentKind;
    id: string;
  }) => void;
}

const FILTERS: { id: Status | 'all'; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'reviewing', label: 'Reviewing' },
  { id: 'actioned', label: 'Actioned' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: 'all', label: 'All' },
];

const TAKEDOWN_REASON_PRESETS = [
  'Violation of community standards',
  'Inappropriate or offensive content',
  'Harassment or hate speech',
  'Spam or scam activity',
];

const reasonLabel = (id: string) => REPORT_REASONS.find((r) => r.id === id)?.label || id;
const kindLabel = (kind: ModeratedContentKind) => (kind === 'status' ? 'Radaa status' : 'Status reply');

export const AdminReportsPanel: React.FC<AdminReportsPanelProps> = ({
  toast,
  canModerate = false,
  onContentModerated,
}) => {
  const [panelTab, setPanelTab] = useState<PanelTab>('reports');

  // Existing Reports state
  const [filter, setFilter] = useState<Status | 'all'>('open');
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Moderation data (statuses, replies, moderation_actions)
  const [modLoading, setModLoading] = useState(false);
  const [modError, setModError] = useState<string | null>(null);
  const [modStatuses, setModStatuses] = useState<AdminStatusItem[]>([]);
  const [modReplies, setModReplies] = useState<AdminStatusReplyItem[]>([]);
  const [modActions, setModActions] = useState<ModerationActionItem[]>([]);

  // Filters for Statuses & Replies and Moderation Log
  const [contentSearch, setContentSearch] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<ContentVisibilityFilter>('all');
  const [kindFilter, setKindFilter] = useState<ContentKindFilter>('all');
  const [actionLogFilter, setActionLogFilter] = useState<ActionLogFilter>('active');

  // Confirmation dialogs
  const [takedownModal, setTakedownModal] = useState<TakedownModalState | null>(null);
  const [takedownReason, setTakedownReason] = useState('');
  const [takedownNote, setTakedownNote] = useState('');
  const [takedownBusy, setTakedownBusy] = useState(false);
  const [takedownError, setTakedownError] = useState('');

  const [restoreModal, setRestoreModal] = useState<RestoreModalState | null>(null);
  const [restoreNote, setRestoreNote] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    let q = supabase.from('user_reports').select('*').order('created_at', { ascending: false }).limit(100);
    if (filter !== 'all') q = q.eq('status', filter);
    const { data, error } = await q;
    if (error) {
      toast('Could not load reports.', { type: 'error' });
      setLoading(false);
      return;
    }
    const list = (data || []) as ReportRow[];
    const ids = Array.from(new Set(list.flatMap((r) => [r.reporter_id, r.reported_id])));
    if (ids.length) {
      const { data: profs } = await supabase.from('profiles').select('id, username, is_suspended').in('id', ids);
      const map = new Map<string, any>((profs || []).map((p: any) => [p.id, p]));
      list.forEach((r) => {
        r.reporter_username = map.get(r.reporter_id)?.username;
        r.reported_username = map.get(r.reported_id)?.username;
        r.reported_suspended = Boolean(map.get(r.reported_id)?.is_suspended);
      });
    }
    setRows(list);
    setLoading(false);
  }, [filter, toast]);

  const loadModeration = useCallback(async () => {
    if (!canModerate) return;
    setModLoading(true);
    setModError(null);
    const snap = await fetchAdminModerationData();
    if (snap.error) {
      setModError(snap.error);
    } else {
      setModStatuses(snap.statuses);
      setModReplies(snap.replies);
      setModActions(snap.actions);
    }
    setModLoading(false);
  }, [canModerate]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (canModerate) {
      void loadModeration();
    }
  }, [canModerate, loadModeration]);

  const refreshAll = useCallback(async () => {
    await Promise.all([load(), canModerate ? loadModeration() : Promise.resolve()]);
  }, [load, loadModeration, canModerate]);

  async function setStatus(r: ReportRow, status: Status) {
    if (isStagingEnv()) return toast(new StagingSafetyError('update user_reports').message, { type: 'error' });
    setBusyId(r.id);
    const { error } = await supabase
      .from('user_reports')
      .update({ status, resolved_at: status === 'actioned' || status === 'dismissed' ? new Date().toISOString() : null })
      .eq('id', r.id);
    setBusyId(null);
    if (error) return toast('Could not update the report.', { type: 'error' });
    toast(`Report marked ${status}.`);
    void load();
  }

  async function suspend(r: ReportRow) {
    setBusyId(r.id);
    const err = await setUserSuspension(r.reported_id, true, `Report: ${reasonLabel(r.reason)}`);
    if (err) {
      setBusyId(null);
      return toast(err, { type: 'error' });
    }
    await setStatus(r, 'actioned');
  }

  const openTakedownConfirm = (cfg: TakedownModalState) => {
    if (!canModerate) {
      toast('Only an authorized admin can take down content.', { type: 'error' });
      return;
    }
    setTakedownModal(cfg);
    setTakedownReason(cfg.defaultReason || TAKEDOWN_REASON_PRESETS[0]);
    setTakedownNote('');
    setTakedownError('');
  };

  const openRestoreConfirm = (cfg: RestoreModalState) => {
    if (!canModerate) {
      toast('Only an authorized admin can restore content.', { type: 'error' });
      return;
    }
    setRestoreModal(cfg);
    setRestoreNote('');
    setRestoreError('');
  };

  const handleConfirmTakedown = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!takedownModal) return;
    const reason = takedownReason.trim();
    if (!reason) {
      setTakedownError('Please enter a reason before taking down content.');
      return;
    }
    setTakedownBusy(true);
    setTakedownError('');
    const res = await adminTakedownStatusContent({
      kind: takedownModal.kind,
      targetId: takedownModal.targetId,
      reason,
      note: takedownNote.trim() || null,
      reportId: takedownModal.reportId || null,
    });
    setTakedownBusy(false);

    if (!res.ok) {
      const msg = res.error || 'Could not take down content.';
      setTakedownError(msg);
      toast(msg, { type: 'error' });
      return;
    }

    const moderated = takedownModal;
    setTakedownModal(null);
    toast(`${kindLabel(moderated.kind)} taken down and hidden from feeds.`);
    onContentModerated?.({
      action: 'takedown',
      kind: moderated.kind,
      id: moderated.targetId,
    });
    await refreshAll();
  };

  const handleConfirmRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreModal) return;
    setRestoreBusy(true);
    setRestoreError('');
    const res = await adminRestoreStatusContent({
      actionId: restoreModal.actionId,
      note: restoreNote.trim() || null,
    });
    setRestoreBusy(false);

    if (!res.ok) {
      const msg = res.error || 'Could not restore content.';
      setRestoreError(msg);
      toast(msg, { type: 'error' });
      return;
    }

    const restored = restoreModal;
    setRestoreModal(null);
    toast(`${kindLabel(restored.kind)} restored.`);
    onContentModerated?.({
      action: 'restore',
      kind: restored.kind,
      id: restored.targetId,
    });
    await refreshAll();
  };

  const statusById = useMemo(() => new Map(modStatuses.map((s) => [s.id, s])), [modStatuses]);
  const replyById = useMemo(() => new Map(modReplies.map((r) => [r.id, r])), [modReplies]);
  const hiddenCount = useMemo(
    () => modStatuses.filter((s) => Boolean(s.hiddenAt)).length + modReplies.filter((r) => Boolean(r.hiddenAt)).length,
    [modStatuses, modReplies]
  );
  const activeTakedownCount = useMemo(() => modActions.filter((a) => a.isActive).length, [modActions]);

  const filteredContentItems = useMemo(() => {
    const q = contentSearch.trim().toLowerCase().replace(/^@/, '');
    type Combined =
      | { kind: 'status'; item: AdminStatusItem }
      | { kind: 'status_reply'; item: AdminStatusReplyItem };
    const list: Combined[] = [
      ...modStatuses.map((item) => ({ kind: 'status' as const, item })),
      ...modReplies.map((item) => ({ kind: 'status_reply' as const, item })),
    ];
    list.sort((a, b) => (Date.parse(b.item.createdAt || '') || 0) - (Date.parse(a.item.createdAt || '') || 0));

    return list.filter(({ kind, item }) => {
      if (kindFilter !== 'all' && kind !== kindFilter) return false;
      const isHidden = Boolean(item.hiddenAt);
      if (visibilityFilter === 'active' && isHidden) return false;
      if (visibilityFilter === 'hidden' && !isHidden) return false;
      if (!q) return true;
      return [
        item.id,
        item.userId,
        item.handle,
        item.text,
        item.hiddenReason,
        kind === 'status_reply' ? item.statusId : item.locationName,
      ].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [modStatuses, modReplies, contentSearch, visibilityFilter, kindFilter]);

  const filteredActions = useMemo(() => {
    return modActions.filter((a) => {
      if (actionLogFilter === 'active') return a.isActive;
      if (actionLogFilter === 'restored') return !a.isActive;
      return true;
    });
  }, [modActions, actionLogFilter]);

  return (
    <div className="space-y-3">
      {/* Sub-navigation keeping existing Reports view first */}
      {canModerate && (
        <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800/80">
          <div className="flex gap-1.5 overflow-x-auto">
            <button
              type="button"
              onClick={() => setPanelTab('reports')}
              className={`px-3 py-1.5 rounded-full text-[11px] font-black whitespace-nowrap cursor-pointer transition ${
                panelTab === 'reports'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              Reports
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('statuses')}
              className={`px-3 py-1.5 rounded-full text-[11px] font-black whitespace-nowrap cursor-pointer transition flex items-center gap-1.5 ${
                panelTab === 'statuses'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <MessageSquare className="w-3 h-3" />
              <span>Statuses &amp; Replies</span>
              {hiddenCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-300 text-[10px]">
                  {hiddenCount} hidden
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('actions')}
              className={`px-3 py-1.5 rounded-full text-[11px] font-black whitespace-nowrap cursor-pointer transition flex items-center gap-1.5 ${
                panelTab === 'actions'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <History className="w-3 h-3" />
              <span>Moderation Log</span>
              {activeTakedownCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-red-500/20 text-red-600 dark:text-red-300 text-[10px]">
                  {activeTakedownCount}
                </span>
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={refreshAll}
            aria-label="Refresh moderation data"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading || modLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      )}

      {/* ==================== REPORTS TAB (preserved) ==================== */}
      {panelTab === 'reports' && (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1.5 overflow-x-auto">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                    filter === f.id ? 'bg-[#E0533C] text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {!canModerate && (
              <button type="button" onClick={load} aria-label="Refresh" className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>

          {loading && rows.length === 0 ? (
            <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
          ) : rows.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">No reports here.</p>
          ) : (
            rows.map((r) => {
              const statusTarget = parseReportStatusTarget(r.context, r.context_id);
              const matchedItem = statusTarget
                ? statusTarget.kind === 'status'
                  ? statusById.get(statusTarget.id)
                  : replyById.get(statusTarget.id)
                : undefined;
              const activeAction = statusTarget
                ? findActiveTakedownAction(modActions, statusTarget.kind, statusTarget.id)
                : undefined;
              const isTargetHidden = Boolean(matchedItem?.hiddenAt || activeAction);
              const isStatusContext =
                Boolean(statusTarget) ||
                ['status', 'rada_status', 'status_reply', 'rada_status_reply'].includes(
                  String(r.context || '').toLowerCase()
                );

              return (
                <div key={r.id} className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#151319] space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-black truncate">
                        @{r.reported_username || r.reported_id.slice(0, 8)}
                        {r.reported_suspended && <span className="ml-1.5 text-[10px] text-red-600">(suspended)</span>}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        reported by @{r.reporter_username || r.reporter_id.slice(0, 8)} · {new Date(r.created_at).toLocaleString()}
                      </p>
                    </div>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 shrink-0">{r.status}</span>
                  </div>
                  <p className="text-xs font-bold text-[#E0533C]">
                    {reasonLabel(r.reason)}{' '}
                    <span className="text-slate-400 font-medium">
                      · {r.context}
                      {r.context_id ? ` (${r.context_id})` : ''}
                    </span>
                  </p>
                  {r.details && <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">{r.details}</p>}

                  {statusTarget && (
                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800 flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] font-black uppercase text-slate-500">
                            {kindLabel(statusTarget.kind)}
                          </span>
                          <span
                            className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${
                              isTargetHidden
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            }`}
                          >
                            {isTargetHidden ? 'Hidden' : 'Live'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-700 dark:text-slate-300 truncate">
                          {matchedItem?.text || `ID: ${statusTarget.id}`}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {busyId === r.id ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                    ) : (
                      <>
                        {r.status === 'open' && (
                          <button type="button" onClick={() => setStatus(r, 'reviewing')} className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 cursor-pointer">Start review</button>
                        )}
                        {canModerate && statusTarget && !isTargetHidden && (
                          <button
                            type="button"
                            onClick={() =>
                              openTakedownConfirm({
                                kind: statusTarget.kind,
                                targetId: statusTarget.id,
                                authorHandle: matchedItem?.handle || (r.reported_username ? `@${r.reported_username}` : undefined),
                                previewText: matchedItem?.text || r.details || undefined,
                                reportId: r.id,
                                defaultReason: reasonLabel(r.reason),
                              })
                            }
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-600 text-white flex items-center gap-1 cursor-pointer"
                          >
                            <EyeOff className="w-3 h-3" /> Take down {statusTarget.kind === 'status' ? 'status' : 'reply'}
                          </button>
                        )}
                        {canModerate && statusTarget && isTargetHidden && activeAction && (
                          <button
                            type="button"
                            onClick={() =>
                              openRestoreConfirm({
                                actionId: activeAction.id,
                                kind: statusTarget.kind,
                                targetId: statusTarget.id,
                                authorHandle: matchedItem?.handle || (r.reported_username ? `@${r.reported_username}` : undefined),
                                previewText: matchedItem?.text || r.details || undefined,
                                originalReason: activeAction.reason || matchedItem?.hiddenReason,
                              })
                            }
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-600 text-white flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" /> Restore {statusTarget.kind === 'status' ? 'status' : 'reply'}
                          </button>
                        )}
                        {canModerate && isStatusContext && !statusTarget && (
                          <button
                            type="button"
                            onClick={() => {
                              setContentSearch(r.reported_username || r.reported_id);
                              setPanelTab('statuses');
                            }}
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60 flex items-center gap-1 cursor-pointer"
                          >
                            <EyeOff className="w-3 h-3" /> View user&apos;s statuses
                          </button>
                        )}
                        {!r.reported_suspended && (r.status === 'open' || r.status === 'reviewing') && (
                          <button type="button" onClick={() => suspend(r)} className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-red-600 text-white flex items-center gap-1 cursor-pointer">
                            <Ban className="w-3 h-3" /> Suspend user
                          </button>
                        )}
                        {(r.status === 'open' || r.status === 'reviewing') && (
                          <>
                            <button type="button" onClick={() => setStatus(r, 'actioned')} className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-600 text-white flex items-center gap-1 cursor-pointer">
                              <Check className="w-3 h-3" /> Actioned
                            </button>
                            <button type="button" onClick={() => setStatus(r, 'dismissed')} className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-200 dark:bg-slate-700 flex items-center gap-1 cursor-pointer">
                              <X className="w-3 h-3" /> Dismiss
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </>
      )}

      {/* ==================== STATUSES & REPLIES TAB ==================== */}
      {panelTab === 'statuses' && (
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={contentSearch}
              onChange={(e) => setContentSearch(e.target.value)}
              placeholder="Search @username, status text, or ID..."
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#151319] text-xs outline-none focus:ring-2 focus:ring-[#E0533C]/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5 overflow-x-auto">
              {([['all', 'All'], ['active', 'Live'], ['hidden', 'Hidden']] as [ContentVisibilityFilter, string][]).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setVisibilityFilter(id)}
                  className={`px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer ${
                    visibilityFilter === id ? 'bg-[#E0533C] text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5 overflow-x-auto">
              {([['all', 'Both'], ['status', 'Statuses'], ['status_reply', 'Replies']] as [ContentKindFilter, string][]).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setKindFilter(id)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer ${
                    kindFilter === id ? 'bg-purple-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {modError && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{modError}</span>
            </div>
          )}

          {modLoading && filteredContentItems.length === 0 ? (
            <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
          ) : filteredContentItems.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">No statuses or replies match this filter.</p>
          ) : (
            filteredContentItems.map(({ kind, item }) => {
              const isHidden = Boolean(item.hiddenAt);
              const activeAction = findActiveTakedownAction(modActions, kind, item.id);
              const isStatus = kind === 'status';
              const statusItem = isStatus ? (item as AdminStatusItem) : null;
              const replyItem = !isStatus ? (item as AdminStatusReplyItem) : null;

              return (
                <div
                  key={`${kind}:${item.id}`}
                  className={`p-3.5 rounded-2xl border space-y-2 ${
                    isHidden
                      ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/15'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#151319]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black">{item.handle}</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {kindLabel(kind)}
                        </span>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                            isHidden
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                          }`}
                        >
                          {isHidden ? 'Hidden' : 'Live'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 mt-0.5">
                        {item.createdAt ? new Date(item.createdAt).toLocaleString() : 'Unknown time'}
                        {statusItem?.locationName ? ` · ${statusItem.locationName}` : ''}
                        {replyItem?.statusId ? ` · Reply to status ${replyItem.statusId}` : ''}
                      </p>
                    </div>
                    <span className="text-[10px] font-mono text-slate-400 shrink-0">{item.id}</span>
                  </div>

                  {item.text && (
                    <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
                      {item.text}
                    </p>
                  )}

                  {statusItem?.mediaUrl && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>Photo attached (kept in storage cleanup queue on takedown)</span>
                    </p>
                  )}

                  {isHidden && (
                    <div className="p-2 rounded-xl bg-white/70 dark:bg-black/20 border border-amber-200/80 dark:border-amber-900/40 text-[11px] space-y-0.5">
                      <p className="font-bold text-amber-800 dark:text-amber-300">
                        Hidden {item.hiddenAt ? new Date(item.hiddenAt).toLocaleString() : ''}
                      </p>
                      {item.hiddenReason && (
                        <p className="text-slate-600 dark:text-slate-300">Reason: {item.hiddenReason}</p>
                      )}
                    </div>
                  )}

                  {canModerate && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {!isHidden ? (
                        <button
                          type="button"
                          onClick={() =>
                            openTakedownConfirm({
                              kind,
                              targetId: item.id,
                              authorHandle: item.handle,
                              previewText: item.text,
                            })
                          }
                          className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-red-600 hover:bg-red-700 text-white flex items-center gap-1.5 cursor-pointer"
                        >
                          <EyeOff className="w-3.5 h-3.5" />
                          <span>Take down</span>
                        </button>
                      ) : activeAction ? (
                        <button
                          type="button"
                          onClick={() =>
                            openRestoreConfirm({
                              actionId: activeAction.id,
                              kind,
                              targetId: item.id,
                              authorHandle: item.handle,
                              previewText: item.text,
                              originalReason: activeAction.reason || item.hiddenReason,
                            })
                          }
                          className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restore</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400 italic">
                          Hidden (no active moderation action record found to restore)
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ==================== MODERATION LOG TAB ==================== */}
      {panelTab === 'actions' && (
        <div className="space-y-3">
          <div className="flex gap-1.5 overflow-x-auto">
            {([['active', 'Active takedowns'], ['restored', 'Restored'], ['all', 'All actions']] as [ActionLogFilter, string][]).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActionLogFilter(id)}
                className={`px-3 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                  actionLogFilter === id ? 'bg-[#E0533C] text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {modError && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{modError}</span>
            </div>
          )}

          {modLoading && filteredActions.length === 0 ? (
            <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
          ) : filteredActions.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">No moderation actions here.</p>
          ) : (
            filteredActions.map((a) => {
              const kind = a.normalizedKind || 'status';
              const targetItem = kind === 'status' ? statusById.get(a.targetId) : replyById.get(a.targetId);

              return (
                <div key={a.id} className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#151319] space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black">{kindLabel(kind)}</span>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                            a.isActive
                              ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                          }`}
                        >
                          {a.isActive ? 'Taken down' : 'Restored'}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 mt-0.5">
                        Target: {targetItem?.handle ? `${targetItem.handle} · ` : ''}
                        <span className="font-mono">{a.targetId}</span>
                        {a.createdAt ? ` · ${new Date(a.createdAt).toLocaleString()}` : ''}
                      </p>
                    </div>
                  </div>

                  {targetItem?.text && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-[#1C1A1E] px-2.5 py-2 rounded-xl line-clamp-2">
                      {targetItem.text}
                    </p>
                  )}

                  {a.reason && <p className="text-xs font-bold text-[#E0533C]">Reason: {a.reason}</p>}
                  {a.note && <p className="text-xs text-slate-600 dark:text-slate-300">Note: {a.note}</p>}
                  {a.reportId && <p className="text-[10px] text-slate-400 font-mono">Report ID: {a.reportId}</p>}
                  {a.restoredAt && (
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      Restored {new Date(a.restoredAt).toLocaleString()}
                      {a.restoreNote ? ` · ${a.restoreNote}` : ''}
                    </p>
                  )}

                  {canModerate && a.isActive && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          openRestoreConfirm({
                            actionId: a.id,
                            kind,
                            targetId: a.targetId,
                            authorHandle: targetItem?.handle,
                            previewText: targetItem?.text,
                            originalReason: a.reason,
                          })
                        }
                        className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restore content</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ==================== TAKEDOWN CONFIRMATION MODAL ==================== */}
      {takedownModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm content takedown"
          className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !takedownBusy && setTakedownModal(null)}
        >
          <form
            onSubmit={handleConfirmTakedown}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Confirm Content Takedown</h3>
                  <p className="text-[11px] text-slate-500">
                    {kindLabel(takedownModal.kind)} {takedownModal.authorHandle ? `· ${takedownModal.authorHandle}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={takedownBusy}
                onClick={() => setTakedownModal(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {takedownModal.previewText && (
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
                {takedownModal.previewText}
              </div>
            )}

            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              This will hide the content from RADAA feeds and log a moderation action. Any attached storage media is queued in <span className="font-mono">storage_cleanup_queue</span> and will not be deleted immediately.
            </p>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Reason (required)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {TAKEDOWN_REASON_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTakedownReason(preset)}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold border cursor-pointer ${
                      takedownReason === preset
                        ? 'bg-red-50 dark:bg-red-950/40 border-red-400 text-red-700 dark:text-red-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={takedownReason}
                onChange={(e) => {
                  setTakedownReason(e.target.value);
                  if (takedownError) setTakedownError('');
                }}
                placeholder="Reason for takedown..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#121113] text-xs outline-none focus:ring-2 focus:ring-red-500/40"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Admin note (optional)
              </label>
              <textarea
                rows={2}
                value={takedownNote}
                onChange={(e) => setTakedownNote(e.target.value)}
                placeholder="Internal moderation note..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#121113] text-xs outline-none focus:ring-2 focus:ring-red-500/40 resize-none"
              />
            </div>

            {takedownError && (
              <p className="text-xs font-bold text-red-600 dark:text-red-400">{takedownError}</p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={takedownBusy}
                onClick={() => setTakedownModal(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={takedownBusy || !takedownReason.trim()}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {takedownBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{takedownBusy ? 'Taking down…' : 'Confirm takedown'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== RESTORE CONFIRMATION MODAL ==================== */}
      {restoreModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm content restoration"
          className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !restoreBusy && setRestoreModal(null)}
        >
          <form
            onSubmit={handleConfirmRestore}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Restore Hidden Content</h3>
                  <p className="text-[11px] text-slate-500">
                    {kindLabel(restoreModal.kind)} {restoreModal.authorHandle ? `· ${restoreModal.authorHandle}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restoreBusy}
                onClick={() => setRestoreModal(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {restoreModal.previewText && (
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
                {restoreModal.previewText}
              </div>
            )}

            {restoreModal.originalReason && (
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Original takedown reason: <span className="font-bold">{restoreModal.originalReason}</span>
              </p>
            )}

            <div className="space-y-1">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Restoration note (optional)
              </label>
              <textarea
                rows={2}
                value={restoreNote}
                onChange={(e) => setRestoreNote(e.target.value)}
                placeholder="Reason for restoring..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#121113] text-xs outline-none focus:ring-2 focus:ring-emerald-500/40 resize-none"
              />
            </div>

            {restoreError && (
              <p className="text-xs font-bold text-red-600 dark:text-red-400">{restoreError}</p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={restoreBusy}
                onClick={() => setRestoreModal(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={restoreBusy}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {restoreBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                <span>{restoreBusy ? 'Restoring…' : 'Confirm restore'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
