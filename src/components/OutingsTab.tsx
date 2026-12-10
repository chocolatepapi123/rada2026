import { siteOrigin } from '../lib/siteUrl';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { track } from '../lib/tracking';
import { logPlatformEvent } from '../lib/platformAnalytics';
import { useActivePromotions, outingRankMap, sortOutingsByPromotion } from '../lib/promotions';
import { 
  Users, 
  Calendar, 
  Clock, 
  MapPin, 
  Plus, 
  Search, 
  Filter, 
  X, 
  Check, 
  Share2, 
  Link2, 
  Compass, 
  CalendarPlus,
  ChevronDown,
  RotateCcw,
  UserCheck,
  MessageSquare,
  ImagePlus,
  Loader2,
  Bookmark,
  Navigation,
  LogOut,
  Pencil,
  Trash2,
  Tag,
  UserMinus,
  AlertCircle
} from 'lucide-react';
import { OutingPlan, OutingAttendee, SpotItem, UserProfile } from '../types.ts';
import {
  isOutingHost,
  normalizeOutingTags,
  buildUpdateOutingPayload,
  type UpdateOutingDraft,
} from '../lib/outingManagement.ts';
import { shareContent } from '../utils/shareUtils.ts';
import { NearYouControl } from './NearYouControl';
import { optimizedUrl } from '../lib/imageOptimizer';
import { WaitlistButton, TemplatePicker } from './OutingExtras';
import { uploadCoverImage } from '../lib/cloudSync.ts';
import { useUnclaimedSpots, mergeSpots, sortTrending } from '../lib/spotsFeed.ts';
import { resolveLocationTextCoords } from '../lib/geo.ts';
import { formatKm, hasRealCoords, haversineKm, useNearYou } from '../lib/spotRanking.ts';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { RadaAreaCombobox, RadaDatePicker, RadaSelect, RadaTimePicker } from './RadaPickers.tsx';
import { SPOT_CATEGORIES, spotInCategory, resolveSpotCategory, getSpotCategoryIds } from '../lib/spotCategories.ts';
import { SpotCategoryTile } from './SpotCategoryBadge.tsx';
import { useOutsidePlacesFallback, persistOutsideSpot } from '../lib/outsideSpots.ts';
import { NotOnRadaaBadge, SpotCategoryPlaceholder } from './OutsidePlacesSection.tsx';
import { fetchMySavedOutingIds, toggleOutingSave, fetchOutingSaveCounts } from '../lib/outingSaves';
import {
  attendeeCeiling,
  clampAttendees,
  countOutingsThisMonth,
  fetchMyOutingUsage,
  getOutingQuota,
  useMySubscriptions,
} from '../lib/subscriptions';

export const NAIROBI_KEY_LOCATIONS = [
  'All Locations',
  'Westlands',
  'Kilimani',
  'Karen',
  'Nairobi CBD',
  'Kiambu Road',
  'Lavington',
  'Lang\'ata',
  'Parklands',
  'Ngong Road',
  'Ruiru / Thika Road'
] as const;

export const RADA_10_CATEGORIES = [
  { id: 'all', label: 'All Categories' },
  ...SPOT_CATEGORIES.map(c => ({ id: c.id, label: c.label })),
] as const;

function matchOutingCategory(plan: OutingPlan, categoryId: string, spot?: SpotItem): boolean {
  if (categoryId === 'all') return true;

  const planCat = (plan.spotCategory || '').toLowerCase();
  const spotCat = (spot?.category || '').toLowerCase();
  const spotTitle = (spot?.title || plan.spotTitle || '').toLowerCase();

  switch (categoryId) {
    case 'restaurants_dining':
      return (
        planCat.includes('restaurant') ||
        planCat.includes('dining') ||
        spotCat.includes('restaurant') ||
        spotCat.includes('dining') ||
        spotCat.includes('food') ||
        spotTitle.includes('kitchen') ||
        spotTitle.includes('grill')
      );
    case 'tech_gaming':
      return (
        planCat.includes('tech') ||
        planCat.includes('gaming') ||
        spotCat.includes('tech') ||
        spotCat.includes('gaming') ||
        spotCat.includes('arcade') ||
        spotCat.includes('vr') ||
        spotTitle.includes('vr') ||
        spotTitle.includes('gaming')
      );
    case 'clubs_lounges':
      return (
        planCat.includes('club') ||
        planCat.includes('lounge') ||
        planCat.includes('nightlife') ||
        spotCat.includes('club') ||
        spotCat.includes('lounge') ||
        spotCat.includes('nightlife') ||
        spotCat.includes('bar') ||
        spotTitle.includes('bar') ||
        spotTitle.includes('alchemist')
      );
    case 'nature':
      return (
        planCat.includes('nature') ||
        planCat.includes('outdoor') ||
        spotCat.includes('nature') ||
        spotCat.includes('outdoor') ||
        spotCat.includes('connect_with_nature') ||
        spotTitle.includes('forest') ||
        spotTitle.includes('trail') ||
        spotTitle.includes('karura') ||
        spotTitle.includes('hike') ||
        spotTitle.includes('arboretum')
      );
    case 'action_sports':
      return (
        planCat.includes('action') ||
        planCat.includes('sport') ||
        planCat.includes('fitness') ||
        spotCat.includes('action') ||
        spotCat.includes('sport') ||
        spotCat.includes('fitness') ||
        spotTitle.includes('bowling') ||
        spotTitle.includes('kart') ||
        spotTitle.includes('paintball')
      );
    case 'cafes_bakeries':
      return (
        planCat.includes('cafe') ||
        planCat.includes('café') ||
        planCat.includes('bakery') ||
        spotCat.includes('cafe') ||
        spotCat.includes('café') ||
        spotCat.includes('bakery') ||
        spotCat.includes('coffee') ||
        spotTitle.includes('cafe') ||
        spotTitle.includes('coffee')
      );
    case 'date_spots':
      return (
        planCat.includes('date') ||
        spotCat.includes('date') ||
        spotTitle.includes('unseen') ||
        (plan.tags?.some(t => t.toLowerCase().includes('date')) ?? false)
      );
    case 'creative_leisure':
      return (
        planCat.includes('creative') ||
        planCat.includes('leisure') ||
        planCat.includes('art') ||
        spotCat.includes('creative') ||
        spotCat.includes('leisure') ||
        spotCat.includes('art') ||
        spotCat.includes('social') ||
        spotTitle.includes('pottery') ||
        spotTitle.includes('paint')
      );
    case 'hotels_luxury':
      return (
        planCat.includes('hotel') ||
        planCat.includes('luxury') ||
        spotCat.includes('hotel') ||
        spotCat.includes('luxury') ||
        spotCat.includes('stay')
      );
    case 'vacation_escapes':
      return (
        planCat.includes('vacation') ||
        planCat.includes('escape') ||
        spotCat.includes('vacation') ||
        spotCat.includes('escape') ||
        spotCat.includes('resort')
      );
    default: {
      if (spot && spotInCategory(spot, categoryId)) return true;
      const canonical = resolveSpotCategory(categoryId);
      if (canonical && (resolveSpotCategory(planCat) === canonical || resolveSpotCategory(spotCat) === canonical)) return true;
      return planCat.includes(categoryId.toLowerCase()) || spotCat.includes(categoryId.toLowerCase());
    }
  }
}

export function getCategoryFallbackImage(category: string): string {
  switch (resolveSpotCategory(category) || category) {
    case 'restaurants':
    case 'nyama_choma':
    case 'fast_food':
      return 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&auto=format&fit=crop';
    case 'gaming_arcades':
      return 'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=800&auto=format&fit=crop';
    case 'clubs_lounges':
    case 'bars_chill':
    case 'rooftops':
      return 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop';
    case 'outdoors_nature':
    case 'garden_hangouts':
      return 'https://images.unsplash.com/photo-1448375240586-882707db888b?w=800&auto=format&fit=crop';
    case 'sports_adventure':
      return 'https://images.unsplash.com/photo-1517649763962-0c623266ddc0?w=800&auto=format&fit=crop';
    case 'cafes_bakeries':
    case 'desserts':
      return 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800&auto=format&fit=crop';
    case 'date_spots':
      return 'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=800&auto=format&fit=crop';
    case 'arts_culture':
    case 'hangouts_leisure':
      return 'https://images.unsplash.com/photo-1460661419201-fd4cecdf8a8b?w=800&auto=format&fit=crop';
    case 'hotels_stays':
      return 'https://images.unsplash.com/photo-1566073771259-6a8506099945?w=800&auto=format&fit=crop';
    case 'getaways_resorts':
      return 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&auto=format&fit=crop';
    default:
      return 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop';
  }
}

function matchOutingLocation(plan: OutingPlan, selectedLocation: string, spot?: SpotItem): boolean {
  if (!selectedLocation || selectedLocation === 'All Locations' || !selectedLocation.trim()) return true;

  const loc = selectedLocation.trim().toLowerCase();
  const address = (plan.spotAddress || '').toLowerCase();
  const spotAddress = (spot?.address || '').toLowerCase();
  const spotNeigh = (spot?.neighborhood || '').toLowerCase();
  const spotTag = (spot?.exactLocationTag || '').toLowerCase();
  const spotTitle = (spot?.title || plan.spotTitle || '').toLowerCase();

  if (loc === 'cbd' || loc === 'nairobi cbd') {
    return (
      address.includes('cbd') ||
      address.includes('central business') ||
      address.includes('tom mboya') ||
      address.includes('moi ave') ||
      spotNeigh.includes('cbd') ||
      spotAddress.includes('cbd') ||
      spotTag.includes('cbd')
    );
  }

  if (loc === 'kiambu' || loc === 'kiambu road') {
    return (
      address.includes('kiambu') ||
      spotNeigh.includes('kiambu') ||
      spotAddress.includes('kiambu') ||
      spotTag.includes('kiambu')
    );
  }

  if (loc === 'thika' || loc === 'ruiru' || loc === 'thika road' || loc === 'ruiru / thika road') {
    return (
      address.includes('ruiru') ||
      address.includes('thika') ||
      spotNeigh.includes('ruiru') ||
      spotNeigh.includes('thika') ||
      spotNeigh.includes('roysambu') ||
      spotNeigh.includes('kasarani')
    );
  }

  return (
    address.includes(loc) ||
    spotNeigh.includes(loc) ||
    spotAddress.includes(loc) ||
    spotTag.includes(loc) ||
    spotTitle.includes(loc)
  );
}

// Old labels from the removed open / singles split; never shown or saved
const GENERIC_PLAN_TAGS = ['All Plans', 'Group Hangouts', 'Singles Only', 'Open Plan'];

/** Public host label: always the @username, never the real name. */
const hostLabel = (p: { hostHandle?: string; hostName?: string }): string => {
  const h = String(p.hostHandle || '').trim().replace(/^@+/, '');
  if (h) return `@${h}`;
  const n = String(p.hostName || '').trim();
  return n.startsWith('@') ? n : 'RADAA member';
};

interface OutingsTabProps {
  outings: OutingPlan[];
  spots: SpotItem[];
  currentUserProfile: UserProfile;
  currentUserId?: string;
  isUserSignedIn: boolean;
  onOpenAuth: () => void;
  onCreateOuting: (outing: OutingPlan) => Promise<void>;
  /** Opens the account area where plans live (Creator Hub > Plan). */
  onOpenPlans?: () => void;
  onRequestJoin: (outingId: string, attendee: OutingAttendee) => Promise<boolean | void>;
  onLeaveOuting?: (outingId: string, attendeeId: string) => Promise<void>;
  onUpdateAttendeeStatus?: (outingId: string, attendeeId: string, status: 'approved' | 'declined') => Promise<boolean | void>;
  onRevokeAttendee?: (outingId: string, attendeeUserId: string) => Promise<void>;
  onUpdateOuting?: (original: OutingPlan, draft: UpdateOutingDraft, fallbackSpot?: SpotItem | null) => Promise<OutingPlan>;
  onDeleteOuting?: (outingId: string) => Promise<void>;
  onOpenOutingChat?: (outing: OutingPlan) => void;
  onOpenSpotDetails?: (spot: SpotItem) => void;
  onViewUserProfile?: (profile: UserProfile) => void;
  showToast: (msg: string, options?: any) => void;
}

