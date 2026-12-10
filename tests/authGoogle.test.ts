import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractAuthUserProfileDefaults, slugifyUsernameSeed } from '../src/lib/cloudSync.ts';
import {
  friendlyAuthError,
  savePendingGoogleConsent,
  readPendingGoogleConsent,
  clearPendingGoogleConsent,
  hasUserLegalConsent,
  isGoogleAuthUser,
  isNewGoogleRegistration,
  recordUserLegalConsent,
} from '../src/lib/supabase.ts';

test('extractAuthUserProfileDefaults reads Google full_name/name and avatar_url/picture', () => {
  const fromGoogle = extractAuthUserProfileDefaults({
    id: 'user-1',
    email: 'ada@example.com',
    user_metadata: {
      full_name: 'Ada Lovelace',
      picture: 'https://lh3.googleusercontent.com/a/ada-photo',
    },
  });
  assert.equal(fromGoogle.displayName, 'Ada Lovelace');
  assert.equal(fromGoogle.avatarUrl, 'https://lh3.googleusercontent.com/a/ada-photo');
  assert.equal(fromGoogle.usernameSeed, 'ada_lovelace');

  const fromNameOnly = extractAuthUserProfileDefaults({
    id: 'user-2',
    user_metadata: {
      name: 'Grace Hopper',
      avatar_url: 'https://lh3.googleusercontent.com/a/grace',
    },
  });
  assert.equal(fromNameOnly.displayName, 'Grace Hopper');
  assert.equal(fromNameOnly.avatarUrl, 'https://lh3.googleusercontent.com/a/grace');
  assert.equal(fromNameOnly.usernameSeed, 'grace_hopper');
});

test('slugifyUsernameSeed produces valid lowercase handle seeds within length limit', () => {
  assert.equal(slugifyUsernameSeed('  Amara O’Connor!! '), 'amara_o_connor');
  assert.ok(slugifyUsernameSeed('Very Long Google Display Name Exceeding Limit').length <= 20);
});

test('friendlyAuthError maps Google OAuth cancellation and provider errors cleanly', () => {
  assert.match(friendlyAuthError(new Error('access_denied')), /canceled/i);
  assert.match(friendlyAuthError(new Error('Unsupported provider: provider is not enabled')), /unavailable/i);
  assert.match(friendlyAuthError(new Error('bad_oauth_state')), /Google sign-in/i);
});

test('pending Google consent persists explicit version/timestamp across redirect and rejects expired or malformed records', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  };

  try {
    const saved = savePendingGoogleConsent('2026-12-09');
    assert.equal(saved.ageConfirmed, true);
    assert.equal(saved.termsAccepted, true);
    assert.equal(saved.legalVersion, '2026-12-09');

    const loaded = readPendingGoogleConsent(Date.parse(saved.acceptedAt) + 5_000);
    assert.deepEqual(loaded, saved);

    // Expired consent (>30m) is discarded rather than reused
    const expired = readPendingGoogleConsent(Date.parse(saved.acceptedAt) + 31 * 60 * 1000);
    assert.equal(expired, null);

    // Clear removes stored consent
    savePendingGoogleConsent('2026-12-09');
    clearPendingGoogleConsent();
    assert.equal(readPendingGoogleConsent(), null);

    assert.throws(() => savePendingGoogleConsent('   '), /Legal policy version/);
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

test('isNewGoogleRegistration detects new unconsented Google accounts without flagging existing or legacy users', () => {
  const now = Date.parse('2026-12-09T12:00:00.000Z');
  const brandNewGoogle = {
    created_at: '2026-12-09T11:59:45.000Z',
    last_sign_in_at: '2026-12-09T11:59:46.000Z',
    app_metadata: { provider: 'google' },
    user_metadata: { full_name: 'New User' },
  };
  assert.equal(isGoogleAuthUser(brandNewGoogle), true);
  assert.equal(hasUserLegalConsent(brandNewGoogle), false);
  assert.equal(
    isNewGoogleRegistration(brandNewGoogle, { hasRemoteProfile: false, profileCreated: false, nowMs: now }),
    true
  );

  // Existing Google user who already stored consent
  const consentedGoogle = {
    ...brandNewGoogle,
    user_metadata: {
      age_confirmed_18: true,
      terms_accepted_at: '2026-12-09T11:59:40.000Z',
      legal_version: '2026-12-09',
    },
  };
  assert.equal(hasUserLegalConsent(consentedGoogle), true);
  assert.equal(
    isNewGoogleRegistration(consentedGoogle, { hasRemoteProfile: false, profileCreated: true, nowMs: now }),
    false
  );

  // Existing/legacy Google user returning days later (must NOT be forced to accept signup terms again)
  const returningLegacyGoogle = {
    created_at: '2026-11-20T10:00:00.000Z',
    last_sign_in_at: '2026-12-09T11:59:50.000Z',
    app_metadata: { provider: 'google' },
    user_metadata: { full_name: 'Returning User' },
  };
  assert.equal(
    isNewGoogleRegistration(returningLegacyGoogle, { hasRemoteProfile: false, profileCreated: false, nowMs: now }),
    false
  );
  assert.equal(
    isNewGoogleRegistration(brandNewGoogle, { hasRemoteProfile: true, profileCreated: false, nowMs: now }),
    false
  );

  // Non-Google user is never classified as a new Google registration
  const emailUser = {
    ...brandNewGoogle,
    app_metadata: { provider: 'email' },
    identities: [{ provider: 'email' }],
  };
  assert.equal(
    isNewGoogleRegistration(emailUser, { hasRemoteProfile: false, profileCreated: true, nowMs: now }),
    false
  );
});

test('recordUserLegalConsent refuses to fabricate consent when age or terms are missing', async () => {
  await assert.rejects(
    () => recordUserLegalConsent({ ageConfirmed: false, termsAccepted: true, legalVersion: '2026-12-09' }),
    /18 or older/
  );
  await assert.rejects(
    () => recordUserLegalConsent({ ageConfirmed: true, termsAccepted: false, legalVersion: '2026-12-09' }),
    /Terms, Privacy Policy and Community Guidelines/
  );
  await assert.rejects(
    () => recordUserLegalConsent({ ageConfirmed: true, termsAccepted: true, legalVersion: '' }),
    /Legal policy version/
  );
});

test('AuthModal gates Google Sign-In on explicit 18+ and legal consent during signup while preserving login and email flows', () => {
  const authModal = readFileSync(join(process.cwd(), 'src/components/AuthModal.tsx'), 'utf8');
  const supabaseLib = readFileSync(join(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
  assert.match(authModal, /Continue with Google/);
  assert.match(authModal, /handleGoogleSignIn/);
  assert.match(authModal, /disabled=\{loading \|\| googleLoading \|\| \(isSignUp && !signupConsentReady\)\}/);
  assert.match(authModal, /if \(isSignUp\) \{\s*savePendingGoogleConsent\(LEGAL_VERSION\);\s*\} else \{\s*clearPendingGoogleConsent\(\);\s*\}/);
  assert.match(authModal, /needsGoogleConsent/);
  assert.match(authModal, /signUpWithEmail/);
  assert.match(authModal, /signInWithPassword/);
  assert.match(authModal, /sendEmailLoginCode/);
  assert.match(supabaseLib, /signInWithOAuth\(\s*\{\s*provider:\s*'google'/);
  assert.match(supabaseLib, /detectSessionInUrl:\s*true/);
});
