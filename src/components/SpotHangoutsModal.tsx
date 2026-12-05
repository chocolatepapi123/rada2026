import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  Clock,
  Loader2,
  MapPin,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { OutingPlan, SpotItem, UserProfile } from '../types.ts';
import {
  createSpotHangout,
  deleteSpotHangout,
  fetchSpotHangoutDetail,
  fetchSpotHangouts,
  joinSpotHangout,
  leaveSpotHangout,
  updateSpotHangout,
  type SpotHangoutCard,
  type SpotHangoutDetail,
  type SpotHangoutsCursor,
} from '../lib/spotHangouts.ts';
import { RadaDatePicker, RadaTimePicker } from './RadaPickers.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { WaitlistButton } from './OutingExtras.tsx';
import { SpotCategoryPlaceholder } from './OutsidePlacesSection.tsx';
import { getSpotCategoryIds } from '../lib/spotCategories.ts';

interface SpotHangoutsModalProps {
  spot: SpotItem;
  onClose: () => void;
  currentUserId?: string | null;
  isUserSignedIn: boolean;
  onRequireAuth: (actionName: string, actionCallback: () => void) => void;
  onViewUserProfile: (profile: UserProfile) => void;
  onUpdateAttendeeStatus: (
    outingId: string,
    attendeeId: string,
    status: 'approved' | 'declined'
  ) => Promise<void>;
  onOpenOutingChat: (outing: OutingPlan) => Promise<void>;
  showToast: (msg: string, options?: any) => void;
  onRefreshOutings?: () => void;
}

const SUGGESTED_TAGS = [
  'All Plans',
  'Group Hangouts',
  'Foodies',
  'After Work',
  'Weekend Vibes',
  'Coffee & Chill',
  'Live Music',
  'Games',
];

