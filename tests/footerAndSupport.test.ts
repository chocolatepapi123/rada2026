import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { isSupportOrInfoOverlay } from '../src/components/SupportAndInfoModal.tsx';

test('Header places Help & Support as the very last item in the 3-dot menu while preserving existing items', () => {
  const src = readFileSync('src/components/Header.tsx', 'utf8');

  assert.equal(src.includes('LifeBuoy'), true);
  assert.equal(src.includes("handleMenuClick('helpSupportOverlay')"), true);
  assert.equal(src.includes('Help &amp; Support'), true);

  const helpIdx = src.lastIndexOf("handleMenuClick('helpSupportOverlay')");
  const accountIdx = src.lastIndexOf('Account &amp; security');
  const loginIdx = src.lastIndexOf('Log In / Sign Up');
  const sosIdx = src.lastIndexOf('Emergency &amp; SOS Hub');

  assert.equal(helpIdx > accountIdx, true, 'Help & Support should appear after Account & security');
  assert.equal(helpIdx > loginIdx, true, 'Help & Support should appear after Log In / Sign Up');
  assert.equal(helpIdx > sosIdx, true, 'Help & Support should appear after Emergency & SOS Hub');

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

test('Footer is removed from Home/main layout and SiteFooter file is removed', () => {
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  const overlaysSrc = readFileSync('src/components/Overlays.tsx', 'utf8');

  assert.equal(existsSync('src/components/SiteFooter.tsx'), false);
  assert.equal(/<SiteFooter\b/.test(appSrc), false);
  assert.equal(overlaysSrc.includes('<SupportAndInfoModal'), true);
});

test('SupportAndInfoModal hosts About, Contacts (support & admin), Privacy/Legal links, image removal notice, and compact Need a hand header without city mentions', () => {
  const src = readFileSync('src/components/SupportAndInfoModal.tsx', 'utf8');

  // Compact Need a hand header (no big hero text-2xl)
  assert.equal(src.includes('Need a hand?'), true);
  assert.equal(src.includes("Having trouble with something on Radaa? We&apos;re here to help."), true);
  assert.equal(src.includes('text-2xl font-black tracking-tight">Need a hand?'), false);

  // Required brand, contacts, image removal, legal, copyright
  for (const label of [
    'BRAND_LOGO_TRANSPARENT',
    'Leo rada ni gani?',
    'Discover places, events and experiences. Find your next move.',
    'About Radaa',
    'support@radaa.app',
    'admin@radaa.app',
    'mailto:support@radaa.app?subject=Radaa%20Support%20Request',
    'mailto:admin@radaa.app?subject=Radaa%20Collabs%2C%20Events%20%26%20Business',
    'Privacy Policy',
    'Terms of Service',
    'Community Guidelines',
    'Content &amp; Image Removal',
    'Copyright &amp; Intellectual Property Notice',
    '© 2026 Radaa. All rights reserved.',
  ]) {
    assert.equal(src.includes(label), true, `Expected SupportAndInfoModal to include "${label}"`);
  }

  // City-agnostic & no fake support claims
  assert.equal(/nairobi/i.test(src), false, 'Should not mention Nairobi');
  assert.equal(/\bcity\b/i.test(src), false, 'Should not mention city');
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
    'legalCopyrightOverlay',
  ]) {
    assert.equal(isSupportOrInfoOverlay(id), true, `Expected ${id} to be supported`);
  }
  assert.equal(isSupportOrInfoOverlay('settingsOverlay'), false);
  assert.equal(isSupportOrInfoOverlay(null), false);
});

test('legal.json is city-agnostic and covers image removal, admin collabs/business contact, liability protections, and Copyright & IP Notice', () => {
  const legalSrc = readFileSync('src/data/legal.json', 'utf8');
  const parsed = JSON.parse(legalSrc);

  assert.equal(parsed.support_email, 'support@radaa.app');
  assert.equal(parsed.admin_email, 'admin@radaa.app');
  assert.equal(/nairobi/i.test(legalSrc), false, 'legal.json should not mention Nairobi');
  assert.equal(/\bcity\b/i.test(legalSrc), false, 'legal.json should not mention city');
  assert.equal(legalSrc.includes('support@radaa.app'), true);
  assert.equal(legalSrc.includes('admin@radaa.app'), true);
  assert.equal(
    parsed.docs.privacy.sections.some((s: any) => /image|removal|takedown/i.test(s.h)),
    true,
    'Privacy Policy should include an image/content removal section'
  );
  assert.equal(
    parsed.docs.privacy.sections.some((s: any) => /liability/i.test(s.h)),
    true,
    'Privacy Policy should include a limitation of liability section'
  );

  const cp = parsed.docs.copyright;
  assert.equal(cp.title, 'Copyright & Intellectual Property Notice');
  const cpText = [
    ...(cp.intro || []),
    ...(cp.sections || []).flatMap((s: any) => s.p || []),
  ].join('\n');
  for (const line of [
    '© 2026 Radaa. All rights reserved.',
    'The Radaa name, brand identity, original software, source code, designs, graphics, written content and other original materials are protected by applicable intellectual property laws.',
    'No part of these materials may be copied, reproduced, republished, distributed, modified or commercially exploited without prior written permission from the relevant rights holder, except where permitted by law.',
    'The Radaa platform, its content and materials may not be represented as the work or product of another person or organisation.',
    'This notice does not claim exclusive ownership of general ideas, concepts, methods or functionality that are not protected by applicable intellectual property law.',
  ]) {
    assert.equal(cpText.includes(line), true, `Missing required copyright statement: ${line}`);
  }
  assert.equal(/\bregistered\b|\bregistration\b/i.test(cpText), false, 'Should not claim registration occurred');

  const menuAccountSrc = readFileSync('src/components/MenuAccountSection.tsx', 'utf8');
  const legalModalSrc = readFileSync('src/components/LegalModal.tsx', 'utf8');
  assert.equal(menuAccountSrc.includes("'copyright'"), true);
  assert.equal(legalModalSrc.includes("'copyright'"), true);
});
