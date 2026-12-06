import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, X, Megaphone, BellOff, BellRing } from 'lucide-react';
import {
  fetchNotifications,
  markNotificationsRead,
  deleteNotification,
  setBroadcastSubscription,
  type AppNotification,
} from '../lib/broadcasts';
import {
  getNotificationPermission,
  isPushEnabledPref,
  isPushSupported,
  requestPwaNotificationPermission,
  showPwaNotification,
  syncAppBadgeCount,
} from '../lib/pwaNotifications';

import type { UserProfile } from '../types';

interface Props {
  userId?: string | null;
  onViewUserProfile?: (profile: UserProfile) => void;
}

const timeAgo = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
};

export const NotificationBell: React.FC<Props> = ({ userId, onViewUserProfile }) => {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [perm, setPerm] = useState<NotificationPermission | 'unsupported'>(() => getNotificationPermission());
  const [pushPref, setPushPref] = useState<boolean>(() => isPushEnabledPref());
  const seenIdsRef = useRef<Set<string> | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    const rows = await fetchNotifications();
    setItems(rows);
    const unreadRows = rows.filter((n) => !n.read_at);
    void syncAppBadgeCount(unreadRows.length);

    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(rows.map((r) => r.id));
    } else {
      for (const n of unreadRows) {
        if (!seenIdsRef.current.has(n.id)) {
          seenIdsRef.current.add(n.id);
          void showPwaNotification({
            id: `notif-${n.id}`,
            title: n.title || 'RADAA',
            body: n.body || (n.data?.host_handle ? `Update from ${n.data.host_handle}` : 'New update on RADAA'),
            tag: `rada-notif-${n.id}`,
            url: '/?tab=home',
            data: { notificationId: n.id, type: n.type },
          });
        }
      }
      rows.forEach((r) => seenIdsRef.current?.add(r.id));
    }
  }, [userId]);

  useEffect(() => {
    load();
    if (!userId) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 60000);
    const onFocus = () => {
      setPerm(getNotificationPermission());
      setPushPref(isPushEnabledPref());
      load();
    };
    const onPrefChanged = () => {
      setPerm(getNotificationPermission());
      setPushPref(isPushEnabledPref());
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('rada:push-pref-changed', onPrefChanged);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('rada:push-pref-changed', onPrefChanged);
    };
  }, [load, userId]);

  const itemsRef = useRef<AppNotification[]>([]);
  itemsRef.current = items;
  const openRef = useRef(false);
  openRef.current = open;

  const closeAndMarkRead = useCallback(async () => {
    setOpen(false);
    const ids = itemsRef.current.filter((n) => !n.read_at).map((n) => n.id);
    if (!ids.length) return;
    setItems((cur) => cur.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() })));
    void syncAppBadgeCount(0);
    try { await markNotificationsRead(ids); } catch { /* shown again as unread on the next refresh */ }
  }, []);

  useEffect(() => {
    const h = (e: Event) => {
      if (openRef.current && ref.current && !ref.current.contains(e.target as Node)) closeAndMarkRead();
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [closeAndMarkRead]);

  if (!userId) return null;

  const unread = items.filter((n) => !n.read_at).length;

  const toggle = async () => {
    if (open) {
      await closeAndMarkRead();
    } else {
      setPerm(getNotificationPermission());
      setPushPref(isPushEnabledPref());
      setOpen(true);
      await load();
    }
  };

  const enableAlerts = async () => {
    const res = await requestPwaNotificationPermission();
    setPerm(res.permission);
    setPushPref(isPushEnabledPref());
    if (res.granted) {
      await showPwaNotification({
        id: `welcome-${Date.now()}`,
        title: 'RADAA Alerts Active',
        body: 'You will receive chat, outing, and event notifications even on your installed app.',
        tag: 'rada-alerts-active',
        url: '/',
      });
    }
  };

  const stopUpdates = async (n: AppNotification) => {
    const hostId = n.data?.host_id as string | undefined;
    if (!hostId) return;
    setBusy(n.id);
    try {
      await setBroadcastSubscription(hostId, false);
      setItems((cur) => cur.filter((x) => !(x.type === 'broadcast' && x.data?.host_id === hostId)));
    } catch {
      /* leave the notification in place so the person can retry */
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    const next = items.filter((n) => n.id !== id);
    setItems(next);
    void syncAppBadgeCount(next.filter((n) => !n.read_at).length);
    await deleteNotification(id);
  };

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={toggle}
        className="relative w-9 h-9 sm:w-10 sm:h-10 shrink-0 flex items-center justify-center rounded-full bg-slate-100 dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors text-slate-700 dark:text-slate-200 focus:outline-none cursor-pointer"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      >
        <Bell className="w-4.5 h-4.5" />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#E0533C] text-white text-[10px] font-black flex items-center justify-center border-2 border-white dark:border-[#121113]">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-[64px] sm:top-full sm:mt-2 sm:w-80 max-h-[70vh] overflow-y-auto bg-white dark:bg-[#1C1A1E] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl z-50">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <span className="text-sm font-black text-slate-900 dark:text-slate-100">Notifications</span>
            <button type="button" onClick={closeAndMarkRead} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>

          {isPushSupported() && perm === 'default' && pushPref && (
            <div className="px-4 py-2.5 bg-orange-50/70 dark:bg-orange-950/20 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold text-slate-900 dark:text-slate-100">Turn on device alerts</p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">Get notified for messages &amp; outings</p>
              </div>
              <button
                type="button"
                onClick={enableAlerts}
                className="px-2.5 py-1.5 rounded-xl bg-[#E0533C] text-white text-[11px] font-black flex items-center gap-1 shrink-0 cursor-pointer hover:bg-orange-700 transition"
              >
                <BellRing className="w-3 h-3" /> Enable
              </button>
            </div>
          )}

          {isPushSupported() && perm === 'denied' && (
            <div className="px-4 py-2 bg-slate-50 dark:bg-white/[0.04] border-b border-slate-100 dark:border-slate-800">
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Device alerts are blocked. Allow notifications in your browser or app settings to receive PWA alerts.
              </p>
            </div>
          )}

          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">Nothing yet. Updates from hosts you follow and outing updates show up here.</div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((n) => (
                <li key={n.id} className={`px-4 py-3 ${n.read_at ? '' : 'bg-orange-50/60 dark:bg-orange-950/20'}`}>
                  <div className="flex items-start gap-2.5">
                    <div className="w-7 h-7 rounded-lg bg-[#E0533C]/10 text-[#E0533C] flex items-center justify-center shrink-0 mt-0.5">
                      <Megaphone className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-black text-slate-900 dark:text-slate-100 break-words">{n.title}</p>
                        <span className="text-[10px] text-slate-400 shrink-0">{timeAgo(n.created_at)}</span>
                      </div>
                      {n.type === 'broadcast' && n.data?.host_handle && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!onViewUserProfile || !n.data?.host_handle) return;
                            const raw = String(n.data.host_handle);
                            const handle = raw.startsWith('@') ? raw : `@${raw}`;
                            setOpen(false);
                            onViewUserProfile({
                              id: String(n.data.host_id || ''),
                              name: handle.replace(/^@/, ''),
                              handle,
                              avatar: '',
                              bio: '',
                              loc: 'Nairobi',
                            });
                          }}
                          className="text-[10px] font-bold text-[#E0533C] dark:text-[#D17A68] hover:underline cursor-pointer text-left"
                        >
                          from {n.data.host_handle}
                        </button>
                      )}
                      {n.body && <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">{n.body}</p>}
                      <div className="mt-1.5 flex items-center gap-3">
                        {n.type === 'broadcast' && n.data?.host_id && (
                          <button
                            type="button"
                            disabled={busy === n.id}
                            onClick={() => stopUpdates(n)}
                            className="text-[10px] font-bold text-slate-500 hover:text-red-600 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <BellOff className="w-3 h-3" /> Stop updates
                          </button>
                        )}
                        <button type="button" onClick={() => remove(n.id)} className="text-[10px] font-bold text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer">
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
