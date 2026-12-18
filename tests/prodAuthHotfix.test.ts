import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTH_NOT_CONFIGURED_ERROR,
  runConfiguredAuthTask,
  startConfiguredGoogleAuth,
} from '../src/components/AuthModal.tsx';
import {
  DEMO_GUEST_ID,
  createDemoController,
} from '../src/lib/demoMode.ts';

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    snapshot: () => Object.fromEntries(map.entries()),
  };
}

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

test('production builds never activate demo mode regardless of missing Supabase config, ?demo=1, localStorage, guest status, or VITE_ENABLE_DEMO', () => {
  const storage = makeMemoryStorage({ rada_demo_mode: '1' });
  const prodMissingSupabase = createDemoController({
    isProd: true,
    supabaseConfigured: false,
    search: '?demo=1',
    storage,
    hasWindow: true,
  });

  prodMissingSupabase.setDemoGuest(true);
  prodMissingSupabase.setDemoAccountEmail('demo@radaa.app');

  assert.equal(prodMissingSupabase.demoAllowed, false);
  assert.equal(prodMissingSupabase.isDemoMode(), false);
  assert.equal(prodMissingSupabase.getDemoPersona(), null);
  assert.equal(prodMissingSupabase.demoAwareUserId(undefined), undefined);
  assert.equal(prodMissingSupabase.demoAwareUserId('user-123'), 'user-123');

  const prodSsrMissingSupabase = createDemoController({
    isProd: true,
    supabaseConfigured: false,
    hasWindow: false,
    storage: null,
  });
  prodSsrMissingSupabase.setDemoGuest(true);
  assert.equal(prodSsrMissingSupabase.isDemoMode(), false);
  assert.equal(prodSsrMissingSupabase.demoAwareUserId(undefined), undefined);

  const demoModeSrc = readFileSync(join(process.cwd(), 'src/lib/demoMode.ts'), 'utf8');
  assert.match(demoModeSrc, /IS_PROD = Boolean\(import\.meta\.env\.PROD\);/);
  assert.match(demoModeSrc, /const DEMO_ALLOWED = !IS_PROD;/);
  assert.doesNotMatch(demoModeSrc, /DEMO_ALLOWED\s*=.*VITE_ENABLE_DEMO/);
  assert.doesNotMatch(demoModeSrc, /DEMO_ALLOWED\s*=.*!isSupabaseConfigured/);
  assert.doesNotMatch(demoModeSrc, /VITE_ENABLE_DEMO\s*===/);
});

test('non-production development/staging demo mode still works when explicitly enabled or unconfigured', () => {
  // 1. Dev/staging with Supabase configured: off by default, enabled via ?demo=1 and persisted, disabled via ?demo=0
  const devStorage = makeMemoryStorage();
  const devDefault = createDemoController({
    isProd: false,
    supabaseConfigured: true,
    search: '',
    storage: devStorage,
    hasWindow: true,
  });
  devDefault.setDemoGuest(true);
  assert.equal(devDefault.demoAllowed, true);
  assert.equal(devDefault.isDemoMode(), false);
  assert.equal(devDefault.demoAwareUserId(undefined), undefined);

  const devParamOn = createDemoController({
    isProd: false,
    supabaseConfigured: true,
    search: '?demo=1',
    storage: devStorage,
    hasWindow: true,
  });
  assert.equal(devParamOn.isDemoMode(), true);
  assert.equal(devStorage.snapshot().rada_demo_mode, '1');
  assert.equal(devParamOn.demoAwareUserId(undefined), DEMO_GUEST_ID);

  const devParamOff = createDemoController({
    isProd: false,
    supabaseConfigured: true,
    search: '?demo=0',
    storage: devStorage,
    hasWindow: true,
  });
  assert.equal(devParamOff.isDemoMode(), false);
  assert.equal(devStorage.snapshot().rada_demo_mode, undefined);

  // 2. Dev/staging without Supabase configured: demo mode and setDemoGuest(true) remain available unless ?demo=0
  const unconfiguredStorage = makeMemoryStorage();
  const devUnconfigured = createDemoController({
    isProd: false,
    supabaseConfigured: false,
    search: '?demo=0',
    storage: unconfiguredStorage,
    hasWindow: true,
  });
  assert.equal(devUnconfigured.isDemoMode(), false);
  devUnconfigured.setDemoGuest(true);
  assert.equal(devUnconfigured.isDemoMode(), true);
  assert.equal(devUnconfigured.demoAwareUserId(undefined), DEMO_GUEST_ID);
  devUnconfigured.setDemoGuest(false);
  assert.equal(devUnconfigured.isDemoMode(), false);
});