function defaultTomorrowIso(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatHangoutDate(iso: string): string {
  if (!iso) return '';
  try {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-KE', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  } catch {
    return iso;
  }
}

function cardToOutingPlan(card: SpotHangoutCard, spot: SpotItem): OutingPlan {
  return {
    id: card.id,
    hostId: card.host.id,
    hostHandle: card.host.handle,
    hostName: card.host.name || card.host.handle,
    hostAvatar: card.host.avatar,
    isHostVerified: card.host.verified,
    spotTitle: card.spot?.name || spot.title,
    spotCategory: card.spot?.category || spot.category,
    spotImage: card.spot?.image || spot.img,
    spotAddress: card.spot?.address || spot.address || spot.neighborhood,
    description: card.description,
    date: card.date,
    time: card.time,
    maxAttendees: card.max_attendees,
    currentAttendeesCount: card.participant_count,
    accessType: 'open',
    tags: card.tags || [],
    attendees: [],
    createdAt: card.created_at,
  };
}

function toUserProfileStub(info: {
  id: string;
  handle: string;
  name?: string;
  avatar?: string;
  verified?: boolean;
}): UserProfile {
  const cleanHandle = info.handle.startsWith('@') ? info.handle : `@${info.handle || 'user'}`;
  const username = cleanHandle.replace(/^@/, '');
  return {
    id: info.id,
    name: info.name || cleanHandle,
    username,
    handle: cleanHandle,
    avatar: info.avatar || '',
    bio: '',
    loc: 'Nairobi',
    vibes: ['Social'],
    is_verified: Boolean(info.verified),
  };
}

export const SpotHangoutsModal: React.FC<SpotHangoutsModalProps> = ({
  spot,
  onClose,
  isUserSignedIn,
  onRequireAuth,
  onViewUserProfile,
  onUpdateAttendeeStatus,
  onOpenOutingChat,
  showToast,
  onRefreshOutings,
}) => {
  const spotParam = String(spot.id);
  const spotHeroImg = (spot.images && spot.images[0]) || spot.img || '';
  const primaryCat = getSpotCategoryIds(spot)[0] || spot.category;

  // Feed state
  const [items, setItems] = useState<SpotHangoutCard[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<SpotHangoutsCursor | null>(null);
  const [includePast, setIncludePast] = useState(false);
  const [feedLoading, setFeedLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  // Detail state
  const [selectedOutingId, setSelectedOutingId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SpotHangoutDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [joinReturnedFull, setJoinReturnedFull] = useState(false);

  // Create / Edit form state
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingOutingId, setEditingOutingId] = useState<string | null>(null);
  const [formDate, setFormDate] = useState<string>(defaultTomorrowIso);
  const [formTime, setFormTime] = useState<string>('19:00');
  const [formDescription, setFormDescription] = useState<string>('');
  const [formMaxAttendees, setFormMaxAttendees] = useState<number>(6);
  const [formTags, setFormTags] = useState<string[]>(['All Plans', 'Group Hangouts']);
  const [customTagInput, setCustomTagInput] = useState<string>('');
  const [formSubmitting, setFormSubmitting] = useState<boolean>(false);

  const loadFeed = useCallback(
    async (reset = true, cursor?: SpotHangoutsCursor | null) => {
      if (reset) {
        setFeedLoading(true);
        setFeedError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const res = await fetchSpotHangouts({
          p_spot: spotParam,
          p_limit: 10,
          p_cursor_ts: !reset && cursor ? cursor.created_at : null,
          p_cursor_id: !reset && cursor ? cursor.id : null,
          p_include_past: includePast,
        });
        setTotal(res.total);
        setHasMore(res.has_more);
        setNextCursor(res.next_cursor);
        setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
      } catch (err: any) {
        setFeedError(err?.message || 'Could not load hangouts for this spot.');
      } finally {
        setFeedLoading(false);
        setLoadingMore(false);
      }
    },
    [spotParam, includePast]
  );

  useEffect(() => {
    void loadFeed(true, null);
  }, [loadFeed]);

  const loadDetail = useCallback(async (outingId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    setJoinReturnedFull(false);
    setConfirmDeleteOpen(false);
    try {
      const res = await fetchSpotHangoutDetail(outingId);
      setDetail(res);
      setItems((prev) => prev.map((it) => (it.id === res.hangout.id ? res.hangout : it)));
    } catch (err: any) {
      setDetailError(err?.message || 'Could not load hangout details.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const openDetail = (outingId: string) => {
    setSelectedOutingId(outingId);
    setDetail(null);
    void loadDetail(outingId);
  };

  const openCreateForm = () => {
    onRequireAuth('create a hangout at this spot', () => {
      setFormMode('create');
      setEditingOutingId(null);
      setFormDate(defaultTomorrowIso());
      setFormTime('19:00');
      setFormDescription('');
      setFormMaxAttendees(6);
      setFormTags(['All Plans', 'Group Hangouts']);
      setCustomTagInput('');
    });
  };

  const openEditForm = (card: SpotHangoutCard) => {
    setFormMode('edit');
    setEditingOutingId(card.id);
    setFormDate(card.date || defaultTomorrowIso());
    setFormTime((card.time || '19:00').slice(0, 5));
    setFormDescription(card.description || '');
    setFormMaxAttendees(card.max_attendees || 6);
    setFormTags(card.tags && card.tags.length > 0 ? card.tags : ['All Plans', 'Group Hangouts']);
    setCustomTagInput('');
  };

  const toggleFormTag = (tag: string) => {
    setFormTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= 5) {
        showToast('Maximum 5 tags allowed.');
        return prev;
      }
      return [...prev, tag];
    });
  };

  const addCustomTag = () => {
    const clean = customTagInput.trim().slice(0, 30);
    if (!clean) return;
    if (formTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setCustomTagInput('');
      return;
    }
    if (formTags.length >= 5) {
      showToast('Maximum 5 tags allowed.');
      return;
    }
    setFormTags((prev) => [...prev, clean]);
    setCustomTagInput('');
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const desc = formDescription.trim();
    if (desc.length < 3 || desc.length > 500) {
      showToast('Description must be between 3 and 500 characters.', { type: 'error' });
      return;
    }
    const maxAtt = Math.min(50, Math.max(2, Math.round(Number(formMaxAttendees) || 6)));
    setFormSubmitting(true);
    try {
      if (formMode === 'edit' && editingOutingId) {
        const updated = await updateSpotHangout({
          p_outing: editingOutingId,
          p_date: formDate,
          p_time: formTime.slice(0, 5),
          p_description: desc,
          p_max_attendees: maxAtt,
          p_tags: formTags,
        });
        showToast('Hangout updated!', { type: 'success' });
        setFormMode(null);
        await loadFeed(true, null);
        if (selectedOutingId === updated.id) {
          await loadDetail(updated.id);
        }
        onRefreshOutings?.();
      } else {
        const created = await createSpotHangout({
          p_spot: spotParam,
          p_date: formDate,
          p_time: formTime.slice(0, 5),
          p_description: desc,
          p_max_attendees: maxAtt,
          p_access_type: 'open',
          p_tags: formTags,
        });
        showToast('Hangout posted!', { type: 'success' });
        setFormMode(null);
        await loadFeed(true, null);
        openDetail(created.id);
        onRefreshOutings?.();
      }
    } catch (err: any) {
      showToast(err?.message || 'Could not save hangout.', { type: 'error' });
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleJoin = (hangoutId: string) => {
    onRequireAuth('join this hangout', async () => {
      setActionBusy(true);
      try {
        const res = await joinSpotHangout(hangoutId);
        if (res.result === 'requested') {
          showToast('Join request sent! Waiting for host approval.', { type: 'success' });
        } else if (res.result === 'already') {
          showToast(
            res.my_status === 'pending'
              ? 'Your join request is already pending approval.'
              : 'You are already part of this hangout.'
          );
        } else if (res.result === 'full') {
          setJoinReturnedFull(true);
          showToast('This hangout is full — you can join the waitlist below.');
        }
        await loadDetail(hangoutId);
        await loadFeed(true, null);
        onRefreshOutings?.();
      } catch (err: any) {
        showToast(err?.message || 'Could not send join request.', { type: 'error' });
      } finally {
        setActionBusy(false);
      }
    });
  };

  const handleLeave = async (hangoutId: string) => {
    setActionBusy(true);
    try {
      const left = await leaveSpotHangout(hangoutId);
      showToast(left ? 'You left this hangout.' : 'No active request found.');
      await loadDetail(hangoutId);
      await loadFeed(true, null);
      onRefreshOutings?.();
    } catch (err: any) {
      showToast(err?.message || 'Could not leave hangout.', { type: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (hangoutId: string) => {
    setActionBusy(true);
    try {
      await deleteSpotHangout(hangoutId);
      showToast('Hangout deleted.');
      setConfirmDeleteOpen(false);
      setSelectedOutingId(null);
      setDetail(null);
      await loadFeed(true, null);
      onRefreshOutings?.();
    } catch (err: any) {
      showToast(err?.message || 'Could not delete hangout.', { type: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleHostDecision = async (
    hangoutId: string,
    attendeeId: string,
    status: 'approved' | 'declined'
  ) => {
    setActionBusy(true);
    try {
      await onUpdateAttendeeStatus(hangoutId, attendeeId, status);
      await loadDetail(hangoutId);
      await loadFeed(true, null);
      onRefreshOutings?.();
    } finally {
      setActionBusy(false);
    }
  };

  const viewerStatusBadge = (card: SpotHangoutCard) => {
    if (card.viewer.is_host) {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300">
          Host
        </span>
      );
    }
    const st = card.viewer.status;
    if (st === 'approved' || st === 'joined') {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
          Joined
        </span>
      );
    }
    if (st === 'pending' || st === 'awaiting_payment') {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
          Pending approval
        </span>
      );
    }
    if (card.is_full) {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
          Full
        </span>
      );
    }
    return null;
  };

  const activeHangout = useMemo(
    () => detail?.hangout || items.find((i) => i.id === selectedOutingId) || null,
    [detail, items, selectedOutingId]
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[80] bg-white dark:bg-[#121113] flex flex-col overflow-y-auto animate-in fade-in duration-150"
    >
      {/* STICKY HEADER WITH SPOT PHOTO & NAME */}
      <div className="sticky top-0 z-20 bg-white/95 dark:bg-[#121113]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-lg mx-auto w-full px-4 py-3 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => {
                if (formMode) {
                  setFormMode(null);
                } else if (selectedOutingId) {
                  setSelectedOutingId(null);
                  setDetail(null);
                } else {
                  onClose();
                }
              }}
              className="w-9 h-9 rounded-full bg-[#F8F8F6] dark:bg-[#1C1A1E] flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer"
              aria-label="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            {spotHeroImg ? (
              <div
                className="w-10 h-10 rounded-xl bg-cover bg-center shrink-0 border border-slate-200 dark:border-slate-800"
                style={{ backgroundImage: `url('${spotHeroImg}')` }}
              />
            ) : (
              <SpotCategoryPlaceholder category={primaryCat} compact className="w-10 h-10 rounded-xl shrink-0" />
            )}

            <div className="min-w-0">
              <p className="text-[10px] font-black uppercase tracking-wider text-[#E0533C]">
                {formMode === 'create'
                  ? 'New Spot Hangout'
                  : formMode === 'edit'
                  ? 'Edit Hangout'
                  : selectedOutingId
                  ? 'Hangout Details'
                  : 'Spot Hangouts'}
              </p>
              <h2 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate">
                {spot.title}
              </h2>
            </div>
          </div>

          {!formMode && !selectedOutingId && (
            <button
              type="button"
              onClick={openCreateForm}
              className="px-3 py-2 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-xl text-xs shadow-sm transition flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create</span>
            </button>
          )}
        </div>
      </div>

      {/* BODY */}
      <div className="max-w-lg mx-auto w-full p-4 space-y-4 flex-1 pb-20 text-xs">
        {/* ================= CREATE / EDIT FORM ================= */}
        {formMode ? (
          <form onSubmit={handleSubmitForm} className="space-y-4">
            <div className="p-3.5 rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 flex items-center gap-3">
              {spotHeroImg ? (
                <div
                  className="w-12 h-12 rounded-xl bg-cover bg-center shrink-0"
                  style={{ backgroundImage: `url('${spotHeroImg}')` }}
                />
              ) : (
                <SpotCategoryPlaceholder category={primaryCat} compact className="w-12 h-12 rounded-xl shrink-0" />
              )}
              <div className="min-w-0">
                <p className="font-black text-sm text-slate-900 dark:text-slate-100 truncate">{spot.title}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-[#E0533C] shrink-0" />
                  <span>{spot.address || spot.neighborhood || 'Nairobi'}</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Date (Nairobi)</label>
                <RadaDatePicker
                  ariaLabel="Hangout date"
                  value={formDate}
                  onChange={setFormDate}
                  buttonClassName="bg-[#F8F8F6] dark:bg-[#1C1A1E] border-slate-200 dark:border-slate-800 py-2.5"
                />
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Time (Nairobi)</label>
                <RadaTimePicker
                  ariaLabel="Hangout time"
                  value={formTime}
                  onChange={setFormTime}
                  align="right"
                  buttonClassName="bg-[#F8F8F6] dark:bg-[#1C1A1E] border-slate-200 dark:border-slate-800 py-2.5"
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="font-bold text-slate-700 dark:text-slate-300">What is the plan?</label>
                <span className="text-[10px] text-slate-400">{formDescription.length}/500</span>
              </div>
              <textarea
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value.slice(0, 500))}
                rows={4}
                placeholder={`Describe the vibe, meetup point, or what you'd like to do at ${spot.title}...`}
                className="w-full p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl text-xs focus:outline-none focus:ring-2 focus:ring-[#E0533C] text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1">
              <label className="font-bold text-slate-700 dark:text-slate-300 block">
                Group Size (including you, 2–50)
              </label>
              <input
                type="number"
                min={2}
                max={50}
                value={formMaxAttendees}
                onChange={(e) => setFormMaxAttendees(Math.min(50, Math.max(2, Number(e.target.value) || 2)))}
                className="w-full p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-[#E0533C] text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-700 dark:text-slate-300 block">
                Tags (up to 5)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTED_TAGS.map((tag) => {
                  const active = formTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleFormTag(tag)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                        active
                          ? 'bg-[#E0533C] text-white border-[#E0533C]'
                          : 'bg-[#F8F8F6] dark:bg-[#1C1A1E] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
              {formTags.filter((t) => !SUGGESTED_TAGS.includes(t)).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {formTags
                    .filter((t) => !SUGGESTED_TAGS.includes(t))
                    .map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#E0533C] text-white"
                      >
                        <span>{tag}</span>
                        <button type="button" onClick={() => toggleFormTag(tag)} className="cursor-pointer">
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                </div>
              )}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={customTagInput}
                  onChange={(e) => setCustomTagInput(e.target.value.slice(0, 30))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomTag();
                    }
                  }}
                  placeholder="Add custom tag..."
                  className="flex-1 px-3 py-2 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
                <button
                  type="button"
                  onClick={addCustomTag}
                  className="px-3 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-bold text-xs cursor-pointer"
                >
                  Add
                </button>
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFormMode(null)}
                className="px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={formSubmitting}
                className="flex-1 py-3 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {formSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{formMode === 'edit' ? 'Save Changes' : 'Post Spot Hangout'}</span>
              </button>
            </div>
          </form>
        ) : selectedOutingId ? (
          /* ================= SINGLE HANGOUT DETAIL VIEW ================= */
          detailLoading && !detail ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-[#E0533C]" />
              <span>Loading hangout details...</span>
            </div>
          ) : detailError && !detail ? (
            <div className="p-5 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-center space-y-3">
              <p className="font-bold text-slate-700 dark:text-slate-200">{detailError}</p>
              <button
                type="button"
                onClick={() => {
                  setSelectedOutingId(null);
                  setDetail(null);
                }}
                className="px-4 py-2 rounded-xl bg-[#E0533C] text-white font-bold cursor-pointer"
              >
                Back to hangouts
              </button>
            </div>
          ) : activeHangout ? (
            <div className="space-y-4">
              {/* Spot gallery strip */}
              {detail?.spot_images && detail.spot_images.length > 0 && (
                <div className="flex gap-2 overflow-x-auto hide-scrollbar">
                  {detail.spot_images.map((imgUrl, idx) => (
                    <div
                      key={idx}
                      className="w-44 h-28 rounded-2xl bg-cover bg-center shrink-0 border border-slate-200 dark:border-slate-800"
                      style={{ backgroundImage: `url('${imgUrl}')` }}
                    />
                  ))}
                </div>
              )}

              {/* Main Card */}
              <div className="p-4 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onViewUserProfile(toUserProfileStub(activeHangout.host))}
                    className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
                  >
                    <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex items-center justify-center font-black text-slate-700 dark:text-slate-200 shrink-0">
                      {activeHangout.host.avatar ? (
                        <img src={activeHangout.host.avatar} alt={activeHangout.host.handle} className="w-full h-full object-cover" />
                      ) : (
                        (activeHangout.host.handle || 'H').replace(/^@/, '').charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <span className="font-black text-sm text-slate-900 dark:text-slate-100 group-hover:text-[#E0533C] truncate">
                          {activeHangout.host.handle}
                        </span>
                        {activeHangout.host.verified && <VerifiedBadge size="xs" />}
                      </div>
                      <span className="text-[10px] text-slate-500">Hangout Host</span>
                    </div>
                  </button>
                  {viewerStatusBadge(activeHangout)}
                </div>

                <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                  {activeHangout.description}
                </p>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="p-2.5 rounded-xl bg-white dark:bg-[#121113] border border-slate-200/80 dark:border-slate-800 flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-[#E0533C] shrink-0" />
                    <div className="min-w-0">
                      <span className="text-[10px] text-slate-400 block">Date</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate block">
                        {formatHangoutDate(activeHangout.date)}
                      </span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white dark:bg-[#121113] border border-slate-200/80 dark:border-slate-800 flex items-center gap-2">
                    <Clock className="w-4 h-4 text-[#E0533C] shrink-0" />
                    <div className="min-w-0">
                      <span className="text-[10px] text-slate-400 block">Time</span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate block">
                        {activeHangout.time}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300 pt-1">
                  <span className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                    <span>
                      {activeHangout.participant_count} / {activeHangout.max_attendees} going
                    </span>
                  </span>
                  <span className={activeHangout.is_full ? 'text-amber-600' : 'text-emerald-600 dark:text-emerald-400'}>
                    {activeHangout.is_full ? 'Full' : `${activeHangout.spots_left} spots left`}
                  </span>
                </div>

                {activeHangout.tags && activeHangout.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeHangout.tags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* HOST PENDING REQUESTS (Reusing existing outing approval flow) */}
              {activeHangout.viewer.is_host && detail?.pending_requests && detail.pending_requests.length > 0 && (
                <div className="p-4 rounded-3xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 space-y-2.5">
                  <h4 className="font-black text-xs uppercase tracking-wider text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4" />
                    <span>Pending Join Requests ({detail.pending_requests.length})</span>
                  </h4>
                  <div className="space-y-2">
                    {detail.pending_requests.map((req) => (
                      <div
                        key={req.attendee_id}
                        className="p-2.5 rounded-2xl bg-white dark:bg-[#1C1A1E] border border-amber-200/80 dark:border-slate-800 flex items-center justify-between gap-2"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            onViewUserProfile(
                              toUserProfileStub({
                                id: req.user_id,
                                handle: req.handle,
                                avatar: req.avatar,
                              })
                            )
                          }
                          className="flex items-center gap-2 min-w-0 cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex items-center justify-center font-bold shrink-0">
                            {req.avatar ? (
                              <img src={req.avatar} alt={req.handle} className="w-full h-full object-cover" />
                            ) : (
                              (req.handle || 'U').replace(/^@/, '').charAt(0).toUpperCase()
                            )}
                          </div>
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100 truncate">
                            {req.handle}
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleHostDecision(activeHangout.id, req.attendee_id, 'approved')}
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleHostDecision(activeHangout.id, req.attendee_id, 'declined')}
                            className="px-2.5 py-1.5 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* PARTICIPANTS */}
              {detail?.participants && detail.participants.length > 0 && (
                <div className="space-y-2">
                  <h4 className="font-black text-[11px] uppercase tracking-wider text-slate-500">
                    Going ({detail.participants.length})
                  </h4>
                  <div className="space-y-1.5">
                    {detail.participants.map((p) => (
                      <button
                        key={p.user_id}
                        type="button"
                        onClick={() =>
                          onViewUserProfile(
                            toUserProfileStub({
                              id: p.user_id,
                              handle: p.handle,
                              avatar: p.avatar,
                            })
                          )
                        }
                        className="w-full p-2.5 rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-left hover:border-[#E0533C]/50 transition cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex items-center justify-center font-bold shrink-0">
                            {p.avatar ? (
                              <img src={p.avatar} alt={p.handle} className="w-full h-full object-cover" />
                            ) : (
                              (p.handle || 'U').replace(/^@/, '').charAt(0).toUpperCase()
                            )}
                          </div>
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100 truncate">
                            {p.handle}
                          </span>
                        </div>
                        {p.is_host && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300">
                            Host
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* ACTIONS FOOTER */}
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                {activeHangout.viewer.is_host ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenOutingChat(cardToOutingPlan(activeHangout, spot))}
                      className="w-full py-3 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <MessageSquare className="w-4 h-4" />
                      <span>Open Hangout Group Chat</span>
                    </button>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => openEditForm(activeHangout)}
                        className="py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOpen(true)}
                        className="py-2.5 rounded-2xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 font-bold flex items-center justify-center gap-1.5 cursor-pointer hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                    {confirmDeleteOpen && (
                      <div className="p-3 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 space-y-2">
                        <p className="font-bold text-red-800 dark:text-red-200">
                          Delete this hangout? Participants will no longer see it.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteOpen(false)}
                            className="flex-1 py-2 rounded-xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 font-bold cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleDelete(activeHangout.id)}
                            className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black cursor-pointer disabled:opacity-50"
                          >
                            Confirm Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : activeHangout.viewer.status === 'approved' || activeHangout.viewer.status === 'joined' ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => onOpenOutingChat(cardToOutingPlan(activeHangout, spot))}
                      className="w-full py-3 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <MessageSquare className="w-4 h-4" />
                      <span>Open Hangout Group Chat</span>
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handleLeave(activeHangout.id)}
                      className="w-full py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer disabled:opacity-50"
                    >
                      Leave Hangout
                    </button>
                  </div>
                ) : activeHangout.viewer.status === 'pending' || activeHangout.viewer.status === 'awaiting_payment' ? (
                  <div className="space-y-2">
                    <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-200 font-bold text-center">
                      Request pending host approval
                    </div>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handleLeave(activeHangout.id)}
                      className="w-full py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer disabled:opacity-50"
                    >
                      Cancel Join Request
                    </button>
                  </div>
                ) : activeHangout.is_full || joinReturnedFull ? (
                  <div className="p-3.5 rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 space-y-2">
                    <p className="font-bold text-slate-800 dark:text-slate-200">
                      This hangout is currently full.
                    </p>
                    {isUserSignedIn ? (
                      <WaitlistButton outingId={activeHangout.id} />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onRequireAuth('join the waitlist', () => {})}
                        className="px-3 py-2 rounded-xl bg-slate-900 text-white font-bold cursor-pointer"
                      >
                        Sign in to join waitlist
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleJoin(activeHangout.id)}
                    className="w-full py-3.5 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {actionBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Request to Join Hangout</span>
                  </button>
                )}
              </div>
            </div>
          ) : null
        ) : (
          /* ================= DEDICATED SPOT HANGOUTS FEED ================= */
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                {feedLoading ? 'Loading hangouts...' : `${total} hangout${total === 1 ? '' : 's'} at ${spot.title}`}
              </p>
              <button
                type="button"
                onClick={() => setIncludePast((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-[10px] font-bold border transition cursor-pointer ${
                  includePast
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 border-transparent'
                    : 'bg-[#F8F8F6] dark:bg-[#1C1A1E] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                {includePast ? 'Showing Past + Upcoming' : 'Include Past'}
              </button>
            </div>

            {feedLoading ? (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-36 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 animate-pulse"
                  />
                ))}
              </div>
            ) : feedError ? (
              <div className="p-5 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-center space-y-2.5">
                <p className="font-bold text-slate-700 dark:text-slate-200">{feedError}</p>
                <button
                  type="button"
                  onClick={() => loadFeed(true, null)}
                  className="px-4 py-2 rounded-xl bg-[#E0533C] text-white font-bold cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="py-10 px-5 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-orange-100 dark:bg-orange-950/60 text-[#E0533C] flex items-center justify-center mx-auto">
                  <Users className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-black text-sm text-slate-900 dark:text-slate-100">
                    No hangouts here yet
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
                    Start a group plan at {spot.title} and let other RADAA members request to pull up.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="px-4 py-2.5 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-xl text-xs shadow-sm transition inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create First Hangout</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {items.map((card) => (
                  <div
                    key={card.id}
                    onClick={() => openDetail(card.id)}
                    className="p-4 rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 hover:border-[#E0533C]/60 transition cursor-pointer space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onViewUserProfile(toUserProfileStub(card.host));
                        }}
                        className="flex items-center gap-2 min-w-0 text-left cursor-pointer group"
                      >
                        <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex items-center justify-center font-black text-slate-700 dark:text-slate-200 shrink-0">
                          {card.host.avatar ? (
                            <img src={card.host.avatar} alt={card.host.handle} className="w-full h-full object-cover" />
                          ) : (
                            (card.host.handle || 'H').replace(/^@/, '').charAt(0).toUpperCase()
                          )}
                        </div>
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="font-black text-xs text-slate-900 dark:text-slate-100 group-hover:text-[#E0533C] truncate">
                            {card.host.handle}
                          </span>
                          {card.host.verified && <VerifiedBadge size="xs" />}
                        </div>
                      </button>
                      {viewerStatusBadge(card)}
                    </div>

                    <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed line-clamp-3">
                      {card.description}
                    </p>

                    <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>{formatHangoutDate(card.date)}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>{card.time}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>
                          {card.participant_count}/{card.max_attendees}
                          {card.is_full ? ' (Full)' : ` · ${card.spots_left} left`}
                        </span>
                      </span>
                    </div>

                    {card.tags && card.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {card.tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {hasMore && nextCursor && (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => loadFeed(false, nextCursor)}
                    className="w-full py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 font-bold text-slate-700 dark:text-slate-200 hover:border-[#E0533C] transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Load more hangouts</span>
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
