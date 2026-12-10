import { useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallPlatform = 'ios-safari' | 'mac-safari' | 'chromium' | 'firefox' | 'other';

const DISMISS_SESSION_KEY = 'radaa_pwa_install_dismissed';

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    if (window.matchMedia?.('(display-mode: window-controls-overlay)').matches) return true;
    if ((window.navigator as any).standalone === true) return true;
  } catch {}
  return false;
}

export function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function detectMacSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (detectIOS()) return false;
  const ua = navigator.userAgent || '';
  const isMac = /macintosh|mac os x/i.test(ua) || navigator.platform === 'MacIntel';
  const isSafariEngine =
    /safari/i.test(ua) &&
    !/chrome|chromium|crios|edg|edgios|edga|firefox|fxios|opr|opera/i.test(ua);
  return isMac && isSafariEngine;
}

export function detectInstallPlatform(canPromptNative = false): InstallPlatform {
  if (detectIOS()) return 'ios-safari';
  if (detectMacSafari()) return 'mac-safari';
  if (canPromptNative) return 'chromium';
  if (typeof navigator !== 'undefined' && /firefox|fxios/i.test(navigator.userAgent || '')) {
    return 'firefox';
  }
  return 'other';
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = detectStandalone();
let listenersAttached = false;
const subscribers = new Set<() => void>();

function notify() {
  subscribers.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

/**
 * Attach global PWA install listeners as early as possible so `beforeinstallprompt`
 * is never missed while the splash screen is showing.
 */
export function initPWAInstall(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  listenersAttached = true;

  installed = detectStandalone();

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    try {
      sessionStorage.setItem(DISMISS_SESSION_KEY, '1');
    } catch {}
    notify();
  });

  try {
    const mql = window.matchMedia?.('(display-mode: standalone)');
    if (mql?.addEventListener) {
      mql.addEventListener('change', (e) => {
        if (e.matches) {
          installed = true;
          deferredPrompt = null;
          notify();
        }
      });
    }
  } catch {}
}

// Initialize immediately on module import
initPWAInstall();

export function hasDismissedInstallThisSession(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissInstallForSession(): void {
  try {
    sessionStorage.setItem(DISMISS_SESSION_KEY, '1');
  } catch {}
}

export async function triggerNativePWAInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  notify();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') {
      installed = true;
      notify();
    }
    return choice.outcome;
  } catch {
    return 'unavailable';
  }
}

export function usePWAInstall() {
  const [, setTick] = useState(0);

  useEffect(() => {
    initPWAInstall();
    const onUpdate = () => setTick((t) => t + 1);
    subscribers.add(onUpdate);
    return () => {
      subscribers.delete(onUpdate);
    };
  }, []);

  const canPromptNative = Boolean(deferredPrompt);
  const isIOS = detectIOS();
  const isMacSafari = detectMacSafari();
  const platform = detectInstallPlatform(canPromptNative);

  return {
    isInstalled: installed,
    canPromptNative,
    isIOS,
    isMacSafari,
    platform,
    promptInstall: triggerNativePWAInstall,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