// Outings card + sheet styling, kept in one place so everything on this tab matches
const OUTING_BTN_PRIMARY = 'min-h-[44px] rounded-2xl px-3 bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white text-[13px] font-extrabold shadow-lg shadow-[#E0533C]/25 active:scale-[0.98] transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';
const OUTING_BTN_SOFT = 'min-h-[44px] rounded-2xl px-3 bg-slate-100 dark:bg-white/[0.07] text-slate-800 dark:text-slate-100 text-[13px] font-bold active:scale-[0.98] transition flex items-center justify-center gap-1.5 cursor-pointer';
const OUTING_BTN_SMALL_PRIMARY = 'h-9 rounded-full px-4 bg-[#E0533C] text-white text-[12px] font-extrabold active:scale-[0.97] transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';
const OUTING_BTN_SMALL_SOFT = 'h-9 rounded-full px-4 bg-slate-100 dark:bg-white/[0.07] text-slate-700 dark:text-slate-200 text-[12px] font-bold active:scale-[0.97] transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';
const OUTING_BTN_STATUS = 'min-h-[44px] rounded-2xl px-3 text-[13px] font-extrabold flex items-center justify-center gap-1.5';

const OUTING_SUGGESTED_TAGS = [
  'Chill',
  'Music',
  'Foodie',
  'Outdoors',
  'Coffee',
  'Games',
  'Date Spot',
  'Afterwork',
] as const;

