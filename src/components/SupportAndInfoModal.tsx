import React, { useState } from 'react';
import {
  ArrowLeft,
  Briefcase,
  Check,
  ChevronRight,
  Compass,
  Copy,
  FileText,
  Flag,
  LifeBuoy,
  Mail,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import legal from '../data/legal.json';
import { BRAND_LOGO_TRANSPARENT, BRAND_NAME } from '../lib/brand';

export const SUPPORT_EMAIL = 'support@radaa.app';
export const SUPPORT_MAILTO = 'mailto:support@radaa.app?subject=Radaa%20Support%20Request';
export const ADMIN_EMAIL = 'admin@radaa.app';
export const ADMIN_MAILTO = 'mailto:admin@radaa.app?subject=Radaa%20Collabs%2C%20Events%20%26%20Business';

export type SupportOverlayId =
  | 'helpSupportOverlay'
  | 'aboutOverlay'
  | 'contactOverlay'
  | 'legalPrivacyOverlay'
  | 'legalTermsOverlay'
  | 'legalGuidelinesOverlay'
  | 'legalReportingOverlay';

interface LegalSection {
  h: string;
  p?: string[];
  li?: string[];
}

interface LegalDocShape {
  title: string;
  intro: string[];
  sections: LegalSection[];
}

interface SupportAndInfoModalProps {
  activeOverlay: string | null;
  onClose: () => void;
  onSelectOverlay: (overlayId: SupportOverlayId) => void;
}

const SUPPORTED_OVERLAYS: ReadonlySet<string> = new Set<SupportOverlayId>([
  'helpSupportOverlay',
  'aboutOverlay',
  'contactOverlay',
  'legalPrivacyOverlay',
  'legalTermsOverlay',
  'legalGuidelinesOverlay',
  'legalReportingOverlay',
]);

export function isSupportOrInfoOverlay(overlayId: string | null): overlayId is SupportOverlayId {
  return Boolean(overlayId && SUPPORTED_OVERLAYS.has(overlayId));
}

export const SupportAndInfoModal: React.FC<SupportAndInfoModalProps> = ({
  activeOverlay,
  onClose,
  onSelectOverlay,
}) => {
  const [copiedTarget, setCopiedTarget] = useState<'support' | 'admin' | null>(null);

  if (!isSupportOrInfoOverlay(activeOverlay)) return null;

  const handleCopyEmail = async (email: string, target: 'support' | 'admin') => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(email);
        setCopiedTarget(target);
        window.setTimeout(() => setCopiedTarget((prev) => (prev === target ? null : prev)), 2000);
      }
    } catch {
      // Clipboard blocked in some restricted webviews; mailto remains primary action.
    }
  };

  const handleBack = () => {
    if (activeOverlay !== 'helpSupportOverlay') {
      onSelectOverlay('helpSupportOverlay');
    } else {
      onClose();
    }
  };

  const titleMap: Record<SupportOverlayId, string> = {
    helpSupportOverlay: 'Help & Support',
    aboutOverlay: 'About Radaa',
    contactOverlay: 'Contact Radaa',
    legalPrivacyOverlay: 'Privacy Policy',
    legalTermsOverlay: 'Terms of Service',
    legalGuidelinesOverlay: 'Community Guidelines',
    legalReportingOverlay: 'Content & Image Removal',
  };

  const iconMap: Record<SupportOverlayId, React.ReactNode> = {
    helpSupportOverlay: <LifeBuoy className="w-5 h-5 text-[#FD550A]" />,
    aboutOverlay: <Compass className="w-5 h-5 text-[#FD550A]" />,
    contactOverlay: <Mail className="w-5 h-5 text-[#FD550A]" />,
    legalPrivacyOverlay: <ShieldCheck className="w-5 h-5 text-[#FD550A]" />,
    legalTermsOverlay: <FileText className="w-5 h-5 text-[#FD550A]" />,
    legalGuidelinesOverlay: <Sparkles className="w-5 h-5 text-[#FD550A]" />,
    legalReportingOverlay: <Flag className="w-5 h-5 text-[#FD550A]" />,
  };

  const renderLegalDocument = (docKey: 'privacy' | 'terms' | 'guidelines') => {
    const content = (legal.docs as Record<string, LegalDocShape>)[docKey];
    if (!content) return null;

    return (
      <div className="space-y-4">
        <div className="rounded-2xl bg-[#FD550A]/8 border border-[#FD550A]/25 px-4 py-3 text-xs text-slate-700 dark:text-slate-200">
          <p className="font-extrabold text-[#FD550A] uppercase tracking-wider text-[10px]">
            Draft Pending Owner Review · Version {legal.version}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
            Support, privacy &amp; takedown requests:{' '}
            <a href={SUPPORT_MAILTO} className="font-bold text-[#FD550A] underline">
              {SUPPORT_EMAIL}
            </a>
            {' · '}Collabs, events &amp; business:{' '}
            <a href={ADMIN_MAILTO} className="font-bold text-[#FD550A] underline">
              {ADMIN_EMAIL}
            </a>
            .
          </p>
        </div>

        {(legal as any).operator?.name && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Operated by {(legal as any).operator.name}
            {(legal as any).operator.address ? `, ${(legal as any).operator.address}` : ''}.
          </p>
        )}

        <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-4">
          {content.intro.map((paragraph, i) => (
            <p key={i} className="text-xs sm:text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed">
              {paragraph}
            </p>
          ))}

          {content.sections.map((section) => (
            <section key={section.h} className="pt-2 border-t border-slate-200/60 dark:border-white/5 space-y-2">
              <h4 className="text-sm font-black text-slate-900 dark:text-white">{section.h}</h4>
              {section.p?.map((paragraph, idx) => (
                <p key={idx} className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {paragraph}
                </p>
              ))}
              {section.li && (
                <ul className="space-y-1.5 pl-4 list-disc">
                  {section.li.map((item, idx) => (
                    <li key={idx} className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[75] bg-white dark:bg-[#121113] flex flex-col overflow-y-auto animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={titleMap[activeOverlay]}
    >
      {/* Top Bar */}
      <div className="sticky top-0 z-10 bg-white/95 dark:bg-[#121113]/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 py-3">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleBack}
              className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center text-slate-700 dark:text-slate-200 transition cursor-pointer shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              {iconMap[activeOverlay]}
              <h3 className="font-black text-sm uppercase tracking-wider text-slate-900 dark:text-white truncate">
                {titleMap[activeOverlay]}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="max-w-2xl mx-auto w-full px-4 py-5 flex-1 space-y-4">
        {/* HELP & SUPPORT */}
        {activeOverlay === 'helpSupportOverlay' && (
          <div className="space-y-4">
            {/* Compact Need a hand? strip */}
            <div className="rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 px-4 py-3 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#FD550A]/12 text-[#FD550A] flex items-center justify-center shrink-0">
                <LifeBuoy className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-black text-slate-900 dark:text-white leading-tight">
                  Need a hand?
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-snug mt-0.5">
                  Having trouble with something on Radaa? We&apos;re here to help.
                </p>
              </div>
            </div>

            {/* Contacts: Support & Admin */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Support Email */}
              <div className="rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-[#FD550A]">
                    <Mail className="w-4 h-4 shrink-0" />
                    <span className="text-[10px] font-black uppercase tracking-widest">
                      User Support &amp; Removals
                    </span>
                  </div>
                  <p className="text-sm font-black text-slate-900 dark:text-white break-all">
                    {SUPPORT_EMAIL}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    Account help, bugs, safety reports, or removing/updating your image, spot, or event.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={SUPPORT_MAILTO}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-[#FD550A] hover:bg-[#e54b07] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition"
                  >
                    <Mail className="w-3.5 h-3.5 shrink-0" />
                    <span>Email Support</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => handleCopyEmail(SUPPORT_EMAIL, 'support')}
                    className="py-2.5 px-3 rounded-xl bg-white dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:bg-slate-50 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 text-xs font-bold inline-flex items-center justify-center gap-1 transition cursor-pointer"
                    aria-label="Copy support email"
                  >
                    {copiedTarget === 'support' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Admin / Business / Collabs Email */}
              <div className="rounded-2xl bg-[#121113] text-white border border-white/10 p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-[#FD550A]">
                    <Briefcase className="w-4 h-4 shrink-0" />
                    <span className="text-[10px] font-black uppercase tracking-widest">
                      Collabs, Events &amp; Business
                    </span>
                  </div>
                  <p className="text-sm font-black text-white break-all">
                    {ADMIN_EMAIL}
                  </p>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Partnerships, collaborations, event listings, brand promos &amp; business inquiries.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={ADMIN_MAILTO}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-white text-[#121113] hover:bg-slate-100 text-xs font-extrabold flex items-center justify-center gap-1.5 transition"
                  >
                    <Mail className="w-3.5 h-3.5 shrink-0 text-[#FD550A]" />
                    <span>Email Admin</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => handleCopyEmail(ADMIN_EMAIL, 'admin')}
                    className="py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold inline-flex items-center justify-center gap-1 transition cursor-pointer"
                    aria-label="Copy admin email"
                  >
                    {copiedTarget === 'admin' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Image & Content Removal Notice */}
            <div className="rounded-2xl bg-[#FD550A]/8 border border-[#FD550A]/25 p-4 space-y-1.5">
              <div className="flex items-center gap-2">
                <Flag className="w-4 h-4 text-[#FD550A] shrink-0" />
                <p className="text-xs font-black text-slate-900 dark:text-white">
                  See your image, spot, or event on Radaa?
                </p>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                If you spot your photograph, likeness, venue listing, event poster, or any content anywhere on Radaa (in spots, events, cinemas, outings, or posts) and want it credited, updated, or removed, contact{' '}
                <a
                  href="mailto:support@radaa.app?subject=Radaa%20Image%20%2F%20Content%20Removal"
                  className="font-extrabold text-[#FD550A] underline"
                >
                  {SUPPORT_EMAIL}
                </a>{' '}
                and our team will handle it promptly.
              </p>
            </div>

            {/* About Radaa */}
            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center dark:bg-white/95 dark:px-2.5 dark:py-1 dark:rounded-xl">
                  <img
                    src={BRAND_LOGO_TRANSPARENT}
                    alt={BRAND_NAME}
                    className="h-8 w-auto object-contain block"
                    draggable={false}
                  />
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FD550A]/10 text-[#FD550A] text-[11px] font-black">
                  Leo rada ni gani?
                </span>
              </div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                About Radaa — Discover places, events and experiences. Find your next move.
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Radaa is a social discovery platform built around going out and sharing real experiences. Explore curated spots, live events, cinema showtimes, open outings, and community spot diaries from people who actually went — or suggest a spot, host an outing, and plan your next move with friends.
              </p>
            </div>

            {/* Legal & Policies */}
            <div className="rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 overflow-hidden divide-y divide-slate-200/70 dark:divide-white/10">
              <button
                type="button"
                onClick={() => onSelectOverlay('legalPrivacyOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-[#FD550A] shrink-0" />
                  <div>
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">Privacy Policy</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Data protection, third-party links, user content &amp; image removal rights
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => onSelectOverlay('legalTermsOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileText className="w-4 h-4 text-[#FD550A] shrink-0" />
                  <div>
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">Terms of Service</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Usage rules, third-party listings disclaimer &amp; liability terms
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => onSelectOverlay('legalGuidelinesOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Sparkles className="w-4 h-4 text-[#FD550A] shrink-0" />
                  <div>
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">Community Guidelines</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Safety standards across spots, outings, diaries &amp; chats
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => onSelectOverlay('legalReportingOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Flag className="w-4 h-4 text-[#FD550A] shrink-0" />
                  <div>
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">Content &amp; Image Removal</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      How to report profiles/posts or request photo &amp; listing takedowns
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            </div>

            <p className="text-center text-[11px] text-slate-400 dark:text-slate-500 pt-1">
              © 2026 Radaa. All rights reserved.
            </p>
          </div>
        )}

        {/* ABOUT RADAA */}
        {activeOverlay === 'aboutOverlay' && (
          <div className="space-y-4">
            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-6 space-y-4">
              <div className="inline-flex items-center dark:bg-white/95 dark:px-2.5 dark:py-1 dark:rounded-xl">
                <img
                  src={BRAND_LOGO_TRANSPARENT}
                  alt={BRAND_NAME}
                  className="h-10 w-auto object-contain block"
                  draggable={false}
                />
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FD550A]/10 text-[#FD550A] text-[11px] font-black">
                Leo rada ni gani?
              </div>
              <h2 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                Discover places, events and experiences. Find your next move.
              </h2>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Radaa is a social discovery platform built around going out and making plans together — helping you explore curated spots, live events, cinema showtimes, open outings, and real spot diary hangouts shared by people actually going there.
              </p>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Whether you&apos;re picking a spot, joining an outing, saving your favourite places, or recommending a hidden gem, Radaa brings discovery and planning together in one place.
              </p>
            </div>
          </div>
        )}

        {/* CONTACT */}
        {activeOverlay === 'contactOverlay' && (
          <div className="space-y-4">
            <div className="rounded-3xl bg-[#121113] text-white p-6 border border-white/10 space-y-3">
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[#FD550A]">
                CONTACT RADAA
              </p>
              <h2 className="text-xl font-black tracking-tight">Reach the right team</h2>
              <p className="text-xs sm:text-[13px] text-slate-300 leading-relaxed">
                For user support, bug reports, or image/spot/event removal requests, email{' '}
                <a href={SUPPORT_MAILTO} className="font-bold text-[#FD550A] underline">
                  {SUPPORT_EMAIL}
                </a>
                . For collaborations, events, partnerships, and business inquiries, email{' '}
                <a href={ADMIN_MAILTO} className="font-bold text-white underline">
                  {ADMIN_EMAIL}
                </a>
                .
              </p>
            </div>
          </div>
        )}

        {/* LEGAL DOCS */}
        {activeOverlay === 'legalPrivacyOverlay' && renderLegalDocument('privacy')}
        {activeOverlay === 'legalTermsOverlay' && renderLegalDocument('terms')}
        {activeOverlay === 'legalGuidelinesOverlay' && renderLegalDocument('guidelines')}

        {/* CONTENT & IMAGE REMOVAL */}
        {activeOverlay === 'legalReportingOverlay' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#FD550A]/8 border border-[#FD550A]/25 px-4 py-3 text-xs text-slate-700 dark:text-slate-200">
              <p className="font-extrabold text-[#FD550A] uppercase tracking-wider text-[10px]">
                Policy Notice · Requires Owner Review Before Launch
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                This summary describes Radaa&apos;s in-app reporting tools and direct takedown contact channel.
              </p>
            </div>

            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-4">
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                Content &amp; Image Removal Requests
              </h2>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                You can report inappropriate content or safety concerns directly inside Radaa wherever a Report control appears — including user profiles, statuses and replies, spot listings, outings, and direct messages.
              </p>
              <div className="space-y-2 pt-2 border-t border-slate-200/60 dark:border-white/5">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                  1. Requesting Image, Spot, Event, or Likeness Removal
                </h4>
                <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  If you see your image, likeness, venue listing, event poster, or any other content anywhere on Radaa (in spots, events, cinemas, outings, or posts) and want it credited, corrected, or removed, email{' '}
                  <a
                    href="mailto:support@radaa.app?subject=Radaa%20Image%20%2F%20Content%20Removal"
                    className="font-bold text-[#FD550A] underline"
                  >
                    {SUPPORT_EMAIL}
                  </a>{' '}
                  with the item name or screenshot and we will act on it promptly.
                </p>
              </div>
              <div className="space-y-2 pt-2 border-t border-slate-200/60 dark:border-white/5">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                  2. Collaborations, Events &amp; Business Inquiries
                </h4>
                <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  For official partnerships, collaborations, sponsored events, or business accounts, email{' '}
                  <a href={ADMIN_MAILTO} className="font-bold text-[#FD550A] underline">
                    {ADMIN_EMAIL}
                  </a>
                  .
                </p>
              </div>
              <div className="space-y-2 pt-2 border-t border-slate-200/60 dark:border-white/5">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">3. Urgent Safety</h4>
                <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  If someone is in immediate danger, contact local emergency services first and use the Emergency &amp; SOS Hub inside the menu to alert trusted contacts.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
