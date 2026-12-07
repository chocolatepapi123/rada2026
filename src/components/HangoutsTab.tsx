import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, X, Play, MapPin, Calendar, Trash2, EyeOff, Pencil, Loader2, ChevronLeft, ImagePlus, FileText, Camera, Images } from 'lucide-react';
import { RadaDatePicker } from './RadaPickers';
import { isSupportedVideoFile } from '../utils/mediaUtils';
import {
  Hangout,
  HangoutMedia,
  HANGOUT_LIMITS,
  getHangoutVideoSeconds,
  loadMyHangoutLimits,
  listHangouts,
  createHangout,
  updateHangout,
  publishHangout,
  unpublishHangout,
  deleteHangout,
  addHangoutMedia,
  removeHangoutMedia,
  checkHangoutFile,
} from '../lib/hangouts';

import { PlaceSearchInput } from './PlaceSearchInput';
import { buildGoogleMapsUrl, type PlaceSelection } from '../lib/photon';
import { hasRealCoords } from '../lib/spotRanking';

export interface HangoutSpotOption {
  id: number | string;
  title: string;
  neighborhood?: string;
  lat?: number;
  lng?: number;
  hasCoords?: boolean;
}

interface Props {
  userId: string;
  accent: string;
  showToast: (msg: string, options?: any) => void;
  spots?: HangoutSpotOption[];
}

type View = { kind: 'list' } | { kind: 'edit'; hangout: Hangout | null } | { kind: 'detail'; hangout: Hangout };

interface Pending { key: string; file: File; preview: string; isVideo: boolean }

