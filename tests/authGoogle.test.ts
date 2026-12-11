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
  isMissingConsentRpcError,
  checkCurrentLegalConsent,
  acceptCurrentLegalConsent,
  resolveSessionLegalConsent,
  type LegalConsentRpcClient,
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
    const saved = savePendingGoogleConsent('2026-12-11');
    assert.equal(saved.ageConfirmed, true);
    assert.equal(saved.termsAccepted, true);
    assert.equal(saved.legalVersion, '2026-12-11');

    const loaded = readPendingGoogleConsent(Date.parse(saved.acceptedAt) + 5_000);
    assert.deepEqual(loaded, saved);

    // Expired consent (>30m) is discarded rather than reused
    const expired = readPendingGoogleConsent(Date.parse(saved.acceptedAt) + 31 * 60 * 1000);
    assert.equal(expired, null);

    // Clear removes stored consent
    savePendingGoogleConsent('2026-12-11');
    clearPendingGoogleConsent();
    assert.equal(readPendingGoogleConsent(), null);

    assert.throws(() => savePendingGoogleConsent('   '), /Legal policy version/);
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

test('checkCurrentLegalConsent handles true, false, missing RPCs, unexpected payloads, and errors fail-closed', async () => {
  const accepted = await checkCurrentLegalConsent({
    rpc: async (fn) => {
      assert.equal(fn, 'has_current_consent');
      return { data: true, error: null };
    },
  });
  assert.equal(accepted.status, 'accepted');

  const required = await checkCurrentLegalConsent({
    rpc: async () => ({ data: false, error: null }),
  });
  assert.equal(required.status, 'required');

  const missingRpc = await checkCurrentLegalConsent({
    rpc: async () => ({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.has_current_consent in the schema cache' },
    }),
  });
  assert.equal(missingRpc.status, 'error');
  assert.equal(missingRpc.rpcMissing, true);
  assert.match(missingRpc.errorMessage || '', /unavailable/i);

  const undefinedPgFn = await checkCurrentLegalConsent({
    rpc: async () => ({
      data: null,
      error: { code: '42883', message: 'function public.has_current_consent() does not exist' },
    }),
  });
  assert.equal(undefinedPgFn.status, 'error');
  assert.equal(undefinedPgFn.rpcMissing, true);

  const nonBooleanPayload = await checkCurrentLegalConsent({
    rpc: async () => ({ data: null, error: null }),
  });
  assert.equal(nonBooleanPayload.status, 'error');

  const thrownError = await checkCurrentLegalConsent({
    rpc: async () => {
      throw new Error('Failed to fetch');
    },
  });
  assert.equal(thrownError.status, 'error');
  assert.match(thrownError.errorMessage || '', /connection/i);
});

test('acceptCurrentLegalConsent validates input, calls accept_legal_consent, and rechecks has_current_consent', async () => {
  await assert.rejects(
    () => acceptCurrentLegalConsent({ ageConfirmed: false, termsAccepted: true, legalVersion: '2026-12-11' }),
    /18 or older/
  );
  await assert.rejects(
    () => acceptCurrentLegalConsent({ ageConfirmed: true, termsAccepted: false, legalVersion: '2026-12-11' }),
    /Terms, Privacy Policy and Community Guidelines/
  );
  await assert.rejects(
    () => acceptCurrentLegalConsent({ ageConfirmed: true, termsAccepted: true, legalVersion: '' }),
    /Legal policy version/
  );

  // Success path: calls accept_legal_consent then rechecks has_current_consent
  const calls: Array<{ fn: string; params?: Record<string, unknown> }> = [];
  const okClient: LegalConsentRpcClient = {
    rpc: async (fn, params) => {
      calls.push({ fn, params });
      if (fn === 'accept_legal_consent') return { data: null, error: null };
      if (fn === 'has_current_consent') return { data: true, error: null };
      throw new Error(`Unexpected RPC: ${fn}`);
    },
  };
  const okResult = await acceptCurrentLegalConsent(
    { ageConfirmed: true, termsAccepted: true, legalVersion: '2026-12-11' },
    okClient
  );
  assert.equal(okResult.status, 'accepted');
  assert.deepEqual(calls, [
    {
      fn: 'accept_legal_consent',
      params: { terms_version: '2026-12-11', privacy_version: '2026-12-11', age_confirmed: true },
    },
    { fn: 'has_current_consent', params: undefined },
  ]);

  // Recheck failure must still fail closed
  await assert.rejects(
    () =>
      acceptCurrentLegalConsent(
        { ageConfirmed: true, termsAccepted: true, legalVersion: '2026-12-11' },
        {
          rpc: async (fn) => {
            if (fn === 'accept_legal_consent') return { data: null, error: null };
            return { data: false, error: null };
          },
        }
      ),
    /could not be confirmed/i
  );

  // Missing RPC error surfaces friendly unavailable message
  await assert.rejects(
    () =>
      acceptCurrentLegalConsent(
        { ageConfirmed: true, termsAccepted: true, legalVersion: '2026-12-11' },
        {
          rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }),
        }
      ),
    /verification service is updating/i
  );
});

