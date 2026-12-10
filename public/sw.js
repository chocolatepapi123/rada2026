/* Radaa service worker: caches only the app shell, hashed production assets, and public imagery.
 * Strictly never caches authenticated APIs, Supabase REST/auth/realtime/functions, signed URLs, or private chat media.
 * Bump VERSION to force every device to drop old caches. */
const VERSION = 'radaa-v17';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const RUNTIME = `${VERSION}-runtime`;
const RUNTIME_MAX_ENTRIES = 1200;

const PRECACHE_URLS = [
  '/',
  '/offline.html',
  '/manifest.json',
  '/boot.js',
  '/icon-192.png?v=radaa3',
  '/icon-512.png?v=radaa3',
  '/icon-maskable-512.png?v=radaa3',
  '/apple-touch-icon.png?v=radaa3',
  '/favicon.png?v=radaa3',
  '/radaa-logo-orange.png?v=radaa3',
  '/radaa-logo-transparent.png?v=radaa3',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL);
        await Promise.allSettled(
          PRECACHE_URLS.map((url) => cache.add(new Request(url, { cache: 'reload' })))
        );
      } catch {}
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'RADAA_CLEAR_PRIVATE_CACHES') {
    event.waitUntil(caches.delete(RUNTIME));
  }
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > max) await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
}

function isSensitiveOrPrivateRequest(request, url) {
  if (request.headers.has('authorization') || request.headers.has('range')) return true;
  if (url.pathname.startsWith('/api/')) return true;

  // Never cache signed storage URLs, authenticated storage objects, or private chat media.
  if (
    url.pathname.includes('/storage/v1/object/sign/') ||
    url.pathname.includes('/storage/v1/object/authenticated/') ||
    url.pathname.includes('/chat-media/') ||
    url.searchParams.has('token')
  ) {
    return true;
  }

  // Never cache live Supabase REST, auth, realtime, functions, or non-public storage.
  if (url.hostname.endsWith('.supabase.co') && !url.pathname.startsWith('/storage/v1/object/public/')) {
    return true;
  }

  return false;
}

// Fonts, icon CSS, map library, static images: show cached copy immediately, refresh in background.
async function staleWhileRevalidate(request, cacheName = RUNTIME) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  const refresh = fetch(request)
    .then((res) => {
      if (res.ok || res.type === 'opaque') {
        cache.put(request, res.clone()).then(() => {
          if (cacheName === RUNTIME) return trim(RUNTIME, RUNTIME_MAX_ENTRIES);
        });
      }
      return res;
    })
    .catch(() => hit);
  return hit || refresh;
}

// Immutable hashed Vite bundles and public photos stored under permanent URLs.
async function cacheFirst(request, cacheName = RUNTIME) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') {
    cache.put(request, res.clone()).then(() => {
      if (cacheName === RUNTIME) return trim(RUNTIME, RUNTIME_MAX_ENTRIES);
    });
  }
  return res;
}

// Page navigations: always try network first (so new deploys show up), fall back to cached shell or offline page.
async function networkFirstPage(request) {
  const cache = await caches.open(SHELL);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(request, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
    if (res.ok && res.type === 'basic') {
      cache.put('/', res.clone());
    }
    return res;
  } catch {
    return (await cache.match('/')) || (await cache.match('/offline.html')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (isSensitiveOrPrivateRequest(request, url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
    return;
  }

  if (url.origin === self.location.origin) {
    // Skip Vite dev HMR / module source requests so local development stays live.
    if (
      url.pathname.startsWith('/src/') ||
      url.pathname.startsWith('/@vite') ||
      url.pathname.startsWith('/@fs/') ||
      url.pathname.startsWith('/@react-refresh') ||
      url.pathname.startsWith('/node_modules/') ||
      url.searchParams.has('t') ||
      url.searchParams.has('import')
    ) {
      return;
    }

    // Hashed production Vite bundles and face-check models are immutable by path.
    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/models/')) {
      event.respondWith(cacheFirst(request, ASSETS));
      return;
    }

    // Core shell resources: check cache fallback on offline reload without serving stale SW code.
    if (url.pathname === '/sw.js' || url.pathname === '/manifest.json') return;
    if (url.pathname === '/offline.html' || url.pathname === '/boot.js') {
      event.respondWith(staleWhileRevalidate(request, SHELL));
      return;
    }

    if (/\.(svg|jpg|jpeg|png|webp|ico|woff2?)$/i.test(url.pathname)) {
      event.respondWith(staleWhileRevalidate(request, SHELL));
    }
    return;
  }

  // Explicit public CDN allowlist only (never blanket-cache arbitrary third-party image URLs).
  const host = url.hostname;
  if (host === 'wsrv.nl' || (host.endsWith('.supabase.co') && url.pathname.startsWith('/storage/v1/object/public/'))) {
    event.respondWith(cacheFirst(request, RUNTIME));
    return;
  }

  const cacheablePublicHost =
    host === 'fonts.googleapis.com' ||
    host === 'fonts.gstatic.com' ||
    host === 'cdnjs.cloudflare.com' ||
    host === 'unpkg.com' ||
    host.endsWith('basemaps.cartocdn.com') ||
    host === 'images.unsplash.com';

  if (cacheablePublicHost) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME));
  }
});

// PWA Push notifications
self.addEventListener('push', (event) => {
  let payload = { title: 'Radaa', body: 'You have a new update on Radaa.', url: '/', tag: 'radaa-update' };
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
      icon: '/icon-192.png?v=radaa3',
      badge: '/icon-192.png?v=radaa3',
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
