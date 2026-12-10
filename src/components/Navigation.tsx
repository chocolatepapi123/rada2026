import React, { useState, useEffect } from 'react';
import {
  Home,
  MapPin,
  CalendarPlus,
  Users,
  Wallet,
  PlusCircle,
  Download,
  Settings,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { getStoredLanguage, translations, type AppLanguage } from '../utils/i18n.ts';
import { useUnreadChatCount } from '../lib/unreadChats.ts';
import { BRAND_LOGO_TRANSPARENT, BRAND_NAME } from '../lib/brand';

interface NavigationProps {
  activeTab: string;
  onTabChange: (tabId: string) => void;
  /** Called on press-down / hover so the tab's code chunk starts downloading before the click lands. */
  onPrefetchTab?: (tabId: string) => void;
  onOpenOverlay?: (overlayId: string) => void;
  onOpenSuggestSpot?: () => void;
  onOpenCreateEvent?: () => void;
  canShowInstall?: boolean;
  onOpenInstallPrompt?: () => void;
  isGuestMode?: boolean;
  onOpenAuth?: () => void;
  onOpenProfile?: () => void;
  avatar?: string;
  displayName?: string;
}

export const Navigation: React.FC<NavigationProps> = ({
  activeTab,
  onTabChange,
  onPrefetchTab,
  onOpenOverlay,
  onOpenSuggestSpot,
  onOpenCreateEvent,
  canShowInstall = false,
  onOpenInstallPrompt,
  isGuestMode = false,
  onOpenAuth,
  onOpenProfile,
  avatar,
  displayName,
}) => {
  const [appLang, setAppLang] = useState<AppLanguage>(() => getStoredLanguage());
  const unreadChats = useUnreadChatCount();

  useEffect(() => {
    const handleLangChange = (e: any) => {
      if (e.detail) setAppLang(e.detail);
    };
    window.addEventListener('rada_language_changed', handleLangChange);
    return () => window.removeEventListener('rada_language_changed', handleLangChange);
  }, []);

  const t = translations[appLang];

  const tabs = [
    { id: 'home', label: t.tabHome, icon: Home, badge: 0 },
    { id: 'spots', label: t.tabSpots, icon: MapPin, badge: 0 },
    { id: 'outings', label: t.tabOutings, icon: CalendarPlus, badge: 0 },
    { id: 'socials', label: t.tabSocials, icon: Users, badge: unreadChats },
    { id: 'vault', label: t.tabVault, icon: Wallet, badge: 0 },
  ];

  const initial = (displayName || 'R').replace(/^@/, '').trim().charAt(0).toUpperCase() || 'R';

  return (
    <>
      <div
        aria-hidden="true"
        className="rada-nav-fade fixed inset-x-0 bottom-0 h-[calc(6.5rem+env(safe-area-inset-bottom,0px))] pointer-events-none z-30 min-[900px]:hidden"
      />
      <nav
        aria-label="Primary navigation"
        className="fixed left-3 right-3 bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] max-w-[23rem] md:max-w-lg mx-auto rada-nav rounded-full border px-2 py-1.5 flex items-center justify-around z-40 transition-colors duration-200 min-[900px]:top-0 min-[900px]:bottom-0 min-[900px]:left-0 min-[900px]:right-auto min-[900px]:w-64 min-[900px]:max-w-none min-[900px]:mx-0 min-[900px]:rounded-none min-[900px]:flex-col min-[900px]:justify-between min-[900px]:items-stretch min-[900px]:border-t-0 min-[900px]:border-b-0 min-[900px]:border-l-0 min-[900px]:border-r min-[900px]:px-3.5 min-[900px]:py-5 min-[900px]:z-50 min-[900px]:overflow-y-auto"
      >
        <div className="flex items-center justify-around w-full min-[900px]:flex-col min-[900px]:items-stretch min-[900px]:gap-1">
          {/* Desktop Brand Lockup */}
          <div className="hidden min-[900px]:flex items-center justify-between px-2.5 pb-4 mb-2 border-b border-slate-200/70 dark:border-white/10">
            <button
              type="button"
              onClick={() => onTabChange('home')}
              className="flex items-center gap-2.5 cursor-pointer hover:opacity-90 active:scale-[0.98] transition text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C] rounded-xl p-1 -ml-1"
              title={`${BRAND_NAME} Home`}
            >
              <img
                src={BRAND_LOGO_TRANSPARENT}
                alt={BRAND_NAME}
                className="h-9 w-auto object-contain block dark:bg-white/95 dark:px-2 dark:py-0.5 dark:rounded-lg"
                draggable={false}
              />
            </button>
          </div>

          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive =
              activeTab === tab.id ||
              (tab.id === 'vault' && activeTab === 'calendar') ||
              (tab.id === 'outings' && activeTab === 'plans');
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                aria-label={tab.badge > 0 ? `${tab.label}, ${tab.badge} unread` : tab.label}
                onPointerDown={() => onPrefetchTab?.(tab.id)}
                onMouseEnter={() => onPrefetchTab?.(tab.id)}
                onClick={() => onTabChange(tab.id)}
                className={`nav-btn relative flex flex-col items-center gap-0.5 flex-1 py-0.5 transition-colors duration-300 cursor-pointer select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C] rounded-full min-[900px]:flex-none min-[900px]:flex-row min-[900px]:justify-start min-[900px]:gap-3 min-[900px]:px-3.5 min-[900px]:py-2.5 min-[900px]:rounded-xl ${
                  isActive ? 'rada-nav-btn-active font-bold' : 'rada-nav-btn-idle font-medium'
                }`}
              >
                {/* Desktop sidebar: highlight the whole row */}
                {isActive && (
                  <motion.span
                    layoutId="rada-nav-row"
                    aria-hidden="true"
                    className="rada-nav-row absolute inset-0 rounded-xl hidden min-[900px]:block"
                    transition={{ type: 'spring', stiffness: 380, damping: 34, mass: 0.9 }}
                  />
                )}
                {/* Icon holder: on phones only this gets the highlight */}
                <span className="relative grid place-items-center h-8 w-14 min-[900px]:h-5 min-[900px]:w-5 transition-transform duration-150 ease-out active:scale-90 min-[900px]:active:scale-100">
                  {isActive && (
                    <motion.span
                      layoutId="rada-nav-pill"
                      aria-hidden="true"
                      className="rada-nav-pill absolute inset-0 rounded-full min-[900px]:hidden"
                      transition={{ type: 'spring', stiffness: 380, damping: 34, mass: 0.9 }}
                    />
                  )}
                  <Icon
                    className={`relative w-6 h-6 min-[900px]:w-5 min-[900px]:h-5 transition-all duration-300 ease-out ${
                      isActive ? 'stroke-[2.25px]' : 'stroke-[1.75px]'
                    }`}
                  />
                  <AnimatePresence>
                    {tab.badge > 0 && (
                      <motion.span
                        key="badge"
                        aria-hidden="true"
                        initial={{ scale: 0, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0, opacity: 0 }}
                        transition={{ type: 'spring', stiffness: 520, damping: 28 }}
                        className="rada-nav-badge absolute -top-px right-1.5 min-[900px]:-top-1.5 min-[900px]:-right-2 min-w-[16px] h-4 px-1 rounded-full text-center text-[10px] leading-4 font-bold text-white"
                      >
                        {tab.badge > 99 ? '99+' : tab.badge}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </span>
                <span className="relative text-[11px] leading-none tracking-tight min-[900px]:text-sm min-[900px]:leading-normal min-[900px]:tracking-normal">
                  {tab.label}
                </span>
              </button>
            );
          })}

          {/* Desktop Quick Actions */}
          {(onOpenSuggestSpot || onOpenCreateEvent || (canShowInstall && onOpenInstallPrompt)) && (
            <div className="hidden min-[900px]:flex flex-col gap-1.5 mt-4 pt-4 border-t border-slate-200/70 dark:border-white/10">
              <p className="px-3 text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-0.5">
                Create &amp; Quick
              </p>
              {onOpenSuggestSpot && (
                <button
                  type="button"
                  onClick={onOpenSuggestSpot}
                  className="flex items-center gap-3 px-3.5 py-2 rounded-xl text-[13px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.06] hover:text-slate-900 dark:hover:text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C]"
                >
                  <PlusCircle className="w-4 h-4 text-[#E0533C] shrink-0" />
                  <span>Suggest a Spot</span>
                </button>
              )}
              {onOpenCreateEvent && (
                <button
                  type="button"
                  onClick={onOpenCreateEvent}
                  className="flex items-center gap-3 px-3.5 py-2 rounded-xl text-[13px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.06] hover:text-slate-900 dark:hover:text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C]"
                >
                  <CalendarPlus className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span>Add an Event</span>
                </button>
              )}
              {canShowInstall && onOpenInstallPrompt && (
                <button
                  type="button"
                  onClick={onOpenInstallPrompt}
                  className="mt-1 flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-[13px] font-bold bg-[#FD5701]/10 text-[#E0533C] hover:bg-[#FD5701]/15 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FD5701]"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Install {BRAND_NAME} App</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Desktop Sidebar Footer (Profile + Settings + SOS) */}
        <div className="hidden min-[900px]:flex flex-col gap-2 pt-4 mt-4 border-t border-slate-200/70 dark:border-white/10">
          {isGuestMode && onOpenAuth ? (
            <button
              type="button"
              onClick={onOpenAuth}
              className="w-full py-2.5 px-3 rounded-xl bg-[#E0533C] text-white text-xs font-extrabold flex items-center justify-center gap-2 shadow-sm shadow-[#E0533C]/20 hover:opacity-95 active:scale-[0.98] transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C]"
            >
              <UserCheck className="w-4 h-4" />
              <span>Log In / Sign Up</span>
            </button>
          ) : (
            onOpenProfile && (
              <button
                type="button"
                onClick={onOpenProfile}
                className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-white/[0.06] transition text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C]"
              >
                <span className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700">
                  {avatar ? (
                    <img src={avatar} alt="" className="w-full h-full object-cover" loading="lazy" decoding="async" />
                  ) : (
                    <span className="w-full h-full flex items-center justify-center bg-[#E0533C]/12 text-[#E0533C] font-black text-sm">
                      {initial}
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-extrabold text-slate-900 dark:text-slate-100 truncate">
                    {displayName || 'Your Profile'}
                  </span>
                  <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    View profile &amp; plans
                  </span>
                </span>
              </button>
            )
          )}

          {onOpenOverlay && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onOpenOverlay('settingsOverlay')}
                className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-200/80 dark:hover:bg-white/10 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0533C]"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Settings</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenOverlay('sosOverlay')}
                className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-red-50 dark:bg-red-950/35 text-red-600 dark:text-red-400 text-xs font-extrabold hover:bg-red-100 dark:hover:bg-red-950/55 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>SOS</span>
              </button>
            </div>
          )}
        </div>
      </nav>
    </>
  );
};
