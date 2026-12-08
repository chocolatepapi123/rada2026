import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isSupportOrInfoOverlay } from '../src/components/SupportAndInfoModal.tsx';

test('SiteFooter contains required brand copy, sections, links, and avoids fabricated claims', () => {
  const src = readFileSync('src/components/SiteFooter.tsx', 'utf8');

  assert.equal(src.includes('BRAND_LOGO_TRANSPARENT'), true);
  assert.equal(src.includes('Leo rada ni gani?'), true);
  assert.equal(src.includes('Discover places, events and experiences. Find your next move.'), true);
  assert.equal(src.includes('© 2026 Radaa. All rights reserved.'), true);

  // Required section headers & links
  for (const label of [
    'EXPLORE',
    'Discover Spots',
    'Events',
    'Movies',
    'Outings',
    'Your Next Move',
    'GET INVOLVED',
    'Suggest a Spot',
    'Upload an Event',
    'Share a Hangout',
    'Create an Account',
    'RADAA',
    'About Radaa',
    'Help & Support',
    'Contact',
    'LEGAL',
    'Privacy Policy',
    'Terms of Service',
    'Community Guidelines',
    'Content Reporting',
    'NEED HELP?',
    'support@radaa.app',
    'mailto:support@radaa.app?subject=Radaa%20Support%20Request',
  ]) {
    assert.equal(src.includes(label), true, `Expected SiteFooter to include "${label}"`);
  }

  // Must not invent phone numbers or 24/7 promises
  assert.equal(/24\/7/i.test(src), false);
  assert.equal(/\+254/.test(src), false);
});

test('Header 3-dot menu includes Help & Support while keeping existing menu options', () => {
  const src = readFileSync('src/components/Header.tsx', 'utf8');

  assert.equal(src.includes('LifeBuoy'), true);
  assert.equal(src.includes("handleMenuClick('helpSupportOverlay')"), true);
  assert.equal(src.includes('Help &amp; Support'), true);

  // Existing menu options preserved
  for (const existing of [
    'Suggest a Spot',
    'Add an Event',
    'App settings',
    'Emergency &amp; SOS Hub',
    'Account &amp; security',
    'Log In / Sign Up',
    'Admin Control Hub',
  ]) {
    assert.equal(src.includes(existing), true, `Expected Header menu to preserve "${existing}"`);
  }
});

test('SupportAndInfoModal provides required Help & Support copy, legal views, and no fake support claims', () => {
  const src = readFileSync('src/components/SupportAndInfoModal.tsx', 'utf8');

  assert.equal(src.includes('Need a hand?'), true);
  assert.equal(src.includes("Having trouble with something on Radaa? We&apos;re here to help."), true);
  assert.equal(src.includes('SUPPORT_MAILTO'), true);
  assert.equal(src.includes('SUPPORT_EMAIL'), true);
  assert.equal(src.includes("from '../data/legal.json'"), true);
  assert.equal(src.includes('Draft Pending Owner Review'), true);

  // No fake live chat / chatbot / ticketing / 24-7 claims
  assert.equal(/live chat/i.test(src), false);
  assert.equal(/chatbot/i.test(src), false);
  assert.equal(/24\/7/i.test(src), false);

  for (const id of [
    'helpSupportOverlay',
    'aboutOverlay',
    'contactOverlay',
    'legalPrivacyOverlay',
    'legalTermsOverlay',
    'legalGuidelinesOverlay',
    'legalReportingOverlay',
  ]) {
    assert.equal(isSupportOrInfoOverlay(id), true, `Expected ${id} to be supported`);
  }
  assert.equal(isSupportOrInfoOverlay('settingsOverlay'), false);
  assert.equal(isSupportOrInfoOverlay(null), false);
});

test('App mounts SiteFooter once inside main and connects Your Next Move + guest auth guards', () => {
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  const homeSrc = readFileSync('src/components/HomeTab.tsx', 'utf8');
  const overlaysSrc = readFileSync('src/components/Overlays.tsx', 'utf8');

  const footerMountCount = (appSrc.match(/<SiteFooter\b/g) || []).length;
  assert.equal(footerMountCount, 1, 'SiteFooter should be mounted exactly once in App.tsx');

  assert.equal(appSrc.includes("requireAuth('suggest a spot'"), true);
  assert.equal(appSrc.includes("requireAuth('upload an event'"), true);
  assert.equal(appSrc.includes("requireAuth('share a hangout'"), true);
  assert.equal(homeSrc.includes('id="your-next-move"'), true);
  assert.equal(homeSrc.includes('rada:focus-your-next-move'), true);
  assert.equal(overlaysSrc.includes('<SupportAndInfoModal'), true);
});
