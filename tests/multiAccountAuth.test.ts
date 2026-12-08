import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill minimal localStorage in Node before testing browser session storage helpers.
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => { store.clear(); },
};

import {
  activateNextSavedAccount,
  classifySwitchSessionError,
  forgetAccount,
  hydrateSavedAccountUsernames,
  isAccountTransitionInFlight,
  listAccounts,
  normalizePublicUsername,
  rememberSession,
  resetAccountTransitionForTests,
  runAccountTransition,
  switchToAccount,
  syncSavedAccountFromProfile,
  updateAccountLook,
} from '../src/lib/accounts.ts';

function resetStorage() {
  store.clear();
  resetAccountTransitionForTests();
}

function makeSession(id: string, email: string, tokenSuffix = '1') {
  return {
    access_token: `access-${id}-${tokenSuffix}`,
    refresh_token: `refresh-${id}-${tokenSuffix}`,
    user: { id, email },
  };
}

test('normalizePublicUsername rejects legacy placeholders, blanks, and preserves real public usernames', () => {
  assert.equal(normalizePublicUsername('  @alice_ke  '), 'alice_ke');
  assert.equal(normalizePublicUsername('bob254'), 'bob254');
  assert.equal(normalizePublicUsername(''), undefined);
  assert.equal(normalizePublicUsername('   '), undefined);
  assert.equal(normalizePublicUsername('Wayne'), undefined);
  assert.equal(normalizePublicUsername('Guest Explorer'), undefined);
  assert.equal(normalizePublicUsername(null), undefined);
});

test('rememberSession and updateAccountLook store public username cleanly without display-name or email fallback', () => {
  resetStorage();

  rememberSession(makeSession('u1', 'alice.private@example.com'), {
    name: 'Alice Secret Name',
  });
  let saved = listAccounts();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].username, undefined);
  assert.equal(saved[0].name, 'Alice Secret Name');

  updateAccountLook('u1', { username: '@alice_public', avatar: 'https://cdn.example/a.jpg' });
  saved = listAccounts();
  assert.equal(saved[0].username, 'alice_public');
  assert.equal(saved[0].avatar, 'https://cdn.example/a.jpg');

  // Token refresh without username preserves existing public username.
  rememberSession(makeSession('u1', 'alice.private@example.com', '2'));
  saved = listAccounts();
  assert.equal(saved[0].username, 'alice_public');
  assert.equal(saved[0].refresh_token, 'refresh-u1-2');
});

test('hydrateSavedAccountUsernames & syncSavedAccountFromProfile retrieve missing usernames from profiles', async () => {
  resetStorage();
  rememberSession(makeSession('u1', 'u1@example.com'));
  rememberSession(makeSession('u2', 'u2@example.com'), { username: 'already_set' });

  const mockProfiles = [
    { id: 'u1', username: 'u1_from_db', avatar_url: 'https://cdn.example/u1.png' },
  ];

  const fakeClient = {
    from: (table: string) => {
      assert.equal(table, 'profiles');
      return {
        select: () => ({
          in: async (_col: string, ids: string[]) => {
            assert.deepEqual(ids, ['u1']);
            return { data: mockProfiles, error: null };
          },
          eq: (_col: string, uid: string) => ({
            maybeSingle: async () => ({
              data: uid === 'u2' ? { id: 'u2', username: 'u2_renamed', avatar_url: null } : null,
              error: null,
            }),
          }),
        }),
      };
    },
  };

  const hydrated = await hydrateSavedAccountUsernames({ supabaseClient: fakeClient, isConfigured: true });
  const acc1 = hydrated.find((a) => a.id === 'u1');
  assert.equal(acc1?.username, 'u1_from_db');
  assert.equal(acc1?.avatar, 'https://cdn.example/u1.png');

  const synced = await syncSavedAccountFromProfile('u2', { supabaseClient: fakeClient, isConfigured: true });
  assert.equal(synced?.username, 'u2_renamed');
});

test('classifySwitchSessionError distinguishes confirmed invalid sessions from offline/timeout/network failures', () => {
  assert.equal(classifySwitchSessionError({ code: 'invalid_refresh_token', status: 400 }, false), 'invalid_session');
  assert.equal(classifySwitchSessionError({ message: 'Invalid Refresh Token: Refresh Token Not Found', status: 400 }, false), 'invalid_session');
  assert.equal(classifySwitchSessionError({ status: 401, message: 'JWT expired' }, false), 'invalid_session');
  assert.equal(classifySwitchSessionError(null, false), 'invalid_session');

  assert.equal(classifySwitchSessionError({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }, false), 'network_error');
  assert.equal(classifySwitchSessionError({ name: 'TimeoutError', message: 'Account switch request timed out' }, false), 'network_error');
  assert.equal(classifySwitchSessionError({ name: 'TypeError', message: 'network request failed' }, false), 'network_error');
  assert.equal(classifySwitchSessionError({ status: 503, message: 'Service Unavailable' }, false), 'network_error');
  assert.equal(classifySwitchSessionError({ status: 429, message: 'Too many requests' }, false), 'network_error');
});

