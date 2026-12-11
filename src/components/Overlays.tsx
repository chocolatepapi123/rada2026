
import { DISCOVER_VISIBLE } from '../lib/featureFlags.ts';
import { useUnclaimedSpots, mergeSpots, formatOpeningHours } from '../lib/spotsFeed.ts';
import React, { useState, useEffect } from 'react';
import { PlanFromEventSheet } from './PlanFromEventSheet.tsx';
import { RadaDatePicker, RadaSelect, RadaTimePicker } from './RadaPickers.tsx';
import { track } from '../lib/tracking';
import { WeatherChip } from './WeatherChip';
import { SpotDetailSections } from './SpotDetailSections';
import { SpotHangoutsModal } from './SpotHangoutsModal.tsx';
import { isRadaaSpotId } from '../lib/spotHangouts.ts';
import { listSpotDiaryEntries, type SpotDiaryEntry } from '../lib/hangouts.ts';
import { useActivePromotions, offerRankMap, offerPromoKey, sortByPromotion } from '../lib/promotions';
import { OfferPoster } from './OfferPoster.tsx';
import { isOfferActive, formatOfferTimeRange, findSpotForOffer, safeExternalUrl } from '../lib/offers.ts';
import { searchProfiles, type CloudProfileHit } from '../lib/socialsCloud.ts';
import { getStoredLanguage, saveStoredLanguage, translations, type AppLanguage } from '../utils/i18n.ts';
import { SupportAndInfoModal } from './SupportAndInfoModal.tsx';
import { useEventCategories } from '../lib/externalEvents.ts';
import { getEventCategoryLabels } from '../utils/eventUtils.ts';
import { 
  X, 
  Car,  
  MapPin, 
  Calendar, 
  Clock, 
  ShieldAlert, 
  CheckCircle2, 
  Users, 
  ArrowLeft, 
  ExternalLink, 
  QrCode,
  Star,
  MessageSquare,
  Image as ImageIcon,
  ChevronRight,
  Bell,
  Lock,
  Trash2,
  Eye,
  HelpCircle,
  FileText,
  Share2,
  Sliders,
  Compass,
  Percent,
  Tag,
  Check,
  Bookmark,
  KeyRound,
  Trees,
  Plus,
  Globe,
  Instagram,
  Phone,
  Building2,
  Gamepad2,
  Video,
  Copy,
  Pencil,
  Ticket,
  Camera,
  MoreVertical,
  Loader2,
  ShieldOff
} from 'lucide-react';
import { BlockedUsersSection } from './BlockedUsersSection.tsx';
import { 
  SpotItem, 
  EventItem, 
  CinemaMovie,
  DatingProfile, 
  EmergencyContact,
  Review,
  UserProfile,
  SavedItem,
  BusinessOffer,
  OutingPlan
} from '../types.ts';
import { BusinessBadge } from './BusinessBadge.tsx';
import { shareContent } from '../utils/shareUtils.ts';
import {
  getNotificationPermission,
  isPushEnabledPref,
  requestPwaNotificationPermission,
  setPushEnabledPref,
  showPwaNotification,
} from '../lib/pwaNotifications.ts';
import { getSpotMenuHeading } from '../utils/spotMenuUtils.ts';
import { EventsExplorer } from './EventsExplorer.tsx';
import { CinemaExplorer } from './CinemaExplorer.tsx';
import { SpotsExplorer } from './SpotsExplorer.tsx';
import { useLocationPreference } from '../lib/geo.ts';
import { pickTrendingSpots } from '../lib/trendingSpots.ts';
import { getEventPriceLabel, getSourceLabel, isOnlineEvent } from '../utils/eventUtils.ts';
import { deduplicateAndLimitPhotos, readFilesAsDataUrls } from '../utils/mediaUtils.ts';
import { AdminConfirmModal } from './AdminConfirmModal.tsx';
import { ReviewReplyBlock } from './RetentionBits';
import { SpotCategoryBadges } from './SpotCategoryBadge.tsx';
import { safeExternalWebsite } from '../lib/outsideSpots.ts';
import { getSpotCategoryIds } from '../lib/spotCategories.ts';
import { NotOnRadaaBadge, SpotCategoryPlaceholder } from './OutsidePlacesSection.tsx';
import { isOwnReview } from '../lib/reviewUtils.ts';

interface OverlaysProps {
  // Overlays state
  activeOverlay: string | null;
  onCloseOverlay: () => void;

  spots: SpotItem[];
  events?: EventItem[];
  cinemaMovies?: CinemaMovie[];
  offers?: BusinessOffer[];
  onOpenSpotDetails: (spot: SpotItem) => void;
  onOpenEventDetails?: (event: EventItem) => void;
  onBookCinema?: (movie: CinemaMovie) => void;

  // Spot View Modal
  selectedSpot: SpotItem | null;
  onCloseSpotModal: () => void;
  onPlanDateFromSpot: (spot: SpotItem) => void;
  onPostReview: (spotId: number | string, review: Review, spotHint?: SpotItem) => void;
  onAddSpotImage: (spotId: number | string, imgUrl: string, spotHint?: SpotItem) => void;
  onAddSpotImages?: (spotId: number | string, imgUrls: string[], spotHint?: SpotItem) => void;
  onRequireAuth?: (actionName: string, actionCallback: () => void) => void;

  // Event View Modal
  selectedEvent: EventItem | null;
  onCloseEventModal: () => void;
  onToggleGoing: (event: EventItem) => void;
  goingEventIds: Array<number | string>;
  onBuyEventTicket: (event: EventItem) => void;
  /** People I chat with, for "Go with someone". */
  planFriends?: { handle: string }[];
  onPlanWithFriends?: (event: EventItem, opts: { handles: string[]; meetTime: string }) => Promise<string | null>;

  // Current User Profile
  currentUserProfile: UserProfile;
  onUpdateCurrentUserProfile: (profile: Partial<UserProfile>) => void;

  // QR Modal
  qrPassTitle: string | null;
  onCloseQrModal: () => void;

  // Plan a date workflow (SPEC 5: allow free browsing across all categories)
  isPlanDateModalOpen: boolean;
  onClosePlanDateModal: () => void;
  onSelectSpotForDate: (spot: SpotItem) => void;
  datePlanningSpot: SpotItem | null;
  onConfirmDateInvite: (spot: SpotItem, date: string, time: string) => void;

  // Create Group Modal
  isCreateGroupOpen: boolean;
  onCloseCreateGroup: () => void;
  discoveryProfiles: DatingProfile[];
  onCreateGroup: (name: string, members: string[]) => void;

  // Dedicated View All (SPEC 3: strictly display items matching that category only)
  viewAllTitle: string | null;
  viewAllCategory?: string | null;
  onCloseViewAll: () => void;

  // SOS & Profile & Settings
  isGpsBroadcasting: boolean;
  onToggleGps: () => void;
  emergencyContacts: EmergencyContact[];
  onAddEmergencyContact: (name: string, phone: string) => void;
  onDeleteEmergencyContact?: (id: string) => void;

  // Theme
  isDarkMode: boolean;

  showToast: (msg: string, options?: any) => void;
  selectedLocation?: string;
  activeCategory?: string;
  activeCategories?: string[];
  onOpenSaved?: () => void;
  onOpenAccountSettings?: () => void;
  savedCount?: number;
  savedItems?: SavedItem[];
  onToggleSave?: (item: any, kind: 'spot' | 'event' | 'offer') => void;
  onNavigateToCalendar?: (dateStr?: string, eventId?: number | string) => void;
  /** Opens the venue map for a live event (coordinates are looked up on demand) */
  onOpenEventMap?: (event: EventItem) => void;
  currentUserId?: string | null;
  authenticatedUserId?: string | null;
  isUserSignedIn?: boolean;
  onViewUserProfile?: (profile: UserProfile) => void;
  onUpdateAttendeeStatus?: (outingId: string, attendeeId: string, status: 'approved' | 'declined') => Promise<boolean | void>;
  onOpenOutingChat?: (outing: OutingPlan) => Promise<void>;
  onRefreshOutings?: () => void;
  onEnsureOutsideSpotSaved?: (spot: SpotItem) => Promise<SpotItem | null>;
  onEditEvent?: (event: EventItem) => void;
  isAdmin?: boolean;
  onDeleteSpot?: (spot: SpotItem) => Promise<void> | void;
  onDeleteReview?: (spotId: number | string, review: Review, spotHint?: SpotItem) => Promise<void> | void;
  onSelectOverlay?: (overlayId: string) => void;
}

