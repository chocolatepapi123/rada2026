/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { recordSpotView } from './lib/interests';
import { recordSpotViewRpc } from './lib/trendingRpc.ts';
import { isRadaaSpotId, extractSpotUuid } from './lib/spotHangouts.ts';
import { AlertTriangle as WarnIcon, X as CloseIcon, Ban as BanIcon, WifiOff as WifiOffIcon } from 'lucide-react';
import {
  rememberSession,
  forgetAccount,
  updateAccountLook,
  activateNextSavedAccount,
  syncSavedAccountFromProfile,
  isAccountTransitionInFlight,
  runAccountTransition,
  subscribeAccountTransition,
} from './lib/accounts';
import { track } from './lib/tracking';
import { logPlatformEvent } from './lib/platformAnalytics';
import React, { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense, memo } from 'react';
import { DEFAULT_APP_COLOR, applyAppColor } from './lib/appTheme';
import { useTabSwipe } from './lib/useTabSwipe';
import { useIntents } from './lib/userIntent';
import {
  supabase,
  isSupabaseConfigured,
  consumeOAuthUrlError,
  hasOAuthCallbackInUrl,
  clearPendingGoogleConsent,
  acceptCurrentLegalConsent,
  resolveSessionLegalConsent,
  type LegalConsentCheckResult,
  type SignUpConsent,
} from './lib/supabase';
import * as cloud from './lib/cloudSync';
import { fetchExternalEvents } from './lib/externalEvents';
import { isStagingEnv, StagingSafetyError } from './lib/appEnv';
import { loadStagingStore, setStagingAuthTokenProvider, stageDeleteRecord, stageUpsertRecord, STAGING_CONTENT_UPDATED_EVENT } from './lib/stagingStore';
import { BusinessesProvider } from './components/BusinessBadge.tsx';
import { Header } from './components/Header.tsx';
import { Navigation } from './components/Navigation.tsx';
import { HomeTab } from './components/HomeTab.tsx';
import { SplashScreen, SplashFace } from './components/SplashScreen.tsx';
import { ToastProvider, showToast as triggerToast, type ToastOptions } from './components/Toast.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { LEGAL_VERSION } from './components/LegalModal.tsx';
import { Overlays } from './components/Overlays.tsx';
import { SaveToCollectionModal, type SaveTargetInfo } from './components/SaveToCollectionModal.tsx';
import { SavedPlacesModal } from './components/SavedPlacesModal.tsx';
import { SuggestSpotModal } from './components/SuggestSpotModal.tsx';
import { CreateEventModal } from './components/CreateEventModal.tsx';
import { ShareCardModal } from './components/ShareCardModal.tsx';
import { PWAInstallPrompt } from './components/PWAInstallPrompt.tsx';
import { usePWAInstall, hasDismissedInstallThisSession, dismissInstallForSession, useOnlineStatus } from './lib/pwaInstall.ts';
import { showPwaNotification, syncAppBadgeCount } from './lib/pwaNotifications.ts';
import { useUnreadChatCount } from './lib/unreadChats.ts';
import {
  cleanStatuses,
  addStatusReplacingOwn,
  mergeRemoteStatuses,
  removeModeratedStatusContent,
  findOwnStatus,
  isOwnStatus
} from './utils/statusLifecycle';
import { REVIEW_DELETED_EVENT, removeReviewFromSpot } from './lib/reviewUtils';
import {
  applyRevokedAttendeeToOuting,
  buildUpdateOutingPayload,
  mapUpdatedOutingResponse,
  type UpdateOutingDraft,
} from './lib/outingManagement';
import {
  applyOptimisticAttendeeStatus,
  applyOptimisticJoinRequest,
  cloneOutingSnapshot,
  formatOutingActionError,
  rollbackAttendeeStatusUpdate,
  rollbackOutingSnapshot,
} from './lib/outingBlocking';
import {
  mergeOutingsIntoVaultTickets,
  stripLegacyOutingTickets,
} from './lib/vaultOutingSync';
import type { ModeratedContentKind } from './lib/moderation';

import { fetchCinemaShowings, CINEMA_UPDATED_EVENT } from './lib/cinema.ts';
import { fetchSeededCinema } from './lib/cinemaDb.ts';
import { readJSON, writeJSON, writeJSONDebounced, purgeSeedData } from './lib/storage.ts';
import { useSocialsCloud } from './lib/useSocialsCloud.ts';
import { isDemoMode, isDemoId, setDemoAccountEmail, demoAwareUserId, setDemoGuest } from './lib/demoMode.ts';
import { buildDemoOutings } from './data/demoData.ts';
import { buildDemoVaultTickets } from './data/demoVault.ts';
import { useUnclaimedSpots, mergeSpots, evictUnclaimedSpot, unclaimedRowToSpot } from './lib/spotsFeed.ts';
import { persistOutsideSpot } from './lib/outsideSpots.ts';
import { resolveNearestNeighborhood } from './lib/geo.ts';
import { buildPublicCollectionSnapshot, publishMyPublicCollections } from './lib/publicCollections.ts';
import {
  type RadaHistoryState,
  normalizeNavTab,
  createInitialTabStack,
  pushTabToStack,
  popTabFromStack,
} from './lib/tabHistory.ts';

// One-time removal of the old demo content cached on this device
purgeSeedData();

// ---- Resilient Code splitting: chunk loading with timeout, retry and one-shot reload ----
// A stalled chunk request (common on mobile data or right after a deploy) never rejects, so the
// spinner would sit forever. Every attempt now has a timeout, and a final failure triggers ONE reload.
const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('dynamically imported module timed out')), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });

const retryImport = <T,>(fn: () => Promise<T>, retries = 2, delay = 600): Promise<T> => {
  return withTimeout(fn(), 10000).catch((err) => {
    if (retries <= 1) throw err;
    return new Promise((resolve) => setTimeout(resolve, delay)).then(() =>
      retryImport(fn, retries - 1, delay * 1.5)
    );
  });
};

const reloadOnceForChunk = () => {
  try {
    const last = Number(sessionStorage.getItem('rada_chunk_reload') || 0);
    if (Date.now() - last > 30000) {
      sessionStorage.setItem('rada_chunk_reload', String(Date.now()));
      window.location.reload();
    }
  } catch (_) {}
};

const lazyNamed = (loader: () => Promise<any>, name: string): React.ComponentType<any> =>
  lazy(() =>
    retryImport(loader)
      .then((m) => ({ default: m[name] }))
      .catch((err) => {
        reloadOnceForChunk();
        throw err;
      })
  );

// One loader per tab. The lazy() components below and the prefetcher use the SAME import specifiers,
// so a prefetched chunk is reused (never downloaded twice) and the first tap renders instantly.
const TAB_LOADERS: Record<string, () => Promise<any>> = {
  spots: () => import('./components/SpotsTab.tsx'),
  outings: () => import('./components/OutingsTab.tsx'),
  plans: () => import('./components/OutingsTab.tsx'),
  socials: () => import('./components/SocialsTab.tsx'),
  vault: () => import('./components/VaultTab.tsx'),
  calendar: () => import('./components/LukuEventsTab.tsx'),
};
const prefetchTab = (id: string) => { TAB_LOADERS[id]?.().catch(() => {}); };

// Heavy screens people open from menus: load them in the background too, so the first tap is instant
// (same import specifiers as the real imports, so nothing is downloaded twice).
if (typeof window !== 'undefined') {
  const warmTabs = () => {
    const c: any = (navigator as any).connection || {};
    if (c.saveData) return;
    const gap = document.documentElement.classList.contains('low-end') ? 900 : 400;
    ['spots', 'outings', 'socials', 'vault'].forEach((id, i) =>
      setTimeout(() => prefetchTab(id), i * gap)
    );
    const extra: (() => Promise<any>)[] = [
      () => import('./components/ProfilePage.tsx'),
      () => import('./components/UserProfileModal.tsx'),
    ];
    extra.forEach((load, i) => setTimeout(() => { load().catch(() => {}); }, (5 + i) * gap));
  };
  const kick = () => {
    const ric = (window as any).requestIdleCallback;
    if (ric) ric(warmTabs, { timeout: 4000 });
    else setTimeout(warmTabs, 1500);
  };
  if (document.readyState === 'complete') kick();
  else window.addEventListener('load', kick, { once: true });
}

// The five main tabs are NOT React.lazy. A suspended lazy tab only re-rendered when something else
// forced a render (which is why it "finished loading" after you visited another tab and came back).
// Instead we load the chunk ourselves, keep the finished component in state, and show the spinner until
// it is there. setState always re-renders, so the tab appears the moment its code arrives.
const TAB_COMPONENTS: Record<string, { load: () => Promise<any>; name: string }> = {
  spots: { load: TAB_LOADERS.spots, name: 'SpotsTab' },
  outings: { load: TAB_LOADERS.outings, name: 'OutingsTab' },
  socials: { load: TAB_LOADERS.socials, name: 'SocialsTab' },
  vault: { load: TAB_LOADERS.vault, name: 'VaultTab' },
  calendar: { load: TAB_LOADERS.calendar, name: 'LukuEventsTab' },
};
const tabComponentPromises: Record<string, Promise<React.ComponentType<any>>> = {};
const loadTabComponent = (key: string): Promise<React.ComponentType<any>> => {
  const def = TAB_COMPONENTS[key];
  if (!tabComponentPromises[key]) {
    tabComponentPromises[key] = retryImport(def.load, 3, 500)
      .then((m) => {
        if (!m?.[def.name]) throw new Error(`${def.name} export missing`);
        return m[def.name] as React.ComponentType<any>;
      })
      .catch((err) => {
        delete tabComponentPromises[key]; // allow a fresh attempt next time
        throw err;
      });
  }
  return tabComponentPromises[key];
};

const AdminDashboard = lazyNamed(() => import('./components/AdminDashboardModal.tsx'), 'AdminDashboard');
const PublicBusinessProfileModal = lazyNamed(() => import('./components/PublicBusinessProfileModal.tsx'), 'PublicBusinessProfileModal');
const LocationMapModal = lazyNamed(() => import('./components/LocationMapModal.tsx'), 'LocationMapModal');
const UserProfileModal = lazyNamed(() => import('./components/UserProfileModal.tsx'), 'UserProfileModal');

const TabFallback = () => {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-24" role="status" aria-label="Loading">
      <div className="w-7 h-7 rounded-full border-[3px] border-slate-200 dark:border-slate-700 border-t-[#E0533C] animate-spin" />
      {slow && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="text-xs font-bold text-[#B83D26] dark:text-[#E0533C] underline"
        >
          Taking long? Tap to reload
        </button>
      )}
    </div>
  );
};

const OverlayFallback: React.FC<{ onClose?: () => void }> = ({ onClose }) => (
  <div
    className="fixed inset-0 z-[120] bg-black/35 backdrop-blur-[2px] flex items-center justify-center p-4"
    onClick={onClose}
  >
    <div className="w-10 h-10 rounded-full border-[3px] border-white/30 border-t-[#E0533C] animate-spin bg-white/10" />
  </div>
);

import {
  initialBusinesses,
  initialSpots,
  LEGACY_MOCK_SPOT_TITLES,
  initialEvents,
  initialStatuses,
  discoveryProfiles,
  initialTickets,
  initialContacts,
  LEGACY_SAMPLE_TICKET_IDS,
  LEGACY_SAMPLE_CONTACT_IDS,
  initialOutings,
  initialSpotClaims,
  stripUntouchedDefaultFolders
} from './data/initialData.ts';

import {
  BusinessAccount,
  BusinessOffer,
  SpotItem,
  EventItem,
  CinemaMovie,
  StatusPost,
  StatusReply,
  VaultTicket,
  EmergencyContact,
  Review,
  UserProfile,
  SavedItem,
  CollectionFolder,
  OutingPlan,
  OutingAttendee,
  SpotClaimRequest,
  isPlatformAdmin,
  isOfficialAdmin
} from './types.ts';


import {
  generateNewUserName,
  sanitizeDisplayName,
  sanitizeUsername,
  sanitizeAvatarUrl,
  isLegacyWayneName
} from './utils/userUtils.ts';

const defaultGuestName = generateNewUserName();
const GUEST_PROFILE: UserProfile = {
  name: defaultGuestName,
  username: defaultGuestName,
  handle: `@${defaultGuestName}`,
  avatar: '',
  bio: 'Discovering local spots near you on RADAA. Log in or create an account to customize your profile & connect with spots!',
  loc: 'Westlands',
  vibes: ['Nightlife', 'Cocktails', 'Amapiano', 'Art', 'Thrifting']
};

const defaultExplorerName = generateNewUserName();
const DEFAULT_PROFILE: UserProfile = {
  name: defaultExplorerName,
  username: defaultExplorerName,
  handle: `@${defaultExplorerName}`,
  avatar: '',
  bio: 'Exploring Nairobi spots, events, and fashion setups. Hit me up for hangouts!',
  loc: 'Nairobi',
  vibes: ['Nightlife', 'Cocktails', 'Amapiano', 'Art', 'Thrifting']
};

// Deep links: /?tab=outings&outing=ID opens the Outings tab (OutingsTab then opens that plan)
const readDeepLinkTab = (): string => {
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab === 'outings' || (!tab && params.get('outing'))) return 'outings';
  } catch (_) {}
  return 'home';
};

// Old saved lists may still hold Luku/thrift items; drop them
const stripLegacyThrift = (items: SavedItem[]): SavedItem[] =>
  items.filter(i => (i.kind as string) !== 'thrift');

// Purges the old hardcoded demo spots (ids 1-20 with seed titles) that may be cached locally or in old cloud rows.
const MOCK_SPOT_TITLE_SET = new Set(LEGACY_MOCK_SPOT_TITLES.map(t => t.trim().toLowerCase()));
const isLegacyMockSpot = (s: any) =>
  /^\d{1,2}$/.test(String(s?.id ?? '')) && Number(s.id) <= 20 && MOCK_SPOT_TITLE_SET.has(String(s?.title || '').trim().toLowerCase());
const stripMockSpots = <T,>(list: T[]): T[] => list.filter(s => !isLegacyMockSpot(s));

// Main tabs that stay mounted (hidden) after their first visit, so switching back is instant and nothing refetches.
const KEEP_ALIVE_TABS = ['home', 'spots', 'outings', 'socials', 'vault'];

// One pane per kept tab. Hidden panes skip re-rendering while App state changes; they refresh the moment they are shown.
const TabPane = memo(
  ({ active, slide, children }: { active: boolean; ready: boolean; slide: number; children: React.ReactNode }) => (
    <div hidden={!active} className="rada-tab-enter" style={{ ['--rada-slide' as any]: `${slide}px` }}>
      {children}
    </div>
  ),
  (p, n) => !p.active && !n.active && p.ready === n.ready
);

// Direction the tab content slides in from (1 = from the right, -1 = from the left).
const TAB_ORDER = ['home', 'spots', 'outings', 'plans', 'socials', 'vault', 'calendar'];
let prevSlideTab = 'home';
let slideDir = 1;
const tabSlideDir = (tab: string): number => {
  if (tab !== prevSlideTab) {
    slideDir = TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(prevSlideTab) ? 1 : -1;
    prevSlideTab = tab;
  }
  return slideDir;
};