test('switchToAccount preserves saved account on offline, timeout, and 5xx network errors; deletes only on confirmed invalid session', async () => {
  resetStorage();
  rememberSession(makeSession('u1', 'u1@example.com'));

  // 1. Offline
  const offlineErr = await switchToAccount('u1', {
    isConfigured: true,
    isOnline: () => false,
  });
  assert.ok(offlineErr);
  assert.equal(listAccounts().length, 1);

  // 2. Timeout
  const timeoutErr = await switchToAccount('u1', {
    isConfigured: true,
    isOnline: () => true,
    timeoutMs: 20,
    supabaseClient: {
      auth: {
        setSession: () => new Promise(() => {}), // hangs
      },
    },
  });
  assert.ok(timeoutErr);
  assert.equal(listAccounts().length, 1);

  // 3. Transient fetch error
  const netErr = await switchToAccount('u1', {
    isConfigured: true,
    isOnline: () => true,
    supabaseClient: {
      auth: {
        setSession: async () => ({
          data: { session: null },
          error: { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
        }),
      },
    },
  });
  assert.ok(netErr);
  assert.equal(listAccounts().length, 1);

  // 4. Confirmed invalid session -> removes u1
  const invalidErr = await switchToAccount('u1', {
    isConfigured: true,
    isOnline: () => true,
    supabaseClient: {
      auth: {
        setSession: async () => ({
          data: { session: null },
          error: { code: 'refresh_token_not_found', message: 'Invalid Refresh Token', status: 400 },
        }),
      },
    },
  });
  assert.ok(invalidErr);
  assert.equal(listAccounts().length, 0);
});

test('activateNextSavedAccount skips invalid account B, activates valid account C, and preserves accounts on network errors', async () => {
  resetStorage();
  rememberSession(makeSession('acc-c', 'c@example.com'), { username: 'charlie' });
  rememberSession(makeSession('acc-b', 'b@example.com'), { username: 'bravo' });
  rememberSession(makeSession('acc-a', 'a@example.com'), { username: 'alpha' });

  // Simulate logging out of acc-a (active account removed first)
  forgetAccount('acc-a');

  // Case 1: acc-b is confirmed invalid (removed by switchToAccount), acc-c succeeds
  const result1 = await activateNextSavedAccount({
    excludeId: 'acc-a',
    switchFn: async (id) => {
      if (id === 'acc-b') {
        forgetAccount('acc-b');
        return 'That login expired. Please add the account again.';
      }
      if (id === 'acc-c') {
        return null;
      }
      return 'unexpected';
    },
  });
  assert.equal(result1.status, 'switched');
  assert.equal(result1.accountId, 'acc-c');
  assert.equal(result1.expiredCount, 1);
  assert.deepEqual(listAccounts().map((a) => a.id), ['acc-c']);

  // Case 2: network failure preserves remaining account and falls back to Guest mode
  rememberSession(makeSession('acc-d', 'd@example.com'), { username: 'delta' });
  const result2 = await activateNextSavedAccount({
    excludeId: 'acc-a',
    switchFn: async () => 'You appear to be offline.',
  });
  assert.equal(result2.status, 'guest');
  assert.equal(result2.reason, 'network_error');
  assert.equal(listAccounts().length, 2);

  // Case 3: no remaining accounts -> Guest mode
  resetStorage();
  const result3 = await activateNextSavedAccount();
  assert.equal(result3.status, 'guest');
  assert.equal(result3.reason, 'no_accounts');
});

test('runAccountTransition prevents simultaneous logout and account-switch operations', async () => {
  resetStorage();
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const p1 = runAccountTransition(async () => {
    assert.equal(isAccountTransitionInFlight(), true);
    await firstGate;
  });

  const p2 = await runAccountTransition(async () => {
    assert.fail('Concurrent transition should have been rejected');
  });
  assert.equal(p2.started, false);
  assert.equal(isAccountTransitionInFlight(), true);

  releaseFirst();
  const res1 = await p1;
  assert.equal(res1.started, true);
  assert.equal(isAccountTransitionInFlight(), false);
});

test('App.tsx and AccountSwitcher.tsx enforce local-scope logout, transition cover, auth race guards, and username-only display', () => {
  const root = process.cwd();
  const switcherSrc = fs.readFileSync(path.join(root, 'src/components/AccountSwitcher.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

  // AccountSwitcher must display public username or "Username unavailable", never name or email prefix
  assert.ok(switcherSrc.includes('Username unavailable'));
  assert.ok(!switcherSrc.includes('a.name'));
  assert.ok(!switcherSrc.includes("email.split('@')"));
  assert.ok(switcherSrc.includes('hydrateSavedAccountUsernames'));
  assert.ok(switcherSrc.includes('runAccountTransition'));

  // App.tsx logout improvements
  assert.ok(appSrc.includes("signOut({ scope: 'local' })"));
  assert.ok(appSrc.includes('activateNextSavedAccount'));
  assert.ok(appSrc.includes('blockedLogoutUidRef'));
  assert.ok(appSrc.includes('authTransitionActiveRef'));
  assert.ok(appSrc.includes('authEpochRef'));
  assert.ok(appSrc.includes('accountTransitioning'));
  assert.ok(appSrc.includes('localStorage.removeItem(\'rada_saved_items\')'));
});
