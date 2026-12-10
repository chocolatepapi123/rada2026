import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  executeAdminAccountDeletion,
  formatAdminDeleteAuthError,
  summarizeAdminAccountDeletion,
} from '../src/lib/cloudSync.ts';
import { executeFetchBlockedUsers } from '../src/lib/safety.ts';

function makeMockDeleteClient(opts: {
  tableErrors?: Record<string, string | null>;
  rpcResult?: { data?: any; error?: { message: string } | null };
  rpcThrows?: Error;
}) {
  const tableErrors = opts.tableErrors || {};
  return {
    from(table: string) {
      return {
        delete() {
          return {
            async eq() {
              const msg = tableErrors[table];
              return { error: msg ? { message: msg } : null };
            },
          };
        },
      };
    },
    async rpc(fnName: string) {
      assert.equal(fnName, 'admin_delete_user');
      if (opts.rpcThrows) throw opts.rpcThrows;
      return opts.rpcResult ?? { data: null, error: null };
    },
  };
}

test('formatAdminDeleteAuthError flags missing admin_delete_user RPC explicitly', () => {
  const formatted = formatAdminDeleteAuthError('Could not find the function public.admin_delete_user(target_id) in the schema cache');
  assert.match(formatted, /admin_delete_user RPC is missing or unavailable/i);
});

test('executeAdminAccountDeletion returns partial (never success) when app tables delete but admin_delete_user RPC is missing', async () => {
  const res = await executeAdminAccountDeletion('user-target-1', {
    guardFn: async () => ({ uid: 'admin-1', error: null }),
    client: makeMockDeleteClient({
      rpcResult: { error: { message: 'Could not find the function public.admin_delete_user' } },
    }),
  });

  assert.equal(res.status, 'partial');
  assert.equal(res.partial, true);
  assert.equal(res.authDeleted, false);
  assert.deepEqual(res.deletedTables, ['rada_listings', 'rada_businesses', 'rada_user_data', 'profiles']);
  assert.ok(res.error && /Partial deletion only/i.test(res.error));
  assert.match(res.error!, /auth\.users/i);
  assert.ok(res.warnings.some((w) => w.startsWith('auth user:')));
});

test('executeAdminAccountDeletion returns failed when both app tables and Auth deletion fail', async () => {
  const res = await executeAdminAccountDeletion('user-target-2', {
    guardFn: async () => ({ uid: 'admin-1', error: null }),
    client: makeMockDeleteClient({
      tableErrors: {
        rada_listings: 'RLS denied',
        rada_businesses: 'RLS denied',
        rada_user_data: 'RLS denied',
        profiles: 'RLS denied',
      },
      rpcResult: { error: { message: 'permission denied' } },
    }),
  });

  assert.equal(res.status, 'failed');
  assert.equal(res.partial, false);
  assert.equal(res.authDeleted, false);
  assert.deepEqual(res.deletedTables, []);
  assert.match(res.error || '', /Account deletion failed/i);
  assert.equal(res.warnings.length, 5);
});

test('executeAdminAccountDeletion treats { ok: false } RPC response as Auth deletion failure', async () => {
  const res = await executeAdminAccountDeletion('user-target-3', {
    guardFn: async () => ({ uid: 'admin-1', error: null }),
    client: makeMockDeleteClient({
      rpcResult: { data: { ok: false, error: 'service role missing' }, error: null },
    }),
  });

  assert.equal(res.status, 'partial');
  assert.equal(res.authDeleted, false);
  assert.equal(res.partial, true);
  assert.match(res.error || '', /service role missing/);
});

test('summarizeAdminAccountDeletion surfaces table warnings even when authDeleted is true', () => {
  const res = summarizeAdminAccountDeletion({
    deletedTables: ['rada_businesses', 'rada_user_data', 'profiles'],
    authDeleted: true,
    warnings: ['rada_listings: timeout'],
  });

  assert.equal(res.status, 'partial');
  assert.equal(res.partial, true);
  assert.equal(res.authDeleted, true);
  assert.match(res.error || '', /rada_listings: timeout/);
});

test('executeAdminAccountDeletion returns clean deleted status only when tables and Auth succeed with zero warnings', async () => {
  const res = await executeAdminAccountDeletion('user-target-4', {
    guardFn: async () => ({ uid: 'admin-1', error: null }),
    client: makeMockDeleteClient({ rpcResult: { data: null, error: null } }),
  });

  assert.equal(res.status, 'deleted');
  assert.equal(res.partial, false);
  assert.equal(res.authDeleted, true);
  assert.equal(res.error, null);
  assert.deepEqual(res.warnings, []);
});

test('both admin deletion callers check authDeleted, warnings, and partial state instead of assuming success', () => {
  const adminModal = readFileSync('src/components/AdminDashboardModal.tsx', 'utf8');
  const homeTab = readFileSync('src/components/HomeTab.tsx', 'utf8');
  const confirmModal = readFileSync('src/components/AdminConfirmModal.tsx', 'utf8');

  assert.match(adminModal, /!res\.authDeleted \|\| res\.warnings\.length > 0/);
  assert.match(adminModal, /Partial deletion \(incomplete\)/);
  assert.match(homeTab, /!res\.authDeleted \|\| res\.warnings\.length > 0/);
  assert.match(homeTab, /failure\.partial = res\.partial/);
  assert.match(confirmModal, /isPartialError \? 'Partial deletion \(incomplete\)' : 'Deletion failed'/);
});

