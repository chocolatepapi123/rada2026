import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function runGtmLoader(hostname: string) {
  const code = read('public/gtm.js');
  const inserted: Array<{ tagName: string; src: string; async: boolean }> = [];
  const head = { appendChild: (el: any) => inserted.push(el) };
  const dummyScript = { parentNode: { insertBefore: (el: any) => inserted.push(el) } };
  const win: any = {
    location: { hostname },
  };
  const doc: any = {
    head,
    getElementsByTagName: (tag: string) => (tag === 'script' ? [dummyScript] : []),
    createElement: (tag: string) => ({ tagName: tag, src: '', async: false }),
  };
  const sandbox = { window: win, document: doc, Date };
  vm.runInNewContext(code, sandbox);
  // Execute a second time to verify idempotency (no duplicate GTM injection)
  vm.runInNewContext(code, sandbox);
  return { win, inserted };
}

test('GTM-MHW6BSM3 is installed once immediately after <head> and noscript immediately after <body>', () => {
  const html = read('index.html');

  assert.match(
    html,
    /<head>\s*<!-- Google Tag Manager -->\s*<script src="\/gtm\.js"><\/script>\s*<!-- End Google Tag Manager -->/,
    'GTM loader must appear immediately after opening <head>',
  );
  assert.match(
    html,
    /<body[^>]*>\s*<!-- Google Tag Manager \(noscript\) -->\s*<noscript><iframe src="https:\/\/www\.googletagmanager\.com\/ns\.html\?id=GTM-MHW6BSM3"[^>]*><\/iframe><\/noscript>\s*<!-- End Google Tag Manager \(noscript\) -->/,
    'GTM noscript fallback must appear immediately after opening <body>',
  );

  assert.equal((html.match(/\/gtm\.js/g) || []).length, 1);
  assert.equal((html.match(/GTM-MHW6BSM3/g) || []).length, 1);
});

test('no second independent GA4 gtag implementation exists in consumer codebase', () => {
  assert.ok(!read('index.html').includes('G-GFW4MBYKJS'), 'GA4 measurement ID must live inside GTM, not hardcoded in index.html');
  assert.ok(!read('public/gtm.js').includes('G-GFW4MBYKJS'), 'public/gtm.js must load GTM-MHW6BSM3 only');

  const walk = (dir: string, acc: string[] = []): string[] => {
    for (const entry of fs.readdirSync(path.join(root, dir))) {
      const rel = path.join(dir, entry);
      if (fs.statSync(path.join(root, rel)).isDirectory()) walk(rel, acc);
      else acc.push(rel);
    }
    return acc;
  };

  for (const file of walk('src')) {
    const content = read(file);
    assert.ok(!/G-GFW4MBYKJS/.test(content), `Unexpected direct GA4 ID in ${file}`);
    assert.ok(!/gtag\s*\(/.test(content), `Unexpected direct gtag() call in ${file}`);
    assert.ok(!/googletagmanager\.com/.test(content), `Unexpected secondary GTM loader in ${file}`);
  }
});

test('public/gtm.js loads GTM-MHW6BSM3 only on production domain radaa.app and blocks staging/preview hosts', () => {
  for (const nonProdHost of [
    'localhost',
    '127.0.0.1',
    'preview.rada2026.pages.dev',
    'staging.radaa.app',
    'test.radaa.app',
    'radaa-staging.vercel.app',
  ]) {
    const { win, inserted } = runGtmLoader(nonProdHost);
    assert.equal(inserted.length, 0, `GTM must not load on ${nonProdHost}`);
    assert.equal(win.dataLayer, undefined, `dataLayer must not be initialized on ${nonProdHost}`);
  }

  const prod = runGtmLoader('radaa.app');
  assert.equal(prod.inserted.length, 1, 'GTM script must be inserted exactly once on radaa.app');
  assert.equal(prod.inserted[0].src, 'https://www.googletagmanager.com/gtm.js?id=GTM-MHW6BSM3');
  assert.equal(prod.inserted[0].async, true);
  assert.equal(Array.isArray(prod.win.dataLayer), true);
  assert.equal(prod.win.dataLayer.length, 1);
  assert.equal(prod.win.dataLayer[0].event, 'gtm.js');
  assert.equal(typeof prod.win.dataLayer[0]['gtm.start'], 'number');
});

test('CSP and cache headers allow GTM + GA4 without unsafe-inline', () => {
  for (const file of ['public/_headers', 'vercel.json']) {
    const raw = read(file);
    assert.ok(raw.includes('https://www.googletagmanager.com'), `${file} must allow googletagmanager.com`);
    assert.ok(raw.includes('https://www.google-analytics.com'), `${file} must allow google-analytics.com`);
    assert.ok(raw.includes('https://*.google-analytics.com'), `${file} must allow *.google-analytics.com`);
    assert.ok(raw.includes('https://*.analytics.google.com'), `${file} must allow *.analytics.google.com`);
    assert.ok(raw.includes('frame-src \'self\' https://www.googletagmanager.com'), `${file} must allow GTM noscript frame`);
    assert.ok(/\bgtm\.js\b/.test(raw), `${file} must set no-cache on gtm.js`);
  }

  const viteCfg = read('vite.config.ts');
  assert.ok(viteCfg.includes('isProdGtmEnabled'), 'vite.config.ts must gate GTM for staging builds');
});
