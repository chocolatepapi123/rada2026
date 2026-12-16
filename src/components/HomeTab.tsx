import { useActivePromotions, offerRankMap, offerPromoKey, sortByPromotion } from '../lib/promotions.ts';
import { pinFeaturedEvents } from '../lib/featuredEvents.ts';
import { useUnclaimedSpots, spotInCategory, mergeSpots, formatOpeningHours } from '../lib/spotsFeed.ts';
import { resolveSpotBudget, budgetBadge } from '../lib/spotBudget.ts';
import { useLocationPreference, distanceKm } from '../lib/geo.ts';
import { SPOT_CATEGORIES, getSpotCategoryIds, parseExtraCategories } from '../lib/spotCategories.ts';
import { getSpotCategoryAccent, accentPillStyle, accentVars } from '../lib/spotAccentTheme.ts';
import { rankSpots, useNearYou } from '../lib/spotRanking.ts';
import { useProgressiveCount } from '../lib/useProgressive.ts';
import { NearYouControl } from './NearYouControl.tsx';
import { isHomeSpot } from '../lib/trendingSpots.ts';
import { fetchTrendingSpotsRpc, type TrendingSpotsResponse, type TrendingSpotItem } from '../lib/trendingRpc.ts';
import { fetchYourNextMoveRpc, YNM_UPDATED_EVENT, type YnmResponse, type YnmCollection, type YnmSpotSummary } from '../lib/yourNextMove.ts';
import { usePublishedTop10Map } from '../lib/usePublishedTop10.ts';
import { scopeIdOf, cleanSpotKey } from '../lib/topTenRankings.ts';
import { BRAND_LOGO_TRANSPARENT } from '../lib/brand.ts';
import { CinemaMovieSheet } from './CinemaExplorer.tsx';
import { SpotsExplorer } from './SpotsExplorer.tsx';
import { cleanMovieTitle, formatCinemaShortDate } from '../lib/cinemaProviders.ts';
import { dedupeCinemaMovies } from '../lib/cinemaDb.ts';
import { fetchExternalEvents, useEventCategories } from '../lib/externalEvents.ts';
import { localPosterFor } from '../lib/localPosters.ts';
import { SpotCategoryTile, SpotCategoryBadges } from './SpotCategoryBadge.tsx';
import { useOutsidePlacesFallback } from '../lib/outsideSpots.ts';
import { OutsidePlacesSection, SpotCategoryPlaceholder } from './OutsidePlacesSection.tsx';
import { OfferPoster } from './OfferPoster.tsx';
import { isOfferActive, formatOfferTimeRange, findSpotForOffer, safeExternalUrl } from '../lib/offers.ts';
import { hydrateReviewIdentities, deleteListing } from '../lib/cloudSync.ts';
import { isStagingEnv } from '../lib/appEnv.ts';
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { getStoredLanguage, translations, type AppLanguage } from '../utils/i18n.ts';
import { supabase } from '../lib/supabase';
import { REVIEW_DELETED_EVENT, removeReviewFromMap, type ReviewDeletedDetail } from '../lib/reviewUtils.ts';
import { 
  Search, 
  Calendar, 
  Film, 
  ArrowRight, 
  Clock, 
  MapPin, 
  X, 
  Flame, 
  Store, 
  SlidersHorizontal, 
  Bookmark, 
  RefreshCw, 
  Trash2, 
  Compass, 
  Star,
  Crown,
  Users,
  ShieldAlert,
  Globe,
  Ticket,
  Phone,
  ExternalLink,
  Share2
} from 'lucide-react';
import { shareContent } from '../utils/shareUtils.ts';
import { EventItem, OutingPlan, CinemaMovie, StatusPost, UserProfile, BusinessOffer, OfferCategory, SpotItem, SavedItem, BusinessAccount, isOfficialAdmin } from '../types.ts';
import { BusinessBadge } from './BusinessBadge.tsx';
import { WeatherChip } from './WeatherChip.tsx';

const getDisplayHours = (hours: any, fallback = 'Open Daily'): string => {
  if (typeof hours === 'string' && hours.trim()) return hours;
  if (hours) {
    const formatted = formatOpeningHours(hours);
    if (formatted) return formatted;
  }
  return fallback;
};
import { searchSpots } from '../lib/searchTags.ts';
import { recordInterest, categoriesForQuery } from '../lib/interests.ts';
import { AdminConfirmModal, AdminActionType, AdminTargetAccount } from './AdminConfirmModal.tsx';
import { deleteAccountAdmin, setUserSuspension, revokeBusinessStatus, fetchAdminUsers } from '../lib/cloudSync';
import {
  eventMatchesCategory,
  eventMatchesSearch,
  getEventCategoryLabels,
  getEventPriceLabel,
  getSourceLabel,
  sortEvents,
  isUpcoming,
  isOnlineEvent,
  matchesDateFilter,
  matchesPriceFilter,
  compareByStart
} from '../utils/eventUtils.ts';

interface HomeTabProps {
  events: EventItem[];
  /** For the Tonight row. */
  outings?: OutingPlan[];
  onGoToOutings?: () => void;
  cinemaMovies: CinemaMovie[];
  statuses: StatusPost[];
  offers?: BusinessOffer[];
  spots?: SpotItem[];
  savedItems?: SavedItem[];
  onToggleSave?: (item: any, kind: 'spot' | 'event' | 'offer') => void;
  onRefreshFeed?: () => Promise<void> | void;
  onOpenSpotDetails?: (spot: SpotItem) => void;
  onOpenEventDetails: (event: EventItem) => void;
  onBookCinema: (movie: CinemaMovie) => void;
  onPostStatus: (text: string, mediaUrl?: string, locationName?: string) => void;
  onReplyStatus: (statusId: string, text: string) => void;
  onDeleteStatus?: (statusId: string) => void;
  myStatusId?: string;
  onViewUserProfile: (profile: UserProfile) => void;
  onOpenDedicatedViewAll: (title: string, category: string) => void;
  onOpenSuggestSpot?: () => void;
  onOpenBusinessProfile?: (businessId: string) => void;
  showToast: (msg: string) => void;
  isAdmin?: boolean;
  currentUserEmail?: string | null;
  currentUserId?: string | null;
  currentUserRole?: string | null;
  businesses?: BusinessAccount[];
  currentLocation?: string;
  isGpsActive?: boolean;
}

