import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Eye,
  Flame,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  YNM_DAYS,
  addDaysIso,
  adminYnmCategories,
  adminYnmCopyWeek,
  adminYnmDeleteCollection,
  adminYnmGetWeek,
  adminYnmOverview,
  adminYnmPreview,
  adminYnmPublishWeek,
  adminYnmReorderDay,
  adminYnmSearchSpots,
  adminYnmUnpublishWeek,
  adminYnmUpsertCollection,
  fmtIsoDate,
  isoDow,
  type YnmAdminCollection,
  type YnmCategoryOption,
  type YnmOverviewResponse,
  type YnmResponse,
  type YnmSpotSearchResult,
  type YnmWeekData,
} from '../lib/yourNextMove.ts';
import {
  adminRerunTrending,
  adminTrendingRuns,
  type AdminTrendingRun,
} from '../lib/trendingRpc.ts';
import type { ToastOptions } from './Toast.tsx';

interface AdminYourNextMovePanelProps {
  showToast?: (message: string, options?: ToastOptions) => void;
}

interface ManualSpotItem {
  id: string;
  name: string;
  category: string;
  thumbnail: string;
  active?: boolean;
}

interface EditorTarget {
  dow: number;
  pos: number;
  col: YnmAdminCollection | null;
}

type ConfirmAction =
  | { kind: 'publish'; week: string }
  | { kind: 'unpublish'; week: string }
  | { kind: 'copy'; fromWeek: string; toWeek: string }
  | { kind: 'delete'; col: YnmAdminCollection }
  | null;

