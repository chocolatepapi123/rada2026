import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { detectIOS, detectMacSafari, detectInstallPlatform } from '../src/lib/pwaInstall.ts';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function withNavigator<T>(mockNav: { userAgent: string; platform?: string; maxTouchPoints?: number }, fn: () => T): T {
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, 'navigator');
  const prevDesc = hadOwn ? Object.getOwnPropertyDescriptor(globalThis, 'navigator') : undefined;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: mockNav.userAgent,
      platform: mockNav.platform ?? '',
      maxTouchPoints: mockNav.maxTouchPoints ?? 0,
    },
  });
  try {
    return fn();
  } finally {
    if (hadOwn && prevDesc) {
      Object.defineProperty(globalThis, 'navigator', prevDesc);
    } else {
      delete (globalThis as any).navigator;
    }
  }
}

test('PWA manifest has valid Radaa metadata, icons, standalone display, and orientation any', () => {
  const manifest = JSON.parse(read('public/manifest.json'));
  assert.equal(manifest.name, 'Radaa');
  assert.equal(manifest.short_name, 'Radaa');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.orientation, 'any');
  assert.equal(manifest.start_url, '/');
  assert.equal(Array.isArray(manifest.icons), true);
  assert.equal(manifest.icons.some((i: any) => i.sizes === '192x192'), true);
  assert.equal(manifest.icons.some((i: any) => i.sizes === '512x512'), true);
  assert.equal(manifest.icons.some((i: any) => i.purpose === 'maskable'), true);
});

test('offline.html exists, has no inline JS, and links home without fake offline writes', () => {
  assert.equal(existsSync(join(root, 'public/offline.html')), true);
  const offlineHtml = read('public/offline.html');
  assert.equal(/<script/i.test(offlineHtml), false, 'offline.html must not contain scripts under CSP');
  assert.equal(/\sonload=/i.test(offlineHtml), false);
  assert.match(offlineHtml, /href="\/"/);
  assert.match(offlineHtml, /offline/i);
});

test('service worker precaches offline.html, skips private/signed/chat media, and clears runtime cache on logout/switch', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /\/offline\.html/);
  assert.match(sw, /\/assets\//);
  assert.match(sw, /RADAA_CLEAR_PRIVATE_CACHES/);
  assert.match(sw, /\/storage\/v1\/object\/sign\//);
  assert.match(sw, /\/storage\/v1\/object\/authenticated\//);
  assert.match(sw, /\/chat-media\//);
  assert.match(sw, /\/api\//);
  assert.match(sw, /isSensitiveOrPrivateRequest/);
  assert.match(sw, /url\.pathname\.startsWith\('\/src\/'\)/);
  assert.match(sw, /caches\.delete\(RUNTIME\)/);

  const headers = read('public/_headers');
  assert.match(headers, /\/offline\.html/);
  const vercel = JSON.parse(read('vercel.json'));
  assert.equal(vercel.headers.some((h: any) => typeof h.source === 'string' && h.source.includes('offline.html')), true);
});

test('PWA platform detection handles iPhone, iPad desktop mode, Mac Safari, Chromium, and Firefox desktop', () => {
  withNavigator({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 }, () => {
    assert.equal(detectIOS(), true);
    assert.equal(detectMacSafari(), false);
    assert.equal(detectInstallPlatform(false), 'ios-safari');
  });

  withNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 }, () => {
    assert.equal(detectIOS(), true);
    assert.equal(detectMacSafari(), false);
    assert.equal(detectInstallPlatform(false), 'ios-safari');
  });

  withNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 0 }, () => {
    assert.equal(detectIOS(), false);
    assert.equal(detectMacSafari(), true);
    assert.equal(detectInstallPlatform(false), 'mac-safari');
  });

  withNavigator({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36', platform: 'Win32' }, () => {
    assert.equal(detectIOS(), false);
    assert.equal(detectMacSafari(), false);
    assert.equal(detectInstallPlatform(true), 'chromium');
  });

  withNavigator({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0', platform: 'Win32' }, () => {
    assert.equal(detectInstallPlatform(false), 'firefox');
  });
});

test('responsive tablet/desktop layouts, keyboard shortcuts, and two-pane Socials are wired across components', () => {
  const nav = read('src/components/Navigation.tsx');
  assert.match(nav, /min-\[900px\]:w-64/);
  assert.match(nav, /Suggest a Spot/);
  assert.match(nav, /Add an Event/);

  const header = read('src/components/Header.tsx');
  assert.match(header, /min-\[900px\]:pl-64/);
  assert.match(header, /rada:focus-search/);
  assert.match(header, /NotificationBell/);

  const app = read('src/App.tsx');
  assert.match(app, /useOnlineStatus/);
  assert.match(app, /rada:clear-sw-cache/);
  assert.match(app, /min-\[900px\]:pl-64/);

  const home = read('src/components/HomeTab.tsx');
  assert.match(home, /xl:grid xl:grid-cols-\[minmax\(0,1fr\)_310px\]/);
  assert.match(home, /Quick Jump/);
  assert.match(home, /md:grid md:grid-cols-2/);

  const spots = read('src/components/SpotsTab.tsx');
  assert.match(spots, /md:grid md:grid-cols-2 lg:grid-cols-3/);

  const vault = read('src/components/VaultTab.tsx');
  assert.match(vault, /min-\[900px\]:grid-cols-\[360px_minmax\(0,1fr\)\]/);

  const luku = read('src/components/LukuEventsTab.tsx');
  assert.match(luku, /min-\[900px\]:grid-cols-\[360px_minmax\(0,1fr\)\]/);

  const outings = read('src/components/OutingsTab.tsx');
  assert.match(outings, /md:grid md:grid-cols-2 xl:grid-cols-3/);

  const socials = read('src/components/SocialsTab.tsx');
  assert.match(socials, /min-\[900px\]:max-w-6xl/);
  assert.match(socials, /Select a conversation/);
  assert.match(socials, /min-\[900px\]:grid-cols-\[350px_minmax\(0,1fr\)\]/);

  const overlays = read('src/components/Overlays.tsx');
  assert.match(overlays, /max-w-6xl mx-auto/);
  assert.match(overlays, /max-w-2xl mx-auto/);

  for (const explorer of ['src/components/SpotsExplorer.tsx', 'src/components/EventsExplorer.tsx', 'src/components/CinemaExplorer.tsx']) {
    assert.match(read(explorer), /md:grid-cols-3 lg:grid-cols-4/);
  }
});