test('legal.json and generated safety/terms/privacy pages accurately describe deactivation and reporting UI', () => {
  const legal = JSON.parse(readFileSync('src/data/legal.json', 'utf8'));
  const termsText = JSON.stringify(legal.docs.terms);
  const privacyText = JSON.stringify(legal.docs.privacy);
  const guidelinesText = JSON.stringify(legal.docs.guidelines);
  const safetyText = JSON.stringify(legal.docs.safety);

  // Temporary deactivation must NOT promise automatic reactivation upon signing back in
  assert.equal(/until you sign back in to reactivate|so you can reactivate by signing back in/i.test(termsText), false);
  assert.equal(/until you sign back in to reactivate|so you can reactivate by signing back in/i.test(privacyText), false);
  assert.match(termsText, /Signing back in does not automatically reactivate/i);
  assert.match(privacyText, /Signing back in does not automatically reactivate/i);
  assert.match(termsText, /administrator to reinstate/i);
  assert.match(privacyText, /administrator to reinstate/i);

  // Safety & guidelines must NOT claim direct inline Report buttons exist on spots, events, outings, statuses, replies, or direct messages
  assert.equal(/tap Report on profiles, statuses, replies, spots, outings, or direct messages/i.test(safetyText), false);
  assert.equal(/Report and Block tools on any profile, status, reply, spot, outing, or message/i.test(guidelinesText), false);
  assert.match(safetyText, /Flag button on any member profile or Ask card/i);
  assert.match(safetyText, /unblock/i);

  // Static HTML pages generated by build-legal-pages.mjs match
  const safetyHtml = readFileSync('public/safety.html', 'utf8');
  const termsHtml = readFileSync('public/terms.html', 'utf8');
  const privacyHtml = readFileSync('public/privacy.html', 'utf8');
  assert.match(safetyHtml, /Flag button on any member profile or Ask card/i);
  assert.match(termsHtml, /Signing back in does not automatically reactivate/i);
  assert.match(privacyHtml, /Signing back in does not automatically reactivate/i);
});

test('executeFetchBlockedUsers resolves handles via get_my_blocked_users RPC and preserves fallback labels for missing profiles, and UI wires unblockUser', async () => {
  const rpcCalls: string[] = [];
  const mockClient = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: 'me-1' } } } };
      },
    },
    from(table: string) {
      if (table === 'user_blocks') {
        return {
          async select() {
            return {
              data: [{ blocked_id: 'u-1' }, { blocked_id: 'u-missing' }],
              error: null,
            };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    async rpc(fnName: string) {
      rpcCalls.push(fnName);
      assert.equal(fnName, 'get_my_blocked_users');
      return {
        data: [
          { id: 'u-1', username: 'amani_ke', display_name: 'Amani', avatar_url: 'https://example.com/a.jpg' },
        ],
        error: null,
      };
    },
  };

  const res = await executeFetchBlockedUsers({ isConfigured: true, client: mockClient });
  assert.deepEqual(rpcCalls, ['get_my_blocked_users']);
  assert.equal(res.error, null);
  assert.equal(res.users.length, 2);
  assert.deepEqual(res.users[0], {
    id: 'u-1',
    username: 'amani_ke',
    displayName: 'Amani',
    handle: '@amani_ke',
    avatar: 'https://example.com/a.jpg',
  });
  assert.equal(res.users[1].id, 'u-missing');
  assert.equal(res.users[1].handle, 'Account u-missin');

  const blockedComp = readFileSync('src/components/BlockedUsersSection.tsx', 'utf8');
  const profilePage = readFileSync('src/components/ProfilePage.tsx', 'utf8');
  const menuAccount = readFileSync('src/components/MenuAccountSection.tsx', 'utf8');
  const overlays = readFileSync('src/components/Overlays.tsx', 'utf8');

  assert.match(blockedComp, /unblockUser/);
  assert.match(blockedComp, /fetchBlockedUsers/);
  assert.match(profilePage, /<BlockedUsersSection/);
  assert.match(menuAccount, /<BlockedUsersSection/);
  assert.match(overlays, /<BlockedUsersSection/);
});

test('executeFetchBlockedUsers keeps blocked IDs visible with fallback labels when get_my_blocked_users RPC fails or throws', async () => {
  const makeClient = (rpcImpl: (fnName: string) => Promise<any>) => ({
    auth: {
      async getSession() {
        return { data: { session: { user: { id: 'me-1' } } } };
      },
    },
    from(table: string) {
      if (table === 'user_blocks') {
        return {
          async select() {
            return {
              data: [{ blocked_id: 'u-1' }, { blocked_id: 'u-missing' }],
              error: null,
            };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: rpcImpl,
  });

  const errorRes = await executeFetchBlockedUsers({
    isConfigured: true,
    client: makeClient(async (fnName) => {
      assert.equal(fnName, 'get_my_blocked_users');
      return { data: null, error: { message: 'Could not find the function public.get_my_blocked_users' } };
    }),
  });
  assert.equal(errorRes.error, null);
  assert.deepEqual(errorRes.users, [
    { id: 'u-1', handle: 'Account u-1' },
    { id: 'u-missing', handle: 'Account u-missin' },
  ]);

  const throwRes = await executeFetchBlockedUsers({
    isConfigured: true,
    client: makeClient(async (fnName) => {
      assert.equal(fnName, 'get_my_blocked_users');
      throw new Error('network timeout');
    }),
  });
  assert.equal(throwRes.error, null);
  assert.deepEqual(throwRes.users, [
    { id: 'u-1', handle: 'Account u-1' },
    { id: 'u-missing', handle: 'Account u-missin' },
  ]);
});
