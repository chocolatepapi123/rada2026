import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Globe,
  Loader2,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import type { ToastOptions } from '../Toast.tsx';
import {
  TA_AREAS,
  TA_REQUEST_COOLDOWN_MS,
  decideQueue,
  discover,
  formatDiscoverFeedback,
  formatReviewFetchFeedback,
  loadQueue,
  loadRecentLog,
  loadUsage,
  reviewFetch,
  validateSearchTerm,
  type TaArea,
  type TaLocationDetails,
  type TaQueueRow,
  type TaQueueStatus,
  type TaReviewDecision,
  type TaReviewFetchResult,
  type TaSearchLogRow,
  type TaUsageSummary,
} from '../../lib/tripadvisorAdmin';

interface TripadvisorDiscoveryProps {
  showToast?: (message: string, options?: ToastOptions) => void;
}

type QueueFilter = TaQueueStatus | 'all';

interface ActionBanner {
  tone: 'success' | 'info' | 'warning' | 'error';
  title: string;
  detail: string;
}

interface ActiveReviewDrawer {
  queueRow: TaQueueRow;
  result: TaReviewFetchResult;
}

const QUEUE_TABS: ReadonlyArray<{ id: QueueFilter; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'duplicate', label: 'Duplicate' },
  { id: 'all', label: 'All' },
];

function formatUtcAndLocal(iso: string | null | undefined): { utc: string; local: string } {
  if (!iso) return { utc: '—', local: '—' };
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return { utc: String(iso), local: String(iso) };
  const d = new Date(ms);
  return {
    utc: d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC'),
    local: d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
  };
}

function formatDurationSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${remMins}m ${secs}s`;
  }
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function extractPrimaryName(details: TaLocationDetails | undefined): string {
  const names = details?.names;
  if (Array.isArray(names) && names.length > 0) {
    const primary = names.find((n) => typeof n === 'object' && n !== null && n.is_primary);
    const chosen = primary ?? names[0];
    if (typeof chosen === 'string' && chosen.trim()) return chosen.trim();
    if (chosen && typeof chosen === 'object' && typeof chosen.name === 'string' && chosen.name.trim()) {
      return chosen.name.trim();
    }
  }
  return 'Tripadvisor Location';
}

function extractAllNames(details: TaLocationDetails | undefined): string[] {
  if (!Array.isArray(details?.names)) return [];
  return details.names
    .map((n) => (typeof n === 'string' ? n : n?.name || ''))
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractDescriptions(details: TaLocationDetails | undefined): string[] {
  if (!Array.isArray(details?.descriptions)) return [];
  return details.descriptions
    .map((d) => (typeof d === 'string' ? d : d?.description || d?.text || ''))
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractFormattedAddresses(details: TaLocationDetails | undefined): string[] {
  if (!Array.isArray(details?.addresses)) return [];
  return details.addresses
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a?.formatted) return a.formatted;
      return [a?.street, a?.city, a?.country].filter(Boolean).join(', ');
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractCoordinates(details: TaLocationDetails | undefined): { lat: number; lng: number } | null {
  const c = details?.coordinates;
  if (!c || typeof c !== 'object') return null;
  const lat = typeof c.latitude === 'number' ? c.latitude : typeof c.lat === 'number' ? c.lat : null;
  const lng = typeof c.longitude === 'number' ? c.longitude : typeof c.lng === 'number' ? c.lng : null;
  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

function extractPhoneNumbers(details: TaLocationDetails | undefined): string[] {
  if (!Array.isArray(details?.phone_numbers)) return [];
  return details.phone_numbers
    .map((p) => (typeof p === 'string' ? p : p?.number || p?.phone || ''))
    .map((s) => s.trim())
    .filter(Boolean);
}

function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractTripadvisorMainUrl(
  details: TaLocationDetails | undefined,
  attribution: TaReviewFetchResult['attribution']
): string | null {
  const taUrlObj = details?.urls?.tripadvisor;
  const fromDetails =
    typeof taUrlObj === 'string'
      ? safeExternalUrl(taUrlObj)
      : safeExternalUrl(taUrlObj?.main);
  if (fromDetails) return fromDetails;
  if (attribution && typeof attribution === 'object') {
    return safeExternalUrl(attribution.url);
  }
  return null;
}

function extractPhotoUrls(details: TaLocationDetails | undefined): Array<{ url: string; caption?: string }> {
  if (!Array.isArray(details?.photos)) return [];
  const out: Array<{ url: string; caption?: string }> = [];
  for (const item of details.photos) {
    if (typeof item === 'string') {
      const safe = safeExternalUrl(item);
      if (safe) out.push({ url: safe });
    } else if (item && typeof item === 'object') {
      const candidate =
        item.url ||
        item.images?.medium?.url ||
        item.images?.large?.url ||
        item.images?.small?.url ||
        item.images?.original?.url;
      const safe = safeExternalUrl(candidate);
      if (safe) out.push({ url: safe, caption: typeof item.caption === 'string' ? item.caption : undefined });
    }
  }
  return out;
}

function formatOpeningHoursLines(openingHours: unknown): string[] {
  if (!openingHours) return [];
  if (typeof openingHours === 'string') return [openingHours];
  if (Array.isArray(openingHours)) {
    return openingHours
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (entry && typeof entry === 'object') {
          try {
            return JSON.stringify(entry);
          } catch {
            return '';
          }
        }
        return '';
      })
      .filter(Boolean);
  }
  if (typeof openingHours === 'object') {
    const obj = openingHours as Record<string, unknown>;
    if (Array.isArray(obj.weekday_text)) {
      return obj.weekday_text.map((x) => String(x)).filter(Boolean);
    }
    return Object.entries(obj).map(([k, v]) => {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        return `${k}: ${String(v)}`;
      }
      try {
        return `${k}: ${JSON.stringify(v)}`;
      } catch {
        return k;
      }
    });
  }
  return [];
}

function queueStatusBadgeClass(status: string): string {
  switch (status) {
    case 'pending':
      return 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800';
    case 'approved':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
    case 'rejected':
      return 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800';
    case 'duplicate':
      return 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
}

export const TripadvisorDiscovery: React.FC<TripadvisorDiscoveryProps> = ({ showToast }) => {
  const toast = useCallback(
    (msg: string, opts?: ToastOptions) => {
      showToast?.(msg, opts);
    },
    [showToast]
  );

  const [usage, setUsage] = useState<TaUsageSummary | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('pending');
  const [queueRows, setQueueRows] = useState<TaQueueRow[]>([]);
  const [recentLog, setRecentLog] = useState<TaSearchLogRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Manual discovery form state
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [area, setArea] = useState<TaArea>('nairobi');
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);

  // Single-flight + 1.2s post-request lockout across all Tripadvisor Edge Function calls
  const [requestInFlight, setRequestInFlight] = useState<boolean>(false);
  const [activeFetchLocationId, setActiveFetchLocationId] = useState<number | null>(null);
  const [postRequestLocked, setPostRequestLocked] = useState<boolean>(false);
  const lockoutTimerRef = useRef<number | null>(null);

  // Local 1s countdown clock for display when cooldown_until > now (never makes network calls)
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Ephemeral review drawer state — discarded immediately on close, never persisted
  const [activeReview, setActiveReview] = useState<ActiveReviewDrawer | null>(null);
  const [reviewNote, setReviewNote] = useState<string>('');
  const [deciding, setDeciding] = useState<boolean>(false);

  const startPostRequestLockout = useCallback(() => {
    if (lockoutTimerRef.current !== null) {
      window.clearTimeout(lockoutTimerRef.current);
    }
    setPostRequestLocked(true);
    lockoutTimerRef.current = window.setTimeout(() => {
      setPostRequestLocked(false);
      lockoutTimerRef.current = null;
    }, TA_REQUEST_COOLDOWN_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (lockoutTimerRef.current !== null) {
        window.clearTimeout(lockoutTimerRef.current);
      }
    };
  }, []);

  const cooldownUntilMs = useMemo(() => {
    if (!usage?.cooldown_until) return null;
    const ms = Date.parse(usage.cooldown_until);
    return Number.isFinite(ms) ? ms : null;
  }, [usage?.cooldown_until]);

  const cooldownRemainingSec = useMemo(() => {
    if (!cooldownUntilMs) return 0;
    return Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000));
  }, [cooldownUntilMs, nowMs]);

  const cooldownActive = cooldownRemainingSec > 0;

  useEffect(() => {
    if (!cooldownUntilMs || cooldownUntilMs <= Date.now()) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= cooldownUntilMs) {
        window.clearInterval(id);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownUntilMs]);

  const refreshAll = useCallback(
    async (filterOverride?: QueueFilter, silent = false) => {
      const activeFilter = filterOverride ?? queueFilter;
      if (!silent) setRefreshing(true);
      setLoadError(null);
      try {
        const [u, q, log] = await Promise.all([
          loadUsage(),
          loadQueue(activeFilter),
          loadRecentLog(20),
        ]);
        setUsage(u);
        setQueueRows(q);
        setRecentLog(log);
        setNowMs(Date.now());
      } catch (err: any) {
        const msg = String(err?.message || 'Unable to load Tripadvisor admin data.');
        setLoadError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [queueFilter]
  );

  useEffect(() => {
    void refreshAll(queueFilter, false);
  }, [queueFilter, refreshAll]);

  const switchEnabled = usage?.switch_enabled === true;
  const isExpired = usage?.is_expired === true;
  const spendableRemaining = usage ? Math.max(0, usage.remaining - usage.reserved_free) : 0;
  const dailyRemaining = usage?.daily_remaining_today ?? 0;

  const gateReason = useMemo(() => {
    if (loading) return 'Loading usage status…';
    if (!usage) return 'Usage summary unavailable. Tripadvisor actions remain locked.';
    if (!switchEnabled) return 'Discovery switch is OFF in Supabase feature_switches.';
    if (isExpired) return 'The Tripadvisor plan has expired.';
    if (cooldownActive) return `Upstream cooldown active (${formatDurationSeconds(cooldownRemainingSec)} remaining).`;
    if (spendableRemaining <= 0) return 'Spendable budget exhausted (only protected reserve remains).';
    if (dailyRemaining <= 0) return 'Daily allowance exhausted for today.';
    return null;
  }, [loading, usage, switchEnabled, isExpired, cooldownActive, cooldownRemainingSec, spendableRemaining, dailyRemaining]);

  const termValidation = useMemo(() => validateSearchTerm(searchTerm), [searchTerm]);

  const canRunEdgeRequest = !requestInFlight && !postRequestLocked && !gateReason;

  const handleDiscoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canRunEdgeRequest || !termValidation.valid) return;

    setRequestInFlight(true);
    setActionBanner(null);
    try {
      const res = await discover(termValidation.normalized, area);
      const feedback = formatDiscoverFeedback(res);
      setActionBanner(feedback);
      toast(`${feedback.title} (${feedback.detail})`, {
        type: feedback.tone === 'error' ? 'error' : feedback.tone === 'warning' ? 'info' : 'success',
      });
      if (res.ok && res.status === 'queued') {
        setSearchTerm('');
      }
    } finally {
      setRequestInFlight(false);
      startPostRequestLockout();
      await refreshAll(queueFilter, true);
    }
  };

  const handleFetchDetails = async (row: TaQueueRow) => {
    if (!canRunEdgeRequest || row.status !== 'pending') return;

    setRequestInFlight(true);
    setActiveFetchLocationId(row.ta_location_id);
    setActionBanner(null);
    try {
      const res = await reviewFetch(row.ta_location_id);
      if (res.ok && res.details) {
        setReviewNote(row.review_note || '');
        setActiveReview({ queueRow: row, result: res });
        setActionBanner({
          tone: 'success',
          title: 'Live details loaded for review',
          detail: `Loaded Tripadvisor ID ${row.ta_location_id} (ephemeral view only). Entities used: ${res.entities_used ?? 1}${
            typeof res.remaining_after === 'number' ? ` · Remaining: ${res.remaining_after}` : ''
          }`,
        });
      } else {
        const feedback = formatReviewFetchFeedback(res);
        setActionBanner(feedback);
        toast(feedback.title, { type: feedback.tone === 'error' ? 'error' : 'info' });
      }
    } finally {
      setRequestInFlight(false);
      setActiveFetchLocationId(null);
      startPostRequestLockout();
      await refreshAll(queueFilter, true);
    }
  };

  const closeReviewDrawer = useCallback(() => {
    // Discard live Tripadvisor details from memory immediately. Never persist anywhere.
    setActiveReview(null);
    setReviewNote('');
  }, []);

  const handleDecision = async (decision: TaReviewDecision) => {
    if (!activeReview || deciding) return;
    setDeciding(true);
    try {
      const updated = await decideQueue(activeReview.queueRow.id, decision, reviewNote);
      setActionBanner({
        tone: 'success',
        title: decision === 'approved' ? 'Queue item approved (ID only)' : 'Queue item rejected',
        detail: `Queue #${updated.id} marked ${updated.status}. Approval keeps the ID only and does not create or change a Spot.`,
      });
      toast(
        decision === 'approved'
          ? 'Approved (ID kept only — no Spot created).'
          : 'Queue item rejected.',
        { type: 'success' }
      );
      closeReviewDrawer();
      await refreshAll(queueFilter, true);
    } catch (err: any) {
      const msg = String(err?.message || 'Could not save review decision.');
      setActionBanner({ tone: 'error', title: 'Review update failed', detail: msg });
      toast(msg, { type: 'error' });
    } finally {
      setDeciding(false);
    }
  };

  const expiryFormatted = formatUtcAndLocal(usage?.expires_at);
  const cooldownFormatted = formatUtcAndLocal(usage?.cooldown_until);

  return (
    <div className="p-4 space-y-5">
      {/* HEADER BAR */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-black flex items-center gap-2">
              <Globe className="w-4 h-4 text-purple-600" />
              Tripadvisor Discovery &amp; Review
            </h2>
            {usage ? (
              <span
                className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full border ${
                  switchEnabled
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                    : 'bg-slate-200 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                }`}
              >
                Switch: {switchEnabled ? 'ON' : 'OFF'}
              </span>
            ) : (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full border border-slate-300 dark:border-slate-700 text-slate-500">
                Switch: Unknown
              </span>
            )}
            {cooldownActive && (
              <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full border bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Cooldown: {formatDurationSeconds(cooldownRemainingSec)}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Manual Tripadvisor ID discovery &amp; human review queue. ID-only storage — live details are never saved.
          </p>
          {usage && (
            <p className="text-[11px] text-slate-500 mt-1">
              Plan expires: <span className="font-semibold text-slate-700 dark:text-slate-300">{expiryFormatted.utc}</span>
              {' '}({expiryFormatted.local} local) · {usage.days_remaining} day{usage.days_remaining === 1 ? '' : 's'} remaining
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => void refreshAll(queueFilter, false)}
          disabled={refreshing || requestInFlight}
          className="self-start sm:self-auto px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-purple-600' : ''}`} />
          Refresh
        </button>
      </div>

      {/* STATUS BANNERS */}
      {loadError && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3.5 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Could not load Tripadvisor status</p>
            <p className="mt-0.5">{loadError}</p>
          </div>
        </div>
      )}

      {usage && isExpired && (
        <div className="rounded-2xl border border-rose-400 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-3.5 text-xs text-rose-900 dark:text-rose-200 flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Tripadvisor plan expired</p>
            <p className="mt-0.5">
              Plan window ended on {expiryFormatted.utc}. Discovery searches and live detail fetches are disabled.
            </p>
          </div>
        </div>
      )}

      {usage && !switchEnabled && !isExpired && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Discovery switch is OFF</p>
            <p className="mt-0.5">
              <code className="font-mono">feature_switches.tripadvisor_discovery</code> is currently disabled. Manual searches and live detail fetches are locked, while existing queue and activity history remain readable.
            </p>
          </div>
        </div>
      )}

      {cooldownActive && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <Clock className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Upstream cooldown active ({formatDurationSeconds(cooldownRemainingSec)} remaining)</p>
            <p className="mt-0.5">
              Until {cooldownFormatted.utc} ({cooldownFormatted.local} local). Do not retry until the cooldown expires.
            </p>
          </div>
        </div>
      )}

      {/* USAGE DASHBOARD */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] font-bold text-slate-500">Entities used</p>
          <p className="text-xl font-black mt-1">
            {usage ? `${usage.used} / ${usage.total_budget}` : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Total plan budget</p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] font-bold text-slate-500">Remaining</p>
          <p className="text-xl font-black mt-1">{usage ? usage.remaining : '—'}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {usage ? `${spendableRemaining} spendable now` : 'Budget remaining'}
          </p>
        </div>

        <div className="rounded-2xl border border-purple-200 dark:border-purple-900 bg-purple-50/50 dark:bg-purple-950/20 p-3.5">
          <p className="text-[11px] font-bold text-purple-700 dark:text-purple-300">Reserved free</p>
          <p className="text-xl font-black mt-1 text-purple-700 dark:text-purple-300">
            {usage ? usage.reserved_free : '—'}
          </p>
          <p className="text-[11px] text-purple-700/80 dark:text-purple-300/80 mt-0.5 font-semibold">
            Protected reserve, never spent
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] font-bold text-slate-500">Daily allowance</p>
          <p className="text-xl font-black mt-1">
            {usage ? `${usage.used_today} / ${usage.daily_allowed_today}` : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {usage ? `${usage.daily_remaining_today} left today` : 'Today'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] font-bold text-slate-500">Days remaining</p>
          <p className="text-xl font-black mt-1">{usage ? usage.days_remaining : '—'}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {usage?.is_expired ? 'Expired' : 'Active window'}
          </p>
        </div>
      </div>

      {usage && usage.entities_in_flight > 0 && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>
            <strong>{usage.entities_in_flight}</strong> reserved entit{usage.entities_in_flight === 1 ? 'y' : 'ies'} currently in flight.
          </span>
        </div>
      )}

      {/* MANUAL DISCOVERY FORM */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
          <h3 className="text-sm font-black">Manual Discovery Search</h3>
          <span className="text-[11px] text-slate-500">
            One request at a time · 1.2s cooldown · No automatic retries
          </span>
        </div>

        <form onSubmit={handleDiscoverSubmit} className="grid grid-cols-1 sm:grid-cols-[1fr_160px_auto] gap-2.5 items-start">
          <div>
            <label htmlFor="ta-search-term" className="sr-only">
              Place name or search term
            </label>
            <input
              id="ta-search-term"
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              maxLength={120}
              placeholder="Search place name (e.g. Carnivore Restaurant)"
              disabled={!switchEnabled || isExpired || requestInFlight}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
            />
            {searchTerm.length > 0 && !termValidation.valid && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">{termValidation.error}</p>
            )}
          </div>

          <div>
            <label htmlFor="ta-area-select" className="sr-only">
              Area
            </label>
            <select
              id="ta-area-select"
              value={area}
              onChange={(e) => setArea(e.target.value as TaArea)}
              disabled={!switchEnabled || isExpired || requestInFlight}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm font-semibold outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
            >
              {TA_AREAS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={!canRunEdgeRequest || !termValidation.valid}
            className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {requestInFlight && activeFetchLocationId === null ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            {requestInFlight && activeFetchLocationId === null
              ? 'Searching…'
              : postRequestLocked
                ? 'Cooling down…'
                : 'Search'}
          </button>
        </form>

        {gateReason && (
          <p className="text-xs text-slate-500">{gateReason}</p>
        )}

        {actionBanner && (
          <div
            role="status"
            className={`rounded-xl border p-3 text-xs flex items-start justify-between gap-3 ${
              actionBanner.tone === 'success'
                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                : actionBanner.tone === 'warning'
                  ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                  : actionBanner.tone === 'error'
                    ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200'
                    : 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-900 dark:text-sky-200'
            }`}
          >
            <div className="flex items-start gap-2 min-w-0">
              {actionBanner.tone === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : actionBanner.tone === 'error' ? (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <p className="font-bold">{actionBanner.title}</p>
                <p className="mt-0.5 break-words">{actionBanner.detail}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* REVIEW QUEUE */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="text-sm font-black">Review Queue</h3>
            <p className="text-xs text-slate-500">
              Fetch live Tripadvisor details on pending items to compare against existing RADAA spots before approving or rejecting.
            </p>
          </div>
          <div className="flex gap-1.5 overflow-x-auto">
            {QUEUE_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setQueueFilter(t.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                  queueFilter === t.id
                    ? 'bg-purple-600 border-purple-600 text-white'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <p className="text-xs text-slate-500 py-6 text-center">Loading queue…</p>
        ) : queueRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
            No {queueFilter === 'all' ? '' : `${queueFilter} `}items in the Tripadvisor review queue.
          </div>
        ) : (
          <div className="space-y-2">
            {queueRows.map((row) => {
              const isFetchingThis = requestInFlight && activeFetchLocationId === row.ta_location_id;
              const foundFmt = formatUtcAndLocal(row.found_at);
              return (
                <div
                  key={String(row.id)}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white dark:bg-slate-950"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                        TA ID #{row.ta_location_id}
                      </span>
                      <span
                        className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full border ${queueStatusBadgeClass(row.status)}`}
                      >
                        {row.status}
                      </span>
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 capitalize">
                        {row.area}
                      </span>
                      <span className="text-[11px] text-slate-400">Queue #{String(row.id)}</span>
                    </div>

                    <p className="text-xs text-slate-700 dark:text-slate-300">
                      Search term: <span className="font-semibold">{row.search_term}</span>
                    </p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                      <span>Found: {foundFmt.local}</span>
                      {row.matched_spot_id && <span>Matched spot: {row.matched_spot_id}</span>}
                      {row.reviewed_at && <span>Reviewed: {formatUtcAndLocal(row.reviewed_at).local}</span>}
                      {row.review_note && <span>Note: {row.review_note}</span>}
                    </div>
                  </div>

                  {row.status === 'pending' ? (
                    <button
                      type="button"
                      onClick={() => void handleFetchDetails(row)}
                      disabled={!canRunEdgeRequest}
                      title={gateReason || 'Fetch live Tripadvisor details (1 entity)'}
                      className="self-start sm:self-center shrink-0 px-3 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isFetchingThis ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                      {isFetchingThis ? 'Fetching…' : 'Fetch details'}
                    </button>
                  ) : (
                    <span className="text-[11px] font-semibold text-slate-400 shrink-0">Read-only</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* RECENT ACTIVITY LOG */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-black">Recent Activity (Last 20)</h3>
            <p className="text-xs text-slate-500">Audit log from <code className="font-mono">ta_search_log</code>.</p>
          </div>
        </div>

        {loading ? (
          <p className="text-xs text-slate-500 py-4 text-center">Loading activity…</p>
        ) : recentLog.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center text-xs text-slate-500">
            No Tripadvisor search or fetch activity recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 uppercase">
                  <th className="py-2 pr-3 font-bold">Kind</th>
                  <th className="py-2 pr-3 font-bold">Term / TA ID</th>
                  <th className="py-2 pr-3 font-bold">Area</th>
                  <th className="py-2 pr-3 font-bold">Status</th>
                  <th className="py-2 pr-3 font-bold">Entities</th>
                  <th className="py-2 pr-3 font-bold">HTTP</th>
                  <th className="py-2 pr-3 font-bold">Note</th>
                  <th className="py-2 font-bold">When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-900">
                {recentLog.map((entry) => (
                  <tr key={String(entry.id)} className="align-top">
                    <td className="py-2 pr-3 font-semibold whitespace-nowrap">{entry.kind}</td>
                    <td className="py-2 pr-3 max-w-[200px] break-words">
                      {entry.term || (entry.ta_location_id ? `TA #${entry.ta_location_id}` : '—')}
                    </td>
                    <td className="py-2 pr-3 capitalize whitespace-nowrap">{entry.area || '—'}</td>
                    <td className="py-2 pr-3 font-semibold whitespace-nowrap">{entry.status}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{entry.entities_returned}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{entry.http_status ?? '—'}</td>
                    <td className="py-2 pr-3 text-slate-500 max-w-[220px] break-words">{entry.note || '—'}</td>
                    <td className="py-2 text-slate-500 whitespace-nowrap">
                      {formatUtcAndLocal(entry.created_at).local}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* EPHEMERAL REVIEW DRAWER / MODAL */}
      {activeReview && (
        <ReviewDrawerModal
          activeReview={activeReview}
          reviewNote={reviewNote}
          onChangeNote={setReviewNote}
          deciding={deciding}
          onClose={closeReviewDrawer}
          onApprove={() => void handleDecision('approved')}
          onReject={() => void handleDecision('rejected')}
        />
      )}
    </div>
  );
};

interface ReviewDrawerModalProps {
  activeReview: ActiveReviewDrawer;
  reviewNote: string;
  onChangeNote: (val: string) => void;
  deciding: boolean;
  onClose: () => void;
  onApprove: () => void;
  onReject: () => void;
}

function ReviewDrawerModal({
  activeReview,
  reviewNote,
  onChangeNote,
  deciding,
  onClose,
  onApprove,
  onReject,
}: ReviewDrawerModalProps) {
  const { queueRow, result } = activeReview;
  const details = result.details;
  const primaryName = extractPrimaryName(details);
  const allNames = extractAllNames(details);
  const descriptions = extractDescriptions(details);
  const addresses = extractFormattedAddresses(details);
  const coords = extractCoordinates(details);
  const phones = extractPhoneNumbers(details);
  const taMainUrl = extractTripadvisorMainUrl(details, result.attribution);
  const officialUrl = safeExternalUrl(details?.urls?.official || details?.urls?.website);
  const ratingOverall = details?.traveler_ratings?.overall;
  const openingHoursLines = formatOpeningHoursLines(details?.opening_hours);
  const photos = extractPhotoUrls(details);
  const duplicates = Array.isArray(result.possible_duplicates) ? result.possible_duplicates : [];

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ta-review-drawer-title"
    >
      <div className="w-full max-w-2xl max-h-[92vh] sm:rounded-2xl rounded-t-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300">
                TA ID #{queueRow.ta_location_id}
              </span>
              <span className="text-[11px] font-semibold text-slate-500 capitalize">
                Area: {queueRow.area} · Search: &ldquo;{queueRow.search_term}&rdquo;
              </span>
            </div>
            <h4 id="ta-review-drawer-title" className="text-base font-black mt-1 truncate">
              {primaryName}
            </h4>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={deciding}
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer disabled:opacity-50"
            aria-label="Close review drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Possible duplicates */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2 bg-slate-50/70 dark:bg-slate-900/40">
            <p className="font-black text-slate-800 dark:text-slate-200">
              Possible duplicates in RADAA ({duplicates.length})
            </p>
            {duplicates.length === 0 ? (
              <p className="text-slate-500">No nearby existing RADAA spots detected.</p>
            ) : (
              <ul className="space-y-1.5">
                {duplicates.map((dup) => (
                  <li
                    key={dup.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 px-2.5 py-1.5"
                  >
                    <span className="font-bold text-amber-950 dark:text-amber-200">{dup.name}</span>
                    <span className="text-amber-800 dark:text-amber-300 font-mono">
                      {Math.round(dup.distance_m)}m · {dup.id}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Core details */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
            {allNames.length > 1 && (
              <div>
                <p className="font-bold text-slate-500">Names</p>
                <p className="mt-0.5">{allNames.join(' · ')}</p>
              </div>
            )}

            {descriptions.length > 0 && (
              <div>
                <p className="font-bold text-slate-500">Description</p>
                <p className="mt-0.5 text-slate-700 dark:text-slate-300 leading-relaxed">
                  {descriptions.join('\n')}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="font-bold text-slate-500 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" /> Address
                </p>
                <p className="mt-0.5">{addresses[0] || '—'}</p>
              </div>

              <div>
                <p className="font-bold text-slate-500">Coordinates</p>
                <p className="mt-0.5 font-mono">
                  {coords ? `${coords.lat.toFixed(6)}, ${coords.lng.toFixed(6)}` : '—'}
                </p>
              </div>

              <div>
                <p className="font-bold text-slate-500 flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5" /> Phone numbers
                </p>
                <p className="mt-0.5">{phones.length > 0 ? phones.join(', ') : '—'}</p>
              </div>

              <div>
                <p className="font-bold text-slate-500 flex items-center gap-1">
                  <Star className="w-3.5 h-3.5" /> Traveler rating &amp; Price
                </p>
                <p className="mt-0.5">
                  {ratingOverall?.rating != null
                    ? `${ratingOverall.rating} / 5 (${ratingOverall.count ?? 0} reviews)`
                    : 'No rating'}
                  {details?.price_level ? ` · ${details.price_level}` : ''}
                </p>
              </div>
            </div>

            {(taMainUrl || officialUrl) && (
              <div className="flex flex-wrap gap-3 pt-1">
                {taMainUrl && (
                  <a
                    href={taMainUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-bold text-purple-600 hover:underline"
                  >
                    View on Tripadvisor <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                {officialUrl && (
                  <a
                    href={officialUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-bold text-slate-700 dark:text-slate-300 hover:underline"
                  >
                    Official website <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}

            {openingHoursLines.length > 0 && (
              <div>
                <p className="font-bold text-slate-500">Opening hours</p>
                <ul className="mt-1 space-y-0.5 text-slate-700 dark:text-slate-300">
                  {openingHoursLines.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
            )}

            {photos.length > 0 && (
              <div>
                <p className="font-bold text-slate-500 mb-1.5">Photos ({photos.length})</p>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {photos.slice(0, 8).map((photo, idx) => (
                    <div
                      key={idx}
                      className="aspect-video rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900"
                    >
                      <img
                        src={photo.url}
                        alt={photo.caption || `${primaryName} photo ${idx + 1}`}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Tripadvisor Attribution */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
            <span>
              {typeof result.attribution === 'string'
                ? result.attribution
                : result.attribution?.text || 'Source: Tripadvisor (live review view only — not cached or saved)'}
            </span>
            {taMainUrl && (
              <a
                href={taMainUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-purple-600 hover:underline inline-flex items-center gap-1"
              >
                Tripadvisor <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {/* Optional review note */}
          <div>
            <label htmlFor="ta-review-note" className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
              Review note (optional)
            </label>
            <input
              id="ta-review-note"
              type="text"
              value={reviewNote}
              onChange={(e) => onChangeNote(e.target.value)}
              maxLength={300}
              placeholder="Optional note for audit trail..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>
        </div>

        {/* Drawer Footer */}
        <div className="border-t border-slate-200 dark:border-slate-800 px-4 py-3 space-y-2.5 bg-slate-50/70 dark:bg-slate-900/50">
          <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
            Approval keeps the ID only. It does not create or change a Spot.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={deciding}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onReject}
              disabled={deciding}
              className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5" />
              Reject
            </button>
            <button
              type="button"
              onClick={onApprove}
              disabled={deciding}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {deciding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Approve ID
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