test('resolveSessionLegalConsent uses RPC state rather than profile heuristics and safely handles pre-OAuth consent', async () => {
  assert.equal(isMissingConsentRpcError({ code: 'PGRST202' }), true);
  assert.equal(isMissingConsentRpcError({ code: '42883' }), true);
  assert.equal(isMissingConsentRpcError({ message: 'network timeout' }), false);

  // 1. Returning consented user: skips accept_legal_consent and clears any stale pending record
  let cleared = 0;
  let acceptCalled = 0;
  const returningRes = await resolveSessionLegalConsent(
    { currentLegalVersion: '2026-12-11', pendingConsent: null },
    {
      client: {
        rpc: async (fn) => {
          if (fn === 'accept_legal_consent') acceptCalled += 1;
          return { data: true, error: null };
        },
      },
      clearPendingConsent: () => { cleared += 1; },
    }
  );
  assert.equal(returningRes.status, 'accepted');
  assert.equal(acceptCalled, 0);
  assert.equal(cleared, 1);

  // 2. Unconsented user WITH valid pre-OAuth pending consent: submits accept_legal_consent + rechecks
  cleared = 0;
  let consentRecorded = false;
  const pendingRes = await resolveSessionLegalConsent(
    {
      currentLegalVersion: '2026-12-11',
      pendingConsent: {
        ageConfirmed: true,
        termsAccepted: true,
        legalVersion: '2026-12-11',
        acceptedAt: new Date().toISOString(),
      },
    },
    {
      client: {
        rpc: async (fn) => {
          if (fn === 'has_current_consent') return { data: consentRecorded, error: null };
          if (fn === 'accept_legal_consent') {
            consentRecorded = true;
            return { data: null, error: null };
          }
          return { data: null, error: null };
        },
      },
      clearPendingConsent: () => { cleared += 1; },
    }
  );
  assert.equal(pendingRes.status, 'accepted');
  assert.equal(cleared, 1);

  // 3. Unconsented user WITHOUT pending consent: fails closed to required
  const noPendingRes = await resolveSessionLegalConsent(
    { currentLegalVersion: '2026-12-11', pendingConsent: null },
    {
      client: { rpc: async () => ({ data: false, error: null }) },
      clearPendingConsent: () => {},
    }
  );
  assert.equal(noPendingRes.status, 'required');

  // 4. Error from has_current_consent fails closed without attempting accept_legal_consent
  let rpcAttempts = 0;
  const errRes = await resolveSessionLegalConsent(
    {
      currentLegalVersion: '2026-12-11',
      pendingConsent: {
        ageConfirmed: true,
        termsAccepted: true,
        legalVersion: '2026-12-11',
        acceptedAt: new Date().toISOString(),
      },
    },
    {
      client: {
        rpc: async (fn) => {
          rpcAttempts += 1;
          assert.equal(fn, 'has_current_consent');
          return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
        },
      },
      clearPendingConsent: () => {},
    }
  );
  assert.equal(errRes.status, 'error');
  assert.equal(rpcAttempts, 1);

  // Keep basic metadata helper coverage intact
  assert.equal(isGoogleAuthUser({ app_metadata: { provider: 'google' } }), true);
  assert.equal(hasUserLegalConsent({ user_metadata: { age_confirmed_18: true, terms_accepted_at: '2026-12-11T00:00:00Z' } }), true);
});

test('AuthModal and App enforce RPC-backed fail-closed consent gate across bootstrap, callback, refresh, and deep links while preserving email & profile flows', () => {
  const authModal = readFileSync(join(process.cwd(), 'src/components/AuthModal.tsx'), 'utf8');
  const supabaseLib = readFileSync(join(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
  const appSrc = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');

  // AuthModal gates pre-OAuth Google signup and supports retry/sign-out on deferred consent gate
  assert.match(authModal, /Continue with Google/);
  assert.match(authModal, /handleGoogleSignIn/);
  assert.match(authModal, /disabled=\{loading \|\| googleLoading \|\| \(isSignUp && !signupConsentReady\)\}/);
  assert.match(authModal, /if \(isSignUp\) \{\s*savePendingGoogleConsent\(LEGAL_VERSION\);\s*\} else \{\s*clearPendingGoogleConsent\(\);\s*\}/);
  assert.match(authModal, /needsGoogleConsent/);
  assert.match(authModal, /Retry Verification/);
  assert.match(authModal, /Cancel &amp; Sign Out/);
  assert.match(authModal, /signUpWithEmail/);
  assert.match(authModal, /signInWithPassword/);
  assert.match(authModal, /sendEmailLoginCode/);

  // Supabase helpers use RPCs and no longer rely on isNewGoogleRegistration / updateUser legal metadata
  assert.match(supabaseLib, /rpc\('has_current_consent'\)/);
  assert.match(supabaseLib, /rpc\('accept_legal_consent'/);
  assert.match(supabaseLib, /signInWithOAuth\(\s*\{\s*provider:\s*'google'/);
  assert.match(supabaseLib, /detectSessionInUrl:\s*true/);
  assert.doesNotMatch(supabaseLib, /isNewGoogleRegistration/);
  assert.doesNotMatch(supabaseLib, /recordUserLegalConsent/);

  // App.tsx removes profile-presence heuristic, gates normal UI, verifies on bootstrap/refresh/deep-link, and preserves profile/data sync
  assert.doesNotMatch(appSrc, /isNewGoogleRegistration/);
  assert.doesNotMatch(appSrc, /recordUserLegalConsent/);
  assert.match(appSrc, /isConsentChecking/);
  assert.match(appSrc, /isConsentBlocked/);
  assert.match(appSrc, /verifySessionConsent/);
  assert.match(appSrc, /TOKEN_REFRESHED/);
  assert.match(appSrc, /popstate.*recheckOnDeepLink|recheckOnDeepLink/);
  assert.match(appSrc, /acceptCurrentLegalConsent/);
  assert.match(appSrc, /onGoogleConsentCancel[\s\S]*handleSignOut/);
  assert.match(appSrc, /ensureProfileForAuthUser/);
  assert.match(appSrc, /fetchUserData/);
  assert.match(appSrc, /saveUserData/);
});
