import React from 'react';
import {
  ArrowUpRight,
  Compass,
  LifeBuoy,
  Mail,
} from 'lucide-react';
import { BRAND_LOGO_TRANSPARENT, BRAND_NAME } from '../lib/brand';

export interface SiteFooterProps {
  isGuest: boolean;
  onExploreSpots: () => void;
  onExploreEvents: () => void;
  onExploreMovies: () => void;
  onExploreOutings: () => void;
  onExploreYourNextMove: () => void;
  onSuggestSpot: () => void;
  onUploadEvent: () => void;
  onShareHangout: () => void;
  onCreateAccount: () => void;
  onOpenAbout: () => void;
  onOpenHelpSupport: () => void;
  onOpenContact: () => void;
  onOpenPrivacy: () => void;
  onOpenTerms: () => void;
  onOpenGuidelines: () => void;
  onOpenReporting: () => void;
}

export const SUPPORT_EMAIL = 'support@radaa.app';
export const SUPPORT_MAILTO = 'mailto:support@radaa.app?subject=Radaa%20Support%20Request';

interface FooterLinkItem {
  label: string;
  onClick: () => void;
}

const sectionHeadingCls =
  'text-[10px] font-black uppercase tracking-[0.14em] text-slate-400 dark:text-slate-500 mb-2.5';
const footerLinkCls =
  'group w-full text-left py-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-300 hover:text-[#FD550A] dark:hover:text-[#FD550A] transition-colors flex items-center justify-between gap-1.5 cursor-pointer focus:outline-none focus-visible:text-[#FD550A]';

export const SiteFooter: React.FC<SiteFooterProps> = ({
  isGuest,
  onExploreSpots,
  onExploreEvents,
  onExploreMovies,
  onExploreOutings,
  onExploreYourNextMove,
  onSuggestSpot,
  onUploadEvent,
  onShareHangout,
  onCreateAccount,
  onOpenAbout,
  onOpenHelpSupport,
  onOpenContact,
  onOpenPrivacy,
  onOpenTerms,
  onOpenGuidelines,
  onOpenReporting,
}) => {
  const exploreLinks: FooterLinkItem[] = [
    { label: 'Discover Spots', onClick: onExploreSpots },
    { label: 'Events', onClick: onExploreEvents },
    { label: 'Movies', onClick: onExploreMovies },
    { label: 'Outings', onClick: onExploreOutings },
    { label: 'Your Next Move', onClick: onExploreYourNextMove },
  ];

  const getInvolvedLinks: FooterLinkItem[] = [
    { label: 'Suggest a Spot', onClick: onSuggestSpot },
    { label: 'Upload an Event', onClick: onUploadEvent },
    { label: 'Share a Hangout', onClick: onShareHangout },
    { label: isGuest ? 'Create an Account' : 'My Account', onClick: onCreateAccount },
  ];

  const radaaLinks: FooterLinkItem[] = [
    { label: 'About Radaa', onClick: onOpenAbout },
    { label: 'Help & Support', onClick: onOpenHelpSupport },
    { label: 'Contact', onClick: onOpenContact },
  ];

  const legalLinks: FooterLinkItem[] = [
    { label: 'Privacy Policy', onClick: onOpenPrivacy },
    { label: 'Terms of Service', onClick: onOpenTerms },
    { label: 'Community Guidelines', onClick: onOpenGuidelines },
    { label: 'Content Reporting', onClick: onOpenReporting },
  ];

  const columns: { title: string; items: FooterLinkItem[] }[] = [
    { title: 'EXPLORE', items: exploreLinks },
    { title: 'GET INVOLVED', items: getInvolvedLinks },
    { title: 'RADAA', items: radaaLinks },
    { title: 'LEGAL', items: legalLinks },
  ];

  return (
    <footer
      aria-label="Radaa site footer"
      className="mt-10 pt-2 pb-4 px-3.5 sm:px-4 min-[900px]:px-0"
    >
      <div className="rounded-3xl bg-white/85 dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 shadow-xs overflow-hidden">
        {/* Signature RADAA orange accent bar */}
        <div
          aria-hidden="true"
          className="h-1 w-full bg-gradient-to-r from-[#FD550A] via-[#E0533C] to-[#E9C46A]"
        />

        <div className="p-5 sm:p-7 space-y-6">
          {/* Brand + Navigation Columns */}
          <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_2.8fr] gap-7 lg:gap-8">
            {/* Brand Identity */}
            <div className="space-y-3">
              <div className="inline-flex items-center dark:bg-white/95 dark:px-2.5 dark:py-1 dark:rounded-xl">
                <img
                  src={BRAND_LOGO_TRANSPARENT}
                  alt={BRAND_NAME}
                  className="h-9 w-auto object-contain block"
                  draggable={false}
                />
              </div>

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FD550A]/10 text-[#FD550A] text-[11px] font-black tracking-tight w-fit">
                <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Leo rada ni gani?</span>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-xs">
                Discover places, events and experiences. Find your next move.
              </p>
            </div>

            {/* Footer Link Columns */}
            <nav
              aria-label="Footer links"
              className="grid grid-cols-2 sm:grid-cols-4 gap-x-5 gap-y-6 pt-5 lg:pt-0 border-t lg:border-t-0 border-slate-200/70 dark:border-white/10"
            >
              {columns.map((col) => (
                <div key={col.title}>
                  <h2 className={sectionHeadingCls}>{col.title}</h2>
                  <ul className="space-y-0.5">
                    {col.items.map((item) => (
                      <li key={item.label}>
                        <button
                          type="button"
                          onClick={item.onClick}
                          className={footerLinkCls}
                        >
                          <span className="truncate">{item.label}</span>
                          <ArrowUpRight
                            className="w-3 h-3 shrink-0 opacity-0 -translate-x-0.5 group-hover:opacity-70 group-hover:translate-x-0 transition-all text-[#FD550A]"
                            aria-hidden="true"
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          </div>

          {/* NEED HELP? Obsidian Callout */}
          <div className="relative overflow-hidden rounded-2xl bg-[#121113] text-white p-4 sm:p-5 border border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-10 -top-12 w-40 h-40 rounded-full bg-[#FD550A]/20 blur-3xl"
            />
            <div className="relative space-y-1 min-w-0">
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[#FD550A]">
                NEED HELP?
              </p>
              <p className="text-xs sm:text-[13px] text-slate-200 font-semibold flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span>Email:</span>
                <a
                  href={SUPPORT_MAILTO}
                  className="font-extrabold text-white underline decoration-[#FD550A]/70 underline-offset-2 hover:text-[#FD550A] transition-colors inline-flex items-center gap-1"
                >
                  <Mail className="w-3.5 h-3.5 text-[#FD550A]" aria-hidden="true" />
                  <span>{SUPPORT_EMAIL}</span>
                </a>
              </p>
              <p className="text-[11px] text-slate-400 leading-snug">
                Having trouble with a spot, event, or your account? Reach out directly.
              </p>
            </div>

            <div className="relative flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenHelpSupport}
                className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-[#FD550A] hover:bg-[#e54b07] active:scale-[0.98] text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 shadow-lg shadow-[#FD550A]/25 transition cursor-pointer"
              >
                <LifeBuoy className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Help &amp; Support</span>
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Copyright Strip */}
        <div className="px-5 sm:px-7 py-3.5 bg-slate-50/90 dark:bg-black/25 border-t border-slate-200/70 dark:border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <p className="font-semibold">© 2026 Radaa. All rights reserved.</p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500">
            Radaa · Nairobi &amp; Kenya Discovery
          </p>
        </div>
      </div>
    </footer>
  );
};
