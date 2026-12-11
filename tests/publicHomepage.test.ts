import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('logged-out startup in App.tsx opens the Events-first app directly as guest without forcing AuthModal', () => {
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

  // PWA install prompt remains available to new visitors including guests.
  assert.match(appSrc, /if \(showSplash \|\| authLoading \|\| isPwaInstalled \|\| suspensionReason\) return;\s*\n\s*if \(hasDismissedInstallThisSession\(\)\) return;/);
});

test('HomeTab preserves the original Events-first home experience without a separate landing page', () => {
  const homeSrc = readFileSync('src/components/HomeTab.tsx', 'utf8');

  assert.equal(homeSrc.includes('public-landing-hero'), false);
  assert.equal(homeSrc.includes('Upcoming Events'), true);

  const headerSrc = readFileSync('src/components/Header.tsx', 'utf8');
  const navSrc = readFileSync('src/components/Navigation.tsx', 'utf8');
  assert.equal(headerSrc.includes('Log In / Sign Up'), true);
  assert.equal(navSrc.includes('Log In / Sign Up'), true);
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
