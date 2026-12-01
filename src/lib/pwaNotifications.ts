/**
 * PWA & Web Notification helper:
 * - Persists user's push notification preference
 * - Requests permission safely inside user gestures
 * - Shows system notifications through the active Service Worker registration
 *   (required on Android Chrome / installed PWAs), falling back to window.Notification
 * - Syncs PWA app icon unread badge via navigator.setAppBadge
 */

const PUSH_PREF_KEY = 'rada_push_notifications_enabled_v1';
const SEEN_NOTIF_IDS_KEY = 'rada_pwa_notified_ids_v1';

export function isPushSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isPushSupported()) return 'unsupported';
  return Notification.permission;
}

export function isPushEnabledPref(): boolean {
  try {
    const raw = localStorage.getItem(PUSH_PREF_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setPushEnabledPref(enabled: boolean): void {
  try {
    localStorage.setItem(PUSH_PREF_KEY, enabled ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent('rada:push-pref-changed', { detail: { enabled } }));
  } catch {
    // ignore storage errors
  }
}

export async function ensureServiceWorkerReady(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw.js');
    }
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration | null>((resolve) => setTimeout(() => resolve(reg || null), 1500)),
    ]);
  } catch {
    return null;
  }
}

export async function requestPwaNotificationPermission(): Promise<{
  granted: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  if (!isPushSupported()) {
    return { granted: false, permission: 'unsupported', reason: 'Notifications are not supported in this browser.' };
  }
  await ensureServiceWorkerReady();
  try {
    const result = await Notification.requestPermission();
    const granted = result === 'granted';
    if (granted) setPushEnabledPref(true);
    return {
      granted,
      permission: result,
      reason: granted
        ? undefined
        : result === 'denied'
        ? 'Notifications are blocked in your browser or device settings.'
        : 'Notification permission was dismissed.',
    };
  } catch {
    return { granted: false, permission: getNotificationPermission(), reason: 'Could not request notification permission.' };
  }
}

export interface PwaNotificationPayload {
  id?: string;
  title: string;
  body?: string;
  tag?: string;
  url?: string;
  data?: Record<string, any>;
}

function wasAlreadyNotified(id?: string): boolean {
  if (!id) return false;
  try {
    const raw = localStorage.getItem(SEEN_NOTIF_IDS_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) && list.includes(id);
  } catch {
    return false;
  }
}

function markNotified(id?: string): void {
  if (!id) return;
  try {
    const raw = localStorage.getItem(SEEN_NOTIF_IDS_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    const next = Array.from(new Set([...(Array.isArray(list) ? list : []), id])).slice(-80);
    localStorage.setItem(SEEN_NOTIF_IDS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export async function showPwaNotification(payload: PwaNotificationPayload): Promise<boolean> {
  if (!isPushSupported() || !isPushEnabledPref()) return false;
  if (Notification.permission !== 'granted') return false;
  if (payload.id && wasAlreadyNotified(payload.id)) return false;

  const options: NotificationOptions & { renotify?: boolean } = {
    body: payload.body || '',
    icon: '/icon-192.png?v=radapulse',
    badge: '/icon-192.png?v=radapulse',
    tag: payload.tag || (payload.id ? `rada-${payload.id}` : 'rada-pulse'),
    renotify: Boolean(payload.id),
    data: {
      url: payload.url || '/',
      ...(payload.data || {}),
    },
  };

  try {
    const reg = await ensureServiceWorkerReady();
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(payload.title, options);
      markNotified(payload.id);
      return true;
    }
  } catch {
    // fallback to Notification constructor below
  }

  try {
    const n = new Notification(payload.title, options);
    n.onclick = () => {
      try { window.focus(); } catch {}
      if (payload.data || payload.url) {
        window.dispatchEvent(new CustomEvent('rada:notification-click', { detail: { url: payload.url, ...(payload.data || {}) } }));
      }
      n.close();
    };
    markNotified(payload.id);
    return true;
  } catch {
    return false;
  }
}

export async function syncAppBadgeCount(unreadCount: number): Promise<void> {
  if (typeof navigator === 'undefined') return;
  try {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (unreadCount > 0 && typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(unreadCount);
    } else if (typeof nav.clearAppBadge === 'function') {
      await nav.clearAppBadge();
    }
  } catch {
    // App Badging API is optional on desktop/older browsers
  }
}
