import { useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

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

function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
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

  return {
    isInstalled: installed,
    canPromptNative: Boolean(deferredPrompt),
    isIOS: detectIOS(),
    promptInstall: triggerNativePWAInstall,
  };
}
