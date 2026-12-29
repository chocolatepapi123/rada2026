import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideQueue,
  discover,
  formatDiscoverFeedback,
  formatReviewFetchFeedback,
  loadQueue,
  loadRecentLog,
  loadUsage,
  normalizeSearchTerm,
  parseEdgeFunctionResult,
  reviewFetch,
  validateSearchTerm,
  type TaClientLike,
} from '../src/lib/tripadvisorAdmin.ts';

function makeMockResponseError(status: number, body: Record<string, unknown>) {
  return {
    message: `Edge Function returned a non-2xx status code: ${status}`,
    context: new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  };
}

function makeClient(overrides: Partial<TaClientLike> = {}): TaClientLike {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'admin-user-uuid' } }, error: null }),
    },
    functions: {
      invoke: async () => ({ data: { ok: true }, error: null }),
    },
    from: () => {
      throw new Error('Unexpected table query in mock');
    },
    ...overrides,
  };
}

test('normalizeSearchTerm and validateSearchTerm enforce 2..100 chars and reject control chars', () => {
  assert.equal(normalizeSearchTerm('  Carnivore   Restaurant \t '), 'Carnivore Restaurant');
  assert.equal(validateSearchTerm('a').valid, false);
  assert.equal(validateSearchTerm('   ').valid, false);
  assert.equal(validateSearchTerm('x'.repeat(101)).valid, false);
  assert.equal(validateSearchTerm('Good\u0007Place').valid, false);
  const ok = validateSearchTerm('  Java House  Westlands ');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalized, 'Java House Westlands');
});

test('discover validates inputs locally without calling Edge Functions', async () => {
  let invokeCount = 0;
  const client = makeClient({
    functions: {
      invoke: async () => {
        invokeCount += 1;
        return { data: null, error: null };
      },
    },
  });

  const badTerm = await discover('a', 'nairobi', client);
  assert.equal(badTerm.ok, false);
  assert.equal(badTerm.reason, 'bad_term');
  assert.equal(badTerm.entities_used, 0);

  const badArea = await discover('Carnivore', 'mombasa' as any, client);
  assert.equal(badArea.ok, false);
  assert.equal(badArea.reason, 'bad_area');
  assert.equal(invokeCount, 0);
});

test('discover handles OFF switch, 429 rate_limited, too_fast, and cooldown without throwing or retrying', async () => {
  const cases = [
    { status: 403, body: { ok: false, reason: 'disabled', entities_used: 0 } },
    { status: 429, body: { ok: false, reason: 'rate_limited', cooldown_minutes: 15, entities_used: 0 } },
    { status: 429, body: { ok: false, reason: 'too_fast', retry_after_ms: 1200, entities_used: 0 } },
    { status: 429, body: { ok: false, reason: 'cooldown', retry_after: '2026-12-18T12:00:00Z', entities_used: 0 } },
    { status: 429, body: { ok: false, reason: 'daily_limit', used_today: 20, allowed_today: 20, entities_used: 0 } },
    { status: 403, body: { ok: false, reason: 'budget_exhausted', entities_used: 0 } },
    { status: 403, body: { ok: false, reason: 'expired', entities_used: 0 } },
  ];

  for (const c of cases) {
    let invokeCount = 0;
    const client = makeClient({
      functions: {
        invoke: async (fn, opts) => {
          invokeCount += 1;
          assert.equal(fn, 'ta-discover');
          assert.deepEqual(opts?.body, { term: 'Java House', area: 'nairobi' });
          return { data: null, error: makeMockResponseError(c.status, c.body) };
        },
      },
    });

    const res = await discover('  Java   House ', 'nairobi', client);
    assert.equal(invokeCount, 1, `must not auto-retry on ${c.body.reason}`);
    assert.equal(res.ok, false);
    assert.equal(res.reason, c.body.reason);
    const feedback = formatDiscoverFeedback(res);
    assert.match(feedback.detail, /Entities used: 0/);
  }
});

test('discover formats every success status and includes entities_used', () => {
  const statuses = [
    'queued',
    'duplicate_existing_spot',
    'skipped_existing_spot',
    'no_result',
    'out_of_area',
    'rejected_no_coordinates',
    'already_queued',
  ] as const;

  for (const status of statuses) {
    const fb = formatDiscoverFeedback({
      ok: true,
      status,
      ta_location_id: 12345,
      queue_id: 9,
      matched_spot_id: 'spot-1',
      entities_used: status === 'skipped_existing_spot' || status === 'already_queued' ? 0 : 1,
      remaining_after: 399,
    });
    assert.ok(fb.title.length > 0);
    assert.match(fb.detail, /Entities used:/);
  }
});

