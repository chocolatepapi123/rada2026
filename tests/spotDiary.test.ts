import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildSpotIdVariants,
  listSpotDiaryEntries,
  matchesSpotId,
} from '../src/lib/hangouts.ts';

test('buildSpotIdVariants and matchesSpotId match UUIDs with or without unclaimed- prefix', () => {
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  const unclaimed = `unclaimed-${uuid}`;

  assert.deepEqual(buildSpotIdVariants(uuid).sort(), [unclaimed, uuid].sort());
  assert.deepEqual(buildSpotIdVariants(unclaimed).sort(), [unclaimed, uuid].sort());
  assert.deepEqual(buildSpotIdVariants('spot-42'), ['spot-42']);
  assert.deepEqual(buildSpotIdVariants(''), []);

  assert.equal(matchesSpotId(unclaimed, uuid), true);
  assert.equal(matchesSpotId(uuid, unclaimed), true);
  assert.equal(matchesSpotId(uuid, uuid), true);
  assert.equal(matchesSpotId('1', '1'), true);
  assert.equal(matchesSpotId('2', '1'), false);
  assert.equal(matchesSpotId(null, uuid), false);
});

test('listSpotDiaryEntries returns published local diary entries tagged to the target spot and excludes drafts', async () => {
  const prevStorage = (globalThis as any).localStorage;
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };

  const spotUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  store.set(
    'rada_hangouts_local_v1',
    JSON.stringify([
      {
        id: 'local-ho-pub-1',
        userId: 'user-a',
        status: 'published',
        caption: 'Ramen night at Shokudo',
        spotId: `unclaimed-${spotUuid}`,
        spotTitle: 'Shokudo Japanese Restaurant',
        area: 'Riverside Drive',
        happenedOn: '2026-12-06',
        createdAt: '2026-12-06T19:00:00Z',
        publishedAt: '2026-12-06T19:05:00Z',
        media: [{ id: 'm1', kind: 'photo', url: 'https://example.com/1.jpg', path: 'local/1.jpg', position: 0 }],
      },
      {
        id: 'local-ho-draft-1',
        userId: 'user-b',
        status: 'draft',
        caption: 'Private draft',
        spotId: spotUuid,
        spotTitle: 'Shokudo Japanese Restaurant',
        createdAt: '2026-12-06T20:00:00Z',
        media: [],
      },
      {
        id: 'local-ho-other-spot',
        userId: 'user-c',
        status: 'published',
        caption: 'Different spot',
        spotId: '99999999-9999-4999-8999-999999999999',
        createdAt: '2026-12-06T21:00:00Z',
        media: [],
      },
    ])
  );

  try {
    (globalThis as any).localStorage = mockStorage;
    const page = await listSpotDiaryEntries({ spotId: spotUuid, limit: 10, offset: 0 });
    assert.equal(page.error, null);
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].id, 'local-ho-pub-1');
    assert.equal(page.items[0].caption, 'Ramen night at Shokudo');
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = prevStorage;
    }
  }
});

test('Spot diary UI wiring connects Hangouts at This Spot to user-posted diary feed and optional spot tagging', () => {
  const hangoutsTabSrc = readFileSync(new URL('../src/components/HangoutsTab.tsx', import.meta.url), 'utf8');
  const spotModalSrc = readFileSync(new URL('../src/components/SpotHangoutsModal.tsx', import.meta.url), 'utf8');
  const overlaysSrc = readFileSync(new URL('../src/components/Overlays.tsx', import.meta.url), 'utf8');
  const userProfileSrc = readFileSync(new URL('../src/components/UserProfileModal.tsx', import.meta.url), 'utf8');

  assert.match(hangoutsTabSrc, /export const HangoutEditor/);
  assert.match(hangoutsTabSrc, /initialSpot\?:/);
  assert.match(hangoutsTabSrc, /Where was it\?[\s\S]*?Optional/);

  assert.match(spotModalSrc, /listSpotDiaryEntries/);
  assert.match(spotModalSrc, /HangoutEditor/);
  assert.match(spotModalSrc, /Add diary/);
  assert.match(spotModalSrc, /onViewUserProfile/);

  assert.match(overlaysSrc, /listSpotDiaryEntries/);
  assert.match(overlaysSrc, /Hangouts at This Spot/);
  assert.match(overlaysSrc, /See user diary moments tagged at this spot|diary moment/);

  assert.match(userProfileSrc, /z-\[95\]/);
});
