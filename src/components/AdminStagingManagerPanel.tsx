import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Compass,
  Download,
  Eye,
  FlaskConical,
  Loader2,
  MapPin,
  MessageSquare,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { STAGING_CONTENT_TYPES, type StagingContentType } from '../lib/appEnv';
import {
  countStagedRecords,
  getStagedGroups,
  getStagingSnapshot,
  loadStagingStore,
  parseStagingImportJson,
  serializeStagingExport,
  STAGING_CONTENT_UPDATED_EVENT,
  stageDiscardRecord,
  stageImportDocument,
  stageUpsertRecord,
  type StagingRecord,
  type StagingSnapshot,
} from '../lib/stagingStore';
import type { ToastOptions } from './Toast.tsx';

interface Props {
  showToast?: (message: string, options?: ToastOptions) => void;
  currentUserEmail?: string;
}

const GROUP_META: Record<
  StagingContentType,
  { label: string; icon: React.ReactNode; titleOf: (d: any, id: string) => string; subOf: (d: any) => string }
> = {
  spots: {
    label: 'Spots',
    icon: <MapPin className="w-4 h-4 text-[#FD550A]" />,
    titleOf: (d, id) => String(d?.title || d?.name || id),
    subOf: (d) => [d?.category, d?.neighborhood || d?.address].filter(Boolean).join(' · ') || 'Spot record',
  },
  events: {
    label: 'Events',
    icon: <Calendar className="w-4 h-4 text-[#FD550A]" />,
    titleOf: (d, id) => String(d?.title || id),
    subOf: (d) => [d?.date, d?.location].filter(Boolean).join(' · ') || 'Event record',
  },
  ynmCollections: {
    label: 'Your Next Move',
    icon: <Compass className="w-4 h-4 text-[#FD550A]" />,
    titleOf: (d, id) => String(d?.title || id),
    subOf: (d) =>
      [d?.week_start ? `Week ${d.week_start}` : null, d?.dow ? `Day ${d.dow}` : null, d?.position ? `#${d.position}` : null]
        .filter(Boolean)
        .join(' · ') || 'Collection',
  },
  asks: {
    label: 'Radas / Posts',
    icon: <MessageSquare className="w-4 h-4 text-[#FD550A]" />,
    titleOf: (d, id) => String(d?.body || id).slice(0, 72),
    subOf: (d) => [d?.area, d?.place_name].filter(Boolean).join(' · ') || 'Rada post',
  },
  outings: {
    label: 'Outings',
    icon: <Users className="w-4 h-4 text-[#FD550A]" />,
    titleOf: (d, id) => String(d?.spotTitle || d?.description || id),
    subOf: (d) => [d?.date, d?.time, d?.spotAddress].filter(Boolean).join(' · ') || 'Outing plan',
  },
};

function statusBadgeCls(status: StagingRecord['status']): string {
  if (status === 'new') {
    return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800';
  }
  if (status === 'edited') {
    return 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800';
  }
  return 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800';
}

