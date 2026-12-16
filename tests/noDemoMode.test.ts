import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isLegacyDemoId, purgeSeedData } from '../src/lib/storage.ts';
import { DISCOVER_VISIBLE } from '../src/lib/featureFlags.ts';
import { fetchExternalEvents } from '../src/lib/externalEvents.ts';
import { fetchPublicCollections } from '../src/lib/publicCollections.ts';
import { fetchMyTickets, fetchPublicTickets, fetchTicketSummaries } from '../src/lib/ticketsBuyer.ts';
import { fetchAsks } from '../src/lib/asks.ts';
import { listSpotDiaryEntries, listHangouts } from '../src/lib/hangouts.ts';
import { searchProfiles, fetchDiscoverPool } from '../src/lib/socialsCloud.ts';
import { fetchMyAnalytics } from '../src/lib/tracking.ts';
import {
  initialBusinesses,
  initialContacts,
  initialEvents,
  initialOffers,
  initialOutings,
  initialSpots,
  initialStatuses,
  initialTickets,
} from '../src/data/initialData.ts';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(join(root, dir))) {
    const rel = join(dir, f);
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

function withMockLocalStorage(initial: Record<string, string>, fn: (store: Map<string, string>) => void) {
  const prev = (globalThis as any).localStorage;
  const store = new Map<string, string>(Object.entries(initial));
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  try {
    fn(store);
  } finally {
    if (prev === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = prev;
  }
}

test('all 6 fictional demo and showcase modules are deleted', () => {
  const deleted = [
    'src/lib/demoMode.ts',
    'src/lib/demoPersonas.ts',
    'src/data/demoData.ts',
    'src/data/demoVault.ts',
    'src/data/demoAsks.ts',
    'src/lib/showcase.ts',
  ];
  for (const rel of deleted) {
    assert.equal(existsSync(join(root, rel)), false, `${rel} should be deleted`);
  }
});

test('src/ contains no demo activation paths, showcase defaults, or fake fallback helpers', () => {
  const forbiddenPatterns = [
    /SHOWCASE_DEFAULT_ON/,
    /DEMO_GUEST_ID/,
    /\bisDemoMode\b/,
    /\bsetDemoAccountEmail\b/,
    /\bsetDemoGuest\b/,
    /\bdemoAwareUserId\b/,
    /\bisShowcase\b/,
    /\bgetDemoPersona\b/,
    /\bdemoMerchantOffers\b/,
    /\bdemoMerchantInsights\b/,
    /\bdemoMyAnalytics\b/,
    /\bDEMO_PROFILE_HITS\b/,
    /\bDEMO_PEOPLE\b/,
    /\bbuildDemoOutings\b/,
    /\bbuildDemoVaultTickets\b/,
    /\bbuildDemoConversations\b/,
    /\bbuildDemoRequests\b/,
    /\bfallbackCollectionForUser\b/,
    /\bseedDemoHangoutsFor\b/,
    /\bDEMO_DIARY_PROFILES\b/,
    /\bDEMO_VAULT_OUTING_ID_ALIASES\b/,
    /[?&]demo=1/,
    /[?&]showcase=1/,
  ];

  for (const f of walk('src')) {
    const text = read(f);
    for (const pat of forbiddenPatterns) {
      assert.ok(!pat.test(text), `Forbidden pattern ${pat} found in ${f}`);
    }
  }
});

test('initialData arrays are empty for first-time visitors and new accounts', () => {
  assert.deepEqual(initialBusinesses, []);
  assert.deepEqual(initialSpots, []);
  assert.deepEqual(initialEvents, []);
  assert.deepEqual(initialStatuses, []);
  assert.deepEqual(initialTickets, []);
  assert.deepEqual(initialContacts, []);
  assert.deepEqual(initialOffers, []);
  assert.deepEqual(initialOutings, []);
});

test('isLegacyDemoId matches synthetic demo and showcase IDs without touching genuine UUIDs', () => {
  assert.equal(isLegacyDemoId('demo-out-1'), true);
  assert.equal(isLegacyDemoId('demo-st-123'), true);
  assert.equal(isLegacyDemoId('showcase-out-abc'), true);
  assert.equal(isLegacyDemoId('showcase-ev-jazz-in-the-park'), true);
  assert.equal(isLegacyDemoId('local-ho-demo-mwende-1'), true);
  assert.equal(isLegacyDemoId('local-ho-showcase-1'), true);

  assert.equal(isLegacyDemoId('550e8400-e29b-41d4-a716-446655440000'), false);
  assert.equal(isLegacyDemoId('outing-real-42'), false);
  assert.equal(isLegacyDemoId('unclaimed-1234'), false);
  assert.equal(isLegacyDemoId('123'), false);
});

test('purgeSeedData clears legacy demo/showcase flags and records while preserving real user data', () => {
  withMockLocalStorage(
    {
      rada_demo_mode: '1',
      rada_showcase: '1',
      rada_outings_cache: JSON.stringify([
        { id: 'demo-out-1', title: 'Fake' },
        { id: 'showcase-out-2', title: 'Fake 2' },
        { id: 'out-1', title: 'Legacy Seed' },
        { id: 'real-outing-uuid', title: 'Real Saturday Hike' },
      ]),
      rada_statuses: JSON.stringify([
        { id: 'demo-st-1', text: 'Fake status' },
        { id: 's-1', text: 'Legacy seed status' },
        { id: 'real-status-1', text: 'Real status' },
      ]),
      rada_tickets: JSON.stringify([
        { id: 'demo-vault-1', title: 'Fake vault ticket' },
        { id: 'real-ticket-1', title: 'Real concert ticket' },
      ]),
      rada_businesses: JSON.stringify([
        { id: 'demo-biz-1', name: 'Fake Biz' },
        { id: 'real-biz-1', name: 'Real Cafe' },
      ]),
      rada_hangouts_local_v1: JSON.stringify([
        { id: 'local-ho-demo-mwende-1', userId: 'demo-mwende', status: 'published' },
        { id: 'local-ho-real-1', userId: 'real-user-uuid', status: 'draft' },
      ]),
      rada_public_collections_v1: JSON.stringify({
        'demo-mwende': { userId: 'demo-mwende', folders: [], items: [{ id: 'showcase-ev-paint-sip' }] },
        'real-user-uuid': {
          userId: 'real-user-uuid',
          folders: [{ id: 'f1', name: 'My Spots' }],
          items: [
            { id: 'showcase-ev-jazz-in-the-park', kind: 'event' },
            { id: 'real-spot-7', kind: 'spot' },
          ],
        },
      }),
    },
    (store) => {
      purgeSeedData();

      assert.equal(store.has('rada_demo_mode'), false);
      assert.equal(store.has('rada_showcase'), false);

      assert.deepEqual(
        JSON.parse(store.get('rada_outings_cache')!).map((x: any) => x.id),
        ['real-outing-uuid']
      );
      assert.deepEqual(
        JSON.parse(store.get('rada_statuses')!).map((x: any) => x.id),
        ['real-status-1']
      );
      assert.deepEqual(
        JSON.parse(store.get('rada_tickets')!).map((x: any) => x.id),
        ['real-ticket-1']
      );
      assert.deepEqual(
        JSON.parse(store.get('rada_businesses')!).map((x: any) => x.id),
        ['real-biz-1']
      );
      assert.deepEqual(
        JSON.parse(store.get('rada_hangouts_local_v1')!).map((x: any) => x.id),
        ['local-ho-real-1']
      );

      const cols = JSON.parse(store.get('rada_public_collections_v1')!);
      assert.equal('demo-mwende' in cols, false);
      assert.deepEqual(
        cols['real-user-uuid'].items.map((x: any) => x.id),
        ['real-spot-7']
      );
      assert.deepEqual(cols['real-user-uuid'].folders, [{ id: 'f1', name: 'My Spots' }]);
    }
  );
});

test('DISCOVER_VISIBLE depends solely on VITE_SHOW_DISCOVER=true', () => {
  assert.equal(DISCOVER_VISIBLE, false);
  const src = read('src/lib/featureFlags.ts');
  assert.equal(src.includes('isDemoMode'), false);
  assert.match(src, /import\.meta\.env\??\.VITE_SHOW_DISCOVER === 'true'/);
});

test('unavailable Supabase never substitutes fake events, collections, tickets, asks, profiles, hangouts, or analytics', async () => {
  assert.equal(await fetchExternalEvents(), null);
  assert.equal(await fetchPublicCollections('demo-mwende'), null);
  assert.equal(await fetchPublicCollections('real-new-user-with-no-collections'), null);

  await assert.rejects(() => fetchMyTickets(), /unavailable/i);
  assert.equal(await fetchPublicTickets('outing', 'showcase-out-1'), null);
  assert.deepEqual(await fetchTicketSummaries('outing', ['showcase-out-1']), {});

  assert.equal(await fetchAsks('Westlands'), null);

  const diary = await listSpotDiaryEntries({ spotId: '1' });
  assert.deepEqual(diary.items, []);
  assert.equal(typeof diary.error, 'string');
  assert.ok(diary.error && diary.error.length > 0);

  assert.deepEqual(await listHangouts('demo-mwende'), []);
  assert.deepEqual(await searchProfiles('mwende'), []);
  assert.deepEqual(await fetchDiscoverPool(), []);
  assert.deepEqual(await fetchMyAnalytics(30), { level: 'none' });
});