export const OutingsTab: React.FC<OutingsTabProps> = ({
  outings,
  spots: spotsProp,
  currentUserProfile,
  currentUserId,
  isUserSignedIn,
  onOpenAuth,
  onCreateOuting,
  onOpenPlans,
  onRequestJoin,
  onLeaveOuting,
  onUpdateAttendeeStatus,
  onRevokeAttendee,
  onUpdateOuting,
  onDeleteOuting,
  onOpenOutingChat,
  onOpenSpotDetails,
  onViewUserProfile,
  showToast
}) => {
  // The parent only passes merchant/user spots. Merge in the full catalog so the Host picker shows every spot.
  const { spots: catalogSpots } = useUnclaimedSpots();
  const spots = useMemo(() => mergeSpots(spotsProp || [], catalogSpots), [spotsProp, catalogSpots]);

  const [selectedLocation, setSelectedLocation] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  // Saved outings (private to the person) and, for hosts, how many people saved each of their outings.
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [savedOnly, setSavedOnly] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const catRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!catOpen) return;
    const close = (e: Event) => { if (catRef.current && !catRef.current.contains(e.target as Node)) setCatOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setCatOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [catOpen]);
  const [saveCounts, setSaveCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let off = false;
    if (!currentUserId) { setSavedIds(new Set()); return; }
    fetchMySavedOutingIds().then((ids) => { if (!off) setSavedIds(ids); });
    return () => { off = true; };
  }, [currentUserId]);
  const handleToggleSave = async (plan: OutingPlan, e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    if (!isUserSignedIn || !currentUserId) {
      showToast('Sign in to save outings.');
      return;
    }
    const wasSaved = savedIds.has(plan.id);
    // optimistic
    setSavedIds((cur) => { const n = new Set(cur); if (wasSaved) n.delete(plan.id); else n.add(plan.id); return n; });
    try {
      const nowSaved = await toggleOutingSave(plan.id);
      setSavedIds((cur) => { const n = new Set(cur); if (nowSaved) n.add(plan.id); else n.delete(plan.id); return n; });
      showToast(nowSaved ? 'Saved to your outings.' : 'Removed from saved.');
    } catch (err: any) {
      setSavedIds((cur) => { const n = new Set(cur); if (wasSaved) n.add(plan.id); else n.delete(plan.id); return n; });
      const m = String(err?.message || '');
      showToast(/not found/i.test(m) ? 'This outing is still syncing. Try again in a moment.' : (m || 'Could not save. Try again.'));
    }
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = () => {
      if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
        searchInputRef.current.focus();
      }
    };
    window.addEventListener('rada:focus-search', focusSearch);
    return () => window.removeEventListener('rada:focus-search', focusSearch);
  }, []);
  const [isHostModalOpen, setIsHostModalOpen] = useState(false);
  const [editingOuting, setEditingOuting] = useState<OutingPlan | null>(null);
  const [selectedOutingDetail, setSelectedOutingDetail] = useState<OutingPlan | null>(null);
  // Host analytics: one view per outing and one profile view per host, per session.
  useEffect(() => {
    if (!selectedOutingDetail) return;
    track('view', 'outing', selectedOutingDetail.id);
    if (selectedOutingDetail.hostId) track('view', 'profile', selectedOutingDetail.hostId);
  }, [selectedOutingDetail?.id]);
  const [managingOuting, setManagingOuting] = useState<OutingPlan | null>(null);
  const [isProcessingAction, setIsProcessingAction] = useState<string | null>(null);

  // Revoke attendee approval confirmation state
  const [revokeTarget, setRevokeTarget] = useState<{ outing: OutingPlan; attendee: OutingAttendee } | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  // Delete outing confirmation state
  const [outingPendingDelete, setOutingPendingDelete] = useState<OutingPlan | null>(null);
  const [deleteOutingBusy, setDeleteOutingBusy] = useState(false);
  const [deleteOutingError, setDeleteOutingError] = useState('');

  // Keep managingOuting in sync with fresh outings array (strictly creator-only)
  const activeManagingOuting = useMemo(() => {
    if (!managingOuting) return null;
    const synced = outings.find(o => o.id === managingOuting.id) || managingOuting;
    return isOutingHost(synced, currentUserId) ? synced : null;
  }, [outings, managingOuting, currentUserId]);

  // Hosts see how many people saved the outing they are managing (a number only, never who).
  useEffect(() => {
    const id = activeManagingOuting?.id;
    if (!id || !currentUserId || activeManagingOuting?.hostId !== currentUserId) return;
    let off = false;
    fetchOutingSaveCounts([id]).then((c) => { if (!off) setSaveCounts((cur) => ({ ...cur, ...c })); });
    return () => { off = true; };
  }, [activeManagingOuting?.id, currentUserId]);

  // ---- Custom deep link for hosted plans ----------------------------------
  const buildOutingLink = (plan: OutingPlan) =>
    `${siteOrigin()}/?tab=outings&outing=${encodeURIComponent(String(plan.id))}&ref=share`;

  const openHostProfile = (plan: OutingPlan, e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    if (!onViewUserProfile) return;
    const label = hostLabel(plan);
    onViewUserProfile({
      id: plan.hostId,
      name: label,
      handle: plan.hostHandle || (label.startsWith('@') ? label : `@${label.toLowerCase().replace(/[^a-z0-9]/g, '')}`),
      avatar: plan.hostAvatar || '',
      bio: '',
      loc: '',
      is_verified: plan.isHostVerified,
    });
  };

  const openAttendeeProfile = (att: OutingAttendee, e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    if (!onViewUserProfile) return;
    onViewUserProfile({
      id: att.userId,
      name: att.userName,
      handle: att.userHandle || att.userName,
      avatar: att.userAvatar || '',
      bio: '',
      loc: '',
    });
  };

  const handleShareOutingLink = (plan: OutingPlan) => {
    track('share', 'outing', plan.id);
    const link = buildOutingLink(plan);
    shareContent({
      kind: 'outing',
      title: plan.spotTitle,
      subtitle: plan.description,
      text: `${hostLabel(plan)} is hosting a plan at ${plan.spotTitle} (${plan.date}${plan.time ? ` · ${plan.time}` : ''}). Join on RADAA:`,
      imageUrl: plan.spotImage,
      date: `${plan.date}${plan.time ? ` · ${plan.time}` : ''}`,
      location: plan.spotAddress || plan.spotTitle,
      category: plan.spotCategory,
      hostName: `Hosted by ${hostLabel(plan)}`,
      url: link,
      onSuccess: showToast,
      onError: async () => {
        try {
          await navigator.clipboard.writeText(link);
          showToast('Outing link copied to clipboard!');
        } catch {
          showToast(link);
        }
      }
    });
  };

  const handleCopyOutingLink = async (plan: OutingPlan) => {
    const link = buildOutingLink(plan);
    try {
      await navigator.clipboard.writeText(link);
      showToast('Outing link copied!');
    } catch {
      showToast(link);
    }
  };

  // Open the outing when someone lands on a shared link (?outing=ID)
  useEffect(() => {
    if (typeof window === 'undefined' || outings.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const outingId = params.get('outing');
    if (!outingId) return;
    const match = outings.find(o => String(o.id) === outingId);
    if (match) {
      setSelectedOutingDetail(match);
      params.delete('outing');
      params.delete('ref');
      const qs = params.toString();
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
      );
    }
  }, [outings]);

  // Opened from Saved Items while this tab is already on screen
  useEffect(() => {
    const open = (e: Event) => {
      const id = String((e as CustomEvent).detail?.id || '');
      const match = outings.find(o => String(o.id) === id);
      if (match) setSelectedOutingDetail(match);
    };
    window.addEventListener('rada:open-outing', open);
    return () => window.removeEventListener('rada:open-outing', open);
  }, [outings]);

  const activeSelectedOutingDetail = useMemo(() => {
    if (!selectedOutingDetail) return null;
    return outings.find(o => o.id === selectedOutingDetail.id) || selectedOutingDetail;
  }, [outings, selectedOutingDetail]);

  const handleApproveApplicant = async (outingId: string, attendeeId: string) => {
    if (!onUpdateAttendeeStatus) return;
    setIsProcessingAction(attendeeId);
    try {
      await onUpdateAttendeeStatus(outingId, attendeeId, 'approved');
    } catch (err: any) {
      showToast(err?.message || 'Could not approve applicant', { type: 'error' });
    } finally {
      setIsProcessingAction(null);
    }
  };

  const handleDeclineApplicant = async (outingId: string, attendeeId: string) => {
    if (!onUpdateAttendeeStatus) return;
    setIsProcessingAction(attendeeId);
    try {
      await onUpdateAttendeeStatus(outingId, attendeeId, 'declined');
    } catch (err: any) {
      showToast(err?.message || 'Could not decline applicant', { type: 'error' });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Form state for Hosting a Plan (Catalog Spot vs Custom Spot / Venue)
  const [venueMode, setVenueMode] = useState<'catalog' | 'custom'>('catalog');
  const [selectedSpotId, setSelectedSpotId] = useState<string | number | null>(spots[0]?.id ?? null);
  const [spotSearchQuery, setSpotSearchQuery] = useState('');
  const [customSpotTitle, setCustomSpotTitle] = useState('');
  const [customSpotAddress, setCustomSpotAddress] = useState('');
  const [customSpotCategory, setCustomSpotCategory] = useState('restaurants');
  const [customSpotImage, setCustomSpotImage] = useState('');
  const [coverUploading, setCoverUploading] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Direct cover upload: picks a photo, uploads to Supabase Storage, stores the public URL
  const handleCoverPicked = async (file: File) => {
    if (!isUserSignedIn || !currentUserId) {
      showToast('Please sign in to upload a cover image');
      onOpenAuth();
      return;
    }
    setCoverUploading(true);
    const res = await uploadCoverImage(currentUserId, file);
    setCoverUploading(false);
    if (res.error || !res.url) {
      showToast(res.error || 'Could not upload cover image');
      return;
    }
    setCustomSpotImage(res.url);
    showToast('Cover image uploaded');
  };

  const [planDate, setPlanDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [planTime, setPlanTime] = useState('18:00');
  const [maxAttendees, setMaxAttendees] = useState(6);

  // ---- No plan limits: everything is free ----
  const { plan: myPlan } = useMySubscriptions(currentUserId);
  const [serverOutingsUsed, setServerOutingsUsed] = useState(0);
  useEffect(() => {
    if (!currentUserId) {
      setServerOutingsUsed(0);
      return;
    }
    let cancelled = false;
    fetchMyOutingUsage().then((u) => {
      if (!cancelled && u) setServerOutingsUsed(u.used);
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, outings.length]);
  const quota = getOutingQuota(
    myPlan,
    Math.max(serverOutingsUsed, countOutingsThisMonth(outings, currentUserId))
  );
  const attendeeMax = attendeeCeiling(myPlan);
  useEffect(() => {
    if (!editingOuting) {
      setMaxAttendees((prev) => clampAttendees(myPlan, prev));
    }
  }, [myPlan, editingOuting]);
  const outingLimitMessage = 'You cannot create another outing right now.';
  const accessType = 'open' as const; // every plan is open
  const [description, setDescription] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const openCreateOutingModal = () => {
    setEditingOuting(null);
    setVenueMode('catalog');
    setSelectedSpotId(spots[0]?.id ?? null);
    setSelectedOutsideSpot(null);
    setSpotSearchQuery('');
    setCustomSpotTitle('');
    setCustomSpotAddress('');
    setCustomSpotCategory('restaurants');
    setCustomSpotImage('');
    setPlanDate(new Date().toISOString().slice(0, 10));
    setPlanTime('18:00');
    setMaxAttendees(clampAttendees(myPlan, 6));
    setDescription('');
    setSelectedTags([]);
    setTagInput('');
    setFormError('');
    setIsHostModalOpen(true);
  };

  const openEditOutingModal = (plan: OutingPlan) => {
    if (!isOutingHost(plan, currentUserId)) return;
    setEditingOuting(plan);
    setFormError('');
    setTagInput('');
    setPlanDate(plan.date || new Date().toISOString().slice(0, 10));
    setPlanTime(plan.time || '18:00');
    setMaxAttendees(Math.max(2, Number(plan.maxAttendees || 6)));
    setDescription(plan.description || '');
    setSelectedTags(normalizeOutingTags(plan.tags));
    setSelectedOutsideSpot(null);
    setSpotSearchQuery('');
    if (plan.spotId != null && String(plan.spotId) !== '') {
      setVenueMode('catalog');
      setSelectedSpotId(plan.spotId);
    } else {
      setVenueMode('custom');
      setCustomSpotTitle(plan.spotTitle || '');
      setCustomSpotAddress(plan.spotAddress || '');
      setCustomSpotCategory(plan.spotCategory || 'restaurants');
      setCustomSpotImage(plan.spotImage || '');
      setSelectedSpotId(spots[0]?.id ?? null);
    }
    setIsHostModalOpen(true);
  };

  const toggleOutingTag = (tag: string) => {
    const clean = tag.trim();
    if (!clean) return;
    setSelectedTags((prev) => {
      const exists = prev.some((t) => t.toLowerCase() === clean.toLowerCase());
      if (exists) {
        return prev.filter((t) => t.toLowerCase() !== clean.toLowerCase());
      }
      if (prev.length >= 8) {
        showToast('You can add up to 8 tags.');
        return prev;
      }
      return [...prev, clean];
    });
  };

  const addCustomOutingTag = () => {
    const clean = tagInput.trim().replace(/^#+/, '').slice(0, 28);
    if (!clean) return;
    setSelectedTags((prev) => {
      if (prev.some((t) => t.toLowerCase() === clean.toLowerCase())) return prev;
      if (prev.length >= 8) {
        showToast('You can add up to 8 tags.');
        return prev;
      }
      return [...prev, clean];
    });
    setTagInput('');
  };

  // Dynamically extracted locations from active spots and outings database
  const dynamicLocations = useMemo(() => {
    const locSet = new Set<string>();

    spots.forEach(s => {
      if (s.neighborhood && s.neighborhood.trim()) {
        locSet.add(s.neighborhood.trim());
      }
      if (s.exactLocationTag && s.exactLocationTag.trim()) {
        locSet.add(s.exactLocationTag.trim());
      }
    });

    outings.forEach(o => {
      if (o.spotAddress && o.spotAddress.trim()) {
        const parts = o.spotAddress.split(',').map(p => p.trim()).filter(Boolean);
        parts.forEach(part => {
          if (part.length > 2 && !part.toLowerCase().includes('nairobi') && !part.toLowerCase().includes('kenya')) {
            locSet.add(part);
          }
        });
      }
    });

    // Curated high-frequency locations ensuring key zones are accessible
    ['Westlands', 'Kilimani', 'Karen', 'Nairobi CBD', 'Kiambu Road', 'Lavington', 'Lang\'ata', 'Parklands', 'Ruiru', 'Thika Road', 'Ngong Road', 'Gigiri', 'Kileleshwa'].forEach(loc => {
      locSet.add(loc);
    });

    return Array.from(locSet).sort((a, b) => a.localeCompare(b));
  }, [spots, outings]);

  // Real-Time Feed Filtering
  const near = useNearYou();
  const outingPromos = useActivePromotions('event_boost');
  const outingRanks = useMemo(() => outingRankMap(outingPromos), [outingPromos]);

  const distanceByOutingId = useMemo(() => {
    const map: Record<string, number> = {};
    if (!near.active || !near.origin) return map;
    for (const plan of outings) {
      const spot = spots.find(s => s.id === plan.spotId);
      const coords =
        spot && hasRealCoords(spot)
          ? { lat: Number(spot.lat), lng: Number(spot.lng) }
          : resolveLocationTextCoords(`${plan.spotAddress || ''} ${plan.spotTitle || ''}`);
      if (coords) map[String(plan.id)] = haversineKm(near.origin, coords);
    }
    return map;
  }, [outings, spots, near.active, near.origin]);

  const filteredOutings = useMemo(() => {
    const list = outings.filter(plan => {
      const spot = spots.find(s => s.id === plan.spotId);

      if (savedOnly && !savedIds.has(plan.id)) return false;

      if (near.active && near.origin) {
        const d = distanceByOutingId[String(plan.id)];
        if (d == null) return false;
        if (near.radiusKm != null && d > near.radiusKm) return false;
      }

      // Location Filter (e.g. "All Locations", "Westlands", "Kilimani", "Karen", "Nairobi CBD", "Kiambu Road")
      if (!matchOutingLocation(plan, selectedLocation, spot)) {
        return false;
      }

      // Category Filter (10 RADA Categories)
      if (!matchOutingCategory(plan, selectedCategory, spot)) {
        return false;
      }

      // Real-time venue/host/vibe search query
      if (searchQuery.trim()) {
        // every word must appear somewhere in the venue, host, description or tags (null-safe)
        const hay = [
          plan.spotTitle, plan.spotAddress, spot?.title, spot?.neighborhood,
          plan.hostName, plan.hostHandle, plan.description, spot?.category,
          ...(Array.isArray(plan.tags) ? plan.tags : []),
        ].map((v) => String(v ?? '').toLowerCase()).join(' | ');
        const words = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.every((w) => {
          const t = w.replace(/^@/, '');
          return hay.includes(t) || (t.length > 3 && t.endsWith('s') && hay.includes(t.slice(0, -1)));
        })) return false;
      }

      return true;
    }).map((plan, i) => ({ plan, i }))
      // When Near You is active, sort nearest first; otherwise keep early-host + original order
      .sort((a, b) => {
        if (near.active && near.origin) {
          const da = distanceByOutingId[String(a.plan.id)] ?? Infinity;
          const db = distanceByOutingId[String(b.plan.id)] ?? Infinity;
          if (da !== db) return da - db;
        }
        return (Number(Boolean((b.plan as any).isEarlyHost)) - Number(Boolean((a.plan as any).isEarlyHost))) || (a.i - b.i);
      })
      .map(x => x.plan);
    // Boosted outings first when browsing normally; distance-first when Near You is active.
    return near.active ? list : sortOutingsByPromotion(list, (p) => p.id, outingRanks);
  }, [outings, spots, selectedLocation, selectedCategory, searchQuery, outingRanks, savedOnly, savedIds, near.active, near.origin, near.radiusKm, distanceByOutingId]);

  const [selectedOutsideSpot, setSelectedOutsideSpot] = useState<SpotItem | null>(null);

  // Spots search inside Host modal
  const filteredSpotsForHosting = useMemo(() => {
    if (!spotSearchQuery.trim()) return sortTrending(spots).slice(0, 10);
    const q = spotSearchQuery.toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    return spots.filter(s => {
      const hay = `${s.title || ''} ${s.neighborhood || ''} ${s.address || ''} ${s.category || ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }).slice(0, 10);
  }, [spots, spotSearchQuery]);

  const {
    dbExtraSpots: hostDbExtraSpots,
    outsideSpots: hostOutsideSpots,
    loadingOutside: loadingHostOutside,
  } = useOutsidePlacesFallback({
    query: spotSearchQuery,
    ourMatchedSpots: filteredSpotsForHosting,
    enabled: isHostModalOpen && venueMode === 'catalog' && spotSearchQuery.trim().length >= 2,
    knownOrigin: near.status === 'ready' ? near.origin : null,
  });

  const combinedHostSpots = useMemo(() => {
    const base = hostDbExtraSpots.length === 0
      ? filteredSpotsForHosting
      : [...filteredSpotsForHosting, ...hostDbExtraSpots].slice(0, 12);
    if (selectedSpotId != null && !spotSearchQuery.trim()) {
      const match = spots.find(s => String(s.id) === String(selectedSpotId));
      if (match && !base.some(s => String(s.id) === String(match.id))) {
        return [match, ...base];
      }
    }
    return base;
  }, [filteredSpotsForHosting, hostDbExtraSpots, selectedSpotId, spotSearchQuery, spots]);

  const selectedSpot = useMemo(() => {
    if (selectedOutsideSpot) return selectedOutsideSpot;
    return (
      combinedHostSpots.find(s => String(s.id) === String(selectedSpotId)) ||
      spots.find(s => String(s.id) === String(selectedSpotId)) ||
      combinedHostSpots[0] ||
      spots[0]
    );
  }, [selectedOutsideSpot, combinedHostSpots, spots, selectedSpotId]);

  // Format date readable
  const formatOutingDate = (dateStr: string, timeStr?: string) => {
    try {
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        const dateObj = new Date(year, month, day);
        const options: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' };
        return `${dateObj.toLocaleDateString('en-KE', options)}${timeStr ? ` • ${timeStr}` : ''}`;
      }
    } catch (e) {}
    return `${dateStr}${timeStr ? ` • ${timeStr}` : ''}`;
  };

  const [leavingOutingId, setLeavingOutingId] = useState<string | null>(null);

  const findMyAttendee = (plan: OutingPlan): OutingAttendee | undefined => {
    const effectiveUserId = currentUserId || currentUserProfile.handle || 'current-user';
    return plan.attendees?.find(a =>
      a.userId === effectiveUserId ||
      a.userName === currentUserProfile.name ||
      (currentUserProfile.handle && a.userHandle === currentUserProfile.handle)
    );
  };

  // Check user attendee status for a plan (strictly use outing.hostId === currentUserId for host ownership)
  const getAttendeeStatus = (plan: OutingPlan): 'host' | 'joined' | 'pending' | 'none' => {
    if (isOutingHost(plan, currentUserId)) {
      return 'host';
    }
    const myAttendee = findMyAttendee(plan);
    if (!myAttendee || myAttendee.status === 'declined') return 'none';
    return (myAttendee.status === 'joined' || myAttendee.status === 'approved') ? 'joined' : 'pending';
  };

  const handleLeaveClick = async (e: React.MouseEvent, plan: OutingPlan) => {
    e.stopPropagation();
    if (!onLeaveOuting || leavingOutingId === plan.id) return;
    const myAttendee = findMyAttendee(plan);
    if (!myAttendee) return;
    setLeavingOutingId(plan.id);
    try {
      await onLeaveOuting(plan.id, myAttendee.id);
    } finally {
      setLeavingOutingId(prev => (prev === plan.id ? null : prev));
    }
  };

  const handleJoinClick = async (e: React.MouseEvent, plan: OutingPlan): Promise<boolean> => {
    e.stopPropagation();
    if (!isUserSignedIn && !currentUserId) {
      showToast('Please sign in or create an account to request to join outings');
      onOpenAuth();
      return false;
    }

    const currentStatus = getAttendeeStatus(plan);
    if (currentStatus === 'host') {
      showToast('You are the host of this plan!');
      return false;
    }
    if (currentStatus === 'joined') {
      showToast('You are already a confirmed attendee for this outing!');
      return false;
    }
    if (currentStatus === 'pending') {
      showToast('Your request is already pending host approval');
      return false;
    }

    // Check available slots
    const joinedCount = plan.attendees?.filter(a => a.status === 'joined' || a.status === 'approved').length || 0;
    const remainingSlots = Math.max(0, plan.maxAttendees - joinedCount - 1);
    if (remainingSlots <= 0) {
      showToast('This outing has reached maximum attendee capacity.');
      return false;
    }
    track('rsvp', 'outing', plan.id);
    logPlatformEvent('outing_join');

    const newAttendee: OutingAttendee = {
      id: `att-${Date.now()}`,
      outingId: plan.id,
      userId: currentUserId || `usr-${Date.now()}`,
      userName: currentUserProfile.handle || 'Explorer',
      userAvatar: currentUserProfile.avatar || '',
      userHandle: currentUserProfile.handle || '@explorer',
      status: 'pending',
      requestedAt: new Date().toISOString()
    };

    let requested = true;
    try {
      const result = await onRequestJoin(plan.id, newAttendee);
      if (result === false) requested = false;
    } catch (err: any) {
      requested = false;
      showToast(err?.message || "Your request couldn't be sent. Please try again.", { type: 'error' });
    }
    if (requested) {
      showToast('Join request sent to host! Pending approval');
    }
    return requested;
  };

  // Submit Host Plan Form (handles both Create and Edit)
  const handleSubmitPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    if (!isUserSignedIn && !currentUserId) {
      showToast('Please sign in or create an account to host a plan');
      onOpenAuth();
      return;
    }

    if (!editingOuting && !quota.allowed) {
      showToast(outingLimitMessage);
      return;
    }

    if (!editingOuting && quota.attendeeCap !== null && Number(maxAttendees) > quota.attendeeCap) {
      showToast(`Outings can have up to ${quota.attendeeCap} attendees.`);
      return;
    }

    if (coverUploading) {
      showToast('Cover image is still uploading, one moment...');
      return;
    }

    const isCustom = venueMode === 'custom';

    if (isCustom) {
      if (!customSpotTitle.trim()) {
        showToast('Please enter a Venue or Spot Name for your custom outing.');
        return;
      }
    } else {
      if (!selectedSpot) {
        showToast('Please select a target hangout spot or venue.');
        return;
      }
    }

    if (!planDate) {
      showToast('Please choose a date for your outing.');
      return;
    }

    if (!description.trim()) {
      showToast('Please write a short vibe note or plan description.');
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setFormError('');
    try {
      let resolvedSpot = selectedSpot;
      if (!isCustom && selectedSpot?.isOutsidePlace) {
        const res = await persistOutsideSpot(selectedSpot);
        if (!res.uuid) {
          const msg = res.error || 'Could not save this place. Please try again.';
          setFormError(msg);
          showToast(msg, { type: 'error' });
          return;
        }
        resolvedSpot = res.spot;
      }

      if (editingOuting) {
        if (!isOutingHost(editingOuting, currentUserId) || !onUpdateOuting) {
          throw new Error('Only the outing creator can edit this outing.');
        }

        const draft: UpdateOutingDraft = {
          date: planDate,
          time: planTime,
          description: description.trim(),
          maxAttendees: Number(maxAttendees),
          spotId: !isCustom && resolvedSpot?.id != null ? resolvedSpot.id : editingOuting.spotId,
          tags: normalizeOutingTags(selectedTags),
        };

        const diff = buildUpdateOutingPayload(editingOuting, draft);
        if (!diff) {
          showToast('No changes to save.');
          setIsHostModalOpen(false);
          setEditingOuting(null);
          return;
        }

        const updatedOuting = await onUpdateOuting(
          editingOuting,
          draft,
          !isCustom ? resolvedSpot : null
        );

        setSelectedOutingDetail((prev) =>
          prev && prev.id === updatedOuting.id ? updatedOuting : prev
        );
        setManagingOuting((prev) =>
          prev && prev.id === updatedOuting.id ? updatedOuting : prev
        );
        setIsHostModalOpen(false);
        setEditingOuting(null);
        setDescription('');
        setSelectedTags([]);
        setTagInput('');
        setSelectedOutsideSpot(null);
        return;
      }

      const spotTitle = isCustom ? customSpotTitle.trim() : resolvedSpot.title;
      const spotAddress = isCustom ? (customSpotAddress.trim() || 'Nairobi Area') : (resolvedSpot.address || resolvedSpot.neighborhood || '');
      const spotCategory = isCustom ? customSpotCategory : resolvedSpot.category;
      const spotImage = isCustom
        ? (customSpotImage.trim() || getCategoryFallbackImage(customSpotCategory))
        : (resolvedSpot.img || resolvedSpot.images?.[0] || getCategoryFallbackImage(resolvedSpot.category));

      const newPlan: OutingPlan = {
        id: `out-${Date.now()}`,
        hostId: currentUserId || `host-${Date.now()}`,
        hostName: currentUserProfile.handle || 'RADAA member',
        hostAvatar: currentUserProfile.avatar || '',
        hostHandle: currentUserProfile.handle || '@host',
        isHostVerified: currentUserProfile.is_verified === true, // RADA-approved only; the database re-checks this on save
        spotId: isCustom ? undefined : resolvedSpot.id,
        spotTitle,
        spotAddress,
        spotImage,
        spotCategory,
        date: planDate,
        time: planTime,
        maxAttendees: Number(maxAttendees),
        currentAttendeesCount: 1, // host
        description: description.trim(),
        accessType,
        tags: normalizeOutingTags(selectedTags),
        status: 'active',
        createdAt: new Date().toISOString(),
        attendees: []
      };

      await onCreateOuting(newPlan);
      showToast(`Outing Plan "${spotTitle}" Published!`);
      setIsHostModalOpen(false);
      setDescription('');
      setSelectedTags([]);
      setTagInput('');
      setCustomSpotTitle('');
      setCustomSpotAddress('');
      setCustomSpotImage('');
      setSelectedOutsideSpot(null);
      setVenueMode('catalog');
    } catch (err: any) {
      const msg = err?.message || (editingOuting ? 'Could not update outing.' : 'Could not publish outing plan');
      setFormError(msg);
      showToast(msg, { type: 'error' });
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <section className="px-3 sm:px-4 py-4 space-y-4 max-w-lg md:max-w-3xl min-[900px]:max-w-none mx-auto pb-24 min-[900px]:pb-8">
      {/* =====================================================================
          SECTION 1: HOST A PLAN (own card, separate from search & filters)
          ===================================================================== */}
      <div className="bg-gradient-to-br from-[#E0533C]/10 via-white to-white dark:from-[#E0533C]/15 dark:via-[#1C1A1E] dark:to-[#1C1A1E] border border-[#E0533C]/25 rounded-3xl p-4 shadow-xs">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E0533C] shrink-0" />
              <h1 className="text-base font-black text-slate-900 dark:text-slate-100 tracking-tight">
                Outings & Public Plans
              </h1>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Got a plan? Host it and let the community join.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!isUserSignedIn && !currentUserId) {
                showToast('Please sign in to host a plan');
                onOpenAuth();
                return;
              }
              if (!quota.allowed) {
                showToast(outingLimitMessage);
                return;
              }
              openCreateOutingModal();
            }}
            className="px-4 py-2.5 rounded-2xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black shadow-md shadow-orange-500/20 transition flex items-center gap-1.5 cursor-pointer active:scale-95 shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Host a Plan</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          SECTION 2: SEARCH + CATEGORY / LOCATION FILTERS (separate card)
          ===================================================================== */}
      <div className="bg-white dark:bg-[#1C1A1E] border border-slate-200/90 dark:border-slate-800 rounded-3xl p-4 shadow-xs space-y-3">
        <h2 className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
          <Search className="w-3 h-3 text-[#E0533C]" />
          <span>Find a plan</span>
        </h2>

        {/* Venue/Host/Vibe Search Bar */}
        <div className="relative flex items-center">
          <Search className="w-4 h-4 absolute left-3.5 text-slate-400 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search venue, host, or vibe (e.g. Alchemist, Jazz, Karura)..."
            className="w-full pl-10 pr-8 py-2.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-slate-800 rounded-2xl text-xs focus:outline-none focus:ring-2 focus:ring-[#E0533C] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 text-slate-400 hover:text-slate-600 p-1"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Dynamic Filters (Dynamic Location & Category) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
          {/* Dynamic Location Search / Type Input with RADA Autocomplete */}
          <RadaAreaCombobox
            value={selectedLocation}
            onChange={setSelectedLocation}
            options={dynamicLocations}
          />

          {/* Category Filter Dropdown (17 RADA S05 Categories) */}
          <div className="relative" ref={catRef}>
            <div className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none">
              {selectedCategory !== 'all' ? (
                <SpotCategoryTile category={selectedCategory} size="xs" />
              ) : (
                <Filter className="w-3.5 h-3.5 text-[#E0533C]" />
              )}
            </div>
            <button
              type="button"
              aria-label="Filter by RADAA Category"
              aria-haspopup="listbox"
              aria-expanded={catOpen}
              onClick={() => setCatOpen((v) => !v)}
              className={`w-full pl-9 pr-9 py-2.5 bg-slate-50 dark:bg-black/40 border rounded-2xl text-xs font-bold text-left text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer transition ${catOpen ? 'border-[#E0533C] ring-2 ring-[#E0533C]/20' : 'border-slate-200 dark:border-slate-800'}`}
            >
              <span className="block truncate">{RADA_10_CATEGORIES.find((c) => c.id === selectedCategory)?.label ?? 'All Categories'}</span>
            </button>
            <ChevronDown className={`w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none transition-transform ${catOpen ? 'rotate-180' : ''}`} />
            {catOpen && (
              <ul
                role="listbox"
                aria-label="RADAA categories"
                className="absolute left-0 right-0 top-full mt-1.5 z-30 max-h-72 overflow-y-auto p-1.5 bg-white dark:bg-[#1C1A1E] border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-lg shadow-black/10"
              >
                {RADA_10_CATEGORIES.map((cat) => {
                  const active = cat.id === selectedCategory;
                  return (
                    <li key={cat.id} role="option" aria-selected={active}>
                      <button
                        type="button"
                        onClick={() => { setSelectedCategory(cat.id); setCatOpen(false); }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs text-left cursor-pointer transition ${active ? 'bg-[#E0533C]/10 text-[#E0533C] font-extrabold' : 'font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06]'}`}
                      >
                        <span className="flex items-center gap-2 min-w-0 flex-1">
                          {cat.id === 'all' ? (
                            <span className="w-5 h-5 rounded-md inline-flex items-center justify-center shrink-0 bg-[#E0533C]/12 text-[#E0533C]">
                              <Compass className="w-3 h-3" />
                            </span>
                          ) : (
                            <SpotCategoryTile category={cat.id} size="xs" />
                          )}
                          <span className="truncate">{cat.label}</span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
        <NearYouControl className="pt-0.5" />
      </div>

      {/* Outings Count & Active Status */}
      <div className="flex items-center justify-between px-1 text-xs">
        <span className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Compass className="w-3.5 h-3.5 text-[#E0533C]" />
          <span>{filteredOutings.length === 1 ? '1 outing' : `${filteredOutings.length} outings`}</span>
        </span>
        <div className="flex items-center gap-2">
          {(Boolean(selectedLocation && selectedLocation !== 'All Locations') || selectedCategory !== 'all' || searchQuery.trim() !== '' || savedOnly || near.active) && (
            <button
              type="button"
              onClick={() => {
                setSelectedLocation('');
                setSelectedCategory('all');
                setSearchQuery('');
                setSavedOnly(false);
                near.clear();
              }}
              className="text-[11px] text-[#E0533C] hover:underline font-bold flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          )}
          <span className="text-[11px] text-slate-400 font-medium truncate max-w-[200px]">
            {[near.active ? (near.radiusKm ? `Within ${near.radiusKm} km` : 'Near You') : '', selectedLocation && selectedLocation !== 'All Locations' ? selectedLocation : '', selectedCategory !== 'all' ? RADA_10_CATEGORIES.find(c => c.id === selectedCategory)?.label : ''].filter(Boolean).join(' • ')}
          </span>
        </div>
      </div>

      {/* Outings Feed Cards */}
      {filteredOutings.length > 0 ? (
        <div className="space-y-3.5 md:space-y-0 md:grid md:grid-cols-2 xl:grid-cols-3 md:gap-4 md:items-start">
          {filteredOutings.map((plan) => {
            const attendeeStatus = getAttendeeStatus(plan);
            const joinedAttendees = plan.attendees?.filter(a => a.status === 'joined' || a.status === 'approved') || [];
            const pendingAttendees = plan.attendees?.filter(a => a.status === 'pending') || [];
            // Host is 1 attendee
            const totalOccupied = joinedAttendees.length + 1;
            const remainingSlots = Math.max(0, plan.maxAttendees - totalOccupied);
            const isFull = remainingSlots === 0;

            return (
              <div
                key={plan.id}
                onClick={() => setSelectedOutingDetail(plan)}
                className="bg-white dark:bg-[#1C1A1E] border border-slate-200/90 dark:border-slate-800 rounded-3xl p-4 shadow-sm hover:border-[#E0533C]/50 transition-all cursor-pointer group space-y-3.5 text-slate-900 dark:text-slate-100"
              >
                {/* Host Profile Header */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={(e) => openHostProfile(plan, e)}
                    className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer hover:opacity-85 transition focus:outline-none"
                    aria-label={`View ${hostLabel(plan)}'s profile`}
                  >
                    <div
                      className="w-10 h-10 rounded-full bg-cover bg-center shrink-0 border-2 border-slate-200 dark:border-slate-700 shadow-2xs"
                      style={{ backgroundImage: `url('${optimizedUrl(plan.hostAvatar || '', 96)}')` }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <span className="font-extrabold text-xs text-slate-900 dark:text-slate-100 truncate hover:underline">
                          {hostLabel(plan)}
                        </span>
                        <VerifiedBadge status={plan.isHostVerified ? 'verified' : 'none'} size="sm" />
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-orange-100 dark:bg-orange-950/60 text-[#E0533C] uppercase tracking-wider shrink-0 ml-1">
                          Host
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {plan.hostHandle || '@host'} • Nairobi
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {attendeeStatus === 'host' && (
                      <>
                        {onUpdateOuting && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditOutingModal(plan);
                            }}
                            aria-label="Edit outing"
                            title="Edit outing"
                            className="w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#E0533C] transition cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {onDeleteOuting && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteOutingError('');
                              setOutingPendingDelete(plan);
                            }}
                            aria-label="Delete outing"
                            title="Delete outing"
                            className="w-8 h-8 rounded-full flex items-center justify-center bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/70 transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={(e) => handleToggleSave(plan, e)}
                      aria-label={savedIds.has(plan.id) ? 'Remove from saved' : 'Save outing'}
                      aria-pressed={savedIds.has(plan.id)}
                      className="w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-[#E0533C] transition cursor-pointer"
                    >
                      <Bookmark className={`w-4 h-4 ${savedIds.has(plan.id) ? 'fill-[#E0533C] text-[#E0533C]' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* Target Spot Banner & Details */}
                <div className="flex gap-3 bg-slate-50 dark:bg-black/30 p-2.5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80">
                  <div
                    className="w-20 h-20 rounded-xl bg-cover bg-center shrink-0 border border-slate-200 dark:border-slate-700 relative overflow-hidden"
                    style={{ backgroundImage: `url('${optimizedUrl(plan.spotImage || '', 240)}')` }}
                  />
                  <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                    <div>
                      <h3 className="font-black text-sm text-slate-900 dark:text-slate-100 group-hover:text-[#E0533C] transition truncate">
                        {plan.spotTitle}
                      </h3>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1 truncate mt-0.5 font-medium">
                        <MapPin className="w-3 h-3 text-[#E0533C] shrink-0" />
                        <span className="truncate">{plan.spotAddress || 'Nairobi'}</span>
                      </p>
                    </div>

                    {/* Date & Time Tag + Distance */}
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 flex items-center gap-1 shadow-2xs">
                        <Calendar className="w-3 h-3 text-[#E0533C]" />
                        <span>{formatOutingDate(plan.date, plan.time)}</span>
                      </span>
                      {near.active && distanceByOutingId[String(plan.id)] != null && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-[#2D6A4F] text-white flex items-center gap-1 shadow-2xs">
                          <Navigation className="w-2.5 h-2.5" />
                          <span>{formatKm(distanceByOutingId[String(plan.id)])}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Plan Description / Vibe Note */}
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed font-normal">
                  {plan.description}
                </p>

                {/* Spots + people */}
                <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-white/10">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {joinedAttendees.length > 0 && (
                        <div className="flex items-center -space-x-2 shrink-0">
                          {joinedAttendees.slice(0, 3).map((att) => (
                            <img loading="lazy" decoding="async" key={att.id} src={att.userAvatar} alt={att.userName} title={att.userName}
                              className="w-6 h-6 rounded-full object-cover border-2 border-white dark:border-[#1C1A1E]" />
                          ))}
                          {joinedAttendees.length > 3 && (
                            <span className="w-6 h-6 rounded-full bg-slate-200 dark:bg-slate-700 text-[9px] font-extrabold flex items-center justify-center border-2 border-white dark:border-[#1C1A1E]">+{joinedAttendees.length - 3}</span>
                          )}
                        </div>
                      )}
                      <span className={`text-[12px] font-extrabold ${isFull ? 'text-slate-500' : remainingSlots <= 2 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-100'}`}>
                        {isFull ? 'Plan full' : `${remainingSlots} ${remainingSlots === 1 ? 'spot' : 'spots'} left`}
                      </span>
                    </div>
                    <span className="text-[11px] font-semibold text-slate-400">{totalOccupied} of {plan.maxAttendees} going</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-white/10 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-[#E0533C] to-[#EE8A47] transition-all" style={{ width: `${Math.min(100, Math.round((totalOccupied / Math.max(1, plan.maxAttendees)) * 100))}%` }} />
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-stretch gap-2" onClick={(e) => e.stopPropagation()}>
                  {attendeeStatus === 'host' && (
                    <>
                      <button type="button" onClick={() => setManagingOuting(plan)} className={`${OUTING_BTN_SOFT} flex-1 relative`}>
                        <UserCheck className="w-4 h-4 text-[#E0533C]" />
                        <span>Manage</span>
                        {pendingAttendees.length > 0 && (
                          <span className="min-w-5 h-5 px-1.5 rounded-full bg-[#E0533C] text-white text-[11px] font-black flex items-center justify-center">{pendingAttendees.length}</span>
                        )}
                      </button>
                      <button type="button" onClick={() => onOpenOutingChat?.(plan)} className={`${OUTING_BTN_PRIMARY} flex-1`}>
                        <MessageSquare className="w-4 h-4" />
                        <span>Chat</span>
                      </button>
                    </>
                  )}

                  {attendeeStatus === 'pending' && (
                    <div className={`${OUTING_BTN_STATUS} flex-1 bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300`}>
                      <Clock className="w-4 h-4" />
                      <span>Waiting for host approval</span>
                    </div>
                  )}

                  {attendeeStatus === 'joined' && (
                    <>
                      <div className={`${OUTING_BTN_STATUS} bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2.5 text-[12px] whitespace-nowrap`}>
                        <Check className="w-4 h-4 stroke-[3] shrink-0" />
                        <span>You're in</span>
                      </div>
                      <button type="button" onClick={() => onOpenOutingChat?.(plan)} className={`${OUTING_BTN_PRIMARY} flex-1 min-w-0 px-2.5 text-[12px] whitespace-nowrap`}>
                        <MessageSquare className="w-4 h-4 shrink-0" />
                        <span className="truncate">Group chat</span>
                      </button>
                      <button
                        type="button"
                        disabled={leavingOutingId === plan.id}
                        onClick={(e) => handleLeaveClick(e, plan)}
                        aria-label="Leave outing"
                        className="min-h-[44px] rounded-2xl px-2.5 bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-[12px] font-bold active:scale-[0.98] transition flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <LogOut className="w-3.5 h-3.5 shrink-0" />
                        <span>{leavingOutingId === plan.id ? 'Leaving…' : 'Leave'}</span>
                      </button>
                    </>
                  )}

                  {attendeeStatus === 'none' && (
                    isFull ? (
                      <div className="flex-1"><WaitlistButton outingId={String(plan.id)} onError={(msg) => showToast(msg, { type: 'error' })} /></div>
                    ) : (
                      <button type="button" onClick={(e) => handleJoinClick(e, plan)} className={`${OUTING_BTN_PRIMARY} flex-1`}>
                        <Users className="w-4 h-4" />
                        <span>Request to join</span>
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Empty State */
        <div className="bg-white dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 rounded-3xl p-8 text-center space-y-3 shadow-sm text-slate-900 dark:text-slate-100">
          <div className="w-12 h-12 rounded-2xl bg-orange-50 dark:bg-orange-950/60 text-[#E0533C] flex items-center justify-center mx-auto shadow-2xs">
            <Compass className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
              No outings match these filters. Be the first to host one!
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
              Try adjusting your location, category, or access type filters, or create a brand new public hangout.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
            {(selectedLocation !== 'All Locations' || selectedCategory !== 'all' || searchQuery.trim() !== '') && (
              <button
                type="button"
                onClick={() => {
                  setSelectedLocation('All Locations');
                  setSelectedCategory('all');
                    setSearchQuery('');
                }}
                className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold rounded-xl text-xs transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Filters</span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreateOutingModal}
              className="px-4 py-2 bg-[#E0533C] hover:bg-orange-700 text-white font-bold rounded-xl text-xs shadow-sm transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 stroke-[3]" />
              <span>Host a Plan</span>
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          HOST A PLAN SHEET
          ========================================================================= */}
      {isHostModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center animate-in fade-in duration-200">
          <div className="relative w-full sm:max-w-md max-h-[94vh] bg-white dark:bg-[#1C1A1E] text-slate-900 dark:text-slate-100 rounded-t-[2rem] sm:rounded-[2rem] overflow-hidden shadow-2xl flex flex-col animate-in slide-in-from-bottom-6 duration-300">
            {/* Header */}
            <div className="shrink-0 px-5 pt-5 pb-4 bg-gradient-to-br from-[#E0533C]/12 via-white to-white dark:from-[#E0533C]/15 dark:via-[#1C1A1E] dark:to-[#1C1A1E]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#E0533C] shrink-0" />
                    <h3 className="text-[22px] font-black leading-tight tracking-tight">
                      {editingOuting ? 'Edit outing' : 'Host a plan'}
                    </h3>
                  </div>
                  <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-1">
                    {editingOuting
                      ? 'Update the spot, schedule, capacity or vibe tags.'
                      : 'Pick a spot, set the time and let people join.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setIsHostModalOpen(false);
                    setEditingOuting(null);
                    setFormError('');
                  }}
                  aria-label="Close"
                  className="w-9 h-9 shrink-0 rounded-full bg-slate-100 dark:bg-white/[0.08] flex items-center justify-center active:scale-95 transition cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Form */}
            <form onSubmit={handleSubmitPlan} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-y-auto px-5 pt-2 pb-5 space-y-6">

                {/* Where */}
                <section className="space-y-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />Where
                  </p>

                  {(!editingOuting || editingOuting.spotId == null) && (
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-white/[0.06]">
                      <button
                        type="button"
                        onClick={() => setVenueMode('catalog')}
                        className={`h-9 rounded-xl text-[12px] font-extrabold transition cursor-pointer ${venueMode === 'catalog' ? 'bg-white dark:bg-[#1C1A1E] text-[#E0533C] shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                      >
                        Browse spots
                      </button>
                      <button
                        type="button"
                        onClick={() => setVenueMode('custom')}
                        className={`h-9 rounded-xl text-[12px] font-extrabold transition cursor-pointer flex items-center justify-center gap-1 ${venueMode === 'custom' ? 'bg-white dark:bg-[#1C1A1E] text-[#E0533C] shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[3]" />Custom venue
                      </button>
                    </div>
                  )}

                  {venueMode === 'catalog' ? (
                    <div className="space-y-3">
                      <div className="relative">
                        <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                        <input
                          type="text"
                          value={spotSearchQuery}
                          onChange={(e) => setSpotSearchQuery(e.target.value)}
                          placeholder="Search spots"
                          className="w-full rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.04] pl-10 pr-10 py-3 text-[14px] font-semibold outline-none focus:border-[#E0533C] focus:ring-2 focus:ring-[#E0533C]/15 transition"
                        />
                        {spotSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setSpotSearchQuery('')}
                            aria-label="Clear search"
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      <div className="flex gap-2.5 overflow-x-auto hide-scrollbar -mx-5 px-5 py-1 snap-x">
                        {combinedHostSpots.map((spot) => {
                          const isSelected = !selectedOutsideSpot && String(selectedSpotId) === String(spot.id);
                          return (
                            <button
                              type="button"
                              key={spot.id}
                              onClick={() => {
                                setSelectedOutsideSpot(null);
                                setSelectedSpotId(spot.id);
                              }}
                              className={`w-40 shrink-0 snap-start text-left rounded-2xl overflow-hidden border transition active:scale-[0.98] cursor-pointer ${
                                isSelected
                                  ? 'border-[#E0533C] ring-2 ring-[#E0533C]/30 bg-[#E0533C]/[0.06]'
                                  : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.04]'
                              }`}
                            >
                              {spot.img ? (
                                <div
                                  className="h-20 bg-cover bg-center bg-slate-100 dark:bg-white/[0.06] relative"
                                  style={{ backgroundImage: `url('${optimizedUrl(spot.img, 320)}')` }}
                                >
                                  {isSelected && (
                                    <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-[#E0533C] text-white flex items-center justify-center shadow-sm">
                                      <Check className="w-3 h-3 stroke-[3]" />
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <SpotCategoryPlaceholder category={getSpotCategoryIds(spot)[0] || spot.category} compact className="h-20 relative">
                                  {isSelected && (
                                    <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-[#E0533C] text-white flex items-center justify-center shadow-sm">
                                      <Check className="w-3 h-3 stroke-[3]" />
                                    </span>
                                  )}
                                </SpotCategoryPlaceholder>
                              )}
                              <div className="p-2.5">
                                <h4 className="font-extrabold text-[12px] truncate">{spot.title}</h4>
                                <p className="text-[11px] text-slate-500 truncate">{spot.neighborhood || spot.address}</p>
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {spotSearchQuery.trim().length >= 2 && combinedHostSpots.length < 5 && (loadingHostOutside || hostOutsideSpots.length > 0) && (
                        <div className="space-y-2 pt-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                More places
                              </span>
                              <NotOnRadaaBadge size="xs" />
                            </div>
                            {loadingHostOutside && hostOutsideSpots.length === 0 && (
                              <span className="text-[10px] font-bold text-slate-400">Searching...</span>
                            )}
                          </div>
                          {hostOutsideSpots.length > 0 && (
                            <div className="flex gap-2.5 overflow-x-auto hide-scrollbar -mx-5 px-5 py-1 snap-x">
                              {hostOutsideSpots.map((spot) => {
                                const isSelected = selectedOutsideSpot?.id === spot.id;
                                return (
                                  <button
                                    type="button"
                                    key={spot.id}
                                    onClick={() => setSelectedOutsideSpot(spot)}
                                    className={`w-40 shrink-0 snap-start text-left rounded-2xl overflow-hidden border transition active:scale-[0.98] cursor-pointer ${
                                      isSelected
                                        ? 'border-[#E0533C] ring-2 ring-[#E0533C]/30 bg-[#E0533C]/[0.06]'
                                        : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.04]'
                                    }`}
                                  >
                                    <SpotCategoryPlaceholder category={getSpotCategoryIds(spot)[0] || spot.category} compact className="h-20 relative">
                                      <NotOnRadaaBadge size="xs" className="absolute top-1.5 left-1.5" />
                                      {isSelected && (
                                        <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#E0533C] text-white flex items-center justify-center shadow-sm">
                                          <Check className="w-3 h-3 stroke-[3]" />
                                        </span>
                                      )}
                                    </SpotCategoryPlaceholder>
                                    <div className="p-2.5">
                                      <h4 className="font-extrabold text-[12px] truncate">{spot.title}</h4>
                                      <p className="text-[11px] text-slate-500 truncate">{spot.address || spot.neighborhood || spot.category}</p>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3">
                        <p className="text-[12px] text-slate-500 dark:text-slate-400 min-w-0 truncate">
                          Selected: <span className="font-extrabold text-slate-800 dark:text-slate-100">{selectedSpot?.title}</span>{selectedSpot?.neighborhood ? ` · ${selectedSpot.neighborhood}` : ''}
                        </p>
                        {!editingOuting && (
                          <button
                            type="button"
                            onClick={() => {
                              setVenueMode('custom');
                              if (spotSearchQuery.trim()) setCustomSpotTitle(spotSearchQuery.trim());
                            }}
                            className="text-[12px] font-extrabold text-[#E0533C] shrink-0 cursor-pointer"
                          >
                            Not listed? Add it
                          </button>
                        )}
                      </div>
                    </div>
                  ) : editingOuting ? (
                    <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/70 dark:border-white/10 p-4 space-y-2">
                      <p className="text-[13px] font-extrabold text-slate-900 dark:text-slate-100">
                        {editingOuting.spotTitle}
                      </p>
                      {editingOuting.spotAddress && (
                        <p className="text-[12px] text-slate-500 dark:text-slate-400">
                          {editingOuting.spotAddress}
                        </p>
                      )}
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Switch to &ldquo;Browse spots&rdquo; above if you want to move this outing to a RADAA spot.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/70 dark:border-white/10 p-4 space-y-4">
                      <label className="block">
                        <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 block mb-1.5">Venue name</span>
                        <input
                          type="text"
                          required={venueMode === 'custom'}
                          value={customSpotTitle}
                          onChange={(e) => setCustomSpotTitle(e.target.value)}
                          placeholder="e.g. Java House Westlands"
                          className="w-full rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1C1A1E] px-4 py-3 text-[14px] font-semibold outline-none focus:border-[#E0533C] focus:ring-2 focus:ring-[#E0533C]/15 transition"
                        />
                      </label>

                      <label className="block">
                        <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 block mb-1.5">Area or address</span>
                        <input
                          type="text"
                          value={customSpotAddress}
                          onChange={(e) => setCustomSpotAddress(e.target.value)}
                          placeholder="e.g. Ojijo Road, Parklands"
                          className="w-full rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1C1A1E] px-4 py-3 text-[14px] font-semibold outline-none focus:border-[#E0533C] focus:ring-2 focus:ring-[#E0533C]/15 transition"
                        />
                      </label>

                      <div>
                        <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 block mb-1.5">Category</span>
                        <RadaSelect
                          ariaLabel="Spot category"
                          value={customSpotCategory}
                          onChange={setCustomSpotCategory}
                          options={SPOT_CATEGORIES.map((cat) => ({
                            value: cat.id,
                            label: cat.label,
                            icon: <SpotCategoryTile category={cat.id} size="xs" />,
                          }))}
                          buttonClassName="bg-white dark:bg-[#1C1A1E] border-slate-200 dark:border-white/10 py-3 text-[14px] font-semibold"
                        />
                      </div>

                      <div>
                        <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 flex items-center justify-between mb-1.5">
                          <span>Cover photo</span>
                          <span className="font-semibold text-slate-400">Optional</span>
                        </span>
                        <input
                          ref={coverInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) handleCoverPicked(f);
                          }}
                        />
                        {customSpotImage ? (
                          <div className="relative h-36 rounded-2xl overflow-hidden bg-slate-100 dark:bg-white/[0.06]">
                            <img loading="lazy" decoding="async" src={customSpotImage} alt="Cover preview" className="w-full h-full object-cover" />
                            <div className="absolute top-2 right-2 flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => coverInputRef.current?.click()}
                                disabled={coverUploading}
                                className="px-3 py-1.5 rounded-full bg-black/55 text-white text-[11px] font-bold backdrop-blur-md cursor-pointer disabled:opacity-60"
                              >
                                Change
                              </button>
                              <button
                                type="button"
                                onClick={() => setCustomSpotImage('')}
                                aria-label="Remove cover image"
                                className="w-8 h-8 rounded-full bg-black/55 text-white flex items-center justify-center backdrop-blur-md cursor-pointer"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                            {coverUploading && (
                              <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                <Loader2 className="w-5 h-5 text-white animate-spin" />
                              </div>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => coverInputRef.current?.click()}
                            disabled={coverUploading}
                            className="w-full h-28 rounded-2xl border border-dashed border-[#E0533C]/40 bg-[#E0533C]/[0.05] text-slate-600 dark:text-slate-300 flex flex-col items-center justify-center gap-1.5 active:scale-[0.99] transition cursor-pointer disabled:opacity-60"
                          >
                            {coverUploading ? (
                              <>
                                <Loader2 className="w-5 h-5 animate-spin text-[#E0533C]" />
                                <span className="text-[12px] font-bold">Uploading...</span>
                              </>
                            ) : (
                              <>
                                <ImagePlus className="w-5 h-5 text-[#E0533C]" />
                                <span className="text-[13px] font-extrabold">Add a cover photo</span>
                                <span className="text-[11px] text-slate-400">We pick one for you if you skip this</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {/* When */}
                <section className="space-y-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <Calendar className="w-3.5 h-3.5 text-[#E0533C]" />When
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <RadaDatePicker
                      ariaLabel="Date"
                      min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}
                      value={planDate}
                      onChange={setPlanDate}
                      buttonClassName="bg-slate-50 dark:bg-white/[0.04] border-slate-200 dark:border-white/10 py-3 text-[13px] font-semibold"
                    />
                    <RadaTimePicker
                      ariaLabel="Time"
                      value={planTime}
                      onChange={setPlanTime}
                      align="right"
                      buttonClassName="bg-slate-50 dark:bg-white/[0.04] border-slate-200 dark:border-white/10 py-3 text-[13px] font-semibold"
                    />
                  </div>
                </section>

                {/* Who */}
                <section className="space-y-3">

                  <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.04] p-4">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[13px] font-extrabold">
                        Max attendees
                        
                      </span>
                      <span className="text-[22px] font-black text-[#E0533C] leading-none">{maxAttendees}</span>
                    </div>
                    <div className="flex items-center gap-3 mt-3">
                      <button
                        type="button"
                        aria-label="Fewer attendees"
                        onClick={() => setMaxAttendees(prev => Math.max(2, prev - 1))}
                        className="w-9 h-9 shrink-0 rounded-full bg-white dark:bg-white/[0.08] shadow-sm text-slate-700 dark:text-slate-200 font-black text-base flex items-center justify-center active:scale-95 transition cursor-pointer"
                      >
                        -
                      </button>
                      <input
                        type="range"
                        min={2}
                        max={editingOuting ? Math.max(attendeeMax, editingOuting.maxAttendees) : attendeeMax}
                        value={maxAttendees}
                        onChange={(e) => setMaxAttendees(parseInt(e.target.value, 10))}
                        className="flex-1 accent-[#E0533C]"
                      />
                      <button
                        type="button"
                        aria-label="More attendees"
                        onClick={() =>
                          setMaxAttendees((prev) =>
                            Math.min(
                              editingOuting ? Math.max(attendeeMax, editingOuting.maxAttendees) : attendeeMax,
                              prev + 1
                            )
                          )
                        }
                        className="w-9 h-9 shrink-0 rounded-full bg-white dark:bg-white/[0.08] shadow-sm text-slate-700 dark:text-slate-200 font-black text-base flex items-center justify-center active:scale-95 transition cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </section>

                {/* Vibe */}
                <section className="space-y-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <Compass className="w-3.5 h-3.5 text-[#E0533C]" />The vibe
                  </p>
                  <textarea
                    required
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="e.g. Sundowner DJ set and woodfired tacos. Looking for easygoing music lovers!"
                    className="w-full rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.04] px-4 py-3 text-[14px] leading-relaxed outline-none focus:border-[#E0533C] focus:ring-2 focus:ring-[#E0533C]/15 resize-none transition"
                  />
                </section>

                {/* Tags */}
                <section className="space-y-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <Tag className="w-3.5 h-3.5 text-[#E0533C]" />Tags
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {OUTING_SUGGESTED_TAGS.map((tag) => {
                      const active = selectedTags.some((t) => t.toLowerCase() === tag.toLowerCase());
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => toggleOutingTag(tag)}
                          className={`px-3 py-1.5 rounded-full text-[12px] font-bold border transition cursor-pointer ${
                            active
                              ? 'bg-[#E0533C] border-[#E0533C] text-white'
                              : 'bg-slate-50 dark:bg-white/[0.04] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 hover:border-[#E0533C]/50'
                          }`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                  {selectedTags.some(
                    (t) => !OUTING_SUGGESTED_TAGS.some((s) => s.toLowerCase() === t.toLowerCase())
                  ) && (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedTags
                        .filter((t) => !OUTING_SUGGESTED_TAGS.some((s) => s.toLowerCase() === t.toLowerCase()))
                        .map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 pl-3 pr-2 py-1 rounded-full bg-[#E0533C]/10 text-[#E0533C] text-[12px] font-extrabold"
                          >
                            <span>#{tag}</span>
                            <button
                              type="button"
                              aria-label={`Remove tag ${tag}`}
                              onClick={() => toggleOutingTag(tag)}
                              className="p-0.5 hover:opacity-75 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addCustomOutingTag();
                        }
                      }}
                      placeholder="Add custom tag (e.g. Jazz, Rooftop)"
                      maxLength={28}
                      className="flex-1 min-w-0 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.04] px-3.5 py-2.5 text-[13px] font-semibold outline-none focus:border-[#E0533C] focus:ring-2 focus:ring-[#E0533C]/15 transition"
                    />
                    <button
                      type="button"
                      disabled={!tagInput.trim()}
                      onClick={addCustomOutingTag}
                      className="px-4 rounded-2xl bg-slate-100 dark:bg-white/[0.08] text-slate-800 dark:text-slate-100 text-[12px] font-extrabold disabled:opacity-40 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </section>

                {!editingOuting && (
                  <TemplatePicker
                    userId={currentUserId}
                    current={{ spotId: selectedSpotId, description, maxAttendees, accessType, tags: selectedTags }}
                    onApply={(d) => {
                      if (d.spotId != null) setSelectedSpotId(d.spotId);
                      if (typeof d.description === 'string') setDescription(d.description);
                      if (typeof d.maxAttendees === 'number') setMaxAttendees(clampAttendees(myPlan, d.maxAttendees));
                      if (Array.isArray(d.tags)) setSelectedTags(d.tags);
                    }}
                  />
                )}
              </div>

              {/* Sticky footer */}
              <div
                className="shrink-0 px-5 pt-3 border-t border-slate-100 dark:border-white/10 bg-white dark:bg-[#1C1A1E] space-y-2.5"
                style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
              >
                {formError && (
                  <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}
                <button type="submit" disabled={isSubmitting} className={`${OUTING_BTN_PRIMARY} w-full`}>
                  {isSubmitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : editingOuting ? (
                    <Pencil className="w-4 h-4 stroke-[2.5]" />
                  ) : (
                    <CalendarPlus className="w-4 h-4 stroke-[2.5]" />
                  )}
                  <span>
                    {isSubmitting
                      ? editingOuting
                        ? 'Saving...'
                        : 'Publishing...'
                      : editingOuting
                        ? 'Save changes'
                        : 'Publish plan'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          OUTING DETAIL / ATTENDEES MODAL
          ========================================================================= */}
      {selectedOutingDetail && (() => {
        const plan = activeSelectedOutingDetail || selectedOutingDetail;
        const status = getAttendeeStatus(plan);
        const joined = (plan.attendees || []).filter(a => a.status === 'joined' || a.status === 'approved');
        const pendingCount = (plan.attendees || []).filter(a => a.status === 'pending').length;
        const spotsLeft = Math.max(0, plan.maxAttendees - (joined.length + 1));
        const saved = savedIds.has(plan.id);
        const close = () => setSelectedOutingDetail(null);
        return (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center animate-in fade-in duration-200" onClick={close}>
            <div
              className="relative w-full sm:max-w-md max-h-[94vh] bg-white dark:bg-[#1C1A1E] text-slate-900 dark:text-slate-100 rounded-t-[2rem] sm:rounded-[2rem] overflow-hidden shadow-2xl flex flex-col animate-in slide-in-from-bottom-6 duration-300"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Hero */}
              <div className="relative h-56 shrink-0 bg-cover bg-center" style={{ backgroundImage: `url('${optimizedUrl(plan.spotImage || '', 640)}')` }}>
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/10" />
                <div className="absolute top-3 left-3 right-3 flex items-center justify-between">
                  <span />
                  <button type="button" onClick={close} aria-label="Close" className="w-9 h-9 rounded-full bg-black/40 backdrop-blur-md text-white flex items-center justify-center active:scale-95 transition cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="absolute bottom-4 left-5 right-5 text-white">
                  <h3 className="text-[22px] font-black leading-tight tracking-tight">{plan.spotTitle}</h3>
                  <p className="text-[13px] text-white/80 flex items-center gap-1.5 mt-1">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{plan.spotAddress || 'Nairobi'}</span>
                  </p>
                </div>
              </div>

              {/* Body */}
              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.05] p-3">
                    <Calendar className="w-4 h-4 text-[#E0533C]" />
                    <p className="text-[12px] font-extrabold mt-1.5 leading-tight">{formatOutingDate(plan.date, plan.time)}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">When</p>
                  </div>
                  <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.05] p-3">
                    <Users className="w-4 h-4 text-[#E0533C]" />
                    <p className="text-[12px] font-extrabold mt-1.5 leading-tight">{spotsLeft === 0 ? 'Full' : `${spotsLeft} left`}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">of {plan.maxAttendees} spots</p>
                  </div>
                </div>

                {/* Host */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={(e) => openHostProfile(plan, e)}
                    className="flex items-center gap-3 min-w-0 text-left cursor-pointer hover:opacity-85 transition focus:outline-none"
                    aria-label={`View ${hostLabel(plan)}'s profile`}
                  >
                    <div className="w-11 h-11 rounded-full bg-cover bg-center border-2 border-white dark:border-[#1C1A1E] shadow-sm shrink-0" style={{ backgroundImage: `url('${optimizedUrl(plan.hostAvatar || '', 96)}')` }} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-extrabold text-[14px] truncate hover:underline">{hostLabel(plan)}</span>
                        <VerifiedBadge status={plan.isHostVerified ? 'verified' : 'none'} size="sm" />
                      </div>
                      <span className="text-[12px] text-slate-500 dark:text-slate-400 truncate block">Host {plan.hostHandle ? `· ${plan.hostHandle}` : ''} · Tap to view profile</span>
                    </div>
                  </button>
                  <button type="button" onClick={(e) => handleToggleSave(plan, e)} aria-pressed={saved}
                    className={`shrink-0 h-9 px-3.5 rounded-full text-[12px] font-extrabold inline-flex items-center gap-1.5 transition active:scale-95 cursor-pointer ${saved ? 'bg-[#E0533C]/10 text-[#E0533C]' : 'bg-slate-100 dark:bg-white/[0.07] text-slate-700 dark:text-slate-200'}`}>
                    <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-[#E0533C]' : ''}`} />
                    {saved ? 'Saved' : 'Save'}
                  </button>
                </div>

                {/* About */}
                {plan.description && (
                  <div>
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400 mb-1.5">About this plan</p>
                    <p className="text-[14px] leading-relaxed text-slate-700 dark:text-slate-300">{plan.description}</p>
                  </div>
                )}

                {/* Tags */}
                {Array.isArray(plan.tags) && normalizeOutingTags(plan.tags).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {normalizeOutingTags(plan.tags).map((tag) => (
                      <span
                        key={tag}
                        className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-white/[0.07] text-slate-700 dark:text-slate-200 text-[11px] font-bold"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                {/* Who is going */}
                <div>
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400 mb-2">Going ({joined.length + 1})</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={(e) => openHostProfile(plan, e)}
                      className="inline-flex items-center gap-2 pl-1 pr-3 py-1 rounded-full bg-[#E0533C]/10 text-[12px] font-bold cursor-pointer hover:bg-[#E0533C]/20 transition"
                    >
                      <img loading="lazy" decoding="async" src={plan.hostAvatar} alt="" className="w-6 h-6 rounded-full object-cover" />
                      <span className="truncate max-w-[110px]">{hostLabel(plan)}</span>
                      <span className="text-[9px] font-black text-[#E0533C] uppercase">Host</span>
                    </button>
                    {joined.map((att) => (
                      <button
                        type="button"
                        key={att.id}
                        onClick={(e) => openAttendeeProfile(att, e)}
                        className="inline-flex items-center gap-2 pl-1 pr-3 py-1 rounded-full bg-slate-100 dark:bg-white/[0.07] text-[12px] font-bold cursor-pointer hover:bg-slate-200 dark:hover:bg-white/[0.14] transition"
                      >
                        <img loading="lazy" decoding="async" src={att.userAvatar} alt="" className="w-6 h-6 rounded-full object-cover" />
                        <span className="truncate max-w-[110px]">{att.userName}</span>
                      </button>
                    ))}
                  </div>
                  {joined.length === 0 && <p className="text-[12px] text-slate-400 mt-2">Be the first to join.</p>}
                </div>
              </div>

              {/* Actions */}
              <div className="shrink-0 p-4 pt-3 border-t border-slate-100 dark:border-white/10 space-y-2 bg-white/95 dark:bg-[#1C1A1E]/95 backdrop-blur" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
                <div className="flex flex-wrap items-stretch gap-2">
                  {status === 'host' && (
                    <>
                      <button type="button" onClick={() => setManagingOuting(plan)} className={`${OUTING_BTN_SOFT} flex-1`}>
                        <UserCheck className="w-4 h-4 text-[#E0533C]" />
                        <span>Manage</span>
                        {pendingCount > 0 && <span className="min-w-5 h-5 px-1.5 rounded-full bg-[#E0533C] text-white text-[11px] font-black flex items-center justify-center">{pendingCount}</span>}
                      </button>
                      <button type="button" onClick={() => { onOpenOutingChat?.(plan); close(); }} className={`${OUTING_BTN_PRIMARY} flex-1`}>
                        <MessageSquare className="w-4 h-4" />
                        <span>Chat</span>
                      </button>
                    </>
                  )}
                  {status === 'joined' && (
                    <>
                      <div className={`${OUTING_BTN_STATUS} bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2.5 text-[12px] whitespace-nowrap`}>
                        <Check className="w-4 h-4 stroke-[3] shrink-0" /><span>You're in</span>
                      </div>
                      <button type="button" onClick={() => { onOpenOutingChat?.(plan); close(); }} className={`${OUTING_BTN_PRIMARY} flex-1 min-w-0 px-2.5 text-[12px] whitespace-nowrap`}>
                        <MessageSquare className="w-4 h-4 shrink-0" /><span className="truncate">Group chat</span>
                      </button>
                      <button
                        type="button"
                        disabled={leavingOutingId === plan.id}
                        onClick={(e) => handleLeaveClick(e, plan)}
                        aria-label="Leave outing"
                        className="min-h-[44px] rounded-2xl px-2.5 bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-[12px] font-bold active:scale-[0.98] transition flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <LogOut className="w-3.5 h-3.5 shrink-0" />
                        <span>{leavingOutingId === plan.id ? 'Leaving…' : 'Leave'}</span>
                      </button>
                    </>
                  )}
                  {status === 'pending' && (
                    <div className={`${OUTING_BTN_STATUS} flex-1 bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300`}>
                      <Clock className="w-4 h-4" /><span>Waiting for host approval</span>
                    </div>
                  )}
                  {status === 'none' && (
                    <button type="button" disabled={spotsLeft === 0} onClick={async (e) => { const ok = await handleJoinClick(e, plan); if (ok) close(); }} className={`${OUTING_BTN_PRIMARY} flex-1`}>
                      <Users className="w-4 h-4" /><span>{spotsLeft === 0 ? 'Plan full' : 'Request to join'}</span>
                    </button>
                  )}
                </div>
                {status === 'host' && (onUpdateOuting || onDeleteOuting) && (
                  <div className="flex items-stretch gap-2">
                    {onUpdateOuting && (
                      <button
                        type="button"
                        onClick={() => openEditOutingModal(plan)}
                        className={`${OUTING_BTN_SOFT} flex-1`}
                      >
                        <Pencil className="w-4 h-4 text-[#E0533C]" />
                        <span>Edit outing</span>
                      </button>
                    )}
                    {onDeleteOuting && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteOutingError('');
                          setOutingPendingDelete(plan);
                        }}
                        className="min-h-[44px] rounded-2xl px-3 flex-1 bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-[13px] font-bold active:scale-[0.98] transition flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Delete outing</span>
                      </button>
                    )}
                  </div>
                )}
                <div className="flex items-stretch gap-2">
                  <button type="button" onClick={() => handleShareOutingLink(plan)} className={`${OUTING_BTN_SOFT} flex-1`}>
                    <Share2 className="w-4 h-4 text-[#E0533C]" /><span>Share plan</span>
                  </button>
                  <button type="button" onClick={() => handleCopyOutingLink(plan)} aria-label="Copy link" className={`${OUTING_BTN_SOFT} w-12 px-0`}>
                    <Link2 className="w-4 h-4 text-[#E0533C]" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          HOST ATTENDEE MANAGEMENT MODAL
          ========================================================================= */}
      {activeManagingOuting && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#1C1A1E] text-slate-900 dark:text-slate-100 rounded-t-[2rem] sm:rounded-[2rem] max-w-md w-full overflow-hidden shadow-2xl animate-in slide-in-from-bottom-6 duration-300 flex flex-col max-h-[92vh]">
            {/* Modal Header */}
            <div className="px-5 pt-5 pb-3 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white flex items-center justify-center shadow-lg shadow-[#E0533C]/25">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-[16px] font-black tracking-tight text-slate-900 dark:text-slate-100">Manage guests</h3>
                  <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate max-w-[230px]">
                    {activeManagingOuting.spotTitle} • {formatOutingDate(activeManagingOuting.date, activeManagingOuting.time)}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setManagingOuting(null)}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 flex items-center justify-center active:scale-95 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="px-5 pb-6 pt-1 overflow-y-auto space-y-5 text-[13px]">
              {/* Capacity & Outing Summary Card */}
              <div className="p-3.5 bg-slate-50 dark:bg-white/[0.05] rounded-3xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <img loading="lazy" decoding="async"
                      src={activeManagingOuting.spotImage}
                      alt={activeManagingOuting.spotTitle}
                      className="w-11 h-11 rounded-2xl object-cover shrink-0"
                    />
                    <div className="min-w-0">
                      <h4 className="font-extrabold text-[14px] text-slate-900 dark:text-slate-100 truncate">
                        {activeManagingOuting.spotTitle}
                      </h4>
                      <p className="text-[10px] text-slate-400 truncate">
                        {activeManagingOuting.spotAddress}
                      </p>
                    </div>
                  </div>

                </div>

                {/* Capacity progress */}
                {(() => {
                  const confirmedCount = (activeManagingOuting.attendees || []).filter(a => a.status === 'joined' || a.status === 'approved').length + 1; // + host
                  const remaining = Math.max(0, activeManagingOuting.maxAttendees - confirmedCount);
                  const isFull = remaining === 0;
                  const pct = Math.min(100, Math.round((confirmedCount / activeManagingOuting.maxAttendees) * 100));
                  return (
                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between text-[11px] font-bold">
                        <span className="text-slate-600 dark:text-slate-400 flex items-center gap-1">
                          <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                          <span>Squad: {confirmedCount} / {activeManagingOuting.maxAttendees} Filled</span>
                        </span>
                        <span className={isFull ? 'text-rose-500 font-extrabold' : 'text-emerald-600 font-extrabold'}>
                          {isFull ? 'Outing Full' : `${remaining} slots left`}
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-200 dark:bg-white/10 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#E0533C] to-[#EE8A47] rounded-full transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* 1. Pending Join Requests */}
              {(() => {
                const pendingList = (activeManagingOuting.attendees || []).filter(a => a.status === 'pending');
                const confirmedCount = (activeManagingOuting.attendees || []).filter(a => a.status === 'joined' || a.status === 'approved').length + 1;
                const isFull = confirmedCount >= activeManagingOuting.maxAttendees;

                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="font-extrabold text-[14px] text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>Pending Join Requests ({pendingList.length})</span>
                      </h4>
                      {pendingList.length > 0 && (
                        <span className="inline-flex items-center h-6 px-2.5 rounded-full bg-[#E0533C]/10 text-[#E0533C] text-[10px] font-extrabold tracking-wide">
                          Needs action
                        </span>
                      )}
                    </div>

                    {pendingList.length === 0 ? (
                      <div className="p-4 bg-slate-50/50 dark:bg-black/20 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-1">
                        <p className="font-bold text-xs text-slate-700 dark:text-slate-300">
                          No pending join requests right now.
                        </p>
                        <p className="text-[11px] text-slate-400">
                          When explorers request to join this plan, their profile and approval actions will appear here.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {pendingList.map((applicant) => (
                          <div
                            key={applicant.id}
                            className="p-3.5 bg-slate-50 dark:bg-white/[0.05] rounded-3xl space-y-3"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <button
                                type="button"
                                onClick={(e) => openAttendeeProfile(applicant, e)}
                                className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer hover:opacity-85 transition"
                              >
                                <img loading="lazy" decoding="async"
                                  src={applicant.userAvatar}
                                  alt={applicant.userName}
                                  className="w-11 h-11 rounded-full object-cover shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <h5 className="font-black text-[14px] text-slate-900 dark:text-slate-100 truncate hover:underline">
                                      {applicant.userName}
                                    </h5>
                                    <VerifiedBadge status="verified" size="xs" />
                                  </div>
                                  <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                    {applicant.userHandle || '@explorer'} • Nairobi Hangouts
                                  </p>
                                </div>
                              </button>

                              <span className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-slate-100 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 text-[10px] font-extrabold tracking-wide shrink-0">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#E0533C]" />
                                Pending
                              </span>
                            </div>

                            {/* Action buttons: Approve and Decline */}
                            <div className="flex items-center gap-2 pt-1 border-0">
                              <button
                                type="button"
                                disabled={isProcessingAction === applicant.id || isFull}
                                onClick={() => handleApproveApplicant(activeManagingOuting.id, applicant.id)}
                                className={`${OUTING_BTN_SMALL_PRIMARY} flex-1`}
                              >
                                <Check className="w-3.5 h-3.5 stroke-[3]" />
                                <span>{isProcessingAction === applicant.id ? 'Approving…' : isFull ? 'Plan full' : 'Approve'}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isProcessingAction === applicant.id}
                                onClick={() => handleDeclineApplicant(activeManagingOuting.id, applicant.id)}
                                className={`${OUTING_BTN_SMALL_SOFT} px-4`}
                              >
                                <X className="w-3.5 h-3.5" />
                                <span>Decline</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 2. Confirmed Attendees & Host */}
              {(() => {
                const confirmedList = (activeManagingOuting.attendees || []).filter(a => a.status === 'joined' || a.status === 'approved');

                return (
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 bg-slate-50 dark:bg-slate-900/40 border border-slate-200/80 dark:border-slate-800 rounded-xl px-3 py-2">
                      <Bookmark className="w-3.5 h-3.5 text-[#E0533C]" />
                      <span>
                        Saved by {saveCounts[activeManagingOuting.id] ?? 0} {(saveCounts[activeManagingOuting.id] ?? 0) === 1 ? 'person' : 'people'}
                      </span>
                    </p>
                    <h4 className="font-extrabold text-xs text-slate-900 dark:text-slate-100 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>Confirmed Squad ({confirmedList.length + 1})</span>
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium">
                        Host + Approved Members
                      </span>
                    </h4>

                    <div className="space-y-1.5">
                      {/* Host line */}
                      <div className="p-2.5 rounded-xl bg-orange-50/70 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-900/40 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={(e) => openHostProfile(activeManagingOuting, e)}
                          className="flex items-center gap-2 min-w-0 text-left cursor-pointer hover:opacity-85 transition"
                        >
                          <img loading="lazy" decoding="async"
                            src={activeManagingOuting.hostAvatar}
                            alt="Host"
                            className="w-8 h-8 rounded-full object-cover border border-orange-300 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1">
                              <span className="font-extrabold text-xs hover:underline truncate">{hostLabel(activeManagingOuting)}</span>
                              <VerifiedBadge status={activeManagingOuting.isHostVerified ? 'verified' : 'none'} size="xs" />
                            </div>
                            <span className="text-[9px] text-[#E0533C] font-black uppercase">Host & Organizer</span>
                          </div>
                        </button>
                        <span className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full bg-[#E0533C]/10 text-[#E0533C] text-[10px] font-extrabold tracking-wide shrink-0">
                          <Check className="w-3 h-3 stroke-[3]" />
                          Confirmed
                        </span>
                      </div>

                      {/* Confirmed / Approved applicants */}
                      {confirmedList.map((att) => (
                        <div
                          key={att.id}
                          className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2"
                        >
                          <button
                            type="button"
                            onClick={(e) => openAttendeeProfile(att, e)}
                            className="flex items-center gap-2 min-w-0 text-left cursor-pointer hover:opacity-85 transition"
                          >
                            <img loading="lazy" decoding="async"
                              src={att.userAvatar}
                              alt={att.userName}
                              className="w-8 h-8 rounded-full object-cover border border-slate-300 dark:border-slate-700 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1">
                                <span className="font-bold text-xs hover:underline truncate">{att.userName}</span>
                                <VerifiedBadge status="verified" size="xs" />
                              </div>
                              <span className="text-[10px] text-slate-400 truncate block">{att.userHandle || '@explorer'}</span>
                            </div>
                          </button>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full bg-[#E0533C]/10 text-[#E0533C] text-[10px] font-extrabold tracking-wide">
                              <Check className="w-3 h-3 stroke-[3]" />
                              Approved
                            </span>
                            {onRevokeAttendee && att.userId && (
                              <button
                                type="button"
                                disabled={revokeBusy && revokeTarget?.attendee.id === att.id}
                                onClick={() => {
                                  setRevokeError('');
                                  setRevokeTarget({ outing: activeManagingOuting, attendee: att });
                                }}
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-[10px] font-extrabold transition cursor-pointer disabled:opacity-50"
                              >
                                <UserMinus className="w-3 h-3" />
                                <span>Revoke approval</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Modal Footer with Group Chat Shortcut */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-black/20 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpenOutingChat?.(activeManagingOuting);
                  setManagingOuting(null);
                }}
                className="flex-1 py-3 px-4 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer active:scale-95 text-xs"
              >
                <MessageSquare className="w-4 h-4" />
                <span>Open Outing Group Chat</span>
              </button>

              <button
                type="button"
                onClick={() => setManagingOuting(null)}
                className="py-3 px-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-2xl transition cursor-pointer text-xs"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          REVOKE APPROVAL CONFIRMATION DIALOG
          ========================================================================= */}
      {revokeTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="revoke-attendee-dialog-title"
          className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => {
            if (!revokeBusy) {
              setRevokeTarget(null);
              setRevokeError('');
            }
          }}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <UserMinus className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="revoke-attendee-dialog-title" className="text-sm font-black text-slate-900 dark:text-white">
                    Revoke approval?
                  </h3>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                    {revokeTarget.attendee.userHandle || revokeTarget.attendee.userName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={revokeBusy}
                aria-label="Close"
                onClick={() => {
                  setRevokeTarget(null);
                  setRevokeError('');
                }}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <span className="font-bold text-slate-900 dark:text-white">
                {revokeTarget.attendee.userHandle || revokeTarget.attendee.userName}
              </span>{' '}
              will be moved back to pending for <span className="font-bold text-slate-900 dark:text-white">{revokeTarget.outing.spotTitle}</span> and will lose approved access to the group chat.
            </p>

            {revokeError && (
              <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 px-3 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{revokeError}</span>
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={revokeBusy}
                onClick={() => {
                  setRevokeTarget(null);
                  setRevokeError('');
                }}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revokeBusy}
                onClick={async () => {
                  if (!onRevokeAttendee || revokeBusy) return;
                  setRevokeBusy(true);
                  setRevokeError('');
                  try {
                    await onRevokeAttendee(revokeTarget.outing.id, revokeTarget.attendee.userId);
                    setRevokeTarget(null);
                  } catch (err: any) {
                    const msg = err?.message || 'Could not revoke approval. Please try again.';
                    setRevokeError(msg);
                    showToast(msg, { type: 'error' });
                  } finally {
                    setRevokeBusy(false);
                  }
                }}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {revokeBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Revoking...</span>
                  </>
                ) : (
                  <span>Revoke approval</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          DELETE OUTING CONFIRMATION DIALOG
          ========================================================================= */}
      {outingPendingDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-outing-dialog-title"
          className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => {
            if (!deleteOutingBusy) {
              setOutingPendingDelete(null);
              setDeleteOutingError('');
            }
          }}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="delete-outing-dialog-title" className="text-sm font-black text-slate-900 dark:text-white">
                    Delete outing?
                  </h3>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                    {outingPendingDelete.spotTitle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deleteOutingBusy}
                aria-label="Close"
                onClick={() => {
                  setOutingPendingDelete(null);
                  setDeleteOutingError('');
                }}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              Deleting <span className="font-bold text-slate-900 dark:text-white">{outingPendingDelete.spotTitle}</span> will permanently remove this outing and all of its participants. This cannot be undone.
            </p>

            {deleteOutingError && (
              <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 px-3 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{deleteOutingError}</span>
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={deleteOutingBusy}
                onClick={() => {
                  setOutingPendingDelete(null);
                  setDeleteOutingError('');
                }}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteOutingBusy}
                onClick={async () => {
                  if (!onDeleteOuting || deleteOutingBusy) return;
                  const targetId = outingPendingDelete.id;
                  setDeleteOutingBusy(true);
                  setDeleteOutingError('');
                  try {
                    await onDeleteOuting(targetId);
                    setOutingPendingDelete(null);
                    setSelectedOutingDetail((prev) => (prev && prev.id === targetId ? null : prev));
                    setManagingOuting((prev) => (prev && prev.id === targetId ? null : prev));
                    if (editingOuting && editingOuting.id === targetId) {
                      setIsHostModalOpen(false);
                      setEditingOuting(null);
                    }
                  } catch (err: any) {
                    const msg = err?.message || 'Could not delete this outing. Please try again.';
                    setDeleteOutingError(msg);
                    showToast(msg, { type: 'error' });
                  } finally {
                    setDeleteOutingBusy(false);
                  }
                }}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {deleteOutingBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <span>Delete outing</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

    </section>
  );
};
export default OutingsTab;
