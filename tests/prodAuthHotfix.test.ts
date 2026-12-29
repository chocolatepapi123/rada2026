import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  AUTH_NOT_CONFIGURED_ERROR,
  runConfiguredAuthTask,
  startConfiguredGoogleAuth,
} from '../src/components/AuthModal.tsx';

test('missing Supabase configuration never simulates a successful email or Google login', async () => {
  let taskCalled = false;
  let onSuccessCalled = false;
  const loadingStates: boolean[] = [];
  let errorMsg = '';

  const emailOk = await runConfiguredAuthTask({
    configured: false,
    task: async () => {
      taskCalled = true;
      onSuccessCalled = true;
    },
    setLoading: (v) => loadingStates.push(v),
    setErrorMsg: (m) => {
      errorMsg = m;
    },
    formatError: (err) => String(err),
  });

  assert.equal(emailOk, false);
  assert.equal(taskCalled, false);
  assert.equal(onSuccessCalled, false);
  assert.deepEqual(loadingStates, [true, false]);
  assert.equal(errorMsg, AUTH_NOT_CONFIGURED_ERROR);

  let oauthCalled = false;
  let clearConsentCalls = 0;
  const googleLoadingStates: boolean[] = [];
  let googleError = '';

  const googleOk = await startConfiguredGoogleAuth({
    configured: false,
    startOAuth: async () => {
      oauthCalled = true;
      onSuccessCalled = true;
    },
    clearConsent: () => {
      clearConsentCalls += 1;
    },
    setGoogleLoading: (v) => googleLoadingStates.push(v),
    setErrorMsg: (m) => {
      googleError = m;
    },
    formatError: (err) => String(err),
  });

  assert.equal(googleOk, false);
  assert.equal(oauthCalled, false);
  assert.equal(onSuccessCalled, false);
  assert.equal(clearConsentCalls, 0);
  assert.deepEqual(googleLoadingStates, [true, false]);
  assert.equal(googleError, AUTH_NOT_CONFIGURED_ERROR);
});

test('configured Supabase auth flows still execute tasks and surface real errors without fake success', async () => {
  let onSuccessCalled = false;
  const loadingStates: boolean[] = [];
  let errorMsg = '';

  const ok = await runConfiguredAuthTask({
    configured: true,
    task: async () => {
      onSuccessCalled = true;
    },
    setLoading: (v) => loadingStates.push(v),
    setErrorMsg: (m) => {
      errorMsg = m;
    },
    formatError: (err) => String(err),
  });

  assert.equal(ok, true);
  assert.equal(onSuccessCalled, true);
  assert.equal(errorMsg, '');
  assert.deepEqual(loadingStates, [true, false]);

  let clearConsentCalls = 0;
  const googleLoadingStates: boolean[] = [];
  let googleError = '';

  const googleFailed = await startConfiguredGoogleAuth({
    configured: true,
    startOAuth: async () => {
      throw new Error('oauth_failed');
    },
    clearConsent: () => {
      clearConsentCalls += 1;
    },
    setGoogleLoading: (v) => googleLoadingStates.push(v),
    setErrorMsg: (m) => {
      googleError = m;
    },
    formatError: (err) => (err as Error).message,
  });

  assert.equal(googleFailed, false);
  assert.equal(clearConsentCalls, 1);
  assert.equal(googleError, 'oauth_failed');
  assert.deepEqual(googleLoadingStates, [true, false]);
});

test('AuthModal.tsx contains no unconfigured fake-success timeout or mock onSuccess fallback', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/AuthModal.tsx'), 'utf8');
  assert.equal(src.includes('Offline/local mock mode'), false);
  assert.doesNotMatch(src, /setTimeout\s*\([\s\S]{0,120}onSuccess\(\)/);
  assert.match(src, /runConfiguredAuthTask/);
  assert.match(src, /startConfiguredGoogleAuth/);
  assert.match(src, /configured:\s*isSupabaseConfigured/);
});

test('demoMode.ts stays removed on development (superseded main demo-guard patch)', () => {
  assert.equal(existsSync(join(process.cwd(), 'src/lib/demoMode.ts')), false);
});
