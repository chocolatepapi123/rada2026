import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  Flame,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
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
  adminYnmPublishDay,
  adminYnmPublishWeek,
  adminYnmReorderDay,
  adminYnmSearchSpots,
  adminYnmUnpublishDay,
  adminYnmUnpublishWeek,
  adminYnmUpsertCollection,
  computeYnmDayStatus,
  fmtIsoDate,
  isoDow,
  parseYnmPublishError,
  resolveYnmWeekStatus,
  type YnmAdminCollection,
  type YnmCategoryOption,
  type YnmDayPublicationInfo,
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
import { isStagingEnv } from '../lib/appEnv.ts';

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
  | { kind: 'publish-day'; week: string; dow: number }
  | { kind: 'unpublish-day'; week: string; dow: number }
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
  const [publishErrors, setPublishErrors] = useState<string[]>([]);
  const [dayPublishErrors, setDayPublishErrors] = useState<Record<number, string[]>>({});

  // Confirm dialog state (avoids window.confirm inside iframe)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [copySelectValue, setCopySelectValue] = useState<string>('');

  // Editor modal state (collection = title, description, categories, and manual spots — no collection cover photo)
  const [editorTarget, setEditorTarget] = useState<EditorTarget | null>(null);
  const [edTitle, setEdTitle] = useState('');
  const [edDesc, setEdDesc] = useState('');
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
    setPublishErrors([]);
    setDayPublishErrors({});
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
      setPublishErrors([]);
      setDayPublishErrors({});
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

  // Editor opener (blocks editing published days until explicitly unpublished)
  const openEditor = (dow: number, pos: number, col: YnmAdminCollection | null) => {
    const legacyWeekPublished =
      !weekData?.day_publishing_supported &&
      resolveYnmWeekStatus(weekData, overview, week) === 'published';
    const dayEntry = weekData?.days?.find((d) => d.dow === dow);
    const dayMeta = weekData?.day_statuses?.find((d) => d.dow === dow);
    const dayInfo = computeYnmDayStatus(dayEntry, dow, week, dayMeta, legacyWeekPublished);
    if (dayInfo.published) {
      toast(`Unpublish ${YNM_DAYS[dow - 1]} before editing its collections.`, { type: 'error' });
      return;
    }
    setEditorTarget({ dow, pos, col });
    setEdTitle(col ? col.title : '');
    setEdDesc(col?.description || '');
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
    const legacyWeekPublished =
      !weekData?.day_publishing_supported &&
      resolveYnmWeekStatus(weekData, overview, week) === 'published';
    const dayEntry = weekData?.days?.find((d) => d.dow === editorTarget.dow);
    const dayMeta = weekData?.day_statuses?.find((d) => d.dow === editorTarget.dow);
    if (computeYnmDayStatus(dayEntry, editorTarget.dow, week, dayMeta, legacyWeekPublished).published) {
      toast(`Unpublish ${YNM_DAYS[editorTarget.dow - 1]} before saving edits.`, { type: 'error' });
      return;
    }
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
        p_cover_image: null,
        p_is_active: edActive,
        p_auto_fill: edAutoFill,
        p_max_spots: Math.max(1, Math.min(24, Number(edMaxSpots) || 12)),
        p_spot_ids: edSpots.map((s) => s.id),
      });
      setEditorTarget(null);
      setPublishErrors([]);
      setDayPublishErrors((prev) => {
        if (!(editorTarget.dow in prev)) return prev;
        const next = { ...prev };
        delete next[editorTarget.dow];
        return next;
      });
      toast('Saved', { type: 'success' });
      await loadWeek(week);
    } catch (e: any) {
      toast(e?.message || 'Failed to save collection.', { type: 'error' });
    } finally {
      setEdSaving(false);
    }
  };

  const handleReorder = async (dow: number, dayCollections: YnmAdminCollection[], idx: number, delta: number) => {
    const legacyWeekPublished =
      !weekData?.day_publishing_supported &&
      resolveYnmWeekStatus(weekData, overview, week) === 'published';
    const dayEntry = weekData?.days?.find((d) => d.dow === dow);
    const dayMeta = weekData?.day_statuses?.find((d) => d.dow === dow);
    if (computeYnmDayStatus(dayEntry, dow, week, dayMeta, legacyWeekPublished).published) {
      toast(`Unpublish ${YNM_DAYS[dow - 1]} before reordering collections.`, { type: 'error' });
      return;
    }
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
    if (confirmAction.kind === 'publish') {
      setPublishErrors([]);
    }
    if (confirmAction.kind === 'publish-day') {
      setDayPublishErrors((prev) => {
        if (!(confirmAction.dow in prev)) return prev;
        const next = { ...prev };
        delete next[confirmAction.dow];
        return next;
      });
    }
    try {
      if (confirmAction.kind === 'publish') {
        const res = await adminYnmPublishWeek(confirmAction.week);
        setConfirmAction(null);
        setDayPublishErrors({});
        toast(
          isStagingEnv()
            ? 'Stage Published week to staging only (NOT live on RADAA).'
            : res?.warnings?.length
            ? `Published week live with ${res.warnings.length} warning(s).`
            : 'Published week live!',
          { type: 'success' }
        );
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'unpublish') {
        await adminYnmUnpublishWeek(confirmAction.week);
        setConfirmAction(null);
        toast(isStagingEnv() ? 'Week unpublished on staging.' : 'Week unpublished.', { type: 'info' });
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'publish-day') {
        await adminYnmPublishDay(confirmAction.week, confirmAction.dow);
        setConfirmAction(null);
        toast(
          isStagingEnv()
            ? `${YNM_DAYS[confirmAction.dow - 1]} stage-published (NOT live on RADAA).`
            : `${YNM_DAYS[confirmAction.dow - 1]} published live!`,
          { type: 'success' }
        );
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'unpublish-day') {
        await adminYnmUnpublishDay(confirmAction.week, confirmAction.dow);
        setConfirmAction(null);
        setDayPublishErrors((prev) => {
          if (!(confirmAction.dow in prev)) return prev;
          const next = { ...prev };
          delete next[confirmAction.dow];
          return next;
        });
        toast(`${YNM_DAYS[confirmAction.dow - 1]} unpublished and unlocked for editing.`, { type: 'info' });
        await loadWeek(confirmAction.week);
      } else if (confirmAction.kind === 'copy') {
        const hasContent = Boolean(weekData?.days.some((x) => x.collections.length > 0));
        await adminYnmCopyWeek({
          p_from: confirmAction.fromWeek,
          p_to: confirmAction.toWeek,
          p_overwrite: hasContent,
        });
        setConfirmAction(null);
        setPublishErrors([]);
        setDayPublishErrors({});
        toast('Copied as draft.', { type: 'success' });
        await loadWeek(confirmAction.toWeek);
      } else if (confirmAction.kind === 'delete') {
        await adminYnmDeleteCollection(confirmAction.col.id);
        setConfirmAction(null);
        setPublishErrors([]);
        setDayPublishErrors((prev) => {
          if (!(confirmAction.col.dow in prev)) return prev;
          const next = { ...prev };
          delete next[confirmAction.col.dow];
          return next;
        });
        toast('Collection deleted.', { type: 'info' });
        await loadWeek(week);
      }
    } catch (e: any) {
      if (confirmAction.kind === 'publish') {
        const errs = parseYnmPublishError(e);
        setPublishErrors(errs);
        setConfirmAction(null);
        toast(errs[0] || 'Could not publish week.', { type: 'error' });
      } else if (confirmAction.kind === 'publish-day') {
        const errs = parseYnmPublishError(e);
        setDayPublishErrors((prev) => ({ ...prev, [confirmAction.dow]: errs }));
        setConfirmAction(null);
        toast(errs[0] || `Could not publish ${YNM_DAYS[confirmAction.dow - 1]}.`, { type: 'error' });
      } else {
        setConfirmAction(null);
        toast(e?.message || 'Action failed.', { type: 'error' });
      }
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
    const initialDate =
      week && overview?.current_week_start && week !== overview.current_week_start
        ? week
        : overview?.today || week;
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

  const status = useMemo(
    () => resolveYnmWeekStatus(weekData, overview, week),
    [weekData, overview, week]
  );
  const dayPublishingSupported = Boolean(weekData?.day_publishing_supported);
  const published = status === 'published';
  const backendProblems = weekData?.validation?.problems || [];
  const backendWarnings = weekData?.validation?.warnings || [];

  const dayStatuses: YnmDayPublicationInfo[] = useMemo(() => {
    const legacyWeekPublished = !dayPublishingSupported && published;
    return [1, 2, 3, 4, 5, 6, 7].map((dowNum) => {
      const dayEntry = weekData?.days?.find((d) => d.dow === dowNum);
      const dayMeta = weekData?.day_statuses?.find((d) => d.dow === dowNum);
      return computeYnmDayStatus(dayEntry, dowNum, week, dayMeta, legacyWeekPublished);
    });
  }, [dayPublishingSupported, published, week, weekData]);

  const publishedDaysCount = useMemo(
    () => dayStatuses.filter((d) => d.published).length,
    [dayStatuses]
  );
  const anyDayPublished = publishedDaysCount > 0;
  const currentDayInfo = dayStatuses[day - 1] || computeYnmDayStatus(null, day, week);
  const isCurrentDayPublished = currentDayInfo.published;
  const currentDayPublishErrors = dayPublishErrors[day] || [];

  const otherWeeksWithContent = useMemo(
    () => (overview?.weeks || []).filter((w) => w.week_start !== week && w.collections > 0),
    [overview, week]
  );

  const currentPublishedWeek = useMemo(() => {
    if (!overview?.weeks) return null;
    return overview.weeks.find((w) => w.week_start === overview.current_week_start && w.status === 'published') || null;
  }, [overview]);

  const weekSlotStats = useMemo(() => {
    const days = weekData?.days || [];
    const total = days.reduce((acc, d) => acc + d.collections.length, 0);
    const incompleteDays = YNM_DAYS.map((name, idx) => {
      const count = days.find((d) => d.dow === idx + 1)?.collections.length ?? 0;
      return { name: name.slice(0, 3), count };
    }).filter((d) => d.count < 5);
    return { total, incompleteDays };
  }, [weekData]);

  const currentDayCollections = useMemo(() => {
    const entry = weekData?.days?.find((d) => d.dow === day);
    return (entry?.collections || []).slice().sort((a, b) => a.position - b.position);
  }, [weekData, day]);

  if (loading) {
    return (
      <div className="p-10 flex flex-col items-center justify-center gap-3 text-neutral-500">
        <Loader2 className="w-6 h-6 animate-spin text-[#FD550A]" />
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
            className="px-4 py-2 rounded-xl bg-black dark:bg-white text-white dark:text-black text-xs font-black cursor-pointer"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  const isCurrentWeek = week === overview.current_week_start;
  const isUpcomingWeek = week > overview.current_week_start;

  return (
    <div className="p-4 space-y-4">
      {/* Top CMS Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0D0D0F] p-3.5 shadow-xs">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#FD550A] text-white flex items-center justify-center shrink-0 shadow-xs">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-black text-black dark:text-white">Your Next Move CMS</h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                  published
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                    : status === 'draft'
                    ? 'bg-[#FD550A]/10 text-[#FD550A] border-[#FD550A]/30'
                    : 'bg-neutral-100 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 border-neutral-300 dark:border-neutral-700'
                }`}
              >
                {published ? 'Published · Live' : status === 'draft' ? 'Draft' : 'Not started'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              Weekly schedule · 5 daily collections · Africa/Nairobi time
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleOpenTrendingModal}
            className="px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black hover:border-[#FD550A] text-black dark:text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
          >
            <Flame className="w-3.5 h-3.5 text-[#FD550A]" />
            <span>Trending Runs</span>
          </button>
          <button
            type="button"
            onClick={openPreview}
            className="px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black hover:border-[#FD550A] text-black dark:text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
          >
            <Eye className="w-3.5 h-3.5 text-[#FD550A]" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => void switchWeek(week)}
            disabled={busy}
            className="px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black hover:border-black dark:hover:border-white text-black dark:text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin text-[#FD550A]' : ''}`} />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {/* Week Navigation + Copy From */}
      <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0D0D0F] p-3.5 flex flex-wrap items-center gap-2.5 shadow-xs">
        <button
          type="button"
          disabled={busy}
          onClick={() => void switchWeek(addDaysIso(week, -7))}
          className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer disabled:opacity-40"
          title="Previous week"
          aria-label="Previous week"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div className="flex-1 min-w-[180px]">
          <div className="flex items-center gap-2 flex-wrap">
            <Calendar className="w-3.5 h-3.5 text-[#FD550A] shrink-0" />
            <p className="text-sm font-black text-black dark:text-white">
              Week of {fmtIsoDate(week)}
            </p>
            <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300">
              {isCurrentWeek ? 'Current week' : isUpcomingWeek ? 'Upcoming' : 'Past'}
            </span>
          </div>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            Mon {fmtIsoDate(week)} – Sun {fmtIsoDate(addDaysIso(week, 6))}
            {isUpcomingWeek && currentPublishedWeek
              ? ' · preparing draft without changing live week'
              : ''}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void switchWeek(addDaysIso(week, 7))}
          className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer disabled:opacity-40"
          title="Next week"
          aria-label="Next week"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto">
          <button
            type="button"
            disabled={busy}
            onClick={() => void switchWeek(overview.current_week_start)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer disabled:opacity-40 transition ${
              isCurrentWeek
                ? 'bg-black dark:bg-white text-white dark:text-black border-black dark:border-white'
                : 'border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 text-neutral-700 dark:text-neutral-300'
            }`}
          >
            This week
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void switchWeek(addDaysIso(overview.current_week_start, 7))}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer disabled:opacity-40 transition ${
              week === addDaysIso(overview.current_week_start, 7)
                ? 'bg-black dark:bg-white text-white dark:text-black border-black dark:border-white'
                : 'border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 text-neutral-700 dark:text-neutral-300'
            }`}
          >
            Next week
          </button>

          <div className="relative flex-1 sm:flex-initial">
            <select
              value={copySelectValue}
              disabled={busy}
              onChange={(e) => {
                const from = e.target.value;
                setCopySelectValue('');
                if (!from) return;
                if (published || anyDayPublished) {
                  toast('Unpublish published day(s) or week before copying into this week.', { type: 'error' });
                  return;
                }
                const hasContent = weekData.days.some((x) => x.collections.length > 0);
                if (hasContent) {
                  setConfirmAction({ kind: 'copy', fromWeek: from, toWeek: week });
                } else {
                  setBusy(true);
                  setPublishErrors([]);
                  adminYnmCopyWeek({ p_from: from, p_to: week, p_overwrite: false })
                    .then(() => {
                      toast('Copied as draft.', { type: 'success' });
                      return loadWeek(week);
                    })
                    .catch((err: any) => toast(err?.message || 'Copy failed.', { type: 'error' }))
                    .finally(() => setBusy(false));
                }
              }}
              aria-label="Copy from another week"
              className="w-full sm:w-auto pl-3 pr-7 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-xs font-bold cursor-pointer outline-none focus:ring-2 focus:ring-[#FD550A]"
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

      {/* Publish / Status Control Card — always visible & actionable on mobile and desktop */}
      <div
        className={`rounded-2xl border p-4 space-y-3 shadow-xs ${
          published
            ? 'border-emerald-300 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/15'
            : 'border-[#FD550A]/35 bg-white dark:bg-[#0D0D0F]'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {publishedDaysCount === 7 || published ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Week is Published & Live</span>
                </span>
              ) : publishedDaysCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Partially Live · {publishedDaysCount}/7 days published</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-black dark:text-white">
                  <span className="w-2 h-2 rounded-full bg-[#FD550A]" />
                  <span>{status === 'draft' ? 'Draft — Publish individual days or whole week' : 'Unpublished Week'}</span>
                </span>
              )}
              <span className="text-[11px] font-bold text-neutral-500 dark:text-neutral-400">
                · {publishedDaysCount}/7 days live · {weekSlotStats.total}/35 slots filled
              </span>
            </div>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              {publishedDaysCount === 7 || published
                ? 'All 7 days are live. Unpublish an individual day below before editing it.'
                : publishedDaysCount > 0
                ? 'Only published days are visible to users. Remaining draft days stay hidden until published.'
                : 'Publish Monday–Sunday independently below, or use bulk Publish Week once all 7 days are complete.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
            {published || publishedDaysCount === 7 ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmAction({ kind: 'unpublish', week })}
                className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-red-300 dark:border-red-900/70 bg-white dark:bg-black text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-black cursor-pointer disabled:opacity-50 transition flex items-center justify-center gap-1.5"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>Unpublish Week</span>
              </button>
            ) : (
              <>
                {anyDayPublished && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmAction({ kind: 'unpublish', week })}
                    className="px-3 py-2.5 rounded-xl border border-red-300 dark:border-red-900/70 bg-white dark:bg-black text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-black cursor-pointer disabled:opacity-50 transition"
                  >
                    Unpublish Week
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction({ kind: 'publish', week })}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-[#FD550A] hover:bg-[#e04804] text-white text-xs font-black cursor-pointer disabled:opacity-60 shadow-sm transition flex items-center justify-center gap-2"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{isStagingEnv() ? 'Stage Publish Week' : 'Publish Week'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Notice when backend daily publishing migration is not yet applied */}
        {!dayPublishingSupported && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/25 p-3 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
              <p className="font-black">Daily publishing backend migration required</p>
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                Apply <code className="font-mono font-bold">supabase/migrations/20261213_ynm_daily_publishing.sql</code> in Supabase to enable independent Monday–Sunday publishing. Until then, only bulk weekly publishing is active.
              </p>
            </div>
          </div>
        )}

        {/* Authoritative backend errors returned by admin_ynm_publish_week */}
        {publishErrors.length > 0 && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 space-y-1">
            <p className="text-xs font-black text-red-700 dark:text-red-300 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Could not publish week — backend validation feedback:</span>
            </p>
            <ul className="list-disc pl-5 space-y-0.5 text-xs text-red-700 dark:text-red-300">
              {publishErrors.map((errItem, i) => (
                <li key={i}>{errItem}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Optional validation details if returned by admin_ynm_get_week */}
        {backendProblems.length > 0 && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/50 bg-red-50/70 dark:bg-red-950/20 p-3 space-y-1">
            <p className="text-xs font-black text-red-700 dark:text-red-300 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Schedule requirements before publishing:</span>
            </p>
            <ul className="list-disc pl-5 space-y-0.5 text-xs text-red-600 dark:text-red-400">
              {backendProblems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}

        {backendWarnings.length > 0 && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 p-3 space-y-1">
            <p className="text-xs font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Warnings</span>
            </p>
            <ul className="list-disc pl-5 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
              {backendWarnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Mon–Sun Tabs with Per-Day Publication Status */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {YNM_DAYS.map((name, idx) => {
          const dowNum = idx + 1;
          const info = dayStatuses[idx];
          const count = info?.collection_count ?? 0;
          const active = day === dowNum;
          const dayStatus = info?.status || 'incomplete';
          const statusLabel = dayStatus === 'published' ? 'Published' : dayStatus === 'draft' ? 'Draft' : 'Incomplete';
          return (
            <button
              key={name}
              type="button"
              onClick={() => setDay(dowNum)}
              className={`px-3 py-2 rounded-xl text-xs font-black whitespace-nowrap border transition cursor-pointer flex flex-col items-start gap-1 min-w-[78px] ${
                active
                  ? 'bg-black dark:bg-white text-white dark:text-black border-black dark:border-white shadow-xs'
                  : dayStatus === 'published'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800 hover:border-emerald-500'
                  : 'bg-white dark:bg-[#0D0D0F] text-neutral-700 dark:text-neutral-300 border-neutral-200 dark:border-neutral-800 hover:border-[#FD550A]'
              }`}
            >
              <div className="flex items-center justify-between w-full gap-1.5">
                <span>{name.slice(0, 3)}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                    active
                      ? 'bg-[#FD550A] text-white'
                      : dayStatus === 'published'
                      ? 'bg-emerald-600 text-white'
                      : count === 5
                      ? 'bg-[#FD550A]/15 text-[#FD550A]'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  {count}/5
                </span>
              </div>
              <span
                className={`text-[9px] font-black uppercase tracking-wider leading-none ${
                  active
                    ? dayStatus === 'published'
                      ? 'text-emerald-300 dark:text-emerald-700'
                      : dayStatus === 'draft'
                      ? 'text-amber-300 dark:text-amber-700'
                      : 'text-neutral-300 dark:text-neutral-600'
                    : dayStatus === 'published'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : dayStatus === 'draft'
                    ? 'text-[#FD550A]'
                    : 'text-neutral-500 dark:text-neutral-400'
                }`}
              >
                {statusLabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Selected Day Header, Individual Publish Controls & 5 Collection Slots */}
      <div className="space-y-2.5">
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0D0D0F] p-3.5 space-y-2.5 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-black dark:text-white">
                  {YNM_DAYS[day - 1]}
                </h3>
                {currentDayInfo.date && (
                  <span className="text-xs font-bold text-neutral-500 dark:text-neutral-400">
                    {fmtIsoDate(currentDayInfo.date)}
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                    currentDayInfo.status === 'published'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                      : currentDayInfo.status === 'draft'
                      ? 'bg-[#FD550A]/10 text-[#FD550A] border-[#FD550A]/30'
                      : 'bg-neutral-100 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 border-neutral-300 dark:border-neutral-700'
                  }`}
                >
                  {currentDayInfo.status === 'published'
                    ? 'Published'
                    : currentDayInfo.status === 'draft'
                    ? 'Draft'
                    : 'Incomplete'}
                </span>
              </div>
              <p className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                {currentDayCollections.length} of 5 collections scheduled · Africa/Nairobi date
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isCurrentDayPublished ? (
                <button
                  type="button"
                  disabled={busy || !dayPublishingSupported}
                  onClick={() => setConfirmAction({ kind: 'unpublish-day', week, dow: day })}
                  title={!dayPublishingSupported ? 'Apply daily publishing migration first' : `Unpublish ${YNM_DAYS[day - 1]}`}
                  className="px-3.5 py-2 rounded-xl border border-red-300 dark:border-red-900/70 bg-white dark:bg-black text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-black cursor-pointer disabled:opacity-45 transition flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Unpublish Day</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy || !dayPublishingSupported}
                  onClick={() => setConfirmAction({ kind: 'publish-day', week, dow: day })}
                  title={!dayPublishingSupported ? 'Apply daily publishing migration first' : `Publish ${YNM_DAYS[day - 1]} independently`}
                  className="px-3.5 py-2 rounded-xl bg-[#FD550A] hover:bg-[#e04804] text-white text-xs font-black cursor-pointer disabled:opacity-45 transition flex items-center gap-1.5 shadow-xs"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isStagingEnv() ? 'Stage Publish Day' : 'Publish Day'}</span>
                </button>
              )}
            </div>
          </div>

          {isCurrentDayPublished && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 px-3 py-2 flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-300">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>
                <strong>Published &amp; locked.</strong> Unpublish {YNM_DAYS[day - 1]} first to edit, reorder, or remove its collections. Other draft days remain editable.
              </span>
            </div>
          )}

          {currentDayPublishErrors.length > 0 && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 space-y-1">
              <p className="text-xs font-black text-red-700 dark:text-red-300 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Could not publish {YNM_DAYS[day - 1]}:</span>
              </p>
              <ul className="list-disc pl-5 space-y-0.5 text-xs text-red-700 dark:text-red-300">
                {currentDayPublishErrors.map((errItem, i) => (
                  <li key={i}>{errItem}</li>
                ))}
              </ul>
            </div>
          )}

          {!isCurrentDayPublished && currentDayInfo.problems.length > 0 && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 px-3 py-2 space-y-1">
              <p className="text-[11px] font-black text-amber-800 dark:text-amber-300">
                Complete before publishing {YNM_DAYS[day - 1]}:
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                {currentDayInfo.problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {[1, 2, 3, 4, 5].map((pos) => {
          const col = currentDayCollections.find((c) => c.position === pos) || null;
          if (!col) {
            return (
              <div
                key={pos}
                className="flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-700 bg-neutral-50/50 dark:bg-neutral-900/30"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 text-xs font-black text-neutral-400">#{pos}</span>
                  <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                    Empty slot
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isCurrentDayPublished || busy}
                  onClick={() => openEditor(day, pos, null)}
                  className="px-3.5 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-black hover:border-[#FD550A] text-black dark:text-white text-xs font-black flex items-center gap-1 cursor-pointer shrink-0 transition disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Plus className="w-3.5 h-3.5 text-[#FD550A]" />
                  <span>Add collection</span>
                </button>
              </div>
            );
          }

          const orderIdx = currentDayCollections.findIndex((c) => c.id === col.id);

          return (
            <div
              key={col.id}
              className={`flex flex-col sm:flex-row sm:items-center gap-3 p-3.5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0D0D0F] transition shadow-xs ${
                col.is_active ? '' : 'opacity-60'
              }`}
            >
              <div className="flex items-start gap-3 flex-1 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-black dark:bg-white text-white dark:text-black text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                  #{pos}
                </span>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-black text-black dark:text-white truncate">
                      {col.title}
                    </p>
                    {!col.is_active && (
                      <span className="px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-800 text-[10px] font-bold text-neutral-500">
                        Inactive
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 line-clamp-2">
                    {col.description || '—'}
                  </p>
                  {col.categories.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {col.categories.map((cat) => (
                        <span
                          key={cat}
                          className="px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-[10px] font-bold text-neutral-700 dark:text-neutral-300"
                        >
                          {cat}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Individual spot thumbnails (no collection cover photo) */}
                  {col.spots.length > 0 && (
                    <div className="flex items-center gap-1.5 pt-0.5 overflow-x-auto hide-scrollbar">
                      {col.spots.slice(0, 6).map((sp) => (
                        <div
                          key={sp.id}
                          title={sp.name}
                          className="flex items-center gap-1.5 pr-2 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 shrink-0 max-w-[140px]"
                        >
                          {sp.thumbnail ? (
                            <img
                              src={sp.thumbnail}
                              alt={sp.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-6 h-6 rounded-l-lg object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                            />
                          ) : (
                            <div className="w-6 h-6 rounded-l-lg bg-neutral-200 dark:bg-neutral-800 flex items-center justify-center shrink-0">
                              <MapPin className="w-3 h-3 text-[#FD550A]" />
                            </div>
                          )}
                          <span className="text-[10px] font-semibold text-neutral-700 dark:text-neutral-300 truncate py-0.5">
                            {sp.name}
                          </span>
                        </div>
                      ))}
                      {col.spots.length > 6 && (
                        <span className="text-[10px] font-bold text-neutral-400 shrink-0">
                          +{col.spots.length - 6} more
                        </span>
                      )}
                    </div>
                  )}

                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    {col.manual_spots.length} manual · {col.spots.length} spots showing
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 justify-end shrink-0">
                <button
                  type="button"
                  disabled={busy || isCurrentDayPublished || orderIdx <= 0}
                  onClick={() => void handleReorder(day, currentDayCollections, orderIdx, -1)}
                  title={isCurrentDayPublished ? 'Unpublish day to reorder' : 'Move up'}
                  className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || isCurrentDayPublished || orderIdx === -1 || orderIdx >= currentDayCollections.length - 1}
                  onClick={() => void handleReorder(day, currentDayCollections, orderIdx, 1)}
                  title={isCurrentDayPublished ? 'Unpublish day to reorder' : 'Move down'}
                  className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || isCurrentDayPublished}
                  onClick={() => openEditor(day, pos, col)}
                  title={isCurrentDayPublished ? 'Unpublish day to edit' : 'Edit collection'}
                  className="px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:border-[#FD550A] text-xs font-bold flex items-center gap-1 cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  disabled={busy || isCurrentDayPublished}
                  onClick={() => {
                    if (isCurrentDayPublished) {
                      toast(`Unpublish ${YNM_DAYS[day - 1]} before deleting collections.`, { type: 'error' });
                      return;
                    }
                    setConfirmAction({ kind: 'delete', col });
                  }}
                  title={isCurrentDayPublished ? 'Unpublish day to delete' : 'Delete collection'}
                  className="px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-bold flex items-center gap-1 cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          );
        })}

        <p className="text-xs text-neutral-500 dark:text-neutral-400 pt-1">
          Dates follow Africa/Nairobi. Every user sees the same five collections for the day. Manual spots show first, in the order you set, then spots from the chosen categories (best rated first).
        </p>
      </div>

      {/* Confirmation Dialog */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !busy && setConfirmAction(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#0D0D0F] border border-neutral-200 dark:border-neutral-800 p-5 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-black text-black dark:text-white">
              {confirmAction.kind === 'publish'
                ? 'Publish week?'
                : confirmAction.kind === 'unpublish'
                ? 'Unpublish week?'
                : confirmAction.kind === 'publish-day'
                ? `Publish ${YNM_DAYS[confirmAction.dow - 1]}?`
                : confirmAction.kind === 'unpublish-day'
                ? `Unpublish ${YNM_DAYS[confirmAction.dow - 1]}?`
                : confirmAction.kind === 'copy'
                ? 'Replace existing week content?'
                : `Delete "${confirmAction.col.title}"?`}
            </h3>
            <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              {confirmAction.kind === 'publish'
                ? `Publish all 7 days for the week of ${fmtIsoDate(confirmAction.week)}? The backend will validate every day before publishing.`
                : confirmAction.kind === 'unpublish'
                ? 'Unpublish this entire week? Users will only see published days from historical weeks or defaults.'
                : confirmAction.kind === 'publish-day'
                ? `Publish ${YNM_DAYS[confirmAction.dow - 1]} (${fmtIsoDate(addDaysIso(confirmAction.week, confirmAction.dow - 1))})? Only this day will go live — all other days keep their current status.`
                : confirmAction.kind === 'unpublish-day'
                ? `Unpublish ${YNM_DAYS[confirmAction.dow - 1]} (${fmtIsoDate(addDaysIso(confirmAction.week, confirmAction.dow - 1))})? It will be hidden from users and unlocked for editing. Other published days stay live.`
                : confirmAction.kind === 'copy'
                ? 'This week already has content. Replace it with the copy as a draft?'
                : 'This permanently removes the collection from this slot.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runConfirmedAction()}
                className={`px-4 py-2 rounded-xl text-xs font-black text-white cursor-pointer disabled:opacity-60 flex items-center gap-1.5 ${
                  confirmAction.kind === 'delete' ||
                  confirmAction.kind === 'unpublish' ||
                  confirmAction.kind === 'unpublish-day'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#FD550A] hover:bg-[#e04804]'
                }`}
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {busy
                    ? 'Working…'
                    : confirmAction.kind === 'publish'
                    ? 'Confirm & Publish'
                    : confirmAction.kind === 'unpublish'
                    ? 'Confirm Unpublish'
                    : confirmAction.kind === 'publish-day'
                    ? `Publish ${YNM_DAYS[confirmAction.dow - 1]}`
                    : confirmAction.kind === 'unpublish-day'
                    ? `Unpublish ${YNM_DAYS[confirmAction.dow - 1]}`
                    : confirmAction.kind === 'copy'
                    ? 'Copy & Replace'
                    : 'Delete'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collection Editor Modal (Title, Description, Categories & Spots — no cover image field) */}
      {editorTarget && (
        <div
          className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => !edSaving && setEditorTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-[#0D0D0F] border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
              <h3 className="text-base font-black text-black dark:text-white">
                {editorTarget.col ? 'Edit' : 'New'} collection · {YNM_DAYS[editorTarget.dow - 1]} #{editorTarget.pos}
              </h3>
              <button
                type="button"
                onClick={() => !edSaving && setEditorTarget(null)}
                className="p-1.5 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-neutral-600 dark:text-neutral-400 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={edTitle}
                  onChange={(e) => setEdTitle(e.target.value)}
                  placeholder="e.g. Date Night Spots"
                  className="w-full rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                />
              </div>

              <div>
                <label className="block font-bold text-neutral-600 dark:text-neutral-400 mb-1">
                  Short description
                </label>
                <textarea
                  rows={2}
                  maxLength={200}
                  value={edDesc}
                  onChange={(e) => setEdDesc(e.target.value)}
                  placeholder="Short description (max 200)"
                  className="w-full rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                />
              </div>

              <div>
                <label className="block font-bold text-neutral-600 dark:text-neutral-400 mb-1.5">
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
                            ? 'bg-[#FD550A] text-white border-[#FD550A]'
                            : 'bg-neutral-50 dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300 border-neutral-200 dark:border-neutral-800 hover:border-black dark:hover:border-white'
                        }`}
                      >
                        {c.category} ({c.spots})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block font-bold text-neutral-600 dark:text-neutral-400">
                  Manually selected spots (shown first, in this order · {edSpots.length}/24)
                </label>
                <div className="max-h-48 overflow-y-auto rounded-xl border border-neutral-200 dark:border-neutral-800 px-2.5 divide-y divide-neutral-100 dark:divide-neutral-800">
                  {edSpots.length === 0 ? (
                    <p className="py-3 text-xs text-neutral-500">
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
                            className="w-9 h-9 rounded-lg object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-lg bg-neutral-100 dark:bg-neutral-800 shrink-0" />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-black dark:text-white truncate">
                            {idx + 1}. {s.name}
                          </p>
                          <p className="text-[11px] text-neutral-500 truncate">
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
                          className="p-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 disabled:opacity-35 cursor-pointer"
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
                          className="p-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 disabled:opacity-35 cursor-pointer"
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
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={edSearch}
                    onChange={(e) => setEdSearch(e.target.value)}
                    placeholder="Search spots by name to add…"
                    className="w-full pl-9 pr-9 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                  />
                  {edSearching && (
                    <Loader2 className="w-4 h-4 animate-spin text-[#FD550A] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {edSearchResults !== null && (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-neutral-200 dark:border-neutral-800 px-2.5 divide-y divide-neutral-100 dark:divide-neutral-800">
                    {edSearchResults.length === 0 ? (
                      <p className="py-3 text-xs text-neutral-500">No matches</p>
                    ) : (
                      edSearchResults.map((s) => (
                        <div key={s.id} className="flex items-center gap-2.5 py-2">
                          {s.thumbnail ? (
                            <img
                              src={s.thumbnail}
                              alt={s.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-9 h-9 rounded-lg object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-neutral-100 dark:bg-neutral-800 shrink-0" />
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="font-bold text-black dark:text-white truncate">{s.name}</p>
                            <p className="text-[11px] text-neutral-500 truncate">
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
                            className="px-3 py-1 rounded-lg border border-neutral-200 dark:border-neutral-800 hover:border-[#FD550A] font-bold text-xs cursor-pointer"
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
                <label className="flex items-center gap-2 font-bold text-neutral-700 dark:text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edActive}
                    onChange={(e) => setEdActive(e.target.checked)}
                    className="rounded accent-[#FD550A]"
                  />
                  <span>Active</span>
                </label>

                <label className="flex items-center gap-2 font-bold text-neutral-700 dark:text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edAutoFill}
                    onChange={(e) => setEdAutoFill(e.target.checked)}
                    className="rounded accent-[#FD550A]"
                  />
                  <span>Fill remaining slots from categories</span>
                </label>

                <label className="flex items-center gap-2 font-bold text-neutral-700 dark:text-neutral-300">
                  <span>Max spots</span>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={edMaxSpots}
                    onChange={(e) => setEdMaxSpots(Number(e.target.value) || 12)}
                    className="w-20 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                  />
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={edSaving}
                onClick={() => setEditorTarget(null)}
                className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={edSaving}
                onClick={() => void handleSaveEditor()}
                className="px-5 py-2 rounded-xl bg-[#FD550A] hover:bg-[#e04804] text-white text-xs font-black cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
              >
                {edSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Preview Modal — displays title & description followed directly by individual spot cards */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-white dark:bg-[#0D0D0F] border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
              <h3 className="text-base font-black text-black dark:text-white">
                Preview what users see
              </h3>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="p-1.5 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs font-bold text-neutral-500">Date (Nairobi)</label>
                <input
                  type="date"
                  value={previewDate}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPreviewDate(next);
                    void loadPreview(next);
                  }}
                  className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                />
                <span className="text-xs text-neutral-500">★ = manually selected</span>
              </div>

              {previewLoading && (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-[#FD550A]" />
                </div>
              )}

              {previewError && (
                <p className="text-xs text-red-600 dark:text-red-400">{previewError}</p>
              )}

              {!previewLoading && !previewError && previewData && (
                <div className="space-y-4">
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Source: {previewData.source}
                    {previewData.is_fallback ? ' (fallback)' : ''} · week of{' '}
                    {previewData.week_start ? fmtIsoDate(previewData.week_start) : '—'} · includes drafts
                  </p>
                  {previewData.collections.map((c, idx) => (
                    <div
                      key={c.id || `prev-${idx}`}
                      className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-3.5 space-y-2.5"
                    >
                      <div>
                        <h4 className="text-sm font-black text-black dark:text-white">
                          {c.position}. {c.title}
                        </h4>
                        {c.description && (
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                            {c.description}
                          </p>
                        )}
                      </div>
                      <div className="flex gap-2.5 overflow-x-auto hide-scrollbar pb-1">
                        {c.spots.map((s) => (
                          <div
                            key={s.id}
                            className="w-40 shrink-0 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black p-2 space-y-1.5"
                          >
                            {s.thumbnail ? (
                              <img
                                src={s.thumbnail}
                                alt={s.name}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="w-full h-24 rounded-xl object-cover bg-neutral-200 dark:bg-neutral-800"
                              />
                            ) : (
                              <div className="w-full h-24 rounded-xl bg-neutral-100 dark:bg-neutral-900 flex items-center justify-center">
                                <MapPin className="w-4 h-4 text-[#FD550A]" />
                              </div>
                            )}
                            <p className="text-xs font-black text-black dark:text-white truncate">
                              {s.name}
                              {s.source === 'manual' ? ' ★' : ''}
                            </p>
                            <p className="text-[10px] text-neutral-500 truncate">
                              {s.neighborhood || s.category || 'Nairobi'}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-neutral-200 dark:border-neutral-800 flex justify-end">
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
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
          className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setTrendingModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-[#0D0D0F] border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-[#FD550A]" />
                <h3 className="text-base font-black text-black dark:text-white">
                  Trending Daily Rankings
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTrendingModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/50 p-3 flex flex-wrap items-center gap-2.5">
                <div className="flex-1 min-w-[160px]">
                  <label className="block text-[11px] font-bold text-neutral-500 mb-1">
                    Recompute past day (Nairobi)
                  </label>
                  <input
                    type="date"
                    value={rerunDay}
                    onChange={(e) => setRerunDay(e.target.value)}
                    className="w-full rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                  />
                </div>
                <button
                  type="button"
                  disabled={rerunning || !rerunDay}
                  onClick={() => void handleRerunTrending()}
                  className="px-4 py-2 rounded-xl bg-[#FD550A] hover:bg-[#e04804] text-white text-xs font-black cursor-pointer disabled:opacity-50 self-end"
                >
                  {rerunning ? 'Recomputing…' : 'Rerun Day'}
                </button>
              </div>

              {trendingLoading ? (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-[#FD550A]" />
                </div>
              ) : trendingRuns.length === 0 ? (
                <p className="text-xs text-neutral-500 text-center py-6">
                  No trending ranking runs recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-800">
                  {trendingRuns.map((run) => (
                    <div key={run.ranking_day} className="p-3 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <p className="font-black text-black dark:text-white">
                          Views from {fmtIsoDate(run.ranking_day)}
                        </p>
                        <p className="text-[11px] text-neutral-500">
                          Published for {fmtIsoDate(run.publish_date)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-black dark:text-white">
                          {run.spots_ranked} spots ranked
                        </p>
                        <p className="text-[11px] text-neutral-500">
                          {run.total_unique_views} unique views
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-neutral-200 dark:border-neutral-800 flex justify-end">
              <button
                type="button"
                onClick={() => setTrendingModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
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
