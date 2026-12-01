/* RADA PULSE service worker: makes repeat launches fast and gives an offline shell.
 * No build step needed. Bump VERSION to force every device to drop old caches. */
const VERSION = 'rada-v13';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const RUNTIME = `${VERSION}-runtime`;
const RUNTIME_MAX_ENTRIES = 1500;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > max) await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
}

// Fonts, icon CSS, map library, images: show the cached copy now, refresh it in the background.
async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(request);
  const refresh = fetch(request)
    .then((res) => {
      if (res.ok || res.type === 'opaque') {
        cache.put(request, res.clone()).then(() => trim(RUNTIME, RUNTIME_MAX_ENTRIES));
      }
      return res;
    })
    .catch(() => hit);
  return hit || refresh;
}

// Our stored photos and their resized copies never change under the same address, so once a copy is on the phone
// it is used as is. (Refreshing it in the background re-downloaded every photo on every view and burned the
// Supabase download quota.)
async function cacheFirst(request) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') {
    cache.put(request, res.clone()).then(() => trim(RUNTIME, RUNTIME_MAX_ENTRIES));
  }
  return res;
}

// Page loads: always try the network (so new deploys show up), fall back to the cached shell offline.
async function networkFirstPage(request) {
  const cache = await caches.open(SHELL);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(request, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
    if (res.ok) cache.put('/', res.clone());
    return res;
  } catch {
    return (await cache.match('/')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Never cache live data: Supabase REST/auth/realtime/functions, our own API, anything with a range header (media).
  if (url.hostname.endsWith('.supabase.co') && !url.pathname.startsWith('/storage/v1/object/public/')) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
    return;
  }

  if (url.origin === self.location.origin) {
    // /assets/* (hashed JS/CSS chunks) and Vite dev HMR paths are never intercepted here.
    if (
      url.pathname.startsWith('/assets/') ||
      url.pathname.startsWith('/src/') ||
      url.pathname.startsWith('/@vite') ||
      url.pathname.startsWith('/@fs/') ||
      url.pathname.startsWith('/node_modules/')
    ) return;
    // Face-check model files never change under the same name: keep them after the first download.
    if (url.pathname.startsWith('/models/')) {
      event.respondWith(cacheFirst(request));
      return;
    }
    if (/\.(svg|jpg|jpeg|png|webp|ico|json)$/.test(url.pathname) && url.pathname !== '/sw.js' && url.pathname !== '/manifest.json') {
      event.respondWith(staleWhileRevalidate(request));
    }
    return;
  }

  const host = url.hostname;
  if (host === 'wsrv.nl' || (host.endsWith('.supabase.co') && url.pathname.startsWith('/storage/v1/object/public/'))) {
    event.respondWith(cacheFirst(request));
    return;
  }
  const cacheable =
    host === 'fonts.googleapis.com' ||
    host === 'fonts.gstatic.com' ||
    host === 'cdnjs.cloudflare.com' ||
    host === 'unpkg.com' ||
    host.endsWith('basemaps.cartocdn.com') ||
    host === 'images.unsplash.com' ||
    host === 'wsrv.nl' ||
    (host.endsWith('.supabase.co') && url.pathname.startsWith('/storage/v1/object/public/')) ||
    request.destination === 'image';
  if (cacheable) event.respondWith(staleWhileRevalidate(request));
});

// PWA Push notifications
self.addEventListener('push', (event) => {
  let payload = { title: 'RADA PULSE', body: 'You have a new update on RADA PULSE.', url: '/', tag: 'rada-pulse-update' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = {
        title: parsed.title || payload.title,
        body: parsed.body || parsed.message || payload.body,
        url: parsed.url || '/',
        tag: parsed.tag || payload.tag,
        ...(parsed.data ? { data: parsed.data } : {}),
      };
    }
  } catch {
    try {
      const txt = event.data ? event.data.text() : '';
      if (txt) payload.body = txt;
    } catch {}
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png?v=radapulse',
      badge: '/icon-192.png?v=radapulse',
      tag: payload.tag,
      renotify: true,
      data: { url: payload.url, ...(payload.data || {}) },
    })
  );
});

// Clicking a PWA notification focuses an existing app window or opens the target URL
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.url || '/';

  event.waitUntil(
    (async () => {
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of list) {
        if ('focus' in client) {
          await client.focus();
          client.postMessage({ type: 'rada:notification-click', ...data });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })()
  );
});
