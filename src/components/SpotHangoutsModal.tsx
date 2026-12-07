import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CalendarHeart,
  Camera,
  ChevronRight,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Play,
  Plus,
  User,
  X,
} from 'lucide-react';
import type { OutingPlan, SpotItem, UserProfile } from '../types.ts';
import {
  listSpotDiaryEntries,
  type HangoutMedia,
  type SpotDiaryAuthor,
  type SpotDiaryEntry,
} from '../lib/hangouts.ts';
import { onBlockedChanged } from '../lib/safety.ts';
import { buildGoogleMapsUrl } from '../lib/photon.ts';
import { getSpotCategoryIds } from '../lib/spotCategories.ts';
import { SpotCategoryPlaceholder } from './OutsidePlacesSection.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { HangoutEditor } from './HangoutsTab.tsx';

interface SpotHangoutsModalProps {
  spot: SpotItem;
  onClose: () => void;
  currentUserId?: string | null;
  isUserSignedIn: boolean;
  onRequireAuth: (actionName: string, actionCallback: () => void) => void;
  onViewUserProfile: (profile: UserProfile) => void;
  onPlanDateAtSpot?: (spot: SpotItem) => void;
  spots?: SpotItem[];
  onUpdateAttendeeStatus?: (
    outingId: string,
    attendeeId: string,
    status: 'approved' | 'declined'
  ) => Promise<void>;
  onOpenOutingChat?: (outing: OutingPlan) => Promise<void>;
  showToast: (msg: string, options?: any) => void;
  onRefreshOutings?: () => void;
  onDiaryChanged?: () => void;
}

const ACCENT = '#E0533C';

function formatDiaryDate(iso?: string | null): string {
  if (!iso) return '';
  try {
    const raw = iso.length <= 10 ? `${iso}T00:00:00Z` : iso;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-KE', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    return '';
  }
}

function toUserProfileStub(author: SpotDiaryAuthor): UserProfile {
  const cleanHandle = author.handle.startsWith('@') ? author.handle : `@${author.handle || 'member'}`;
  const username = cleanHandle.replace(/^@/, '');
  return {
    id: author.id,
    name: author.name || cleanHandle,
    username,
    handle: cleanHandle,
    avatar: author.avatar || '',
    bio: '',
    loc: 'Nairobi',
    vibes: ['Social'],
    is_verified: Boolean(author.verified),
  };
}

