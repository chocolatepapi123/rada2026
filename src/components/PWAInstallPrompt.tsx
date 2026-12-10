import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, Laptop, MoreVertical, PlusSquare, Share, X } from 'lucide-react';
import { BRAND_ICON_192, BRAND_NAME } from '../lib/brand';
import { usePWAInstall } from '../lib/pwaInstall';

interface PWAInstallPromptProps {
  open: boolean;
  onClose: () => void;
  onInstalled?: () => void;
}

export const PWAInstallPrompt: React.FC<PWAInstallPromptProps> = ({
  open,
  onClose,
  onInstalled,
}) => {
  const { isInstalled, canPromptNative, isIOS, isMacSafari, platform, promptInstall } = usePWAInstall();
  const [showBrowserGuide, setShowBrowserGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (isInstalled && open) {
      onClose();
    }
  }, [isInstalled, open, onClose]);

  useEffect(() => {
    if (!open) {
      setShowBrowserGuide(false);
      setInstalling(false);
      setCopiedLink(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || isInstalled) return null;

  const isGuidedOnly = isIOS || isMacSafari;

  const handleInstallClick = async () => {
    if (isGuidedOnly || !canPromptNative) {
      setShowBrowserGuide(true);
      return;
    }
    setInstalling(true);
    try {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        onInstalled?.();
        onClose();
      } else if (outcome === 'unavailable') {
        setShowBrowserGuide(true);
      } else {
        onClose();
      }
    } finally {
      setInstalling(false);
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2200);
    } catch {}
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="radaa-install-title"
      className="fixed inset-0 z-[210] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[430px] bg-white dark:bg-[#1C1A1E] rounded-t-[30px] sm:rounded-[30px] shadow-2xl border border-slate-200/80 dark:border-white/10 overflow-hidden animate-in slide-in-from-bottom-6 sm:zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Radaa gradient bar */}
        <div className="h-1.5 w-full bg-gradient-to-r from-[#FD5701] via-[#E0533C] to-[#EE8A47]" />

        {/* Mobile sheet grab handle */}
        <div className="sm:hidden pt-2.5 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-slate-200 dark:bg-slate-700" />
        </div>

        <div className="px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:p-6 space-y-4">
          {/* App Identity Row */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <img
                src={BRAND_ICON_192}
                alt={BRAND_NAME}
                className="w-14 h-14 rounded-2xl shadow-md shadow-[#FD5701]/25 shrink-0 select-none"
                draggable={false}
              />
              <div className="min-w-0">
                <h2
                  id="radaa-install-title"
                  className="text-lg font-black tracking-tight text-slate-900 dark:text-white leading-tight"
                >
                  Install {BRAND_NAME}
                </h2>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                  Keep spots, events &amp; outings one tap away.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close install prompt"
              className="w-11 h-11 -mr-2 -mt-2 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FD5701]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Guided Instructions (iOS/iPadOS Safari, Mac Safari, or fallback desktop/Android browser) */}
          {(isGuidedOnly || showBrowserGuide) && (
            <div className="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 p-3.5 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
              {isIOS ? (
                <>
                  <p className="font-extrabold text-slate-900 dark:text-white">
                    Add {BRAND_NAME} to your iPhone or iPad:
                  </p>
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#FD5701]/15 text-[#FD5701] font-black text-[11px] flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="leading-snug">
                      Tap the{' '}
                      <Share className="w-3.5 h-3.5 inline-block mx-0.5 text-[#FD5701] -mt-0.5" />{' '}
                      <strong>Share</strong> button in Safari&apos;s bar.
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#FD5701]/15 text-[#FD5701] font-black text-[11px] flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span className="leading-snug">
                      Scroll down and tap{' '}
                      <PlusSquare className="w-3.5 h-3.5 inline-block mx-0.5 text-[#FD5701] -mt-0.5" />{' '}
                      <strong>Add to Home Screen</strong>.
                    </span>
                  </div>
                </>
              ) : isMacSafari ? (
                <>
                  <p className="font-extrabold text-slate-900 dark:text-white">
                    Add {BRAND_NAME} to your Mac Dock in Safari:
                  </p>
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#FD5701]/15 text-[#FD5701] font-black text-[11px] flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="leading-snug">
                      Open <strong>File &rarr; Add to Dock&hellip;</strong> in Safari&apos;s top menu bar, or click{' '}
                      <Share className="w-3.5 h-3.5 inline-block mx-0.5 text-[#FD5701] -mt-0.5" />{' '}
                      <strong>Share</strong>.
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#FD5701]/15 text-[#FD5701] font-black text-[11px] flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span className="leading-snug">
                      Click <Laptop className="w-3.5 h-3.5 inline-block mx-0.5 text-[#FD5701] -mt-0.5" />{' '}
                      <strong>Add</strong> to launch {BRAND_NAME} as a dedicated macOS web app.
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <p className="font-extrabold text-slate-900 dark:text-white">
                    {platform === 'firefox'
                      ? 'This browser does not support desktop web app installation'
                      : 'Install from your browser menu:'}
                  </p>
                  <p className="leading-relaxed text-slate-600 dark:text-slate-300">
                    {platform === 'firefox' ? (
                      <>
                        Firefox desktop does not install web apps natively. Open {BRAND_NAME} in{' '}
                        <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Safari</strong> to add it as an app.
                      </>
                    ) : (
                      <>
                        Tap your browser&apos;s{' '}
                        <MoreVertical className="w-3.5 h-3.5 inline-block text-[#FD5701] -mt-0.5" />{' '}
                        menu or address-bar install icon, then choose{' '}
                        <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                      </>
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#FD5701] hover:underline cursor-pointer pt-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FD5701] rounded"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Link copied — open in Chrome, Edge, or Safari</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy app link to open in Chrome / Safari</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="space-y-2 pt-0.5">
            {isGuidedOnly || showBrowserGuide ? (
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-[#FD5701] to-[#E0533C] text-white font-black text-sm shadow-lg shadow-[#FD5701]/25 hover:opacity-95 active:scale-[0.98] transition flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#FD5701]"
              >
                <span>Got it</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={installing}
                onClick={handleInstallClick}
                className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-[#FD5701] to-[#E0533C] text-white font-black text-sm shadow-lg shadow-[#FD5701]/25 hover:opacity-95 active:scale-[0.98] transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#FD5701]"
              >
                <Download className="w-4 h-4" />
                <span>{installing ? 'Opening installer...' : `Install ${BRAND_NAME} App`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[44px] rounded-2xl bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-200/80 dark:hover:bg-white/10 active:scale-[0.98] transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FD5701]"
            >
              Continue in browser
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