export const AdminYourNextMovePanel: React.FC<AdminYourNextMovePanelProps> = ({ showToast }) => {
  const toast = useCallback(
    (msg: string, opts?: ToastOptions) => {
      showToast?.(msg, opts);
    },
    [showToast]
  );

  const [overview, setOverview] = useState<YnmOverviewResponse | null>(null);
  const [cats, setCats] = useState<YnmCategoryOption[]>([]);
  const [week, setWeek] = useState<string>('');
  const [weekData, setWeekData] = useState<YnmWeekData | null>(null);
  const [day, setDay] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Confirm dialog state (avoids window.confirm inside iframe)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [copySelectValue, setCopySelectValue] = useState<string>('');

  // Editor modal state
  const [editorTarget, setEditorTarget] = useState<EditorTarget | null>(null);
  const [edTitle, setEdTitle] = useState('');
  const [edDesc, setEdDesc] = useState('');
  const [edCover, setEdCover] = useState('');
  const [edCats, setEdCats] = useState<Set<string>>(new Set());
  const [edSpots, setEdSpots] = useState<ManualSpotItem[]>([]);
  const [edActive, setEdActive] = useState(true);
  const [edAutoFill, setEdAutoFill] = useState(true);
  const [edMaxSpots, setEdMaxSpots] = useState<number>(12);
  const [edSearch, setEdSearch] = useState('');
  const [edSearchResults, setEdSearchResults] = useState<YnmSpotSearchResult[] | null>(null);
  const [edSearching, setEdSearching] = useState(false);
  const [edSaving, setEdSaving] = useState(false);
  const searchTimerRef = useRef<number | null>(null);

  // Preview modal state
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDate, setPreviewDate] = useState('');
  const [previewData, setPreviewData] = useState<YnmResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Trending runs drawer modal state
  const [trendingModalOpen, setTrendingModalOpen] = useState(false);
  const [trendingRuns, setTrendingRuns] = useState<AdminTrendingRun[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [rerunDay, setRerunDay] = useState('');
  const [rerunning, setRerunning] = useState(false);

  const loadWeek = useCallback(async (targetWeek: string) => {
    const [wData, ov] = await Promise.all([
      adminYnmGetWeek(targetWeek),
      adminYnmOverview(),
    ]);
    setWeek(targetWeek);
    setWeekData(wData);
    setOverview(ov);
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [ov, categories] = await Promise.all([
        adminYnmOverview(),
        adminYnmCategories(),
      ]);
      const initialWeek = week || ov.current_week_start;
      const initialDay = day || isoDow(ov.today);
      const wData = await adminYnmGetWeek(initialWeek);
      setOverview(ov);
      setCats(categories || []);
      setWeek(initialWeek);
      setDay(week ? initialDay : isoDow(ov.today));
      setWeekData(wData);
    } catch (e: any) {
      const msg = String(e?.message || 'Unable to load Your Next Move CMS.');
      setErrorMsg(msg);
      toast(msg, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [day, toast, week]);

  useEffect(() => {
    void bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchWeek = useCallback(
    async (targetWeek: string) => {
      if (!targetWeek) return;
      setBusy(true);
      try {
        await loadWeek(targetWeek);
      } catch (e: any) {
        toast(e?.message || 'Failed to load week.', { type: 'error' });
      } finally {
        setBusy(false);
      }
    },
    [loadWeek, toast]
  );

  // Editor opener
  const openEditor = (dow: number, pos: number, col: YnmAdminCollection | null) => {
    setEditorTarget({ dow, pos, col });
    setEdTitle(col ? col.title : '');
    setEdDesc(col?.description || '');
    setEdCover(col?.cover_image || '');
    setEdCats(new Set(col ? col.categories : []));
    setEdSpots(
      col
        ? col.manual_spots.map((s) => ({
            id: s.id,
            name: s.name,
            category: s.category,
            thumbnail: s.thumbnail,
            active: s.active,
          }))
        : []
    );
    setEdActive(col ? col.is_active : true);
    setEdAutoFill(col ? col.auto_fill : true);
    setEdMaxSpots(col ? col.max_spots : 12);
    setEdSearch('');
    setEdSearchResults(null);
  };

  // Debounced spot search inside editor
  useEffect(() => {
    if (!editorTarget) return;
    if (searchTimerRef.current) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    const q = edSearch.trim();
    if (q.length < 2) {
      setEdSearchResults(null);
      setEdSearching(false);
      return;
    }
    setEdSearching(true);
    searchTimerRef.current = window.setTimeout(async () => {
      try {
        const rows = await adminYnmSearchSpots({ p_q: q, p_category: null, p_limit: 20 });
        setEdSearchResults(rows || []);
      } catch (e: any) {
        toast(e?.message || 'Spot search failed.', { type: 'error' });
      } finally {
        setEdSearching(false);
      }
    }, 250);

    return () => {
      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current);
      }
    };
  }, [edSearch, editorTarget, toast]);

  const handleSaveEditor = async () => {
    if (!editorTarget || !week) return;
    if (!edTitle.trim()) {
      toast('Title is required.', { type: 'error' });
      return;
    }
    setEdSaving(true);
    try {
      await adminYnmUpsertCollection({
        p_id: editorTarget.col ? editorTarget.col.id : null,
        p_week: week,
        p_dow: editorTarget.dow,
        p_position: editorTarget.pos,
        p_title: edTitle.trim(),
        p_description: edDesc.trim(),
        p_categories: Array.from(edCats),
        p_cover_image: edCover.trim() ? edCover.trim() : null,
        p_is_active: edActive,
        p_auto_fill: edAutoFill,
        p_max_spots: Math.max(1, Math.min(24, Number(edMaxSpots) || 12)),
        p_spot_ids: edSpots.map((s) => s.id),
      });
      setEditorTarget(null);
      toast('Saved', { type: 'success' });
      await loadWeek(week);
    } catch (e: any) {
      toast(e?.message || 'Failed to save collection.', { type: 'error' });
    } finally {
      setEdSaving(false);
    }
  };

  const handleReorder = async (dow: number, dayCollections: YnmAdminCollection[], idx: number, delta: number) => {
    const ordered = dayCollections.slice().sort((a, b) => a.position - b.position).map((c) => c.id);
    const j = idx + delta;
    if (j < 0 || j >= ordered.length) return;
    [ordered[idx], ordered[j]] = [ordered[j], ordered[idx]];
    setBusy(true);
    try {
      await adminYnmReorderDay({ p_week: week, p_dow: dow, p_ids: ordered });
      await loadWeek(week);
    } catch (e: any) {
      toast(e?.message || 'Reorder failed.', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const runConfirmedAction = async () => {
    if (!confirmAction) return;
    setBusy(true);
    try {
      if (confirmAction.kind === 'publish') {
        const res = await adminYnmPublishWeek(confirmAction.week);
        toast(
          res?.warnings?.length
            ? `Published with ${res.warnings.length} warning(s)`
            : 'Published week live!',
          { type: 'success' }
        );
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'unpublish') {
        await adminYnmUnpublishWeek(confirmAction.week);
        toast('Unpublished week.', { type: 'info' });
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'copy') {
        const hasContent = Boolean(weekData?.days.some((x) => x.collections.length > 0));
        await adminYnmCopyWeek({
          p_from: confirmAction.fromWeek,
          p_to: confirmAction.toWeek,
          p_overwrite: hasContent,
        });
        toast('Copied as draft', { type: 'success' });
        await loadWeek(confirmAction.toWeek);
      } else if (confirmAction.kind === 'delete') {
        await adminYnmDeleteCollection(confirmAction.col.id);
        toast('Collection deleted.', { type: 'info' });
        await loadWeek(week);
      }
      setConfirmAction(null);
    } catch (e: any) {
      toast(e?.message || 'Action failed.', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = useCallback(async (targetDate: string) => {
    if (!targetDate) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await adminYnmPreview(targetDate);
      setPreviewData(res);
    } catch (e: any) {
      setPreviewError(e?.message || 'Failed to load preview.');
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const openPreview = () => {
    const initialDate = overview?.today || week;
    setPreviewDate(initialDate);
    setPreviewOpen(true);
    void loadPreview(initialDate);
  };

  const loadTrendingRuns = useCallback(async () => {
    setTrendingLoading(true);
    try {
      const rows = await adminTrendingRuns(14);
      setTrendingRuns(rows);
    } catch (e: any) {
      toast(e?.message || 'Failed to load trending runs.', { type: 'error' });
    } finally {
      setTrendingLoading(false);
    }
  }, [toast]);

  const handleOpenTrendingModal = () => {
    const yesterday = overview?.today ? addDaysIso(overview.today, -1) : '';
    setRerunDay(yesterday);
    setTrendingModalOpen(true);
    void loadTrendingRuns();
  };

  const handleRerunTrending = async () => {
    if (!rerunDay) {
      toast('Select a date to recompute.', { type: 'error' });
      return;
    }
    setRerunning(true);
    try {
      const res = await adminRerunTrending(rerunDay);
      toast(`Recomputed ${res.day}: ${res.spots_ranked} spots ranked (${res.total_unique_views} views).`, {
        type: 'success',
      });
      await loadTrendingRuns();
    } catch (e: any) {
      toast(e?.message || 'Failed to rerun trending.', { type: 'error' });
    } finally {
      setRerunning(false);
    }
  };

  const status = weekData?.status || 'none';
  const published = status === 'published';
  const validation = weekData?.validation || { ok: false, problems: [], warnings: [] };
  const otherWeeksWithContent = useMemo(
    () => (overview?.weeks || []).filter((w) => w.week_start !== week && w.collections > 0),
    [overview, week]
  );
  const currentDayCollections = useMemo(() => {
    const entry = weekData?.days?.find((d) => d.dow === day);
    return (entry?.collections || []).slice().sort((a, b) => a.position - b.position);
  }, [weekData, day]);

  if (loading) {
    return (
      <div className="p-10 flex flex-col items-center justify-center gap-3 text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin text-[#E0533C]" />
        <p className="text-xs font-bold">Loading Your Next Move schedule…</p>
      </div>
    );
  }

  if (errorMsg || !overview || !weekData) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50/70 dark:bg-red-950/20 p-5 text-center space-y-3">
          <p className="text-sm font-black text-red-700 dark:text-red-300">Could not load Your Next Move CMS</p>
          <p className="text-xs text-red-600 dark:text-red-400">
            {errorMsg || 'Verify that your signed-in account has RADAA admin permissions.'}
          </p>
          <button
            type="button"
            onClick={() => void bootstrap()}
            className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-black cursor-pointer"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      {/* Top CMS Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-orange-100 dark:bg-orange-950/50 text-[#E0533C] flex items-center justify-center shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-black text-slate-900 dark:text-white">Your Next Move CMS</h2>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                  status === 'published'
                    ? 'text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40'
                    : 'text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40'
                }`}
              >
                {status === 'none' ? 'not started' : status}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Weekly schedule · 5 daily collections · Africa/Nairobi time
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleOpenTrendingModal}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Flame className="w-3.5 h-3.5 text-[#E0533C]" />
            <span>Trending Runs</span>
          </button>
          <button
            type="button"
            onClick={openPreview}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-purple-600" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => void switchWeek(week)}
            disabled={busy}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {/* Week Navigation + Copy From */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 p-3.5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void switchWeek(addDaysIso(week, -7))}
          className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          title="Previous week"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div className="flex-1 min-w-[180px]">
          <p className="text-sm font-black text-slate-900 dark:text-white">
            Week of {fmtIsoDate(week)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Mon {fmtIsoDate(week)} – Sun {fmtIsoDate(addDaysIso(week, 6))}
            {week === overview.current_week_start
              ? ' · current week'
              : week > overview.current_week_start
              ? ' · upcoming'
              : ' · past'}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void switchWeek(addDaysIso(week, 7))}
          className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          title="Next week"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busy}
            onClick={() => void switchWeek(overview.current_week_start)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold cursor-pointer disabled:opacity-40"
          >
            This week
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void switchWeek(addDaysIso(overview.current_week_start, 7))}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold cursor-pointer disabled:opacity-40"
          >
            Next week
          </button>

          <div className="relative">
            <select
              value={copySelectValue}
              disabled={busy}
              onChange={(e) => {
                const from = e.target.value;
                setCopySelectValue('');
                if (!from) return;
                if (published) {
                  toast('Unpublish this week before copying into it.', { type: 'error' });
                  return;
                }
                const hasContent = weekData.days.some((x) => x.collections.length > 0);
                if (hasContent) {
                  setConfirmAction({ kind: 'copy', fromWeek: from, toWeek: week });
                } else {
                  setBusy(true);
                  adminYnmCopyWeek({ p_from: from, p_to: week, p_overwrite: false })
                    .then(() => {
                      toast('Copied as draft', { type: 'success' });
                      return loadWeek(week);
                    })
                    .catch((err: any) => toast(err?.message || 'Copy failed.', { type: 'error' }))
                    .finally(() => setBusy(false));
                }
              }}
              aria-label="Copy from another week"
              className="pl-3 pr-7 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-xs font-bold cursor-pointer outline-none focus:ring-2 focus:ring-[#E0533C]"
            >
              <option value="">Copy from…</option>
              {otherWeeksWithContent.map((w) => (
                <option key={w.week_start} value={w.week_start}>
                  Week of {fmtIsoDate(w.week_start)} ({w.status})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Publish / Validation Card */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center gap-3">
          {published ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmAction({ kind: 'unpublish', week })}
              className="px-4 py-2 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-black cursor-pointer disabled:opacity-50"
            >
              Unpublish
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !validation.ok}
              onClick={() => setConfirmAction({ kind: 'publish', week })}
              className="px-4 py-2 rounded-xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shadow-xs"
            >
              Publish week
            </button>
          )}
          <span className="text-xs text-slate-600 dark:text-slate-400">
            {published
              ? 'Live. Edits below go live immediately.'
              : 'Draft: invisible to users until published.'}
          </span>
        </div>

        {validation.problems.length > 0 && (
          <ul className="list-disc pl-5 space-y-0.5 text-xs text-red-600 dark:text-red-400">
            {validation.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        )}
        {validation.warnings.length > 0 && (
          <ul className="list-disc pl-5 space-y-0.5 text-xs text-amber-600 dark:text-amber-400">
            {validation.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </div>

      {/* Mon–Sun Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {YNM_DAYS.map((name, idx) => {
          const dowNum = idx + 1;
          const count = weekData.days.find((d) => d.dow === dowNum)?.collections.length ?? 0;
          const active = day === dowNum;
          return (
            <button
              key={name}
              type="button"
              onClick={() => setDay(dowNum)}
              className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap border transition cursor-pointer ${
                active
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                  : 'bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {name.slice(0, 3)} {count}/5
            </button>
          );
        })}
      </div>

      {/* Selected Day Header & 5 Collection Slots */}
      <div className="space-y-2.5">
        <h3 className="text-base font-black text-slate-900 dark:text-white">
          {YNM_DAYS[day - 1]}
        </h3>

        {[1, 2, 3, 4, 5].map((pos) => {
          const col = currentDayCollections.find((c) => c.position === pos) || null;
          if (!col) {
            return (
              <div
                key={pos}
                className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-900/20"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 text-xs font-black text-slate-400">#{pos}</span>
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Empty slot
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openEditor(day, pos, null)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-[#E0533C] text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-[#E0533C]" />
                  <span>Add collection</span>
                </button>
              </div>
            );
          }

          const orderIdx = currentDayCollections.findIndex((c) => c.id === col.id);

          return (
            <div
              key={col.id}
              className={`flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 transition ${
                col.is_active ? '' : 'opacity-60'
              }`}
            >
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <span className="w-7 text-xs font-black text-slate-400 shrink-0">#{pos}</span>
                {col.image ? (
                  <img
                    src={col.image}
                    alt={col.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="w-16 h-16 rounded-xl object-cover bg-slate-200 dark:bg-slate-800 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-slate-400">
                    <Compass className="w-5 h-5" />
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-black text-slate-900 dark:text-white truncate">
                    {col.title}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-1">
                    {col.description || '—'}
                  </p>
                  {col.categories.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {col.categories.map((cat) => (
                        <span
                          key={cat}
                          className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300"
                        >
                          {cat}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {col.manual_spots.length} manual · {col.spots.length} showing
                    {col.is_active ? '' : ' · inactive'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 justify-end shrink-0">
                <button
                  type="button"
                  disabled={busy || orderIdx <= 0}
                  onClick={() => void handleReorder(day, currentDayCollections, orderIdx, -1)}
                  title="Move up"
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || orderIdx === -1 || orderIdx >= currentDayCollections.length - 1}
                  onClick={() => void handleReorder(day, currentDayCollections, orderIdx, 1)}
                  title="Move down"
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => openEditor(day, pos, col)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction({ kind: 'delete', col })}
                  className="px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          );
        })}

        <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
          Dates follow Africa/Nairobi. Every user sees the same five collections for the day. Manual spots show first, in the order you set, then spots from the chosen categories (best rated first).
        </p>
      </div>

      {/* Confirmation Dialog */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !busy && setConfirmAction(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-black text-slate-900 dark:text-white">
              {confirmAction.kind === 'publish'
                ? 'Publish week?'
                : confirmAction.kind === 'unpublish'
                ? 'Unpublish week?'
                : confirmAction.kind === 'copy'
                ? 'Replace existing week content?'
                : `Delete "${confirmAction.col.title}"?`}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {confirmAction.kind === 'publish'
                ? `Publish week of ${fmtIsoDate(confirmAction.week)}? It goes live for that week.`
                : confirmAction.kind === 'unpublish'
                ? 'Unpublish this week? Users will see the previous published week or defaults.'
                : confirmAction.kind === 'copy'
                ? 'This week already has content. Replace it with the copy as a draft?'
                : 'This permanently removes the collection from this slot.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runConfirmedAction()}
                className={`px-4 py-2 rounded-xl text-xs font-black text-white cursor-pointer disabled:opacity-60 ${
                  confirmAction.kind === 'delete' || confirmAction.kind === 'unpublish'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#E0533C] hover:bg-orange-700'
                }`}
              >
                {busy
                  ? 'Working…'
                  : confirmAction.kind === 'publish'
                  ? 'Publish week'
                  : confirmAction.kind === 'unpublish'
                  ? 'Unpublish'
                  : confirmAction.kind === 'copy'
                  ? 'Copy & Replace'
                  : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collection Editor Modal */}
      {editorTarget && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => !edSaving && setEditorTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-black text-slate-900 dark:text-white">
                {editorTarget.col ? 'Edit' : 'New'} collection · {YNM_DAYS[editorTarget.dow - 1]} #{editorTarget.pos}
              </h3>
              <button
                type="button"
                onClick={() => !edSaving && setEditorTarget(null)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={edTitle}
                  onChange={(e) => setEdTitle(e.target.value)}
                  placeholder="e.g. Date Night Spots"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">
                  Short description
                </label>
                <textarea
                  rows={2}
                  maxLength={200}
                  value={edDesc}
                  onChange={(e) => setEdDesc(e.target.value)}
                  placeholder="Short description (max 200)"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">
                  Cover image URL
                </label>
                <input
                  type="url"
                  value={edCover}
                  onChange={(e) => setEdCover(e.target.value)}
                  placeholder="https://… (optional; defaults to first spot photo)"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1.5">
                  Relevant categories
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {cats.map((c) => {
                    const selected = edCats.has(c.category);
                    return (
                      <button
                        key={c.category}
                        type="button"
                        onClick={() => {
                          setEdCats((prev) => {
                            const next = new Set(prev);
                            if (next.has(c.category)) next.delete(c.category);
                            else next.add(c.category);
                            return next;
                          });
                        }}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                          selected
                            ? 'bg-[#E0533C] text-white border-[#E0533C]'
                            : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        {c.category} ({c.spots})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block font-bold text-slate-600 dark:text-slate-400">
                  Manually selected spots (shown first, in this order · {edSpots.length}/24)
                </label>
                <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 px-2.5 divide-y divide-slate-100 dark:divide-slate-800">
                  {edSpots.length === 0 ? (
                    <p className="py-3 text-xs text-slate-500">
                      No manual spots. Category spots will fill the collection.
                    </p>
                  ) : (
                    edSpots.map((s, idx) => (
                      <div key={s.id} className="flex items-center gap-2.5 py-2">
                        {s.thumbnail ? (
                          <img
                            src={s.thumbnail}
                            alt={s.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-lg object-cover bg-slate-200 dark:bg-slate-800 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 shrink-0" />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-slate-900 dark:text-white truncate">
                            {idx + 1}. {s.name}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {s.category}
                            {s.active === false ? ' · inactive (hidden)' : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            setEdSpots((prev) => {
                              const next = prev.slice();
                              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                              return next;
                            });
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 disabled:opacity-35 cursor-pointer"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === edSpots.length - 1}
                          onClick={() => {
                            setEdSpots((prev) => {
                              const next = prev.slice();
                              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                              return next;
                            });
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 disabled:opacity-35 cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEdSpots((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {/* Search spots to add */}
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={edSearch}
                    onChange={(e) => setEdSearch(e.target.value)}
                    placeholder="Search spots by name to add…"
                    className="w-full pl-9 pr-9 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                  />
                  {edSearching && (
                    <Loader2 className="w-4 h-4 animate-spin text-[#E0533C] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {edSearchResults !== null && (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 px-2.5 divide-y divide-slate-100 dark:divide-slate-800">
                    {edSearchResults.length === 0 ? (
                      <p className="py-3 text-xs text-slate-500">No matches</p>
                    ) : (
                      edSearchResults.map((s) => (
                        <div key={s.id} className="flex items-center gap-2.5 py-2">
                          {s.thumbnail ? (
                            <img
                              src={s.thumbnail}
                              alt={s.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-9 h-9 rounded-lg object-cover bg-slate-200 dark:bg-slate-800 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 shrink-0" />
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="font-bold text-slate-900 dark:text-white truncate">{s.name}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {(s.category || '') + (s.neighborhood ? ` · ${s.neighborhood}` : '')}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (edSpots.some((x) => x.id === s.id)) {
                                toast('Already added', { type: 'error' });
                                return;
                              }
                              if (edSpots.length >= 24) {
                                toast('Max 24 manual spots', { type: 'error' });
                                return;
                              }
                              setEdSpots((prev) => [
                                ...prev,
                                {
                                  id: s.id,
                                  name: s.name,
                                  category: s.category,
                                  thumbnail: s.thumbnail,
                                  active: true,
                                },
                              ]);
                            }}
                            className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-xs cursor-pointer"
                          >
                            Add
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-2">
                <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edActive}
                    onChange={(e) => setEdActive(e.target.checked)}
                    className="rounded text-[#E0533C] focus:ring-[#E0533C]"
                  />
                  <span>Active</span>
                </label>

                <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edAutoFill}
                    onChange={(e) => setEdAutoFill(e.target.checked)}
                    className="rounded text-[#E0533C] focus:ring-[#E0533C]"
                  />
                  <span>Fill remaining slots from categories</span>
                </label>

                <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300">
                  <span>Max spots</span>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={edMaxSpots}
                    onChange={(e) => setEdMaxSpots(Number(e.target.value) || 12)}
                    className="w-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                  />
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={edSaving}
                onClick={() => setEditorTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={edSaving}
                onClick={() => void handleSaveEditor()}
                className="px-5 py-2 rounded-xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
              >
                {edSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-black text-slate-900 dark:text-white">
                Preview what users see
              </h3>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs font-bold text-slate-500">Date (Nairobi)</label>
                <input
                  type="date"
                  value={previewDate}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPreviewDate(next);
                    void loadPreview(next);
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
                <span className="text-xs text-slate-500">★ = manually selected</span>
              </div>

              {previewLoading && (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-[#E0533C]" />
                </div>
              )}

              {previewError && (
                <p className="text-xs text-red-600 dark:text-red-400">{previewError}</p>
              )}

              {!previewLoading && !previewError && previewData && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Source: {previewData.source}
                    {previewData.is_fallback ? ' (fallback)' : ''} · week of{' '}
                    {previewData.week_start ? fmtIsoDate(previewData.week_start) : '—'} · includes drafts
                  </p>
                  {previewData.collections.map((c, idx) => (
                    <div
                      key={c.id || `prev-${idx}`}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2"
                    >
                      {c.image && (
                        <img
                          src={c.image}
                          alt={c.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-36 object-cover rounded-xl bg-slate-100 dark:bg-slate-900"
                        />
                      )}
                      <h4 className="text-sm font-black text-slate-900 dark:text-white">
                        {c.position}. {c.title}
                      </h4>
                      {c.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{c.description}</p>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {c.spots.map((s) => (
                          <span
                            key={s.id}
                            className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                          >
                            {s.name}
                            {s.source === 'manual' ? ' ★' : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Trending Daily Runs Modal */}
      {trendingModalOpen && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setTrendingModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-[#E0533C]" />
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  Trending Daily Rankings
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTrendingModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3 flex flex-wrap items-center gap-2.5">
                <div className="flex-1 min-w-[160px]">
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">
                    Recompute past day (Nairobi)
                  </label>
                  <input
                    type="date"
                    value={rerunDay}
                    onChange={(e) => setRerunDay(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#E0533C]"
                  />
                </div>
                <button
                  type="button"
                  disabled={rerunning || !rerunDay}
                  onClick={() => void handleRerunTrending()}
                  className="px-4 py-2 rounded-xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black cursor-pointer disabled:opacity-50 self-end"
                >
                  {rerunning ? 'Recomputing…' : 'Rerun Day'}
                </button>
              </div>

              {trendingLoading ? (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-[#E0533C]" />
                </div>
              ) : trendingRuns.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">
                  No trending ranking runs recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                  {trendingRuns.map((run) => (
                    <div key={run.ranking_day} className="p-3 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <p className="font-black text-slate-900 dark:text-white">
                          Views from {fmtIsoDate(run.ranking_day)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Published for {fmtIsoDate(run.publish_date)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-slate-900 dark:text-white">
                          {run.spots_ranked} spots ranked
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {run.total_unique_views} unique views
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setTrendingModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
