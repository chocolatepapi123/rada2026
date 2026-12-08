import React, { useState } from 'react';
import {
  ArrowLeft,
  Check,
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
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from './SiteFooter';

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
  const [copied, setCopied] = useState(false);

  if (!isSupportOrInfoOverlay(activeOverlay)) return null;

  const handleCopyEmail = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(SUPPORT_EMAIL);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // Clipboard blocked in some restricted webviews; mailto remains primary action.
    }
  };

  const titleMap: Record<SupportOverlayId, string> = {
    helpSupportOverlay: 'Help & Support',
    aboutOverlay: 'About Radaa',
    contactOverlay: 'Contact Radaa',
    legalPrivacyOverlay: 'Privacy Policy',
    legalTermsOverlay: 'Terms of Service',
    legalGuidelinesOverlay: 'Community Guidelines',
    legalReportingOverlay: 'Content Reporting',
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
            This document reflects RADAA&apos;s current draft policy and should be reviewed by the platform owner before formal commercial launch. Questions or corrections:{' '}
            <a href={SUPPORT_MAILTO} className="font-bold text-[#FD550A] underline">
              {SUPPORT_EMAIL}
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
              onClick={onClose}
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
      <div className="max-w-2xl mx-auto w-full px-4 py-6 flex-1 space-y-5">
        {/* HELP & SUPPORT */}
        {activeOverlay === 'helpSupportOverlay' && (
          <div className="space-y-5">
            {/* Hero */}
            <div className="rounded-3xl bg-[#121113] text-white p-6 border border-white/10 relative overflow-hidden">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -right-10 -top-10 w-44 h-44 rounded-full bg-[#FD550A]/25 blur-3xl"
              />
              <div className="relative space-y-2.5">
                <div className="w-11 h-11 rounded-2xl bg-[#FD550A]/15 border border-[#FD550A]/30 flex items-center justify-center">
                  <LifeBuoy className="w-5 h-5 text-[#FD550A]" />
                </div>
                <h2 className="text-2xl font-black tracking-tight">Need a hand?</h2>
                <p className="text-sm text-slate-300 leading-relaxed max-w-md">
                  Having trouble with something on Radaa? We&apos;re here to help.
                </p>
              </div>
            </div>

            {/* Email Support */}
            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-[#FD550A]/12 text-[#FD550A] flex items-center justify-center shrink-0">
                  <Mail className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                    Email Support
                  </p>
                  <p className="text-base font-black text-slate-900 dark:text-white mt-0.5 break-all">
                    {SUPPORT_EMAIL}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                    Tell us clearly what happened, which screen you were on (e.g. Spots, Events, Outings, Profile, or Chats), and your device so we can sort it out faster.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <a
                  href={SUPPORT_MAILTO}
                  className="flex-1 py-3 px-4 rounded-2xl bg-[#FD550A] hover:bg-[#e54b07] active:scale-[0.99] text-white text-xs font-black flex items-center justify-center gap-2 shadow-lg shadow-[#FD550A]/20 transition"
                >
                  <Mail className="w-4 h-4 shrink-0" />
                  <span>Email Support</span>
                </a>
                <button
                  type="button"
                  onClick={handleCopyEmail}
                  className="py-3 px-4 rounded-2xl bg-white dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:bg-slate-50 dark:hover:bg-white/10 text-slate-800 dark:text-slate-200 text-xs font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy Email</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Helpful Links */}
            <div className="rounded-3xl bg-white dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 overflow-hidden divide-y divide-slate-200/70 dark:divide-white/10">
              <button
                type="button"
                onClick={() => onSelectOverlay('legalReportingOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div>
                  <p className="text-xs font-extrabold text-slate-900 dark:text-white">Content Reporting &amp; Safety</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">How to report profiles, statuses, spots, or outings</p>
                </div>
                <Flag className="w-4 h-4 text-[#FD550A] shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => onSelectOverlay('legalGuidelinesOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div>
                  <p className="text-xs font-extrabold text-slate-900 dark:text-white">Community Guidelines</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Safety rules and standards across Radaa</p>
                </div>
                <Sparkles className="w-4 h-4 text-[#FD550A] shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => onSelectOverlay('legalPrivacyOverlay')}
                className="w-full p-4 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition cursor-pointer"
              >
                <div>
                  <p className="text-xs font-extrabold text-slate-900 dark:text-white">Privacy Policy</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">How your account, diary, and location data are handled</p>
                </div>
                <ShieldCheck className="w-4 h-4 text-[#FD550A] shrink-0" />
              </button>
            </div>
          </div>
        )}

        {/* ABOUT RADAA */}
        {activeOverlay === 'aboutOverlay' && (
          <div className="space-y-5">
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
                Radaa is a social discovery guide built around going out in Nairobi and across Kenya — helping you explore curated spots, live events, cinema showtimes, open outings, and real spot diary hangouts shared by people actually going there.
              </p>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Whether you&apos;re picking a spot for tonight, joining a group outing, or recommending a hidden gem, Radaa brings the city&apos;s pulse together in one place.
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => onSelectOverlay('helpSupportOverlay')}
                className="px-4 py-2.5 rounded-2xl bg-[#FD550A] hover:bg-[#e54b07] text-white text-xs font-extrabold inline-flex items-center gap-2 transition cursor-pointer"
              >
                <LifeBuoy className="w-4 h-4" />
                <span>Help &amp; Support</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectOverlay('contactOverlay')}
                className="px-4 py-2.5 rounded-2xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200 dark:border-white/10 text-slate-800 dark:text-slate-200 text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer"
              >
                <Mail className="w-4 h-4 text-[#FD550A]" />
                <span>Contact Us</span>
              </button>
            </div>
          </div>
        )}

        {/* CONTACT */}
        {activeOverlay === 'contactOverlay' && (
          <div className="space-y-5">
            <div className="rounded-3xl bg-[#121113] text-white p-6 border border-white/10 space-y-3">
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[#FD550A]">
                GET IN TOUCH
              </p>
              <h2 className="text-xl font-black tracking-tight">Contact Radaa</h2>
              <p className="text-xs sm:text-[13px] text-slate-300 leading-relaxed">
                For app help, spot or event listing corrections, venue inquiries, or safety reports, email our team directly.
              </p>
              <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
                <a
                  href={SUPPORT_MAILTO}
                  className="py-3 px-4 rounded-2xl bg-[#FD550A] hover:bg-[#e54b07] text-white text-xs font-black inline-flex items-center justify-center gap-2 transition"
                >
                  <Mail className="w-4 h-4" />
                  <span>{SUPPORT_EMAIL}</span>
                </a>
                <button
                  type="button"
                  onClick={handleCopyEmail}
                  className="py-3 px-4 rounded-2xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  <span>{copied ? 'Copied' : 'Copy Address'}</span>
                </button>
              </div>
            </div>

            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-2.5">
              <p className="text-xs font-black text-slate-900 dark:text-white">Need troubleshooting help?</p>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Visit Help &amp; Support for quick guidance on what to include when reporting a technical issue.
              </p>
              <button
                type="button"
                onClick={() => onSelectOverlay('helpSupportOverlay')}
                className="text-xs font-extrabold text-[#FD550A] hover:underline inline-flex items-center gap-1.5 cursor-pointer pt-1"
              >
                <LifeBuoy className="w-3.5 h-3.5" />
                <span>Open Help &amp; Support</span>
              </button>
            </div>
          </div>
        )}

        {/* LEGAL DOCS */}
        {activeOverlay === 'legalPrivacyOverlay' && renderLegalDocument('privacy')}
        {activeOverlay === 'legalTermsOverlay' && renderLegalDocument('terms')}
        {activeOverlay === 'legalGuidelinesOverlay' && renderLegalDocument('guidelines')}

        {/* CONTENT REPORTING */}
        {activeOverlay === 'legalReportingOverlay' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#FD550A]/8 border border-[#FD550A]/25 px-4 py-3 text-xs text-slate-700 dark:text-slate-200">
              <p className="font-extrabold text-[#FD550A] uppercase tracking-wider text-[10px]">
                Policy Notice · Requires Owner Review Before Launch
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                This summary describes Radaa&apos;s current in-app reporting tools and direct email escalation path. Formal legal review by the owner is recommended before launch.
              </p>
            </div>

            <div className="rounded-3xl bg-[#F8F8F6] dark:bg-[#1C1A1E] border border-slate-200/80 dark:border-white/10 p-5 space-y-4">
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                Content Reporting &amp; Takedown Requests
              </h2>
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                You can report inappropriate content or safety concerns directly inside Radaa wherever a Report control appears — including user profiles, statuses and replies, spot listings, outings, and direct messages.
              </p>
              <div className="space-y-2 pt-2 border-t border-slate-200/60 dark:border-white/5">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">1. In-App Reporting</h4>
                <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  Open the item&apos;s menu or profile actions and choose Report to send the item to Radaa moderation for review under the Community Guidelines.
                </p>
              </div>
              <div className="space-y-2 pt-2 border-t border-slate-200/60 dark:border-white/5">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">2. Spot, Event, or Rights Corrections</h4>
                <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  If you represent a venue, event organiser, or rights holder and need a listing updated, credited, or removed, write to{' '}
                  <a
                    href="mailto:support@radaa.app?subject=Radaa%20Content%20Report"
                    className="font-bold text-[#FD550A] underline"
                  >
                    {SUPPORT_EMAIL}
                  </a>{' '}
                  with the spot or event name and details of the request.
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
