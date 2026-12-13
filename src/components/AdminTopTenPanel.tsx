import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Trophy, Pin, PinOff, ArrowUp, ArrowDown, Trash2, Plus, RotateCcw,
  Eye, Save, CheckCircle2, XCircle, Search, Calendar, Sparkles,
  AlertCircle, History, X, Ban, RefreshCw, Lock, Loader2,
} from 'lucide-react';
import type { CinemaMovie, EventItem, SpotItem } from '../types.ts';
import type { ToastOptions } from './Toast.tsx';
import {
  RANKING_SCOPES,
  TOP10_MAX,
  adminTop10DeleteDraft,
  adminTop10GetWeek,
  adminTop10ListWeeks,
  adminTop10PublishWeek,
  adminTop10SaveDraft,
  adminTop10UnpublishWeek,
  autoItemToEntry,
  buildManualSelectionCatalog,
  computeAutoEventRankings,
  computeAutoMovieRankings,
  computeAutoSpotRankings,
  fetchTop10AutoSignals,
  filterManualCatalog,
  formatJoinCoverageLabel,
  formatNairobiWeekLabel,
  getSelectableWeeks,
  manualCatalogItemToEntry,
  moveRankingEntry,
  nairobiWeekEnd,
  nairobiWeekStart,
  normalizeDraftEntries,
  resolveHybridTopTen,
  shiftNairobiWeek,
  type AutoRankedItem,
  type ManualCatalogItem,
  type RankingEntry,
  type RankingScopeType,
  type RankingStatus,
  type RankingWeekRecord,
  type RankingWeekSummary,
  type Top10AutoSignals,
} from '../lib/topTenRankings.ts';
import { emitTop10Updated } from '../lib/usePublishedTop10.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';

interface AdminTopTenPanelProps {
  spots: SpotItem[];
  events: EventItem[];
  movies: CinemaMovie[];
  showToast?: (message: string, options?: ToastOptions) => void;
  onRefreshEvents?: (force?: boolean) => Promise<void> | void;
}