export const HomeTab: React.FC<HomeTabProps> = ({
  events,
  cinemaMovies,
  statuses,
  offers = [],
  spots = [],
  savedItems = [],
  onToggleSave,
  onRefreshFeed,
  onOpenSpotDetails,
  onOpenEventDetails,
  outings = [],
  onGoToOutings,
  onBookCinema,
  onPostStatus,
  onReplyStatus,
  onDeleteStatus,
  myStatusId,
  onViewUserProfile,
  onOpenDedicatedViewAll,
  onOpenSuggestSpot,
  onOpenBusinessProfile,
  showToast,
  isAdmin = false,
  currentUserEmail,
  currentUserId,
  currentUserRole,
  businesses = [],
  currentLocation,
  isGpsActive
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedVibe] = useState('all');
  const [selectedGenre, setSelectedGenre] = useState('all');
  const [selectedCinemaLoc, setSelectedCinemaLoc] = useState('all');
  const [sheetMovie, setSheetMovie] = useState<CinemaMovie | null>(null);
  const [sheetOffer, setSheetOffer] = useState<BusinessOffer | null>(null);

  // Comprehensive Home Tab Modal Filters
  const [isHomeFilterModalOpen, setIsHomeFilterModalOpen] = useState(false);
  const [selectedHomeSection, setSelectedHomeSection] = useState<'all' | 'events' | 'spots' | 'cinemas' | 'offers'>('all');
  const [selectedHomeCategory, setSelectedHomeCategory] = useState<string>('all');
  const [selectedHomeDate, setSelectedHomeDate] = useState<'all' | 'today' | 'tomorrow' | 'weekend' | 'week'>('all');
  const [selectedHomeArea, setSelectedHomeArea] = useState<string>('all');
  const [selectedHomeBudget, setSelectedHomeBudget] = useState<'all' | 'free' | 'Low' | 'Mid' | 'High'>('all');

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusSearch = () => {
      if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
        searchInputRef.current.focus();
      }
    };
    const focusYnm = () => {
      setSelectedHomeSection('all');
      window.setTimeout(() => {
        const el = document.getElementById('your-next-move');
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    };
    window.addEventListener('rada:focus-search', focusSearch);
    window.addEventListener('rada:focus-your-next-move', focusYnm);
    return () => {
      window.removeEventListener('rada:focus-search', focusSearch);
      window.removeEventListener('rada:focus-your-next-move', focusYnm);
    };
  }, []);

  // Admin Account Management State
  const [isAdminAccountModalOpen, setIsAdminAccountModalOpen] = useState(false);
  const [adminUsers, setAdminUsers] = useState<any[]>([]);
  const [adminUserSearch, setAdminUserSearch] = useState('');
  const [adminUserFilter, setAdminUserFilter] = useState<'all' | 'merchants' | 'suspended' | 'admins'>('all');
  const [confirmModalConfig, setConfirmModalConfig] = useState<{
    isOpen: boolean;
    actionType: AdminActionType;
    target: AdminTargetAccount;
  }>({
    isOpen: false,
    actionType: 'delete_account',
    target: { id: '', name: '' }
  });

  // Load accounts for admin management
  useEffect(() => {
    if (!isAdmin) return;
    let isMounted = true;
    async function loadAccounts() {
      try {
        const u = await fetchAdminUsers(businesses);
        if (isMounted && u && u.length > 0) {
          setAdminUsers(u);
        } else if (isMounted) {
          setAdminUsers([]);
        }
      } catch (err) {
        console.warn('Admin users load error in HomeTab:', err);
      }
    }
    loadAccounts();
    return () => { isMounted = false; };
  }, [isAdmin, businesses, statuses]);

  const handleAdminTriggerAction = (actionType: AdminActionType, target: AdminTargetAccount) => {
    setConfirmModalConfig({
      isOpen: true,
      actionType,
      target
    });
  };

  const handleAdminConfirmAction = async (target: AdminTargetAccount, reason?: string) => {
    const { actionType } = confirmModalConfig;

    if (actionType === 'delete_account') {
      const res = await deleteAccountAdmin(target.id);
      if (res.partial) {
        void fetchAdminUsers(businesses)
          .then((list) => {
            if (list) setAdminUsers(list);
          })
          .catch(() => {});
        onRefreshFeed?.();
      }
      if (res.error || !res.authDeleted || res.warnings.length > 0) {
        const msg =
          res.error ||
          (res.warnings.length > 0
            ? `Account deletion did not complete cleanly: ${res.warnings.join('; ')}`
            : 'Permanent deletion failed: Auth account was not deleted.');
        showToast(msg);
        const failure: any = new Error(msg);
        failure.partial = res.partial;
        failure.warnings = res.warnings;
        throw failure;
      }
      setAdminUsers(prev => prev.filter(u => u.id !== target.id));
      showToast(`Account @${target.handle || target.name} permanently deleted.`);
      onRefreshFeed?.();
    } else if (actionType === 'suspend_account') {
      const err = await setUserSuspension(target.id, true, reason);
      if (err) {
        showToast(err);
        return;
      }
      setAdminUsers(prev => prev.map(u => u.id === target.id ? { ...u, isSuspended: true, suspendedReason: reason } : u));
      showToast(`Account @${target.handle || target.name} suspended.`);
      onRefreshFeed?.();
    } else if (actionType === 'unsuspend_account') {
      const err = await setUserSuspension(target.id, false);
      if (err) {
        showToast(err);
        return;
      }
      setAdminUsers(prev => prev.map(u => u.id === target.id ? { ...u, isSuspended: false } : u));
      showToast(`Account @${target.handle || target.name} reinstated.`);
      onRefreshFeed?.();
    } else if (actionType === 'revoke_business') {
      const err = await revokeBusinessStatus(target.id, reason);
      if (err) {
        showToast(err);
        return;
      }
      setAdminUsers(prev => prev.map(u => u.id === target.id ? { ...u, isMerchant: false } : u));
      showToast(`Merchant status revoked for ${target.name}.`);
      onRefreshFeed?.();
    } else if (actionType === 'delete_status') {
      if (onDeleteStatus) {
        onDeleteStatus(target.id);
      }
      showToast('Status post deleted.');
    } else if (actionType === 'delete_spot') {
      try {
        if (isStagingEnv()) {
          const err = await deleteListing('spot', target.id);
          if (err) {
            showToast(err);
            return;
          }
        } else if (supabase) {
          await supabase.from('rada_listings').delete().eq('id', target.id);
        }
        setDbSpots(prev => prev.filter(s => String(s.id) !== String(target.id)));
        showToast(isStagingEnv() ? `Spot "${target.name}" removed on staging only.` : `Spot "${target.name}" deleted.`);
        onRefreshFeed?.();
      } catch (err: any) {
        showToast(err?.message || 'Could not delete spot.');
      }
    }
  };

  // Events Streamlined Modal Filters
  const [selectedEventPriceTier, setSelectedEventPriceTier] = useState('all');
  const [selectedEventDateRange, setSelectedEventDateRange] = useState('all');
  const [selectedEventCategory, setSelectedEventCategory] = useState<string>('all');

  // Offers state
  const [selectedOfferCategory, setSelectedOfferCategory] = useState<'all' | OfferCategory>('all');

  // Events sorting state: Upcoming (date) vs Most Popular (going count)
  const [eventSortBy] = useState<'smart' | 'date' | 'popular'>('smart');

  // Universal Bookmark Checker
  const isSaved = (id: string | number, kind: 'spot' | 'event' | 'offer') => {
    return savedItems.some(s => String(s.id) === String(id) && s.kind === kind);
  };

  // Explicit refresh only (Refresh Feed button). No pull-down gesture.
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Real spots from Supabase (unclaimedspots + merchant-created) for the Home feed
  const { spots: unclaimedFeed } = useUnclaimedSpots();
  // Home feed is ordered by distance from the device (or a picked neighborhood)
  const { origin: feedOrigin } = useLocationPreference();
  const near = useNearYou();
  const [dbSpots, setDbSpots] = useState<any[]>([]);
  const [liveReviews, setLiveReviews] = useState<Record<string, any[]>>({});

  useEffect(() => {
    async function fetchLiveReviewsAndSpots() {
      try {
        if (!supabase) return;
        const radaReviewsRes = await supabase.from('rada_reviews').select('*').order('created_at', { ascending: false });

        const revMap: Record<string, any[]> = {};
        const seenRevIds = new Set<string>();
        if (radaReviewsRes.data) {
          for (const row of radaReviewsRes.data) {
            const sid = String(row.spot_id);
            const rid = String(row.id);
            if (sid && !seenRevIds.has(rid)) {
              seenRevIds.add(rid);
              const rowUserId = row.user_id ? String(row.user_id) : undefined;
              (revMap[sid] = revMap[sid] || []).push({
                ...row.data,
                id: rid,
                spotId: sid,
                user_id: rowUserId,
                userId: rowUserId,
                rating: Number(row.data?.rating || row.rating || 5)
              });
            }
          }
        }

        const hydratedRevMap = await hydrateReviewIdentities(revMap);
        setLiveReviews(hydratedRevMap);
      } catch (err) {
        console.warn('Error connecting to Supabase spots/reviews for Home feed:', err);
      }
    }

    // First paint and tab switches come first: the (unbounded) reviews query runs a moment later.
    const firstFetch = setTimeout(fetchLiveReviewsAndSpots, 350);
    let refetchTimer: ReturnType<typeof setTimeout> | null = null;
    const refetchSoon = () => {
      if (refetchTimer) clearTimeout(refetchTimer);
      refetchTimer = setTimeout(fetchLiveReviewsAndSpots, 1500);
    };

    const onReviewDeleted = (event: Event) => {
      const detail = (event as CustomEvent<ReviewDeletedDetail>).detail;
      if (!detail?.reviewId) return;
      setLiveReviews((prev) => removeReviewFromMap(prev, detail.reviewId, detail.spotId));
      refetchSoon();
    };
    window.addEventListener(REVIEW_DELETED_EVENT, onReviewDeleted);

    // No Realtime socket here: it would keep one connection open per visitor.
    // Refresh every 3 minutes while the app is visible instead.
    const poll = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') refetchSoon();
    }, 180000);

    return () => {
      clearTimeout(firstFetch);
      clearInterval(poll);
      if (refetchTimer) clearTimeout(refetchTimer);
      window.removeEventListener(REVIEW_DELETED_EVENT, onReviewDeleted);
    };
  }, []);

  // Merged live spots combining Supabase database rows + props with verified reviews
  const displaySpots = useMemo(() => {
    const localIds = new Set(spots.map(s => String(s.id)));
    const localTitles = new Set(spots.map(s => (s.title || '').trim().toLowerCase()));

    const extraDbSpots = dbSpots
      .filter(d =>
        !localIds.has(String(d.id)) &&
        !localTitles.has((d.title || '').trim().toLowerCase())
      )
      .map(d => ({
        ...d,
        title: d.title || 'Untitled Spot',
        category: d.category || 'Hangouts & Leisure',
        neighborhood: d.neighborhood || 'Nearby',
        address: d.address || '',
        price: resolveSpotBudget(d),
        hasCoords: d.lat != null && d.lng != null,
        lat: d.lat ?? -1.2921,
        lng: d.lng ?? 36.8219,
        img: d.img || (d.images && d.images[0]) || '',
      }));

    const merged = mergeSpots([...spots, ...extraDbSpots], unclaimedFeed);
    const allCombined = merged;

    // Compute live review counts and ratings from actual Supabase reviews
    const enriched = allCombined.map(sp => {
      const sid = String(sp.id);
      const dbRevs = liveReviews[sid] || [];
      const propRevs = (sp.reviews || []).filter((r: any) => r.id !== 'rev-1');
      const seenRids = new Set<string>();
      const combinedRevs: any[] = [];
      for (const r of [...propRevs, ...dbRevs]) {
        const rid = String(r.id);
        if (!seenRids.has(rid)) {
          seenRids.add(rid);
          combinedRevs.push(r);
        }
      }

      const totalReviews = combinedRevs.length;
      const calculatedRating = totalReviews > 0
        ? (combinedRevs.reduce((sum, r) => sum + Number(r.rating || 0), 0) / totalReviews).toFixed(1)
        : (sp.rating || '');

      return {
        ...sp,
        reviews: combinedRevs,
        reviewCount: totalReviews,
        baseRating: sp.rating,
        rating: calculatedRating,
        price: resolveSpotBudget(sp)
      };
    });

    // Default = premium-first (rating, reviews, real photos, verification). Near You = nearest first within radius.
    return rankSpots(enriched, { nearYou: near.active, origin: near.origin, radiusKm: near.radiusKm });
  }, [spots, dbSpots, unclaimedFeed, liveReviews, near.active, near.origin, near.radiusKm]);

  const HOME_MAX_PER_CATEGORY = 30;
  const homeSpots = useMemo(() => displaySpots.filter(isHomeSpot), [displaySpots]);

  // Live backend RPCs: Trending on RADAA (yesterday's views) & Your Next Move (5 daily Nairobi collections)
  const [trendingData, setTrendingData] = useState<TrendingSpotsResponse | null>(null);
  const [ynmData, setYnmData] = useState<YnmResponse | null>(null);
  const [ynmLoading, setYnmLoading] = useState<boolean>(true);
  const [activeYnmCollection, setActiveYnmCollection] = useState<YnmCollection | null>(null);
  const [homeRpcRefreshTick, setHomeRpcRefreshTick] = useState(0);
  const { map: publishedTop10Map } = usePublishedTop10Map();
  const publishedHomeSpots = publishedTop10Map.get(scopeIdOf('spots', 'all')) ?? null;
  const publishedHomeEvents = publishedTop10Map.get(scopeIdOf('events', 'all')) ?? null;

  useEffect(() => {
    const onYnmUpdated = () => setHomeRpcRefreshTick((t) => t + 1);
    if (typeof window !== 'undefined') {
      window.addEventListener(YNM_UPDATED_EVENT, onYnmUpdated);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(YNM_UPDATED_EVENT, onYnmUpdated);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setYnmLoading(true);
    Promise.all([fetchTrendingSpotsRpc(), fetchYourNextMoveRpc(homeRpcRefreshTick > 0)])
      .then(([trendingRes, ynmRes]) => {
        if (cancelled) return;
        setTrendingData(trendingRes);
        setYnmData(ynmRes);
      })
      .finally(() => {
        if (!cancelled) setYnmLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [homeRpcRefreshTick]);

  const resolveRpcSpotToItem = useCallback((raw: {
    id?: string;
    spot_id?: string;
    name: string;
    category?: string;
    extra_categories?: string[];
    neighborhood?: string;
    address?: string;
    thumbnail?: string;
    rating?: number | null;
    reviews_count?: number;
  }): SpotItem => {
    const rawId = String(raw.spot_id || raw.id || '').trim();
    const cleanUuid = rawId.replace(/^unclaimed-/i, '');
    const matched = displaySpots.find(
      (sp) => String(sp.id).replace(/^unclaimed-/i, '') === cleanUuid
    );
    if (matched) {
      const extras = parseExtraCategories((matched as any).extra_categories ?? raw.extra_categories);
      return (extras.length > 0 && !(matched as any).extra_categories?.length
        ? { ...matched, extra_categories: extras }
        : matched) as SpotItem;
    }

    return {
      id: rawId.startsWith('unclaimed-') ? rawId : `unclaimed-${rawId}`,
      title: raw.name || 'Spot',
      category: (raw.category || 'Hangouts & Leisure') as any,
      extra_categories: parseExtraCategories(raw.extra_categories),
      neighborhood: raw.neighborhood || '',
      address: raw.address || '',
      description: '',
      price: 'KES $$',
      lat: -1.2921,
      lng: 36.8219,
      hasCoords: false,
      rating: raw.rating != null && raw.rating > 0 ? String(raw.rating) : '',
      reviewCount: raw.reviews_count || 0,
      verified: false,
      img: raw.thumbnail || '',
      images: raw.thumbnail ? [raw.thumbnail] : [],
      hasRealPhoto: Boolean(raw.thumbnail),
      isUnclaimedImport: true,
      is_claimed: false,
      status: 'approved',
      reviews: [],
    } as SpotItem;
  }, [displaySpots]);

  // Filtered spots for Home Tab based on active Home filters
  const homeFilteredSpots = useMemo(() => {
    // Searching looks through every spot; browsing only shows the representable set.
    const base = searchQuery.trim() ? displaySpots : homeSpots;
    const filtered = base.filter(sp => {
      if (selectedHomeCategory !== 'all' && !spotInCategory(sp, selectedHomeCategory)) return false;
      if (selectedHomeArea !== 'all') {
        const areaLower = selectedHomeArea.toLowerCase();
        const neigh = (sp.neighborhood || '').toLowerCase();
        const addr = (sp.address || '').toLowerCase();
        if (!neigh.includes(areaLower) && !addr.includes(areaLower)) return false;
      }
      if (selectedHomeBudget !== 'all' && resolveSpotBudget(sp) !== selectedHomeBudget) return false;
      return true;
    });
    // Search also looks through hidden tags (brunch, cheap date, 21+, family...) that users never see.
    return searchQuery.trim() ? searchSpots(filtered, searchQuery, (sp) => String(resolveSpotBudget(sp))) : filtered;
  }, [displaySpots, homeSpots, selectedHomeCategory, selectedHomeArea, selectedHomeBudget, searchQuery]);

  // Active language hook
  const [appLang, setAppLang] = useState<AppLanguage>(() => getStoredLanguage());
  useEffect(() => {
    const handleLangChange = (e: any) => {
      if (e.detail) setAppLang(e.detail);
    };
    window.addEventListener('rada_language_changed', handleLangChange);
    return () => window.removeEventListener('rada_language_changed', handleLangChange);
  }, []);
  const t = translations[appLang];

  // Learn what this person likes (kept on this phone): a search they settle on, or a category they pick.
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3) return;
    const timer = setTimeout(() => {
      try { recordInterest(categoriesForQuery(q, searchSpots(displaySpots, q, (sp) => String(resolveSpotBudget(sp)))), 'search'); } catch { /* never block Home */ }
    }, 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);
  useEffect(() => {
    if (selectedHomeCategory !== 'all') recordInterest([selectedHomeCategory], 'filter');
  }, [selectedHomeCategory]);

  // Category rows data: all 17 RADA categories (category + extra_categories); Home only renders a few of them
  const isHomeSpotSearchEnabled =
    searchQuery.trim().length >= 2 &&
    (selectedHomeSection === 'all' || selectedHomeSection === 'spots');

  const { dbExtraSpots, outsideSpots, loadingOutside } = useOutsidePlacesFallback({
    query: searchQuery,
    ourMatchedSpots: homeFilteredSpots,
    enabled: isHomeSpotSearchEnabled,
    knownOrigin: near.status === 'ready' ? near.origin : null,
  });

  const combinedHomeSpots = useMemo(() => {
    if (dbExtraSpots.length === 0) return homeFilteredSpots;
    const filteredExtra = dbExtraSpots.filter(sp => {
      if (selectedHomeCategory !== 'all' && !spotInCategory(sp, selectedHomeCategory)) return false;
      if (selectedHomeArea !== 'all') {
        const areaLower = selectedHomeArea.toLowerCase();
        const neigh = (sp.neighborhood || '').toLowerCase();
        const addr = (sp.address || '').toLowerCase();
        if (!neigh.includes(areaLower) && !addr.includes(areaLower)) return false;
      }
      if (selectedHomeBudget !== 'all' && resolveSpotBudget(sp) !== selectedHomeBudget) return false;
      return true;
    });
    return [...homeFilteredSpots, ...filteredExtra];
  }, [homeFilteredSpots, dbExtraSpots, selectedHomeCategory, selectedHomeArea, selectedHomeBudget]);

  const spotsByCat = useMemo(() => {
    const out: Record<string, SpotItem[]> = {};
    for (const c of SPOT_CATEGORIES) out[c.id] = combinedHomeSpots.filter(sp => spotInCategory(sp, c.id)).slice(0, HOME_MAX_PER_CATEGORY) as SpotItem[];
    return out;
  }, [combinedHomeSpots]);

  const handleVisitSpot = (offer: BusinessOffer) => {
    const matchingSpot = findSpotForOffer(offer, displaySpots);

    if (matchingSpot && onOpenSpotDetails) {
      onOpenSpotDetails(matchingSpot);
      showToast(`Showing location & directions for ${matchingSpot.title}`);
      return;
    }

    if (onOpenBusinessProfile && offer.businessId) {
      onOpenBusinessProfile(offer.businessId);
      showToast(`Viewing venue details for ${offer.businessName || 'this venue'}`);
      return;
    }

    setSheetOffer(offer);
  };

  // Daytime arrangement: 7:00 AM to 8:00 PM (7 <= hour < 20)
  const isDayTime = useMemo(() => {
    const hr = new Date().getHours();
    return hr >= 7 && hr < 20;
  }, []);

  const { categories: dbEventCategories, labelMap: eventCategoryLabelMap } = useEventCategories();
  const [dbFilteredEvents, setDbFilteredEvents] = useState<EventItem[] | null>(null);

  // Filter live events with real-time query, vibe, genre, price tier, date, category and Home filters
  const homeEventCategoryId = selectedEventCategory;

  useEffect(() => {
    if (!homeEventCategoryId || homeEventCategoryId === 'all') {
      setDbFilteredEvents(null);
      return;
    }
    let cancelled = false;
    fetchExternalEvents({ categorySlug: homeEventCategoryId }).then((rows) => {
      if (!cancelled) setDbFilteredEvents(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [homeEventCategoryId]);

  const activeEventsPool = useMemo(() => {
    if (homeEventCategoryId === 'all' || dbFilteredEvents === null) return events;
    const seenIds = new Set(dbFilteredEvents.map((e) => String(e.id)));
    const localMatching = events.filter(
      (e) =>
        !seenIds.has(String(e.id)) &&
        (!e.source || e.isUserCreated) &&
        eventMatchesCategory(e, homeEventCategoryId),
    );
    return [...dbFilteredEvents, ...localMatching];
  }, [homeEventCategoryId, dbFilteredEvents, events]);

  const filteredEvents = useMemo(() => {
    return activeEventsPool.filter(e => {
      if (!isUpcoming(e)) return false;
      const matchesVibe = selectedVibe === 'all' || e.category === selectedVibe;
      const genreText = `${e.title || ''} ${e.description || ''} ${(e.categories || []).join(' ')} ${(e.tags || []).join(' ')}`.toLowerCase();
      const matchesGenre = selectedGenre === 'all' || genreText.includes(selectedGenre.toLowerCase());

      // Home filters
      if (selectedHomeDate !== 'all' && !matchesDateFilter(e, selectedHomeDate)) return false;
      if (selectedHomeBudget !== 'all' && !matchesPriceFilter(e, selectedHomeBudget.toLowerCase())) return false;
      if (selectedHomeArea !== 'all' && !(e.location || '').toLowerCase().includes(selectedHomeArea.toLowerCase())) return false;
      if (selectedHomeCategory !== 'all' && !eventMatchesCategory(e, selectedHomeCategory)) return false;

      return (
        matchesVibe &&
        matchesGenre &&
        matchesPriceFilter(e, selectedEventPriceTier) &&
        matchesDateFilter(e, selectedEventDateRange) &&
        eventMatchesCategory(e, homeEventCategoryId) &&
        eventMatchesSearch(e, searchQuery)
      );
    });
  }, [activeEventsPool, selectedVibe, selectedGenre, selectedEventPriceTier, selectedEventDateRange, homeEventCategoryId, searchQuery, selectedHomeDate, selectedHomeBudget, selectedHomeArea, selectedHomeCategory]);

  // Events Suite: published Top 10 events lead smart order; remaining follow existing smart/featured sort
  const sortedEvents = useMemo(() => {
    if (eventSortBy === 'smart') {
      const base = pinFeaturedEvents(sortEvents(filteredEvents, 'smart'));
      if (!publishedHomeEvents || publishedHomeEvents.status !== 'published' || !publishedHomeEvents.entries.length) {
        return base;
      }
      const excluded = new Set(publishedHomeEvents.excluded_ids || []);
      const byId = new Map(base.map((e) => [String(e.id), e]));
      const pinned: EventItem[] = [];
      const seen = new Set<string>();
      for (const entry of [...publishedHomeEvents.entries].sort((a, b) => a.position - b.position)) {
        const hit = byId.get(entry.item_id);
        if (hit && !excluded.has(entry.item_id) && !seen.has(entry.item_id)) {
          pinned.push(hit);
          seen.add(entry.item_id);
        }
      }
      if (pinned.length === 0) return base;
      return [...pinned, ...base.filter((e) => !seen.has(String(e.id)) && !excluded.has(String(e.id)))];
    }
    return [...filteredEvents].sort((a, b) => {
      if (eventSortBy === 'popular') {
        return (b.goingCount || 0) - (a.goingCount || 0) || compareByStart(a, b);
      }
      return compareByStart(a, b);
    });
  }, [filteredEvents, eventSortBy, publishedHomeEvents]);

  const effectiveTrendingSpots: TrendingSpotItem[] = useMemo(() => {
    if (publishedHomeSpots && publishedHomeSpots.status === 'published' && publishedHomeSpots.entries.length > 0) {
      const byId = new Map<string, SpotItem>();
      for (const sp of displaySpots) {
        const k = cleanSpotKey(sp.id);
        if (k && !byId.has(k)) byId.set(k, sp);
      }
      const mapped = [...publishedHomeSpots.entries]
        .sort((a, b) => a.position - b.position)
        .map((entry, idx) => {
          const live = byId.get(cleanSpotKey(entry.item_id));
          return {
            rank: idx + 1,
            spot_id: entry.item_id,
            name: live?.title || entry.item_snapshot.title || 'Spot',
            category: String(live?.category || entry.item_snapshot.category || 'Spot'),
            extra_categories: live ? parseExtraCategories((live as any).extra_categories) : [],
            neighborhood: live?.neighborhood || entry.item_snapshot.subtitle || '',
            address: live?.address || '',
            thumbnail: (live?.images && live.images[0]) || live?.img || entry.item_snapshot.image || '',
            rating: live?.rating ? Number(live.rating) || null : null,
            reviews_count: Number((live as any)?.reviewCount ?? (live as any)?.reviewsCount ?? live?.reviews?.length ?? 0) || 0,
            views: 0,
          } as TrendingSpotItem;
        })
        .slice(0, 10);
      if (mapped.length > 0) return mapped;
    }
    return trendingData?.spots?.slice(0, 10) || [];
  }, [publishedHomeSpots, displaySpots, trendingData]);

  // Filter, deduplicate by normalized title, and sort cinema movies
  const filteredCinemaMovies = useMemo(() => {
    const effectiveOrigin = feedOrigin || { lat: -1.2864, lng: 36.8172 };
    const getCinemaCoords = (m: CinemaMovie) => {
      const loc = (m.location || m.locationName || '').toLowerCase();
      if (loc.includes('sarit')) return { lat: -1.2635, lng: 36.8028 };
      if (loc.includes('westgate')) return { lat: -1.2582, lng: 36.8041 };
      if (loc.includes('two rivers')) return { lat: -1.2057, lng: 36.7745 };
      if (loc.includes('garden city')) return { lat: -1.2322, lng: 36.8778 };
      if (loc.includes('junction')) return { lat: -1.2989, lng: 36.7618 };
      if (loc.includes('prestige')) return { lat: -1.2982, lng: 36.7865 };
      if (loc.includes('diamond')) return { lat: -1.2612, lng: 36.8208 };
      if (loc.includes('panari')) return { lat: -1.3324, lng: 36.8576 };
      return { lat: -1.2864, lng: 36.8172 };
    };

    const res = cinemaMovies.filter(m => {
      const matchesLoc = selectedCinemaLoc === 'all' || m.location === selectedCinemaLoc;
      const genresArr = Array.isArray(m.genres) && m.genres.length > 0
        ? m.genres
        : (m.genre ? m.genre.split(/[,/·|]+/).map(s => s.trim()).filter(Boolean) : []);
      const matchesHomeGenre = selectedGenre === 'all' ||
        genresArr.some(g => g.toLowerCase().includes(selectedGenre.toLowerCase())) ||
        (m.genre && m.genre.toLowerCase().includes(selectedGenre.toLowerCase()));

      if (!matchesLoc || !matchesHomeGenre) return false;

      // Home area filter
      if (selectedHomeArea !== 'all') {
        const loc = (m.location || m.locationName || '').toLowerCase();
        if (!loc.includes(selectedHomeArea.toLowerCase())) return false;
      }

      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        m.title.toLowerCase().includes(q) ||
        (m.locationName && m.locationName.toLowerCase().includes(q)) ||
        (m.location && m.location.toLowerCase().includes(q)) ||
        genresArr.some(g => g.toLowerCase().includes(q)) ||
        (m.genre && m.genre.toLowerCase().includes(q))
      );
    });

    res.sort((a, b) => {
      const distA = distanceKm(effectiveOrigin, getCinemaCoords(a));
      const distB = distanceKm(effectiveOrigin, getCinemaCoords(b));
      if (Math.abs(distA - distB) > 0.05) return distA - distB;
      return cleanMovieTitle(a.title).localeCompare(cleanMovieTitle(b.title));
    });

    return dedupeCinemaMovies(res);
  }, [cinemaMovies, selectedCinemaLoc, selectedGenre, searchQuery, feedOrigin, selectedHomeArea]);

  // Filter offers by active status (published & non-expired), category and search query
  const activePromos = useActivePromotions();
  const promoRanks = useMemo(() => offerRankMap(activePromos), [activePromos]);
  const activeOffers = useMemo(() => (offers || []).filter((o) => isOfferActive(o)), [offers]);
  // Offers matching the Home category + search, before the Deals chip (All / Tickets / Food...) is applied.
  // The section is kept on screen as long as this has anything, so tapping an empty chip never makes it vanish.
  const offersBeforeChip = useMemo(() => activeOffers.filter(o => {
    if (selectedHomeCategory !== 'all') {
      const cat = (o.category || '').toLowerCase();
      const bCat = (o.businessCategory || '').toLowerCase();
      if (!cat.includes(selectedHomeCategory.toLowerCase()) && !bCat.includes(selectedHomeCategory.toLowerCase())) return false;
    }
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      (o.title || '').toLowerCase().includes(q) ||
      (o.businessName || '').toLowerCase().includes(q) ||
      (o.description || '').toLowerCase().includes(q) ||
      (o.category || '').toLowerCase().includes(q) ||
      (o.discount || '').toLowerCase().includes(q) ||
      (o.area || '').toLowerCase().includes(q) ||
      (o.venue || '').toLowerCase().includes(q) ||
      (o.location || '').toLowerCase().includes(q)
    );
  }), [activeOffers, selectedHomeCategory, searchQuery]);

  const filteredOffers = useMemo(() => {
    const base = selectedOfferCategory === 'all'
      ? offersBeforeChip
      : offersBeforeChip.filter(o => o.category === selectedOfferCategory);
    // Admin-chosen order for boosted promos (no label shown to users).
    return sortByPromotion(base, (o) => offerPromoKey(o.id), promoRanks, (o) => o.createdAt);
  }, [offersBeforeChip, selectedOfferCategory, promoRanks]);

  // Admin users filtering
  const filteredAdminUsers = useMemo(() => {
    const q = adminUserSearch.trim().toLowerCase();
    return (adminUsers || []).filter(u => {
      if (adminUserFilter === 'admins' && u.role !== 'admin') return false;
      if (adminUserFilter === 'merchants' && !u.isMerchant && u.role !== 'merchant') return false;
      if (adminUserFilter === 'suspended' && !u.isSuspended && !u.is_suspended) return false;
      return !q || [u.name, u.username, u.handle, u.email, u.id].some(v => String(v || '').toLowerCase().includes(q));
    });
  }, [adminUsers, adminUserSearch, adminUserFilter]);

  // Long lists paint a first batch now and the rest in low-priority steps (keeps tab switches smooth).
  const offersShown = useProgressiveCount(filteredOffers.length, 6, 6, 80, selectedOfferCategory + '|' + searchQuery);
  const moviesShown = useProgressiveCount(filteredCinemaMovies.length, 8, 8, 100);

  const hasActiveHomeFilters = selectedHomeSection !== 'all' || selectedHomeCategory !== 'all' || selectedHomeDate !== 'all' || selectedHomeArea !== 'all' || selectedHomeBudget !== 'all' || selectedGenre !== 'all' || near.active;

  return (
    <section className="px-4 py-4 space-y-6 relative">
      {/* Admin Quick Control Banner on Home Tab */}
      {isAdmin && (
        <div className="bg-gradient-to-r from-purple-500/10 via-amber-500/10 to-orange-500/10 dark:from-purple-950/30 dark:via-amber-950/20 dark:to-orange-950/20 border border-purple-200/80 dark:border-purple-800/60 rounded-3xl p-3 shadow-xs flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-2xl bg-gradient-to-tr from-purple-600 to-amber-500 text-white flex items-center justify-center font-black shadow-xs shrink-0">
              <Crown className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                  Admin Account Controls
                </span>
                <span className="text-[9px] bg-purple-600 text-white font-extrabold px-1.5 py-0.2 rounded uppercase">
                  Admin
                </span>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                Delete, suspend & moderate accounts with confirmation safety
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsAdminAccountModalOpen(true)}
            className="px-3 py-2 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Manage Accounts</span>
          </button>
        </div>
      )}

      {/* Search Bar & Clean Filters (Voice Search Removed) */}
      <div className="space-y-3">
        <div className="relative flex items-center gap-2">
          <div className="relative flex-1 flex items-center">
            <Search className="w-4 h-4 absolute left-3.5 text-slate-400 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Kenyan events, venues, movies, or DJs..."
              className="w-full pl-10 pr-9 py-3 bg-white dark:bg-[#1C1A1E] border border-slate-300 dark:border-slate-800 rounded-2xl text-xs focus:outline-none focus:ring-2 focus:ring-[#E0533C] shadow-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Clean Filter Icon Button relevant to Home Tab */}
          <button
            type="button"
            onClick={() => setIsHomeFilterModalOpen(true)}
            className={`p-3 rounded-2xl border transition-all flex items-center justify-center shrink-0 cursor-pointer shadow-xs ${
              hasActiveHomeFilters
                ? 'bg-[#E0533C] text-white border-[#E0533C] shadow-md'
                : 'bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-slate-300'
            }`}
            title="Filter Home Feed (Sections, Vibes, Area, Date, Budget)"
          >
            <SlidersHorizontal className="w-4 h-4" />
            {hasActiveHomeFilters && (
              <span className="w-2 h-2 rounded-full bg-white ml-1.5" />
            )}
          </button>

          {/* Refresh Feed Button (explicit refresh) */}
          <button
            type="button"
            onClick={async () => {
              setIsRefreshing(true);
              try {
                setHomeRpcRefreshTick((t) => t + 1);
                if (onRefreshFeed) {
                  await onRefreshFeed();
                } else {
                  await new Promise(r => setTimeout(r, 600));
                }
                showToast('Feed refreshed');
              } finally {
                setIsRefreshing(false);
              }
            }}
            className={`p-3 rounded-2xl border transition-all flex items-center justify-center shrink-0 cursor-pointer shadow-xs bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:text-[#E0533C] hover:border-slate-300 ${
              isRefreshing ? 'opacity-80' : ''
            }`}
            title="Refresh Feed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#E0533C]' : ''}`} />
          </button>
        </div>

        {/* Active Filter Indicators */}
        {hasActiveHomeFilters && (
          <div className="flex items-center gap-1.5 overflow-x-auto hide-scrollbar pt-0.5">
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider shrink-0">Active:</span>
            {selectedHomeSection !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-purple-600 text-white shrink-0">
                <span className="capitalize">{selectedHomeSection}</span>
                <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedHomeSection('all')} />
              </span>
            )}
            {selectedHomeCategory !== 'all' && (() => {
              const catAcc = getSpotCategoryAccent(selectedHomeCategory);
              const CatIcon = catAcc.Icon;
              return (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold shrink-0" style={accentPillStyle(catAcc, true)}>
                  <CatIcon className="w-3 h-3 shrink-0" />
                  <span>{catAcc.label}</span>
                  <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedHomeCategory('all')} />
                </span>
              );
            })()}
            {selectedHomeDate !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 shrink-0">
                <span>{selectedHomeDate}</span>
                <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedHomeDate('all')} />
              </span>
            )}
            {selectedHomeArea !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#2D6A4F] text-white shrink-0">
                <span>{selectedHomeArea}</span>
                <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedHomeArea('all')} />
              </span>
            )}
            {selectedHomeBudget !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-600 text-white shrink-0">
                <span>{selectedHomeBudget === 'Low' ? 'Low' : selectedHomeBudget === 'Mid' ? 'Mid' : selectedHomeBudget === 'High' ? 'High' : 'Free Entry'}</span>
                <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedHomeBudget('all')} />
              </span>
            )}
            {selectedGenre !== 'all' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-600 text-white shrink-0">
                <span>{selectedGenre.toUpperCase()}</span>
                <X className="w-3 h-3 cursor-pointer" onClick={() => setSelectedGenre('all')} />
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedHomeSection('all');
                setSelectedHomeCategory('all');
                setSelectedHomeDate('all');
                setSelectedHomeArea('all');
                setSelectedHomeBudget('all');
                setSelectedGenre('all');
                near.clear();
              }}
              className="text-[10px] text-[#E0533C] font-bold underline ml-1 cursor-pointer shrink-0"
            >
              Reset All
            </button>
          </div>
        )}

        {/* Comprehensive Home Tab Filter Modal */}
        {isHomeFilterModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => setIsHomeFilterModalOpen(false)}
          >
            <div
              className="bg-white dark:bg-[#1C1A1E] w-full max-w-md rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4 max-h-[88vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-red-50 dark:bg-red-950/60 text-[#E0533C] flex items-center justify-center">
                    <SlidersHorizontal className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                      Filter Nairobi Home Hub
                    </h3>
                    <p className="text-[10px] text-slate-400">Sections, vibes, areas, dates & budgets</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsHomeFilterModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* What to show on Home Feed (Sections) */}
              <div className="space-y-2">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <span>Show Sections:</span>
                </span>
                <div className="grid grid-cols-3 gap-1.5 text-xs">
                  {[
                    { id: 'all', label: 'All Feed' },
                    { id: 'events', label: 'Events' },
                    { id: 'spots', label: 'Hangouts' },
                    { id: 'cinemas', label: 'Movies' },
                    ...(activeOffers.length > 0 ? [{ id: 'offers', label: 'Offers' }] : []),
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedHomeSection(s.id as any)}
                      className={`p-2 rounded-xl font-bold transition text-center cursor-pointer text-[11px] ${
                        selectedHomeSection === s.id
                          ? 'bg-purple-600 text-white shadow-xs'
                          : 'bg-[#F8F8F6] dark:bg-[#121113] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Category & Vibe Filter */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <Flame className="w-3.5 h-3.5 text-[#E0533C]" />
                  <span>Category & Vibe:</span>
                </span>
                <div className="grid grid-cols-2 gap-1.5 text-xs max-h-56 overflow-y-auto pr-1">
                  {[{ id: 'all', label: 'All Vibes' }, ...SPOT_CATEGORIES].map((cat) => {
                    const isSel = selectedHomeCategory === cat.id;
                    const acc = cat.id === 'all' ? null : getSpotCategoryAccent(cat.id);
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedHomeCategory(cat.id)}
                        className={`p-1.5 rounded-xl font-bold transition text-left cursor-pointer text-[11px] border flex items-center gap-2 ${
                          acc ? '' : isSel ? 'bg-[#E0533C] text-white border-[#E0533C]' : 'bg-[#F8F8F6] dark:bg-[#121113] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                        }`}
                        style={acc ? accentPillStyle(acc, isSel) : undefined}
                      >
                        {cat.id === 'all' ? (
                          <span className={`w-5 h-5 rounded-md inline-flex items-center justify-center shrink-0 ${isSel ? 'bg-white/20 text-white' : 'bg-[#E0533C]/12 text-[#E0533C]'}`}>
                            <Compass className="w-3 h-3" />
                          </span>
                        ) : (
                          <SpotCategoryTile
                            category={cat.id}
                            size="xs"
                            className={isSel ? 'bg-white/90' : ''}
                          />
                        )}
                        <span className="truncate">{cat.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Exact Location Searchbox */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-[#2D6A4F]" />
                    <span>Exact Location / Area:</span>
                  </span>
                  {selectedHomeArea !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setSelectedHomeArea('all')}
                      className="text-[10px] font-bold text-[#E0533C] hover:underline cursor-pointer"
                    >
                      Reset to All
                    </button>
                  )}
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={selectedHomeArea === 'all' ? '' : selectedHomeArea}
                    onChange={(e) => setSelectedHomeArea(e.target.value.trim() ? e.target.value : 'all')}
                    placeholder="Search exact area (e.g. Westlands, Kilimani, Karen)..."
                    className="w-full pl-9 pr-8 py-2 bg-[#F8F8F6] dark:bg-[#121113] border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#E0533C]"
                  />
                  {selectedHomeArea !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setSelectedHomeArea('all')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Popular exact area quick picks */}
                <div className="flex flex-wrap gap-1 text-[11px]">
                  {['Westlands', 'Kilimani', 'Karen', 'CBD', 'Lavington', 'Ngong Road'].map((area) => (
                    <button
                      key={area}
                      type="button"
                      onClick={() => setSelectedHomeArea(selectedHomeArea === area ? 'all' : area)}
                      className={`px-2 py-0.5 rounded-lg font-bold transition cursor-pointer ${
                        selectedHomeArea.toLowerCase() === area.toLowerCase()
                          ? 'bg-[#E0533C] text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {area}
                    </button>
                  ))}
                </div>
              </div>

              {/* Date Filter */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-[#E0533C]" />
                  <span>When (Events & Shows):</span>
                </span>
                <div className="grid grid-cols-3 gap-1.5 text-xs">
                  {[
                    { id: 'all', label: 'All Dates' },
                    { id: 'today', label: 'Today' },
                    { id: 'tomorrow', label: 'Tomorrow' },
                    { id: 'weekend', label: 'This Weekend' },
                    { id: 'week', label: 'Next 7 Days' },
                  ].map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setSelectedHomeDate(d.id as any)}
                      className={`p-2 rounded-xl font-bold transition text-center cursor-pointer text-[11px] ${
                        selectedHomeDate === d.id
                          ? 'bg-[#E0533C] text-white shadow-xs'
                          : 'bg-[#F8F8F6] dark:bg-[#121113] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Budget Filter */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#2D6A4F]" />
                  <span>Budget / Price Range:</span>
                </span>
                <div className="grid grid-cols-4 gap-1.5 text-xs">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'free', label: 'Free' },
                    { id: 'Low', label: 'Low' },
                    { id: 'Mid', label: 'Mid' },
                    { id: 'High', label: 'High' },
                  ].map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedHomeBudget(p.id as any)}
                      className={`p-2 rounded-xl font-bold transition text-center cursor-pointer text-[11px] ${
                        selectedHomeBudget === p.id
                          ? 'bg-[#2D6A4F] text-white shadow-xs'
                          : 'bg-[#F8F8F6] dark:bg-[#121113] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHomeSection('all');
                    setSelectedHomeCategory('all');
                    setSelectedHomeDate('all');
                    setSelectedHomeArea('all');
                    setSelectedHomeBudget('all');
                    setSelectedGenre('all');
                    near.clear();
                  }}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 cursor-pointer"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setIsHomeFilterModalOpen(false)}
                  className="flex-1 py-2.5 bg-[#E0533C] text-white rounded-xl text-xs font-black shadow-md hover:bg-orange-700 transition cursor-pointer"
                >
                  Apply Filters
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Admin Accounts Quick Manager Modal */}
        {isAdminAccountModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => setIsAdminAccountModalOpen(false)}
          >
            <div
              className="bg-white dark:bg-[#1C1A1E] w-full max-w-lg rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4 max-h-[88vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-2xl bg-purple-100 dark:bg-purple-950/60 text-purple-600 flex items-center justify-center shadow-xs">
                    <Users className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                      Admin Account Management
                    </h3>
                    <p className="text-[10px] text-slate-400">
                      Moderate, suspend, or delete accounts with confirmation safeguards
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAdminAccountModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Search & Filter pills */}
              <div className="space-y-2 shrink-0">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 absolute left-3 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    value={adminUserSearch}
                    onChange={(e) => setAdminUserSearch(e.target.value)}
                    placeholder="Search accounts by name, handle, email, ID..."
                    className="w-full pl-9 pr-4 py-2.5 bg-slate-50 dark:bg-[#121113] border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-purple-500"
                  />
                </div>

                <div className="flex gap-1.5 overflow-x-auto hide-scrollbar pb-1 text-xs">
                  {[
                    { id: 'all', label: 'All Accounts' },
                    { id: 'merchants', label: 'Merchants' },
                    { id: 'suspended', label: 'Suspended' },
                    { id: 'admins', label: 'Admins' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setAdminUserFilter(tab.id as any)}
                      className={`px-3 py-1 rounded-full font-bold text-[11px] transition cursor-pointer ${
                        adminUserFilter === tab.id
                          ? 'bg-purple-600 text-white shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Account List */}
              <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 min-h-[220px]">
                {filteredAdminUsers.length === 0 ? (
                  <div className="py-12 text-center text-slate-400 text-xs font-semibold">
                    No accounts matching search criteria
                  </div>
                ) : (
                  filteredAdminUsers.map((u: any) => {
                    const isSuspended = u.isSuspended || u.is_suspended;
                    const isTargetOfficial = isOfficialAdmin(u.email);
                    return (
                      <div
                        key={u.id}
                        className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121113] flex items-center justify-between gap-3 shadow-2xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center font-bold text-xs text-slate-700 dark:text-slate-200 overflow-hidden shrink-0">
                            {u.avatar ? (
                              <img loading="lazy" decoding="async" src={u.avatar} alt={u.name} className="w-full h-full object-cover" />
                            ) : (
                              (u.name || 'U')[0].toUpperCase()
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-xs text-slate-900 dark:text-slate-100 truncate">
                                {u.name || 'Unnamed Account'}
                              </span>
                              {u.role === 'admin' && (
                                <span className="text-[9px] font-black px-1.5 py-0.2 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 uppercase">
                                  Admin
                                </span>
                              )}
                              {u.isMerchant && (
                                <span className="text-[9px] font-black px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 uppercase">
                                  Merchant
                                </span>
                              )}
                              {isSuspended && (
                                <span className="text-[9px] font-black px-1.5 py-0.2 rounded bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 uppercase">
                                  Suspended
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-slate-400 truncate">
                              {u.handle || u.username || u.email || u.id}
                            </p>
                          </div>
                        </div>

                        {/* Account Actions */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isTargetOfficial && (
                            <>
                              {isSuspended ? (
                                <button
                                  type="button"
                                  onClick={() => handleAdminTriggerAction('unsuspend_account', u)}
                                  className="px-2 py-1 bg-emerald-100 dark:bg-emerald-950/50 hover:bg-emerald-200 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold rounded-lg transition cursor-pointer"
                                >
                                  Reinstate
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleAdminTriggerAction('suspend_account', u)}
                                  className="px-2 py-1 bg-amber-100 dark:bg-amber-950/50 hover:bg-amber-200 text-amber-700 dark:text-amber-300 text-[11px] font-bold rounded-lg transition cursor-pointer"
                                >
                                  Suspend
                                </button>
                              )}

                              {u.isMerchant && (
                                <button
                                  type="button"
                                  onClick={() => handleAdminTriggerAction('revoke_business', u)}
                                  className="px-2 py-1 bg-orange-100 dark:bg-orange-950/50 hover:bg-orange-200 text-[#E0533C] text-[11px] font-bold rounded-lg transition cursor-pointer"
                                  title="Revoke Merchant Privileges"
                                >
                                  Revoke
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleAdminTriggerAction('delete_account', u)}
                                className="p-1.5 bg-red-100 dark:bg-red-950/50 hover:bg-red-200 text-red-600 dark:text-red-400 rounded-lg transition cursor-pointer"
                                title="Delete Account Permanently"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {/* Global Admin Confirmation Modal */}
        <AdminConfirmModal
          isOpen={confirmModalConfig.isOpen}
          actionType={confirmModalConfig.actionType}
          target={confirmModalConfig.target}
          onClose={() => setConfirmModalConfig(prev => ({ ...prev, isOpen: false }))}
          onConfirm={handleAdminConfirmAction}
        />
      </div>

      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_310px] xl:gap-6 xl:items-start">
      <div className="min-w-0 space-y-6">
      {/* Empty Search Result State for Home Tab */}
      {searchQuery.trim().length > 0 && filteredEvents.length === 0 && filteredCinemaMovies.length === 0 && offersBeforeChip.length === 0 && (!isHomeSpotSearchEnabled || (combinedHomeSpots.length === 0 && outsideSpots.length === 0 && !loadingOutside)) && (
        <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 rounded-3xl p-6 text-center space-y-3 shadow-xs">
          <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/60 text-[#E0533C] mx-auto flex items-center justify-center font-black">
            <Calendar className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h4 className="font-black text-sm text-slate-900 dark:text-slate-100">
              No events, movie showtimes or offers found for "{searchQuery}"
            </h4>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">
              Try a different search or category.
            </p>
          </div>
        </div>
      )}

      {/* ========================================================
          1. OFFERS & PROMOTIONS (hidden completely when none active)
          ======================================================== */}
      {(selectedHomeSection === 'all' || selectedHomeSection === 'offers') && offersBeforeChip.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-[#E0533C] to-amber-400 flex items-center justify-center text-white shadow-xs">
                <Flame className="w-3 h-3 fill-white" />
              </div>
              <h2 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100">
                Running Offers & Promotions
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenDedicatedViewAll('Running Offers & Promotions', 'offers')}
              className="text-[11px] font-bold text-[#E0533C] hover:underline cursor-pointer"
            >
              View All
            </button>
          </div>

          {/* Offer Category Filter System */}
          <div className="flex gap-1.5 overflow-x-auto hide-scrollbar pb-1">
            {[
              { id: 'all', label: 'All Deals' },
              { id: 'Food', label: 'Food' },
              { id: 'Drinks', label: 'Drinks' },
              { id: 'Apparel', label: 'Apparel' },
              { id: 'Tickets', label: 'Tickets' },
              { id: 'Special Deals', label: 'Special Deals' }
            ]
              .filter(tab => tab.id === 'all' || tab.id === selectedOfferCategory || offersBeforeChip.some(o => o.category === tab.id))
              .map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setSelectedOfferCategory(tab.id as any)}
                  className={`px-3 py-1 rounded-full text-[11px] shrink-0 font-bold transition cursor-pointer ${
                    selectedOfferCategory === tab.id
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-slate-300'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
          </div>

          {filteredOffers.length === 0 && (
            <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 rounded-3xl px-4 py-5 text-center space-y-2">
              <p className="text-xs font-black text-slate-900 dark:text-slate-100">
                No {selectedOfferCategory === 'all' ? '' : `${selectedOfferCategory} `}offers right now
              </p>
              <button
                type="button"
                onClick={() => setSelectedOfferCategory('all')}
                className="px-3 py-1 rounded-full bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
              >
                Show all deals
              </button>
            </div>
          )}

          {/* Offers Horizontal Showcase */}
          <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-2 md:gap-4 md:overflow-visible">
            {filteredOffers.slice(0, offersShown).map(offer => {
              const offerArea = offer.area || offer.location || offer.venue;
              const offerTimeRange = formatOfferTimeRange(offer);
              return (
                <div
                  key={offer.id}
                  onClick={() => setSheetOffer(offer)}
                  className="w-72 sm:w-80 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl overflow-hidden shrink-0 shadow-sm flex flex-col justify-between hover:border-rose-400/60 transition group cursor-pointer"
                >
                  {/* Poster Banner */}
                  <OfferPoster
                    posterUrl={offer.posterUrl}
                    category={offer.category}
                    title={offer.title}
                    className="h-36 w-full"
                  >
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 z-10 max-w-[78%] flex-wrap">
                      {offer.discount && (
                        <span className="bg-[#E0533C] text-white text-[10px] font-black px-2.5 py-1 rounded-full shadow-md uppercase tracking-wide">
                          {offer.discount}
                        </span>
                      )}
                      {offer.category && (
                        <span className="bg-black/60 text-white text-[9px] font-extrabold px-2 py-0.5 rounded-full border border-white/20">
                          {offer.category}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSave?.(offer, 'offer');
                      }}
                      className={`absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer z-10 shadow-sm ${
                        isSaved(offer.id, 'offer')
                          ? 'bg-[#E0533C] text-white'
                          : 'bg-black/60 text-white hover:bg-black/80'
                      }`}
                      title={isSaved(offer.id, 'offer') ? 'Remove bookmark' : 'Bookmark this offer'}
                    >
                      <Bookmark className={`w-3.5 h-3.5 ${isSaved(offer.id, 'offer') ? 'fill-white' : ''}`} />
                    </button>

                    <div className="absolute bottom-2.5 left-2.5 right-2.5 z-10">
                      <h3 className="text-sm font-black text-white line-clamp-1 drop-shadow-sm">{offer.title}</h3>
                    </div>
                  </OfferPoster>

                  {/* Offer Details & Actions */}
                  <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      {/* Merchant Attribution with Tailored Verification Badge */}
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          if (offer.businessId && onOpenBusinessProfile) onOpenBusinessProfile(offer.businessId);
                        }}
                        className="flex items-center justify-between gap-2 cursor-pointer group/biz"
                      >
                        <span className="text-xs font-black text-slate-900 dark:text-slate-100 group-hover/biz:text-[#E0533C] transition truncate">
                          {offer.businessName}
                        </span>
                        {offer.businessId && (
                          <BusinessBadge businessId={offer.businessId} category={offer.businessCategory} size="xs" />
                        )}
                      </div>

                      {offerArea && (
                        <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1 truncate">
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
                        <p className="text-[11px] text-[#475569] dark:text-slate-300 line-clamp-2 leading-relaxed font-medium">
                          {offer.description}
                        </p>
                      )}
                    </div>

                    {/* Visit Spot CTA Button */}
                    <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleVisitSpot(offer);
                        }}
                        className="flex-1 py-2 px-3 bg-[#E0533C] hover:bg-orange-700 text-white rounded-xl text-xs font-extrabold shadow-sm transition flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98]"
                        title={`Visit Spot: ${offer.businessName || offer.title}`}
                      >
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span>Visit Spot</span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                      </button>

                      {offer.businessId && onOpenBusinessProfile && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenBusinessProfile(offer.businessId);
                          }}
                          className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 transition shrink-0"
                          title="View Merchant Profile"
                        >
                          <Store className="w-4 h-4" />
                        </button>
                      )}

                      {isAdmin && offer.businessId && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAdminTriggerAction('revoke_business', {
                              id: offer.businessId,
                              name: offer.businessName,
                              businessName: offer.businessName,
                              isMerchant: true
                            });
                          }}
                          className="p-2 hover:bg-orange-50 dark:hover:bg-orange-950/40 text-amber-600 dark:text-amber-400 rounded-xl border border-amber-200 dark:border-amber-800 transition shrink-0 cursor-pointer"
                          title="Admin: Revoke Merchant Status"
                        >
                          <ShieldAlert className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Upcoming Events Section with Category Filter */}
      {(selectedHomeSection === 'all' || selectedHomeSection === 'events') && (selectedVibe === 'all' || selectedVibe === 'concerts' || selectedVibe === 'nightlife' || selectedVibe === 'art') && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Ticket className="w-4 h-4 text-[#E0533C]" />
              <span>Upcoming Events</span>
            </h2>
            <div className="flex items-center gap-2">
              {selectedEventCategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedEventCategory('all')}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  Show All Events
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenDedicatedViewAll('Upcoming Events', 'events')}
                className="text-[11px] font-bold text-[#E0533C] hover:underline cursor-pointer"
              >
                View More
              </button>
            </div>
          </div>

          {/* Scrollable Event Category Filter Pills (from event_categories ordered by sort) */}
          <div className="flex gap-1.5 overflow-x-auto hide-scrollbar pb-1 text-xs">
            {[{ id: 'all', label: 'All Events' }, ...dbEventCategories.map(c => ({ id: c.slug, label: c.label }))].map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedEventCategory(cat.id)}
                className={`px-3 py-1.5 rounded-full font-bold shrink-0 transition text-xs cursor-pointer ${
                  selectedEventCategory === cat.id
                    ? 'bg-[#E0533C] text-white shadow-xs'
                    : 'bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-slate-300'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Active Filter Indicators if any */}
          {(selectedEventCategory !== 'all' || selectedGenre !== 'all' || selectedEventPriceTier !== 'all' || selectedEventDateRange !== 'all') && (
            <div className="flex items-center gap-1.5 overflow-x-auto hide-scrollbar pb-1 text-[11px]">
              <span className="text-slate-400 font-bold uppercase text-[10px]">Active Filters:</span>
              {selectedEventCategory !== 'all' && (
                <span className="bg-[#E0533C]/10 text-[#E0533C] px-2.5 py-0.5 rounded-full font-bold">
                  {eventCategoryLabelMap.get(selectedEventCategory.toLowerCase()) || selectedEventCategory}
                </span>
              )}
              {selectedGenre !== 'all' && (
                <span className="bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 px-2.5 py-0.5 rounded-full font-bold">
                  {selectedGenre}
                </span>
              )}
              {selectedEventPriceTier !== 'all' && (
                <span className="bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 px-2.5 py-0.5 rounded-full font-bold">
                  {selectedEventPriceTier}
                </span>
              )}
              {selectedEventDateRange !== 'all' && (
                <span className="bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 px-2.5 py-0.5 rounded-full font-bold">
                  {selectedEventDateRange}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedEventCategory('all');
                  setSelectedGenre('all');
                  setSelectedEventPriceTier('all');
                  setSelectedEventDateRange('all');
                }}
                className="text-[10px] text-red-500 font-bold hover:underline cursor-pointer ml-1"
              >
                Clear all
              </button>
            </div>
          )}

          {filteredEvents.length > 0 ? (
            <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:overflow-visible">
              {sortedEvents.slice(0, 12).map((evt) => {
                const online = isOnlineEvent(evt);
                const eventCategoryChips = getEventCategoryLabels(evt, eventCategoryLabelMap);

                return (
                <div
                  key={evt.id}
                  onClick={() => onOpenEventDetails(evt)}
                  className="event-card flex flex-col justify-between w-64 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-3 shrink-0 shadow-sm cursor-pointer hover:border-[#E0533C] transition group"
                >
                  <div>
                    <div
                      className="h-44 bg-slate-200 dark:bg-slate-800 rounded-2xl mb-2.5 bg-cover bg-center relative overflow-hidden"
                      style={evt.img ? { backgroundImage: `url('${evt.img}')` } : undefined}
                    >
                      <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 flex-wrap max-w-[80%]">
                        <span className="bg-black/60 text-white text-[9px] font-black px-2.5 py-1 rounded-md">
                          {(evt.date || '').split(',')[0]}
                        </span>
                        {online && (
                          <span className="bg-sky-600/95 text-white text-[9px] font-black px-2 py-0.5 rounded-md flex items-center gap-1 shadow-xs">
                            <Globe className="w-2.5 h-2.5 shrink-0" />
                            <span>Online</span>
                          </span>
                        )}
                      </div>
                      <div className="absolute top-2.5 right-2.5 flex items-center gap-1 z-10 max-w-[70%] flex-wrap justify-end">
                        {eventCategoryChips.slice(0, 2).map((chip) => (
                          <span key={chip} className="text-[9px] font-black px-2 py-0.5 rounded-md shadow-xs bg-black/70 text-white backdrop-blur-xs">
                            {chip}
                          </span>
                        ))}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleSave?.(evt, 'event');
                          }}
                          className={`w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs ${
                            isSaved(evt.id, 'event')
                              ? 'bg-[#E0533C] text-white'
                              : 'bg-black/60 text-white hover:bg-black/80'
                          }`}
                          title={isSaved(evt.id, 'event') ? 'Remove bookmark' : 'Bookmark this event'}
                        >
                          <Bookmark className={`w-3.5 h-3.5 ${isSaved(evt.id, 'event') ? 'fill-white' : ''}`} />
                        </button>
                      </div>
                    </div>

                    <h3 className="font-extrabold text-sm line-clamp-1 text-slate-900 dark:text-slate-100 group-hover:text-[#E0533C] transition">
                      {evt.title}
                    </h3>
                    <p className="text-[11px] font-semibold text-[#E0533C] mt-0.5 flex items-center gap-1">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{evt.date} • {evt.time || 'Evening'}</span>
                    </p>
                    <p className="text-[10px] text-[#475569] dark:text-slate-300 mt-0.5 flex items-center gap-1">
                      {online ? <Globe className="w-3 h-3 shrink-0 text-sky-600 dark:text-sky-400" /> : <MapPin className="w-3 h-3 shrink-0" />}
                      <span className="truncate">{evt.location}</span>
                    </p>
                  </div>

                  <div className="mt-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  {!online && (
                  <div className="empty:hidden mb-2">
                    <WeatherChip
                      variant="quiet"
                      prefix="Forecast"
                      date={(evt as any).startAt || evt.date}
                      at={evt.time ? (evt as any).startAt : undefined}
                      lat={evt.lat}
                      lng={evt.lng}
                    />
                  </div>
                  )}
                  {(() => {
                    const priceLabel = getEventPriceLabel(evt);
                    const tierCount = evt.tiers?.length || 0;
                    const showPrice = priceLabel !== 'See event page';
                    return (
                      <>
                        {showPrice && (
                          <div className="mb-2 flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#E0533C]/10 text-[#E0533C] dark:text-[#EE8A47] text-[10px] font-black tabular-nums">
                              <Ticket className="w-3 h-3 shrink-0" />
                              <span>{priceLabel}</span>
                            </span>
                            {tierCount > 1 && (
                              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                {tierCount} tiers
                              </span>
                            )}
                          </div>
                        )}
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-[#475569] dark:text-slate-300">
                            {evt.goingCount > 0 ? `${evt.goingCount} going` : (getSourceLabel(evt.source) ? `via ${getSourceLabel(evt.source)}` : '')}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenEventDetails(evt);
                            }}
                            className="px-3 py-1.5 bg-[#E0533C] text-white rounded-xl text-xs font-bold shadow-xs hover:bg-orange-700 transition"
                          >
                            {online ? 'Join / Access' : 'View Event'}
                          </button>
                        </div>
                      </>
                    );
                  })()}
                  </div>
                </div>
              );
            })}
              {sortedEvents.length > 12 && (
                <button
                  type="button"
                  onClick={() => onOpenDedicatedViewAll('Upcoming Events', 'events')}
                  className="flex flex-col items-center justify-center gap-2 w-40 md:w-full min-h-[180px] shrink-0 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 bg-[#F8F8F6] dark:bg-[#1C1A1E] text-[#E0533C] font-black text-xs cursor-pointer hover:border-[#E0533C] transition"
                >
                  <span className="text-2xl leading-none">→</span>
                  <span>View {sortedEvents.length - 12} more</span>
                  <span className="text-[10px] text-slate-400 font-bold">search & filter all</span>
                </button>
              )}
            </div>
          ) : (
            /* Sleek Empty State Card for Day View */
            <div className="bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-dashed border-slate-300 dark:border-slate-800 rounded-3xl p-6 text-center space-y-3 shadow-2xs">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 dark:bg-orange-950/60 text-[#E0533C] mx-auto flex items-center justify-center">
                <Calendar className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="font-extrabold text-xs text-slate-900 dark:text-slate-100">
                  No events scheduled for this day
                </h4>
                <p className="text-[11px] text-slate-500 max-w-xs mx-auto leading-relaxed">
                  Check back soon or explore trending events!
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEventCategory('all')}
                className="px-4 py-2 bg-[#E0533C] hover:bg-orange-700 text-white font-black rounded-xl text-xs shadow-md transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Explore Trending Events</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* IN CINEMAS (normalized deduplication + genres chips) */}
      {(selectedHomeSection === 'all' || selectedHomeSection === 'cinemas') && (selectedVibe === 'all' || selectedVibe === 'cinemas') && filteredCinemaMovies.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Film className="w-4 h-4 text-[#2D6A4F]" />
              <h2 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100">
                In Cinemas
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenDedicatedViewAll('In Cinemas', 'cinemas')}
              className="text-[11px] font-bold text-[#E0533C] hover:underline cursor-pointer whitespace-nowrap"
            >
              All Movies
            </button>
          </div>

          {/* Mall Location Pills */}
          <div className="flex gap-2 overflow-x-auto hide-scrollbar pb-1">
            {[{ id: 'all', label: 'All Cinemas' }, ...Array.from(cinemaMovies.reduce<Map<string, number>>((acc, m) => { const k = m.location || m.locationName; if (k) acc.set(k, (acc.get(k) || 0) + 1); return acc; }, new Map<string, number>()).entries()).sort((x: [string, number], y: [string, number]) => y[1] - x[1]).map(([k]: [string, number]) => ({ id: k, label: k }))].map((loc) => (
              <button
                key={loc.id}
                onClick={() => setSelectedCinemaLoc(loc.id)}
                className={`px-3 py-1.5 rounded-full text-xs shrink-0 transition ${
                  selectedCinemaLoc === loc.id
                    ? 'bg-[#2D6A4F] text-white font-black shadow-xs'
                    : 'bg-white dark:bg-[#1C1A1E] text-slate-800 dark:text-slate-300 font-semibold border border-slate-200 dark:border-slate-800'
                }`}
              >
                {loc.label}
              </button>
            ))}
          </div>

          {/* Movies Carousel with Official Posters & Genres */}
          <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-3 lg:grid-cols-4 md:gap-3.5 md:overflow-visible">
            {filteredCinemaMovies.slice(0, moviesShown).map((movie) => {
              const movieGenres = Array.isArray(movie.genres) && movie.genres.length > 0
                ? movie.genres
                : (movie.genre ? movie.genre.split(/[,/·|]+/).map(s => s.trim()).filter(Boolean) : []);
              return (
              <div
                key={movie.id}
                onClick={() => setSheetMovie(movie)}
                className="cinema-card flex flex-col justify-between w-52 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-2.5 shrink-0 shadow-sm cursor-pointer hover:border-[#2D6A4F] transition group"
              >
                <div>
                  <div
                    className="h-60 bg-slate-200 dark:bg-slate-800 rounded-2xl mb-2.5 bg-cover bg-center relative overflow-hidden shadow-xs"
                    style={{ backgroundImage: [movie.img, localPosterFor(movie.title)].filter(Boolean).map(u => `url('${u}')`).join(', ') || undefined }}
                  >
                    <span className="absolute top-2 right-2 bg-[#2D6A4F] text-white text-[9px] font-black px-2 py-0.5 rounded-md shadow-xs">
                      {movie.format}
                    </span>
                    {movieGenres.length > 0 && (
                      <div className="absolute bottom-2 left-2 right-2 flex flex-wrap gap-1">
                        {movieGenres.slice(0, 3).map((gLabel) => (
                          <span key={gLabel} className="bg-black/75 text-white text-[9px] font-bold px-2 py-0.5 rounded-md">
                            {gLabel}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <h3 className="font-extrabold text-xs line-clamp-1 text-slate-900 dark:text-slate-100 group-hover:text-[#2D6A4F] transition">
                    {cleanMovieTitle(movie.title)}
                  </h3>
                  {movie.locationName && (
                    <p className="text-[11px] font-semibold text-[#E0533C] mt-0.5 flex items-center gap-1">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span className="truncate">{movie.locationName}</span>
                    </p>
                  )}
                  {(movie.times || (movie.status === 'coming_soon' && movie.date)) && (
                    <p className="text-[10px] text-[#475569] dark:text-slate-300 mt-0.5 flex items-center gap-1">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {movie.times || `Opens ${formatCinemaShortDate(movie.date)}`}
                      </span>
                    </p>
                  )}
                </div>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setSheetMovie(movie);
                  }}
                  className="mt-3 w-full py-2 bg-[#2D6A4F] hover:bg-emerald-800 text-white rounded-xl text-[11px] font-black transition shadow-xs flex items-center justify-center gap-1.5"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>Showtimes</span>
                </button>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ========================================================
          4. TRENDING ON RADAA (get_trending_spots() — yesterday's views, up to 10)
          ======================================================== */}
      {(selectedHomeSection === 'all' || selectedHomeSection === 'spots') &&
        effectiveTrendingSpots.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-end justify-between gap-2">
            <h2 className="text-sm font-black tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2 flex-wrap">
              <span>Trending on</span>
              <span className="inline-flex items-center dark:bg-white/95 dark:px-1.5 dark:py-0.5 dark:rounded-lg">
                <img
                  src={BRAND_LOGO_TRANSPARENT}
                  alt="RADAA"
                  className="h-5 w-auto object-contain"
                  draggable={false}
                />
              </span>
            </h2>
          </div>

          <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:overflow-visible">
            {effectiveTrendingSpots.map((tSpot: TrendingSpotItem) => {
              const spotItem = resolveRpcSpotToItem({
                spot_id: tSpot.spot_id,
                name: tSpot.name,
                category: tSpot.category,
                extra_categories: tSpot.extra_categories,
                neighborhood: tSpot.neighborhood,
                address: tSpot.address,
                thumbnail: tSpot.thumbnail,
                rating: tSpot.rating,
                reviews_count: tSpot.reviews_count,
              });
              const saved = isSaved(spotItem.id, 'spot');
              const primaryCat = getSpotCategoryIds(spotItem)[0] || tSpot.category;
              const spotAccent = getSpotCategoryAccent(primaryCat);
              const showRating = tSpot.rating != null && tSpot.rating > 0 && tSpot.reviews_count > 0;
              return (
                <div
                  key={tSpot.spot_id}
                  onClick={() => onOpenSpotDetails && onOpenSpotDetails(spotItem)}
                  style={accentVars(spotAccent)}
                  className="w-64 sm:w-72 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-3 shrink-0 shadow-sm flex flex-col justify-between cursor-pointer hover:border-[#FD5701]/60 transition group"
                >
                  <div>
                    <div className="h-44 rounded-2xl relative overflow-hidden mb-3 bg-slate-100 dark:bg-slate-800">
                      {tSpot.thumbnail ? (
                        <div
                          className="w-full h-full bg-cover bg-center group-hover:scale-105 transition-all duration-300"
                          style={{ backgroundImage: `url('${tSpot.thumbnail}')` }}
                        />
                      ) : (
                        <SpotCategoryPlaceholder category={primaryCat} compact className="w-full h-full" />
                      )}
                      <span
                        className={`absolute top-2.5 left-2.5 px-2.5 py-1 rounded-xl text-xs font-black shadow-md z-10 tabular-nums ${
                          tSpot.rank <= 3
                            ? 'bg-[#FD5701] text-white'
                            : 'bg-black/75 backdrop-blur-md text-white'
                        }`}
                      >
                        #{tSpot.rank}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSave?.(spotItem, 'spot');
                        }}
                        className={`absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs z-10 ${
                          saved ? 'bg-[#E0533C] text-white' : 'bg-black/60 text-white hover:bg-black/80'
                        }`}
                        title={saved ? 'Remove from saved' : 'Save spot'}
                      >
                        <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-white' : ''}`} />
                      </button>
                      {showRating && (
                        <span className="absolute bottom-2.5 left-2.5 bg-white/95 dark:bg-black/85 text-slate-900 dark:text-white text-[10px] font-black px-2 py-0.5 rounded-lg flex items-center gap-1 shadow-xs">
                          <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                          <span>{Number(tSpot.rating).toFixed(1)}</span>
                        </span>
                      )}
                    </div>

                    <div className="space-y-1">
                      <h4 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate group-hover:text-[#FD5701] transition">
                        {tSpot.name}
                      </h4>
                      <p className="text-[11px] text-[#475569] dark:text-slate-300 flex items-center gap-1 truncate">
                        <MapPin className="w-3 h-3 text-[#FD5701] shrink-0" />
                        <span className="truncate">{tSpot.neighborhood || tSpot.address || 'Nairobi'}</span>
                      </p>
                      {(spotItem.category || tSpot.category) && (
                        <SpotCategoryBadges
                          category={spotItem.category || tSpot.category}
                          extraCategories={spotItem.extra_categories ?? tSpot.extra_categories}
                          size="xs"
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ========================================================
          5. YOUR NEXT MOVE (get_your_next_move() — 5 daily Nairobi collections)
          ======================================================== */}
      {(selectedHomeSection === 'all' || selectedHomeSection === 'spots') && (
        <div id="your-next-move" className="space-y-5 scroll-mt-20">
          {ynmLoading && !ynmData ? (
            <div className="space-y-3">
              <div className="h-4 w-40 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="flex gap-3 overflow-hidden">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="w-64 h-56 rounded-3xl bg-slate-100 dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 shrink-0 animate-pulse" />
                ))}
              </div>
            </div>
          ) : ynmData && ynmData.collections.length > 0 ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-[#FD5701]" />
                    <span>Your Next Move</span>
                  </h2>
                </div>
              </div>

              {ynmData.collections.slice(0, 5).map((col: YnmCollection) => (
                <div key={col.id || `ynm-pos-${col.position}`} className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 truncate">
                        {col.title}
                      </h3>
                      {col.description && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5 leading-snug">
                          {col.description}
                        </p>
                      )}
                    </div>
                    {col.spots.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setActiveYnmCollection(col)}
                        className="text-[11px] font-bold text-[#E0533C] hover:underline cursor-pointer shrink-0 pt-0.5"
                      >
                        View All
                      </button>
                    )}
                  </div>

                  {col.spots.length > 0 && (
                    <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:overflow-visible">
                      {col.spots.map((sp: YnmSpotSummary) => {
                        const spotItem = resolveRpcSpotToItem({
                          id: sp.id,
                          name: sp.name,
                          category: sp.category,
                          extra_categories: sp.extra_categories,
                          neighborhood: sp.neighborhood,
                          address: sp.address,
                          thumbnail: sp.thumbnail,
                          rating: sp.rating,
                          reviews_count: sp.reviews_count,
                        });
                        const saved = isSaved(spotItem.id, 'spot');
                        const primaryCat = getSpotCategoryIds(spotItem)[0] || sp.category;
                        const spotAccent = getSpotCategoryAccent(primaryCat);
                        const showRating = sp.rating != null && sp.rating > 0 && sp.reviews_count > 0;
                        return (
                          <div
                            key={`${col.position}-${sp.id}`}
                            onClick={() => onOpenSpotDetails && onOpenSpotDetails(spotItem)}
                            style={accentVars(spotAccent)}
                            className="w-64 sm:w-72 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-3 shrink-0 shadow-sm flex flex-col justify-between cursor-pointer hover:border-[#E0533C]/60 transition group"
                          >
                            <div>
                              <div className="h-40 rounded-2xl relative overflow-hidden mb-2.5 bg-slate-100 dark:bg-slate-800">
                                {sp.thumbnail ? (
                                  <div
                                    className="w-full h-full bg-cover bg-center group-hover:scale-105 transition-all duration-300"
                                    style={{ backgroundImage: `url('${sp.thumbnail}')` }}
                                  />
                                ) : (
                                  <SpotCategoryPlaceholder category={primaryCat} compact className="w-full h-full" />
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleSave?.(spotItem, 'spot');
                                  }}
                                  className={`absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs z-10 ${
                                    saved ? 'bg-[#E0533C] text-white' : 'bg-black/60 text-white hover:bg-black/80'
                                  }`}
                                  title={saved ? 'Remove from saved' : 'Save spot'}
                                >
                                  <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-white' : ''}`} />
                                </button>
                                {showRating && (
                                  <span className="absolute bottom-2.5 left-2.5 bg-white/95 dark:bg-black/85 text-slate-900 dark:text-white text-[10px] font-black px-2 py-0.5 rounded-lg flex items-center gap-1 shadow-xs">
                                    <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                                    <span>{Number(sp.rating).toFixed(1)}</span>
                                  </span>
                                )}
                              </div>

                              <div className="space-y-1">
                                <h4 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate group-hover:text-[#E0533C] transition">
                                  {sp.name}
                                </h4>
                                <p className="text-[11px] text-[#475569] dark:text-slate-300 flex items-center gap-1 truncate">
                                  <MapPin className="w-3 h-3 text-[#E0533C] shrink-0" />
                                  <span className="truncate">{sp.neighborhood || sp.address || 'Nairobi'}</span>
                                </p>
                                {(spotItem.category || sp.category) && (
                                  <SpotCategoryBadges
                                    category={spotItem.category || sp.category}
                                    extraCategories={spotItem.extra_categories ?? sp.extra_categories}
                                    size="xs"
                                  />
                                )}
                              </div>
                            </div>

                            <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                              <span className="text-[11px] font-bold text-[#E0533C] flex items-center gap-1">
                                <span>{t.explore}</span>
                                <ArrowRight className="w-3 h-3" />
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </>
          ) : null}
        </div>
      )}

      {/* Search / Filter Spot Matches (only shown when user actively searches or applies spot filters) */}
      {(isHomeSpotSearchEnabled || selectedHomeCategory !== 'all' || selectedHomeArea !== 'all' || selectedHomeBudget !== 'all' || near.active) &&
        (selectedHomeSection === 'all' || selectedHomeSection === 'spots') && (
        <div className="space-y-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/70">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-black tracking-wider uppercase text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-[#E0533C]" />
              <span>Matching Spots ({combinedHomeSpots.length})</span>
            </h2>
            <NearYouControl />
          </div>

          {combinedHomeSpots.length > 0 && (
            <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:overflow-visible">
              {combinedHomeSpots.slice(0, HOME_MAX_PER_CATEGORY).map((spot) => {
                const saved = isSaved(spot.id, 'spot');
                const catKey = getSpotCategoryIds(spot)[0] || spot.category;
                const acc = getSpotCategoryAccent(catKey);
                return (
                  <div
                    key={spot.id}
                    onClick={() => onOpenSpotDetails && onOpenSpotDetails(spot)}
                    style={accentVars({ color: acc.color })}
                    className="w-72 md:w-full bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-3 shrink-0 shadow-sm flex flex-col justify-between cursor-pointer transition group"
                  >
                    <div>
                      <div className="h-40 rounded-2xl relative overflow-hidden mb-2.5 bg-slate-100 dark:bg-slate-800">
                        {spot.img ? (
                          <div
                            className="w-full h-full bg-cover bg-center group-hover:scale-105 transition-all duration-300"
                            style={{ backgroundImage: `url('${spot.img}')` }}
                          />
                        ) : (
                          <SpotCategoryPlaceholder category={catKey} compact className="w-full h-full" />
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleSave?.(spot, 'spot');
                          }}
                          className={`absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition cursor-pointer shadow-xs z-10 ${
                            saved ? 'bg-[#E0533C] text-white' : 'bg-black/60 text-white hover:bg-black/80'
                          }`}
                          title={saved ? 'Remove from saved' : 'Save spot'}
                        >
                          <Bookmark className={`w-3.5 h-3.5 ${saved ? 'fill-white' : ''}`} />
                        </button>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate group-hover:text-[#E0533C] transition">
                            {spot.title}
                          </h4>
                          {Number(spot.rating) > 0 && (
                            <div className="flex items-center gap-1 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200 font-black px-2 py-0.5 rounded-lg text-[10px] shrink-0">
                              <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                              <span>{spot.rating}</span>
                            </div>
                          )}
                        </div>
                        <SpotCategoryBadges category={spot.category} extraCategories={spot.extra_categories} size="xs" />
                        <p className="text-[11px] text-[#475569] dark:text-slate-300 flex items-center gap-1 truncate">
                          <MapPin className="w-3 h-3 text-[#E0533C] shrink-0" />
                          <span className="truncate">{spot.neighborhood || spot.address}</span>
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {isHomeSpotSearchEnabled && combinedHomeSpots.length < 5 && (
            <OutsidePlacesSection
              places={outsideSpots}
              loading={loadingOutside}
              savedItems={savedItems}
              onToggleSave={onToggleSave}
              onOpenSpot={(spot) => onOpenSpotDetails?.(spot)}
              layout="carousel"
              ctaLabel="Explore"
            />
          )}
        </div>
      )}

      </div>

      {/* Desktop Right Contextual Rail */}
      <aside className="hidden xl:block xl:sticky xl:top-24 space-y-4">
        {/* Quick Jump Sections */}
        <div className="bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-900 dark:text-slate-100">
              Quick Jump
            </h3>
            <span className="text-[10px] font-bold text-[#E0533C]">
              {savedItems.length} saved
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            {[
              { id: 'all', label: 'All Feed' },
              { id: 'events', label: 'Events' },
              { id: 'spots', label: 'Hangouts' },
              { id: 'cinemas', label: 'Cinemas' },
              ...(activeOffers.length > 0 ? [{ id: 'offers', label: 'Offers' }] : []),
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedHomeSection(s.id as any)}
                className={`px-2.5 py-2 rounded-xl font-bold text-left transition cursor-pointer ${
                  selectedHomeSection === s.id
                    ? 'bg-[#E0533C] text-white shadow-xs'
                    : 'bg-[#F8F8F6] dark:bg-[#141316] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setIsHomeFilterModalOpen(true)}
            className="w-full py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-[#E0533C] transition flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#E0533C]" />
            <span>Filter by Area, Date & Budget</span>
          </button>
        </div>

        {/* Community Outings Tonight Snapshot */}
        {outings.length > 0 && (
          <div className="bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-3xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#E0533C]" />
                <span>Group Outings</span>
              </h3>
              {onGoToOutings && (
                <button
                  type="button"
                  onClick={onGoToOutings}
                  className="text-[11px] font-bold text-[#E0533C] hover:underline cursor-pointer"
                >
                  Open Outings
                </button>
              )}
            </div>
            <div className="space-y-2">
              {outings.slice(0, 3).map((plan) => (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => onGoToOutings?.()}
                  className="w-full text-left p-2.5 rounded-2xl bg-[#F8F8F6] dark:bg-[#141316] hover:bg-orange-50/60 dark:hover:bg-slate-800/70 border border-slate-200/70 dark:border-slate-800 transition cursor-pointer space-y-0.5"
                >
                  <p className="text-xs font-extrabold text-slate-900 dark:text-slate-100 truncate">
                    {plan.spotTitle || 'Group Outing'}
                  </p>
                  <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                    {[plan.date, plan.time, plan.hostName].filter(Boolean).join(' • ')}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Suggest Spot Card */}
        {onOpenSuggestSpot && (
          <div className="bg-gradient-to-br from-[#E0533C]/10 via-white to-white dark:from-[#E0533C]/15 dark:via-[#1C1A1E] dark:to-[#1C1A1E] border border-[#E0533C]/20 rounded-3xl p-4 space-y-2.5">
            <p className="text-xs font-black text-slate-900 dark:text-slate-100">Know a great hidden gem?</p>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              Suggest a spot in Nairobi and help the community discover new places.
            </p>
            <button
              type="button"
              onClick={onOpenSuggestSpot}
              className="w-full py-2 rounded-xl bg-[#E0533C] hover:bg-orange-700 text-white text-xs font-black transition cursor-pointer"
            >
              Suggest a Spot
            </button>
          </div>
        )}
      </aside>
      </div>

      {/* YOUR NEXT MOVE — COLLECTION "VIEW ALL" EXPLORER (matches View All for Spots) */}
      {activeYnmCollection && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex flex-col p-4 sm:p-6 overflow-y-auto animate-in fade-in duration-200"
        >
          <div className="max-w-6xl mx-auto w-full flex-1 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 min-w-0">
                <Compass className="w-5 h-5 text-[#E0533C] shrink-0" />
                <h3 className="font-black text-sm uppercase tracking-wider truncate">
                  {activeYnmCollection.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveYnmCollection(null)}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl cursor-pointer shrink-0"
                aria-label="Close collection"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-3 flex-1 text-xs">
              <SpotsExplorer
                key={activeYnmCollection.id || `ynm-${activeYnmCollection.position}`}
                categoryKey="all"
                categoryTitle={activeYnmCollection.title}
                collectionDescription={activeYnmCollection.description}
                preserveOrder
                spots={activeYnmCollection.spots.map((sp: YnmSpotSummary) =>
                  resolveRpcSpotToItem({
                    id: sp.id,
                    name: sp.name,
                    category: sp.category,
                    neighborhood: sp.neighborhood,
                    address: sp.address,
                    thumbnail: sp.thumbnail,
                    rating: sp.rating,
                    reviews_count: sp.reviews_count,
                  })
                )}
                savedItems={savedItems}
                onToggleSave={onToggleSave ? (item, kind) => onToggleSave(item, kind) : undefined}
                onOpenSpot={(spot) => {
                  setActiveYnmCollection(null);
                  onOpenSpotDetails?.(spot);
                }}
                userCoords={near.origin || feedOrigin}
                isAdmin={isAdmin}
              />
            </div>
          </div>
        </div>
      )}

      {sheetMovie && (
        <CinemaMovieSheet
          movie={sheetMovie}
          allMovies={cinemaMovies}
          onBookMovie={onBookCinema}
          onClose={() => setSheetMovie(null)}
        />
      )}

      {sheetOffer && (() => {
        const sheetArea = sheetOffer.area || sheetOffer.venue || sheetOffer.location;
        const sheetTime = formatOfferTimeRange(sheetOffer);
        const sheetLink = safeExternalUrl(sheetOffer.bookingUrl || sheetOffer.actionUrl);
        const matchedSpot = findSpotForOffer(sheetOffer, displaySpots);

        return (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
            onClick={() => setSheetOffer(null)}
          >
            <div
              className="w-full sm:max-w-md bg-white dark:bg-[#1C1A1E] rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 max-h-[88vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <OfferPoster
                posterUrl={sheetOffer.posterUrl}
                category={sheetOffer.category}
                title={sheetOffer.title}
                className="h-48 w-full shrink-0"
              >
                <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
                  <button
                    type="button"
                    onClick={() => {
                      shareContent({
                        kind: 'offer',
                        title: sheetOffer.title,
                        subtitle: sheetOffer.description,
                        text: `${sheetOffer.discount ? `${sheetOffer.discount} at ` : ''}${sheetOffer.businessName} — ${sheetOffer.title}`,
                        imageUrl: sheetOffer.posterUrl,
                        location: sheetArea,
                        date: sheetTime || sheetOffer.validUntil,
                        price: sheetOffer.discount,
                        hostName: sheetOffer.businessName,
                        category: sheetOffer.category,
                        url: window.location.href,
                        onSuccess: showToast,
                      });
                    }}
                    className="w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 transition cursor-pointer"
                    aria-label="Share offer"
                    title="Share offer"
                  >
                    <Share2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheetOffer(null)}
                    className="w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 transition cursor-pointer"
                    aria-label="Close offer details"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="absolute top-3 left-3 flex items-center gap-1.5 z-10">
                  {sheetOffer.discount && (
                    <span className="bg-[#E0533C] text-white text-[10px] font-black px-2.5 py-1 rounded-full uppercase tracking-wide">
                      {sheetOffer.discount}
                    </span>
                  )}
                  {sheetOffer.category && (
                    <span className="bg-black/60 text-white text-[10px] font-bold px-2.5 py-1 rounded-full border border-white/20">
                      {sheetOffer.category}
                    </span>
                  )}
                </div>
                <div className="absolute bottom-3 left-4 right-4 z-10">
                  <p className="text-[11px] font-bold text-amber-300">{sheetOffer.businessName}</p>
                  <h3 className="text-base font-black text-white leading-snug">{sheetOffer.title}</h3>
                </div>
              </OfferPoster>

              <div className="p-4 space-y-3 overflow-y-auto text-xs">
                {sheetOffer.description && (
                  <p className="text-slate-700 dark:text-slate-200 leading-relaxed font-medium">
                    {sheetOffer.description}
                  </p>
                )}

                <div className="space-y-2 bg-[#F8F8F6] dark:bg-[#141316] rounded-2xl p-3 border border-slate-200/70 dark:border-slate-800">
                  {sheetArea && (
                    <div className="flex items-start gap-2 text-slate-700 dark:text-slate-200">
                      <MapPin className="w-3.5 h-3.5 text-[#E0533C] mt-0.5 shrink-0" />
                      <span className="font-semibold">{sheetArea}</span>
                    </div>
                  )}
                  {sheetTime && (
                    <div className="flex items-start gap-2 text-slate-600 dark:text-slate-300">
                      <Clock className="w-3.5 h-3.5 text-[#E0533C] mt-0.5 shrink-0" />
                      <span>{sheetTime}</span>
                    </div>
                  )}
                  {sheetOffer.audience && (
                    <div className="flex items-start gap-2 text-slate-600 dark:text-slate-300">
                      <Users className="w-3.5 h-3.5 text-[#E0533C] mt-0.5 shrink-0" />
                      <span>For {sheetOffer.audience}</span>
                    </div>
                  )}
                  {sheetOffer.terms && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                      {sheetOffer.terms}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {matchedSpot && onOpenSpotDetails && (
                    <button
                      type="button"
                      onClick={() => {
                        setSheetOffer(null);
                        onOpenSpotDetails(matchedSpot);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#E0533C] text-white font-bold hover:bg-orange-700 transition cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>Visit Spot</span>
                    </button>
                  )}
                  {sheetOffer.contactPhone && (
                    <a
                      href={`tel:${sheetOffer.contactPhone.replace(/\s+/g, '')}`}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>{sheetOffer.contactPhone}</span>
                    </a>
                  )}
                  {sheetLink && (
                    <a
                      href={sheetLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#E0533C] text-white font-bold hover:bg-orange-700 transition"
                    >
                      <span>Visit Website</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const q = encodeURIComponent(`${sheetOffer.businessName || ''} ${sheetArea || 'Nairobi'}`);
                      window.open(`https://www.google.com/maps/search/?api=1&query=${q}`, '_blank', 'noopener,noreferrer');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold hover:border-[#E0533C] transition cursor-pointer"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#E0533C]" />
                    <span>Open in Maps</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
};