function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminStagingManagerPanel: React.FC<Props> = ({ showToast, currentUserEmail }) => {
  const toast = useCallback((m: string, o?: ToastOptions) => showToast?.(m, o), [showToast]);
  const [snap, setSnap] = useState<StagingSnapshot>(() => getStagingSnapshot());
  const [busy, setBusy] = useState(false);
  const [filterType, setFilterType] = useState<'all' | StagingContentType>('all');
  const [previewRec, setPreviewRec] = useState<StagingRecord | null>(null);
  const [editingRec, setEditingRec] = useState<StagingRecord | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editNote, setEditNote] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<StagingSnapshot>).detail;
      if (detail) setSnap(detail);
      else setSnap(getStagingSnapshot());
    };
    window.addEventListener(STAGING_CONTENT_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(STAGING_CONTENT_UPDATED_EVENT, onUpdated);
  }, []);

  const reload = async () => {
    setBusy(true);
    try {
      const next = await loadStagingStore(true);
      setSnap(next);
      if (next.mode === 'error') {
        toast(next.error || 'Could not load staging content.', { type: 'error' });
      } else {
        toast('Staging content reloaded.', { type: 'info' });
      }
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => countStagedRecords(snap.doc), [snap.doc]);
  const groups = useMemo(() => getStagedGroups(snap.doc), [snap.doc]);

  const handleExport = () => {
    try {
      const json = serializeStagingExport(snap.doc);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `radaa-staging-content-rev${snap.doc.revision || 0}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Exported staging content JSON.', { type: 'success' });
    } catch (e: any) {
      toast(e?.message || 'Could not export staging JSON.', { type: 'error' });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = parseStagingImportJson(text);
      if (!parsed.doc) {
        toast(parsed.error || 'Invalid staging JSON file.', { type: 'error' });
        return;
      }
      const next = await stageImportDocument(parsed.doc, { actor: currentUserEmail || null });
      setSnap(next);
      toast('Imported staging JSON into staging store (production untouched).', { type: 'success' });
    } catch (err: any) {
      toast(err?.message || 'Import failed.', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async (rec: StagingRecord) => {
    setBusy(true);
    try {
      await stageDiscardRecord(rec.type, rec.id, { actor: currentUserEmail || null });
      toast(
        rec.status === 'new'
          ? 'Removed staged item.'
          : 'Discarded staging change. Underlying production record restored on staging.',
        { type: 'info' }
      );
    } catch (err: any) {
      toast(err?.message || 'Could not discard staging item.', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (rec: StagingRecord) => {
    const d = rec.data || {};
    setEditingRec(rec);
    setEditTitle(String(d.title ?? d.spotTitle ?? d.name ?? ''));
    setEditDesc(String(d.description ?? d.body ?? ''));
    setEditNote(rec.note || '');
  };

  const saveEdit = async () => {
    if (!editingRec) return;
    setBusy(true);
    try {
      const base = editingRec.data || { id: editingRec.id };
      const updated = { ...base };
      if (editingRec.type === 'asks') {
        updated.body = editDesc;
      } else if (editingRec.type === 'outings') {
        updated.spotTitle = editTitle || updated.spotTitle;
        updated.description = editDesc;
      } else {
        updated.title = editTitle || updated.title;
        updated.description = editDesc;
      }
      await stageUpsertRecord(editingRec.type, updated, {
        isNew: editingRec.status === 'new',
        note: editNote.trim() || undefined,
        actor: currentUserEmail || null,
      });
      setEditingRec(null);
      toast('Updated staged record (NOT published to live RADAA).', { type: 'success' });
    } catch (err: any) {
      toast(err?.message || 'Failed to update staged record.', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const visibleTypes = filterType === 'all' ? STAGING_CONTENT_TYPES : [filterType];

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shrink-0">
              <FlaskConical className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-black text-slate-900 dark:text-white">Staging Content Manager</h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border border-amber-400 bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200">
                  {snap.mode === 'github'
                    ? `GitHub · ${snap.branch || 'development'}`
                    : snap.mode === 'local-only'
                    ? 'Device Only'
                    : snap.mode === 'error'
                    ? 'Store Unavailable'
                    : 'Disabled'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                {counts.total} staged item{counts.total === 1 ? '' : 's'} · rev {snap.doc.revision || 0} · last saved {fmtDate(snap.doc.updatedAt)}
              </p>
              <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-1 font-semibold">
                Preview-only staging overlay. Promote to Live is intentionally disabled — nothing here modifies live RADAA production data.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input ref={fileInputRef} type="file" accept="application/json,.json" className="hidden" onChange={handleImportFile} />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import JSON</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleExport}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void reload()}
              className="px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>Reload</span>
            </button>
          </div>
        </div>

        {snap.error && (
          <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-2.5 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{snap.error}</span>
          </div>
        )}

        {snap.mode === 'local-only' && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-white/70 dark:bg-slate-900/60 p-2.5 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Changes are currently stored only on this browser. Configure the Netlify staging function and GitHub environment variables to persist to the development branch.</span>
          </div>
        )}
      </div>

      {/* Type filter */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setFilterType('all')}
          className={`px-3 py-1.5 rounded-full text-xs font-bold border whitespace-nowrap cursor-pointer ${
            filterType === 'all'
              ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
              : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          All ({counts.total})
        </button>
        {STAGING_CONTENT_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            onClick={() => setFilterType(type)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border whitespace-nowrap cursor-pointer ${
              filterType === type
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {GROUP_META[type].label} ({counts.byType[type]})
          </button>
        ))}
      </div>

      {/* Grouped lists */}
      <div className="space-y-4">
        {visibleTypes.map((type) => {
          const meta = GROUP_META[type];
          const items = groups[type];
          return (
            <div key={type} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  {meta.icon}
                  <span>{meta.label}</span>
                </div>
                <span className="text-[11px] font-bold text-slate-500">{items.length}</span>
              </div>

              {items.length === 0 ? (
                <p className="px-4 py-4 text-xs text-slate-500">No staged {meta.label.toLowerCase()} yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((rec) => (
                    <div key={rec.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${statusBadgeCls(rec.status)}`}>
                            {rec.status}
                          </span>
                          <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {meta.titleOf(rec.data, rec.id)}
                          </p>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {meta.subOf(rec.data)} · Updated {fmtDate(rec.updatedAt)}
                        </p>
                        {rec.note && (
                          <p className="text-[11px] text-slate-500 italic mt-0.5">{rec.note}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPreviewRec(rec)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>
                        {rec.status !== 'deleted' && (
                          <button
                            type="button"
                            onClick={() => openEdit(rec)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDiscard(rec)}
                          className="px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-bold flex items-center gap-1 cursor-pointer hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{rec.status === 'new' ? 'Delete' : 'Discard'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Preview Modal */}
      {previewRec && (
        <div className="fixed inset-0 z-[150] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[85vh] overflow-hidden rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${statusBadgeCls(previewRec.status)}`}>
                  {previewRec.status}
                </span>
                <p className="text-sm font-black truncate">{previewRec.id}</p>
              </div>
              <button type="button" onClick={() => setPreviewRec(null)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto">
              <pre className="text-[11px] bg-slate-50 dark:bg-slate-900 p-3 rounded-xl overflow-x-auto border border-slate-200 dark:border-slate-800 whitespace-pre-wrap break-words">
                {JSON.stringify(previewRec, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Inline Edit Modal */}
      {editingRec && (
        <div className="fixed inset-0 z-[150] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black">Edit staged {GROUP_META[editingRec.type].label.toLowerCase()}</h3>
              <button type="button" onClick={() => setEditingRec(null)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {editingRec.type !== 'asks' && (
              <label className="block space-y-1">
                <span className="text-[11px] font-bold uppercase text-slate-500">Title</span>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="text-[11px] font-bold uppercase text-slate-500">
                {editingRec.type === 'asks' ? 'Body' : 'Description'}
              </span>
              <textarea
                rows={4}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-bold uppercase text-slate-500">Staging Note (optional)</span>
              <input
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="e.g. QA preview copy"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#FD550A]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingRec(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveEdit()}
                className="px-4 py-2 rounded-xl bg-[#FD550A] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Stage Save</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