export default function App() {
  const [session, setSession] = useState<any>(null);
  // Demo accounts (see lib/demoPersonas.ts) open in Demo Mode automatically. Must run before anything reads isDemoMode().
  setDemoAccountEmail(session?.user?.email);
  const [authLoading, setAuthLoading] = useState(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [isGuestMode, setIsGuestMode] = useState<boolean>(false);
  setDemoGuest(!session?.user?.id || isGuestMode); // guests get the pitch demo (see demoMode.ts)
  const [legalConsentStatus, setLegalConsentStatus] = useState<'unknown' | 'checking' | 'accepted' | 'required' | 'error'>('unknown');
  const [legalConsentError, setLegalConsentError] = useState<string>('');
  const legalConsentStatusRef = useRef<'unknown' | 'checking' | 'accepted' | 'required' | 'error'>('unknown');
  legalConsentStatusRef.current = legalConsentStatus;
  const legalConsentUidRef = useRef<string | null>(null);
  const activeSessionUidRef = useRef<string | null>(null);
  const consentSeqRef = useRef<number>(0);
  const inFlightConsentRef = useRef<{ uid: string; epoch: number; promise: Promise<LegalConsentCheckResult> } | null>(null);

  const isConsentChecking =
    isSupabaseConfigured &&
    Boolean(session?.user?.id) &&
    (legalConsentStatus === 'unknown' || legalConsentStatus === 'checking');
  const needsGoogleConsent =
    isSupabaseConfigured &&
    Boolean(session?.user?.id) &&
    (legalConsentStatus === 'required' || legalConsentStatus === 'error');
  const isConsentBlocked =
    isSupabaseConfigured &&
    Boolean(session?.user?.id) &&
    legalConsentStatus !== 'accepted';

  useIntents(isConsentBlocked ? undefined : session?.user?.id);
  const [authModalMessage, setAuthModalMessage] = useState<string>('');
  const [authModalError, setAuthModalError] = useState<string>('');
  const [showSplash, setShowSplash] = useState<boolean>(true);
  const [userRole, setUserRole] = useState<'user' | 'merchant' | 'admin'>('user');
  const [isAdminOpen, setIsAdminOpen] = useState(false);
  const [isSuggestSpotModalOpen, setIsSuggestSpotModalOpen] = useState(false);
  const [isCreateEventOpen, setIsCreateEventOpen] = useState(false);
  const [createEventInitialTitle, setCreateEventInitialTitle] = useState('');
  const [editingEvent, setEditingEvent] = useState<EventItem | null>(null);
  const [suspensionReason, setSuspensionReason] = useState<string | null>(null);
  const [isInstallPromptOpen, setIsInstallPromptOpen] = useState(false);
  const { isInstalled: isPwaInstalled } = usePWAInstall();
  const syncRef = useRef<(() => void) | null>(null);
  const [accountTransitioning, setAccountTransitioning] = useState<boolean>(() => isAccountTransitionInFlight());
  const authEpochRef = useRef<number>(0);
  const authTransitionActiveRef = useRef<boolean>(false);
  const blockedLogoutUidRef = useRef<string | null>(null);

  useEffect(() => {
    return subscribeAccountTransition((active) => setAccountTransitioning(active));
  }, []);

  // App-level suspension enforcement helper
  const enforceUserSuspension = async (reason?: string) => {
    const finalReason = reason || 'Violation of RADAA community terms and platform safety guidelines';
    setSuspensionReason(finalReason);
    try {
      if (isSupabaseConfigured && supabase?.auth) {
        await supabase.auth.signOut().catch(() => {});
      }
    } catch (err) {
      console.warn('Sign out during suspension error:', err);
    }
    activeSessionUidRef.current = null;
    legalConsentUidRef.current = null;
    legalConsentStatusRef.current = 'unknown';
    inFlightConsentRef.current = null;
    setLegalConsentStatus('unknown');
    setLegalConsentError('');
    setSession(null);
    setUserRole('user');
    setIsGuestMode(false);
    setCurrentUserProfile(GUEST_PROFILE);
    localStorage.removeItem('rada_current_user');
    localStorage.removeItem('rada_last_uid');
    try {
      window.dispatchEvent(new Event('rada:clear-sw-cache'));
    } catch {}
    setIsAuthModalOpen(false);
    setIsAdminOpen(false);
    triggerToast(`Account Suspended: ${finalReason}`, { type: 'error' });
  };

  const checkSuspensionState = async (uid: string): Promise<boolean> => {
    if (!isSupabaseConfigured || !uid) return false;
    try {
      const state = await cloud.fetchSuspensionState(uid);
      if (state.suspended) {
        await enforceUserSuspension(state.reason);
        return true;
      }
    } catch (e) {
      console.warn('fetchSuspensionState error:', e);
    }
    return false;
  };

  const verifySessionConsent = useCallback(
    async (
      targetSession: any,
      opts?: { background?: boolean; force?: boolean }
    ): Promise<LegalConsentCheckResult> => {
      const uid = targetSession?.user?.id;
      if (!isSupabaseConfigured || !uid) {
        return { status: 'accepted' };
      }
      const epoch = authEpochRef.current;
      if (
        !opts?.force &&
        inFlightConsentRef.current &&
        inFlightConsentRef.current.uid === uid &&
        inFlightConsentRef.current.epoch === epoch
      ) {
        return inFlightConsentRef.current.promise;
      }

      const seq = ++consentSeqRef.current;
      const sameSettledUser =
        legalConsentUidRef.current === uid &&
        (legalConsentStatusRef.current === 'accepted' ||
          legalConsentStatusRef.current === 'required' ||
          legalConsentStatusRef.current === 'error');

      if (!opts?.background || !sameSettledUser) {
        legalConsentUidRef.current = uid;
        legalConsentStatusRef.current = 'checking';
        setLegalConsentStatus('checking');
        setLegalConsentError('');
      }

      const promise = resolveSessionLegalConsent({ currentLegalVersion: LEGAL_VERSION })
        .then((res) => {
          if (
            authTransitionActiveRef.current ||
            epoch !== authEpochRef.current ||
            seq !== consentSeqRef.current ||
            activeSessionUidRef.current !== uid
          ) {
            return res;
          }
          legalConsentUidRef.current = uid;
          legalConsentStatusRef.current = res.status;
          setLegalConsentStatus(res.status);
          setLegalConsentError(res.status === 'accepted' ? '' : (res.errorMessage || ''));
          return res;
        })
        .catch((err): LegalConsentCheckResult => {
          const fallback: LegalConsentCheckResult = {
            status: 'error',
            errorMessage: err?.message
              ? String(err.message)
              : 'Could not verify account terms status. Please try again.',
          };
          if (
            !authTransitionActiveRef.current &&
            epoch === authEpochRef.current &&
            seq === consentSeqRef.current &&
            activeSessionUidRef.current === uid
          ) {
            legalConsentUidRef.current = uid;
            legalConsentStatusRef.current = 'error';
            setLegalConsentStatus('error');
            setLegalConsentError(fallback.errorMessage || '');
          }
          return fallback;
        })
        .finally(() => {
          if (inFlightConsentRef.current?.promise === promise) {
            inFlightConsentRef.current = null;
          }
        });

      inFlightConsentRef.current = { uid, epoch, promise };
      return promise;
    },
    []
  );

  // Safe Supabase Session Listener & Fail-Closed Consent Gate
  useEffect(() => {
    let mounted = true;
    const oauthUrlError = consumeOAuthUrlError();
    const isOAuthReturn = hasOAuthCallbackInUrl();
    if (oauthUrlError) {
      setAuthModalError(oauthUrlError);
      setIsAuthModalOpen(true);
    }

    const timeout = setTimeout(() => {
      if (mounted) setAuthLoading(false);
    }, isOAuthReturn ? 4000 : 600);

    if (isSupabaseConfigured && supabase && supabase.auth) {
      supabase.auth.getSession().then(async ({ data: { session: initialSession } }) => {
        if (!mounted || authTransitionActiveRef.current) return;
        if (initialSession?.user?.id) {
          if (blockedLogoutUidRef.current === initialSession.user.id) {
            setAuthLoading(false);
            return;
          }
          const uid = initialSession.user.id;
          activeSessionUidRef.current = uid;
          legalConsentUidRef.current = uid;
          legalConsentStatusRef.current = 'checking';
          setLegalConsentStatus('checking');
          setLegalConsentError('');
          setSession(initialSession);
          setIsGuestMode(false);
          setIsAuthModalOpen(false);
          setAuthModalError('');

          const isSuspended = await checkSuspensionState(uid).catch(() => false);
          if (!mounted || isSuspended || authTransitionActiveRef.current) {
            if (mounted) setAuthLoading(false);
            return;
          }

          const consentResult = await verifySessionConsent(initialSession);
          if (!mounted || authTransitionActiveRef.current) return;
          if (consentResult.status === 'accepted' && blockedLogoutUidRef.current !== uid) {
            rememberSession(initialSession);
          }
          setAuthLoading(false);
        } else {
          activeSessionUidRef.current = null;
          legalConsentUidRef.current = null;
          legalConsentStatusRef.current = 'unknown';
          setLegalConsentStatus('unknown');
          setLegalConsentError('');
          setSession(null);
          setIsGuestMode(true);
          setAuthLoading(false);
        }
      }).catch(() => {
        if (mounted) {
          activeSessionUidRef.current = null;
          legalConsentUidRef.current = null;
          legalConsentStatusRef.current = 'unknown';
          setLegalConsentStatus('unknown');
          setLegalConsentError('');
          setSession(null);
          setIsGuestMode(true);
          setAuthLoading(false);
        }
      });

      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
        // Capture auth epoch at event dispatch time so stale callbacks from before logout never re-save the outgoing user.
        const eventEpoch = authEpochRef.current;
        // Run outside the callback: awaiting Supabase queries inside it holds the auth lock and
        // stalls every other request until something else wakes it up.
        setTimeout(async () => {
          try {
            if (!mounted || authTransitionActiveRef.current || eventEpoch !== authEpochRef.current) return;
            if (event === 'SIGNED_OUT' || !nextSession) {
              activeSessionUidRef.current = null;
              legalConsentUidRef.current = null;
              legalConsentStatusRef.current = 'unknown';
              inFlightConsentRef.current = null;
              setSession(null);
              setLegalConsentStatus('unknown');
              setLegalConsentError('');
              return;
            }
            if (event === 'SIGNED_IN') {
              blockedLogoutUidRef.current = null;
            }
            if (nextSession?.user?.id) {
              const uid = nextSession.user.id;
              if (blockedLogoutUidRef.current === uid) {
                return;
              }
              const alreadySettledSameUser =
                legalConsentUidRef.current === uid &&
                (legalConsentStatusRef.current === 'accepted' ||
                  legalConsentStatusRef.current === 'required' ||
                  legalConsentStatusRef.current === 'error');
              activeSessionUidRef.current = uid;
              if (!alreadySettledSameUser) {
                legalConsentUidRef.current = uid;
                legalConsentStatusRef.current = 'checking';
                setLegalConsentStatus('checking');
                setLegalConsentError('');
              }
              setSession(nextSession);
              setIsGuestMode(false);
              setIsAuthModalOpen(false);
              setAuthModalMessage('');
              setAuthModalError('');

              const isSuspended = await checkSuspensionState(uid).catch(() => false);
              if (isSuspended || !mounted || authTransitionActiveRef.current || eventEpoch !== authEpochRef.current) return;

              const consentResult = await verifySessionConsent(nextSession, {
                background: alreadySettledSameUser,
                force: event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED',
              });
              if (!mounted || authTransitionActiveRef.current || eventEpoch !== authEpochRef.current) return;
              if (consentResult.status === 'accepted') {
                rememberSession(nextSession);
              }
              setAuthLoading(false);
            }
          } catch (err) {
            console.warn('[RADA Auth] onAuthStateChange caught exception:', err);
          }
        }, 0);
      });

      return () => {
        mounted = false;
        clearTimeout(timeout);
        subscription.unsubscribe();
      };
    } else {
      setIsGuestMode(true);
      setAuthLoading(false);
    }
  }, [verifySessionConsent]);

  // Re-verify consent via has_current_consent() after deep-link / history navigation for authenticated users.
  useEffect(() => {
    if (!isSupabaseConfigured || !session?.user?.id) return;
    const recheckOnDeepLink = () => {
      if (isProgrammaticBackRef.current) return;
      void verifySessionConsent(session, {
        background: legalConsentStatusRef.current === 'accepted',
        force: true,
      });
    };
    window.addEventListener('popstate', recheckOnDeepLink);
    window.addEventListener('hashchange', recheckOnDeepLink);
    return () => {
      window.removeEventListener('popstate', recheckOnDeepLink);
      window.removeEventListener('hashchange', recheckOnDeepLink);
    };
  }, [session?.user?.id, verifySessionConsent]);

  // Load logged-in user's role and verify profile active state
  useEffect(() => {
    if (!session?.user?.id || !isSupabaseConfigured || isConsentBlocked) {
      setUserRole('user');
      return;
    }

    const loadUserRole = async () => {
      const emailLower = (session.user.email || '').toLowerCase().trim();
      const isAdminEmail = isOfficialAdmin(emailLower);

      const { data, error } = await supabase
        .from('profiles')
        .select('role, username, avatar_url, is_suspended, suspended_reason')
        .eq('id', session.user.id)
        .maybeSingle();

      if (data?.is_suspended) {
        await enforceUserSuspension(data.suspended_reason);
        return;
      }

      if (data) {
        updateAccountLook(session.user.id, {
          ...(data.username ? { username: data.username } : {}),
          ...(data.avatar_url ? { avatar: data.avatar_url } : {}),
        });
        if (data.avatar_url) {
          setCurrentUserProfile(prev => ({ ...prev, avatar: data.avatar_url }));
        }
      }

      if (error) {
        // user_metadata is user-editable, so it is never trusted for roles.
        setUserRole(isAdminEmail ? 'admin' : 'user');
        return;
      }

      // Only the official admin email is an admin. A stored 'admin' role on any other account is ignored.
      setUserRole(
        isAdminEmail
          ? 'admin'
          : data?.role === 'merchant'
            ? 'merchant'
            : 'user'
      );
    };

    loadUserRole();
  }, [session, isConsentBlocked]);

  // When Admin Dashboard is opened, trigger fresh sync from Supabase immediately
  useEffect(() => {
    if (isAdminOpen) {
      syncRef.current?.();
    }
  }, [isAdminOpen]);

  const handleSignOut = async () => {
    await runAccountTransition(async () => {
      const loggingOutUid = session?.user?.id || null;
      authEpochRef.current += 1;
      authTransitionActiveRef.current = true;
      blockedLogoutUidRef.current = loggingOutUid;

      // Clear all account-specific state & local caches immediately under the transition cover
      // so private data from the outgoing account can never appear under another account or Guest mode.
      userDataUidRef.current = null;
      activeSessionUidRef.current = null;
      legalConsentUidRef.current = null;
      legalConsentStatusRef.current = 'unknown';
      inFlightConsentRef.current = null;
      setUserDataReady(false);
      setSession(null);
      setLegalConsentStatus('unknown');
      setLegalConsentError('');
      setUserRole('user');
      setIsGuestMode(false);
      setActiveBusinessId('');
      setCurrentUserProfile(GUEST_PROFILE);
      setTickets([]);
      setEmergencyContacts([]);
      setSavedItems([]);
      setSavedFolders([]);
      setGoingEventIds([]);
      setAuthModalMessage('');
      setAuthModalError('');
      clearPendingGoogleConsent();
      setIsAuthModalOpen(false);
      setIsProfilePageOpen(false);
      setIsAdminOpen(false);
      setViewingProfile(null);
      setSelectedPublicBusiness(null);
      setActiveOverlay(null);
      setSelectedSpotModal(null);
      setSelectedEventModal(null);
      setIsPlanDateModalOpen(false);
      setIsCreateGroupOpen(false);
      setIsSavedModalOpen(false);
      setIsSuggestSpotModalOpen(false);

      try {
        localStorage.removeItem('rada_current_user');
        localStorage.removeItem('rada_last_uid');
        localStorage.removeItem('rada_tickets');
        localStorage.removeItem('rada_contacts');
        localStorage.removeItem('rada_saved_items');
        localStorage.removeItem('rada_saved_folders');
        localStorage.removeItem('rada_going_events');
        localStorage.removeItem('rada_conversations');
        localStorage.removeItem('rada_pending_requests');
        localStorage.removeItem('rada_sent_requests');
      } catch {
        /* storage unavailable */
      }

      try {
        window.dispatchEvent(new Event('rada:clear-sw-cache'));
      } catch {}

      // Remove ONLY the currently active account from this device's saved accounts.
      if (loggingOutUid) {
        forgetAccount(loggingOutUid);
      }

      // Sign out strictly on this device (local scope) so other devices stay logged in.
      if (isSupabaseConfigured && supabase?.auth) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch (err) {
          console.warn('Sign out error:', err);
        }
      }

      // Automatically activate the next saved account on this device using switchToAccount().
      if (isSupabaseConfigured) {
        const next = await activateNextSavedAccount({ excludeId: loggingOutUid });
        if (next.status === 'switched') {
          window.location.reload();
          return { keepCovered: true };
        }

        authTransitionActiveRef.current = false;
        setIsGuestMode(true);
        if (next.reason === 'network_error') {
          showToast('Signed out. Offline right now — saved accounts were kept. Browsing as Guest.', { type: 'info' });
        } else if (next.reason === 'all_invalid') {
          showToast('Signed out. Remaining saved logins expired. Browsing as Guest.', { type: 'info' });
        } else {
          showToast('Signed out successfully. Browsing as Guest.', { type: 'info' });
        }
        return;
      }

      authTransitionActiveRef.current = false;
      setIsGuestMode(true);
      showToast('Signed out successfully. Browsing as Guest.', { type: 'info' });
    });
  };

  const requireAuth = (actionName: string, actionCallback: () => void) => {
    if ((!session || isGuestMode) && !isDemoMode()) {
      setAuthModalMessage(`Please log in or create an account to ${actionName}.`);
      setIsAuthModalOpen(true);
      return;
    }
    actionCallback();
  };

  // Look is fixed: light mode with the orange (terracotta) background wash. No switches.
  const isDarkMode = false;
  const appColor = DEFAULT_APP_COLOR;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    document.documentElement.classList.toggle('light', !isDarkMode);
  }, [isDarkMode]);

  // Phone top bar = the colour of the screen under it. Only two states, set from app state (no measuring, so no flicker):
  // orange while the splash / loading screen shows, otherwise the page background (white, or #121113 in dark mode).
  useEffect(() => {
    const pageTop = applyAppColor(appColor, isDarkMode);
    const color = (showSplash || authLoading || isConsentChecking || accountTransitioning) ? '#E05328' : pageTop;
    let m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement('meta'); m.setAttribute('name', 'theme-color'); document.head.appendChild(m); }
    m.setAttribute('content', color);
    // Android app (Capacitor wrapper): tell the native side so the phone bars show the same colour.
    // Top = colour at the top of the screen; bottom = colour at the bottom (where the floating nav fades into).
    let bottom = color;
    if (!(showSplash || authLoading || isConsentChecking || accountTransitioning)) {
      const rgb = document.documentElement.style.getPropertyValue('--rada-fade-rgb').split(',').map((n) => parseInt(n, 10));
      bottom = rgb.length === 3 && rgb.every((n) => !Number.isNaN(n))
        ? '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()
        : (isDarkMode ? '#121113' : '#FFFFFF');
    }
    try { (window as any).Capacitor?.Plugins?.RadaBars?.setColor({ color, bottom }); } catch {}
    document.documentElement.style.colorScheme = isDarkMode ? 'dark' : 'light';
  }, [isDarkMode, showSplash, authLoading, isConsentChecking, accountTransitioning, appColor]);

  // Get the profile page ready in the background so tapping the photo opens it straight away
  // (it used to download on the first tap, which looked like nothing happened).
  useEffect(() => {
    const t = window.setTimeout(() => { import('./components/ProfilePage.tsx').catch(() => {}); }, 1200);
    return () => window.clearTimeout(t);
  }, []);

  // Live cinema showings (fetched, cached for 6h; empty when unavailable)
  const [cinemaMovies, setCinemaMovies] = useState<CinemaMovie[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      // Seeded multi-provider data (Anga, Century, Unseen...) first; old feed as fallback.
      let list = await fetchSeededCinema();
      if (!list.length) list = await fetchCinemaShowings();
      if (!cancelled) setCinemaMovies(list);
    };
    load();
    window.addEventListener(CINEMA_UPDATED_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(CINEMA_UPDATED_EVENT, load); };
  }, []);

  // Navigation
  const [activeTab, setActiveTab] = useState<string>(readDeepLinkTab);
  const activeTabRef = useRef<string>(activeTab);
  activeTabRef.current = activeTab;
  const tabHistoryRef = useRef<string[]>(createInitialTabStack(activeTab));
  const historyDepthRef = useRef<number>(tabHistoryRef.current.length);
  const lastScrollByTabRef = useRef<Record<string, number>>({});
  const lastSpotsScrollPosRef = useRef<number>(0);
  const modalHistoryPushedRef = useRef<boolean>(false);
  const pendingTabHistoryReplaceRef = useRef<string | null>(null);
  const isProgrammaticBackRef = useRef<boolean>(false);
  const programmaticBackTimerRef = useRef<number | null>(null);

  // Loaded main-tab components (see TAB_COMPONENTS). Until one is here, its tab shows the spinner.
  const [tabComps, setTabComps] = useState<Record<string, React.ComponentType<any>>>({});
  const wantedTab = activeTab === 'plans' ? 'outings' : activeTab;
  useEffect(() => {
    if (!TAB_COMPONENTS[wantedTab] || tabComps[wantedTab]) return;
    let cancelled = false;
    loadTabComponent(wantedTab)
      .then((C) => { if (!cancelled) setTabComps((prev) => (prev[wantedTab] ? prev : { ...prev, [wantedTab]: C })); })
      .catch(() => { reloadOnceForChunk(); });
    return () => { cancelled = true; };
  }, [wantedTab, tabComps]);
  // Quietly load the other main tabs after the app is up, so the first tap on any of them is instant.
  useEffect(() => {
    if (authLoading || isConsentBlocked) return;
    const c: any = (navigator as any).connection || {};
    if (c.saveData) return;
    const timers = Object.keys(TAB_COMPONENTS).map((key, i) =>
      setTimeout(() => {
        loadTabComponent(key)
          .then((C) => setTabComps((prev) => (prev[key] ? prev : { ...prev, [key]: C })))
          .catch(() => {});
      }, 600 + i * 500)
    );
    return () => timers.forEach(clearTimeout);
  }, [authLoading, isConsentBlocked]);
  const SpotsTab: React.ComponentType<any> = tabComps.spots || TabFallback;
  const OutingsTab: React.ComponentType<any> = tabComps.outings || TabFallback;
  const SocialsTab: React.ComponentType<any> = tabComps.socials || TabFallback;
  const VaultTab: React.ComponentType<any> = tabComps.vault || TabFallback;
  const LukuEventsTab: React.ComponentType<any> = tabComps.calendar || TabFallback;

  // Keep-alive: a tab that was opened once stays mounted (hidden). Its heavy first render happens in a low-priority
  // transition, so the nav highlight and slide animation respond instantly and the spinner shows for that moment only.
  const paneTab = activeTab === 'plans' ? 'outings' : activeTab;
  const visitedTabsRef = useRef<Set<string>>(new Set());
  if (KEEP_ALIVE_TABS.includes(paneTab)) visitedTabsRef.current.add(paneTab);
  const [readyTabs, setReadyTabs] = useState<Set<string>>(() => new Set([readDeepLinkTab() === 'plans' ? 'outings' : readDeepLinkTab()]));
  useEffect(() => {
    if (!KEEP_ALIVE_TABS.includes(paneTab) || readyTabs.has(paneTab)) return;
    // Let the spinner and nav highlight paint first, then mount the real tab. This is a normal (urgent) update on purpose:
    // a transition here can be held back by another pending transition and leave the tab on the spinner.
    const t = setTimeout(() => setReadyTabs((prev) => (prev.has(paneTab) ? prev : new Set(prev).add(paneTab))), 30);
    return () => clearTimeout(t);
  }, [paneTab, readyTabs]);
  // Warm the Spots tab (the heaviest one) in the background once the app is idle, so the first tap is instant.
  useEffect(() => {
    if (authLoading || isConsentBlocked) return;
    const c: any = (navigator as any).connection || {};
    if (c.saveData || document.documentElement.classList.contains('low-end')) return;
    const t = setTimeout(() => {
      const run = () => {
        visitedTabsRef.current.add('spots');
        setReadyTabs((prev) => (prev.has('spots') ? prev : new Set(prev).add('spots')));
      };
      const ric = (window as any).requestIdleCallback;
      if (ric) ric(run, { timeout: 3000 }); else run();
    }, 2500);
    return () => clearTimeout(t);
  }, [authLoading, isConsentBlocked]);

  const triggerProgrammaticBack = useCallback(() => {
    isProgrammaticBackRef.current = true;
    if (programmaticBackTimerRef.current) {
      window.clearTimeout(programmaticBackTimerRef.current);
    }
    window.history.back();
    programmaticBackTimerRef.current = window.setTimeout(() => {
      isProgrammaticBackRef.current = false;
      programmaticBackTimerRef.current = null;
    }, 150);
  }, []);

  const restoreTabScroll = useCallback((tab: string, poppedFrom: string | null) => {
    const pos =
      tab === 'spots' && poppedFrom === 'calendar'
        ? lastSpotsScrollPosRef.current
        : (lastScrollByTabRef.current[tab] ?? 0);
    requestAnimationFrame(() => {
      window.scrollTo({ top: pos, behavior: 'instant' });
    });
  }, []);

  // Unified tab navigation helper so every tab switch updates the back-navigation stack.
  const navigateToTab = useCallback((tab: string, opts?: { preserveScroll?: boolean }) => {
    const current = normalizeNavTab(activeTabRef.current);
    const { stack, changed, tab: nextTab } = pushTabToStack(tabHistoryRef.current, tab);
    if (!changed && current === nextTab) return;

    lastScrollByTabRef.current[current] = window.scrollY;
    if (current === 'spots' && nextTab === 'calendar') {
      lastSpotsScrollPosRef.current = window.scrollY;
    }

    tabHistoryRef.current = stack;
    activeTabRef.current = nextTab;

    if (modalHistoryPushedRef.current) {
      // A modal is open and closing in this transition; replace its history entry on close
      // instead of letting modal cleanup call history.back() over the new tab entry.
      pendingTabHistoryReplaceRef.current = nextTab;
    } else {
      historyDepthRef.current += 1;
      const state: RadaHistoryState = {
        radaApp: true,
        tab: nextTab,
        depth: historyDepthRef.current,
      };
      window.history.pushState(state, '');
    }

    setActiveTab(nextTab);
    if (!opts?.preserveScroll) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const changeTab = navigateToTab;
  const mainRef = useRef<HTMLElement | null>(null);
  const tabSlide = tabSlideDir(activeTab) * 48;
  const [calendarTargetDate, setCalendarTargetDate] = useState<string | null>(null);
  const [calendarTargetEventId, setCalendarTargetEventId] = useState<number | string | null>(null);


  // Business Hub State
  const [businesses, setBusinesses] = useState<BusinessAccount[]>(() => {
  const LEGACY_BIZ_IDS = new Set(['biz-1', 'biz-2', 'biz-3', 'biz-5']);
  const saved = localStorage.getItem('rada_businesses');

  if (saved) {
    try {
      const parsed = JSON.parse(saved);

      if (Array.isArray(parsed)) {
        return parsed.filter((b: any) => b && b?.category !== 'thrift_store' && !LEGACY_BIZ_IDS.has(String(b.id)) && !isDemoId(b.id));
      }
    } catch (e) {
      console.error('Failed to load businesses:', e);
    }
  }

  return initialBusinesses;
});
  const [activeBusinessId, setActiveBusinessId] = useState<string>('');

  // Core Data State (Ensures at least 10 items for every category)
  const [spots, setSpots] = useState<SpotItem[]>(() => {
    const saved = localStorage.getItem('rada_spots');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const existingIds = new Set(parsed.map((p: any) => String(p.id)));
          const missing = initialSpots.filter(init => !existingIds.has(String(init.id)));
          // Clean legacy mock reviews / fake counts
          return stripMockSpots([...parsed, ...missing]).map((sp: any) => {
            const cleanReviews = (sp.reviews || []).filter((r: any) => r.id !== 'rev-1');
            const count = cleanReviews.length;
            const rating = count > 0
              ? (cleanReviews.reduce((sum: number, r: any) => sum + Number(r.rating || 0), 0) / count).toFixed(1)
              : '';
            return {
              ...sp,
              reviews: cleanReviews,
              reviewCount: count,
              rating
            };
          });
        }
      } catch (e) {}
    }
    return initialSpots;
  });

  // Events created by RADA users/merchants (rada_listings). Live ticketing events live in `externalEvents`.
  const [events, setEvents] = useState<EventItem[]>(() => {
    try { localStorage.removeItem('rada_events'); } catch (e) {} // old cache that still held the mock events
    const saved = localStorage.getItem('rada_events_v2');
    const coverMap = readJSON<Record<string, string>>('rada_user_event_covers_v1', {});
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((e: any) => e && !e.source)
            .map((e: any) => {
              const savedCover = coverMap?.[String(e.id)];
              return !e.img && savedCover ? { ...e, img: savedCover } : e;
            });
        }
      } catch (e) {}
    }
    return initialEvents;
  });

  // Live events from public.external_events (Mookh, Ticketsasa, Tikiti) – never cached locally
  const [externalEvents, setExternalEvents] = useState<EventItem[]>([]);
  const externalLoadedAtRef = useRef(0);
  const loadExternalEvents = useCallback(async (force = false) => {
    if (!force && Date.now() - externalLoadedAtRef.current < 5 * 60 * 1000) return;
    const fetched = await fetchExternalEvents();
    if (fetched) {
      externalLoadedAtRef.current = Date.now();
      setExternalEvents(fetched);
    }
  }, []);
  useEffect(() => {
    loadExternalEvents(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        timer = setTimeout(() => {
          loadExternalEvents().catch((err) => console.warn('External events resume error:', err));
        }, 400);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadExternalEvents]);

  // Everything the UI shows: merchant events first, then live ticketing events (already sorted by start time)
  const allEvents = useMemo(
    () => [...events.filter(e => !e.source || e.isUserCreated), ...externalEvents],
    [events, externalEvents]
  );

  // Load real unclaimed & scraped spots from database/cache and merge with merchant spots
  const unclaimedFeed = useUnclaimedSpots();
  const allMergedSpots = useMemo(
    () => mergeSpots(spots, unclaimedFeed.spots),
    [spots, unclaimedFeed.spots]
  );

  const [statuses, setStatuses] = useState<StatusPost[]>(() => {
    let base: StatusPost[] = initialStatuses;
    base = readJSON<StatusPost[]>('rada_statuses', initialStatuses, Array.isArray);
    // Drop anything older than 12 hours and keep one status per person
    return cleanStatuses(base);
  });

  const [tickets, setTickets] = useState<VaultTicket[]>(() => {
    // Strip the old built-in sample tickets and any stale outing copies from local storage
    return stripLegacyOutingTickets(
      readJSON<VaultTicket[]>('rada_tickets', initialTickets, Array.isArray)
        .filter(t => !LEGACY_SAMPLE_TICKET_IDS.includes(String(t?.id)))
    );
  });

  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContact[]>(() => {
    // Strip the old fake sample contacts (Mom / Best Friend) so SOS never texts numbers the person did not add
    return readJSON<EmergencyContact[]>('rada_contacts', initialContacts, Array.isArray)
      .filter(c => !LEGACY_SAMPLE_CONTACT_IDS.includes(String(c?.id)));
  });

  // Running Offers & Promotions State (loaded exclusively from Supabase rada_listings where kind='offer' & status='published')
  const [offers, setOffers] = useState<BusinessOffer[]>([]);

  // Outings & Public Plans State
  const [outings, setOutings] = useState<OutingPlan[]>(() => {
    return readJSON<OutingPlan[]>('rada_outings_cache', initialOutings, Array.isArray)
      .filter((o: any) => o && !isDemoId(o.id) && !String(o.id).startsWith('showcase-out-'));
  });
  const lastOutingsFetchRef = useRef<number>(0);
  // Demo Mode only: mock hostings + anything created while recording. Never saved to Supabase or the cache.
  const [demoOutings, setDemoOutings] = useState<OutingPlan[]>([]);
  const allOutings = useMemo(
    () => (isDemoMode()
      ? [...demoOutings, ...outings.filter(o => !isDemoId(o.id))]
      : outings),
    [demoOutings, outings, session?.user?.email, isGuestMode]
  );

  const currentVaultUserId = useMemo(
    () => demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined),
    [session?.user?.id, isGuestMode]
  );

  const vaultTickets = useMemo(
    () => mergeOutingsIntoVaultTickets(tickets, allOutings, currentVaultUserId),
    [tickets, allOutings, currentVaultUserId]
  );

  // Spot Ownership Claims & Verification Requests
  const [spotClaims, setSpotClaims] = useState<SpotClaimRequest[]>(() => {
    const saved = localStorage.getItem('rada_spot_claims');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    return initialSpotClaims;
  });

  // Public Business Profile View Modal State
  const [selectedPublicBusiness, setSelectedPublicBusiness] = useState<BusinessAccount | null>(null);

  // Overlays state
  const [activeOverlay, setActiveOverlay] = useState<string | null>(null);
  const [selectedSpotModal, setSelectedSpotModal] = useState<SpotItem | null>(null);
  // Learn which kinds of places this person opens (kept on this phone, used to tailor Home)
  // AND record unique daily view on the RADAA backend for Trending rankings.
  useEffect(() => {
    if (!selectedSpotModal || selectedSpotModal.isOutsidePlace) return;
    try { recordSpotView(selectedSpotModal); } catch { /* never block opening a spot */ }
    void recordSpotViewRpc(selectedSpotModal.id);

    // If opened from a slim RPC summary card (Trending / Your Next Move) that isn't in local spots yet,
    // enrich gallery, hours, phone, coords, and description from unclaimedspots in the background.
    const currentId = String(selectedSpotModal.id);
    if (
      supabase &&
      isSupabaseConfigured &&
      isRadaaSpotId(currentId) &&
      (!selectedSpotModal.images || selectedSpotModal.images.length <= 1) &&
      !selectedSpotModal.openingHours &&
      !selectedSpotModal.phone
    ) {
      const uuid = extractSpotUuid(currentId);
      const cached = allMergedSpots.find(
        (s) => String(s.id) === currentId || extractSpotUuid(s.id) === uuid
      );
      if (cached && (cached.images?.length || cached.openingHours || cached.phone || cached.description)) {
        setSelectedSpotModal((prev) =>
          prev && String(prev.id) === currentId ? { ...cached, ...prev, images: cached.images?.length ? cached.images : prev.images, openingHours: prev.openingHours || cached.openingHours, phone: prev.phone || cached.phone, website: prev.website || cached.website, description: prev.description || cached.description, lat: prev.lat ?? cached.lat, lng: prev.lng ?? cached.lng } : prev
        );
      } else {
        let cancelled = false;
        void (async () => {
          try {
            const { data } = await supabase
              .from('unclaimedspots')
              .select('*')
              .eq('id', uuid)
              .maybeSingle();
            if (cancelled || !data) return;
            const enriched = unclaimedRowToSpot(data) as unknown as Partial<SpotItem>;
            setSelectedSpotModal((prev) =>
              prev && String(prev.id) === currentId
                ? {
                    ...enriched,
                    ...prev,
                    images: enriched.images?.length ? enriched.images : prev.images,
                    openingHours: prev.openingHours || enriched.openingHours,
                    phone: prev.phone || enriched.phone,
                    website: prev.website || enriched.website,
                    instagram: prev.instagram || enriched.instagram,
                    description: prev.description || enriched.description,
                    lat: prev.lat ?? enriched.lat,
                    lng: prev.lng ?? enriched.lng,
                  }
                : prev
            );
          } catch {
            // ignore background spot enrichment failure
          }
        })();
        return () => { cancelled = true; };
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSpotModal?.id, selectedSpotModal?.isOutsidePlace]);
  const [selectedEventModal, setSelectedEventModal] = useState<EventItem | null>(null);
  const [qrPassTitle, setQrPassTitle] = useState<string | null>(null);

  // "View Location" Specific Spot Modal
  const [selectedLocationMapSpot, setSelectedLocationMapSpot] = useState<SpotItem | null>(null);
  const [selectedLocationMapEvent, setSelectedLocationMapEvent] = useState<EventItem | null>(null);

  // Date planning workflow
  const [isPlanDateModalOpen, setIsPlanDateModalOpen] = useState(false);
  const [datePlanningSpot, setDatePlanningSpot] = useState<SpotItem | null>(null);

  // Group creation modal
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);

  // Dedicated View All
  const [viewAllTitle, setViewAllTitle] = useState<string | null>(null);
  const [viewAllCategory, setViewAllCategory] = useState<string | null>(null);

  // Shortcut navigation to a specific chat (e.g. Outing Group Chat)
  const [targetChatId, setTargetChatId] = useState<string | null>(null);

  // Dynamic Header Location: Detected physical location; if unavailable or null, no default fallback is set
  const [currentLocation, setCurrentLocation] = useState<string>(() => {
    return localStorage.getItem('rada_current_location') || '';
  });
  const [isGpsActive, setIsGpsActive] = useState<boolean>(false);

  // Auto-detect physical location on startup
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude } = pos.coords;
          const detected = resolveNearestNeighborhood(latitude, longitude);
          setCurrentLocation(detected);
          localStorage.setItem('rada_current_location', detected);
          setIsGpsActive(true);
        },
        () => {
          // If geolocation is denied or unavailable, do not force a fallback default like "Westlands"
          setIsGpsActive(false);
        },
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
      );
    } else {
      setIsGpsActive(false);
    }
  }, []);

  const handleUpdateLocation = (newLoc: string, isGps: boolean) => {
    setCurrentLocation(newLoc);
    setIsGpsActive(isGps);
    localStorage.setItem('rada_current_location', newLoc);
  };

  // GPS Broadcast
  const [isGpsBroadcasting, setIsGpsBroadcasting] = useState<boolean>(() => readJSON<boolean>('rada_gps_broadcast', false, v => typeof v === 'boolean'));
  useEffect(() => { writeJSON('rada_gps_broadcast', isGpsBroadcasting); }, [isGpsBroadcasting]);

  // Going Events Tracking (Only clickable once; click again to remove count)
  const [goingEventIds, setGoingEventIds] = useState<Array<number | string>>(() => {
    const saved = localStorage.getItem('rada_going_events');
    return saved ? JSON.parse(saved) : [];
  });

  // Current logged in user profile (loads saved profile from localStorage)
  const [currentUserProfile, setCurrentUserProfile] = useState<UserProfile>(() => {
    try {
      const saved = localStorage.getItem('rada_current_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          const rawName = parsed.name;
          const rawUser = parsed.username || (parsed.handle ? parsed.handle.replace(/^@/, '') : '');
          const isLegacy = isLegacyWayneName(rawName) || isLegacyWayneName(rawUser);
          const assignedUser = isLegacy ? generateNewUserName() : sanitizeUsername(rawUser, rawName);
          const assignedName = isLegacy ? assignedUser : sanitizeDisplayName(rawName);
          return {
            ...GUEST_PROFILE,
            ...parsed,
            name: assignedName,
            username: assignedUser,
            handle: `@${assignedUser.replace(/^@/, '')}`,
            avatar: sanitizeAvatarUrl(parsed.avatar),
          };
        }
      }
    } catch (_) {}
    const defaultUser = generateNewUserName();
    return {
      ...GUEST_PROFILE,
      name: defaultUser,
      username: defaultUser,
      handle: `@${defaultUser}`,
      avatar: ''
    };
  });

  // Profile View Modal state (to view anyone's profile and bio)
  const [viewingProfile, setViewingProfile] = useState<UserProfile | null>(null);

  // Unified RADA Toast Dispatcher with 2.5s auto-dismiss and glassmorphism styling
  const showToast = (text: string, options?: ToastOptions) => {
    triggerToast(text, options);
  };

  // Saved Moves / Bookmarked Listings State
  const [savedItems, setSavedItems] = useState<SavedItem[]>(() => {
    const saved = localStorage.getItem('rada_saved_items');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return stripLegacyThrift(parsed);
      } catch (e) {}
    }
    return [
      { id: 1, kind: 'spot', savedAt: new Date().toISOString() },
      { id: 1, kind: 'event', savedAt: new Date().toISOString() }
    ];
  });

  useEffect(() => {
    writeJSONDebounced('rada_saved_items', savedItems);
  }, [savedItems]);

  // Saved Collection Folders State (starts empty; no built-in default folders)
  const [savedFolders, setSavedFolders] = useState<CollectionFolder[]>(() => {
    const saved = localStorage.getItem('rada_saved_folders');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return stripUntouchedDefaultFolders(parsed, savedItems);
      } catch (e) {}
    }
    return [];
  });

  useEffect(() => {
    writeJSONDebounced('rada_saved_folders', savedFolders);
  }, [savedFolders]);

  const handleCreateFolder = (name: string, emoji?: string) => {
    const newFolder: CollectionFolder = {
      id: `f-${Date.now()}`,
      name: name.trim(),
      emoji: emoji || 'folder',
      createdAt: new Date().toISOString()
    };
    setSavedFolders(prev => {
      const updated = [newFolder, ...prev];
      if (session?.user?.id) {
        cloud.syncSavedPlans(session.user.id, savedItems, updated);
      }
      return updated;
    });
  };

  const handleEditFolder = (folderId: string, name: string, emoji: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSavedFolders(prev => {
      const updated = prev.map(f =>
        f.id === folderId ? { ...f, name: trimmed, emoji: emoji || f.emoji || 'folder' } : f
      );
      if (session?.user?.id) {
        cloud.syncSavedPlans(session.user.id, savedItems, updated);
      }
      return updated;
    });
  };

  const handleDeleteFolder = (folderId: string) => {
    const nextFolders = savedFolders.filter(f => f.id !== folderId);
    const nextItems = savedItems.map(item => item.folderId === folderId ? { ...item, folderId: undefined } : item);
    setSavedFolders(nextFolders);
    setSavedItems(nextItems);
    if (session?.user?.id) {
      cloud.syncSavedPlans(session.user.id, nextItems, nextFolders);
    }
  };

  const handleAssignItemFolder = (itemId: string | number, kind: string, folderId: string | undefined) => {
    setSavedItems(prev => {
      const updated = prev.map(item => {
        if (String(item.id) === String(itemId) && item.kind === kind) {
          return { ...item, folderId };
        }
        return item;
      });
      if (session?.user?.id) {
        cloud.syncSavedPlans(session.user.id, updated, savedFolders);
      }
      return updated;
    });
  };

  const fetchedSavedSpotIdsRef = useRef<Set<string>>(new Set());

  const ensureOutsideSpotSaved = useCallback(async (spot: SpotItem): Promise<SpotItem | null> => {
    if (!spot.isOutsidePlace) return spot;
    const res = await persistOutsideSpot(spot);
    if (!res.uuid) {
      triggerToast(res.error || 'Could not save this place yet. Please try again.', { type: 'error' });
      return null;
    }
    const promoted = res.spot;
    setSpots(prev => (prev.some(s => String(s.id) === String(promoted.id)) ? prev : [promoted, ...prev]));
    setSelectedSpotModal(prev => (prev && String(prev.id) === String(spot.id) ? promoted : prev));
    setDatePlanningSpot(prev => (prev && String(prev.id) === String(spot.id) ? promoted : prev));
    return promoted;
  }, []);

  // Hydrate any saved spot UUIDs that aren't in the photo-only feed (e.g., saved outside places)
  useEffect(() => {
    if (!isSupabaseConfigured || savedItems.length === 0) return;
    const loadedIds = new Set(allMergedSpots.map(s => String(s.id).replace(/^unclaimed-/, '')));
    const missingUuids = savedItems
      .filter(si => si.kind === 'spot')
      .map(si => String(si.id).replace(/^unclaimed-/, ''))
      .filter(id => Boolean(cloud.toValidUuid(id)) && !loadedIds.has(id) && !fetchedSavedSpotIdsRef.current.has(id));
    if (missingUuids.length === 0) return;

    missingUuids.forEach(id => fetchedSavedSpotIdsRef.current.add(id));
    let cancelled = false;
    supabase
      .from('unclaimedspots')
      .select('id, name, category, extra_categories, address, neighborhood, latitude, longitude, phone, website, thumbnail, gallery, rating, reviews_count, opening_hours, is_claimed, created_at')
      .in('id', missingUuids)
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data) || data.length === 0) return;
        const rows = data.map((row) => ({
          ...(unclaimedRowToSpot(row) as unknown as SpotItem),
          isSavedOutsideSpot: !row.thumbnail && (!Array.isArray(row.gallery) || row.gallery.length === 0),
        }));
        setSpots(prev => {
          const existing = new Set(prev.map(s => String(s.id).replace(/^unclaimed-/, '')));
          const toAdd = rows.filter(r => !existing.has(String(r.id).replace(/^unclaimed-/, '')));
          return toAdd.length > 0 ? [...toAdd, ...prev] : prev;
        });
      });
    return () => { cancelled = true; };
  }, [savedItems, allMergedSpots]);

  const [saveTarget, setSaveTarget] = useState<SaveTargetInfo | null>(null);

  const handleToggleSave = (item: any, kind: 'spot' | 'event' | 'offer' | 'thrift') => {
    if (!item || item.id === undefined || item.id === null) return;
    if (kind === 'spot' && item.isOutsidePlace) {
      requireAuth('save this spot', async () => {
        const savedSpot = await ensureOutsideSpotSaved(item as SpotItem);
        if (!savedSpot) return;
        const title = savedSpot.title || 'Saved item';
        const subtitle = savedSpot.address || savedSpot.neighborhood || '';
        const image = savedSpot.img || savedSpot.images?.[0] || '';
        setSaveTarget({ item: savedSpot, kind, title, subtitle, image });
      });
      return;
    }
    const title = item.title || item.spotTitle || item.name || 'Saved item';
    const subtitle = item.address || item.neighborhood || item.location || item.businessName || '';
    const image = item.img || item.posterUrl || item.images?.[0] || item.spotImage || '';
    setSaveTarget({ item, kind, title, subtitle, image });
  };

  const handleSaveToFolder = (folderId: string | undefined) => {
    if (!saveTarget) return;
    const { item, kind } = saveTarget;
    const exists = savedItems.some(s => String(s.id) === String(item.id) && s.kind === kind);
    if (!exists) {
      if (kind === 'spot' || kind === 'event') track('save', kind, item.id);
      logPlatformEvent('save');
    }
    setSavedItems(prev => {
      const hasItem = prev.some(s => String(s.id) === String(item.id) && s.kind === kind);
      const updated: SavedItem[] = hasItem
        ? prev.map(s => (String(s.id) === String(item.id) && s.kind === kind ? { ...s, folderId } : s))
        : [{ id: item.id, kind, folderId, savedAt: new Date().toISOString() }, ...prev];
      if (session?.user?.id) {
        cloud.syncSavedPlans(session.user.id, updated, savedFolders);
      }
      return updated;
    });
    const folderName = folderId ? savedFolders.find(f => f.id === folderId)?.name : undefined;
    triggerToast(
      folderName ? `${exists ? 'Moved to' : 'Saved to'} "${folderName}"` : exists ? 'Updated collection' : 'Saved to collection',
      { type: 'success' }
    );
  };

  const handleCreateAndSaveFolder = (name: string, emoji: string) => {
    if (!saveTarget) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const newFolder: CollectionFolder = {
      id: `f-${Date.now()}`,
      name: trimmed,
      emoji: emoji || 'folder',
      createdAt: new Date().toISOString()
    };
    const { item, kind } = saveTarget;
    const exists = savedItems.some(s => String(s.id) === String(item.id) && s.kind === kind);
    if (!exists) {
      if (kind === 'spot' || kind === 'event') track('save', kind, item.id);
      logPlatformEvent('save');
    }
    const nextFolders = [newFolder, ...savedFolders];
    const nextItems: SavedItem[] = exists
      ? savedItems.map(s => (String(s.id) === String(item.id) && s.kind === kind ? { ...s, folderId: newFolder.id } : s))
      : [{ id: item.id, kind, folderId: newFolder.id, savedAt: new Date().toISOString() }, ...savedItems];
    setSavedFolders(nextFolders);
    setSavedItems(nextItems);
    if (session?.user?.id) {
      cloud.syncSavedPlans(session.user.id, nextItems, nextFolders);
    }
    triggerToast(`Saved to "${trimmed}"`, { type: 'success' });
  };

  const handleRemoveFromSavedTarget = () => {
    if (!saveTarget) return;
    const { item, kind } = saveTarget;
    setSavedItems(prev => {
      const updated = prev.filter(s => !(String(s.id) === String(item.id) && s.kind === kind));
      if (session?.user?.id) {
        cloud.syncSavedPlans(session.user.id, updated, savedFolders);
      }
      return updated;
    });
    triggerToast('Removed from saved items', { type: 'info' });
  };

  // Restore saved plans from Supabase on session start
  useEffect(() => {
    if (session?.user?.id && isSupabaseConfigured) {
      cloud.fetchSavedPlans(session.user.id).then(res => {
        const activeItems = (res.savedItems && res.savedItems.length > 0)
          ? stripLegacyThrift(res.savedItems)
          : savedItems;
        if (res.savedItems && res.savedItems.length > 0) {
          setSavedItems(activeItems);
        }
        if (Array.isArray(res.savedFolders)) {
          setSavedFolders(stripUntouchedDefaultFolders(res.savedFolders, activeItems));
        }
      }).catch(err => {
        console.warn('Could not restore saved plans from Supabase:', err);
      });
    }
  }, [session]);

  const refreshOutings = useCallback(async (force = false) => {
    if (!force && Date.now() - lastOutingsFetchRef.current < 2000) return;
    try {
      const res = await cloud.fetchOutings();
      lastOutingsFetchRef.current = Date.now();
      if (res !== null) {
        setOutings(res);
      }
    } catch (err) {
      console.warn('Could not restore outings from Supabase:', err);
    }
  }, []);

  // Initialize staging content layer strictly when VITE_APP_ENV=staging
  useEffect(() => {
    if (!isStagingEnv()) return;
    setStagingAuthTokenProvider(async () => {
      if (!supabase) return null;
      const { data } = await supabase.auth.getSession();
      return data?.session?.access_token ?? null;
    });
    void loadStagingStore(true).then((snap) => {
      if (snap.mode === 'error' && snap.error) {
        triggerToast(`Staging store unavailable: ${snap.error}`, { type: 'error' });
      }
    });
    const onUpdated = () => {
      void refreshOutings(true);
    };
    window.addEventListener(STAGING_CONTENT_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(STAGING_CONTENT_UPDATED_EVENT, onUpdated);
    };
  }, [refreshOutings]);

  // Restore outings and subscribe to live updates (approvals, revocations, date edits)
  useEffect(() => {
    void refreshOutings(true);
    if (!session?.user?.id || isGuestMode || isDemoMode()) return;
    return cloud.subscribeOutings(() => {
      void refreshOutings(true);
    });
  }, [session?.user?.id, isGuestMode, refreshOutings]);

  // Refresh outings when switching into Outings, Vault, or Socials so cross-account updates appear immediately
  useEffect(() => {
    if (isDemoMode()) return;
    if (paneTab === 'vault' || paneTab === 'outings' || paneTab === 'socials') {
      void refreshOutings(false);
    }
  }, [paneTab, refreshOutings]);

  const handleCreateOuting = async (newPlan: OutingPlan) => {
    if (isDemoMode()) {
      setDemoOutings(prev => [{ ...newPlan, id: newPlan.id.startsWith('demo-') ? newPlan.id : `demo-new-${newPlan.id}` }, ...prev]);
      return;
    }
    setOutings(prev => [newPlan, ...prev.filter(o => o.id !== newPlan.id)]);
    const res = await cloud.createOuting(newPlan);
    if (!res.error) logPlatformEvent('outing_host');
    if (res.error) {
      // Not saved online: take it back off the list instead of pretending it worked
      setOutings(prev => prev.filter(o => o.id !== newPlan.id));
      writeJSON('rada_outings_cache', outings.filter(o => o.id !== newPlan.id));
      // Let the Outings screen react: a plan limit gets an upgrade prompt, anything else an honest error
      if (res.limit) throw new cloud.OutingLimitError(res.limit, res.error);
      throw new Error("Your hosting couldn't be saved. Please try again.");
    }
  };

  const handleRequestJoin = async (outingId: string, attendee: OutingAttendee): Promise<boolean> => {
    if (isDemoMode() && isDemoId(outingId)) {
      setDemoOutings(prev => applyOptimisticJoinRequest(prev, outingId, attendee).updated);
      return true;
    }

    const matched = outings.find(o => o.id === outingId);
    let previousOuting: OutingPlan | null = matched ? cloneOutingSnapshot(matched) : null;

    setOutings(prev => {
      const { updated, previousOuting: snap } = applyOptimisticJoinRequest(prev, outingId, attendee);
      if (snap) previousOuting = snap;
      writeJSON('rada_outings_cache', updated);
      return updated;
    });

    const res = await cloud.requestJoinOuting(outingId, attendee);
    if (res.error) {
      setOutings(prev => {
        const restored = rollbackOutingSnapshot(prev, outingId, previousOuting, attendee.id);
        writeJSON('rada_outings_cache', restored);
        return restored;
      });
      showToast(
        formatOutingActionError(res.error, "Your request couldn't be sent. Please try again."),
        { type: 'error' }
      );
      return false;
    }
    return true;
  };

  const handleUpdateAttendeeStatus = async (
    outingId: string,
    attendeeId: string,
    status: 'approved' | 'declined'
  ): Promise<boolean> => {
    if (isDemoMode() && isDemoId(outingId)) {
      setDemoOutings(prev => applyOptimisticAttendeeStatus(prev, outingId, attendeeId, status).updated);
      if (status === 'approved') await socials.openOutingChat(outingId);
      return true;
    }

    const matched = outings.find(o => o.id === outingId);
    let previousOuting: OutingPlan | null = matched ? cloneOutingSnapshot(matched) : null;
    const matchedAtt = matched?.attendees?.find(a => a.id === attendeeId);
    let previousAttendee: OutingAttendee | null = matchedAtt ? { ...matchedAtt } : null;

    setOutings(prev => {
      const {
        updated,
        previousOuting: snap,
        previousAttendee: attSnap,
      } = applyOptimisticAttendeeStatus(prev, outingId, attendeeId, status);
      if (snap) previousOuting = snap;
      if (attSnap) previousAttendee = attSnap;
      writeJSON('rada_outings_cache', updated);
      return updated;
    });

    // Supabase update for outing_attendees status
    const upd = await cloud.updateOutingAttendeeStatus(attendeeId, status);
    if (upd.error) {
      setOutings(prev => {
        const restored = rollbackAttendeeStatusUpdate(
          prev,
          outingId,
          attendeeId,
          previousAttendee,
          previousOuting
        );
        writeJSON('rada_outings_cache', restored);
        return restored;
      });
      showToast(
        formatOutingActionError(upd.error, "That request couldn't be updated. Please try again."),
        { type: 'error' }
      );
      return false;
    }

    if (status === 'approved' && upd.status === 'awaiting_payment') {
      setOutings(prev => {
        const updatedList = prev.map(o => {
          if (o.id !== outingId) return o;
          const atts = (o.attendees || []).map(a => a.id === attendeeId ? { ...a, status: 'approved' as const } : a);
          return { ...o, attendees: atts, currentAttendeesCount: atts.filter(a => a.status === 'joined' || a.status === 'approved').length + 1 };
        });
        writeJSON('rada_outings_cache', updatedList);
        return updatedList;
      });
      const res = await socials.openOutingChat(outingId);
      if (res.error) showToast('Approved, but the group chat could not be set up: ' + res.error, { type: 'error' });
      else showToast('Approved!');
      return true;
    }

    // If approved, automatically create / link temporary Group Chat and add host + confirmed members
    if (status === 'approved') {
      const res = await socials.openOutingChat(outingId);
      if (res.error) showToast('Approved, but the group chat could not be set up: ' + res.error, { type: 'error' });
    }
    return true;
  };

  const handleLeaveOuting = async (outingId: string, attendeeId: string) => {
    const uid = demoAwareUserId(session?.user?.id);
    if (isDemoMode() && isDemoId(outingId)) {
      setDemoOutings(prev => prev.map(o => {
        if (o.id !== outingId) return o;
        const atts = (o.attendees || []).filter(
          a => a.id !== attendeeId && (!uid || a.userId !== uid)
        );
        return {
          ...o,
          attendees: atts,
          currentAttendeesCount: atts.filter(a => a.status === 'joined' || a.status === 'approved').length + 1,
        };
      }));
      showToast('You left this outing.');
      return;
    }

    const previousAttendees = outings.find(o => o.id === outingId)?.attendees;
    setOutings(prev => {
      const updatedList = prev.map(o => {
        if (o.id !== outingId) return o;
        const atts = (o.attendees || []).filter(
          a => a.id !== attendeeId && (!uid || a.userId !== uid)
        );
        return {
          ...o,
          attendees: atts,
          currentAttendeesCount: atts.filter(a => a.status === 'joined' || a.status === 'approved').length + 1,
        };
      });
      writeJSON('rada_outings_cache', updatedList);
      return updatedList;
    });

    const res = await cloud.leaveOuting(outingId, attendeeId, session?.user?.id);
    if (res.error) {
      if (previousAttendees) {
        const restoreAtts = previousAttendees;
        setOutings(prev => {
          const restored = prev.map(o => {
            if (o.id !== outingId) return o;
            return {
              ...o,
              attendees: restoreAtts,
              currentAttendeesCount: restoreAtts.filter(a => a.status === 'joined' || a.status === 'approved').length + 1,
            };
          });
          writeJSON('rada_outings_cache', restored);
          return restored;
        });
      }
      showToast("Couldn't leave this outing. Please try again.", { type: 'error' });
      return;
    }

    socials.refresh().catch(() => {});
    showToast('You left this outing.');
  };

  const handleRevokeOutingAttendee = async (
    outingId: string,
    attendeeUserId: string
  ): Promise<void> => {
    if (isDemoMode() && isDemoId(outingId)) {
      setDemoOutings(prev =>
        prev.map(o => (o.id === outingId ? applyRevokedAttendeeToOuting(o, attendeeUserId) : o))
      );
      showToast('Approval revoked.');
      return;
    }

    await cloud.revokeOutingAttendee(outingId, attendeeUserId);

    setOutings(prev => {
      const updatedList = prev.map(o =>
        o.id === outingId ? applyRevokedAttendeeToOuting(o, attendeeUserId) : o
      );
      writeJSON('rada_outings_cache', updatedList);
      return updatedList;
    });

    await socials.refresh().catch(() => {});
    cloud.fetchOutings().then(res => {
      if (res !== null) setOutings(res);
    }).catch(() => {});
    showToast('Approval revoked.');
  };

  const handleUpdateOuting = async (
    original: OutingPlan,
    draft: UpdateOutingDraft,
    fallbackSpot?: SpotItem | null
  ): Promise<OutingPlan> => {
    const params = buildUpdateOutingPayload(original, draft);
    if (!params) return original;

    if (isDemoMode() && isDemoId(original.id)) {
      const updatedDemo = mapUpdatedOutingResponse(null, original, fallbackSpot, draft);
      setDemoOutings(prev => prev.map(o => (o.id === original.id ? updatedDemo : o)));
      showToast('Outing updated.');
      return updatedDemo;
    }

    const rpcData = await cloud.updateOuting(params);
    const updatedOuting = mapUpdatedOutingResponse(rpcData, original, fallbackSpot, draft);

    setOutings(prev => {
      const updatedList = prev.map(o => (o.id === original.id ? updatedOuting : o));
      writeJSON('rada_outings_cache', updatedList);
      return updatedList;
    });

    socials.refresh().catch(() => {});
    showToast('Outing updated.');
    return updatedOuting;
  };

  const handleDeleteOuting = async (outingId: string): Promise<void> => {
    if (isDemoMode() && isDemoId(outingId)) {
      setDemoOutings(prev => prev.filter(o => o.id !== outingId));
      showToast('Outing deleted.');
      return;
    }

    await cloud.deleteOuting(outingId);

    setOutings(prev => {
      const updatedList = prev.filter(o => o.id !== outingId);
      writeJSON('rada_outings_cache', updatedList);
      return updatedList;
    });

    if (targetChatId === `grp-outing-${outingId}`) {
      setTargetChatId(null);
    }

    await socials.refresh().catch(() => {});
    cloud.fetchOutings().then(res => {
      if (res !== null) setOutings(res);
    }).catch(() => {});
    showToast('Outing deleted.');
  };

  const handleOpenOutingChat = async (outing: OutingPlan) => {
    const isHost = Boolean(session?.user?.id) && outing.hostId === session.user.id;
    // Only the host can unlock the chat; approved guests are added automatically and just need a refresh
    const res = isHost ? await socials.openOutingChat(outing.id) : (await socials.refresh(), { id: `grp-outing-${outing.id}`, error: null as string | null });
    if (res.error) {
      showToast(res.error, { type: 'error' });
      return;
    }
    setTargetChatId(`grp-outing-${outing.id}`);
    navigateToTab('socials');
  };

  // Seamless Calendar Routing
  const handleNavigateToCalendar = (dateStr?: string, eventId?: number | string) => {
    if (normalizeNavTab(activeTabRef.current) === 'spots') {
      lastSpotsScrollPosRef.current = window.scrollY;
    }
    setSelectedSpotModal(null);
    setSelectedEventModal(null);
    setActiveOverlay(null);
    setIsSavedModalOpen(false);
    setSelectedPublicBusiness(null);
    setViewingProfile(null);
    setIsProfilePageOpen(false);
    setCalendarTargetDate(dateStr || null);
    setCalendarTargetEventId(eventId || null);
    navigateToTab('calendar');
  };

  // Smooth back navigation to Spots feed without losing scroll position or filters
  const handleBackToSpots = () => {
    const stack = tabHistoryRef.current;
    if (stack.length >= 2 && stack[stack.length - 1] === 'calendar' && stack[stack.length - 2] === 'spots') {
      tabHistoryRef.current = stack.slice(0, -1);
      activeTabRef.current = 'spots';
      historyDepthRef.current = Math.max(1, historyDepthRef.current - 1);
      setActiveTab('spots');
      restoreTabScroll('spots', 'calendar');
      if (!modalHistoryPushedRef.current) {
        triggerProgrammaticBack();
      }
      return;
    }
    navigateToTab('spots', { preserveScroll: true });
    restoreTabScroll('spots', 'calendar');
  };

  const handleCloseSpotModal = () => {
    setSelectedSpotModal(null);
    const pos = lastSpotsScrollPosRef.current;
    if (pos > 0 && activeTab === 'spots') {
      requestAnimationFrame(() => {
        window.scrollTo({ top: pos, behavior: 'instant' });
      });
    }
  };

  const handleCloseEventModal = () => {
    setSelectedEventModal(null);
    const pos = lastSpotsScrollPosRef.current;
    if (pos > 0 && activeTab === 'spots') {
      requestAnimationFrame(() => {
        window.scrollTo({ top: pos, behavior: 'instant' });
      });
    }
  };



  const persistStatusesCache = useCallback((list: StatusPost[]) => {
    writeJSON('rada_statuses', list.filter(s => !isDemoId(s.id) && !String(s.id).startsWith('demo-st-')));
  }, []);

  const applyRemoteStatuses = useCallback((remoteStatuses: StatusPost[] | null) => {
    if (!remoteStatuses) return;
    setStatuses(prev => {
      const next = cleanStatuses(mergeRemoteStatuses(remoteStatuses, prev, initialStatuses));
      persistStatusesCache(next);
      return next;
    });
  }, [persistStatusesCache]);

  const handleContentModerated = useCallback(
    (event: { action: 'takedown' | 'restore'; kind: ModeratedContentKind; id: string }) => {
      if (event.action === 'takedown') {
        setStatuses(prev => {
          const next = cleanStatuses(
            removeModeratedStatusContent(prev, { kind: event.kind, id: event.id })
          );
          persistStatusesCache(next);
          return next;
        });
      }
      cloud.fetchStatuses()
        .then(remoteStatuses => {
          applyRemoteStatuses(remoteStatuses);
        })
        .catch(() => {});
    },
    [applyRemoteStatuses, persistStatusesCache]
  );

  const handleRefreshFeed = async () => {
    try {
      const [remoteSpots, remoteEvents, remoteOffers, remoteStatuses] = await Promise.all([
        cloud.fetchSpots(),
        cloud.fetchEvents(),
        cloud.fetchPublishedOffers(),
        cloud.fetchStatuses()
      ]);
      if (remoteSpots && remoteSpots.length > 0) setSpots(stripMockSpots(remoteSpots));
      if (remoteEvents && remoteEvents.length > 0) setEvents(remoteEvents.filter((e: any) => !e.source));
      loadExternalEvents(true);
      if (remoteOffers !== null) setOffers(remoteOffers);
      applyRemoteStatuses(remoteStatuses);
    } catch (e) {
      console.warn('Feed refresh completed with cached data');
    }
  };

  // Explicit refresh (header refresh icon). No pull-down gesture anywhere in the app.
  const handleHeaderRefresh = () => {
    if (isSupabaseConfigured && session?.user?.id) {
      void verifySessionConsent(session, {
        background: legalConsentStatusRef.current === 'accepted',
        force: true,
      });
    }
    loadExternalEvents(true);
    setStatuses(prev => cleanStatuses(prev));
    syncRef.current?.();
    void refreshOutings(true);
  };

  // Modals state for Account Settings and Saved Items
  const [isSavedModalOpen, setIsSavedModalOpen] = useState(false);
  const [isProfilePageOpen, setIsProfilePageOpen] = useState(false);
  // Profile page is loaded into state (not React.lazy) so it always appears the moment its code arrives.
  const [ProfilePageComp, setProfilePageComp] = useState<React.ComponentType<any> | null>(null);
  useEffect(() => {
    if (!isProfilePageOpen || ProfilePageComp) return;
    let off = false;
    retryImport(() => import('./components/ProfilePage.tsx'), 3, 500)
      .then((m) => {
        if (off) return;
        if (!m?.ProfilePage) throw new Error('ProfilePage export missing');
        setProfilePageComp(() => m.ProfilePage);
      })
      .catch(() => {
        if (off) return;
        showToast('Could not load profile. Check your connection and try again.', { type: 'error' });
        setIsProfilePageOpen(false);
      });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isProfilePageOpen, ProfilePageComp]);

  // Sync state to localStorage
  useEffect(() => {
    writeJSONDebounced('rada_businesses', businesses.filter(b => !isDemoId(b.id)), { stripImages: true });
  }, [businesses]);

  useEffect(() => {
    writeJSONDebounced('rada_spots', spots, { stripImages: true });
  }, [spots]);

  useEffect(() => {
    // only user/merchant-created events are cached; live ticketing events always come from Supabase
    writeJSONDebounced('rada_events_v2', events.filter(e => !e.source), { stripImages: true });
  }, [events]);

  // Publish public snapshot of user's saved collections so friends & community can browse them on profiles
  useEffect(() => {
    const uid = session?.user?.id || currentUserProfile?.id || 'guest';
    const t = window.setTimeout(() => {
      const snap = buildPublicCollectionSnapshot({
        userId: uid,
        savedItems,
        savedFolders,
        spots: allMergedSpots,
        events: allEvents,
        offers,
      });
      publishMyPublicCollections(snap).catch(() => {});
    }, 450);
    return () => window.clearTimeout(t);
  }, [session?.user?.id, currentUserProfile?.id, savedItems, savedFolders, allMergedSpots, allEvents, offers]);

  // The old Luku/thrift cache is no longer used
  useEffect(() => {
    localStorage.removeItem('rada_thrift');
  }, []);

  useEffect(() => {
    writeJSONDebounced('rada_statuses', statuses.filter(s => !isDemoId(s.id) && !String(s.id).startsWith('demo-st-')));
  }, [statuses]);

  // Status lifecycle: every minute, and when the app comes back to the foreground,
  // remove statuses older than 12 hours, refresh the "x ago" labels, and drop newly hidden items
  useEffect(() => {
    let lastRemoteCheck = 0;
    const tick = (refreshRemote = false) => {
      try {
        setStatuses(prev => cleanStatuses(prev));
      } catch (err) {
        console.warn('Status tick error:', err);
      }
      if (refreshRemote && isSupabaseConfigured) {
        const now = Date.now();
        if (now - lastRemoteCheck >= 10_000) {
          lastRemoteCheck = now;
          cloud.fetchStatuses()
            .then(remoteStatuses => {
              applyRemoteStatuses(remoteStatuses);
            })
            .catch(() => {});
        }
      }
    };
    const id = window.setInterval(() => tick(false), 60_000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        timer = setTimeout(() => tick(true), 250);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyRemoteStatuses]);

  useEffect(() => {
    writeJSONDebounced('rada_tickets', tickets.filter(t => !String(t.id).startsWith('demo-')));
  }, [tickets]);

  // Chats and group chats now live in Supabase (shared between people and devices).
  // The old on-device demo chats are discarded once.
  useEffect(() => {
    try { localStorage.removeItem('rada_conversations'); localStorage.removeItem('rada_pending_requests'); localStorage.removeItem('rada_sent_requests'); } catch {}
  }, []);
  const socials = useSocialsCloud(
    demoAwareUserId(session?.user?.id && !isGuestMode && !isConsentBlocked ? session.user.id : undefined),
    currentUserProfile?.handle || ''
  );
  const conversations = socials.conversations;
  const unreadChatCount = useUnreadChatCount();

  // Keep PWA app icon badge synced with unread chats
  useEffect(() => {
    syncAppBadgeCount(unreadChatCount).catch(() => {});
  }, [unreadChatCount]);

  // Trigger a PWA notification when a brand-new incoming message arrives while hidden or away from socials
  const seenChatMsgsRef = useRef<Map<string, string>>(new Map());
  const chatWatcherInitRef = useRef(false);
  useEffect(() => {
    if (!socials.loaded) return;
    if (!chatWatcherInitRef.current) {
      conversations.forEach((c) => {
        const last = c.messages?.[c.messages.length - 1];
        if (last) seenChatMsgsRef.current.set(c.id, String(last.id));
      });
      chatWatcherInitRef.current = true;
      return;
    }
    for (const c of conversations) {
      const last = c.messages?.[c.messages.length - 1];
      if (!last) continue;
      const prevId = seenChatMsgsRef.current.get(c.id);
      seenChatMsgsRef.current.set(c.id, String(last.id));
      if (prevId && prevId !== String(last.id) && last.sender === 'them') {
        const away = document.visibilityState === 'hidden' || activeTabRef.current !== 'socials';
        if (away) {
          showPwaNotification({
            id: `chat-${c.id}-${last.id}`,
            title: c.name || 'New message on RADAA',
            body: last.text || 'Sent you a message',
            tag: `rada-chat-${c.id}`,
            url: '/?tab=socials',
            data: { tab: 'socials', chatId: c.id },
          }).catch(() => {});
        }
      }
    }
  }, [conversations, socials.loaded]);

  // Handle Service Worker / PWA notification click navigation inside the app
  useEffect(() => {
    const handleNotifAction = (payload: any) => {
      if (!payload) return;
      const rawTab = typeof payload.tab === 'string' ? payload.tab : '';
      const urlStr = typeof payload.url === 'string' ? payload.url : '';
      let targetTab = rawTab;
      let targetChat = typeof payload.chatId === 'string' ? payload.chatId : '';
      if (!targetTab && urlStr) {
        try {
          const parsed = new URL(urlStr, window.location.origin);
          targetTab = parsed.searchParams.get('tab') || '';
          if (!targetChat) targetChat = parsed.searchParams.get('chat') || '';
        } catch {}
      }
      if (targetChat) {
        setTargetChatId(targetChat);
        navigateToTab('socials');
        return;
      }
      if (targetTab) {
        navigateToTab(targetTab);
      }
    };

    const onCustom = (e: Event) => handleNotifAction((e as CustomEvent).detail);
    const onSwMessage = (e: MessageEvent) => {
      if (e.data?.type === 'rada:notification-click') {
        handleNotifAction(e.data.payload);
      }
    };
    window.addEventListener('rada:notification-click', onCustom);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    return () => {
      window.removeEventListener('rada:notification-click', onCustom);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [navigateToTab]);

  // Demo Mode: seed mock hostings once signed in (re-seeds only if your profile changes; anything you create is kept)
  const demoUid = demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined);
  useEffect(() => {
    if (!isDemoMode() || !demoUid) return;
    const seed = buildDemoOutings(demoUid, {
      name: currentUserProfile?.name || 'You',
      handle: currentUserProfile?.handle || '@you',
      avatar: currentUserProfile?.avatar || '',
    });
    setDemoOutings(prev => [...seed.filter(o => !!(o.spotImage && String(o.spotImage).trim())), ...prev.filter(o => !/^demo-out-\d+$/.test(String(o.id)) && !String(o.id).startsWith('demo-past-') && !String(o.id).startsWith('showcase-out-'))]);
  }, [demoUid, session?.user?.email, currentUserProfile?.handle, currentUserProfile?.name, currentUserProfile?.avatar]);

  // Demo Mode: saved plans in the Vault (never saved to the device)
  useEffect(() => {
    if (!isDemoMode() || !demoUid) return;
    setTickets(prev => [...buildDemoVaultTickets(), ...prev.filter(t => !String(t.id).startsWith('demo-vault-'))]);
  }, [demoUid]);

  const [planDateChatId, setPlanDateChatId] = useState<string | null>(null);

  useEffect(() => {
    writeJSONDebounced('rada_contacts', emergencyContacts);
  }, [emergencyContacts]);

  useEffect(() => {
    writeJSONDebounced('rada_going_events', goingEventIds);
  }, [goingEventIds]);

  useEffect(() => {
    if (session?.user?.id && !isGuestMode) {
      localStorage.setItem('rada_current_user', JSON.stringify(currentUserProfile));
    }
  }, [currentUserProfile, session, isGuestMode]);

  useEffect(() => {
    try { localStorage.removeItem('rada_offers'); } catch {}
  }, []);

  useEffect(() => {
    writeJSONDebounced('rada_spot_claims', spotClaims);
  }, [spotClaims]);

  // Hardware Back Button Protection (Mobile Back Button does not close/exit the app)
  const isAnyModalOpen = Boolean(
    isAuthModalOpen ||
    isProfilePageOpen ||
    isSavedModalOpen ||
    isAdminOpen ||
    viewingProfile ||
    selectedPublicBusiness ||
    selectedLocationMapSpot ||
    selectedLocationMapEvent ||
    qrPassTitle ||
    isPlanDateModalOpen ||
    isCreateGroupOpen ||
    viewAllTitle ||
    selectedSpotModal ||
    selectedEventModal ||
    activeOverlay ||
    isSuggestSpotModalOpen ||
    isCreateEventOpen ||
    Boolean(saveTarget)
  );

  // Swipe left/right on the main content to move between tabs (blocked while any modal / full-screen view is open).
  useTabSwipe(mainRef, { enabled: !authLoading && !isConsentBlocked && !isAnyModalOpen, activeTab, onChange: changeTab });

  const lastBackPressRef = useRef<number>(0);
  const prevModalOpenRef = useRef<boolean>(false);
  const isExitingRef = useRef<boolean>(false);
  const backStateRef = useRef({
    isAnyModalOpen: false,
    activeTab: 'home',
    closeTopModals: () => {},
    restoreTabScroll: (_tab: string, _poppedFrom: string | null) => {},
    setActiveTab: (_t: string) => {},
    showToast: (_m: string) => {},
  });
  backStateRef.current = {
    isAnyModalOpen,
    activeTab,
    closeTopModals: () => {
      if (isAuthModalOpen && !needsGoogleConsent && !isConsentBlocked) setIsAuthModalOpen(false);
      if (isProfilePageOpen) setIsProfilePageOpen(false);
      if (isSavedModalOpen) setIsSavedModalOpen(false);
      if (isAdminOpen) setIsAdminOpen(false);
      if (viewingProfile) setViewingProfile(null);
      if (selectedPublicBusiness) setSelectedPublicBusiness(null);
      if (selectedLocationMapSpot) setSelectedLocationMapSpot(null);
      if (selectedLocationMapEvent) setSelectedLocationMapEvent(null);
      if (qrPassTitle) setQrPassTitle(null);
      if (isPlanDateModalOpen) {
        setIsPlanDateModalOpen(false);
        setDatePlanningSpot(null);
      }
      if (isCreateGroupOpen) setIsCreateGroupOpen(false);
      if (viewAllTitle) {
        setViewAllTitle(null);
        setViewAllCategory(null);
      }
      if (selectedSpotModal) handleCloseSpotModal();
      if (selectedEventModal) handleCloseEventModal();
      if (activeOverlay) setActiveOverlay(null);
      if (isSuggestSpotModalOpen) setIsSuggestSpotModalOpen(false);
      if (isCreateEventOpen) {
        setIsCreateEventOpen(false);
        setEditingEvent(null);
      }
      if (saveTarget) setSaveTarget(null);
    },
    restoreTabScroll,
    setActiveTab,
    showToast,
  };

  useEffect(() => {
    // Anchor base history state on app startup: [guard(0), home(1), ...deepLinkTab]
    const initialStack = tabHistoryRef.current;
    if (!window.history.state || !window.history.state.radaApp) {
      window.history.replaceState({ radaApp: true, guard: true, depth: 0 } satisfies RadaHistoryState, '');
      initialStack.forEach((tab, idx) => {
        window.history.pushState(
          { radaApp: true, tab, depth: idx + 1 } satisfies RadaHistoryState,
          ''
        );
      });
      historyDepthRef.current = initialStack.length;
    }

    const performBackStep = (state: RadaHistoryState | null) => {
      if (isExitingRef.current) return;

      const cur = backStateRef.current;

      // 1. If any modal or overlay is open, dismiss it and stay on the current tab
      if (cur.isAnyModalOpen) {
        modalHistoryPushedRef.current = false;
        pendingTabHistoryReplaceRef.current = null;
        if (typeof state?.depth === 'number') {
          historyDepthRef.current = state.depth;
        }
        cur.closeTopModals();
        return;
      }

      // 2. Handle browser Forward navigation cleanly if state depth advanced
      if (
        state?.radaApp &&
        typeof state.depth === 'number' &&
        state.depth > historyDepthRef.current &&
        state.tab &&
        !state.guard &&
        !state.modal
      ) {
        const next = pushTabToStack(tabHistoryRef.current, state.tab);
        tabHistoryRef.current = next.stack;
        historyDepthRef.current = state.depth;
        activeTabRef.current = next.tab;
        cur.setActiveTab(next.tab);
        return;
      }

      // 3. Go back to the previous visited tab in the stack
      if (tabHistoryRef.current.length > 1) {
        const { stack, targetTab, poppedFrom } = popTabFromStack(tabHistoryRef.current, state);
        if (targetTab) {
          tabHistoryRef.current = stack;
          historyDepthRef.current =
            typeof state?.depth === 'number'
              ? state.depth
              : Math.max(1, historyDepthRef.current - 1);

          // If the mobile browser skipped intermediate entries directly to the guard, re-anchor the target tab
          if (state?.guard) {
            historyDepthRef.current += 1;
            window.history.pushState(
              { radaApp: true, tab: targetTab, depth: historyDepthRef.current } satisfies RadaHistoryState,
              ''
            );
          }

          activeTabRef.current = targetTab;
          cur.setActiveTab(targetTab);
          cur.restoreTabScroll(targetTab, poppedFrom);
          return;
        }
      }

      // 4. Safety fallback if somehow on a non-home root tab
      if (normalizeNavTab(cur.activeTab) !== 'home') {
        tabHistoryRef.current = ['home'];
        activeTabRef.current = 'home';
        cur.setActiveTab('home');
        if (state?.guard) {
          historyDepthRef.current = 1;
          window.history.pushState(
            { radaApp: true, tab: 'home', depth: 1 } satisfies RadaHistoryState,
            ''
          );
        }
        return;
      }

      // 5. User is on root home feed with no modals or previous tabs left:
      // Prevent accidental exit via double-press confirmation
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        isExitingRef.current = true;
        try {
          const appPlugin = (window as any).Capacitor?.Plugins?.App;
          if (appPlugin?.exitApp) { appPlugin.exitApp(); return; }
        } catch (_) {}
        window.history.back();
        try {
          window.close();
        } catch (_) {}
        return;
      }

      lastBackPressRef.current = now;
      cur.showToast('Press Back again to exit RADAA');
      historyDepthRef.current = 1;
      window.history.pushState(
        { radaApp: true, tab: 'home', depth: 1 } satisfies RadaHistoryState,
        ''
      );
    };

    const handlePopState = (e: PopStateEvent) => {
      if (isProgrammaticBackRef.current) {
        isProgrammaticBackRef.current = false;
        if (programmaticBackTimerRef.current) {
          window.clearTimeout(programmaticBackTimerRef.current);
          programmaticBackTimerRef.current = null;
        }
        return;
      }
      performBackStep((e.state as RadaHistoryState | null) ?? null);
    };

    window.addEventListener('popstate', handlePopState);

    // Capacitor Android native hardware back button support
    let capHandle: any = null;
    let capDisposed = false;
    try {
      const appPlugin = (window as any).Capacitor?.Plugins?.App;
      if (appPlugin?.addListener) {
        const res = appPlugin.addListener('backButton', (ev: { canGoBack?: boolean }) => {
          if (ev?.canGoBack) {
            window.history.back();
          } else {
            performBackStep(null);
          }
        });
        if (res && typeof res.then === 'function') {
          res.then((h: any) => {
            if (capDisposed) h?.remove?.();
            else capHandle = h;
          }).catch(() => {});
        } else {
          capHandle = res;
        }
      }
    } catch (_) {}

    return () => {
      window.removeEventListener('popstate', handlePopState);
      capDisposed = true;
      try { capHandle?.remove?.(); } catch (_) {}
      if (programmaticBackTimerRef.current) {
        window.clearTimeout(programmaticBackTimerRef.current);
        programmaticBackTimerRef.current = null;
      }
    };
  }, []);

  // Once the user leaves the Outings tab, clear the shared-link parameters from the address bar
  useEffect(() => {
    if (activeTab === 'outings' || isConsentBlocked) return;
    try {
      const params = new URLSearchParams(window.location.search);
      if (!params.has('tab') && !params.has('outing')) return;
      params.delete('tab');
      params.delete('outing');
      const qs = params.toString();
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
      );
    } catch (_) {}
  }, [activeTab]);

  // When any modal opens, push a history entry.
  // When closed through its UI (not by back), clean up or convert its history entry.
  useEffect(() => {
    if (isAnyModalOpen) {
      if (!prevModalOpenRef.current) {
        historyDepthRef.current += 1;
        window.history.pushState(
          { radaApp: true, modal: true, depth: historyDepthRef.current } satisfies RadaHistoryState,
          ''
        );
        modalHistoryPushedRef.current = true;
      }
    } else {
      if (prevModalOpenRef.current && modalHistoryPushedRef.current) {
        modalHistoryPushedRef.current = false;
        const pendingTab = pendingTabHistoryReplaceRef.current;
        pendingTabHistoryReplaceRef.current = null;
        if (pendingTab) {
          window.history.replaceState(
            { radaApp: true, tab: pendingTab, depth: historyDepthRef.current } satisfies RadaHistoryState,
            ''
          );
        } else {
          // Modal was closed through UI (not via back button)
          historyDepthRef.current = Math.max(1, historyDepthRef.current - 1);
          triggerProgrammaticBack();
        }
      }
    }
    prevModalOpenRef.current = isAnyModalOpen;
  }, [isAnyModalOpen, triggerProgrammaticBack]);

  // ---------------------------------------------------------------
  // CLOUD SYNC (Supabase): businesses + listings are shared across devices
  // ---------------------------------------------------------------
  // Guests have NO identity: currentUserId is '' until someone signs in, so every
  // `if (currentUserId)` cloud write is skipped for guests (browse-only, no Supabase writes).
  useEffect(() => {
    try { localStorage.removeItem('rada_local_user_id'); } catch { /* storage unavailable */ }
  }, []);
  const currentUserId: string = session?.user?.id || '';

  // Active business reference for the logged-in merchant (strictly owned only)
  const userOwnedBusinesses = (session?.user?.id && !isGuestMode)
    ? businesses.filter(b => Boolean(b.ownerId) && b.ownerId === session.user.id)
    : [];
  const currentBusiness = userOwnedBusinesses.find(b => b.id === activeBusinessId) || userOwnedBusinesses[0] || null;
  const latestRef = useRef<any>(null);
  latestRef.current = { businesses, spots, events, offers };
  const mutationRef = useRef(0);   // bumps on every local change
  const pendingRef = useRef(0);    // cloud writes still in flight

  // Run a cloud write in the background. fn returns an error message or null.
  const cloudWrite = (fn: () => Promise<string | null>) => {
    mutationRef.current += 1;
    pendingRef.current += 1;
    let ok = false;
    fn()
      .then((err) => {
        if (err) {
          console.warn('Cloud save failed:', err);
          showToast(`Saved on this device only (${err}).`, { type: 'error' });
        } else {
          ok = true;
        }
      })
      .catch((e) => {
        console.warn('Cloud save error:', e);
        showToast('Saved on this device only (offline?).', { type: 'error' });
      })
      .finally(() => {
        pendingRef.current -= 1;
        // After a successful save, reload from the cloud so photos become online links
        if (ok && pendingRef.current === 0) syncRef.current?.();
      });
  };

  useEffect(() => {
    if (authLoading || isConsentBlocked) return;
    const uid: string | undefined = session?.user?.id;

    const syncFromCloud = async () => {
      const startVersion = mutationRef.current;
      // Fetch cloud datasets in parallel
      const [remoteBiz, remoteListings, remoteReviewsRaw, remoteStatuses, remoteGoing, remoteOffers] = await Promise.all([
        cloud.fetchBusinesses(),
        cloud.fetchListings(),
        cloud.fetchReviews(),
        cloud.fetchStatuses(),   // null = keep local
        cloud.fetchGoing(uid),   // null = keep local
        cloud.fetchPublishedOffers(),
      ]);
      if (remoteOffers !== null) {
        setOffers(remoteOffers);
      }
      if (remoteStatuses && mutationRef.current === startVersion && pendingRef.current === 0) {
        applyRemoteStatuses(remoteStatuses);
      }
      if (!remoteBiz && !remoteListings) return; // offline or tables missing: keep local data
      const remoteReviews = remoteReviewsRaw || {};

      const L = latestRef.current;
      const seedBizIds = new Set(initialBusinesses.map(b => b.id));
      const remoteBizIds = new Set((remoteBiz || []).map(b => b.id));

      // Move businesses created earlier on THIS device online (always as pending)
      const bizToMigrate: BusinessAccount[] = uid
        ? L.businesses.filter(
            (b: BusinessAccount) =>
              !seedBizIds.has(b.id) &&
              !remoteBizIds.has(b.id) &&
              (b.ownerId === uid || !b.ownerId || b.ownerId.startsWith('user-local') || b.ownerId === 'local-merchant-user')
          )
        : [];
      for (const b of bizToMigrate) {
        await cloud.insertBusiness({ ...b, ownerId: uid, verified: false, verificationStatus: 'pending' }, uid as string);
      }
      const migratedBiz = bizToMigrate.map(b => ({ ...b, ownerId: uid, verified: false, verificationStatus: 'pending' as const }));
      const unmigratedLocalBiz = !uid
        ? L.businesses.filter((b: BusinessAccount) => !seedBizIds.has(b.id) && !remoteBizIds.has(b.id))
        : [];
      const seedBiz = initialBusinesses
        .filter(b => !remoteBizIds.has(b.id))
        .map(b => L.businesses.find((x: BusinessAccount) => x.id === b.id) || b);

      const rawMerged = [...(remoteBiz || []), ...migratedBiz, ...unmigratedLocalBiz, ...seedBiz];
      const seenBizIds = new Set<string>();
      const mergedBiz: BusinessAccount[] = [];
      for (const b of rawMerged) {
        if (!seenBizIds.has(b.id)) {
          seenBizIds.add(b.id);
          mergedBiz.push(b);
        }
      }
      const myBizIds = new Set(mergedBiz.filter(b => uid && b.ownerId === uid).map(b => b.id));

      const mergeKind = async (kind: cloud.ListingKind, initial: any[], local: any[], remote: any[]) => {
        const remoteIds = new Set(remote.map(i => String(i.id)));
        const seedIds = new Set(initial.map(i => String(i.id)));
        const toMigrate = uid
          ? local.filter(i =>
              !seedIds.has(String(i.id)) &&
              !remoteIds.has(String(i.id)) &&
              i.businessId &&
              myBizIds.has(i.businessId)
            )
          : [];
        for (const item of toMigrate) {
          await cloud.upsertListing(kind, item, item.businessId, uid as string);
        }
        const seeds = initial
          .map(sd => {
            const matched = local.find(l => String(l.id) === String(sd.id));
            if (kind === 'offer') return matched ? { ...matched, ...sd } : sd;
            return matched || sd;
          })
          .filter(sd => !remoteIds.has(String(sd.id)));
        return [...remote, ...toMigrate, ...seeds];
      };

      const safeListings: cloud.CloudListings = remoteListings || { spot: [], event: [], offer: [] };

      const mergedSpotsRaw = await mergeKind('spot', initialSpots, L.spots, safeListings.spot);

      // Ratings, review counts, reviews and review photos come dynamically from real Supabase reviews
      const remoteSpotIds = new Set(safeListings.spot.map((x: any) => String(x.id)));
      const mergedSpots = mergedSpotsRaw.map((sp: any) => {
        const seed = initialSpots.find(x => String(x.id) === String(sp.id));
        const base: any = remoteSpotIds.has(String(sp.id)) ? sp : (seed || sp);
        const mine: any[] = (remoteReviews[String(sp.id)] || []).filter((r: any) => r.id !== 'rev-1');
        const allReviews = mine;

        const baseImages: string[] = base.images && base.images.length > 0 ? base.images : [base.img];
        const reviewImages: string[] = mine.flatMap((r: any) => r.images || []);
        const images = Array.from(new Set([...baseImages, ...reviewImages]));

        const reviewCount = mine.length;
        const rating = reviewCount > 0
          ? (mine.reduce((sum: number, r: any) => sum + Number(r.rating || 0), 0) / reviewCount).toFixed(1)
          : '';

        return { ...base, reviews: allReviews, reviewCount, rating, images };
      });
      const mergedEventsRaw = await mergeKind('event', initialEvents, L.events, safeListings.event);

      // "I'm going" counts come from the rada_going table
      const remoteEventIds = new Set(safeListings.event.map((x: any) => String(x.id)));
      const mergedEvents = remoteGoing
        ? mergedEventsRaw.map((ev: any) => {
            const seed = initialEvents.find(x => String(x.id) === String(ev.id));
            const base: any = remoteEventIds.has(String(ev.id)) ? ev : (seed || ev);
            const baseCount = seed ? seed.goingCount : 0;
            return { ...base, goingCount: baseCount + (remoteGoing.counts[String(ev.id)] || 0) };
          })
        : mergedEventsRaw;
      // If the user changed something while we were syncing, don't overwrite it
      if (mutationRef.current !== startVersion || pendingRef.current > 0) return;

      setBusinesses(mergedBiz);
      setSpots(stripMockSpots(mergedSpots));
      setEvents(mergedEvents);
      if (remoteOffers !== null) setOffers(remoteOffers);
      try {
        const remoteClaims = await cloud.fetchSpotClaims();
        if (remoteClaims && remoteClaims.length > 0) {
          setSpotClaims(remoteClaims);
        }
      } catch (cErr) {
        console.warn('Failed to sync spot claims:', cErr);
      }
      applyRemoteStatuses(remoteStatuses);
      if (remoteGoing && uid) setGoingEventIds(remoteGoing.mine);
      setActiveBusinessId(prev =>
        mergedBiz.some(b => b.id === prev)
          ? prev
          : (mergedBiz.find(b => uid && b.ownerId === uid)?.id || mergedBiz[0]?.id || prev)
      );
    };

    // One sync at a time. A request that arrives mid-sync (e.g. a save finishing) queues exactly one
    // follow-up so it still sees the newest data. Returning to the app only re-syncs after 60 s away.
    let inFlight = false;
    let queued = false;
    let lastDoneAt = 0;
    const run = () => {
      if (inFlight) { queued = true; return; }
      inFlight = true;
      syncFromCloud()
        .catch(e => console.warn('Cloud sync failed:', e))
        .finally(() => {
          inFlight = false;
          lastDoneAt = Date.now();
          if (queued) { queued = false; run(); }
        });
    };

    syncRef.current = run;
    run();
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || inFlight) return;
      if (Date.now() - lastDoneAt < 60_000) return;
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        try {
          run();
        } catch (err) {
          console.warn('Cloud sync onVisible error:', err);
        }
      }, 500);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(resumeTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authLoading, isConsentBlocked, session?.user?.id]);

  // ---------------------------------------------------------------
  // PER-USER DATA (Vault tickets, emergency contacts, own profile)
  // ---------------------------------------------------------------
  const [userDataReady, setUserDataReady] = useState(false);
  const userDataUidRef = useRef<string | null>(null);

  useEffect(() => {
    if (authLoading || isConsentChecking) return;
    const uid: string | undefined = session?.user?.id;
    setUserDataReady(false);
    userDataUidRef.current = null;
    if (!uid) {
      setCurrentUserProfile(GUEST_PROFILE);
      // Only wipe the previous person's data after a real sign-out; a plain app restart
      // (guest or still restoring the session) must keep what is saved on the device.
      if (localStorage.getItem('rada_last_uid')) {
        setTickets([]);
        setEmergencyContacts([]);
        localStorage.removeItem('rada_last_uid');
      }
      return;
    }
    if (isConsentBlocked) return;
    let cancelled = false;

    // A different account signed in on this phone: clear the previous person's personal data
    const lastUid = localStorage.getItem('rada_last_uid');
    if (lastUid && lastUid !== uid) {
      setTickets(initialTickets);
      setEmergencyContacts(initialContacts);
      setGoingEventIds([]);
      setCurrentUserProfile(GUEST_PROFILE);
    }
    localStorage.setItem('rada_last_uid', uid);

    (async () => {
      const remote = await cloud.fetchUserData(uid);
      if (cancelled) return;
      const isFirstSession = !remote?.profile;
      const ensured = await cloud.ensureProfileForAuthUser(session.user, { isFirstSession });
      if (cancelled) return;

      if (ensured.created) {
        logPlatformEvent('signup');
        void syncSavedAccountFromProfile(uid);
      }
      // Brand-new account: name defaults to new_user_(random 2 numbers) and blank avatar
      const freshProfile = (): UserProfile => {
        const u = generateNewUserName();
        return {
          ...DEFAULT_PROFILE,
          name: u,
          username: u,
          handle: `@${u}`,
          avatar: '',
          bio: '',
        };
      };
      let base: UserProfile = remote?.profile ? remote.profile : freshProfile();
      base.name = sanitizeDisplayName(base.name);
      base.username = sanitizeUsername(base.username, base.name);
      base.handle = `@${base.username.replace(/^@/, '')}`;
      base.avatar = sanitizeAvatarUrl(base.avatar);
      if (remote) {
        if (remote.tickets) setTickets(stripLegacyOutingTickets(remote.tickets));
        if (remote.contacts) setEmergencyContacts(remote.contacts);
      }
      // The `profiles` table holds the real username/name/bio/avatar. It always wins over the
      // older copy stored inside rada_user_data, which is what used to bring the old username back.
      try {
        const patch = await cloud.fetchOwnProfilePatch(uid);
        if (cancelled) return;
        if (patch.name) patch.name = sanitizeDisplayName(patch.name);
        if (patch.avatar !== undefined) patch.avatar = sanitizeAvatarUrl(patch.avatar);
        base = { ...base, ...patch };
        base.name = sanitizeDisplayName(base.name);
        base.username = sanitizeUsername(base.username, base.name);
        base.handle = `@${base.username.replace(/^@/, '')}`;
      } catch (e) {
        console.warn('Profile identity load failed:', e);
      }
      base.name = sanitizeDisplayName(base.name);
      base.avatar = sanitizeAvatarUrl(base.avatar);
      setCurrentUserProfile(base);
      userDataUidRef.current = uid;
      setUserDataReady(true);
    })().catch(e => console.warn('User data load failed:', e));

    return () => { cancelled = true; };
  }, [authLoading, isConsentChecking, isConsentBlocked, session?.user?.id]);

  useEffect(() => {
    const uid: string | undefined = session?.user?.id;
    if (!uid || isGuestMode || isConsentBlocked || !userDataReady || userDataUidRef.current !== uid) return;

    const timer = setTimeout(async () => {
      const res = await cloud.saveUserData(uid, {
        tickets,
        contacts: emergencyContacts,
        profile: currentUserProfile,
      });
      if (res.error) {
        console.warn('User data save failed:', res.error);
        return;
      }
      // swap any photos for their online links (only changes if something was uploaded)
      const c = res.cleaned;
      if (JSON.stringify(c.profile) !== JSON.stringify(currentUserProfile)) setCurrentUserProfile(c.profile);
      if (JSON.stringify(c.tickets) !== JSON.stringify(tickets)) setTickets(c.tickets);
      if (JSON.stringify(c.contacts) !== JSON.stringify(emergencyContacts)) setEmergencyContacts(c.contacts);
    }, 800);

    return () => clearTimeout(timer);
  }, [tickets, emergencyContacts, currentUserProfile, userDataReady, session?.user?.id]);

  // Spot Claiming with Proof of Ownership Verification (Admin reviews)

  const handleApproveClaim = async (claim: SpotClaimRequest) => {
    const now = new Date().toISOString();
    setSpotClaims(prev => prev.map(c => c.id === claim.id ? { ...c, status: 'approved', reviewedAt: now, reviewedBy: 'admin' } : c));
    
    // Transfer spot ownership to claiming business
    setSpots(prev => prev.map(s => {
      if (String(s.id) === String(claim.spotId)) {
        return {
          ...s,
          businessId: claim.businessId,
          merchantId: claim.applicantUserId || session?.user?.id || currentUserId,
          isUserUploaded: false,
          is_claimed: true,
          claimedByBusinessId: claim.businessId,
          claimedAt: now,
          hasPendingClaim: false,
          pendingClaimId: undefined,
          pendingClaimBusinessId: undefined
        };
      }
      return s;
    }));
    const reviewErr = await cloud.reviewSpotClaim(claim.id, 'approved', undefined, 'admin');
    if (reviewErr) {
      showToast(`Could not approve the claim: ${reviewErr}`, { type: 'error' });
      cloud.fetchSpotClaims().then(setSpotClaims).catch(() => {});
    }
  };

  const handleRejectClaim = async (claimId: string, reason?: string) => {
    const now = new Date().toISOString();
    let targetSpotId: string | number | undefined;
    setSpotClaims(prev => prev.map(c => {
      if (c.id === claimId) {
        targetSpotId = c.spotId;
        return { ...c, status: 'rejected', rejectionReason: reason, reviewedAt: now, reviewedBy: 'admin' };
      }
      return c;
    }));

    if (targetSpotId !== undefined) {
      setSpots(prev => prev.map(s => {
        if (String(s.id) === String(targetSpotId)) {
          return {
            ...s,
            hasPendingClaim: false,
            pendingClaimId: undefined,
            pendingClaimBusinessId: undefined
          };
        }
        return s;
      }));
    }
    const rejectErr = await cloud.reviewSpotClaim(claimId, 'rejected', reason, 'admin');
    if (rejectErr) {
      showToast(`Could not reject the claim: ${rejectErr}`, { type: 'error' });
      cloud.fetchSpotClaims().then(setSpotClaims).catch(() => {});
    }
  };

  const handleOpenBusinessProfile = (bizId: string) => {
    const biz = businesses.find(b => b.id === bizId);
    if (biz) {
      setSelectedPublicBusiness(biz);
    }
  };

  // Post Review with Images Handler
  const handlePostReview = (spotId: number | string, review: Review, spotHint?: SpotItem) => {
    requireAuth('leave a review', async () => {
      let targetSpot: SpotItem | undefined =
        spotHint ||
        allMergedSpots.find(s => String(s.id) === String(spotId)) ||
        (selectedSpotModal && String(selectedSpotModal.id) === String(spotId) ? selectedSpotModal : undefined);

      let resolvedId: number | string = spotId;
      if (targetSpot?.isOutsidePlace) {
        const promoted = await ensureOutsideSpotSaved(targetSpot);
        if (!promoted) return;
        targetSpot = promoted;
        resolvedId = promoted.id;
      }

      const normalizedReview: Review = {
        ...review,
        user_id: review.user_id || currentUserId || undefined,
        userId: review.userId || review.user_id || currentUserId || undefined,
      };

      if (currentUserId) {
        cloudWrite(() => cloud.insertReview(resolvedId, normalizedReview, currentUserId));
      }

      const mergeReviewIntoSpot = (s: SpotItem): SpotItem => {
        const existingReviews = (s.reviews || []).filter(
          (r: any) => r.id !== 'rev-1' && String(r.id) !== String(normalizedReview.id)
        );
        const updatedReviews = [normalizedReview, ...existingReviews];
        const sumRatings = updatedReviews.reduce((sum, r) => sum + Number(r.rating || 0), 0);
        const avgRating = (sumRatings / updatedReviews.length).toFixed(1);
        const existingImages = (s.images && s.images.length > 0) ? s.images : [s.img].filter(Boolean);
        const newImages = normalizedReview.images ? [...existingImages, ...normalizedReview.images] : existingImages;
        const primaryImg = s.img || newImages[0] || '';
        return {
          ...s,
          img: primaryImg,
          hasRealPhoto: Boolean(primaryImg),
          rating: avgRating,
          reviewCount: updatedReviews.length,
          reviews: updatedReviews,
          images: newImages
        };
      };

      setSpots(prev => {
        const found = prev.some(s => String(s.id) === String(resolvedId));
        if (found) {
          return prev.map(s => (String(s.id) === String(resolvedId) ? mergeReviewIntoSpot(s) : s));
        }
        if (targetSpot) {
          return [mergeReviewIntoSpot({ ...targetSpot, id: resolvedId }), ...prev];
        }
        return prev;
      });

      setSelectedSpotModal(prev => {
        if (!prev) return prev;
        if (String(prev.id) === String(spotId) || String(prev.id) === String(resolvedId)) {
          return mergeReviewIntoSpot({ ...(targetSpot || prev), id: resolvedId });
        }
        return prev;
      });
    });
  };

  // Delete User-Owned Spot Review Handler (via delete_my_review RPC)
  const handleDeleteReview = async (spotId: number | string, review: Review, _spotHint?: SpotItem): Promise<void> => {
    const result = await cloud.deleteMyReview(String(review.id));
    const targetSpotId = result.spot_id ?? spotId;

    setSpots(prev =>
      prev.map(s =>
        (String(s.id) === String(spotId) || String(s.id) === String(targetSpotId))
          ? removeReviewFromSpot(s, review.id)
          : s
      )
    );

    setSelectedSpotModal(prev => {
      if (!prev) return prev;
      if (String(prev.id) === String(spotId) || String(prev.id) === String(targetSpotId)) {
        return removeReviewFromSpot(prev, review.id);
      }
      return prev;
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(REVIEW_DELETED_EVENT, {
          detail: { reviewId: String(review.id), spotId: String(targetSpotId) },
        })
      );
    }

    showToast('Review deleted.', { type: 'success' });
    cloud.fetchReviews().catch(() => {});
  };

  // Add Spot Images Handler (promotes outside spots first and uploads to Supabase Storage)
  const handleAddSpotImages = (spotId: number | string, imgUrls: string[], spotHint?: SpotItem) => {
    if (!imgUrls || imgUrls.length === 0) return;
    requireAuth('add spot photos', async () => {
      let targetSpot: SpotItem | undefined =
        spotHint ||
        allMergedSpots.find(s => String(s.id) === String(spotId)) ||
        (selectedSpotModal && String(selectedSpotModal.id) === String(spotId) ? selectedSpotModal : undefined);

      let resolvedId: number | string = spotId;
      if (targetSpot?.isOutsidePlace) {
        const promoted = await ensureOutsideSpotSaved(targetSpot);
        if (!promoted) return;
        targetSpot = promoted;
        resolvedId = promoted.id;
      }

      let uploadedUrls = imgUrls;
      if (currentUserId && Boolean(cloud.toValidUuid(currentUserId))) {
        try {
          const uploaded = await cloud.uploadImagesDeep(imgUrls, currentUserId);
          if (Array.isArray(uploaded) && uploaded.length > 0) {
            uploadedUrls = uploaded;
          }
        } catch (err) {
          console.warn('Spot photo upload failed:', err);
        }
      }

      const appendImagesToSpot = (s: SpotItem): SpotItem => {
        const existingImages = (s.images && s.images.length > 0) ? s.images : [s.img].filter(Boolean);
        const merged = Array.from(new Set([...existingImages, ...uploadedUrls]));
        const cover = s.img || merged[0] || '';
        return {
          ...s,
          img: cover,
          hasRealPhoto: Boolean(cover),
          images: merged,
          photos: merged,
        };
      };

      const finalSpotHolder: { spot: SpotItem | null } = { spot: targetSpot ? appendImagesToSpot({ ...targetSpot, id: resolvedId }) : null };
      setSpots(prev => {
        const found = prev.some(s => String(s.id) === String(resolvedId));
        if (found) {
          return prev.map(s => {
            if (String(s.id) !== String(resolvedId)) return s;
            const next = appendImagesToSpot(s);
            finalSpotHolder.spot = next;
            return next;
          });
        }
        if (finalSpotHolder.spot) {
          return [finalSpotHolder.spot, ...prev];
        }
        return prev;
      });

      setSelectedSpotModal(prev => {
        if (!prev) return prev;
        if (String(prev.id) === String(spotId) || String(prev.id) === String(resolvedId)) {
          const next = appendImagesToSpot({ ...(targetSpot || prev), id: resolvedId });
          if (!finalSpotHolder.spot) finalSpotHolder.spot = next;
          return next;
        }
        return prev;
      });

      const dbId = String(resolvedId).replace(/^unclaimed-/, '');
      if (isStagingEnv()) {
        if (finalSpotHolder.spot) {
          try {
            await stageUpsertRecord('spots', finalSpotHolder.spot, { isNew: false, note: 'Added spot photos in staging' });
          } catch (e: any) {
            showToast(e?.message || 'Staging image save failed.', { type: 'error' });
            return;
          }
        }
      } else if (isSupabaseConfigured && Boolean(cloud.toValidUuid(dbId))) {
        const gallery = finalSpotHolder.spot?.images || uploadedUrls;
        const thumbnail = finalSpotHolder.spot?.img || gallery[0] || null;
        try {
          await supabase
            .from('unclaimedspots')
            .update({ ...(thumbnail ? { thumbnail } : {}), gallery })
            .eq('id', dbId);
        } catch {
          // Best-effort DB gallery sync
        }
      }

      showToast(uploadedUrls.length === 1 ? 'Photo added to spot!' : `${uploadedUrls.length} photos added to spot!`, { type: 'success' });
    });
  };

  // Single-image wrapper
  const handleAddSpotImage = (spotId: number | string, imgUrl: string, spotHint?: SpotItem) => {
    handleAddSpotImages(spotId, [imgUrl], spotHint);
  };

  // Open Cinema Showtimes Link
  const handleBookCinema = (movie: CinemaMovie) => {
    window.open(movie.bookingUrl || movie.url, '_blank', 'noopener');
  };

  // Status Posting with clean location (e.g. Westlands, Nairobi - no GPS coordinates)
  // Removes a status from Supabase (rada_statuses) as well as from the screen
  const deleteStatusInCloud = (statusId: string) => {
    const uid: string | undefined = session?.user?.id;
    if (uid) cloudWrite(() => cloud.deleteStatusFromCloud(statusId, uid));
  };

  const handlePostStatus = (text: string, mediaUrl?: string, locationName?: string) => {
    requireAuth('send messages', () => {
      const newPost: StatusPost = {
        id: `s-${Date.now()}`,
        userId: session?.user?.id || undefined,
        createdAt: new Date().toISOString(),
        author: currentUserProfile.name,
        handle: currentUserProfile.handle,
        avatar: currentUserProfile.avatar,
        timeAgo: 'Just now',
        text,
        mediaUrl,
        mediaType: 'image',
        locationName: locationName || 'Westlands, Nairobi',
        replies: []
      };
      // One active status per person: the new post replaces the previous one
      const { next, replaced } = addStatusReplacingOwn(statuses, newPost, {
        userId: session?.user?.id,
        handle: currentUserProfile.handle
      });
      setStatuses(next);
      replaced.forEach(old => deleteStatusInCloud(old.id));
      if (currentUserId) cloudWrite(() => cloud.insertStatus(newPost, currentUserId));
    });
  };

  // Manual delete: only the owner can delete their own status, anytime
  const handleDeleteStatus = (statusId: string) => {
    requireAuth('delete your status', () => {
      const target = statuses.find(s => s.id === statusId);
      if (!target || !isOwnStatus(target, { userId: session?.user?.id, handle: currentUserProfile.handle })) return;
      setStatuses(prev => prev.filter(s => s.id !== statusId));
      deleteStatusInCloud(statusId);
    });
  };

  const myStatusId = session?.user?.id
    ? findOwnStatus(statuses, { userId: session.user.id, handle: currentUserProfile.handle })?.id
    : undefined;

  // Reply to someone's status
  const handleReplyStatus = (statusId: string, text: string) => {
    requireAuth('send messages', () => {
      const newReply: StatusReply = {
        id: `rep-${Date.now()}`,
        author: currentUserProfile.name,
        handle: currentUserProfile.handle,
        avatar: currentUserProfile.avatar,
        timeAgo: 'Just now',
        text
      };
      if (currentUserId) cloudWrite(() => cloud.insertStatusReply(statusId, newReply, currentUserId));
      setStatuses(prev => prev.map(s => {
        if (s.id === statusId) {
          return {
            ...s,
            replies: [...(s.replies || []), newReply]
          };
        }
        return s;
      }));
    });
  };

  const handleCreateEvent = (newEv: EventItem) => {
    const isEditing = Boolean(editingEvent && String(editingEvent.id) === String(newEv.id));
    if (newEv.img && newEv.img.startsWith('data:')) {
      const coverMap = readJSON<Record<string, string>>('rada_user_event_covers_v1', {});
      coverMap[String(newEv.id)] = newEv.img;
      writeJSON('rada_user_event_covers_v1', coverMap);
    }
    setEvents(prev => [newEv, ...prev.filter(e => String(e.id) !== String(newEv.id))]);
    if (currentUserId && !isGuestMode) {
      cloudWrite(() => cloud.upsertListing('event', newEv, currentBusiness?.id, currentUserId));
    }
    setEditingEvent(null);
    setIsCreateEventOpen(false);
    setSelectedEventModal(newEv);
    showToast(
      isStagingEnv()
        ? (isEditing ? `"${newEv.title}" stage-updated (NOT live on RADAA).` : `"${newEv.title}" stage-published (NOT live on RADAA).`)
        : (isEditing ? `"${newEv.title}" updated!` : `"${newEv.title}" is live on RADAA!`),
      { type: 'success' }
    );
  };

  const handleDeleteEvent = async (eventId: string | number) => {
    const idStr = String(eventId);
    const target = events.find(e => String(e.id) === idStr);
    setEvents(prev => prev.filter(e => String(e.id) !== idStr));
    setSavedItems(prev => prev.filter(item => !(item.kind === 'event' && String(item.id) === idStr)));
    if (selectedEventModal && String(selectedEventModal.id) === idStr) {
      setSelectedEventModal(null);
    }
    setEditingEvent(null);
    setIsCreateEventOpen(false);
    try {
      const coverMap = readJSON<Record<string, string>>('rada_user_event_covers_v1', {});
      if (coverMap[idStr]) {
        delete coverMap[idStr];
        writeJSON('rada_user_event_covers_v1', coverMap);
      }
    } catch {}
    if (currentUserId && !isGuestMode) {
      cloudWrite(() => cloud.deleteListing('event', eventId));
    }
    showToast(target?.title ? `"${target.title}" deleted.` : 'Event deleted.', { type: 'success' });
  };

  // Event "I'm Going" Toggle: clickable once to go; if clicked again, remove count
  const handleToggleGoing = (event: EventItem) => {
    const isAlreadyGoing = goingEventIds.includes(event.id);
    // rada_going is keyed by numeric listing ids; live (uuid) events are tracked on this device only
    if (currentUserId && typeof event.id === 'number') {
      const numericId = event.id;
      cloudWrite(() => cloud.setGoing(numericId, currentUserId, !isAlreadyGoing));
    }
    if (isAlreadyGoing) {
      // Untoggle: remove count
      setGoingEventIds(prev => prev.filter(id => id !== event.id));
      setEvents(prev => prev.map(e => e.id === event.id ? { ...e, goingCount: Math.max(0, e.goingCount - 1) } : e));
      setExternalEvents(prev => prev.map(e => e.id === event.id ? { ...e, goingCount: Math.max(0, e.goingCount - 1) } : e));
      if (selectedEventModal && selectedEventModal.id === event.id) {
        setSelectedEventModal(prev => prev ? { ...prev, goingCount: Math.max(0, prev.goingCount - 1) } : null);
      }
      setTickets(prev => prev.filter(t => t.title !== event.title));
    } else {
      // Toggle: add count
      setGoingEventIds(prev => [...prev, event.id]);
      setEvents(prev => prev.map(e => e.id === event.id ? { ...e, goingCount: e.goingCount + 1 } : e));
      setExternalEvents(prev => prev.map(e => e.id === event.id ? { ...e, goingCount: e.goingCount + 1 } : e));
      if (selectedEventModal && selectedEventModal.id === event.id) {
        setSelectedEventModal(prev => prev ? { ...prev, goingCount: prev.goingCount + 1 } : null);
      }
      const newPass: VaultTicket = {
        id: `going-${Date.now()}`,
        title: event.title,
        dateStr: event.date,
        locationStr: event.location.split(',')[0],
        type: 'Vault Synced Outing'
      };
      setTickets(prev => [newPass, ...prev]);
    }
  };

  const syncOwnIdentityAcrossCaches = (uid: string, patch: { handle?: string; avatar?: string }) => {
    setOutings(prev => {
      const { updated, changed } = cloud.patchIdentityInOutings(prev, uid, patch);
      if (changed) {
        writeJSON('rada_outings_cache', updated);
      }
      return updated;
    });
    setStatuses(prev => {
      const { updated, changed } = cloud.patchIdentityInStatuses(prev, uid, patch);
      if (changed) {
        writeJSON('rada_statuses', updated.filter(s => !isDemoId(s.id) && !String(s.id).startsWith('demo-st-')));
      }
      return updated;
    });
  };

  // Applies identity changes (username, display name, bio, avatar, pro flag) coming from the
  // account/profile screens. Keeps `handle` ("@username") in sync and caches the result locally.
  const handleOwnProfileChange = (patch: Partial<UserProfile>) => {
    const nextHandle = patch.username !== undefined ? cloud.toHandle(patch.username) : undefined;
    setCurrentUserProfile(prev => {
      const merged: UserProfile = { ...prev, ...patch };
      if (nextHandle !== undefined) merged.handle = nextHandle;
      return merged;
    });
    if (session?.user?.id && !isGuestMode) {
      const identityPatch: { handle?: string; avatar?: string } = {};
      if (patch.avatar !== undefined) {
        updateAccountLook(session.user.id, { avatar: patch.avatar });
        identityPatch.avatar = patch.avatar;
      }
      if (nextHandle !== undefined) {
        identityPatch.handle = nextHandle;
        void syncSavedAccountFromProfile(session.user.id);
      }
      if (identityPatch.avatar !== undefined || identityPatch.handle !== undefined) {
        syncOwnIdentityAcrossCaches(session.user.id, identityPatch);
      }
    }
  };

  // Update current user profile
  const handleUpdateCurrentUserProfile = (updates: Partial<UserProfile>) => {
    const nextHandle = updates.username !== undefined ? cloud.toHandle(updates.username) : undefined;
    setCurrentUserProfile(prev => ({
      ...prev,
      ...updates,
      ...(nextHandle !== undefined ? { handle: nextHandle } : {}),
    }));
    if (session?.user?.id && !isGuestMode) {
      const identityPatch: { handle?: string; avatar?: string } = {};
      if (updates.avatar !== undefined) {
        updateAccountLook(session.user.id, { avatar: updates.avatar });
        identityPatch.avatar = updates.avatar;
      }
      if (nextHandle !== undefined) {
        identityPatch.handle = nextHandle;
        void syncSavedAccountFromProfile(session.user.id);
      }
      if (identityPatch.avatar !== undefined || identityPatch.handle !== undefined) {
        syncOwnIdentityAcrossCaches(session.user.id, identityPatch);
      }
    }
    showToast('Profile updated!', { category: 'profile' });
  };

  const handleBuyEventTicket = (event: EventItem) => {
    window.open(event.url, '_blank', 'noopener');
  };

  // Plan a Date workflow
  const handlePlanDateFromSpot = async (spot: SpotItem, chatId?: string | null) => {
    let resolved = spot;
    if (spot.isOutsidePlace) {
      const promoted = await ensureOutsideSpotSaved(spot);
      if (!promoted) return;
      resolved = promoted;
    }
    setSelectedSpotModal(null);
    setDatePlanningSpot(resolved);
    setPlanDateChatId(chatId ?? null);
    setIsPlanDateModalOpen(true);
  };

  const handleConfirmDateInvite = async (spot: SpotItem, date: string, time: string) => {
    setIsPlanDateModalOpen(false);
    setDatePlanningSpot(null);

    // Send into the chat Plan a Date was opened from, otherwise the most recent one-to-one chat
    const target =
      conversations.find(c => c.id === planDateChatId) ||
      conversations.find(c => c.type === 'direct');
    if (!target) {
      showToast('Open a chat or message someone from their profile first to plan a date.', { type: 'error' });
      return;
    }
    const err = await socials.sendMessage(target.id, {
      kind: 'date_invite',
      content: `Date Invite: ${spot.title} on ${date}`,
      media: { dateInvite: { spotTitle: spot.title, address: spot.address, date, time, accepted: false } },
    });
    if (err) {
      showToast(err, { type: 'error' });
      return;
    }
    setTickets(prev => [{
      id: `date-${Date.now()}`,
      title: `Date with ${target.name} @ ${spot.title}`,
      dateStr: `${date} (${time})`,
      locationStr: spot.address,
      type: 'Vault Synced Outing'
    }, ...prev]);
    setPlanDateChatId(null);
    setTargetChatId(target.id);
    navigateToTab('socials');
  };

  // Create Group Chat (real members, looked up by @username)
  const handleCreateGroup = async (name: string, handles: string[]) => {
    const res = await socials.createGroup(name, handles);
    if (res.error || !res.id) {
      showToast(res.error || 'Could not create the group.', { type: 'error' });
      return;
    }
    setIsCreateGroupOpen(false);
    if (res.missing.length > 0) {
      showToast('Group created. Not found: ' + res.missing.map(h => '@' + h).join(', '), { type: 'error' });
    }
    setTargetChatId(res.id);
    navigateToTab('socials');
  };

  // "Go with someone" on an event: group chat + opening message + a Vault entry
  const handlePlanWithFriends = async (
    event: EventItem,
    opts: { handles: string[]; meetTime: string }
  ): Promise<string | null> => {
    const res = await socials.createGroup(`${event.title} crew`.slice(0, 40), opts.handles);
    if (res.error || !res.id) return res.error || 'Could not start the plan.';
    if (res.missing.length > 0) showToast('Not found: ' + res.missing.map(h => '@' + h).join(', '), { type: 'error' });
    const when = [event.date, event.time].filter(Boolean).join(' · ');
    const lines = [
      `Going to ${event.title}`,
      `${when}${event.location ? ` · ${event.location}` : ''}`,
      opts.meetTime ? `Meet at ${opts.meetTime}` : '',
    ].filter(Boolean);
    const err = await socials.sendMessage(res.id, { kind: 'text', content: lines.join('\n') });
    if (err) showToast(err, { type: 'error' });
    setTickets(prev => [{
      id: `plan-${Date.now()}`,
      title: `${event.title} with friends`,
      dateStr: `${event.date}${opts.meetTime ? ` (meet ${opts.meetTime})` : event.time ? ` (${event.time})` : ''}`,
      locationStr: event.location || '',
      type: 'Vault Synced Outing',
    }, ...prev]);
    handleCloseEventModal();
    setTargetChatId(res.id);
    navigateToTab('socials');
    return null;
  };

  const handleOpenOverlay = (overlayId: string) => {
    if (overlayId === 'savedOverlay') {
      requireAuth('view saved collections', () => {
        setIsSavedModalOpen(true);
      });
    } else if (overlayId === 'youOverlay' || overlayId === 'accountSettings') {
      setIsProfilePageOpen(true);
    } else {
      setActiveOverlay(overlayId);
    }
  };

  const isAdmin = !isGuestMode && isPlatformAdmin({ email: session?.user?.email || currentUserProfile?.email, role: userRole });

  const handleDeleteSpot = async (spot: SpotItem | { id: string | number; title?: string }) => {
    const spotId = spot.id;
    const spotTitle = (spot as any).title || '';

    try {
      if (isStagingEnv()) {
        await stageDeleteRecord('spots', spotId, { snapshot: spot, note: 'Deleted spot in staging only' });
      } else {
        // 1. Supabase unclaimedspots table
        if (isSupabaseConfigured && supabase) {
          const rawId = String(spotId);
          const cleanId = rawId.replace('unclaimed-', '').replace('scraped-', '');
          try {
            await supabase.from('unclaimedspots').delete().or(`id.eq.${cleanId},id.eq.${rawId}`);
          } catch (_) {}
          if (spotTitle) {
            try {
              await supabase.from('unclaimedspots').delete().eq('name', spotTitle);
            } catch (_) {}
          }
        }

        // 3. Supabase rada_listings table
        try {
          await cloud.deleteListing('spot', spotId);
        } catch (_) {}
      }
    } catch (e: any) {
      if (isStagingEnv()) {
        showToast(e?.message || new StagingSafetyError('deleteSpot').message, { type: 'error' });
        return;
      }
      console.warn('Backend delete spot error:', e);
    }

    // 4. In-memory feed cache eviction
    evictUnclaimedSpot(spotId, spotTitle);

    // 5. Update local spots state and localStorage
    setSpots(prev => {
      const updated = prev.filter(s => String(s.id) !== String(spotId) && (!spotTitle || (s.title || '').trim().toLowerCase() !== spotTitle.trim().toLowerCase()));
      try {
        localStorage.setItem('rada_spots', JSON.stringify(updated));
      } catch (_) {}
      return updated;
    });

    // 6. Clean from saved places
    setSavedItems(prev => prev.filter(item => !(item.kind === 'spot' && String(item.id) === String(spotId))));

    // 7. If currently open in modal, close it
    if (selectedSpotModal && (String(selectedSpotModal.id) === String(spotId) || (spotTitle && selectedSpotModal.title === spotTitle))) {
      setSelectedSpotModal(null);
    }

    showToast(`"${spotTitle || 'Spot'}" was permanently deleted.`, { type: 'success' });
  };

  const isOnline = useOnlineStatus();

  const handleSplashDismiss = useCallback(() => setShowSplash(false), []);

  // Keyboard shortcut `/` on desktop focuses search cleanly when not typing in an input.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      if (activeTabRef.current !== 'home' && activeTabRef.current !== 'spots' && activeTabRef.current !== 'outings') {
        navigateToTab('home');
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('rada:focus-search')), 120);
      } else {
        window.dispatchEvent(new CustomEvent('rada:focus-search'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Show the RADAA PWA install prompt automatically once splash & boot finish (when not installed).
  useEffect(() => {
    if (showSplash || authLoading || isPwaInstalled || suspensionReason) return;
    if (hasDismissedInstallThisSession()) return;
    const t = window.setTimeout(() => {
      setIsInstallPromptOpen(true);
    }, 320);
    return () => window.clearTimeout(t);
  }, [showSplash, authLoading, isPwaInstalled, suspensionReason]);

  return (
    <ToastProvider>
      <BusinessesProvider businesses={businesses}>
        <div className="min-h-screen text-slate-900 dark:text-slate-100 flex flex-col transition-colors duration-200 antialiased overflow-x-clip">
          {isStagingEnv() && (
            <div
              role="status"
              className="sticky top-0 z-[9997] w-full bg-amber-500 text-slate-950 text-center text-[11px] font-black tracking-wide py-1 px-3 shadow-sm"
            >
              STAGING MODE — Changes save to staging only and never modify live RADAA production data.
            </div>
          )}
          {/* Primary Application Splash Screen */}
          {showSplash && <SplashScreen durationMs={1200} onDismiss={handleSplashDismiss} />}

          {/* Full-screen cover during logout / account switch so outgoing private state never flashes */}
          {accountTransitioning && (
            <div className="fixed inset-0 z-[10000]" style={{ background: '#E05328' }} role="status" aria-label="Switching account">
              <SplashFace progressMs={1600} />
            </div>
          )}

      {authLoading || isConsentChecking ? (
        <div className="fixed inset-0 z-[9998]" style={{ background: '#E05328' }}>
          <SplashFace progressMs={1600} />
        </div>
      ) : isConsentBlocked ? (
        <ErrorBoundary overlay fallbackTitle="Sign in unavailable" onReset={() => {}}>
          <AuthModal
            isOpen={true}
            onSuccess={() => {}}
            initialError={legalConsentError || authModalError}
            needsGoogleConsent={true}
            consentCheckStatus={legalConsentStatus === 'error' ? 'error' : 'required'}
            onRetryConsentCheck={async () => {
              if (!session) return;
              const res = await verifySessionConsent(session, { force: true });
              if (res.status === 'accepted') {
                if (blockedLogoutUidRef.current !== session.user?.id) {
                  rememberSession(session);
                }
                setIsAuthModalOpen(false);
                setIsGuestMode(false);
                setAuthModalMessage('');
                setAuthModalError('');
              } else if (res.errorMessage) {
                throw new Error(res.errorMessage);
              }
            }}
            onGoogleConsentAccepted={async (consent: SignUpConsent) => {
              await acceptCurrentLegalConsent(consent);
              clearPendingGoogleConsent();
              if (session?.user?.id) {
                legalConsentUidRef.current = session.user.id;
                legalConsentStatusRef.current = 'accepted';
                if (blockedLogoutUidRef.current !== session.user.id) {
                  rememberSession(session);
                }
              }
              setLegalConsentError('');
              setLegalConsentStatus('accepted');
              setIsAuthModalOpen(false);
              setIsGuestMode(false);
              setAuthModalMessage('');
              setAuthModalError('');
            }}
            onGoogleConsentCancel={async () => {
              clearPendingGoogleConsent();
              setLegalConsentError('');
              await handleSignOut();
            }}
          />
        </ErrorBoundary>
      ) : (
        <>


          {/* Account Suspended Banner */}
          {suspensionReason && (
            <div className="bg-red-600 text-white px-4 py-2.5 text-xs font-bold flex items-center justify-between gap-3 shadow-md z-40 sticky top-0">
              <div className="flex items-center gap-2 flex-1">
                <WarnIcon aria-hidden="true" className="w-4 h-4 text-amber-200" />
                <span>Account Suspended: {suspensionReason}</span>
              </div>
              <button
                onClick={() => setSuspensionReason(null)}
                className="text-white/80 hover:text-white px-1.5 py-0.5 rounded text-xs cursor-pointer"
                title="Dismiss banner"
              >
                <CloseIcon aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Top Header */}
          <Header
            onOpenOverlay={handleOpenOverlay}
            onSwitchTab={(tab) => navigateToTab(tab)}
            activeTab={activeTab}
            currentLocation={currentLocation}
            isGpsActive={isGpsActive}
            onUpdateLocation={handleUpdateLocation}
            hasBusinessAccount={Boolean(currentBusiness)}
            businessName={currentBusiness?.name}
            isDarkMode={isDarkMode}
            isGuestMode={isGuestMode || !session}
            onOpenAuth={() => {
              setAuthModalMessage('');
              setIsAuthModalOpen(true);
            }}
            onOpenAdmin={() => setIsAdminOpen(true)}
            userRole={userRole}
            userEmail={session?.user?.email || currentUserProfile?.email}
            userId={session?.user?.id}
            onLogout={handleSignOut}
            onOpenSaved={() => setIsSavedModalOpen(true)}
            savedCount={savedItems.length}
            onOpenProfile={() => setIsProfilePageOpen(true)}
            avatar={currentUserProfile?.avatar}
            displayName={currentUserProfile?.name || currentUserProfile?.handle}
            showToast={showToast}
            isHome={activeTab === 'home'}
            onOpenSuggestSpot={() => setIsSuggestSpotModalOpen(true)}
            onOpenCreateEvent={() => { setEditingEvent(null); setCreateEventInitialTitle(''); setIsCreateEventOpen(true); }}
            onRefresh={handleHeaderRefresh}
            canShowInstall={!isPwaInstalled}
            onOpenInstallPrompt={() => setIsInstallPromptOpen(true)}
          />

          {/* Discreet Offline Indicator (honest about live network dependency) */}
          {!isOnline && (
            <div
              role="status"
              aria-live="polite"
              className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200/80 dark:border-amber-800/50 text-amber-900 dark:text-amber-200 text-xs font-semibold px-4 py-2 min-[900px]:pl-64"
            >
              <div className="max-w-lg md:max-w-3xl min-[900px]:max-w-7xl mx-auto flex items-center justify-center sm:justify-start gap-2">
                <WifiOffIcon className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Offline — viewing cached shell. Live updates, chats and tickets need internet.</span>
              </div>
            </div>
          )}

          {/* Main Content Viewports */}
          <main ref={mainRef} className="flex-1 pb-[calc(7.5rem+env(safe-area-inset-bottom,0px))] min-[900px]:pb-10 max-w-lg md:max-w-3xl min-[900px]:max-w-none mx-auto w-full relative px-0 min-[900px]:pl-64">
            <div className="w-full min-[900px]:max-w-7xl min-[900px]:mx-auto min-[900px]:px-6 xl:px-8 min-[900px]:py-6">
            <Suspense fallback={<TabFallback />}>
            {visitedTabsRef.current.has('home') && (
              <TabPane active={paneTab === 'home'} ready={readyTabs.has('home')} slide={tabSlide}>
                <ErrorBoundary fallbackTitle="Resuming View">
                <Suspense fallback={<TabFallback />}>
                {!readyTabs.has('home') ? <TabFallback /> : (
              <HomeTab
                events={allEvents}
                outings={outings}
                onGoToOutings={() => navigateToTab('outings')}
                cinemaMovies={cinemaMovies}
                statuses={statuses}
                offers={offers}
                spots={spots}
                savedItems={savedItems}
                onToggleSave={handleToggleSave}
                onRefreshFeed={handleRefreshFeed}
                onOpenSpotDetails={(spot) => setSelectedSpotModal(spot)}
                onOpenEventDetails={(evt) => setSelectedEventModal(evt)}
                onBookCinema={handleBookCinema}
                onPostStatus={handlePostStatus}
                onReplyStatus={handleReplyStatus}
                onDeleteStatus={handleDeleteStatus}
                myStatusId={myStatusId}
                onViewUserProfile={(profile) => setViewingProfile(profile)}
                onOpenDedicatedViewAll={(title, cat) => {
                  setViewAllTitle(title);
                  setViewAllCategory(cat);
                }}
                onOpenSuggestSpot={() => setIsSuggestSpotModalOpen(true)}
                onOpenBusinessProfile={handleOpenBusinessProfile}
                showToast={showToast}
                isAdmin={!isGuestMode && isPlatformAdmin({ email: session?.user?.email || currentUserProfile?.email, role: userRole })}
                currentUserEmail={session?.user?.email || currentUserProfile?.email}
                currentUserId={session?.user?.id || currentUserId}
                currentUserRole={userRole}
                businesses={businesses}
                currentLocation={currentLocation}
                isGpsActive={isGpsActive}
              />
            )}
                </Suspense>
                </ErrorBoundary>
              </TabPane>
            )}
            {visitedTabsRef.current.has('spots') && (
              <TabPane active={paneTab === 'spots'} ready={readyTabs.has('spots')} slide={tabSlide}>
                <ErrorBoundary fallbackTitle="Resuming View">
                <Suspense fallback={<TabFallback />}>
                {!readyTabs.has('spots') ? <TabFallback /> : (
              <SpotsTab
                spots={spots}
                savedItems={savedItems}
                onToggleSave={handleToggleSave}
                onOpenSpotFullView={(spot) => {
                  lastSpotsScrollPosRef.current = window.scrollY;
                  setSelectedSpotModal(spot);
                }}
                onViewLocation={(spot) => setSelectedLocationMapSpot(spot)}
                onOpenDedicatedViewAll={(title, cat) => {
                  setViewAllTitle(title);
                  setViewAllCategory(cat);
                }}
                onOpenSuggestSpot={() => setIsSuggestSpotModalOpen(true)}
                onPostReview={handlePostReview}
                onNavigateToCalendar={handleNavigateToCalendar}
                showToast={showToast}
                isAdmin={isAdmin}
                onDeleteSpot={handleDeleteSpot}
                authenticatedUserId={session?.user?.id && !isGuestMode ? session.user.id : null}
              />
            )}
                </Suspense>
                </ErrorBoundary>
              </TabPane>
            )}
            {visitedTabsRef.current.has('outings') && (
              <TabPane active={paneTab === 'outings'} ready={readyTabs.has('outings')} slide={tabSlide}>
                <ErrorBoundary fallbackTitle="Resuming View">
                <Suspense fallback={<TabFallback />}>
                {!readyTabs.has('outings') ? <TabFallback /> : (
              <OutingsTab
                outings={allOutings}
                spots={spots}
                currentUserProfile={currentUserProfile}
                currentUserId={demoAwareUserId(session?.user?.id)}
                isUserSignedIn={Boolean(session?.user?.id) || isDemoMode()}
                onOpenAuth={() => setIsAuthModalOpen(true)}
                onCreateOuting={handleCreateOuting}
                onOpenPlans={() => setIsProfilePageOpen(true)}
                onRequestJoin={handleRequestJoin}
                onLeaveOuting={handleLeaveOuting}
                onUpdateAttendeeStatus={handleUpdateAttendeeStatus}
                onRevokeAttendee={handleRevokeOutingAttendee}
                onUpdateOuting={handleUpdateOuting}
                onDeleteOuting={handleDeleteOuting}
                onOpenOutingChat={handleOpenOutingChat}
                onOpenSpotDetails={(spot) => setSelectedSpotModal(spot)}
                onViewUserProfile={(profile) => setViewingProfile(profile)}
                showToast={showToast}
              />
            )}
                </Suspense>
                </ErrorBoundary>
              </TabPane>
            )}
            {visitedTabsRef.current.has('socials') && (
              <TabPane active={paneTab === 'socials'} ready={readyTabs.has('socials')} slide={tabSlide}>
                <ErrorBoundary fallbackTitle="Resuming View">
                <Suspense fallback={<TabFallback />}>
                {!readyTabs.has('socials') ? <TabFallback /> : (
              <SocialsTab
                discoveryProfiles={discoveryProfiles}
                conversations={conversations}
                currentUserProfile={currentUserProfile}
                myUserId={demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined)}
                onSendMessage={socials.sendMessage}
                onEditMessage={socials.editMessage}
                onDeleteMessagesForEveryone={socials.deleteMessagesForEveryone}
                onLoadHistory={socials.loadHistory}
                onRefreshSocials={socials.refresh}
                onOpenDirectChat={socials.openDirectChat}
                onRespondMessageRequest={socials.respondToMessageRequest}
                onOpenPlanDateModal={(chatId) => requireAuth('send messages', () => { setPlanDateChatId(chatId || null); setIsPlanDateModalOpen(true); })}
                onOpenCreateGroupModal={() => requireAuth('send messages', () => setIsCreateGroupOpen(true))}
                onViewUserProfile={(profile) => setViewingProfile(profile)}
                targetChatId={targetChatId}
                onClearTargetChatId={() => setTargetChatId(null)}
                showToast={showToast}
                spots={allMergedSpots}
                events={allEvents}
                outings={allOutings}
              />
            )}
                </Suspense>
                </ErrorBoundary>
              </TabPane>
            )}
            {visitedTabsRef.current.has('vault') && (
              <TabPane active={paneTab === 'vault'} ready={readyTabs.has('vault')} slide={tabSlide}>
                <ErrorBoundary fallbackTitle="Resuming View">
                <Suspense fallback={<TabFallback />}>
                {!readyTabs.has('vault') ? <TabFallback /> : (
              <VaultTab
                tickets={vaultTickets}
                events={allEvents}
                onOpenEventDetails={(evt) => setSelectedEventModal(evt)}
                onExploreTrendingEvents={() => navigateToTab('home')}
                onShowQrCode={(title) => setQrPassTitle(title)}
                showToast={showToast}
              />
            )}
                </Suspense>
                </ErrorBoundary>
              </TabPane>
            )}
            {activeTab === 'calendar' && (
              <ErrorBoundary key={activeTab} fallbackTitle="Resuming View">
              <div className="rada-tab-enter" style={{ ['--rada-slide' as any]: `${tabSlide}px` }}>
              <LukuEventsTab
                events={allEvents}
                initialDate={calendarTargetDate}
                highlightEventId={calendarTargetEventId}
                onOpenEventDetails={(evt) => setSelectedEventModal(evt)}
                onExploreTrendingEvents={() => navigateToTab('spots')}
                onBackToSpots={handleBackToSpots}
                savedItems={savedItems}
                onToggleSave={handleToggleSave}
                showToast={showToast}
              />
              </div>
              </ErrorBoundary>
            )}
            </Suspense>
            </div>
          </main>

          {/* Bottom Sticky Navigation / Desktop Sidebar */}
          <Navigation
            activeTab={activeTab}
            onPrefetchTab={prefetchTab}
            onTabChange={changeTab}
            onOpenOverlay={handleOpenOverlay}
            onOpenSuggestSpot={() => setIsSuggestSpotModalOpen(true)}
            onOpenCreateEvent={() => { setEditingEvent(null); setCreateEventInitialTitle(''); setIsCreateEventOpen(true); }}
            canShowInstall={!isPwaInstalled}
            onOpenInstallPrompt={() => setIsInstallPromptOpen(true)}
            isGuestMode={isGuestMode || !session}
            onOpenAuth={() => {
              setAuthModalMessage('');
              setIsAuthModalOpen(true);
            }}
            onOpenProfile={() => setIsProfilePageOpen(true)}
            avatar={currentUserProfile?.avatar}
            displayName={currentUserProfile?.name || currentUserProfile?.handle}
          />

          {/* Modals & Overlays — each wrapped in its own boundary & suspense so one failure never blocks others */}
          {(selectedLocationMapSpot || selectedLocationMapEvent) && (
            <ErrorBoundary
              overlay
              fallbackTitle="Map unavailable"
              onReset={() => { setSelectedLocationMapSpot(null); setSelectedLocationMapEvent(null); }}
            >
              <Suspense fallback={<OverlayFallback onClose={() => { setSelectedLocationMapSpot(null); setSelectedLocationMapEvent(null); }} />}>
                <LocationMapModal
                  spot={selectedLocationMapSpot}
                  event={selectedLocationMapEvent}
                  onClose={() => { setSelectedLocationMapSpot(null); setSelectedLocationMapEvent(null); }}
                  showToast={showToast}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          <ErrorBoundary
            overlay
            fallbackTitle="Closing screen"
            onReset={() => {
              setActiveOverlay(null);
              setViewAllTitle(null);
              setViewAllCategory(null);
              handleCloseSpotModal();
              handleCloseEventModal();
              setIsPlanDateModalOpen(false);
              setDatePlanningSpot(null);
              setIsCreateGroupOpen(false);
              setQrPassTitle(null);
            }}
          >
            <Overlays
              activeOverlay={activeOverlay}
              onCloseOverlay={() => setActiveOverlay(null)}
              selectedLocation={currentLocation}
              activeCategory={viewAllCategory || undefined}
              activeCategories={[
                'Restaurants & Dining',
                'Cafés & Bakeries',
                'Clubs & Lounges',
                'Date Spots',
                'Nature Trails & Outdoors',
                'Creative Leisure',
                'Tech & Gaming',
                'Action & Sports',
                'Hotels & Luxury',
                'Vacation Escapes'
              ]}
              spots={allMergedSpots}
              events={allEvents}
              cinemaMovies={cinemaMovies}
              offers={offers}
              onOpenSpotDetails={(spot) => setSelectedSpotModal(spot)}
              onOpenEventDetails={(evt) => setSelectedEventModal(evt)}
              onBookCinema={handleBookCinema}
              selectedSpot={selectedSpotModal}
              onCloseSpotModal={handleCloseSpotModal}
              onPlanDateFromSpot={(spot) => requireAuth('send messages', () => handlePlanDateFromSpot(spot))}
              onPostReview={handlePostReview}
              onAddSpotImage={handleAddSpotImage}
              onAddSpotImages={handleAddSpotImages}
              onRequireAuth={requireAuth}
              selectedEvent={selectedEventModal}
              onCloseEventModal={handleCloseEventModal}
              onToggleGoing={handleToggleGoing}
              goingEventIds={goingEventIds}
              onBuyEventTicket={handleBuyEventTicket}
              planFriends={Array.from(new Set(socials.conversations.filter(c => c.type === 'direct' && c.name && c.name.startsWith('@')).map(c => c.name))).map(handle => ({ handle }))}
              onPlanWithFriends={(evt, opts) => handlePlanWithFriends(evt, opts)}
              onOpenEventMap={(evt) => setSelectedLocationMapEvent(evt)}
              currentUserProfile={currentUserProfile}
              onUpdateCurrentUserProfile={handleUpdateCurrentUserProfile}
              qrPassTitle={qrPassTitle}
              onCloseQrModal={() => setQrPassTitle(null)}
              isPlanDateModalOpen={isPlanDateModalOpen}
              onClosePlanDateModal={() => {
                setIsPlanDateModalOpen(false);
                setDatePlanningSpot(null);
              }}
              onSelectSpotForDate={(spot) => {
                if (spot.isOutsidePlace) {
                  requireAuth('send messages', async () => {
                    const resolved = await ensureOutsideSpotSaved(spot);
                    if (resolved) setDatePlanningSpot(resolved);
                  });
                } else {
                  setDatePlanningSpot(spot);
                }
              }}
              datePlanningSpot={datePlanningSpot}
              onConfirmDateInvite={handleConfirmDateInvite}
              isCreateGroupOpen={isCreateGroupOpen}
              onCloseCreateGroup={() => setIsCreateGroupOpen(false)}
              discoveryProfiles={discoveryProfiles}
              onCreateGroup={handleCreateGroup}
              viewAllTitle={viewAllTitle}
              viewAllCategory={viewAllCategory}
              onCloseViewAll={() => {
                setViewAllTitle(null);
                setViewAllCategory(null);
              }}
              isGpsBroadcasting={isGpsBroadcasting}
              onToggleGps={() => setIsGpsBroadcasting(!isGpsBroadcasting)}
              emergencyContacts={emergencyContacts}
              onAddEmergencyContact={(name, phone) => {
                requireAuth('add emergency contacts', () => {
                  setEmergencyContacts(prev => [...prev, { id: `ec-${Date.now()}`, name, phone }]);
                });
              }}
              onDeleteEmergencyContact={(id) => {
                setEmergencyContacts(prev => prev.filter(c => c.id !== id));
              }}
              isDarkMode={isDarkMode}
              showToast={showToast}
              onOpenSaved={() => requireAuth('view saved collections', () => setIsSavedModalOpen(true))}
              onOpenAccountSettings={() => setIsProfilePageOpen(true)}
              savedCount={savedItems.length}
              savedItems={savedItems}
              onToggleSave={handleToggleSave}
              onNavigateToCalendar={handleNavigateToCalendar}
              currentUserId={demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined)}
              authenticatedUserId={session?.user?.id && !isGuestMode ? session.user.id : null}
              isUserSignedIn={Boolean(session?.user?.id && !isGuestMode) || isDemoMode()}
              onDeleteReview={handleDeleteReview}
              onViewUserProfile={(profile) => setViewingProfile(profile)}
              onUpdateAttendeeStatus={handleUpdateAttendeeStatus}
              onOpenOutingChat={async (outing) => {
                setSelectedSpotModal(null);
                await handleOpenOutingChat(outing);
              }}
              onRefreshOutings={() => {
                cloud.fetchOutings().then((res) => {
                  if (res && res.length > 0) setOutings(res);
                }).catch(() => {});
              }}
              onEnsureOutsideSpotSaved={ensureOutsideSpotSaved}
              onEditEvent={(ev) => {
                setSelectedEventModal(null);
                setEditingEvent(ev);
                setIsCreateEventOpen(true);
              }}
              isAdmin={isAdmin}
              onDeleteSpot={handleDeleteSpot}
              onSelectOverlay={(id) => setActiveOverlay(id)}
            />
            <ShareCardModal showToast={showToast} />
          </ErrorBoundary>

          {viewingProfile && (
            <ErrorBoundary overlay fallbackTitle="Profile unavailable" onReset={() => setViewingProfile(null)}>
              <Suspense fallback={<OverlayFallback onClose={() => setViewingProfile(null)} />}>
                <UserProfileModal
                  user={viewingProfile}
                  onClose={() => setViewingProfile(null)}
                  onSendMessage={(u) =>
                    new Promise<boolean>((resolve) => {
                      requireAuth('send messages', async () => {
                        const res = await socials.openDirectChat({
                          id: u.id || u.handle,
                          handle: u.handle,
                          avatar: u.avatar,
                        });
                        if (res.error || !res.id) {
                          showToast(res.error || 'Could not open conversation.', { type: 'error' });
                          resolve(false);
                          return;
                        }
                        setTargetChatId(res.id);
                        navigateToTab('socials');
                        setViewingProfile(null);
                        resolve(true);
                      });
                      if ((!session || isGuestMode) && !isDemoMode()) resolve(false);
                    })
                  }
                  showToast={showToast}
                  onOpenSavedItems={() => requireAuth('view saved collections', () => setIsSavedModalOpen(true))}
                  onOpenAccountSettings={() => setIsProfilePageOpen(true)}
                  currentUserId={demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined)}
                  onOpenAuth={() => setIsAuthModalOpen(true)}
                  spots={allMergedSpots}
                  events={allEvents}
                  isSpotSaved={(id) => savedItems.some(s => String(s.id) === String(id) && s.kind === 'spot')}
                  onSaveSpot={(id) => {
                    const sp = allMergedSpots.find(x => String(x.id) === String(id));
                    if (sp) requireAuth('save spots', () => handleToggleSave(sp, 'spot'));
                  }}
                  onOpenSpot={(sp) => {
                    setViewingProfile(null);
                    setSelectedSpotModal(sp);
                  }}
                  onOpenEvent={(ev) => {
                    setViewingProfile(null);
                    setSelectedEventModal(ev);
                  }}
                  isItemSaved={(id, kind) => savedItems.some(s => String(s.id) === String(id) && s.kind === kind)}
                  onToggleSaveItem={(item, kind) => requireAuth('save items', () => handleToggleSave(item, kind))}
                  onPlanDateAtSpot={(id, withUserId) => {
                    const sp = allMergedSpots.find(x => String(x.id) === String(id));
                    if (!sp) return;
                    requireAuth('send messages', async () => {
                      const res = await socials.openDirectChat({
                        id: withUserId,
                        handle: viewingProfile.handle || viewingProfile.username || withUserId,
                        avatar: viewingProfile.avatar,
                      });
                      if (res.error || !res.id) {
                        showToast(res.error || 'Could not open conversation.', { type: 'error' });
                        return;
                      }
                      if (res.status === 'pending') {
                        showToast('Request sent. You can plan a date once they accept.', { type: 'error' });
                        setTargetChatId(res.id);
                        navigateToTab('socials');
                        setViewingProfile(null);
                        return;
                      }
                      setViewingProfile(null);
                      handlePlanDateFromSpot(sp, res.id);
                    });
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {selectedPublicBusiness && (
            <ErrorBoundary overlay fallbackTitle="Venue profile unavailable" onReset={() => setSelectedPublicBusiness(null)}>
              <Suspense fallback={<OverlayFallback onClose={() => setSelectedPublicBusiness(null)} />}>
                <PublicBusinessProfileModal
                  business={selectedPublicBusiness}
                  onClose={() => setSelectedPublicBusiness(null)}
                  offers={offers}
                  spots={spots}
                  events={allEvents}
                  onOpenSpotDetails={(spot) => setSelectedSpotModal(spot)}
                  onOpenEventDetails={(event) => setSelectedEventModal(event)}
                  showToast={showToast}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {isProfilePageOpen && (
            <ErrorBoundary overlay fallbackTitle="Profile unavailable" onReset={() => setIsProfilePageOpen(false)}>
              {ProfilePageComp ? (
                <ProfilePageComp
                  onClose={() => setIsProfilePageOpen(false)}
                  session={session}
                  currentUserProfile={currentUserProfile}
                  showToast={showToast}
                  onOpenAuth={() => setIsAuthModalOpen(true)}
                  onProfileChange={handleOwnProfileChange}
                  outings={allOutings}
                  myBusinesses={session?.user?.id ? businesses.filter(b => b.ownerId === session.user.id && !isDemoId(b.id)) : []}
                  savedCount={savedItems.length}
                  onOpenSaved={() => setIsSavedModalOpen(true)}
                  isDarkMode={isDarkMode}
                  spots={allMergedSpots.map(s => ({ id: s.id, title: s.title, neighborhood: s.neighborhood, lat: s.lat, lng: s.lng, hasCoords: (s as any).hasCoords }))}
                  savedItems={savedItems}
                  savedFolders={savedFolders}
                  allSpots={allMergedSpots}
                  events={allEvents}
                  offers={offers}
                  onViewUserProfile={(profile: UserProfile) => {
                    setIsProfilePageOpen(false);
                    setViewingProfile(profile);
                  }}
                  onOpenSpot={(sp: SpotItem) => {
                    setIsProfilePageOpen(false);
                    setSelectedSpotModal(sp);
                  }}
                  onOpenEvent={(ev: EventItem) => {
                    setIsProfilePageOpen(false);
                    setSelectedEventModal(ev);
                  }}
                />
              ) : (
                <div className="fixed inset-0 z-[70] bg-white dark:bg-[#121113] flex items-center justify-center">
                  <div className="w-8 h-8 rounded-full border-4 border-slate-200 dark:border-slate-700 border-t-[#E0533C] animate-spin" />
                </div>
              )}
            </ErrorBoundary>
          )}

          {isSavedModalOpen && (
            <ErrorBoundary overlay fallbackTitle="Saved items unavailable" onReset={() => setIsSavedModalOpen(false)}>
              <SavedPlacesModal
                isOpen={isSavedModalOpen}
                onClose={() => setIsSavedModalOpen(false)}
                savedItems={savedItems}
                savedFolders={savedFolders}
                onCreateFolder={handleCreateFolder}
                onEditFolder={handleEditFolder}
                onDeleteFolder={handleDeleteFolder}
                onAssignItemFolder={handleAssignItemFolder}
                spots={allMergedSpots}
                events={allEvents}
                offers={offers}
                outings={allOutings}
                onOpenOuting={(o: any) => {
                  try { window.history.replaceState(window.history.state, '', `${window.location.pathname}?tab=outings&outing=${encodeURIComponent(String(o.id))}`); } catch (_) {}
                  window.dispatchEvent(new CustomEvent('rada:open-outing', { detail: { id: String(o.id) } }));
                  setIsSavedModalOpen(false);
                  navigateToTab('outings');
                }}
                onToggleSave={handleToggleSave}
                onOpenSpot={(spot) => setSelectedSpotModal(spot)}
                onOpenEvent={(evt) => setSelectedEventModal(evt)}
                showToast={showToast}
              />
            </ErrorBoundary>
          )}

          {saveTarget && (() => {
            const existingSaved = savedItems.find(
              s => String(s.id) === String(saveTarget.item?.id) && s.kind === saveTarget.kind
            );
            return (
              <SaveToCollectionModal
                key={`${saveTarget.kind}-${String(saveTarget.item?.id)}`}
                target={saveTarget}
                isAlreadySaved={Boolean(existingSaved)}
                currentFolderId={existingSaved?.folderId}
                folders={savedFolders}
                onClose={() => setSaveTarget(null)}
                onSaveToFolder={handleSaveToFolder}
                onCreateAndSave={handleCreateAndSaveFolder}
                onRemoveFromSaved={handleRemoveFromSavedTarget}
              />
            );
          })()}

          {isSuggestSpotModalOpen && (
            <ErrorBoundary overlay fallbackTitle="Suggest a Spot unavailable" onReset={() => setIsSuggestSpotModalOpen(false)}>
              <SuggestSpotModal
                isOpen={isSuggestSpotModalOpen}
                onClose={() => setIsSuggestSpotModalOpen(false)}
                onSubmitSuccess={(spot) => {
                  // Suggested spots are live straight away (no badge, unclaimed); only a rejected one is hidden
                  if (spot.status !== 'rejected') {
                    setSpots(prev => [spot, ...prev.filter(s => String(s.id) !== String(spot.id))]);
                    syncRef.current?.();
                  }
                }}
                showToast={showToast}
                currentUserId={session?.user?.id}
                currentUserProfile={currentUserProfile}
              />
            </ErrorBoundary>
          )}

          {isCreateEventOpen && (
            <ErrorBoundary overlay fallbackTitle={editingEvent ? 'Edit Event unavailable' : 'Add Event unavailable'} onReset={() => { setIsCreateEventOpen(false); setEditingEvent(null); }}>
              <CreateEventModal
                open={isCreateEventOpen}
                onClose={() => { setIsCreateEventOpen(false); setEditingEvent(null); }}
                onCreateEvent={handleCreateEvent}
                editingEvent={editingEvent}
                onDeleteEvent={handleDeleteEvent}
                initialTitle={createEventInitialTitle}
                hostName={currentUserProfile?.handle || currentUserProfile?.name}
                currentUserId={demoAwareUserId(session?.user?.id && !isGuestMode ? session.user.id : undefined)}
                showToast={showToast}
              />
            </ErrorBoundary>
          )}

          {isAuthModalOpen && (
            <ErrorBoundary overlay fallbackTitle="Sign in unavailable" onReset={() => { setIsAuthModalOpen(false); }}>
              <AuthModal
                isOpen={isAuthModalOpen}
                onClose={() => { setIsAuthModalOpen(false); setIsGuestMode(true); setAuthModalError(''); }}
                onSuccess={() => {
                  blockedLogoutUidRef.current = null;
                  setIsAuthModalOpen(false);
                  setIsGuestMode(false);
                  setAuthModalMessage('');
                  setAuthModalError('');
                }}
                onContinueAsGuest={() => { setIsGuestMode(true); setIsAuthModalOpen(false); setAuthModalMessage(''); setAuthModalError(''); }}
                customMessage={authModalMessage}
                initialError={authModalError}
              />
            </ErrorBoundary>
          )}

          {isAdminOpen && userRole === 'admin' && (
            <ErrorBoundary overlay fallbackTitle="Admin hub unavailable" onReset={() => setIsAdminOpen(false)}>
              <Suspense fallback={<OverlayFallback onClose={() => setIsAdminOpen(false)} />}>
                <AdminDashboard
                  businesses={businesses}
                  onClose={() => setIsAdminOpen(false)}
                  onRefresh={() => {
                    syncRef.current?.();
                    void loadExternalEvents(true);
                  }}
                  onRefreshEvents={loadExternalEvents}
                  showToast={showToast}
                  onContentModerated={handleContentModerated}
                  spotClaims={spotClaims}
                  onApproveClaim={handleApproveClaim}
                  onRejectClaim={handleRejectClaim}
                  spotsCount={spots.length}
                  spots={allMergedSpots}
                  events={allEvents}
                  cinemaMovies={cinemaMovies}
                  currentUserEmail={session?.user?.email || currentUserProfile?.email}
                  currentUserId={session?.user?.id || currentUserProfile?.id}
                  currentUserRole={userRole}
                  onSpotPublished={(spot) => {
                    setSpots(prev => [spot, ...prev.filter(s => String(s.id) !== String(spot.id))]);
                  }}
                  onSpotDeleted={(spotId) => {
                    handleDeleteSpot({ id: spotId });
                  }}
                  onUpdateBusiness={(businessId, updates) => {
                    const business = businesses.find(b => b.id === businessId);

                    if (!business) return;

                    // update on screen right away
                    setBusinesses(prev => prev.map(b => b.id === businessId ? ({ ...b, ...updates } as BusinessAccount) : b));

                    // save online: only the verification fields are changed
                    if (currentUserId && !initialBusinesses.some(b => b.id === businessId)) {
                      cloudWrite(() => cloud.reviewBusiness(businessId, updates as Partial<BusinessAccount>));
                    }
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* Account Suspended Modal */}
          {suspensionReason && (
            <div className="fixed inset-0 z-[250] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="bg-white dark:bg-[#1C1A1E] border border-red-500/40 rounded-3xl p-6 max-w-md w-full shadow-2xl text-center space-y-4">
                <div className="w-14 h-14 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-600 flex items-center justify-center mx-auto shadow-inner">
                  <BanIcon aria-hidden="true" className="w-7 h-7" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900 dark:text-slate-100">
                    Account Suspended
                  </h3>
                  <div className="mt-3 p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-2xl text-xs font-bold text-red-700 dark:text-red-300">
                    Account Suspended: {suspensionReason}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-3 leading-relaxed">
                    Your account has been suspended by a platform administrator. Access to account management, merchant operations, and personalized features has been revoked.
                  </p>
                </div>
                <div className="flex flex-col gap-2 pt-2">
                  <button
                    onClick={() => {
                      setSuspensionReason(null);
                      setIsAuthModalOpen(true);
                    }}
                    className="w-full py-3 bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-black rounded-xl hover:opacity-90 transition cursor-pointer"
                  >
                    Sign In with Another Account
                  </button>
                  <button
                    onClick={() => {
                      setSuspensionReason(null);
                      setIsGuestMode(true);
                    }}
                    className="w-full py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
                  >
                    Continue as Guest
                  </button>
                </div>
              </div>
            </div>
          )}

          <PWAInstallPrompt
            open={isInstallPromptOpen && !showSplash && !authLoading && !suspensionReason}
            onClose={() => {
              dismissInstallForSession();
              setIsInstallPromptOpen(false);
            }}
            onInstalled={() => {
              dismissInstallForSession();
              setIsInstallPromptOpen(false);
              showToast('RADAA installed! Find it on your home screen.', { category: 'profile' });
            }}
          />
        </>
      )}
        </div>
      </BusinessesProvider>
    </ToastProvider>
  );
}
 
                      
          