const DiaryMediaSlide: React.FC<{
  media: HangoutMedia;
  alt: string;
  className?: string;
  controls?: boolean;
}> = ({ media, alt, className = 'w-full h-full object-cover', controls = false }) => {
  const [failed, setFailed] = useState(false);

  if (failed || !media.url) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-orange-50 via-[#F8F6F2] to-amber-50 dark:from-[#231B1A] dark:via-[#1C1A1E] dark:to-[#221E18] text-slate-500 dark:text-slate-400 p-6 text-center">
        <ImageIcon className="w-7 h-7 text-[#E0533C]/70" />
        <span className="text-xs font-semibold">Diary media unavailable</span>
      </div>
    );
  }

  if (media.kind === 'video') {
    return (
      <video
        src={controls ? media.url : `${media.url}#t=0.1`}
        controls={controls}
        muted={!controls}
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        className={className}
      />
    );
  }

  return (
    <img
      src={media.url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const SpotHangoutsModal: React.FC<SpotHangoutsModalProps> = ({
  spot,
  onClose,
  currentUserId,
  isUserSignedIn,
  onRequireAuth,
  onViewUserProfile,
  onPlanDateAtSpot,
  spots = [],
  showToast,
  onDiaryChanged,
}) => {
  const spotHeroImg = (spot.images && spot.images[0]) || spot.img || '';
  const primaryCat = getSpotCategoryIds(spot)[0] || spot.category;

  const [entries, setEntries] = useState<SpotDiaryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requiresSignIn, setRequiresSignIn] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<SpotDiaryEntry | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  const loadEntries = useCallback(
    async (offset = 0, reset = true) => {
      if (reset) {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const page = await listSpotDiaryEntries({
          spotId: spot.id,
          limit: 12,
          offset,
        });
        setEntries((prev) => (reset ? page.items : [...prev, ...page.items]));
        setHasMore(page.hasMore);
        setError(page.error);
        setRequiresSignIn(Boolean(page.requiresSignIn));
      } catch (err: any) {
        setError(err?.message || 'Could not load diary moments for this spot.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [spot.id]
  );

  useEffect(() => {
    void loadEntries(0, true);
  }, [loadEntries]);

  useEffect(() => {
    return onBlockedChanged(() => {
      void loadEntries(0, true);
    });
  }, [loadEntries]);

  const openAddDiary = () => {
    onRequireAuth('share a diary moment at this spot', () => {
      setEditorOpen(true);
    });
  };

  const spotOptions = spots.map((sp) => ({
    id: sp.id,
    title: sp.title,
    neighborhood: sp.neighborhood,
    lat: sp.lat,
    lng: sp.lng,
    hasCoords: typeof sp.lat === 'number' && typeof sp.lng === 'number',
  }));

  if (editorOpen && currentUserId) {
    return (
      <HangoutEditor
        userId={currentUserId}
        accent={ACCENT}
        showToast={showToast}
        spots={spotOptions}
        hangout={null}
        initialSpot={{
          id: spot.id,
          title: spot.title,
          neighborhood: spot.neighborhood,
          lat: spot.lat,
          lng: spot.lng,
          hasCoords: typeof spot.lat === 'number' && typeof spot.lng === 'number',
        }}
        onDone={() => {
          setEditorOpen(false);
          void loadEntries(0, true);
          onDiaryChanged?.();
        }}
      />
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Hangouts at ${spot.title}`}
      className="fixed inset-0 z-[80] bg-[#FBFBF9] dark:bg-[#121113] text-slate-900 dark:text-slate-100 flex flex-col overflow-y-auto animate-in fade-in duration-150"
    >
      {/* Sticky Warm Header */}
      <header
        className="sticky top-0 z-20 bg-white/85 dark:bg-[#121113]/85 backdrop-blur-md border-b border-slate-200/70 dark:border-slate-800/80"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="max-w-3xl mx-auto w-full px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to spot"
              className="w-11 h-11 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer transition active:scale-95"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            {spotHeroImg ? (
              <img
                src={spotHeroImg}
                alt={spot.title}
                referrerPolicy="no-referrer"
                className="w-10 h-10 rounded-xl object-cover shrink-0 border border-slate-200/80 dark:border-slate-800"
              />
            ) : (
              <SpotCategoryPlaceholder category={primaryCat} compact className="w-10 h-10 rounded-xl shrink-0" />
            )}

            <div className="min-w-0">
              <p className="text-[11px] font-bold text-[#E0533C] truncate">
                Spot diary
              </p>
              <h2 className="font-black text-[15px] leading-tight text-slate-900 dark:text-white truncate">
                {spot.title}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={openAddDiary}
            className="min-h-[40px] px-3.5 py-2 rounded-2xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black shadow-sm shadow-[#E0533C]/20 transition active:scale-[0.98] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add diary</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-3xl mx-auto w-full px-4 pt-4 pb-24 flex-1 space-y-5">
        {/* Quiet Editorial Intro */}
        <div className="pb-3 border-b border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-baseline justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-lg font-black tracking-tight text-slate-900 dark:text-white text-balance">
              Hangouts at {spot.title}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {loading
                ? 'Loading diary moments...'
                : `${entries.length} ${entries.length === 1 ? 'moment' : 'moments'} shared here${
                    spot.neighborhood ? ` · ${spot.neighborhood}` : ''
                  }`}
            </p>
          </div>
          {!loading && entries.length > 0 && (
            <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 tabular-nums">
              Diary feed · Photos &amp; clips
            </span>
          )}
        </div>

        {/* Feed States */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[0, 1].map((idx) => (
              <div
                key={idx}
                className="rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800 overflow-hidden animate-pulse"
              >
                <div className="p-4 flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-800" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-3 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                    <div className="h-2.5 w-20 rounded bg-slate-100 dark:bg-slate-800/60" />
                  </div>
                </div>
                <div className="aspect-[4/5] bg-slate-100 dark:bg-slate-800/70" />
                <div className="p-4 space-y-2">
                  <div className="h-3 w-4/5 rounded bg-slate-200 dark:bg-slate-800" />
                  <div className="h-3 w-1/2 rounded bg-slate-100 dark:bg-slate-800/60" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-6 rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800 text-center space-y-3">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{error}</p>
            <button
              type="button"
              onClick={() => void loadEntries(0, true)}
              className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black cursor-pointer transition"
            >
              Try again
            </button>
          </div>
        ) : entries.length === 0 && (requiresSignIn || !isUserSignedIn) ? (
          <div className="py-10 px-6 rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800 text-center space-y-3.5 max-w-md mx-auto">
            <div className="w-12 h-12 rounded-2xl bg-[#E0533C]/10 text-[#E0533C] flex items-center justify-center mx-auto">
              <Camera className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="font-black text-base text-slate-900 dark:text-white">
                See diary moments at {spot.title}
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Sign in to browse photos and clips people tagged at this spot, or post your own visit.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onRequireAuth('view diary moments at this spot', () => {
                  void loadEntries(0, true);
                })
              }
              className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-xs font-black shadow-md shadow-[#E0533C]/20 cursor-pointer transition active:scale-[0.98]"
            >
              Sign in to view diary
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div className="py-12 px-6 rounded-3xl bg-white dark:bg-[#1C1A1E] border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-3.5 max-w-md mx-auto">
            <div className="w-12 h-12 rounded-2xl bg-[#E0533C]/10 text-[#E0533C] flex items-center justify-center mx-auto">
              <Camera className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="font-black text-base text-slate-900 dark:text-white">
                No diary moments tagged here yet
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Been to {spot.title}? Share a photo or short clip in your diary and tag this spot so others can feel the vibe.
              </p>
            </div>
            <button
              type="button"
              onClick={openAddDiary}
              className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-xs font-black shadow-md shadow-[#E0533C]/20 inline-flex items-center gap-1.5 cursor-pointer transition active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" />
              <span>Share first diary moment</span>
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {entries.map((entry) => {
                const whenText = formatDiaryDate(entry.happenedOn || entry.publishedAt || entry.createdAt);
                const whereText = entry.area || entry.spotTitle || spot.neighborhood || '';
                const firstMedia = entry.media[0];

                return (
                  <article
                    key={entry.id}
                    className="rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-slate-800/90 overflow-hidden shadow-xs flex flex-col"
                  >
                    {/* Author Row */}
                    <div className="px-4 py-3 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onViewUserProfile(toUserProfileStub(entry.author))}
                        className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group min-h-[40px]"
                      >
                        <div className="w-9 h-9 rounded-full bg-orange-100/80 dark:bg-orange-950/50 overflow-hidden flex items-center justify-center text-xs font-black text-[#E0533C] shrink-0">
                          {entry.author.avatar ? (
                            <img
                              src={entry.author.avatar}
                              alt={entry.author.handle}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            (entry.author.handle || 'M').replace(/^@/, '').charAt(0).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            <span className="text-[13px] font-black text-slate-900 dark:text-white group-hover:text-[#E0533C] truncate transition">
                              {entry.author.handle}
                            </span>
                            {entry.author.verified && <VerifiedBadge size="xs" />}
                          </div>
                          {whenText && (
                            <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {whenText}
                            </span>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedEntry(entry)}
                        className="min-h-[36px] px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer shrink-0 transition"
                      >
                        <span>Open</span>
                        <ChevronRight className="w-3.5 h-3.5 text-[#E0533C]" />
                      </button>
                    </div>

                    {/* Media Carousel */}
                    {entry.media.length > 0 ? (
                      <div
                        onClick={() => setSelectedEntry(entry)}
                        className="relative w-full bg-slate-100 dark:bg-slate-900 cursor-pointer"
                      >
                        <div className="flex overflow-x-auto snap-x snap-mandatory hide-scrollbar">
                          {entry.media.map((m, idx) => (
                            <div key={m.id || idx} className="snap-center shrink-0 w-full aspect-[4/5] relative">
                              <DiaryMediaSlide
                                media={m}
                                alt={entry.caption || `Diary moment at ${spot.title}`}
                              />
                              {m.kind === 'video' && (
                                <span className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/55 text-white flex items-center justify-center pointer-events-none">
                                  <Play className="w-3.5 h-3.5" fill="white" />
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                        {entry.media.length > 1 && (
                          <span className="absolute bottom-3 right-3 px-2.5 py-1 rounded-full bg-black/60 text-white text-[10px] font-black tabular-nums pointer-events-none">
                            1/{entry.media.length} · Swipe
                          </span>
                        )}
                      </div>
                    ) : firstMedia === undefined ? null : null}

                    {/* Caption & Quiet Metadata */}
                    <div
                      onClick={() => setSelectedEntry(entry)}
                      className="px-4 py-3.5 space-y-2 flex-1 flex flex-col justify-between cursor-pointer"
                    >
                      {entry.caption && (
                        <p className="text-[14px] leading-relaxed text-slate-800 dark:text-slate-100 line-clamp-3">
                          {entry.caption}
                        </p>
                      )}
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 pt-0.5">
                        <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 font-semibold">
                          <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />
                          <span>{entry.spotTitle || spot.title}</span>
                        </span>
                        {whereText && whereText !== (entry.spotTitle || spot.title) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{whereText}</span>
                          </>
                        )}
                        {whenText && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{whenText}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {hasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadEntries(entries.length, false)}
                  className="min-h-[44px] px-6 py-2.5 rounded-2xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-xs font-black text-slate-700 dark:text-slate-200 hover:border-[#E0533C] transition inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {loadingMore && <Loader2 className="w-4 h-4 animate-spin text-[#E0533C]" />}
                  <span>Load more diary moments</span>
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Full-Screen Diary Moment Reader */}
      {selectedEntry && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[90] bg-[#FBFBF9] dark:bg-[#121113] text-slate-900 dark:text-slate-100 flex flex-col animate-in fade-in duration-150"
        >
          <div
            className="shrink-0 px-3 py-2 flex items-center justify-between gap-2 bg-white/85 dark:bg-[#121113]/85 backdrop-blur-md border-b border-slate-200/70 dark:border-slate-800"
            style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.5rem)' }}
          >
            <button
              type="button"
              onClick={() => setSelectedEntry(null)}
              aria-label="Close diary moment"
              className="w-11 h-11 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => {
                const prof = toUserProfileStub(selectedEntry.author);
                setSelectedEntry(null);
                onViewUserProfile(prof);
              }}
              className="flex items-center gap-2 min-w-0 cursor-pointer group"
            >
              <div className="w-8 h-8 rounded-full bg-orange-100 dark:bg-orange-950/50 overflow-hidden flex items-center justify-center text-xs font-black text-[#E0533C] shrink-0">
                {selectedEntry.author.avatar ? (
                  <img
                    src={selectedEntry.author.avatar}
                    alt={selectedEntry.author.handle}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  (selectedEntry.author.handle || 'M').replace(/^@/, '').charAt(0).toUpperCase()
                )}
              </div>
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1">
                  <span className="text-[13px] font-black group-hover:text-[#E0533C] truncate">
                    {selectedEntry.author.handle}
                  </span>
                  {selectedEntry.author.verified && <VerifiedBadge size="xs" />}
                </div>
                <span className="block text-[10px] text-slate-500 truncate">
                  {selectedEntry.spotTitle || spot.title}
                </span>
              </div>
            </button>

            <span className="w-11 shrink-0" />
          </div>

          <div className="flex-1 overflow-y-auto pb-8">
            <div className="max-w-2xl mx-auto w-full">
              {selectedEntry.media.length > 0 && (
                <>
                  <div className="flex overflow-x-auto snap-x snap-mandatory hide-scrollbar bg-slate-100 dark:bg-slate-900">
                    {selectedEntry.media.map((m, idx) => (
                      <div key={m.id || idx} className="snap-center shrink-0 w-full">
                        <DiaryMediaSlide
                          media={m}
                          controls
                          alt={selectedEntry.caption || `Diary moment at ${spot.title}`}
                          className="block w-full h-auto max-h-[65vh] object-cover"
                        />
                      </div>
                    ))}
                  </div>
                  {selectedEntry.media.length > 1 && (
                    <p className="text-center text-[11px] text-slate-400 mt-1.5">
                      Swipe to see all {selectedEntry.media.length} items
                    </p>
                  )}
                </>
              )}

              <div className="px-4 pt-4 space-y-4">
                {selectedEntry.caption && (
                  <p className="text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                    {selectedEntry.caption}
                  </p>
                )}

                <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  {selectedEntry.placeLat != null && selectedEntry.placeLng != null ? (
                    <a
                      href={buildGoogleMapsUrl(selectedEntry.placeLat, selectedEntry.placeLng)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200 hover:text-[#E0533C] transition"
                    >
                      <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />
                      <span>
                        {[selectedEntry.spotTitle || spot.title, selectedEntry.area].filter(Boolean).join(' · ')}
                      </span>
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200">
                      <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />
                      <span>
                        {[selectedEntry.spotTitle || spot.title, selectedEntry.area].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  )}

                  {(selectedEntry.happenedOn || selectedEntry.publishedAt || selectedEntry.createdAt) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>
                          {formatDiaryDate(
                            selectedEntry.happenedOn || selectedEntry.publishedAt || selectedEntry.createdAt
                          )}
                        </span>
                      </span>
                    </>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      const prof = toUserProfileStub(selectedEntry.author);
                      setSelectedEntry(null);
                      onViewUserProfile(prof);
                    }}
                    className="min-h-[44px] py-3 px-4 rounded-2xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-xs font-black text-slate-800 dark:text-slate-100 hover:border-[#E0533C] flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <User className="w-4 h-4 text-[#E0533C]" />
                    <span>View {selectedEntry.author.handle}&apos;s diary</span>
                  </button>

                  {onPlanDateAtSpot && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedEntry(null);
                        onClose();
                        onPlanDateAtSpot(spot);
                      }}
                      className="min-h-[44px] py-3 px-4 rounded-2xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black shadow-md shadow-[#E0533C]/20 flex items-center justify-center gap-1.5 cursor-pointer transition"
                    >
                      <CalendarHeart className="w-4 h-4" />
                      <span>Plan a visit here</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