test('reviewFetch validates location ID, parses live details, and handles 404/409 without retrying', async () => {
  let invokeCount = 0;
  const badId = await reviewFetch(0, makeClient());
  assert.equal(badId.ok, false);
  assert.equal(badId.reason, 'bad_location');

  const okClient = makeClient({
    functions: {
      invoke: async (fn, opts) => {
        invokeCount += 1;
        assert.equal(fn, 'ta-review-fetch');
        assert.deepEqual(opts?.body, { ta_location_id: 778899 });
        return {
          data: {
            ok: true,
            ta_location_id: 778899,
            queue_id: 42,
            details: {
              names: [{ name: 'Carnivore Restaurant', is_primary: true }],
              addresses: [{ formatted: 'Langata Rd, Nairobi' }],
            },
            possible_duplicates: [{ id: 'spot-abc', name: 'Carnivore', distance_m: 14 }],
            attribution: { text: 'Tripadvisor', url: 'https://www.tripadvisor.com/778899' },
            entities_used: 1,
            remaining_after: 398,
          },
          error: null,
        };
      },
    },
  });

  const okRes = await reviewFetch(778899, okClient);
  assert.equal(invokeCount, 1);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.possible_duplicates?.[0]?.id, 'spot-abc');

  const errClient = makeClient({
    functions: {
      invoke: async () => {
        invokeCount += 1;
        return {
          data: null,
          error: makeMockResponseError(409, { ok: false, reason: 'not_pending', queue_status: 'approved', entities_used: 0 }),
        };
      },
    },
  });
  const errRes = await reviewFetch(778899, errClient);
  assert.equal(invokeCount, 2);
  assert.equal(errRes.ok, false);
  assert.equal(errRes.reason, 'not_pending');
  assert.match(formatReviewFetchFeedback(errRes).detail, /approved/);
});

test('parseEdgeFunctionResult handles network/non-JSON errors safely without throwing', async () => {
  const network = await parseEdgeFunctionResult(null, new Error('Failed to fetch'));
  assert.equal(network.ok, false);
  assert.equal(network.reason, 'upstream_unreachable');
});

test('decideQueue updates ONLY {status, reviewed_by, reviewed_at, review_note} on pending ta_discovery_queue rows', async () => {
  let updatedTable = '';
  let updatePayload: Record<string, unknown> | null = null;
  const eqFilters: Array<[string, unknown]> = [];

  const client = makeClient({
    from: (table: string) => {
      updatedTable = table;
      return {
        update: (payload: Record<string, unknown>) => {
          updatePayload = payload;
          const chain: any = {
            eq: (col: string, val: unknown) => {
              eqFilters.push([col, val]);
              return chain;
            },
            select: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 15,
                  status: payload.status,
                  reviewed_at: payload.reviewed_at,
                  review_note: payload.review_note,
                },
                error: null,
              }),
            }),
          };
          return chain;
        },
      };
    },
  });

  await assert.rejects(() => decideQueue(15, 'duplicate' as any, 'nope', client));

  const res = await decideQueue(15, 'approved', '  Confirmed Nairobi venue  ', client);
  assert.equal(updatedTable, 'ta_discovery_queue');
  assert.deepEqual(Object.keys(updatePayload || {}).sort(), [
    'review_note',
    'reviewed_at',
    'reviewed_by',
    'status',
  ]);
  assert.equal(updatePayload?.status, 'approved');
  assert.equal(updatePayload?.reviewed_by, 'admin-user-uuid');
  assert.equal(updatePayload?.review_note, 'Confirmed Nairobi venue');
  assert.deepEqual(eqFilters, [
    ['id', 15],
    ['status', 'pending'],
  ]);
  assert.equal(res.status, 'approved');
});

test('loadUsage, loadQueue, and loadRecentLog query the exact read views/tables', async () => {
  const seenTables: string[] = [];
  const client = makeClient({
    from: (table: string) => {
      seenTables.push(table);
      const chain: any = {
        select: () => chain,
        order: () => chain,
        eq: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: { used: 3, total_budget: 700, switch_enabled: false }, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  });

  const u = await loadUsage(client);
  assert.equal(u?.switch_enabled, false);
  await loadQueue('pending', client);
  await loadRecentLog(20, client);
  assert.deepEqual(seenTables, ['ta_usage_summary', 'ta_discovery_queue', 'ta_search_log']);
});

test('security and caching policy invariants hold across Tripadvisor frontend files', () => {
  const root = process.cwd();
  const clientSrc = readFileSync(join(root, 'src/lib/tripadvisorAdmin.ts'), 'utf8');
  const uiSrc = readFileSync(join(root, 'src/components/admin/TripadvisorDiscovery.tsx'), 'utf8');
  const adminModalSrc = readFileSync(join(root, 'src/components/AdminDashboardModal.tsx'), 'utf8');

  const forbidden = [
    'terra.tripadvisor.com',
    'TRIPADVISOR_API_KEY',
    'X-API-Key',
    'ta_reserve',
    'ta_settle',
    'ta_enforce_expiry',
    'unclaimedspots',
    'spot_details',
    ".from('spots')",
    '.from("spots")',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'reportError',
    'logPlatformEvent',
  ];

  for (const fileSrc of [clientSrc, uiSrc]) {
    for (const token of forbidden) {
      assert.ok(!fileSrc.includes(token), `Forbidden token "${token}" found in Tripadvisor frontend code`);
    }
  }

  assert.match(uiSrc, /Approval keeps the ID only\. It does not create or change a Spot\./);
  assert.match(uiSrc, /Protected reserve, never spent/);
  assert.match(uiSrc, /target="_blank"/);
  assert.match(uiSrc, /rel="noopener noreferrer"/);

  // Preserved inactive on development until missing Edge Functions (ta-discover, ta-review-fetch)
  // and SQL migrations (ta_usage_summary, ta_discovery_queue, ta_search_log) are implemented.
  assert.doesNotMatch(adminModalSrc, /<TripadvisorDiscovery\b/);
  assert.doesNotMatch(adminModalSrc, /id:\s*'tripadvisor'/);
});