const SOURCE_BADGE: Record<RankingEntry['source'], { label: string; cls: string }> = {
  auto: {
    label: 'Auto',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  manual: {
    label: 'Manual',
    cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  },
  pinned: {
    label: 'Pinned',
    cls: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-800',
  },
};

export function AdminTopTenPanel({ spots, events, movies, showToast, onRefreshEvents }: AdminTopTenPanelProps) {
  const toast = useCallback((m: string, o?: ToastOptions) => showToast?.(m, o), [showToast]);

  const currentWeek = useMemo(() => nairobiWeekStart(), []);
  const weekOptions = useMemo(() => getSelectableWeeks(new Date(), 8, 2), []);

  const [scopeIdx, setScopeIdx] = useState(0);
  const scope = RANKING_SCOPES[scopeIdx] || RANKING_SCOPES[0];
  const [weekStart, setWeekStart] = useState<string>(currentWeek);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [signals, setSignals] = useState<Top10AutoSignals | null>(null);
  const [serverRecord, setServerRecord] = useState<RankingWeekRecord | null>(null);
  const [historyRows, setHistoryRows] = useState<RankingWeekSummary[]>([]);
  const [backendError, setBackendError] = useState<string | null>(null);

  // Local editable state (never destroys autoItems!)
  const [entries, setEntries] = useState<RankingEntry[]>([]);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [dirty, setDirty] = useState(false);
  const [viewMode, setViewMode] = useState<'editor' | 'auto' | 'history'>('editor');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addSearch, setAddSearch] = useState('');
  const [addPage, setAddPage] = useState(1);
  const [previewOpen, setPreviewOpen] = useState(false);
  const ADD_PAGE_SIZE = 30;

  const status: RankingStatus = serverRecord?.status || 'none';
  const isPublished = status === 'published';
  const isCurrentWeek = weekStart === currentWeek;
  const isPastWeek = weekStart < currentWeek;

  // Full eligible pool scored automatically (never mutates when admin edits)
  const autoPool: AutoRankedItem[] = useMemo(() => {
    if (scope.scopeType === 'movies') {
      return computeAutoMovieRankings(movies, weekStart, signals, 120);
    }
    if (scope.scopeType === 'events') {
      return computeAutoEventRankings(events, weekStart, signals, new Date(), Math.max(120, events.length));
    }
    return computeAutoSpotRankings(spots, scope.scopeKey, signals, 120);
  }, [scope.scopeType, scope.scopeKey, movies, events, spots, weekStart, signals]);

  const autoTop10 = useMemo(() => autoPool.slice(0, TOP10_MAX), [autoPool]);
  const autoById = useMemo(() => new Map(autoPool.map((a) => [a.item_id, a])), [autoPool]);

  const loadScopeWeek = useCallback(async (st: RankingScopeType, sk: string, wk: string) => {
    setLoading(true);
    setBackendError(null);
    setDirty(false);

    try {
      const sig = await fetchTop10AutoSignals(wk);
      setSignals(sig);

      let rec: RankingWeekRecord | null = null;
      if (isSupabaseConfigured) {
        try {
          const [loadedRec, hist] = await Promise.all([
            adminTop10GetWeek(st, sk, wk),
            adminTop10ListWeeks(st, sk, 20),
          ]);
          rec = loadedRec;
          setHistoryRows(hist);
        } catch (err: any) {
          const msg = err?.message || 'Top 10 RPC unavailable.';
          setBackendError(
            /could not find the function|does not exist|PGRST202/i.test(msg)
              ? 'Migration 20261212_weekly_top10_rankings.sql has not been applied to Supabase yet. Automatic rankings are live below; apply the SQL migration to save and publish overrides.'
              : msg,
          );
          setHistoryRows([]);
        }
      }
      setServerRecord(rec);
      setExcludedIds(rec?.excluded_ids || []);
      setNotes(rec?.notes || '');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadScopeWeek(scope.scopeType, scope.scopeKey, weekStart);
  }, [scope.scopeType, scope.scopeKey, weekStart, loadScopeWeek]);

  // If the admin switches to Events before live events have loaded, request a refresh.
  useEffect(() => {
    if (scope.scopeType === 'events' && events.length === 0 && onRefreshEvents) {
      void onRefreshEvents(true);
    }
  }, [scope.scopeType, events.length, onRefreshEvents]);

  // Synchronize editable draft entries whenever server record or auto pool refreshes (unless user has unsaved edits)
  useEffect(() => {
    if (dirty) return;
    const resolved = resolveHybridTopTen({
      autoItems: autoPool,
      record: serverRecord,
      requirePublished: false,
      autoFillMissing: false,
    });
    setEntries(resolved.entries);
  }, [serverRecord, autoPool, dirty]);

  const markChanged = (nextEntries: RankingEntry[], nextExcluded = excludedIds) => {
    if (isPublished) return;
    setEntries(nextEntries);
    setExcludedIds(nextExcluded);
    setDirty(true);
  };

  const handleMove = (idx: number, dir: -1 | 1) => {
    if (isPublished) return;
    const target = idx + dir;
    if (target < 0 || target >= entries.length) return;
    markChanged(moveRankingEntry(entries, idx, target));
  };

  const handlePinToggle = (idx: number) => {
    if (isPublished) return;
    const item = entries[idx];
    if (!item) return;
    const nextPinned = !item.is_pinned;
    const next = entries.map((e, i) =>
      i === idx
        ? {
            ...e,
            is_pinned: nextPinned,
            source: (nextPinned ? 'pinned' : autoById.has(e.item_id) ? 'auto' : 'manual') as RankingEntry['source'],
          }
        : e,
    );
    markChanged(next);
  };

  const handleMoveToPosition = (idx: number, newPos: number) => {
    if (isPublished) return;
    const clamped = Math.max(1, Math.min(TOP10_MAX, newPos));
    const item = entries[idx];
    if (!item) return;
    const pinnedItem: RankingEntry = {
      ...item,
      position: clamped,
      is_pinned: true,
      source: 'pinned',
    };
    const without = entries.filter((_, i) => i !== idx);
    const merged = normalizeDraftEntries([...without, pinnedItem], excludedIds, TOP10_MAX);
    markChanged(merged);
  };

  const handleRemove = (idx: number) => {
    if (isPublished) return;
    const target = entries[idx];
    if (!target) return;
    const next = entries
      .filter((_, i) => i !== idx)
      .map((e, i) => ({ ...e, position: i + 1 }));
    markChanged(next);
  };

  const handleExclude = (itemId: string) => {
    if (isPublished) return;
    if (excludedIds.includes(itemId)) return;
    const nextExcluded = [...excludedIds, itemId];
    const nextEntries = entries
      .filter((e) => e.item_id !== itemId)
      .map((e, i) => ({ ...e, position: i + 1 }));
    markChanged(nextEntries, nextExcluded);
    toast('Excluded from this week’s ranking. Save draft to persist.', { type: 'info' });
  };

  const handleUnexclude = (itemId: string) => {
    if (isPublished) return;
    const nextExcluded = excludedIds.filter((id) => id !== itemId);
    setExcludedIds(nextExcluded);
    setDirty(true);
  };

  const handleAddItem = (item: AutoRankedItem | ManualCatalogItem) => {
    if (isPublished) return;
    if (entries.some((e) => e.item_id === item.item_id)) {
      toast('Already in this Top 10 list.', { type: 'info' });
      return;
    }
    if (entries.length >= TOP10_MAX) {
      toast('Remove an item first — Top 10 can have at most 10 entries.', { type: 'error' });
      return;
    }
    const nextExcluded = excludedIds.filter((id) => id !== item.item_id);
    const nextEntry: RankingEntry = 'searchText' in item
      ? manualCatalogItemToEntry(item, entries.length + 1)
      : {
          ...autoItemToEntry(item, entries.length + 1),
          source: 'manual',
          is_pinned: false,
        };
    markChanged([...entries, nextEntry], nextExcluded);
    toast(`Added "${nextEntry.item_snapshot.title}" (${entries.length + 1}/${TOP10_MAX}).`, { type: 'success' });
  };

  const handleAutoFill = () => {
    if (isPublished) return;
    const excludedSet = new Set(excludedIds);
    const existing = new Set(entries.map((e) => e.item_id));
    const additions = autoPool
      .filter((a) => !excludedSet.has(a.item_id) && !existing.has(a.item_id))
      .slice(0, Math.max(0, TOP10_MAX - entries.length))
      .map((a) => autoItemToEntry(a, TOP10_MAX));
    if (additions.length === 0) {
      toast('No additional eligible items to auto-fill.', { type: 'info' });
      return;
    }
    markChanged(normalizeDraftEntries([...entries, ...additions], excludedIds, TOP10_MAX));
    toast(`Filled ${additions.length} open slot${additions.length === 1 ? '' : 's'} from automatic rankings.`, { type: 'success' });
  };

  const handleRestoreAuto = () => {
    if (isPublished) return;
    const fresh = autoTop10.map((a, i) => autoItemToEntry(a, i + 1));
    markChanged(fresh, []);
    toast('Restored automatic Top 10 ordering. Save or publish to apply.', { type: 'info' });
  };

  const handleSaveDraft = async () => {
    if (isPublished) {
      toast('Unpublish this week first to make edits.', { type: 'info' });
      return false;
    }
    if (entries.length === 0) {
      toast('Add at least one item before saving a draft.', { type: 'error' });
      return false;
    }
    setSaving(true);
    try {
      const saved = await adminTop10SaveDraft({
        scopeType: scope.scopeType,
        scopeKey: scope.scopeKey,
        weekStart,
        entries,
        excludedIds,
        autoSnapshot: autoPool.slice(0, 25),
        notes: notes.trim() || null,
      });
      setServerRecord(saved);
      setDirty(false);
      setBackendError(null);
      const hist = await adminTop10ListWeeks(scope.scopeType, scope.scopeKey, 20);
      setHistoryRows(hist);
      toast(`Draft saved for ${scope.label} (${formatNairobiWeekLabel(weekStart)}).`, { type: 'success' });
      return true;
    } catch (e: any) {
      toast(e?.message || 'Failed to save draft.', { type: 'error' });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    if (isPublished) return;
    setPublishing(true);
    try {
      if (dirty || !serverRecord) {
        const ok = await handleSaveDraft();
        if (!ok) return;
      }
      const pub = await adminTop10PublishWeek(scope.scopeType, scope.scopeKey, weekStart);
      setServerRecord(pub);
      setDirty(false);
      emitTop10Updated();
      const hist = await adminTop10ListWeeks(scope.scopeType, scope.scopeKey, 20);
      setHistoryRows(hist);
      toast(`Published ${scope.label} Top 10 for ${formatNairobiWeekLabel(weekStart)}.`, { type: 'success' });
    } catch (e: any) {
      toast(e?.message || 'Failed to publish ranking.', { type: 'error' });
    } finally {
      setPublishing(false);
    }
  };

  const handleUnpublish = async () => {
    setPublishing(true);
    try {
      const rec = await adminTop10UnpublishWeek(scope.scopeType, scope.scopeKey, weekStart);
      setServerRecord(rec);
      setDirty(false);
      emitTop10Updated();
      const hist = await adminTop10ListWeeks(scope.scopeType, scope.scopeKey, 20);
      setHistoryRows(hist);
      toast('Unpublished to draft. You can now edit and republish.', { type: 'info' });
    } catch (e: any) {
      toast(e?.message || 'Failed to unpublish ranking.', { type: 'error' });
    } finally {
      setPublishing(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (isPublished) return;
    setSaving(true);
    try {
      await adminTop10DeleteDraft(scope.scopeType, scope.scopeKey, weekStart);
      setServerRecord(null);
      setExcludedIds([]);
      setNotes('');
      setDirty(false);
      const hist = await adminTop10ListWeeks(scope.scopeType, scope.scopeKey, 20);
      setHistoryRows(hist);
      toast('Draft cleared. Showing automatic ranking.', { type: 'info' });
    } catch (e: any) {
      toast(e?.message || 'Failed to delete draft.', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  // Complete manual selection catalogue built independently from full source arrays (no ranking cap).
  const manualCatalog = useMemo(
    () =>
      buildManualSelectionCatalog({
        scopeType: scope.scopeType,
        scopeKey: scope.scopeKey,
        spots,
        events,
        movies,
        autoItems: autoPool,
      }),
    [scope.scopeType, scope.scopeKey, spots, events, movies, autoPool],
  );

  const selectedEntryIds = useMemo(() => entries.map((e) => e.item_id), [entries]);

  const manualCatalogView = useMemo(
    () =>
      filterManualCatalog({
        catalog: manualCatalog,
        query: addSearch,
        selectedIds: selectedEntryIds,
        page: addPage,
        pageSize: ADD_PAGE_SIZE,
      }),
    [manualCatalog, addSearch, selectedEntryIds, addPage],
  );

  // Reset pagination whenever search query, scope, or modal open state changes.
  useEffect(() => {
    setAddPage(1);
  }, [addSearch, scope.scopeType, scope.scopeKey, addModalOpen]);

  // Keep current page valid when items are added and total pages shrink.
  useEffect(() => {
    if (addPage > manualCatalogView.totalPages) {
      setAddPage(manualCatalogView.totalPages);
    }
  }, [addPage, manualCatalogView.totalPages]);

  const overrideCounts = useMemo(() => {
    let pinned = 0;
    let manual = 0;
    let auto = 0;
    for (const e of entries) {
      if (e.is_pinned || e.source === 'pinned') pinned++;
      else if (e.source === 'manual') manual++;
      else auto++;
    }
    return { pinned, manual, auto };
  }, [entries]);

  const weeklySignalSummary = useMemo(() => {
    if (!signals) return null;
    if (scope.scopeType === 'events') {
      const weekEventEntries = Object.values(signals.event_going_week || {});
      const weekRsvpEvents = weekEventEntries.filter((n) => Number(n) > 0).length;
      const weekRsvpTotal = weekEventEntries.reduce((sum, n) => sum + Math.max(0, Number(n) || 0), 0);
      const forWeekEntries = Object.values(signals.event_going_for_week_events || {});
      const forWeekEvents = forWeekEntries.filter((n) => Number(n) > 0).length;
      const forWeekTotal = signals.event_going_for_week_total ?? forWeekEntries.reduce((sum, n) => sum + Math.max(0, Number(n) || 0), 0);
      const coverage = signals.event_going_join_coverage;
      return {
        type: 'events' as const,
        weekRsvpEvents,
        weekRsvpTotal,
        forWeekEvents,
        forWeekTotal,
        coverage,
        coverageLabel: formatJoinCoverageLabel(coverage),
      };
    }
    if (scope.scopeType === 'spots') {
      const viewsCount = Object.values(signals.spot_views || {}).filter((n) => Number(n) > 0).length;
      const visitsCount = Object.values(signals.spot_visits || {}).filter((n) => Number(n) > 0).length;
      const reviewsWeekCount = Object.values(signals.spot_reviews_week || {}).reduce(
        (sum, r) => sum + Math.max(0, Number(r?.count) || 0),
        0,
      );
      const reviewsWeekSpots = Object.values(signals.spot_reviews_week || {}).filter((r) => Number(r?.count) > 0).length;
      return {
        type: 'spots' as const,
        viewsCount,
        visitsCount,
        reviewsWeekCount,
        reviewsWeekSpots,
      };
    }
    const showtimeMovies = Object.values(signals.movie_showtimes || {}).filter((n) => Number(n) > 0).length;
    const totalShowtimes = Object.values(signals.movie_showtimes || {}).reduce((sum, n) => sum + Math.max(0, Number(n) || 0), 0);
    return {
      type: 'movies' as const,
      showtimeMovies,
      totalShowtimes,
    };
  }, [signals, scope.scopeType]);

  // Close add modal automatically if switching to a published/locked week
  useEffect(() => {
    if (isPublished && addModalOpen) setAddModalOpen(false);
  }, [isPublished, addModalOpen]);

  return (
    <div className="p-3 sm:p-4 space-y-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D0D0F] p-3.5 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#FD550A] to-[#E0533C] text-white flex items-center justify-center shrink-0 shadow-xs">
            <Trophy className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-black text-slate-900 dark:text-white">Top 10 This Week</h2>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                  isPublished
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                    : status === 'draft'
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                      : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                }`}
              >
                {isPublished ? 'Published · Live' : status === 'draft' ? 'Draft' : 'Auto Only'}
              </span>
              {dirty && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FD550A]/10 text-[#FD550A] border border-[#FD550A]/30">
                  Unsaved changes
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Hybrid editorial + genuine automatic scoring · Africa/Nairobi (Mon–Sun)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => {
              if (scope.scopeType === 'events') void onRefreshEvents?.(true);
              void loadScopeWeek(scope.scopeType, scope.scopeKey, weekStart);
            }}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[#FD550A] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[#FD550A] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-[#FD550A]" />
            <span>Preview</span>
          </button>
          {isPublished ? (
            <button
              type="button"
              onClick={() => void handleUnpublish()}
              disabled={publishing || Boolean(backendError)}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{publishing ? 'Unpublishing…' : 'Unpublish to edit'}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleSaveDraft()}
                disabled={saving || publishing || entries.length === 0 || Boolean(backendError)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-900 disabled:opacity-50 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving…' : 'Save Draft'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePublish()}
                disabled={publishing || saving || entries.length === 0 || Boolean(backendError)}
                className="px-3.5 py-1.5 rounded-xl bg-[#FD550A] hover:bg-[#e14b06] disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{publishing ? 'Publishing…' : 'Publish'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Backend Migration Notice */}
      {backendError && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <p>{backendError}</p>
        </div>
      )}

      {/* Selectors: Category + Week */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-1.5">
          <label className="text-[10px] font-black uppercase tracking-wider text-slate-500">Ranking Category</label>
          <select
            value={scopeIdx}
            onChange={(e) => {
              setScopeIdx(Number(e.target.value));
              setDirty(false);
            }}
            className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#FD550A]"
          >
            <optgroup label="Core Rankings">
              {RANKING_SCOPES.map((sc, i) =>
                sc.group === 'Core' ? (
                  <option key={`${sc.scopeType}:${sc.scopeKey}`} value={i}>
                    {sc.label}
                  </option>
                ) : null,
              )}
            </optgroup>
            <optgroup label="Spot Categories (Separate Top 10 Each)">
              {RANKING_SCOPES.map((sc, i) =>
                sc.group === 'Spot Categories' ? (
                  <option key={`${sc.scopeType}:${sc.scopeKey}`} value={i}>
                    Spots · {sc.label}
                  </option>
                ) : null,
              )}
            </optgroup>
          </select>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">{scope.description}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-1.5">
          <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1">
            <Calendar className="w-3 h-3" />
            <span>Week (Africa/Nairobi · Mon–Sun)</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setWeekStart(shiftNairobiWeek(weekStart, -1)); setDirty(false); }}
              className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs font-bold hover:border-[#FD550A] cursor-pointer"
              aria-label="Previous week"
            >
              Prev
            </button>
            <select
              value={weekStart}
              onChange={(e) => { setWeekStart(e.target.value); setDirty(false); }}
              className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm font-bold outline-none focus:ring-2 focus:ring-[#FD550A]"
            >
              {weekOptions.map((wk) => (
                <option key={wk} value={wk}>
                  {formatNairobiWeekLabel(wk)} {wk === currentWeek ? '(Current)' : wk > currentWeek ? '(Upcoming)' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => { setWeekStart(shiftNairobiWeek(weekStart, 1)); setDirty(false); }}
              className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs font-bold hover:border-[#FD550A] cursor-pointer"
              aria-label="Next week"
            >
              Next
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {isCurrentWeek
              ? 'Active Nairobi week — published edits appear immediately to users.'
              : isPastWeek
                ? 'Historical week — archived record preserved for reporting.'
                : 'Upcoming week — prepare and publish ahead of Monday 00:00 EAT.'}
          </p>
        </div>
      </div>

      {/* Published & Locked Banner */}
      {isPublished && (
        <div className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Lock className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                Published &amp; Locked
              </p>
              <p className="text-[11px] text-emerald-800 dark:text-emerald-300/90">
                Published rankings cannot be edited directly. Unpublish to move this week back to draft, edit, and republish.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleUnpublish()}
            disabled={publishing || Boolean(backendError)}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-black flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>{publishing ? 'Unpublishing…' : 'Unpublish to edit'}</span>
          </button>
        </div>
      )}

      {/* Weekly Signals Summary */}
      {!loading && weeklySignalSummary && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D0D0F] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
              Weekly Signals · {formatNairobiWeekLabel(weekStart)}
            </span>
            {weeklySignalSummary.type === 'events' && weeklySignalSummary.coverage?.isPartial && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                <AlertCircle className="w-3 h-3 shrink-0" />
                Partial RSVP match
              </span>
            )}
          </div>
          {weeklySignalSummary.type === 'events' && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                  {weeklySignalSummary.weekRsvpTotal} weekly RSVP{weeklySignalSummary.weekRsvpTotal === 1 ? '' : 's'} ({weeklySignalSummary.weekRsvpEvents} event{weeklySignalSummary.weekRsvpEvents === 1 ? '' : 's'})
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                  {weeklySignalSummary.forWeekTotal} for target-week events ({weeklySignalSummary.forWeekEvents} matched)
                </span>
              </div>
              {weeklySignalSummary.coverageLabel && (
                <p
                  className={`text-[11px] ${
                    weeklySignalSummary.coverage?.isPartial
                      ? 'text-amber-700 dark:text-amber-300 font-semibold'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {weeklySignalSummary.coverageLabel}
                  {weeklySignalSummary.coverage?.isPartial
                    ? ' — unmapped RSVPs are not assumed to belong to external events.'
                    : ''}
                </p>
              )}
            </div>
          )}
          {weeklySignalSummary.type === 'spots' && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                {weeklySignalSummary.viewsCount} spots w/ views
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                {weeklySignalSummary.visitsCount} spots w/ visits this wk
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                {weeklySignalSummary.reviewsWeekCount} weekly review{weeklySignalSummary.reviewsWeekCount === 1 ? '' : 's'} ({weeklySignalSummary.reviewsWeekSpots} spots)
              </span>
            </div>
          )}
          {weeklySignalSummary.type === 'movies' && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-300 tabular-nums">
                {weeklySignalSummary.totalShowtimes} weekly showtime{weeklySignalSummary.totalShowtimes === 1 ? '' : 's'} ({weeklySignalSummary.showtimeMovies} titles)
              </span>
            </div>
          )}
        </div>
      )}

      {/* Mode Switch + Actions Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl overflow-x-auto max-w-full">
          {([
            ['editor', `Working Top 10 (${entries.length})`, Trophy],
            ['auto', `Auto Baseline (${autoPool.length})`, Sparkles],
            ['history', `History (${historyRows.length})`, History],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setViewMode(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition ${
                viewMode === id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {viewMode === 'editor' && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              disabled={isPublished || entries.length >= TOP10_MAX}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 disabled:opacity-40 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Item</span>
            </button>
            {entries.length < TOP10_MAX && (
              <button
                type="button"
                onClick={handleAutoFill}
                disabled={isPublished}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 disabled:opacity-40 text-xs font-bold flex items-center gap-1 hover:border-[#FD550A] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#FD550A]" />
                <span>Auto-Fill</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRestoreAuto}
              disabled={isPublished}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 disabled:opacity-40 text-xs font-bold flex items-center gap-1 hover:border-purple-500 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restore Auto</span>
            </button>
            {status === 'draft' && serverRecord && !backendError && (
              <button
                type="button"
                onClick={() => void handleDeleteDraft()}
                disabled={saving}
                className="px-2.5 py-1.5 rounded-xl border border-red-200 dark:border-red-900 text-red-600 disabled:opacity-40 text-xs font-bold flex items-center gap-1 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Draft</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Override Summary Chips */}
      {viewMode === 'editor' && (
        <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold">
          <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
            {overrideCounts.auto} auto
          </span>
          <span className="px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300">
            {overrideCounts.manual} manual
          </span>
          <span className="px-2.5 py-1 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300">
            {overrideCounts.pinned} pinned
          </span>
          {excludedIds.length > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300">
              {excludedIds.length} excluded
            </span>
          )}
        </div>
      )}

      {/* EDITOR VIEW */}
      {viewMode === 'editor' && (
        <div className="space-y-2.5">
          {loading ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-3">
              <div className="flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#FD550A]" />
                <span>Loading weekly rankings &amp; signals…</span>
              </div>
              <div className="space-y-2">
                {[0, 1, 2].map((k) => (
                  <div key={k} className="h-14 rounded-xl bg-slate-100 dark:bg-slate-900 animate-pulse" />
                ))}
              </div>
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
              <Trophy className="w-8 h-8 mx-auto text-slate-400" />
              <p className="text-sm font-bold">No eligible items for this ranking yet.</p>
              <p className="text-xs text-slate-500">Try adding items manually or switching categories/weeks.</p>
            </div>
          ) : (
            entries.map((entry, idx) => {
              const badge = SOURCE_BADGE[entry.is_pinned ? 'pinned' : entry.source];
              const autoMatch = autoById.get(entry.item_id);
              const score = entry.auto_score ?? autoMatch?.auto_score ?? null;
              const autoRank = entry.auto_rank ?? autoMatch?.auto_rank ?? null;
              const reason = entry.reason || autoMatch?.reason || '';

              return (
                <div
                  key={`${entry.item_id}-${idx}`}
                  className={`rounded-2xl border p-3 flex flex-col sm:flex-row sm:items-center gap-3 bg-white dark:bg-slate-950 transition ${
                    entry.is_pinned
                      ? 'border-purple-300 dark:border-purple-800/80'
                      : entry.source === 'manual'
                        ? 'border-amber-200 dark:border-amber-900/60'
                        : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {/* Rank Number */}
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center text-sm font-black tabular-nums shrink-0 ${
                        idx < 3 ? 'bg-[#FD550A] text-white' : 'bg-slate-900 text-white dark:bg-slate-800'
                      }`}
                    >
                      #{idx + 1}
                    </div>

                    {/* Thumbnail */}
                    <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0">
                      {entry.item_snapshot.image ? (
                        <img
                          src={entry.item_snapshot.image}
                          alt={entry.item_snapshot.title}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-400">
                          <Trophy className="w-4 h-4" />
                        </div>
                      )}
                    </div>

                    {/* Info */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-sm font-black text-slate-900 dark:text-white truncate">
                          {entry.item_snapshot.title}
                        </p>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {entry.item_snapshot.category}
                        {entry.item_snapshot.subtitle ? ` · ${entry.item_snapshot.subtitle}` : ''}
                      </p>
                      <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[10px] font-semibold">
                        {score != null && (
                          <span className="text-emerald-700 dark:text-emerald-400 tabular-nums">
                            Score {score}
                            {autoRank != null ? ` (Auto #${autoRank})` : ''}
                          </span>
                        )}
                        {reason && (
                          <span className="text-slate-500 dark:text-slate-400 truncate">{reason}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap justify-end shrink-0">
                    <select
                      aria-label={`Pin ${entry.item_snapshot.title} to position`}
                      value={idx + 1}
                      disabled={isPublished}
                      onChange={(e) => handleMoveToPosition(idx, Number(e.target.value))}
                      className="h-8 px-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 disabled:opacity-40 text-[11px] font-bold cursor-pointer disabled:cursor-not-allowed"
                    >
                      {Array.from({ length: TOP10_MAX }, (_, n) => (
                        <option key={n + 1} value={n + 1}>
                          #{n + 1}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handlePinToggle(idx)}
                      disabled={isPublished}
                      title={isPublished ? 'Unpublish to edit' : entry.is_pinned ? 'Unpin' : 'Pin to this rank'}
                      className={`w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition ${
                        entry.is_pinned
                          ? 'bg-purple-600 border-purple-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-purple-500'
                      }`}
                    >
                      {entry.is_pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(idx, -1)}
                      disabled={isPublished || idx === 0}
                      title={isPublished ? 'Unpublish to edit' : 'Move up'}
                      className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed hover:border-[#FD550A] cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(idx, 1)}
                      disabled={isPublished || idx === entries.length - 1}
                      title={isPublished ? 'Unpublish to edit' : 'Move down'}
                      className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed hover:border-[#FD550A] cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExclude(entry.item_id)}
                      disabled={isPublished}
                      title={isPublished ? 'Unpublish to edit' : 'Exclude from this week'}
                      className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemove(idx)}
                      disabled={isPublished}
                      title={isPublished ? 'Unpublish to edit' : 'Remove from list'}
                      className="w-8 h-8 rounded-lg border border-red-200 dark:border-red-900 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {/* Excluded items list */}
          {excludedIds.length > 0 && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-2">
              <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Excluded From {formatNairobiWeekLabel(weekStart)}
              </p>
              <div className="flex flex-wrap gap-2">
                {excludedIds.map((id) => {
                  const title = autoById.get(id)?.item_snapshot.title || id;
                  return (
                    <span
                      key={id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-semibold"
                    >
                      <span className="truncate max-w-[160px]">{title}</span>
                      <button
                        type="button"
                        onClick={() => handleUnexclude(id)}
                        disabled={isPublished}
                        className="text-[#FD550A] hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed text-[10px] font-black cursor-pointer"
                      >
                        Restore
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Editorial notes */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-500">
              Admin Notes (Internal only)
            </label>
            <textarea
              value={notes}
              onChange={(e) => { if (isPublished) return; setNotes(e.target.value); setDirty(true); }}
              disabled={isPublished}
              readOnly={isPublished}
              rows={2}
              placeholder={isPublished ? 'Unpublish to edit admin notes...' : 'Optional note on why items were pinned or excluded this week...'}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 disabled:opacity-60 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-[#FD550A]"
            />
          </div>
        </div>
      )}

      {/* AUTO BASELINE VIEW */}
      {viewMode === 'auto' && (
        <div className="space-y-2">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Underlying automatic ranking calculated from genuine live signals for{' '}
            <strong className="text-slate-800 dark:text-slate-200">{formatNairobiWeekLabel(weekStart)}</strong>.
            Manual changes never overwrite this baseline.
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-[#FD550A]" />
              <span>Loading automatic baseline…</span>
            </div>
          ) : autoPool.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
              No eligible items scored for {scope.label} yet.
            </div>
          ) : autoPool.slice(0, 20).map((item) => {
            const inEditor = entries.some((e) => e.item_id === item.item_id);
            const isExcluded = excludedIds.includes(item.item_id);
            return (
              <div
                key={item.item_id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-2.5 flex items-center gap-3"
              >
                <span className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-black flex items-center justify-center tabular-nums shrink-0">
                  #{item.auto_rank}
                </span>
                <div className="w-10 h-10 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0">
                  {item.item_snapshot.image && (
                    <img src={item.item_snapshot.image} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-black truncate">{item.item_snapshot.title}</p>
                  <p className="text-[11px] text-slate-500 truncate">
                    Score <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums">{item.auto_score}</strong> · {item.reason}
                  </p>
                </div>
                {inEditor ? (
                  <span className="text-[10px] font-bold px-2 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 shrink-0">
                    In Top 10
                  </span>
                ) : isExcluded ? (
                  <button
                    type="button"
                    onClick={() => handleUnexclude(item.item_id)}
                    disabled={isPublished}
                    className="text-[10px] font-bold px-2 py-1 rounded-full border border-amber-300 text-amber-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    Excluded · Undo
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleAddItem(item)}
                    disabled={isPublished || entries.length >= TOP10_MAX}
                    className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    Add
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* HISTORY VIEW */}
      {viewMode === 'history' && (
        <div className="space-y-2">
          {loading ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-[#FD550A]" />
              <span>Loading ranking history…</span>
            </div>
          ) : historyRows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
              No saved or published weekly rankings recorded yet for {scope.label}.
            </div>
          ) : (
            historyRows.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={() => {
                  setWeekStart(row.week_start);
                  setViewMode('editor');
                  setDirty(false);
                }}
                className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:border-[#FD550A] p-3 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div>
                  <p className="text-xs font-black">{formatNairobiWeekLabel(row.week_start)}</p>
                  <p className="text-[11px] text-slate-500">
                    {row.entry_count} items · {row.excluded_count} excluded
                    {row.published_at ? ` · Published ${new Date(row.published_at).toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi' })}` : ''}
                  </p>
                </div>
                <span
                  className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                    row.status === 'published'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                  }`}
                >
                  {row.status}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {/* ADD ITEM MODAL — complete catalogue, multi-field search, pagination, mobile-safe */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setAddModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`Add Item to ${scope.label} Top 10`}
        >
          <div
            className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-xl h-[90dvh] sm:h-auto sm:max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-black truncate">Add Item to {scope.label} Top 10</h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {manualCatalogView.totalAvailable} available · {manualCatalogView.totalCatalog} total in catalogue · {entries.length}/{TOP10_MAX} selected
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                aria-label="Close add item modal"
                className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Already Selected Strip (always visible without adding another item) */}
            {entries.length > 0 && (
              <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 shrink-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    Already Selected ({entries.length}/{TOP10_MAX})
                  </span>
                  {entries.length >= TOP10_MAX && (
                    <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                      Top 10 full — remove an item to add more
                    </span>
                  )}
                </div>
                <div className="flex gap-1.5 overflow-x-auto hide-scrollbar pb-0.5">
                  {entries.map((entry, idx) => (
                    <span
                      key={entry.item_id}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
                    >
                      <span className="text-[#FD550A] tabular-nums">#{idx + 1}</span>
                      <span className="max-w-[140px] truncate">{entry.item_snapshot.title}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Search Input (16px font on mobile prevents iOS Safari auto-zoom) */}
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={addSearch}
                  onChange={(e) => setAddSearch(e.target.value)}
                  placeholder={`Search ${scope.label.toLowerCase()} by name, category, or location…`}
                  className="w-full pl-9 pr-9 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-base sm:text-xs font-semibold outline-none focus:ring-2 focus:ring-[#FD550A]"
                />
                {addSearch && (
                  <button
                    type="button"
                    onClick={() => setAddSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Available Choices List */}
            <div className="p-3 overflow-y-auto overscroll-contain space-y-2 flex-1 min-h-0">
              {manualCatalogView.pageItems.length === 0 ? (
                <div className="text-center py-8 space-y-1.5">
                  <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                    {manualCatalogView.totalAvailable === 0
                      ? 'All catalogue items are already selected.'
                      : 'No matching items found.'}
                  </p>
                  {addSearch && (
                    <button
                      type="button"
                      onClick={() => setAddSearch('')}
                      className="text-xs font-bold text-[#FD550A] hover:underline cursor-pointer"
                    >
                      Clear search
                    </button>
                  )}
                </div>
              ) : (
                manualCatalogView.pageItems.map((item) => {
                  const full = entries.length >= TOP10_MAX;
                  const isExcluded = excludedIds.includes(item.item_id);
                  return (
                    <button
                      key={item.item_id}
                      type="button"
                      disabled={full}
                      onClick={() => handleAddItem(item)}
                      className="w-full min-h-[56px] text-left rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[#FD550A] active:bg-slate-50 dark:active:bg-slate-900 disabled:opacity-50 disabled:cursor-not-allowed p-2.5 flex items-center gap-3 cursor-pointer transition"
                    >
                      <div className="w-11 h-11 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 flex items-center justify-center">
                        {item.image ? (
                          <img src={item.image} alt="" className="w-full h-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
                        ) : (
                          <Trophy className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-xs font-black text-slate-900 dark:text-white truncate">{item.title}</p>
                          {item.badge && (
                            <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {item.badge}
                            </span>
                          )}
                          {isExcluded && (
                            <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                              Excluded
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {item.category}
                          {item.subtitle ? ` · ${item.subtitle}` : ''}
                        </p>
                        <p className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                          {item.auto_rank != null
                            ? `Auto #${item.auto_rank} · Score ${item.auto_score ?? 0} · ${item.reason}`
                            : item.reason}
                        </p>
                      </div>
                      <span className="min-w-[36px] min-h-[36px] rounded-lg bg-[#FD550A]/10 text-[#FD550A] flex items-center justify-center shrink-0">
                        <Plus className="w-4 h-4" />
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Pagination Footer (safe-area aware for iOS Safari home indicator) */}
            <div className="px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex items-center justify-between gap-2 shrink-0">
              <div className="text-[11px] font-semibold text-slate-500 tabular-nums truncate">
                {manualCatalogView.totalMatching === 0
                  ? '0 results'
                  : `Showing ${(manualCatalogView.page - 1) * manualCatalogView.pageSize + 1}–${Math.min(
                      manualCatalogView.page * manualCatalogView.pageSize,
                      manualCatalogView.totalMatching,
                    )} of ${manualCatalogView.totalMatching}`}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {manualCatalogView.totalPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={manualCatalogView.page <= 1}
                      onClick={() => setAddPage((p) => Math.max(1, p - 1))}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-bold disabled:opacity-35 cursor-pointer"
                    >
                      Prev
                    </button>
                    <span className="text-[11px] font-bold tabular-nums px-1">
                      {manualCatalogView.page}/{manualCatalogView.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={!manualCatalogView.hasMore}
                      onClick={() => setAddPage((p) => Math.min(manualCatalogView.totalPages, p + 1))}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-bold disabled:opacity-35 cursor-pointer"
                    >
                      Next
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="min-h-[36px] px-3 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-black cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PREVIEW MODAL */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md max-h-[85vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-3.5 bg-gradient-to-r from-[#E05328] via-[#E0533C] to-[#EE8A47] text-white flex items-center justify-between gap-2">
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-white/85">
                  Live Preview · {isPublished ? 'Published' : 'Draft'}
                </p>
                <h3 className="text-sm font-black">RADAA Top 10 · {scope.label}</h3>
                <p className="text-[11px] text-white/90">{formatNairobiWeekLabel(weekStart)}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="p-1.5 rounded-lg bg-black/20 hover:bg-black/30 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 overflow-y-auto space-y-2 flex-1">
              {entries.map((e, i) => (
                <div
                  key={e.item_id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-2.5 flex items-center gap-3"
                >
                  <span className={`w-7 h-7 rounded-lg text-xs font-black flex items-center justify-center shrink-0 ${i < 3 ? 'bg-[#E0533C] text-white' : 'bg-slate-900 text-white'}`}>
                    #{i + 1}
                  </span>
                  <div className="w-10 h-10 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0">
                    {e.item_snapshot.image && (
                      <img src={e.item_snapshot.image} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-black truncate">{e.item_snapshot.title}</p>
                    <p className="text-[10px] text-slate-500 truncate">{e.item_snapshot.subtitle}</p>
                  </div>
                </div>
              ))}
              {entries.length === 0 && (
                <p className="text-xs text-slate-500 text-center py-8">No items to preview.</p>
              )}
            </div>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 text-center">
              Week end: {nairobiWeekEnd(weekStart)} · If unpublished, users automatically see live algorithmic rankings.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
