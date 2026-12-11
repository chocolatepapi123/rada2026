import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Eye, EyeOff, RefreshCw, Sparkles, Tag, X, XCircle,
} from 'lucide-react';
import type { ToastOptions } from './Toast.tsx';
import {
  adminApplySpotFlag,
  adminListSpotFlags,
  adminSetSpotCategories,
  normalizeSpotCategoriesPayload,
  type SpotFlagAction,
  type SpotFlagItem,
} from '../lib/adminSpots.ts';
import { SPOT_CATEGORIES, categoryLabelOf } from '../lib/spotCategories.ts';
import { SpotCategoryBadge, SpotCategoryBadges, SpotCategoryTile } from './SpotCategoryBadge.tsx';
import { RadaSelect } from './RadaPickers.tsx';

export interface EditableSpotTarget {
  id: string;
  name: string;
  category: string;
  extra_categories: string[];
  thumbnail?: string;
}

export const SpotCategoryEditorModal: React.FC<{
  spot: EditableSpotTarget | null;
  onClose: () => void;
  onSaved: (spotId: string, primary: string, extra: string[]) => void;
  toast: (msg: string, opts?: ToastOptions) => void;
}> = ({ spot, onClose, onSaved, toast }) => {
  const [primary, setPrimary] = useState<string>(SPOT_CATEGORIES[0].label);
  const [extras, setExtras] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!spot) return;
    const norm = normalizeSpotCategoriesPayload(spot.category || SPOT_CATEGORIES[0].label, spot.extra_categories || []);
    setPrimary(norm.p_primary);
    setExtras(norm.p_extra);
  }, [spot]);

  if (!spot) return null;

  const handlePrimaryChange = (nextPrimary: string) => {
    const label = categoryLabelOf(nextPrimary) || nextPrimary;
    setPrimary(label);
    setExtras((prev) => prev.filter((x) => x !== label));
  };

  const toggleExtra = (label: string) => {
    if (label === primary) return;
    setExtras((prev) => {
      if (prev.includes(label)) return prev.filter((x) => x !== label);
      if (prev.length >= 4) {
        toast('You can pick up to 4 extra categories.', { type: 'error' });
        return prev;
      }
      return [...prev, label];
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await adminSetSpotCategories(spot.id, primary, extras);
      toast(`Updated categories for "${spot.name}".`, { type: 'success' });
      onSaved(spot.id, saved.primary, saved.extra);
      onClose();
    } catch (err: any) {
      toast(err?.message || 'Failed to update spot categories.', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[130] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            {spot.thumbnail ? (
              <img src={spot.thumbnail} alt={spot.name} className="w-12 h-12 rounded-xl object-cover shrink-0 bg-slate-100 dark:bg-slate-800" />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-purple-100 dark:bg-purple-950 text-purple-600 flex items-center justify-center shrink-0">
                <Tag className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0">
              <p className="text-[10px] font-black uppercase tracking-wider text-purple-600">Edit Spot Categories</p>
              <h3 className="font-black text-base truncate">{spot.name}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
            aria-label="Close category editor"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-black text-slate-700 dark:text-slate-300">
            Primary Category *
          </label>
          <RadaSelect
            ariaLabel="Primary spot category"
            accent="purple"
            value={primary}
            onChange={handlePrimaryChange}
            options={SPOT_CATEGORIES.map((c) => ({
              value: c.label,
              label: c.label,
              icon: <SpotCategoryTile category={c.id} size="xs" />,
            }))}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-slate-700 dark:text-slate-300">
              Extra Categories (up to 4)
            </span>
            <span className="text-[11px] font-bold text-slate-500">
              {extras.length} / 4 selected
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-64 overflow-y-auto pr-1">
            {SPOT_CATEGORIES.filter((c) => c.label !== primary).map((c) => {
              const checked = extras.includes(c.label);
              const disabled = !checked && extras.length >= 4;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggleExtra(c.label)}
                  disabled={disabled}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-bold transition cursor-pointer ${
                    checked
                      ? 'border-purple-500 bg-purple-50 dark:bg-purple-950/40 text-purple-900 dark:text-purple-200'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900/60 text-slate-700 dark:text-slate-300'
                  } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
                >
                  <SpotCategoryTile category={c.id} size="xs" />
                  <span className="flex-1 truncate">{c.label}</span>
                  {checked && <CheckCircle2 className="w-4 h-4 text-purple-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
          <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">Preview Chips</p>
          <SpotCategoryBadges category={primary} extraCategories={extras} size="sm" />
        </div>

        <div className="flex items-center gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="flex-1 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-black text-xs transition shadow-sm cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save Categories'}
          </button>
        </div>
      </div>
    </div>
  );
};

const PAGE_LIMIT = 50;

export const AdminSpotReviewPanel: React.FC<{
  toast: (msg: string, opts?: ToastOptions) => void;
  onEditCategories: (target: EditableSpotTarget) => void;
  onMutated?: () => void;
  categorySyncToken?: number;
}> = ({ toast, onEditCategories, onMutated, categorySyncToken = 0 }) => {
  const [flags, setFlags] = useState<SpotFlagItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('open');
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [offset, setOffset] = useState(0);
  const [actingId, setActingId] = useState<string | null>(null);

  const loadFlags = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await adminListSpotFlags({
        status: statusFilter === 'all' ? null : statusFilter,
        severity: severityFilter === 'all' ? null : severityFilter,
        limit: PAGE_LIMIT,
        offset,
      });
      setFlags(list);
    } catch (err: any) {
      setError(err?.message || 'Could not load spot flags.');
      setFlags([]);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, severityFilter, offset]);

  useEffect(() => {
    void loadFlags();
  }, [loadFlags, categorySyncToken]);

  const handleAction = async (item: SpotFlagItem, action: SpotFlagAction) => {
    setActingId(`${item.id}:${action}`);
    try {
      await adminApplySpotFlag(item.id, action);
      const labelMap: Record<SpotFlagAction, string> = {
        apply: 'Flag suggestion applied.',
        dismiss: 'Flag dismissed.',
        hide: `"${item.name}" hidden from public feeds.`,
        unhide: `"${item.name}" unhidden.`,
      };
      toast(labelMap[action], { type: 'success' });
      onMutated?.();
      await loadFlags();
    } catch (err: any) {
      toast(err?.message || `Failed to ${action} flag.`, { type: 'error' });
    } finally {
      setActingId(null);
    }
  };

  const severityBadge = (sev: string) => {
    const s = (sev || '').toLowerCase();
    if (s === 'high') {
      return 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 border border-red-200 dark:border-red-900';
    }
    if (s === 'medium') {
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-900';
    }
    return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700';
  };

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            <span>Spot Review Queue</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Review flagged spots and suggested categories. High-severity flags are always shown first.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadFlags()}
          disabled={loading}
          className="self-start sm:self-auto px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-purple-600' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'open', label: 'Open' },
            { id: 'all', label: 'All' },
            { id: 'applied', label: 'Applied' },
            { id: 'dismissed', label: 'Dismissed' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setOffset(0);
                setStatusFilter(s.id);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                statusFilter === s.id
                  ? 'bg-purple-600 border-purple-600 text-white'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'all', label: 'All severities' },
            { id: 'high', label: 'High' },
            { id: 'medium', label: 'Medium' },
            { id: 'low', label: 'Low' },
          ].map((sev) => (
            <button
              key={sev.id}
              type="button"
              onClick={() => {
                setOffset(0);
                setSeverityFilter(sev.id);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                severityFilter === sev.id
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
              }`}
            >
              {sev.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 font-semibold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-xs font-bold text-slate-500">Loading flagged spots…</div>
      ) : flags.length === 0 ? (
        <div className="py-12 text-center space-y-2 border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl p-6">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
          <p className="font-bold text-sm text-slate-700 dark:text-slate-300">
            No {statusFilter === 'all' ? '' : `${statusFilter} `}spot flags found
          </p>
          <p className="text-xs text-slate-500">
            Try switching the status or severity filter above.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {flags.map((item) => {
            const busyHere = actingId?.startsWith(`${item.id}:`);
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 p-4 space-y-3"
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    {item.thumbnail ? (
                      <img
                        loading="lazy"
                        decoding="async"
                        src={item.thumbnail}
                        alt={item.name}
                        className="w-16 h-16 rounded-xl object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
                      />
                    ) : (
                      <div className="w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                        <AlertTriangle className="w-5 h-5" />
                      </div>
                    )}

                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <h3 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </h3>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${severityBadge(item.severity)}`}>
                          {item.severity || 'unknown'}
                        </span>
                        {item.flag && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300">
                            {item.flag}
                          </span>
                        )}
                        {item.status && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase">
                            {item.status}
                          </span>
                        )}
                      </div>

                      <SpotCategoryBadges
                        category={item.category}
                        extraCategories={item.extra_categories}
                        size="xs"
                      />

                      {item.reason && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {item.reason}
                        </p>
                      )}

                      {item.suggested_extra && (
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                            <Sparkles className="w-3 h-3" />
                            <span>Suggested extra:</span>
                          </span>
                          <SpotCategoryBadge category={item.suggested_extra} size="xs" />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={Boolean(busyHere)}
                      onClick={() => void handleAction(item, 'apply')}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Apply</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyHere)}
                      onClick={() => void handleAction(item, 'dismiss')}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Dismiss</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyHere)}
                      onClick={() => void handleAction(item, 'hide')}
                      className="px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Hide</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyHere)}
                      onClick={() => void handleAction(item, 'unhide')}
                      className="px-3 py-1.5 rounded-xl border border-sky-200 dark:border-sky-900 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/30 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Unhide</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onEditCategories({
                          id: item.spot_id,
                          name: item.name,
                          category: item.category,
                          extra_categories: item.extra_categories,
                          thumbnail: item.thumbnail,
                        })
                      }
                      className="px-3 py-1.5 rounded-xl border border-purple-200 dark:border-purple-900 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/30 text-xs font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Tag className="w-3.5 h-3.5" />
                      <span>Edit Categories</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {(offset > 0 || flags.length >= PAGE_LIMIT) && (
        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={offset === 0 || loading}
            onClick={() => setOffset((o) => Math.max(0, o - PAGE_LIMIT))}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            Previous
          </button>
          <span className="text-[11px] font-bold text-slate-500">
            Showing {offset + 1}–{offset + flags.length}
          </span>
          <button
            type="button"
            disabled={flags.length < PAGE_LIMIT || loading}
            onClick={() => setOffset((o) => o + PAGE_LIMIT)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
};
