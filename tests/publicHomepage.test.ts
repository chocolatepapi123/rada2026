import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('logged-out startup in App.tsx opens the public homepage instead of forcing AuthModal', () => {
  const appSrc = readFileSync('src/App.tsx', 'utf8');

  const getSessionStart = appSrc.indexOf('supabase.auth.getSession().then(');
  const onAuthChangeStart = appSrc.indexOf('supabase.auth.onAuthStateChange(');
  const authEffectEnd = appSrc.indexOf('}, [verifySessionConsent]);');
  assert.ok(getSessionStart > 0 && onAuthChangeStart > getSessionStart && authEffectEnd > onAuthChangeStart);

  const getSessionBlock = appSrc.slice(getSessionStart, onAuthChangeStart);
  assert.equal(getSessionBlock.includes('setIsAuthModalOpen(true)'), false, 'getSession logged-out/catch branches must not auto-open AuthModal');
  assert.equal(getSessionBlock.includes('setIsGuestMode(true)'), true, 'getSession logged-out/catch branches should enter guest mode');

  const noSupabaseElseStart = appSrc.indexOf('} else {', onAuthChangeStart);
  const noSupabaseBlock = appSrc.slice(noSupabaseElseStart, authEffectEnd);
  assert.equal(noSupabaseBlock.includes('setIsAuthModalOpen(true)'), false, 'missing Supabase config fallback must not auto-open AuthModal');
  assert.equal(noSupabaseBlock.includes('setIsGuestMode(true)'), true);

  // Explicit OAuth URL errors and requireAuth must still open AuthModal when triggered.
  assert.match(appSrc, /if \(oauthUrlError\)\s*\{\s*setAuthModalError\(oauthUrlError\);\s*setIsAuthModalOpen\(true\);/);
  assert.match(appSrc, /const requireAuth =[\s\S]*setIsAuthModalOpen\(true\);/);

  // HomeTab receives guest flag and onOpenAuth callback.
  assert.match(appSrc, /<HomeTab[\s\S]*isGuest=\{!session\?\.user\?\.id \|\| isGuestMode\}/);
  assert.match(appSrc, /<HomeTab[\s\S]*onOpenAuth=\{/);

  // PWA install auto-prompt does not cover the public landing page for logged-out visitors.
  assert.match(appSrc, /!session\?\.user\?\.id \|\| isGuestMode \|\| isConsentBlocked \|\| isAuthModalOpen\) return;\s*\n\s*if \(hasDismissedInstallThisSession\(\)\) return;/);
});

test('HomeTab renders public landing banner for logged-out visitors with branding, description, Sign Up / Sign In CTA, and legal links', () => {
  const homeSrc = readFileSync('src/components/HomeTab.tsx', 'utf8');

  assert.equal(homeSrc.includes('isGuest?: boolean;'), true);
  assert.equal(homeSrc.includes('onOpenAuth?: () => void;'), true);
  assert.equal(homeSrc.includes('data-testid="public-landing-hero"'), true);
  assert.equal(homeSrc.includes('BRAND_LOGO_TRANSPARENT'), true);
  assert.match(homeSrc, /places, events, movies, outings and social plans/i);
  assert.equal(homeSrc.includes('Sign Up / Sign In'), true);
  assert.equal(homeSrc.includes('href="/privacy"'), true);
  assert.equal(homeSrc.includes('href="/terms"'), true);
  assert.equal(homeSrc.includes('Privacy Policy'), true);
  assert.equal(homeSrc.includes('Terms of Use'), true);
});

test('legal pages exist publicly and _redirects has no conflicting /privacy or /terms rewrites', () => {
  assert.equal(existsSync('public/privacy.html'), true);
  assert.equal(existsSync('public/terms.html'), true);

  const redirects = readFileSync('public/_redirects', 'utf8');
  assert.equal(/^\s*\/privacy\b/m.test(redirects), false);
  assert.equal(/^\s*\/terms\b/m.test(redirects), false);
  assert.equal(redirects.includes('/guidelines'), true);
  assert.equal(redirects.includes('/safety'), true);
  assert.equal(redirects.includes('/merchant-terms'), true);
  assert.equal(redirects.includes('/copyright'), true);
});