const prettyDate = (d?: string | null) => {
  if (!d) return '';
  const t = new Date(d + 'T00:00:00');
  return isNaN(t.getTime()) ? '' : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

const Thumb: React.FC<{ h: Hangout; draft?: boolean }> = ({ h, draft }) => {
  const first = h.media[0];
  return (
    <div className="relative w-full aspect-square bg-slate-200 dark:bg-slate-800 overflow-hidden">
      {first ? (
        first.kind === 'video' ? (
          <video src={first.url + '#t=0.1'} muted playsInline preload="metadata" className="w-full h-full object-cover" />
        ) : (
          <img src={first.url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
        )
      ) : (
        <div className="w-full h-full flex items-center justify-center text-slate-400"><ImagePlus className="w-6 h-6" /></div>
      )}
      {first?.kind === 'video' && <Play className="absolute top-1.5 right-1.5 w-4 h-4 text-white drop-shadow" fill="white" />}
      {h.media.length > 1 && <span className="absolute bottom-1.5 right-1.5 text-[10px] font-black text-white bg-black/50 rounded-full px-1.5 py-0.5">{h.media.length}</span>}
      {draft && <span className="absolute top-1.5 left-1.5 text-[10px] font-black bg-white/90 text-slate-800 rounded-full px-2 py-0.5">Draft</span>}
    </div>
  );
};

export const HangoutsTab: React.FC<Props> = ({ userId, accent, showToast, spots = [] }) => {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [published, setPublished] = useState<Hangout[]>([]);
  const [drafts, setDrafts] = useState<Hangout[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDrafts, setShowDrafts] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [pub, dr] = await Promise.all([
      listHangouts(userId, { drafts: 'exclude' }),
      listHangouts(userId, { drafts: 'only' }),
    ]);
    setPublished(pub);
    setDrafts(dr);
    setLoading(false);
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  const back = async () => { setView({ kind: 'list' }); await load(); };

  if (view.kind === 'edit') {
    return <HangoutEditor userId={userId} accent={accent} showToast={showToast} spots={spots} hangout={view.hangout} onDone={back} />;
  }
  if (view.kind === 'detail') {
    return <Detail h={view.hangout} accent={accent} showToast={showToast} onBack={back} onEdit={() => setView({ kind: 'edit', hangout: view.hangout })} />;
  }

  const list = showDrafts ? drafts : published;
  return (
    <div className="px-4 pt-4 pb-6">
      <div className="flex items-center gap-2">
        <div className="flex p-1 rounded-full bg-slate-100 dark:bg-slate-800 text-[12px] font-bold">
          {([[false, `Posted ${published.length}`], [true, `Drafts ${drafts.length}`]] as [boolean, string][]).map(([v, label]) => (
            <button key={label} type="button" onClick={() => setShowDrafts(v)}
              className={`px-3 py-1.5 rounded-full cursor-pointer ${showDrafts === v ? 'bg-white dark:bg-[#1C1A1E] shadow-sm' : 'text-slate-500'}`}>{label}</button>
          ))}
        </div>
      </div>

      <button type="button" onClick={() => setView({ kind: 'edit', hangout: null })}
        className="mt-3 w-full min-h-[44px] py-3 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-[14px] font-black shadow-lg shadow-[#E0533C]/20 active:scale-[0.99] transition flex items-center justify-center gap-2 cursor-pointer">
        <Plus className="w-5 h-5" /> Add diary entry
      </button>

      {loading ? (
        <p className="text-[13px] text-slate-400 py-8 text-center">Loading…</p>
      ) : list.length === 0 ? (
        <div className="mt-4 rounded-3xl border border-dashed border-slate-200 dark:border-slate-800 bg-[#F8F8F6] dark:bg-[#1C1A1E] px-5 py-9 text-center space-y-2">
          <ImagePlus className="w-8 h-8 mx-auto text-[#E0533C]" />
          <p className="text-[13px] font-bold text-slate-700 dark:text-slate-200">
            {showDrafts ? 'No drafts yet' : 'Your travel & hangout diary'}
          </p>
          <p className="text-[12px] text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
            {showDrafts ? 'Anything you save as a draft stays private to you.' : 'Add photos or short videos from places you visited across Nairobi.'}
          </p>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-2xl overflow-hidden">
          {list.map((h) => (
            <button key={h.id} type="button" className="cursor-pointer rounded-xl overflow-hidden focus:outline-none focus:ring-2 focus:ring-[#E0533C]" onClick={() => setView(showDrafts ? { kind: 'edit', hangout: h } : { kind: 'detail', hangout: h })}>
              <Thumb h={h} draft={showDrafts} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------

const Detail: React.FC<{ h: Hangout; accent: string; showToast: Props['showToast']; onBack: () => void; onEdit: () => void }> = ({ h, accent, showToast, onBack, onEdit }) => {
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const run = async (fn: () => Promise<string | null>, ok: string) => {
    setBusy(true);
    const err = await fn();
    setBusy(false);
    if (err) showToast(err, { type: 'error' });
    else { showToast(ok); onBack(); }
  };
  return (
    <div className="pb-6">
      <button type="button" onClick={onBack} className="m-2 inline-flex items-center gap-1 text-[13px] font-bold cursor-pointer"><ChevronLeft className="w-5 h-5" /> Diary</button>
      <div className="flex overflow-x-auto snap-x snap-mandatory hide-scrollbar items-start">
        {h.media.map((m) => (
          <div key={m.id} className="snap-center shrink-0 w-full">
            {m.kind === 'video'
              ? <video src={m.url} controls playsInline preload="metadata" className="block w-full h-auto max-h-[70vh] object-cover" />
              : <img src={m.url} alt="" className="block w-full h-auto max-h-[70vh] object-cover" />}
          </div>
        ))}
      </div>
      {h.media.length > 1 && <p className="text-center text-[11px] text-slate-400 mt-1">Swipe for more ({h.media.length})</p>}
      <div className="px-4 mt-3 space-y-2">
        {h.caption && <p className="text-[15px] leading-snug">{h.caption}</p>}
        <div className="flex flex-wrap gap-2 text-[12px] font-semibold text-slate-600 dark:text-slate-300">
          {(h.spotTitle || h.placeName || h.area) && (
            h.placeLat != null && h.placeLng != null ? (
              <a
                href={buildGoogleMapsUrl(h.placeLat, h.placeLng)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
              >
                <MapPin className="w-3.5 h-3.5" style={{ color: accent }} />
                <span>{[h.spotTitle || h.placeName, h.area].filter(Boolean).join(' · ')}</span>
              </a>
            ) : (
              <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800">
                <MapPin className="w-3.5 h-3.5" style={{ color: accent }} />
                <span>{[h.spotTitle || h.placeName, h.area].filter(Boolean).join(' · ')}</span>
              </span>
            )
          )}
          {h.happenedOn && <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800"><Calendar className="w-3.5 h-3.5" style={{ color: accent }} />{prettyDate(h.happenedOn)}</span>}
        </div>
        <div className="grid grid-cols-3 gap-2 pt-3">
          <button type="button" disabled={busy} onClick={onEdit} className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"><Pencil className="w-4 h-4" />Edit</button>
          <button type="button" disabled={busy} onClick={() => run(() => unpublishHangout(h.id), 'Moved to drafts.')} className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"><EyeOff className="w-4 h-4" />Unpublish</button>
          <button type="button" disabled={busy} onClick={() => (confirmDel ? run(() => deleteHangout(h), 'Diary entry deleted.') : setConfirmDel(true))}
            className={`py-2.5 rounded-xl text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer ${confirmDel ? 'bg-red-600 text-white' : 'bg-red-500/10 text-red-600'}`}><Trash2 className="w-4 h-4" />{confirmDel ? 'Tap to confirm' : 'Delete'}</button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------

export interface HangoutEditorProps {
  userId: string;
  accent: string;
  showToast: Props['showToast'];
  spots?: HangoutSpotOption[];
  hangout: Hangout | null;
  initialSpot?: HangoutSpotOption | null;
  onDone: () => void;
}

export const HangoutEditor: React.FC<HangoutEditorProps> = ({
  userId,
  accent,
  showToast,
  spots = [],
  hangout,
  initialSpot = null,
  onDone,
}) => {
  const [step, setStep] = useState<1 | 2>(hangout ? 2 : 1);
  const [existing, setExisting] = useState<HangoutMedia[]>(hangout?.media || []);
  const [removed, setRemoved] = useState<HangoutMedia[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [current, setCurrent] = useState(0);
  const [videoSecs, setVideoSecs] = useState<number>(getHangoutVideoSeconds());
  useEffect(() => { loadMyHangoutLimits().then((l) => { if (l) setVideoSecs(l.videoSeconds); }); }, []);
  const [caption, setCaption] = useState(hangout?.caption || '');
  const [spotId, setSpotId] = useState<string | null>(() => {
    if (hangout?.spotId !== undefined) return hangout.spotId ?? null;
    return initialSpot?.id != null ? String(initialSpot.id) : null;
  });
  const [spotText, setSpotText] = useState(() => {
    if (hangout) return hangout.spotTitle || hangout.placeName || '';
    return initialSpot?.title || '';
  });
  const [area, setArea] = useState<string | null>(() => {
    if (hangout) return hangout.area ?? null;
    return initialSpot?.neighborhood || null;
  });
  const [placeName, setPlaceName] = useState<string | null>(() => {
    if (hangout) return hangout.placeName ?? null;
    if (initialSpot && hasRealCoords(initialSpot)) return initialSpot.title;
    return null;
  });
  const [placeLat, setPlaceLat] = useState<number | null>(() => {
    if (hangout) return hangout.placeLat ?? null;
    if (initialSpot && hasRealCoords(initialSpot)) return Number(initialSpot.lat);
    return null;
  });
  const [placeLng, setPlaceLng] = useState<number | null>(() => {
    if (hangout) return hangout.placeLng ?? null;
    if (initialSpot && hasRealCoords(initialSpot)) return Number(initialSpot.lng);
    return null;
  });
  const [placeOsmId, setPlaceOsmId] = useState<string | number | null>(hangout?.placeOsmId ?? null);
  const [selectedPlace, setSelectedPlace] = useState<PlaceSelection | null>(() => {
    if (!hangout?.spotId && hangout?.placeName && hangout?.placeLat != null && hangout?.placeLng != null) {
      return {
        name: hangout.placeName,
        subtitle: hangout.area || '',
        district: hangout.area || null,
        lat: hangout.placeLat,
        lng: hangout.placeLng,
        osm_id: hangout.placeOsmId ?? null,
      };
    }
    return null;
  });
  const [date, setDate] = useState(hangout?.happenedOn || new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState<string | null>(null);
  const libRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef<Pending[]>([]);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current.forEach((p) => URL.revokeObjectURL(p.preview)), []);

  type Slot = { key: string; url: string; isVideo: boolean; remove: () => void };
  const slots: Slot[] = [
    ...existing.map((m): Slot => ({ key: m.id, url: m.url, isVideo: m.kind === 'video', remove: () => { setExisting((x) => x.filter((y) => y.id !== m.id)); setRemoved((r) => [...r, m]); } })),
    ...pending.map((m): Slot => ({ key: m.key, url: m.preview, isVideo: m.isVideo, remove: () => { URL.revokeObjectURL(m.preview); setPending((x) => x.filter((y) => y.key !== m.key)); } })),
  ];
  const total = slots.length;
  const shown = slots[Math.min(current, Math.max(0, total - 1))];

  const pick = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      if (existing.length + pendingRef.current.length >= HANGOUT_LIMITS.maxMedia) { showToast(`Up to ${HANGOUT_LIMITS.maxMedia} photos or videos.`, { type: 'error' }); break; }
      const problem = await checkHangoutFile(f);
      if (problem) { showToast(problem, { type: 'error' }); continue; }
      const item: Pending = { key: `${Date.now()}-${Math.random()}`, file: f, preview: URL.createObjectURL(f), isVideo: isSupportedVideoFile(f) };
      setPending((p) => [...p, item]);
    }
    if (libRef.current) libRef.current.value = '';
    if (camRef.current) camRef.current.value = '';
  };

  const spotQuery = spotText.trim().toLowerCase();
  const matches = spotQuery.length >= 2 && !spotId && !selectedPlace
    ? spots.filter((s) => s.title.toLowerCase().includes(spotQuery) || (s.neighborhood || '').toLowerCase().includes(spotQuery)).slice(0, 6)
    : [];

  const todayIso = new Date().toISOString().slice(0, 10);
  const yIso = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const save = async (publish: boolean) => {
    if (publish && total === 0) { showToast('Add at least one photo or video first.', { type: 'error' }); setStep(1); return; }
    if (!publish && total === 0 && !caption.trim() && !spotText.trim()) { showToast('Add something first.', { type: 'error' }); return; }
    setBusy(publish ? 'Sharing…' : 'Saving…');
    try {
      const resolvedSpotTitle = spotId ? (spotText.trim() || null) : (!placeName && spotText.trim() ? spotText.trim() : null);
      const fields = {
        caption,
        spotId,
        spotTitle: resolvedSpotTitle,
        placeName,
        placeLat,
        placeLng,
        placeOsmId,
        area,
        happenedOn: date || null,
      };
      let id = hangout?.id;
      if (!id) {
        const r = await createHangout(userId, { ...fields, status: 'draft' });
        if (!r.hangout) { showToast(r.error || 'Could not save.', { type: 'error' }); return; }
        id = r.hangout.id;
      } else {
        const err = await updateHangout(id, fields);
        if (err) { showToast(err, { type: 'error' }); return; }
      }
      for (const m of removed) await removeHangoutMedia(m);
      let pos = existing.length;
      let failed = 0;
      for (let i = 0; i < pending.length; i++) {
        setBusy(`Uploading ${i + 1} of ${pending.length}…`);
        const r = await addHangoutMedia(userId, id, pending[i].file, pos);
        if (r.error) { failed++; showToast(r.error, { type: 'error' }); } else pos++;
      }
      if (publish) {
        const err = await publishHangout(id);
        if (err) { showToast(err, { type: 'error' }); return; }
        showToast(failed ? 'Published (some files did not upload).' : 'Diary entry published.');
      } else {
        showToast(failed ? 'Saved as draft (some files did not upload).' : 'Saved as draft.');
      }
      onDone();
    } finally {
      setBusy(null);
    }
  };

  const hiddenInputs = (
    <>
      <input ref={libRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={(e) => pick(e.target.files)} />
      <input ref={camRef} type="file" accept="image/*,video/*" capture="environment" className="hidden" onChange={(e) => pick(e.target.files)} />
    </>
  );

  const chip = (active: boolean) => `px-3.5 py-2 rounded-full text-[12px] font-bold cursor-pointer ${active ? 'text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'}`;

  const ui = (
    <div className="fixed inset-0 z-[90] bg-[#F8F8F6] dark:bg-[#121113] text-slate-900 dark:text-slate-100 flex flex-col animate-in fade-in duration-200">
      {/* Header */}
      <div className="shrink-0 px-3 py-2 flex items-center bg-white/95 dark:bg-[#1C1A1E]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.5rem)' }}>
        <button type="button" disabled={!!busy} aria-label={step === 2 && !hangout ? 'Back' : 'Close'}
          onClick={() => (step === 2 && !hangout ? setStep(1) : onDone())}
          className="w-11 h-11 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer">
          {step === 2 && !hangout ? <ChevronLeft className="w-6 h-6" /> : <X className="w-6 h-6" />}
        </button>
        <p className="flex-1 text-center text-[16px] font-black tracking-tight">{hangout ? 'Edit diary entry' : step === 1 ? 'New diary entry' : 'Diary details'}</p>
        {step === 1 ? (
          <button type="button" disabled={total === 0} onClick={() => setStep(2)} className="px-4 h-11 text-[14px] font-black text-[#E0533C] disabled:opacity-30 cursor-pointer">Next</button>
        ) : (
          <span className="w-14" />
        )}
      </div>

      {step === 1 ? (
        <div className="flex-1 overflow-y-auto pb-6">
          {total === 0 ? (
            <div className="px-5 pt-6 max-w-md mx-auto">
              <div className="rounded-3xl p-6 text-center bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800 shadow-xs">
                <div className="w-14 h-14 rounded-2xl bg-[#E0533C]/10 text-[#E0533C] mx-auto flex items-center justify-center">
                  <ImagePlus className="w-7 h-7" />
                </div>
                <p className="mt-3 text-[17px] font-black">Add a diary entry</p>
                <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400">Photos or short videos from places you visited. Keep your personal RADAA trail and link spots you loved.</p>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <button type="button" onClick={() => libRef.current?.click()} className="min-h-[88px] py-4 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-[14px] font-black shadow-lg shadow-[#E0533C]/20 flex flex-col items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition">
                  <Images className="w-6 h-6" /> Library
                </button>
                <button type="button" onClick={() => camRef.current?.click()} className="min-h-[88px] py-4 rounded-2xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-[14px] font-black flex flex-col items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition">
                  <Camera className="w-6 h-6 text-[#E0533C]" /> Camera
                </button>
              </div>
              <p className="mt-3 text-center text-[11px] text-slate-400">Up to {HANGOUT_LIMITS.maxMedia} files (JPG, PNG, WebP, HEIC, GIF, MP4/MOV). Videos up to {videoSecs}s.</p>
            </div>
          ) : (
            <>
              {/* Big preview, 4:5 like a feed post */}
              <div className="relative w-full bg-slate-100 dark:bg-slate-900 overflow-hidden" style={{ aspectRatio: '4 / 5', maxHeight: '58vh' }}>
                {shown && (shown.isVideo
                  ? <video key={shown.key} src={shown.url + '#t=0.1'} controls playsInline preload="metadata" className="absolute inset-0 w-full h-full object-cover" />
                  : <img key={shown.key} src={shown.url} alt="" className="absolute inset-0 w-full h-full object-cover" />)}
                {shown && (
                  <button type="button" aria-label="Remove this one" onClick={() => { shown.remove(); setCurrent(0); }}
                    className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"><Trash2 className="w-4 h-4" /></button>
                )}
                <span className="absolute bottom-3 right-3 text-[11px] font-black text-white bg-black/55 rounded-full px-2.5 py-1">{Math.min(current, total - 1) + 1}/{total}</span>
              </div>

              {/* Thumbnail strip */}
              <div className="mt-3 px-4 flex gap-2 overflow-x-auto hide-scrollbar">
                {slots.map((sl, i) => (
                  <button key={sl.key} type="button" onClick={() => setCurrent(i)}
                    className="relative shrink-0 w-16 h-16 rounded-xl overflow-hidden cursor-pointer"
                    style={i === Math.min(current, total - 1) ? { boxShadow: `0 0 0 2.5px ${accent}` } : { opacity: 0.75 }}>
                    {sl.isVideo ? <video src={sl.url + '#t=0.1'} muted playsInline preload="metadata" className="w-full h-full object-cover" /> : <img src={sl.url} alt="" className="w-full h-full object-cover" />}
                    {sl.isVideo && <Play className="absolute bottom-1 left-1 w-3.5 h-3.5 text-white" fill="white" />}
                  </button>
                ))}
                {total < HANGOUT_LIMITS.maxMedia && (
                  <>
                    <button type="button" onClick={() => libRef.current?.click()} className="shrink-0 w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center cursor-pointer" aria-label="Add from library"><Plus className="w-6 h-6" style={{ color: accent }} /></button>
                    <button type="button" onClick={() => camRef.current?.click()} className="shrink-0 w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center cursor-pointer" aria-label="Take photo or video"><Camera className="w-5 h-5" style={{ color: accent }} /></button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto pb-4">
            {/* thumb + caption, like a new post */}
            <div className="px-4 pt-2 flex gap-3">
              <button type="button" onClick={() => setStep(1)} className="relative shrink-0 w-20 h-24 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-800 cursor-pointer" aria-label="Change photos">
                {slots[0] && (slots[0].isVideo ? <video src={slots[0].url + '#t=0.1'} muted playsInline preload="metadata" className="w-full h-full object-cover" /> : <img src={slots[0].url} alt="" className="w-full h-full object-cover" />)}
                {total > 1 && <span className="absolute bottom-1 right-1 text-[10px] font-black text-white bg-black/55 rounded-full px-1.5 py-0.5">{total}</span>}
                {total === 0 && <ImagePlus className="w-6 h-6 m-auto text-slate-400" />}
              </button>
              <div className="flex-1 min-w-0">
                <textarea value={caption} onChange={(e) => setCaption(e.target.value.slice(0, HANGOUT_LIMITS.maxCaption))} rows={4} placeholder="Write about this moment. What was the vibe?"
                  className="w-full bg-transparent text-[15px] focus:outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400 resize-none" />
                <p className="text-right text-[11px] text-slate-400">{caption.length}/{HANGOUT_LIMITS.maxCaption}</p>
              </div>
            </div>

            <div className="mx-4 mt-2 border-t border-slate-100 dark:border-slate-800" />

            {/* Spot / Place */}
            <div className="px-4 pt-4 relative">
              <p className="text-[13px] font-black flex items-center gap-1.5 mb-2">
                <MapPin className="w-4 h-4" style={{ color: accent }} />
                <span>Where was it?</span>
                <span className="text-[11px] font-semibold text-slate-400">· Optional</span>
              </p>
              <PlaceSearchInput
                value={spotText}
                onValueChange={(next) => setSpotText(next)}
                selectedPlace={selectedPlace}
                hasExternalSelection={Boolean(spotId)}
                accent={accent}
                placeholder="Search a RADAA spot or any place"
                inputClassName="w-full pl-10 pr-9 py-3 text-[14px] rounded-xl bg-slate-100 dark:bg-slate-800 focus:outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                topSectionTitle="RADAA spots"
                topSectionItems={matches.map((sp) => ({
                  id: sp.id,
                  title: sp.title,
                  subtitle: sp.neighborhood || null,
                  lat: sp.lat,
                  lng: sp.lng,
                }))}
                onSelectTopItem={(item) => {
                  const sp = spots.find((s) => String(s.id) === String(item.id));
                  setSpotId(String(item.id));
                  setSpotText(item.title);
                  setArea(sp?.neighborhood || item.subtitle || null);
                  setSelectedPlace(null);
                  if (sp && hasRealCoords(sp)) {
                    setPlaceName(sp.title);
                    setPlaceLat(Number(sp.lat));
                    setPlaceLng(Number(sp.lng));
                    setPlaceOsmId(null);
                  } else {
                    setPlaceName(null);
                    setPlaceLat(null);
                    setPlaceLng(null);
                    setPlaceOsmId(null);
                  }
                }}
                onSelectPlace={(place) => {
                  setSpotId(null);
                  setSpotText(place.name);
                  setSelectedPlace(place);
                  setPlaceName(place.name);
                  setPlaceLat(place.lat);
                  setPlaceLng(place.lng);
                  setPlaceOsmId(place.osm_id ?? null);
                  setArea(place.district || place.subtitle || place.name);
                }}
                onClearSelection={() => {
                  setSpotId(null);
                  setSelectedPlace(null);
                  setPlaceName(null);
                  setPlaceLat(null);
                  setPlaceLng(null);
                  setPlaceOsmId(null);
                  setArea(null);
                }}
                onError={(msg) => showToast(msg, { type: 'error' })}
                emptyHint={
                  !spotId && !selectedPlace && spotText.trim() ? (
                    <p className="mt-1.5 text-[11px] text-slate-400">Pick a place from the list to pin it to the map.</p>
                  ) : null
                }
              />
              {spotId && (
                <p className="mt-1.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                  {placeLat != null && placeLng != null
                    ? `Pinned to map · RADAA spot${area ? ` in ${area}` : ''}`
                    : `Linked to RADAA spot${area ? ` in ${area}` : ''}`}
                </p>
              )}
              {!spotId && selectedPlace && (
                <p className="mt-1.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                  Pinned to map{area ? ` · ${area}` : ''}
                </p>
              )}
            </div>

            {/* Date */}
            <div className="px-4 pt-5">
              <p className="text-[13px] font-black flex items-center gap-1.5"><Calendar className="w-4 h-4" style={{ color: accent }} /> When?</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setDate(todayIso)} className={chip(date === todayIso)} style={date === todayIso ? { background: accent } : undefined}>Today</button>
                <button type="button" onClick={() => setDate(yIso)} className={chip(date === yIso)} style={date === yIso ? { background: accent } : undefined}>Yesterday</button>
                <RadaDatePicker
                  ariaLabel="Entry date"
                  value={date}
                  max={todayIso}
                  onChange={setDate}
                  className="min-w-[175px]"
                  buttonClassName="rounded-full py-2 text-[12px] bg-slate-100 dark:bg-slate-800 border-transparent"
                />
              </div>
            </div>

            <p className="px-4 mt-5 text-[11px] text-slate-400">Your RADAA diary entries have no likes, comments, or replies.</p>
          </div>

          {/* Bottom bar */}
          <div className="shrink-0 px-4 pt-3 bg-white dark:bg-[#1C1A1E] border-t border-slate-200/80 dark:border-slate-800" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 0.75rem)' }}>
            {busy && <p className="mb-2 text-center text-[12px] text-slate-500 flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{busy}</p>}
            <div className="grid grid-cols-5 gap-2">
              <button type="button" disabled={!!busy} onClick={() => save(false)} className="col-span-2 min-h-[44px] py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-[13px] font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"><FileText className="w-4 h-4" />Save draft</button>
              <button type="button" disabled={!!busy} onClick={() => save(true)} className="col-span-3 min-h-[44px] py-3 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-[14px] font-black shadow-lg shadow-[#E0533C]/20 cursor-pointer disabled:opacity-50">Publish to diary</button>
            </div>
          </div>
        </>
      )}
      {hiddenInputs}
    </div>
  );

  return createPortal(ui, document.body);
};