export const Overlays: React.FC<OverlaysProps> = ({
  activeOverlay,
  onCloseOverlay,
  onSelectOverlay,
  selectedLocation,
  activeCategory,
  activeCategories,
  spots,
  events = [],
  cinemaMovies = [],
  offers = [],
  savedItems = [],
  onToggleSave,
  onNavigateToCalendar,
  onOpenEventMap,
  onOpenSpotDetails,
  onOpenEventDetails,
  onBookCinema,
  selectedSpot,
  onCloseSpotModal,
  onPlanDateFromSpot,
  onPostReview,
  onAddSpotImage,
  onAddSpotImages,
  onRequireAuth,
  selectedEvent,
  onCloseEventModal,
  onToggleGoing,
  goingEventIds,
  onBuyEventTicket,
  planFriends = [],
  onPlanWithFriends,
  currentUserProfile,
  onUpdateCurrentUserProfile,
  qrPassTitle,
  onCloseQrModal,
  isPlanDateModalOpen,
  onClosePlanDateModal,
  onSelectSpotForDate,
  datePlanningSpot,
  onConfirmDateInvite,
  isCreateGroupOpen,
  onCloseCreateGroup,
  discoveryProfiles,
  onCreateGroup,
  viewAllTitle,
  viewAllCategory,
  onCloseViewAll,
  isGpsBroadcasting,
  onToggleGps,
  emergencyContacts,
  onAddEmergencyContact,
  onDeleteEmergencyContact,
  isDarkMode,
  showToast,
  onOpenSaved,
  onOpenAccountSettings,
  savedCount,
  currentUserId = null,
  authenticatedUserId = null,
  isUserSignedIn = false,
  onViewUserProfile,
  onUpdateAttendeeStatus,
  onOpenOutingChat,
  onRefreshOutings,
  onEnsureOutsideSpotSaved,
  onEditEvent,
  isAdmin = false,
  onDeleteSpot,
  onDeleteReview
}) => {
  // Admin Spot Deletion state
  const [spotToDelete, setSpotToDelete] = useState<SpotItem | null>(null);
  const [hangoutsSpot, setHangoutsSpot] = useState<SpotItem | null>(null);
  const [spotDiaryPreview, setSpotDiaryPreview] = useState<{ items: SpotDiaryEntry[]; hasMore: boolean } | null>(null);
  const [spotDiaryVersion, setSpotDiaryVersion] = useState(0);
  const [planEvent, setPlanEvent] = useState<EventItem | null>(null);
  const [isLegalHelpOpen, setIsLegalHelpOpen] = useState(false);
  const [isBlockedAccountsOpen, setIsBlockedAccountsOpen] = useState(false);
  const { labelMap: eventCategoryLabelMap } = useEventCategories();

  // Spot Active Photo Index & direct photo upload
  const [activeSpotImgIndex, setActiveSpotImgIndex] = useState(0);
  const spotPhotoInputRef = React.useRef<HTMLInputElement | null>(null);

  // Review Submission State with Deduplication Guard & 5-photo limit
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [newReviewRating, setNewReviewRating] = useState(5);
  const [newReviewText, setNewReviewText] = useState('');
  const [reviewPhotos, setReviewPhotos] = useState<string[]>([]);

  // Review owner actions menu & delete confirmation dialog
  const [openReviewMenuId, setOpenReviewMenuId] = useState<string | null>(null);
  const [reviewPendingDelete, setReviewPendingDelete] = useState<Review | null>(null);
  const [isDeletingReview, setIsDeletingReview] = useState(false);
  const [deleteReviewError, setDeleteReviewError] = useState('');

  useEffect(() => {
    setActiveSpotImgIndex(0);
    setShowReviewForm(false);
    setNewReviewText('');
    setReviewPhotos([]);
    setHangoutsSpot(null);
    setOpenReviewMenuId(null);
    setReviewPendingDelete(null);
    setIsDeletingReview(false);
    setDeleteReviewError('');
  }, [selectedSpot?.id]);

  useEffect(() => {
    if (!openReviewMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-review-menu]')) return;
      setOpenReviewMenuId(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenReviewMenuId(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openReviewMenuId]);

  useEffect(() => {
    let cancelled = false;
    setSpotDiaryPreview(null);
    if (!selectedSpot?.id || selectedSpot.isOutsidePlace) return;
    listSpotDiaryEntries({ spotId: selectedSpot.id, limit: 3, offset: 0 })
      .then((res) => {
        if (!cancelled && !res.error) {
          setSpotDiaryPreview({ items: res.items, hasMore: res.hasMore });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSpot?.id, selectedSpot?.isOutsidePlace, spotDiaryVersion]);

  const handleDirectSpotPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !selectedSpot) {
      e.target.value = '';
      return;
    }
    try {
      const dataUrls = await readFilesAsDataUrls(files);
      const existing = (selectedSpot.images && selectedSpot.images.length > 0)
        ? selectedSpot.images
        : [selectedSpot.img].filter(Boolean);
      const result = deduplicateAndLimitPhotos(existing, dataUrls, 10);
      const added = dataUrls.filter((u) => !existing.includes(u)).slice(0, result.addedCount || dataUrls.length);
      if (added.length === 0) {
        showToast(result.exceededLimit ? 'Maximum 10 photos reached for this spot.' : 'Photo already added.');
        return;
      }
      if (onAddSpotImages) {
        onAddSpotImages(selectedSpot.id, added, selectedSpot);
      } else {
        added.forEach((url) => onAddSpotImage(selectedSpot.id, url, selectedSpot));
      }
    } finally {
      e.target.value = '';
    }
  };

  const triggerSpotAddPhotos = () => {
    if (!selectedSpot) return;
    const openPicker = () => spotPhotoInputRef.current?.click();
    if (onRequireAuth) {
      onRequireAuth('add spot photos', openPicker);
    } else {
      openPicker();
    }
  };

  const triggerOpenReviewForm = (nextOpen?: boolean) => {
    if (!selectedSpot) return;
    const targetOpen = nextOpen ?? !showReviewForm;
    if (!targetOpen) {
      setShowReviewForm(false);
      return;
    }
    const openForm = () => setShowReviewForm(true);
    if (onRequireAuth) {
      onRequireAuth('leave a review', openForm);
    } else {
      openForm();
    }
  };

  const handleReviewPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    if (reviewPhotos.length >= 5) {
      showToast('Maximum 5 photos allowed per review.');
      e.target.value = '';
      return;
    }

    const dataUrls = await readFilesAsDataUrls(files);
    const result = deduplicateAndLimitPhotos(reviewPhotos, dataUrls, 5);

    if (result.duplicateCount > 0 && result.addedCount === 0) {
      showToast('Photo already selected.');
    } else if (result.duplicateCount > 0 && result.addedCount > 0) {
      showToast(`Added ${result.addedCount} photo(s).`);
    } else if (result.exceededLimit) {
      showToast('Maximum 5 photos limit reached.');
    } else if (result.addedCount > 0) {
      showToast(`Added ${result.addedCount} photo(s) to review.`);
    }

    setReviewPhotos(result.updatedList);
    e.target.value = '';
  };

  const handleRemoveReviewPhoto = (indexToRemove: number) => {
    setReviewPhotos(prev => prev.filter((_, idx) => idx !== indexToRemove));
    showToast('Photo removed from review.');
  };

  // View All offers: only published & non-expired offers, promoted first then latest to earliest.
  const activePromos = useActivePromotions();
  const sortedOffers = React.useMemo(
    () =>
      sortByPromotion(
        (offers || []).filter((o) => isOfferActive(o)),
        (o) => offerPromoKey(o.id),
        offerRankMap(activePromos),
        (o) => o.createdAt
      ),
    [offers, activePromos]
  );

  useEffect(() => {
    if ((viewAllCategory === 'offers' || viewAllCategory === 'promotions') && sortedOffers.length === 0) {
      onCloseViewAll();
    }
  }, [viewAllCategory, sortedOffers.length, onCloseViewAll]);

  // Spot analytics: one view per spot per session (skip DB writes for outside places).
  useEffect(() => {
    if (selectedSpot?.id !== undefined && selectedSpot?.id !== null && !selectedSpot.isOutsidePlace) {
      track('view', 'spot', selectedSpot.id);
    }
  }, [selectedSpot?.id, selectedSpot?.isOutsidePlace]);

  const handleSubmitReview = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSpot) return;
    if (!newReviewText.trim()) {
      showToast('Please type your review experience.');
      return;
    }

    const existingOwn = authenticatedUserId
      ? (selectedSpot.reviews || []).find((r) => isOwnReview(r, authenticatedUserId))
      : undefined;

    const review: Review = {
      id: existingOwn?.id ? String(existingOwn.id) : `rev-${Date.now()}`,
      user_id: authenticatedUserId || undefined,
      userId: authenticatedUserId || undefined,
      userName: currentUserProfile?.name || 'RADAA member',
      userHandle: currentUserProfile?.handle || '@explorer',
      userAvatar: currentUserProfile?.avatar || '',
      rating: newReviewRating,
      date: 'Just now',
      comment: newReviewText.trim(),
      images: reviewPhotos.length > 0 ? reviewPhotos : undefined
    };

    onPostReview(selectedSpot.id, review, selectedSpot);
    setNewReviewText('');
    setReviewPhotos([]);
    setShowReviewForm(false);
    showToast('Review Submitted');
  };


  // Plan a date DateTime picker state
  const [chosenDate, setChosenDate] = useState('2026-10-25');
  const [chosenTime, setChosenTime] = useState('19:00');
  // SPEC 5: Plan a date - free browsing across all categories
  const [planDateCategory] = useState<string>('all');
  const [localCategoryOverride, setLocalCategoryOverride] = useState<string | null>(null);
  const { spots: unclaimedFeed } = useUnclaimedSpots();
  const { origin } = useLocationPreference();

  // SOS: read the person's real position whenever the SOS screen opens (never a fixed point).
  const [sosCoords, setSosCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [sosLocStatus, setSosLocStatus] = useState<'idle' | 'locating' | 'ready' | 'unavailable'>('idle');
  useEffect(() => {
    if (activeOverlay !== 'sosOverlay') return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setSosLocStatus('unavailable');
      return;
    }
    let cancelled = false;
    setSosLocStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (cancelled) return;
        setSosCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setSosLocStatus('ready');
      },
      () => {
        if (cancelled) return;
        setSosCoords(null);
        setSosLocStatus('unavailable');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
    return () => {
      cancelled = true;
    };
  }, [activeOverlay]);
  const sosLocationUrl = sosCoords
    ? `https://maps.google.com/?q=${sosCoords.lat.toFixed(6)},${sosCoords.lng.toFixed(6)}`
    : null;
  const sosLocationText = sosLocationUrl
    ? `My live location: ${sosLocationUrl}`
    : 'I could not get my location. Please call me right away.';

  useEffect(() => {
    setLocalCategoryOverride(null);
  }, [viewAllCategory]);

  // Create Group State
  const [newGroupName, setNewGroupName] = useState('');
  const [selectedGroupMemberNames, setSelectedGroupMemberNames] = useState<string[]>([]);
  const [groupSearch, setGroupSearch] = useState('');
  const [groupHits, setGroupHits] = useState<CloudProfileHit[]>([]);
  const [groupSearching, setGroupSearching] = useState(false);
  useEffect(() => {
    const q = groupSearch.trim().replace(/^@/, '');
    if (q.length < 2) { setGroupHits([]); setGroupSearching(false); return; }
    setGroupSearching(true);
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const hits = await searchProfiles(q, 12);
        if (!cancelled) setGroupHits(hits);
      } catch {
        if (!cancelled) setGroupHits([]);
      } finally {
        if (!cancelled) setGroupSearching(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [groupSearch]);

  // Emergency contact creation
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');

  // Active App Language
  const [appLang, setAppLang] = useState<AppLanguage>(() => getStoredLanguage());

  useEffect(() => {
    const handleLangChange = (e: any) => {
      if (e.detail) setAppLang(e.detail);
    };
    window.addEventListener('rada_language_changed', handleLangChange);
    return () => window.removeEventListener('rada_language_changed', handleLangChange);
  }, []);

  // Settings State (SPEC 6: Redesign Settings like Instagram/TikTok)
  const [is2FAEnabled, setIs2FAEnabled] = useState(true);
  const [pushNotifications, setPushNotifications] = useState<boolean>(
    () => isPushEnabledPref() && getNotificationPermission() !== 'denied'
  );
  const [datingDiscoverable, setDatingDiscoverable] = useState(true);

  useEffect(() => {
    const syncPush = () => {
      setPushNotifications(isPushEnabledPref() && getNotificationPermission() !== 'denied');
    };
    window.addEventListener('rada:push-pref-changed', syncPush);
    return () => window.removeEventListener('rada:push-pref-changed', syncPush);
  }, []);

  return (
    <>
      {/* SPOT DETAILS MODAL (SPEC 1: Multi-photos carousel & reviews photo upload only) */}
      {selectedSpot && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] overflow-y-auto flex flex-col animate-in fade-in duration-200">
          <div className="sticky top-0 z-20 bg-white/95 dark:bg-[#121113]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
            <div className="max-w-2xl mx-auto w-full px-4 py-3 flex items-center justify-between">
              <button
                onClick={onCloseSpotModal}
                className="w-9 h-9 rounded-full bg-[#F8F8F6] dark:bg-[#1C1A1E] flex items-center justify-center text-slate-700 dark:text-slate-200"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h3 className="font-black text-sm uppercase tracking-wider text-slate-500">
                Spot Hub & Reviews
              </h3>
              <div className="flex items-center gap-1.5">
                {(() => {
                  const isSpotSaved = savedItems.some(s => String(s.id) === String(selectedSpot.id) && s.kind === 'spot');
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        onToggleSave?.(selectedSpot, 'spot');
                      }}
                      className={`w-9 h-9 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs ${
                        isSpotSaved
                          ? 'bg-[#E0533C] text-white ring-2 ring-orange-400/40'
                          : 'bg-[#F8F8F6] hover:bg-slate-200 dark:bg-[#1C1A1E] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-[#E0533C]'
                      }`}
                      title={isSpotSaved ? 'Manage Saved Collection' : 'Save to Collection'}
                    >
                      <Bookmark className={`w-4 h-4 ${isSpotSaved ? 'fill-white' : ''}`} />
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    shareContent({
                      kind: 'spot',
                      title: selectedSpot.title,
                      subtitle: selectedSpot.description,
                      text: `Check out ${selectedSpot.title} (${selectedSpot.category}) in ${selectedSpot.address} on RADAA Nairobi!${Number(selectedSpot.rating) > 0 ? ` Rating: ${selectedSpot.rating}/5.` : ''}`,
                      imageUrl: (selectedSpot.images && selectedSpot.images[0]) || selectedSpot.img,
                      location: selectedSpot.address || selectedSpot.neighborhood,
                      category: selectedSpot.category,
                      price: selectedSpot.price,
                      url: window.location.href,
                      onSuccess: showToast,
                      onError: showToast
                    });
                  }}
                  title="Share Spot"
                  className="w-9 h-9 rounded-full bg-[#F8F8F6] dark:bg-[#1C1A1E] flex items-center justify-center text-slate-700 dark:text-slate-200 hover:text-[#E0533C] transition cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedSpot) {
                        setSpotToDelete(selectedSpot);
                      }
                    }}
                    title="Delete Spot (Admin)"
                    className="w-9 h-9 rounded-full bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/60 border border-red-200 dark:border-red-900 flex items-center justify-center text-red-600 dark:text-red-400 transition cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="max-w-2xl mx-auto w-full p-4 space-y-5 flex-1 text-xs pb-20">
            {/* Hidden input for Spot Hub "Add photos" action */}
            <input
              ref={spotPhotoInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={handleDirectSpotPhotoUpload}
            />

            {/* Multi-Photo Carousel Hero (or category-coloured placeholder when no photos) */}
            {(() => {
              const rawImages = (selectedSpot.images && selectedSpot.images.length > 0)
                ? selectedSpot.images
                : [selectedSpot.img].filter(Boolean);
              const allImages = rawImages.filter(Boolean);
              const safeIndex = allImages.length > 0 ? activeSpotImgIndex % allImages.length : 0;
              const currentHeroImg = allImages[safeIndex] || selectedSpot.img || '';
              const isSpotSaved = savedItems.some(s => String(s.id) === String(selectedSpot.id) && s.kind === 'spot');
              const primaryCatId = getSpotCategoryIds(selectedSpot)[0] || selectedSpot.category;

              const heroOverlays = (
                <>
                  {/* Top Save Icon on Spot Image */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSave?.(selectedSpot, 'spot');
                    }}
                    className={`absolute top-3 left-3 z-10 w-9 h-9 rounded-full flex items-center justify-center backdrop-blur-md transition shadow-md cursor-pointer ${
                      isSpotSaved
                        ? 'bg-[#E0533C] text-white ring-2 ring-white/50'
                        : 'bg-black/60 hover:bg-black/85 text-white'
                    }`}
                    title={isSpotSaved ? 'Manage Saved Collection' : 'Save to Collection'}
                  >
                    <Bookmark className={`w-4 h-4 ${isSpotSaved ? 'fill-white' : ''}`} />
                  </button>

                  {selectedSpot.isOutsidePlace && (
                    <NotOnRadaaBadge size="sm" className="absolute top-3 right-3 z-10" />
                  )}

                  {!selectedSpot.isOutsidePlace && selectedSpot.price && (
                    <span className="absolute top-3 right-3 bg-black/75 backdrop-blur-md text-white text-[10px] font-black px-2.5 py-1 rounded-lg">
                      {selectedSpot.price}
                    </span>
                  )}

                  {(() => {
                    const revCount = (selectedSpot.reviews && selectedSpot.reviews.length > 0)
                      ? selectedSpot.reviews.length
                      : (selectedSpot.reviewCount || 0);
                    const hasReviews = revCount > 0;
                    return (
                      <span className="absolute bottom-3 left-3 z-10 bg-white/90 dark:bg-black/90 backdrop-blur-md text-slate-900 dark:text-white text-[10px] font-black px-2.5 py-1 rounded-lg flex items-center gap-1 shadow-xs">
                        <Star className={`w-3.5 h-3.5 ${hasReviews ? 'fill-amber-400 text-amber-400' : 'text-slate-400'}`} />
                        <span>{hasReviews ? `${selectedSpot.rating} (${revCount} ${revCount === 1 ? 'review' : 'reviews'})` : 'No reviews yet'}</span>
                      </span>
                    );
                  })()}

                  {allImages.length > 1 ? (
                    <span className="absolute bottom-3 right-3 bg-black/60 backdrop-blur-md text-white text-[9px] font-bold px-2 py-0.5 rounded-md">
                      {safeIndex + 1} / {allImages.length} photos
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerSpotAddPhotos();
                      }}
                      className="absolute bottom-3 right-3 z-10 bg-black/65 hover:bg-black/85 backdrop-blur-md text-white text-[10px] font-bold px-2.5 py-1 rounded-lg flex items-center gap-1 transition cursor-pointer shadow-xs"
                    >
                      <Camera className="w-3 h-3" />
                      <span>Add photos</span>
                    </button>
                  )}
                </>
              );

              return (
                <div className="space-y-2">
                  {allImages.length > 0 ? (
                    <div
                      className="h-64 rounded-3xl bg-cover bg-center relative shadow-md transition-all duration-300"
                      style={{ backgroundImage: `url('${currentHeroImg}')` }}
                    >
                      {heroOverlays}
                    </div>
                  ) : (
                    <SpotCategoryPlaceholder
                      category={primaryCatId}
                      className="h-64 rounded-3xl relative shadow-md"
                    >
                      {heroOverlays}
                    </SpotCategoryPlaceholder>
                  )}

                  {/* Thumbnail Row if Multiple Images */}
                  {allImages.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto hide-scrollbar py-1">
                      {allImages.map((imgUrl, i) => (
                        <div
                          key={i}
                          onClick={() => setActiveSpotImgIndex(i)}
                          className={`w-14 h-14 rounded-xl bg-cover bg-center shrink-0 cursor-pointer border-2 transition ${
                            i === safeIndex ? 'border-[#E0533C] scale-105' : 'border-transparent opacity-70'
                          }`}
                          style={{ backgroundImage: `url('${imgUrl}')` }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Title, Address & Tags */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xl font-black text-slate-900 dark:text-slate-100">
                  {selectedSpot.title}
                </h2>
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  {selectedSpot.isOutsidePlace && (
                    <NotOnRadaaBadge size="xs" />
                  )}
                  {selectedSpot.hasPendingClaim ? (
                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-800">
                      Proof Under Review
                    </span>
                  ) : null}
                  <SpotCategoryBadges category={selectedSpot.category} extraCategories={selectedSpot.extra_categories} size="sm" className="justify-end" />
                </div>
              </div>
              {selectedSpot.address?.trim() && (
                <p className="text-xs text-slate-500 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />
                  <span>{selectedSpot.address}</span>
                </p>
              )}
              {selectedSpot.exactLocationTag && (
                <p className="text-xs text-[#E0533C] font-semibold flex items-center gap-1">
                  <span>Tag: {selectedSpot.exactLocationTag}</span>
                  {selectedSpot.landmark && <span className="text-slate-400">• Near {selectedSpot.landmark}</span>}
                </p>
              )}
              {(() => {
                const hoursText = typeof selectedSpot.openingHours === 'string'
                  ? selectedSpot.openingHours.trim()
                  : formatOpeningHours(selectedSpot.openingHours);
                if (!hoursText) return null;
                return (
                  <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Hours: {hoursText}</span>
                  </p>
                );
              })()}
              {selectedSpot.description?.trim() && (
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed pt-1">
                  {selectedSpot.description}
                </p>
              )}
              {selectedSpot.isUserUploaded && !selectedSpot.businessId && selectedSpot.is_claimed === false && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  Suggested by the community{selectedSpot.submitted_by_name ? ` (${selectedSpot.submitted_by_name})` : ''}.
                </p>
              )}
            </div>

            {/* ACTION BUTTONS: Uber, Bolt, Add to Plan, View on Calendar, and Plan a Date */}
            <div className="space-y-2 pt-1 pb-1">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    showToast(`Opening Uber to ${selectedSpot.title}...`);
                    window.open(`https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[formatted_address]=${encodeURIComponent(selectedSpot.address || selectedSpot.title)}`, '_blank');
                  }}
                  className="py-3 bg-black text-white hover:bg-slate-800 font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Car className="w-4 h-4" />
                  <span>Request Uber</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    showToast(`Opening Bolt to ${selectedSpot.title}...`);
                    window.open('https://bolt.eu/', '_blank');
                  }}
                  className="py-3 bg-emerald-600 text-white hover:bg-emerald-700 font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Car className="w-4 h-4" />
                  <span>Request Bolt</span>
                </button>
              </div>

              {/* Upcoming Events at this Spot */}
              {(() => {
                const spotEvents = events.filter(e => 
                  (selectedSpot.title && e.location?.toLowerCase().includes(selectedSpot.title.toLowerCase())) ||
                  (e.title && e.title.toLowerCase().includes(selectedSpot.title.toLowerCase())) ||
                  (selectedSpot.businessId && e.businessId === selectedSpot.businessId)
                );
                if (spotEvents.length === 0) return null;
                return (
                  <div className="p-3 bg-orange-50/60 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-900/40 rounded-2xl space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-black uppercase tracking-wider text-[#E0533C] flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>Upcoming Events Here ({spotEvents.length})</span>
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {spotEvents.map(evt => {
                        const isEvtSaved = savedItems.some(s => String(s.id) === String(evt.id) && s.kind === 'event');
                        return (
                          <div key={evt.id} className="p-2 bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl flex items-center justify-between gap-2 shadow-2xs">
                            <div className="min-w-0">
                              <h5 className="font-bold text-xs truncate text-slate-900 dark:text-slate-100">{evt.title}</h5>
                              <button
                                type="button"
                                onClick={() => {
                                  onCloseSpotModal();
                                  onNavigateToCalendar?.(evt.date, evt.id);
                                }}
                                className="text-[10px] font-bold text-[#E0533C] hover:underline flex items-center gap-1 mt-0.5 cursor-pointer"
                              >
                                <Calendar className="w-3 h-3" />
                                <span>{evt.date} {evt.time ? `• ${evt.time}` : ''}</span>
                              </button>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => onToggleSave?.(evt, 'event')}
                                className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                                  isEvtSaved 
                                    ? 'bg-[#E0533C] text-white border-[#E0533C]' 
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                                }`}
                                title={isEvtSaved ? 'In Your Plans' : 'Add to Plan'}
                              >
                                <Bookmark className={`w-3.5 h-3.5 ${isEvtSaved ? 'fill-white' : ''}`} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onCloseSpotModal();
                                  onNavigateToCalendar?.(evt.date, evt.id);
                                }}
                                className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-black rounded-lg transition cursor-pointer"
                              >
                                View ↗
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {(Boolean(selectedSpot.id) && (!selectedSpot.isOutsidePlace || Boolean(onEnsureOutsideSpotSaved))) && (() => {
                const previewThumbs = (spotDiaryPreview?.items || [])
                  .map((it) => it.media.find((m) => m.kind === 'photo')?.url || it.author.avatar)
                  .filter(Boolean)
                  .slice(0, 3);
                const count = spotDiaryPreview?.items.length || 0;
                const subtitle = count > 0
                  ? `${spotDiaryPreview?.hasMore ? '3+' : count} ${count === 1 ? 'diary moment' : 'diary moments'} tagged here · Tap to view`
                  : 'See user diary moments tagged at this spot';

                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedSpot.isOutsidePlace && onEnsureOutsideSpotSaved) {
                        const run = async () => {
                          const saved = await onEnsureOutsideSpotSaved(selectedSpot);
                          if (saved && isRadaaSpotId(saved.id)) {
                            setHangoutsSpot(saved);
                          } else {
                            showToast('Spot diary is available once this spot is saved on RADAA.', { type: 'info' });
                          }
                        };
                        if (onRequireAuth) onRequireAuth('open spot diary', () => { void run(); });
                        else void run();
                        return;
                      }
                      setHangoutsSpot(selectedSpot);
                    }}
                    className="w-full min-h-[60px] p-3.5 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-[#FBFBF9] dark:bg-[#1C1A1E] hover:border-[#E0533C]/60 active:scale-[0.99] transition flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {previewThumbs.length > 0 ? (
                        <div className="flex items-center -space-x-2 shrink-0">
                          {previewThumbs.map((src, idx) => (
                            <img
                              key={idx}
                              src={src}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-9 h-9 rounded-xl object-cover border-2 border-white dark:border-[#1C1A1E] shadow-2xs"
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#E0533C] to-[#EE8A47] text-white flex items-center justify-center shrink-0 shadow-xs">
                          <Camera className="w-5 h-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-[13px] font-black text-slate-900 dark:text-white tracking-tight">
                          Hangouts at This Spot
                        </p>
                        <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-snug">
                          {subtitle}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#E0533C] shrink-0" />
                  </button>
                );
              })()}

              <button
                type="button"
                onClick={() => onPlanDateFromSpot(selectedSpot)}
                className="w-full py-3.5 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <Calendar className="w-4 h-4" />
                <span>Plan Hangout / Date at This Spot</span>
              </button>
            </div>

            {/* Direct Contact & Social Links Bar */}
            {(() => {
              const phone = selectedSpot.phone?.trim() || '';
              const safeWebsite = safeExternalWebsite(selectedSpot.website || selectedSpot.socialLinks?.website);
              const instagram = (selectedSpot.instagram || selectedSpot.socialLinks?.instagram || '').trim();
              if (!phone && !safeWebsite && !instagram) return null;
              return (
                <div className="p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Contact & Links</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {phone && (
                      <a
                        href={`tel:${phone}`}
                        onClick={() => { if (!selectedSpot.isOutsidePlace) track('call', 'spot', selectedSpot.id); }}
                        className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-800 dark:text-slate-200 hover:text-[#E0533C] flex items-center gap-1.5 transition"
                      >
                        <Phone className="w-3 h-3 text-[#E0533C]" />
                        <span>{phone}</span>
                      </a>
                    )}
                    {safeWebsite && (
                      <a
                        href={safeWebsite}
                        onClick={() => { if (!selectedSpot.isOutsidePlace) track('website', 'spot', selectedSpot.id); }}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-800 dark:text-slate-200 hover:text-[#E0533C] flex items-center gap-1.5 transition"
                      >
                        <Globe className="w-3 h-3 text-blue-500" />
                        <span>Website</span>
                      </a>
                    )}
                    {instagram && (
                      <a
                        href={`https://instagram.com/${instagram.replace('@', '')}`}
                        onClick={() => { if (!selectedSpot.isOutsidePlace) track('website', 'spot', selectedSpot.id); }}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-800 dark:text-slate-200 hover:text-pink-600 flex items-center gap-1.5 transition"
                      >
                        <Instagram className="w-3 h-3 text-pink-500" />
                        <span>{instagram}</span>
                      </a>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Menu, Prices & Book (from spot_details; each part shows only when it has data) */}
            <SpotDetailSections spot={selectedSpot} />

            {/* Food & Drink / Cuisine Types */}
            {selectedSpot.cuisineTypes && selectedSpot.cuisineTypes.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Cuisine & Flavors</span>
                <div className="flex flex-wrap gap-1.5">
                  {selectedSpot.cuisineTypes.map((c, i) => (
                    <span key={i} className="px-2.5 py-1 rounded-full bg-orange-100 dark:bg-orange-950/60 text-[#E0533C] text-[11px] font-bold">
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Featured Dishes / Signature Drinks */}
            {selectedSpot.featuredDishes && selectedSpot.featuredDishes.length > 0 && (
              <div className="p-3 bg-orange-50/70 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-900/40 rounded-2xl space-y-2">
                <span className="font-black text-xs text-[#E0533C] flex items-center gap-1.5 uppercase tracking-wider">
                  <Star className="w-3.5 h-3.5" />
                  <span>Featured Dishes & Signature Drinks</span>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {selectedSpot.featuredDishes.map((dish, idx) => (
                    <span key={idx} className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#121113] border border-orange-200 dark:border-orange-900/50 text-xs font-semibold text-slate-800 dark:text-slate-200 shadow-xs">
                      {dish}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Official Uploaded Menu Document / PDF / Flyer */}
            {(selectedSpot.menuUploadUrl || (selectedSpot.menuImages && selectedSpot.menuImages.length > 0)) && (
              <div className="p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-orange-100 dark:bg-orange-950/60 text-[#E0533C] flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-xs font-bold block truncate text-slate-900 dark:text-slate-100">
                      Spot Menu Document
                    </span>
                    <span className="text-[10px] text-slate-400 block truncate">
                      Official printed menu / beverage brochure
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const url = selectedSpot.menuUploadUrl || (selectedSpot.menuImages && selectedSpot.menuImages[0]);
                    if (url) {
                      window.open(url, '_blank');
                    }
                  }}
                  className="px-3 py-1.5 bg-[#E0533C] hover:bg-[#c9432d] text-white text-xs font-bold rounded-xl shrink-0 transition flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>View Menu</span>
                </button>
              </div>
            )}

            {/* Special Offers Section if present */}
            {selectedSpot.specialOffers && selectedSpot.specialOffers.length > 0 && (
              <div className="p-3 bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-2xl space-y-2">
                <span className="font-black text-xs text-[#E0533C] flex items-center gap-1 uppercase tracking-wider">
                  <Percent className="w-3.5 h-3.5" /> Special Offers & Promos
                </span>
                <div className="space-y-1">
                  {selectedSpot.specialOffers.map(o => (
                    <div key={o.id} className="flex items-start justify-between text-xs">
                      <div>
                        <strong className="text-slate-900 dark:text-slate-100">{o.title}</strong>
                        <p className="text-[11px] text-slate-500">{o.description}</p>
                      </div>
                      <span className="bg-[#E0533C] text-white text-[9px] font-black px-2 py-0.5 rounded shrink-0">
                        {o.discount}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Digital Menu Items / Experience Packages */}
            {selectedSpot.menuItems && selectedSpot.menuItems.length > 0 && (() => {
              const heading = getSpotMenuHeading(selectedSpot);
              return (
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-black text-slate-900 dark:text-slate-100 uppercase text-[11px] tracking-wider flex items-center gap-1.5">
                        <Tag className="w-3.5 h-3.5 text-[#2D6A4F]" />
                        <span>{heading.title}</span>
                      </h4>
                      {heading.subtitle && (
                        <p className="text-[10px] text-slate-400 font-medium mt-0.5">
                          {heading.subtitle}
                        </p>
                      )}
                    </div>
                    <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 shrink-0">
                      {heading.badge}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {selectedSpot.menuItems.map(item => (
                      <div key={item.id} className="p-2.5 bg-[#F8F8F6] dark:bg-[#1C1A1E] rounded-xl flex items-center justify-between">
                        <div className="min-w-0 pr-2">
                          <span className="font-bold text-xs block truncate">{item.name}</span>
                          <p className="text-[10px] text-slate-400 truncate">{item.description}</p>
                        </div>
                        <span className="font-extrabold text-xs text-[#E0533C] shrink-0">{item.price}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Activities & Pricing List if present */}
            {selectedSpot.activitiesList && selectedSpot.activitiesList.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="font-black text-slate-900 dark:text-slate-100 uppercase text-[11px] tracking-wider flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-[#E0533C]" />
                      <span>Activities & Pricing</span>
                    </h4>
                    <p className="text-[10px] text-slate-400 font-medium mt-0.5">
                      Available experiences, gear & activity rates
                    </p>
                  </div>
                  <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-md bg-red-500/10 text-[#E0533C] shrink-0">
                    {selectedSpot.activitiesList.length} Options
                  </span>
                </div>
                <div className="space-y-2">
                  {selectedSpot.activitiesList.map(item => (
                    <div key={item.id} className="p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs text-slate-900 dark:text-slate-100">{item.name}</span>
                        <div className="flex items-center gap-1.5">
                          {item.duration && (
                            <span className="text-[10px] bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded-md font-semibold">
                              ⏱ {item.duration}
                            </span>
                          )}
                          <span className="font-extrabold text-xs text-[#E0533C]">{item.price}</span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">{item.description}</p>
                      {item.equipmentProvided && (
                        <p className="text-[10px] text-[#2D6A4F] font-semibold pt-0.5 flex items-center gap-1">
                          <span>Gear provided:</span>
                          <span className="text-slate-700 dark:text-slate-300 font-normal">{item.equipmentProvided}</span>
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Outdoor / Fitness / Sports Details */}
            {(selectedSpot.equipmentProvided || selectedSpot.equipmentNeeded || selectedSpot.whatToBring || selectedSpot.skillLevel) && (
              <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/40 rounded-2xl space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-emerald-100 dark:border-emerald-900/40 pb-2">
                  <span className="font-black text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5 uppercase tracking-wider">
                    <Compass className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Outdoor & Fitness Details</span>
                  </span>
                  {selectedSpot.skillLevel && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-200 dark:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200">
                      {selectedSpot.skillLevel}
                    </span>
                  )}
                </div>

                {selectedSpot.equipmentProvided && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-emerald-900 dark:text-emerald-200 block">Equipment Provided:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.equipmentProvided}</p>
                  </div>
                )}

                {selectedSpot.equipmentNeeded && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-emerald-900 dark:text-emerald-200 block">Equipment Needed / Rentals:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.equipmentNeeded}</p>
                  </div>
                )}

                {selectedSpot.whatToBring && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-emerald-900 dark:text-emerald-200 block">What to Bring:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.whatToBring}</p>
                  </div>
                )}
              </div>
            )}

            {/* Event Spaces & Venues Specifications */}
            {(selectedSpot.capacity || (selectedSpot.amenitiesAV && selectedSpot.amenitiesAV.length > 0) || selectedSpot.bookingPolicies) && (
              <div className="p-4 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-2xl space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-amber-100 dark:border-amber-900/40 pb-2">
                  <span className="font-black text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5 uppercase tracking-wider">
                    <Building2 className="w-3.5 h-3.5 text-amber-600" />
                    <span>Venue Specifications & Event Space</span>
                  </span>
                  {selectedSpot.capacity && (
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                      Capacity: {selectedSpot.capacity}
                    </span>
                  )}
                </div>

                {selectedSpot.amenitiesAV && selectedSpot.amenitiesAV.length > 0 && (
                  <div className="space-y-1.5">
                    <strong className="text-[11px] text-amber-900 dark:text-amber-200 block">Included Amenities & AV Equipment:</strong>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedSpot.amenitiesAV.map((amenity, i) => (
                        <span key={i} className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#121113] border border-amber-200 dark:border-amber-900/50 text-[11px] font-semibold text-slate-800 dark:text-slate-200 shadow-xs flex items-center gap-1">
                          <Check className="w-3 h-3 text-amber-600" />
                          <span>{amenity}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSpot.bookingPolicies && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-amber-900 dark:text-amber-200 block">Booking, Curfew & Cancellation Policies:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.bookingPolicies}</p>
                  </div>
                )}
              </div>
            )}

            {/* Booking Slots & Group Sizes */}
            {(selectedSpot.bookingSlots || selectedSpot.groupSizeMin || selectedSpot.groupSizeMax) && (
              <div className="p-3 bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-1.5 text-xs">
                <span className="font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5 uppercase tracking-wider text-[11px]">
                  <Clock className="w-3.5 h-3.5 text-[#E0533C]" />
                  <span>Booking Slots & Group Sizes</span>
                </span>
                {selectedSpot.bookingSlots && (
                  <p className="text-slate-700 dark:text-slate-300">
                    <strong className="text-slate-900 dark:text-slate-100">Schedule: </strong>
                    {selectedSpot.bookingSlots}
                  </p>
                )}
                {(selectedSpot.groupSizeMin || selectedSpot.groupSizeMax) && (
                  <p className="text-slate-700 dark:text-slate-300">
                    <strong className="text-slate-900 dark:text-slate-100">Group Size: </strong>
                    {selectedSpot.groupSizeMin ? `${selectedSpot.groupSizeMin} min` : ''}
                    {selectedSpot.groupSizeMin && selectedSpot.groupSizeMax ? ' • ' : ''}
                    {selectedSpot.groupSizeMax ? `${selectedSpot.groupSizeMax} max participants` : ''}
                  </p>
                )}
              </div>
            )}

            {/* Connect with Nature Trail Specifics */}
            {(selectedSpot.difficulty || selectedSpot.distanceDuration || selectedSpot.meetingPoint) && (
              <div className="p-3 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/40 rounded-2xl space-y-2 text-xs">
                <span className="font-black text-[#2D6A4F] dark:text-emerald-300 flex items-center gap-1.5 uppercase tracking-wider text-[11px]">
                  <Trees className="w-3.5 h-3.5" />
                  <span>Nature Trail & Hike Details</span>
                </span>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  {selectedSpot.difficulty && (
                    <div className="bg-white dark:bg-[#121113] p-2 rounded-xl border border-emerald-100 dark:border-emerald-900/30">
                      <span className="text-slate-400 block text-[10px]">Difficulty</span>
                      <strong className="text-emerald-700 dark:text-emerald-300">{selectedSpot.difficulty}</strong>
                    </div>
                  )}
                  {selectedSpot.distanceDuration && (
                    <div className="bg-white dark:bg-[#121113] p-2 rounded-xl border border-emerald-100 dark:border-emerald-900/30">
                      <span className="text-slate-400 block text-[10px]">Distance & Duration</span>
                      <strong className="text-slate-800 dark:text-slate-200">{selectedSpot.distanceDuration}</strong>
                    </div>
                  )}
                </div>
                {selectedSpot.meetingPoint && (
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 pt-1">
                    <strong className="text-slate-900 dark:text-slate-100">Meeting Point: </strong>
                    {selectedSpot.meetingPoint}
                  </p>
                )}
              </div>
            )}

            {/* Gaming & Entertainment Specifications */}
            {(selectedSpot.pricePerHour || selectedSpot.availableGames || selectedSpot.gameConsoles || selectedSpot.timeSlots) && (
              <div className="p-4 bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900/40 rounded-2xl space-y-3 text-xs">
                <div className="flex items-center justify-between border-b border-indigo-100 dark:border-indigo-900/40 pb-2">
                  <span className="font-black text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5 uppercase tracking-wider">
                    <Gamepad2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Gaming Rates & Setups</span>
                  </span>
                  {selectedSpot.pricePerHour && (
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-200 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200">
                      {selectedSpot.pricePerHour}
                    </span>
                  )}
                </div>

                {selectedSpot.timeSlots && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-indigo-900 dark:text-indigo-200 block">Session & Time Slots:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.timeSlots}</p>
                  </div>
                )}

                {selectedSpot.availableGames && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-indigo-900 dark:text-indigo-200 block">Available Games & Titles:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      {Array.isArray(selectedSpot.availableGames) ? selectedSpot.availableGames.join(', ') : selectedSpot.availableGames}
                    </p>
                  </div>
                )}

                {selectedSpot.gameConsoles && (
                  <div className="space-y-0.5">
                    <strong className="text-[11px] text-indigo-900 dark:text-indigo-200 block">Consoles, Rigs & Gear:</strong>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{selectedSpot.gameConsoles}</p>
                  </div>
                )}
              </div>
            )}

            {(selectedSpot.isOutsidePlace || (!selectedSpot.img && !(selectedSpot.images && selectedSpot.images.length > 0))) && (
              <div className="p-3.5 bg-[#E0533C]/[0.07] dark:bg-[#E0533C]/10 border border-[#E0533C]/25 rounded-2xl space-y-2.5">
                <p className="text-xs font-extrabold text-slate-900 dark:text-slate-100">
                  Help build this spot: add photos and a review
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={triggerSpotAddPhotos}
                    className="px-3 py-1.5 bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-bold rounded-xl text-xs hover:border-[#E0533C] transition inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-[#E0533C]" />
                    <span>Add photos</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerOpenReviewForm(true)}
                    className="px-3 py-1.5 bg-[#E0533C] text-white font-bold rounded-xl text-xs hover:bg-orange-700 transition inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5" />
                    <span>Write review</span>
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="font-black text-slate-900 dark:text-slate-100 uppercase text-[11px] tracking-wider flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-[#E0533C]" />
                    <span>Customer Reviews ({selectedSpot.reviews?.length || 0})</span>
                  </h4>
                  <p className="text-[10px] text-slate-400">
                    {(selectedSpot.reviews && selectedSpot.reviews.length > 0)
                      ? 'Community ratings with photo upload'
                      : 'No reviews yet — be the first to review'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => triggerOpenReviewForm()}
                  className="px-3 py-1.5 bg-[#E0533C] text-white font-bold rounded-xl text-xs hover:bg-orange-700 transition cursor-pointer shrink-0"
                >
                  {showReviewForm ? 'Cancel Review' : '+ Write Review'}
                </button>
              </div>

              {/* POST A REVIEW FORM (WITH IMAGES) */}
              {showReviewForm && (
                <form
                  onSubmit={handleSubmitReview}
                  className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border-2 border-[#E0533C]/40 rounded-3xl p-4 space-y-3 shadow-md"
                >
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <span className="font-black text-xs text-[#E0533C]">Share Your Experience</span>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setNewReviewRating(star)}
                          className="p-1 focus:outline-none"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              star <= newReviewRating
                                ? 'fill-amber-400 text-amber-400'
                                : 'text-slate-300 dark:text-slate-700'
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    rows={2}
                    required
                    value={newReviewText}
                    onChange={(e) => setNewReviewText(e.target.value)}
                    placeholder="Tell everyone about the food, drinks, service, and vibe..."
                    className="w-full p-2.5 bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-800 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#E0533C] resize-none"
                  />

                  {/* Photo attachment for review with 5-photo gallery & deduplication */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>Photos ({reviewPhotos.length}/5)</span>
                      </label>
                      <span className="text-[10px] text-slate-400">
                        {reviewPhotos.length >= 5 ? 'Limit reached (max 5)' : 'Max 5 photos'}
                      </span>
                    </div>

                    {/* Thumbnail previews grid */}
                    {reviewPhotos.length > 0 && (
                      <div className="grid grid-cols-5 gap-2">
                        {reviewPhotos.map((photoUrl, idx) => (
                          <div
                            key={idx}
                            className="relative aspect-square rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 group bg-slate-900 shadow-xs"
                          >
                            <img
                              src={photoUrl}
                              alt={`Review photo ${idx + 1}`}
                              className="w-full h-full object-cover"
                            />
                            {/* Individual photo removal button */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveReviewPhoto(idx);
                              }}
                              className="absolute top-1 right-1 w-5 h-5 bg-black/80 hover:bg-black text-white rounded-full flex items-center justify-center text-xs transition cursor-pointer z-10 shadow-sm"
                              title="Remove photo"
                              aria-label={`Remove photo ${idx + 1}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                            <span className="absolute bottom-1 left-1 bg-black/60 text-white text-[8px] font-bold px-1 rounded">
                              {idx + 1}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Upload button (only if < 5 photos) */}
                    {reviewPhotos.length < 5 && (
                      <label className="cursor-pointer py-2 px-3 bg-white dark:bg-[#121113] border border-dashed border-slate-300 dark:border-slate-700 rounded-xl hover:border-[#E0533C] flex items-center justify-center gap-1.5 transition">
                        <Plus className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span className="text-[11px] font-bold text-[#E0533C]">
                          {reviewPhotos.length === 0 ? 'Upload Review Photos (up to 5)' : '+ Add More Photos'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={handleReviewPhotoUpload}
                        />
                      </label>
                    )}
                  </div>


                  <button
                    type="submit"
                    className="w-full py-2.5 bg-[#E0533C] text-white font-black rounded-xl text-xs hover:bg-orange-700 transition shadow"
                  >
                    Submit Review
                  </button>
                </form>
              )}

              {/* Reviews List */}
              <div className="space-y-2.5">
                {(selectedSpot.reviews && selectedSpot.reviews.length > 0) ? (
                  selectedSpot.reviews.map((rev) => {
                    const canManageReview = Boolean(onDeleteReview && isOwnReview(rev, authenticatedUserId));
                    const menuOpen = canManageReview && openReviewMenuId === String(rev.id);
                    return (
                      <div key={rev.id} className="p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onViewUserProfile?.({
                              id: String(rev.user_id || rev.userId || ''),
                              name: rev.userName,
                              handle: rev.userHandle || rev.userName,
                              avatar: rev.userAvatar || '',
                              bio: '',
                              loc: 'Nairobi',
                            })}
                            className="flex items-center gap-2 text-left cursor-pointer hover:opacity-85 transition group min-w-0"
                          >
                            <div className="w-7 h-7 rounded-full bg-cover bg-center shrink-0" style={{ backgroundImage: `url('${rev.userAvatar}')` }} />
                            <div className="truncate">
                              <span className="font-bold text-xs group-hover:underline">{rev.userName}</span>
                              <span className="text-[10px] text-slate-400 ml-1 group-hover:underline">{rev.userHandle}</span>
                            </div>
                          </button>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <div className="flex items-center text-amber-500 text-[10px] font-bold">
                              {rev.rating}.0 / 5
                            </div>
                            {canManageReview && (
                              <div className="relative" data-review-menu>
                                <button
                                  type="button"
                                  aria-label="Review options"
                                  aria-expanded={menuOpen}
                                  aria-haspopup="menu"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpenReviewMenuId((prev) =>
                                      prev === String(rev.id) ? null : String(rev.id)
                                    );
                                  }}
                                  className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition cursor-pointer"
                                >
                                  <MoreVertical className="w-4 h-4" />
                                </button>
                                {menuOpen && (
                                  <div
                                    role="menu"
                                    className="absolute right-0 top-8 z-30 min-w-[160px] rounded-2xl bg-white dark:bg-[#171619] border border-slate-200 dark:border-slate-800 shadow-xl py-1.5 animate-in fade-in duration-100"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenReviewMenuId(null);
                                        setDeleteReviewError('');
                                        setReviewPendingDelete(rev);
                                      }}
                                      className="w-full px-3.5 py-2 text-left text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center gap-2 transition cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Delete review</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        <p className="text-slate-700 dark:text-slate-300 text-xs">{rev.comment}</p>
                        <ReviewReplyBlock reviewId={String(rev.id)} />
                        {rev.images && rev.images.length > 0 && (
                          <div className="flex gap-2 pt-1">
                            {rev.images.map((img, idx) => (
                              <img loading="lazy" decoding="async" key={idx} src={img} alt="User review" className="w-20 h-16 rounded-lg object-cover" />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <div className="py-8 px-4 text-center rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 space-y-2.5">
                    <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-950/60 text-[#E0533C] flex items-center justify-center mx-auto shadow-2xs">
                      <Star className="w-6 h-6 fill-amber-400 text-amber-500" />
                    </div>
                    <div className="space-y-1">
                      <h5 className="font-black text-sm text-slate-900 dark:text-slate-100">
                        No reviews yet
                      </h5>
                      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                        Help build this spot: add photos and a review for the RADAA community.
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                      <button
                        type="button"
                        onClick={triggerSpotAddPhotos}
                        className="px-3.5 py-2 bg-white dark:bg-[#121113] border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-bold rounded-xl text-xs hover:border-[#E0533C] transition inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#E0533C]" />
                        <span>Add photos</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerOpenReviewForm(true)}
                        className="px-4 py-2 bg-[#E0533C] text-white font-bold rounded-xl text-xs hover:bg-orange-700 transition inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Be the first to review</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. EVENT DETAILS MODAL (SPEC 3: Dresscode removed, primary ticket site) */}
      {selectedEvent && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] overflow-y-auto flex flex-col animate-in fade-in duration-200">
          <div className="sticky top-0 z-20 bg-white/95 dark:bg-[#121113]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
            <div className="max-w-2xl mx-auto w-full px-4 py-3 flex items-center justify-between">
              <button
                onClick={onCloseEventModal}
                className="w-9 h-9 rounded-full bg-[#F8F8F6] dark:bg-[#1C1A1E] flex items-center justify-center text-slate-700 dark:text-slate-200"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-1.5">
                {!selectedEvent.source &&
                  onEditEvent &&
                  (selectedEvent.isUserCreated ||
                    (currentUserId && selectedEvent.createdByUserId === currentUserId) ||
                    isAdmin) && (
                    <button
                      type="button"
                      onClick={() => onEditEvent(selectedEvent)}
                      title="Edit Event"
                      aria-label="Edit Event"
                      className="h-9 px-3 rounded-full bg-[#F8F8F6] hover:bg-slate-200 dark:bg-[#1C1A1E] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-[#E0533C] transition flex items-center gap-1.5 text-xs font-extrabold cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                  )}
                {(() => {
                  const isEventSaved = savedItems.some(s => String(s.id) === String(selectedEvent.id) && s.kind === 'event');
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        onToggleSave?.(selectedEvent, 'event');
                      }}
                      className={`w-9 h-9 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs ${
                        isEventSaved
                          ? 'bg-[#E0533C] text-white ring-2 ring-orange-400/40'
                          : 'bg-[#F8F8F6] hover:bg-slate-200 dark:bg-[#1C1A1E] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-[#E0533C]'
                      }`}
                      title={isEventSaved ? 'Manage Saved Collection' : 'Save to Collection'}
                    >
                      <Bookmark className={`w-4 h-4 ${isEventSaved ? 'fill-white' : ''}`} />
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    shareContent({
                      kind: 'event',
                      title: selectedEvent.title,
                      subtitle: selectedEvent.description,
                      text: `Check out ${selectedEvent.title} on ${selectedEvent.date} at ${selectedEvent.location} on RADAA Nairobi!`,
                      imageUrl: selectedEvent.img,
                      date: `${selectedEvent.date}${selectedEvent.time ? ` · ${selectedEvent.time}` : ''}`,
                      location: selectedEvent.location,
                      category: getEventCategoryLabels(selectedEvent, eventCategoryLabelMap).join(', '),
                      price: selectedEvent.priceMin === 0 ? 'Free' : selectedEvent.priceMin ? `From KES ${selectedEvent.priceMin.toLocaleString()}` : undefined,
                      hostName: selectedEvent.host,
                      url: window.location.href,
                      onSuccess: showToast,
                      onError: showToast
                    });
                  }}
                  title="Share Event"
                  className="w-9 h-9 rounded-full bg-[#F8F8F6] dark:bg-[#1C1A1E] flex items-center justify-center text-slate-700 dark:text-slate-200 hover:text-[#E0533C] transition cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <div className="max-w-2xl mx-auto w-full p-4 space-y-5 flex-1 text-xs pb-16">
            <div
              className="h-60 rounded-3xl bg-cover bg-center relative shadow-md"
              style={selectedEvent.img ? { backgroundImage: `url('${selectedEvent.img}')` } : undefined}
            >
              {/* Top Save Icon on Event Image */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSave?.(selectedEvent, 'event');
                }}
                className={`absolute top-3 left-3 z-10 w-9 h-9 rounded-full flex items-center justify-center backdrop-blur-md transition shadow-md cursor-pointer ${
                  savedItems.some(s => String(s.id) === String(selectedEvent.id) && s.kind === 'event')
                    ? 'bg-[#E0533C] text-white ring-2 ring-white/50'
                    : 'bg-black/60 hover:bg-black/85 text-white'
                }`}
                title={savedItems.some(s => String(s.id) === String(selectedEvent.id) && s.kind === 'event') ? 'Manage Saved Collection' : 'Save to Collection'}
              >
                <Bookmark className={`w-4 h-4 ${savedItems.some(s => String(s.id) === String(selectedEvent.id) && s.kind === 'event') ? 'fill-white' : ''}`} />
              </button>

              <div className="absolute top-3 right-3 bg-black/75 backdrop-blur-md text-white text-[11px] font-black px-3 py-1.5 rounded-full flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                <span>
                  {selectedEvent.goingCount > 0
                    ? `${selectedEvent.goingCount} people going`
                    : (selectedEvent.source ? `via ${getSourceLabel(selectedEvent.source)}` : 'Be the first to go')}
                </span>
              </div>
              {getEventCategoryLabels(selectedEvent, eventCategoryLabelMap).length > 0 && (
                <div className="absolute bottom-3 left-3 right-24 flex flex-wrap gap-1.5">
                  {getEventCategoryLabels(selectedEvent, eventCategoryLabelMap).map((chip) => (
                    <div key={chip} className="bg-[#E0533C] text-white text-[10px] font-black px-3 py-1 rounded-full shadow">
                      {chip}
                    </div>
                  ))}
                </div>
              )}
              {isOnlineEvent(selectedEvent) && (
                <div className="absolute bottom-3 right-3 bg-sky-600/95 text-white text-[10px] font-black px-3 py-1 rounded-full shadow flex items-center gap-1">
                  <Globe className="w-3 h-3" />
                  <span>Online Event</span>
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-black text-slate-900 dark:text-slate-100">
                  {selectedEvent.title}
                </h2>
                {selectedEvent.isUserCreated && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                    Community Event
                  </span>
                )}
              </div>
              
              {/* When: same look as the place row below. Tap to see the date in the calendar. */}
              <button
                type="button"
                onClick={() => {
                  onCloseEventModal();
                  onNavigateToCalendar?.(selectedEvent.date, selectedEvent.id);
                }}
                className="w-full flex items-start gap-1 pt-1 text-left cursor-pointer group"
                title="See this date in the calendar"
              >
                <Calendar className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-500" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">{selectedEvent.date}</span>
                  {selectedEvent.time && <span className="block text-[11px] text-slate-400">{selectedEvent.time}</span>}
                </span>
                <span className="shrink-0 self-center flex items-center text-[11px] font-bold text-[#E0533C] group-hover:text-orange-700">
                  Calendar
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              </button>

              <div className="flex items-start justify-between gap-2 pt-1">
                <p className="text-xs text-slate-500 flex items-start gap-1 min-w-0">
                  {isOnlineEvent(selectedEvent) ? (
                    <Globe className="w-3.5 h-3.5 mt-0.5 shrink-0 text-sky-500" />
                  ) : (
                    <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  )}
                  <span className="min-w-0">
                    <span className="block font-semibold text-slate-700 dark:text-slate-300">{selectedEvent.location}</span>
                    {selectedEvent.address && selectedEvent.address !== selectedEvent.location && (
                      <span className="block text-[11px] text-slate-400">{selectedEvent.address}</span>
                    )}
                  </span>
                </p>
                {onOpenEventMap && !isOnlineEvent(selectedEvent) && (
                  <button
                    type="button"
                    onClick={() => onOpenEventMap(selectedEvent)}
                    className="shrink-0 px-3 py-1.5 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-[11px] font-black flex items-center gap-1 cursor-pointer hover:opacity-90 transition"
                  >
                    <MapPin className="w-3 h-3" />
                    <span>View on Map</span>
                  </button>
                )}
              </div>
              {(selectedEvent.host || selectedEvent.source) && (
                <p className="text-[11px] text-slate-400 pt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span>
                    {selectedEvent.host ? `Hosted by ${selectedEvent.host}` : ''}
                    {selectedEvent.host && selectedEvent.source ? ' · ' : ''}
                    {selectedEvent.source ? `Listed via ${getSourceLabel(selectedEvent.source)}` : ''}
                  </span>
                  <BusinessBadge businessId={selectedEvent.businessId} category="event_organizer" size="xs" unclaimedVerified />
                </p>
              )}
              {selectedEvent.description && (
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed pt-2">
                  {selectedEvent.description}
                </p>
              )}
            </div>

            {/* Online Event Access OR Ride to Event */}
            {isOnlineEvent(selectedEvent) ? (
              <div className="p-3.5 rounded-2xl bg-sky-50 dark:bg-sky-950/35 border border-sky-200 dark:border-sky-800/60 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-8 h-8 rounded-xl bg-sky-600 text-white flex items-center justify-center shrink-0">
                      <Video className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-black text-sky-900 dark:text-sky-100 truncate">
                        {selectedEvent.platform ? `Live on ${selectedEvent.platform}` : 'Online Stream / Virtual Room'}
                      </p>
                      <p className="text-[11px] text-sky-700/80 dark:text-sky-300/80 truncate">
                        {selectedEvent.meetingUrl || selectedEvent.url || 'Join from anywhere'}
                      </p>
                    </div>
                  </div>
                </div>
                {(selectedEvent.meetingUrl || selectedEvent.url) && (
                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={selectedEvent.meetingUrl || selectedEvent.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="py-2.5 bg-sky-600 hover:bg-sky-700 text-white font-black rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-xs transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Stream Link</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText?.(selectedEvent.meetingUrl || selectedEvent.url);
                        showToast('Stream / meeting link copied!');
                      }}
                      className="py-2.5 bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-200 border border-sky-200 dark:border-sky-800 font-black rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer hover:bg-sky-100/60 transition"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Link</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => {
                    showToast(`Opening Uber to ${selectedEvent.title}...`);
                    window.open(`https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[formatted_address]=${encodeURIComponent(selectedEvent.address || selectedEvent.location)}`, '_blank');
                  }}
                  className="py-2.5 bg-black text-white hover:bg-slate-800 font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2"
                >
                  <Car className="w-4 h-4" />
                  <span>Uber to Event</span>
                </button>
                <button
                  onClick={() => {
                    showToast(`Opening Bolt to ${selectedEvent.title}...`);
                    window.open('https://bolt.eu/', '_blank');
                  }}
                  className="py-2.5 bg-emerald-600 text-white hover:bg-emerald-700 font-black rounded-2xl shadow-md transition flex items-center justify-center gap-2"
                >
                  <Car className="w-4 h-4" />
                  <span>Bolt to Event</span>
                </button>
              </div>
            )}

            {/* Ticket Tiers & Prices */}
            {(() => {
              const tiers = Array.isArray(selectedEvent.tiers) ? selectedEvent.tiers : [];
              const priceLabel = getEventPriceLabel(selectedEvent);
              const currency = selectedEvent.currency || 'KES';
              const hasMinPrice = typeof selectedEvent.priceMin === 'number';

              return (
                <div className="rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-7 h-7 rounded-xl bg-[#E0533C]/12 text-[#E0533C] flex items-center justify-center shrink-0">
                        <Ticket className="w-3.5 h-3.5" />
                      </span>
                      <h4 className="font-black text-slate-900 dark:text-slate-100 uppercase text-[11px] tracking-wider truncate">
                        Tickets & Pricing
                      </h4>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-[#E0533C]/10 text-[#E0533C] dark:text-[#EE8A47] text-[11px] font-black tabular-nums shrink-0">
                      {priceLabel}
                    </span>
                  </div>

                  {tiers.length > 0 ? (
                    <div className="space-y-1.5">
                      {tiers.map((tier, idx) => {
                        const isSoldOut = tier.status === 'sold_out' || tier.status === 'soldout';
                        const isUpcomingTier = tier.status === 'upcoming';
                        return (
                          <div
                            key={`${tier.name}-${idx}`}
                            className={`flex items-center justify-between gap-3 px-3 py-2 rounded-xl border transition ${
                              isSoldOut
                                ? 'bg-slate-100/80 dark:bg-white/[0.03] border-slate-200/70 dark:border-white/5 opacity-65'
                                : 'bg-white dark:bg-[#121113] border-slate-200/80 dark:border-white/10'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className={`font-extrabold text-xs text-slate-900 dark:text-slate-100 truncate ${isSoldOut ? 'line-through' : ''}`}>
                                {tier.name}
                              </p>
                              {tier.perks && (
                                <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  {tier.perks}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {isSoldOut && (
                                <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-white/10 text-slate-600 dark:text-slate-300 text-[9px] font-black uppercase">
                                  Sold Out
                                </span>
                              )}
                              {isUpcomingTier && !isSoldOut && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[9px] font-black uppercase">
                                  Soon
                                </span>
                              )}
                              <span className={`text-xs font-black tabular-nums ${isSoldOut ? 'text-slate-400 line-through' : 'text-[#E0533C] dark:text-[#EE8A47]'}`}>
                                {tier.price}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : hasMinPrice ? (
                    <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#121113] border border-slate-200/80 dark:border-white/10">
                      <span className="font-extrabold text-xs text-slate-900 dark:text-slate-100">
                        Standard Entry
                      </span>
                      <span className="text-xs font-black tabular-nums text-[#E0533C] dark:text-[#EE8A47]">
                        {selectedEvent.priceMin === 0 ? 'Free' : `${currency} ${Number(selectedEvent.priceMin).toLocaleString('en-US')}`}
                      </span>
                    </div>
                  ) : (
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Ticket tiers and live availability are listed on the organiser&apos;s page.
                    </p>
                  )}
                </div>
              );
            })()}

            {/* Performing Artists Lineup */}
            {selectedEvent.artists && selectedEvent.artists.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <h4 className="font-black text-slate-900 dark:text-slate-100 uppercase text-[11px] tracking-wider">
                  Performing Artists & Lineup
                </h4>
                <div className="flex gap-2 overflow-x-auto hide-scrollbar">
                  {selectedEvent.artists.map((a, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl p-2 shrink-0"
                    >
                      <div
                        className="w-8 h-8 rounded-full bg-cover bg-center"
                        style={{ backgroundImage: `url('${a.img}')` }}
                      />
                      <div>
                        <h5 className="font-bold text-xs">{a.name}</h5>
                        <p className="text-[10px] text-slate-400">{a.role}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-2 flex flex-col gap-2">
              {!isOnlineEvent(selectedEvent) && (
                <div className="flex justify-start empty:hidden">
                  <WeatherChip
                    variant="quiet"
                    prefix="Forecast"
                    date={selectedEvent.startAt || selectedEvent.date}
                    at={selectedEvent.time ? selectedEvent.startAt : undefined}
                    lat={selectedEvent.lat}
                    lng={selectedEvent.lng}
                  />
                </div>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => onToggleGoing(selectedEvent)}
                  className={`flex-1 py-3 font-black rounded-2xl flex items-center justify-center gap-1.5 text-xs transition shadow-xs ${
                    goingEventIds.includes(selectedEvent.id)
                      ? 'bg-[#2D6A4F] hover:bg-emerald-800 text-white shadow-md'
                      : 'bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                  }`}
                >
                  <CheckCircle2 className={`w-4 h-4 ${goingEventIds.includes(selectedEvent.id) ? 'text-white' : 'text-[#2D6A4F]'}`} />
                  <span>{goingEventIds.includes(selectedEvent.id) ? 'Going' : "I'm Going"}</span>
                </button>
                <button
                  onClick={() => onBuyEventTicket(selectedEvent)}
                  className="flex-1 py-3 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-md transition text-xs flex items-center justify-center gap-1.5"
                >
                  <span>
                    {isOnlineEvent(selectedEvent)
                      ? 'Join / Get Access'
                      : selectedEvent.source
                      ? `Open on ${getSourceLabel(selectedEvent.source)}`
                      : 'View Event Website'}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>
              {onPlanWithFriends && (
                <button
                  onClick={() => setPlanEvent(selectedEvent)}
                  className="w-full py-3 font-black rounded-2xl flex items-center justify-center gap-1.5 text-xs bg-[#E0533C]/10 text-[#E0533C] dark:text-[#D17A68] border border-[#E0533C]/25 transition"
                >
                  <Users className="w-4 h-4" />
                  <span>Go with someone</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {planEvent && onPlanWithFriends && (
        <PlanFromEventSheet
          event={planEvent}
          friends={planFriends}
          onClose={() => setPlanEvent(null)}
          onCreate={async (opts) => {
            const err = await onPlanWithFriends(planEvent, opts);
            if (!err) setPlanEvent(null);
            return err;
          }}
        />
      )}

      {/* 4. PLAN A DATE MODAL (View All Spots style explorer) */}
      {isPlanDateModalOpen && !datePlanningSpot && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 sm:p-6 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-6xl mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Calendar className="w-5 h-5 text-[#E0533C]" />
                <div>
                  <h3 className="font-black text-sm uppercase tracking-wider text-slate-900 dark:text-slate-100">Plan a Date: Pick Any Venue</h3>
                  <p className="text-[11px] text-slate-500 font-medium">
                    Search and select any Nairobi spot or hangout to send as a date invite
                  </p>
                </div>
              </div>
              <button 
                onClick={onClosePlanDateModal} 
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl cursor-pointer text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-3 flex-1 text-xs">
              <SpotsExplorer
                categoryKey={planDateCategory || 'all'}
                categoryTitle="Select Venue for Date"
                spots={mergeSpots(spots, unclaimedFeed)}
                savedItems={savedItems}
                onToggleSave={onToggleSave}
                onOpenSpot={(spot) => onSelectSpotForDate(spot)}
                userCoords={origin}
                isAdmin={isAdmin}
                onDeleteSpot={(spot) => setSpotToDelete(spot)}
              />
            </div>
          </div>
        </div>
      )}

      {/* 5. PLAN A DATE: DATE & TIME PICKER */}
      {datePlanningSpot && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-lg mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#E0533C]" />
                <h3 className="font-black text-sm uppercase tracking-wider">Set Date & Time</h3>
              </div>
              <button onClick={onClosePlanDateModal} className="p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="py-4 space-y-4 flex-1 text-xs">
              <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 p-3.5 rounded-2xl flex items-center gap-3">
                {datePlanningSpot.img ? (
                  <div
                    className="w-14 h-14 rounded-xl bg-cover bg-center shrink-0"
                    style={{ backgroundImage: `url('${datePlanningSpot.img}')` }}
                  />
                ) : (
                  <SpotCategoryPlaceholder
                    category={getSpotCategoryIds(datePlanningSpot)[0] || datePlanningSpot.category}
                    compact
                    className="w-14 h-14 rounded-xl shrink-0"
                  />
                )}
                <div>
                  <h4 className="font-black text-sm text-[#E0533C]">{datePlanningSpot.title}</h4>
                  <p className="text-[11px] text-slate-500">{datePlanningSpot.address || datePlanningSpot.neighborhood}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">Choose Date</label>
                  <RadaDatePicker
                    ariaLabel="Choose Date"
                    value={chosenDate}
                    onChange={setChosenDate}
                    buttonClassName="bg-[#F8F8F6] dark:bg-[#1C1A1E] border-slate-200 dark:border-slate-800 py-2.5"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">Choose Time</label>
                  <RadaTimePicker
                    ariaLabel="Choose Time"
                    value={chosenTime}
                    onChange={setChosenTime}
                    align="right"
                    buttonClassName="bg-[#F8F8F6] dark:bg-[#1C1A1E] border-slate-200 dark:border-slate-800 py-2.5"
                  />
                </div>
              </div>

              <button
                onClick={() => onConfirmDateInvite(datePlanningSpot, chosenDate, chosenTime)}
                className="w-full py-3.5 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-2xl shadow-lg transition"
              >
                Send Date Invitation to Chat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. CREATE GROUP MODAL */}
      {isCreateGroupOpen && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-lg mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="font-black text-sm uppercase tracking-wider text-slate-900 dark:text-slate-100">
                Create New Group Chat
              </h3>
              <button onClick={onCloseCreateGroup} className="p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="py-4 space-y-4 flex-1 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">Group Name</label>
                <input
                  type="text"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="e.g. Weekend Hangout Crew"
                  className="w-full p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
              </div>

              <div className="space-y-2">
                <label className="font-bold text-slate-600 dark:text-slate-300">Add Members by @username</label>
                <input
                  type="text"
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                  placeholder="Type at least 2 letters of a username"
                  className="w-full p-3 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#E0533C]"
                />
                {selectedGroupMemberNames.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedGroupMemberNames.map((h) => (
                      <button
                        key={h}
                        type="button"
                        onClick={() => setSelectedGroupMemberNames(prev => prev.filter(n => n !== h))}
                        className="px-2.5 py-1 rounded-full bg-[#E0533C]/10 text-[#E0533C] dark:text-[#D17A68] text-[11px] font-bold flex items-center gap-1"
                      >
                        <span>{h}</span>
                        <X className="w-3 h-3" />
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {groupSearching && <p className="text-[11px] text-slate-400 px-1">Searching…</p>}
                  {!groupSearching && groupSearch.trim().replace(/^@/, '').length >= 2 && groupHits.length === 0 && (
                    <p className="text-[11px] text-slate-400 px-1">No members found with that username.</p>
                  )}
                  {groupHits.map((p) => {
                    const handle = '@' + p.username;
                    const isChecked = selectedGroupMemberNames.includes(handle);
                    return (
                      <label
                        key={p.id}
                        className="flex items-center justify-between p-2.5 bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-xl cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5">
                          <div
                            className="w-8 h-8 rounded-full bg-cover bg-center bg-slate-200 dark:bg-slate-700"
                            style={p.avatar_url ? { backgroundImage: `url('${p.avatar_url}')` } : undefined}
                          />
                          <h5 className="font-bold text-xs">{handle}</h5>
                        </div>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedGroupMemberNames(prev => prev.includes(handle) ? prev : [...prev, handle]);
                            else setSelectedGroupMemberNames(prev => prev.filter(n => n !== handle));
                          }}
                          className="w-4 h-4 accent-[#E0533C]"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              <button
                onClick={() => {
                  if (!newGroupName.trim()) {
                    showToast('Enter a group name.');
                    return;
                  }
                  if (selectedGroupMemberNames.length === 0) {
                    showToast('Select at least one member.');
                    return;
                  }
                  onCreateGroup(newGroupName.trim(), selectedGroupMemberNames);
                  setNewGroupName('');
                  setSelectedGroupMemberNames([]);
                  setGroupSearch('');
                  setGroupHits([]);
                }}
                className="w-full py-3 bg-[#2D6A4F] hover:bg-emerald-800 text-white font-black rounded-xl shadow-md transition"
              >
                Create Group Chat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. QR PASS MODAL */}
      {qrPassTitle && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1C1A1E] w-full max-w-xs rounded-3xl p-5 text-center space-y-4 shadow-2xl animate-in zoom-in-95 duration-150 border border-slate-200 dark:border-slate-800">
            <h3 className="font-black text-sm text-slate-900 dark:text-slate-100">{qrPassTitle}</h3>
            <div className="w-48 h-48 mx-auto bg-slate-100 dark:bg-[#121113] rounded-2xl flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-700">
              <QrCode className="w-28 h-28 text-slate-800 dark:text-slate-200" />
              <span className="text-[10px] font-mono font-bold text-slate-500 mt-2">PASS-{Date.now().toString().slice(-6)}</span>
            </div>
            <p className="text-[11px] text-slate-400">Present this QR code at the door for express gate entry.</p>
            <button
              onClick={onCloseQrModal}
              className="w-full py-2.5 bg-slate-900 text-white dark:bg-white dark:text-slate-900 rounded-xl text-xs font-bold"
            >
              Close Pass
            </button>
          </div>
        </div>
      )}

      {/* 8. EMERGENCY & SOS OVERLAY */}
      {activeOverlay === 'sosOverlay' && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#0C0A0E] flex flex-col p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-lg mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <ShieldAlert className="w-5 h-5" />
                <h3 className="font-black text-sm uppercase tracking-wider">{translations[appLang].sosHubTitle}</h3>
              </div>
              <button 
                onClick={onCloseOverlay} 
                className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-5 text-xs flex-1">
              {/* WhatsApp Emergency Alert */}
              <div className="p-3.5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-2xl flex items-center justify-between gap-3 shadow-xs">
                <div>
                  <h4 className="font-bold text-red-700 dark:text-red-300 text-xs">
                    Quick WhatsApp Alert
                  </h4>
                  <p className="text-slate-600 dark:text-slate-400 text-[11px] mt-0.5">
                    Share an instant emergency SOS message with your contacts or group chat.
                  </p>
                  <p className="text-[10px] mt-1 font-semibold text-slate-500 dark:text-slate-400">
                    {sosLocStatus === 'locating' && 'Finding your location...'}
                    {sosLocStatus === 'ready' && 'Your current location will be included.'}
                    {sosLocStatus === 'unavailable' && 'Location unavailable. Allow location access so help can find you.'}
                  </p>
                </div>
                <a
                  href={`https://api.whatsapp.com/send?text=${encodeURIComponent(`EMERGENCY SOS (RADAA): Urgent help needed! ${sosLocationText}`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs text-center transition flex items-center justify-center gap-1.5 shrink-0"
                >
                  <span>WhatsApp</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              {/* Hotlines */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-800 dark:text-slate-200 uppercase text-[10px] tracking-wider">
                  National Hotlines & Police
                </h4>
                <div className="grid grid-cols-2 gap-2">
                  <a
                    href="tel:999"
                    className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between font-bold hover:border-red-500 transition"
                  >
                    <span className="text-slate-800 dark:text-slate-200">Police 999</span>
                    <span className="bg-red-600 text-white text-[10px] px-2 py-0.5 rounded-lg">999</span>
                  </a>
                  <a
                    href="tel:112"
                    className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between font-bold hover:border-red-500 transition"
                  >
                    <span className="text-slate-800 dark:text-slate-200">Police 112</span>
                    <span className="bg-red-600 text-white text-[10px] px-2 py-0.5 rounded-lg">112</span>
                  </a>
                  <a
                    href="tel:1199"
                    className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between font-bold hover:border-red-500 transition"
                  >
                    <span className="text-slate-800 dark:text-slate-200">Red Cross Ambulance</span>
                    <span className="bg-red-600 text-white text-[10px] px-2 py-0.5 rounded-lg">1199</span>
                  </a>
                  <a
                    href="tel:999"
                    className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between font-bold hover:border-red-500 transition"
                  >
                    <span className="text-slate-800 dark:text-slate-200">Emergency 999</span>
                    <span className="bg-red-600 text-white text-[10px] px-2 py-0.5 rounded-lg">999</span>
                  </a>
                </div>
              </div>

              {/* Hospitals */}
              <div className="space-y-2">
                <h4 className="font-bold text-slate-800 dark:text-slate-200 uppercase text-[10px] tracking-wider">
                  {translations[appLang].hospitalsTitle}
                </h4>
                <div className="space-y-2">
                  <div className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between">
                    <div>
                      <h5 className="font-bold text-xs text-slate-800 dark:text-slate-200">Aga Khan University Hospital</h5>
                      <p className="text-[10px] text-slate-400">Parklands • 24/7 Casualty & Trauma Unit</p>
                    </div>
                    <a href="tel:+254203662000" className="px-3 py-1.5 bg-[#1E5338] hover:bg-emerald-800 text-white rounded-xl text-[11px] font-bold shrink-0">
                      Call 020-3662000
                    </a>
                  </div>
                  <div className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between">
                    <div>
                      <h5 className="font-bold text-xs text-slate-800 dark:text-slate-200">The Nairobi Hospital</h5>
                      <p className="text-[10px] text-slate-400">Argwings Kodhek Rd • Accident & Emergency</p>
                    </div>
                    <a href="tel:+254202845000" className="px-3 py-1.5 bg-[#1E5338] hover:bg-emerald-800 text-white rounded-xl text-[11px] font-bold shrink-0">
                      Call 020-2845000
                    </a>
                  </div>
                  <div className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between">
                    <div>
                      <h5 className="font-bold text-xs text-slate-800 dark:text-slate-200">M.P. Shah Hospital</h5>
                      <p className="text-[10px] text-slate-400">Shivachi Rd, Parklands • 24/7 Emergency Wing</p>
                    </div>
                    <a href="tel:+254204291100" className="px-3 py-1.5 bg-[#1E5338] hover:bg-emerald-800 text-white rounded-xl text-[11px] font-bold shrink-0">
                      Call 020-4291100
                    </a>
                  </div>
                </div>
              </div>

              {/* Emergency Contacts with Direct SMS & Call actions */}
              <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-800 dark:text-slate-200 uppercase text-[10px] tracking-wider">
                    {translations[appLang].savedEmergencyContacts} ({emergencyContacts.length})
                  </h4>
                </div>
                <div className="space-y-2">
                  {emergencyContacts.length === 0 ? (
                    <p className="text-slate-400 text-xs italic p-3 bg-[#F8F8F6] dark:bg-[#151319] rounded-2xl text-center">
                      No emergency contacts saved yet. Add your trusted friends or family below.
                    </p>
                  ) : (
                    emergencyContacts.map((c) => {
                      const cleanPhone = c.phone.replace(/[^0-9+]/g, '');
                      const emergencyDraftMsg = `EMERGENCY SOS (RADAA): Urgent assistance needed! ${sosLocationText} Please check on me immediately.`;
                      return (
                        <div key={c.id} className="p-3 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block truncate">{c.name}</span>
                            <span className="text-slate-400 text-[11px] block">{c.phone}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <a
                              href={`sms:${cleanPhone}?body=${encodeURIComponent(emergencyDraftMsg)}`}
                              className="px-2.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold text-[10px] flex items-center gap-1 transition"
                              title="Draft Emergency SMS"
                            >
                              <span>Text SMS</span>
                            </a>
                            <a
                              href={`tel:${cleanPhone}`}
                              className="px-2.5 py-1.5 bg-[#1E5338] hover:bg-emerald-800 text-white rounded-xl font-bold text-[10px] flex items-center gap-1 transition"
                              title="Call Contact"
                            >
                              <span>Call</span>
                            </a>
                            {onDeleteEmergencyContact && (
                              <button
                                type="button"
                                onClick={() => {
                                  onDeleteEmergencyContact(c.id);
                                  showToast(`Removed ${c.name} from emergency contacts.`);
                                }}
                                className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg transition cursor-pointer"
                                title="Remove Contact"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Add Emergency Contact Form */}
                <div className="p-3.5 bg-[#F8F8F6] dark:bg-[#151319] border border-slate-200 dark:border-slate-800 rounded-2xl space-y-2.5">
                  <p className="font-bold text-[11px] text-slate-800 dark:text-slate-200">{translations[appLang].addEmergencyContact}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={newContactName}
                      onChange={(e) => setNewContactName(e.target.value)}
                      placeholder={translations[appLang].contactNamePlaceholder}
                      className="p-2.5 bg-white dark:bg-[#0C0A0E] border border-slate-200 dark:border-slate-800 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-red-500 text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="tel"
                      value={newContactPhone}
                      onChange={(e) => setNewContactPhone(e.target.value)}
                      placeholder={translations[appLang].contactPhonePlaceholder}
                      className="p-2.5 bg-white dark:bg-[#0C0A0E] border border-slate-200 dark:border-slate-800 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-red-500 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!newContactName.trim() || !newContactPhone.trim()) {
                        showToast('Please provide a contact name and valid phone number.');
                        return;
                      }
                      onAddEmergencyContact(newContactName.trim(), newContactPhone.trim());
                      setNewContactName('');
                      setNewContactPhone('');
                      showToast(`Added ${newContactName.trim()} to emergency contacts!`);
                    }}
                    className="w-full py-2.5 bg-[#1E5338] text-white font-bold rounded-xl shadow-xs text-xs hover:bg-emerald-900 transition cursor-pointer"
                  >
                    {translations[appLang].saveContactBtn}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 9. REDESIGNED SETTINGS (SPEC 6: Redesigned like Instagram / TikTok) */}
      {activeOverlay === 'settingsOverlay' && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-lg mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Sliders className="w-5 h-5 text-[#E0533C]" />
                <h3 className="font-black text-sm uppercase tracking-wider">Settings</h3>
              </div>
              <button onClick={onCloseOverlay} className="p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-5 text-xs flex-1">
              {/* Group 1: Account & Preferences (Instagram/TikTok style) */}
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
                  Preferences & Appearance
                </span>
                <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-200/60 dark:divide-slate-800/80">
                  <div className="p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Bell className="w-4 h-4 text-[#E0533C]" />
                      <div>
                        <h4 className="font-bold">Push Notifications</h4>
                        <p className="text-[10px] text-slate-400">Chat messages, event drops & hangout reminders</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        if (pushNotifications) {
                          setPushEnabledPref(false);
                          setPushNotifications(false);
                          showToast('Push notifications paused.');
                          return;
                        }
                        setPushEnabledPref(true);
                        const perm = await requestPwaNotificationPermission();
                        if (perm.granted) {
                          setPushNotifications(true);
                          showToast('Push notifications enabled!');
                          showPwaNotification({
                            title: 'RADAA alerts active',
                            body: 'You will get chats, invites, and outing reminders even in the PWA.',
                            tag: 'rada-test-alert',
                            url: '/',
                          }).catch(() => {});
                        } else {
                          setPushNotifications(false);
                          setPushEnabledPref(false);
                          showToast(perm.reason || 'Allow notifications in your browser or device settings.', { type: 'error' });
                        }
                      }}
                      className={`w-12 h-6 rounded-full transition-colors relative p-0.5 cursor-pointer ${pushNotifications ? 'bg-[#2D6A4F]' : 'bg-slate-300'}`}
                      aria-label="Toggle Push Notifications"
                    >
                      <div className={`w-5 h-5 rounded-full bg-white shadow-md transform transition-transform ${pushNotifications ? 'translate-x-6' : 'translate-x-0'}`} />
                    </button>
                  </div>

                  <div className="p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Sliders className="w-4 h-4 text-[#2D6A4F]" />
                      <div>
                        <h4 className="font-bold text-slate-900 dark:text-slate-100">{translations[appLang].languageSelect}</h4>
                        <p className="text-[10px] text-slate-400">{appLang === 'sw' ? 'Kiswahili' : 'English (Kenya)'}</p>
                      </div>
                    </div>
                    <RadaSelect
                      ariaLabel="App language"
                      compact
                      align="right"
                      value={appLang}
                      onChange={(val) => {
                        const newLang = val as AppLanguage;
                        saveStoredLanguage(newLang);
                        setAppLang(newLang);
                        showToast(newLang === 'sw' ? 'Lugha imewekwa kuwa Kiswahili.' : 'Language set to English (Kenya).');
                      }}
                      options={[
                        { value: 'en', label: 'English (KE)' },
                        { value: 'sw', label: 'Kiswahili' },
                      ]}
                      className="w-36 shrink-0"
                    />
                  </div>
                </div>
              </div>

              {/* Group 2: Privacy & Interactions */}
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
                  Privacy & Interactions
                </span>
                <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-200/60 dark:divide-slate-800/80">
                  {DISCOVER_VISIBLE && (
                  <div className="p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Eye className="w-4 h-4 text-blue-500" />
                      <div>
                        <h4 className="font-bold">Discoverable in Socials</h4>
                        <p className="text-[10px] text-slate-400">Show card to RADAA community</p>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        setDatingDiscoverable(!datingDiscoverable);
                        showToast(datingDiscoverable ? 'Hidden from Discover.' : 'Visible in Discover.');
                      }}
                      className={`w-12 h-6 rounded-full transition-colors relative p-0.5 ${datingDiscoverable ? 'bg-[#2D6A4F]' : 'bg-slate-300'}`}
                    >
                      <div className={`w-5 h-5 rounded-full bg-white shadow-md transform transition-transform ${datingDiscoverable ? 'translate-x-6' : 'translate-x-0'}`} />
                    </button>
                  </div>
                  )}

                  <div className="p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <MapPin className="w-4 h-4 text-emerald-500" />
                      <div>
                        <h4 className="font-bold">GPS Location Services</h4>
                        <p className="text-[10px] text-slate-400">Used for spot distances & Uber dropoffs</p>
                      </div>
                    </div>
                    <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> Active
                    </span>
                  </div>

                  <div className="p-3.5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Lock className="w-4 h-4 text-amber-500" />
                      <div>
                        <h4 className="font-bold">Two-Factor Authentication (2FA)</h4>
                        <p className="text-[10px] text-slate-400">Account login security protection</p>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        setIs2FAEnabled(!is2FAEnabled);
                        showToast(is2FAEnabled ? '2FA disabled.' : '2FA enabled.');
                      }}
                      className={`w-12 h-6 rounded-full transition-colors relative p-0.5 ${is2FAEnabled ? 'bg-[#2D6A4F]' : 'bg-slate-300'}`}
                    >
                      <div className={`w-5 h-5 rounded-full bg-white shadow-md transform transition-transform ${is2FAEnabled ? 'translate-x-6' : 'translate-x-0'}`} />
                    </button>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setIsBlockedAccountsOpen((v) => !v)}
                      className="w-full p-3.5 flex items-center justify-between text-left hover:bg-slate-100 dark:hover:bg-slate-800/50 transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        <ShieldOff className="w-4 h-4 text-[#E0533C]" />
                        <div>
                          <h4 className="font-bold">Blocked accounts</h4>
                          <p className="text-[10px] text-slate-400">View and unblock people you&apos;ve blocked</p>
                        </div>
                      </div>
                      <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${isBlockedAccountsOpen ? 'rotate-90' : ''}`} />
                    </button>
                    {isBlockedAccountsOpen && (
                      <div className="bg-white/70 dark:bg-black/20 border-t border-slate-200/60 dark:border-slate-800/80">
                        <BlockedUsersSection showToast={showToast} compact />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Group: Account */}
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
                  Account & Data
                </span>
                <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-200/60 dark:divide-slate-800/80">
                  <button
                    onClick={() => {
                      onCloseOverlay();
                      if (onOpenAccountSettings) onOpenAccountSettings();
                    }}
                    className="w-full p-3.5 flex items-center justify-between text-left hover:bg-slate-100 dark:hover:bg-slate-800/50 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <KeyRound className="w-4 h-4 text-amber-500" />
                      <div>
                        <h4 className="font-bold">Account Details & Security</h4>
                        <p className="text-[10px] text-slate-400">Manage credentials, authentication & password</p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  </button>
                </div>
              </div>

              {/* Group 3: Support & Information */}
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
                  Support & About
                </span>
                <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-200/60 dark:divide-slate-800/80">
                  <button
                    type="button"
                    onClick={() => setIsLegalHelpOpen((v) => !v)}
                    className="w-full p-3.5 flex items-center justify-between text-left hover:bg-slate-100 dark:hover:bg-slate-800/50 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <HelpCircle className="w-4 h-4 text-slate-500" />
                      <span className="font-bold">Help Center & Safety Rules</span>
                    </div>
                    <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${isLegalHelpOpen ? 'rotate-90' : ''}`} />
                  </button>
                  {isLegalHelpOpen && (
                    <div className="p-3.5 bg-white/70 dark:bg-black/20 text-[11px] text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed">
                      <p className="font-bold text-slate-800 dark:text-slate-100">Staying safe on RADAA</p>
                      <p>Meet at verified spots or public venues first, share live outings with trusted contacts from the SOS Hub, and report any suspicious accounts directly from their profile.</p>
                      <p className="text-slate-500">Need support? Reach us at <span className="font-bold text-[#FD550A]">support@radaa.app</span>.</p>
                    </div>
                  )}

                  <div className="w-full p-3.5 flex items-center justify-between text-left">
                    <div className="flex items-center gap-2.5">
                      <FileText className="w-4 h-4 text-slate-500" />
                      <div>
                        <span className="font-bold">App Version</span>
                        <p className="text-[10px] text-slate-400">RADAA 2026.4.2 (Production Build)</p>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono text-slate-400">Up to date</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {viewAllTitle && (
        <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 sm:p-6 overflow-y-auto animate-in fade-in duration-200">
          <div className="max-w-6xl mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Compass className="w-5 h-5 text-[#E0533C]" />
                <h3 className="font-black text-sm uppercase tracking-wider">{viewAllTitle}</h3>
              </div>
              <button onClick={onCloseViewAll} className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-3 flex-1 text-xs">
              {/* Category-Specific Strict Filtering */}
              {viewAllCategory === 'events' ? (
                /* LIVE EVENTS: search + category + date + price filters over public.external_events */
                <EventsExplorer
                  events={events}
                  savedItems={savedItems}
                  onToggleSave={onToggleSave}
                  onOpenEvent={(evt) => {
                    onCloseViewAll();
                    if (onOpenEventDetails) onOpenEventDetails(evt);
                  }}
                />
              ) : viewAllCategory === 'cinemas' ? (
                /* WHOLE CINEMA EXPLORER (LIKE EVENTS) */
                <CinemaExplorer
                  movies={cinemaMovies || []}
                  onBookMovie={(movie) => {
                    onCloseViewAll();
                    if (onBookCinema) onBookCinema(movie);
                  }}
                  userCoords={origin}
                />
              ) : (viewAllCategory === 'offers' || viewAllCategory === 'promotions') ? (
                /* DISPLAY ALL RUNNING OFFERS & PROMOTIONS — hidden if none active */
                sortedOffers.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {sortedOffers.map((offer) => {
                      const offerArea = offer.area || offer.location || offer.venue;
                      const offerTimeRange = formatOfferTimeRange(offer);
                      const offerLink = safeExternalUrl(offer.bookingUrl || offer.actionUrl);
                      return (
                        <div
                          key={offer.id}
                          className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-xs space-y-2.5 flex flex-col justify-between hover:border-[#E0533C] transition group"
                        >
                          <div className="space-y-2">
                            <OfferPoster
                              posterUrl={offer.posterUrl}
                              category={offer.category}
                              title={offer.title}
                              className="h-36 w-full rounded-xl"
                            >
                              <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1.5 z-10">
                                {offer.discount ? (
                                  <span className="bg-[#E0533C] text-white text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wide shadow-xs">
                                    {offer.discount}
                                  </span>
                                ) : <span />}
                                {offer.category && (
                                  <span className="bg-black/60 backdrop-blur-md text-white text-[9px] font-bold px-2 py-0.5 rounded-full border border-white/15">
                                    {offer.category}
                                  </span>
                                )}
                              </div>
                            </OfferPoster>

                            <div className="space-y-1">
                              {offer.businessName && (
                                <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                                  {offer.businessName}
                                </p>
                              )}
                              <h4 className="font-extrabold text-xs text-slate-900 dark:text-slate-100 line-clamp-1">
                                {offer.title}
                              </h4>
                              {offerArea && (
                                <p className="text-[10px] text-slate-600 dark:text-slate-300 flex items-center gap-1 truncate font-medium">
                                  <MapPin className="w-3 h-3 text-[#E0533C] shrink-0" />
                                  <span className="truncate">{offerArea}</span>
                                </p>
                              )}
                              {offerTimeRange && (
                                <p className="text-[10px] font-bold text-[#E0533C] dark:text-[#EE8A47] flex items-center gap-1 truncate">
                                  <Clock className="w-3 h-3 shrink-0" />
                                  <span className="truncate">{offerTimeRange}</span>
                                </p>
                              )}
                              {offer.description && (
                                <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                                  {offer.description}
                                </p>
                              )}
                              {offer.terms && (
                                <p className="text-[9px] text-slate-400 dark:text-slate-500 line-clamp-1">
                                  {offer.terms}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                            {offer.contactPhone ? (
                              <a
                                href={`tel:${offer.contactPhone.replace(/\s+/g, '')}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-[10px] font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition shrink-0"
                                title={`Call ${offer.businessName}`}
                              >
                                <Phone className="w-3 h-3" />
                                <span>Call</span>
                              </a>
                            ) : (
                              <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                {offerArea || offer.businessName}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const allSpotsList = mergeSpots(spots, unclaimedFeed);
                                const matched = findSpotForOffer(offer, allSpotsList);
                                if (matched) {
                                  onCloseViewAll();
                                  onOpenSpotDetails(matched);
                                  return;
                                }
                                if (offerLink) {
                                  window.open(offerLink, '_blank', 'noopener,noreferrer');
                                  return;
                                }
                                const q = encodeURIComponent(`${offer.businessName || ''} ${offerArea || 'Nairobi'}`);
                                window.open(`https://www.google.com/maps/search/?api=1&query=${q}`, '_blank', 'noopener,noreferrer');
                              }}
                              className="px-3 py-1.5 bg-[#E0533C] text-white rounded-lg text-[10px] font-extrabold hover:bg-orange-700 transition shrink-0 cursor-pointer"
                            >
                              Visit Spot
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null
              ) : (
                /* WHOLE SPOTS CATEGORY EXPLORER (LIKE EVENTS) */
                <SpotsExplorer
                  categoryKey={localCategoryOverride || viewAllCategory}
                  categoryTitle={viewAllTitle}
                  spots={viewAllTitle === 'Trending Spots'
                    ? pickTrendingSpots(mergeSpots(spots, unclaimedFeed), origin)
                    : mergeSpots(spots, unclaimedFeed)}
                  savedItems={savedItems}
                  onToggleSave={onToggleSave}
                  onOpenSpot={(spot) => {
                    onCloseViewAll();
                    onOpenSpotDetails(spot);
                  }}
                  userCoords={origin}
                  isAdmin={isAdmin}
                  onDeleteSpot={(spot) => setSpotToDelete(spot)}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Admin Confirm Delete Spot Modal */}
      {spotToDelete && (
        <AdminConfirmModal
          isOpen={Boolean(spotToDelete)}
          actionType="delete_spot"
          target={{
            id: String(spotToDelete.id),
            name: spotToDelete.title,
            handle: spotToDelete.address,
            neighborhood: spotToDelete.neighborhood,
            category: spotToDelete.category,
            businessName: spotToDelete.title,
          }}
          onClose={() => setSpotToDelete(null)}
          onConfirm={async () => {
            if (onDeleteSpot) {
              await onDeleteSpot(spotToDelete);
            }
            if (selectedSpot && (String(selectedSpot.id) === String(spotToDelete.id) || selectedSpot.title === spotToDelete.title)) {
              onCloseSpotModal();
            }
            setSpotToDelete(null);
          }}
        />
      )}

      {/* Spot-Specific Diary Feed Modal */}
      {hangoutsSpot && (
        <SpotHangoutsModal
          spot={hangoutsSpot}
          spots={spots}
          onClose={() => setHangoutsSpot(null)}
          currentUserId={currentUserId}
          isUserSignedIn={Boolean(isUserSignedIn)}
          onRequireAuth={(actionName, cb) => {
            if (onRequireAuth) onRequireAuth(actionName, cb);
            else cb();
          }}
          onViewUserProfile={(profile) => {
            onViewUserProfile?.(profile);
          }}
          onPlanDateAtSpot={(sp) => {
            onPlanDateFromSpot(sp);
          }}
          onUpdateAttendeeStatus={async (outingId, attendeeId, status) => {
            if (onUpdateAttendeeStatus) {
              await onUpdateAttendeeStatus(outingId, attendeeId, status);
            }
          }}
          onOpenOutingChat={async (outing) => {
            setHangoutsSpot(null);
            if (onOpenOutingChat) {
              await onOpenOutingChat(outing);
            }
          }}
          showToast={showToast}
          onRefreshOutings={onRefreshOutings}
          onDiaryChanged={() => setSpotDiaryVersion((v) => v + 1)}
        />
      )}

      {/* Help & Support, About, Contact & Legal Views */}
      <SupportAndInfoModal
        activeOverlay={activeOverlay}
        onClose={onCloseOverlay}
        onSelectOverlay={(id) => onSelectOverlay?.(id)}
      />

      {/* User-Owned Review Delete Confirmation Dialog */}
      {reviewPendingDelete && selectedSpot && (
        <div
          className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-review-dialog-title"
          onClick={() => {
            if (!isDeletingReview) {
              setReviewPendingDelete(null);
              setDeleteReviewError('');
            }
          }}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#171619] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-red-500/10 text-[#FD550A] dark:text-red-400 flex items-center justify-center shrink-0">
                    <Trash2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="delete-review-dialog-title"
                      className="text-sm font-black text-slate-900 dark:text-white"
                    >
                      Delete review?
                    </h3>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {selectedSpot.title}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isDeletingReview}
                  onClick={() => {
                    setReviewPendingDelete(null);
                    setDeleteReviewError('');
                  }}
                  aria-label="Close delete confirmation"
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 flex items-center justify-center hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Your review and rating for <span className="font-bold text-slate-900 dark:text-white">{selectedSpot.title}</span> will be permanently removed, and the spot&apos;s rating will recalculate automatically.
              </p>

              {deleteReviewError && (
                <div className="rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3 py-2.5 text-xs font-medium text-red-700 dark:text-red-300">
                  {deleteReviewError}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isDeletingReview}
                  onClick={() => {
                    setReviewPendingDelete(null);
                    setDeleteReviewError('');
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-extrabold hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingReview}
                  onClick={async () => {
                    if (!onDeleteReview || isDeletingReview) return;
                    setIsDeletingReview(true);
                    setDeleteReviewError('');
                    try {
                      await onDeleteReview(selectedSpot.id, reviewPendingDelete, selectedSpot);
                      setReviewPendingDelete(null);
                    } catch (err: any) {
                      setDeleteReviewError(
                        err?.message || 'Could not delete this review. Please try again.'
                      );
                    } finally {
                      setIsDeletingReview(false);
                    }
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-[#FD550A] hover:bg-[#e14906] text-white text-xs font-extrabold transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {isDeletingReview ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <span>Delete review</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
