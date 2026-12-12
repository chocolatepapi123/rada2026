import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { hydrateOutingHostAvatars, patchHostAvatarInOutings } from '../src/lib/cloudSync.ts';
import type { OutingPlan } from '../src/types.ts';

const HOST_1 = '11111111-1111-4111-8111-111111111111';
const HOST_2 = '22222222-2222-4222-8222-222222222222';

function makeOuting(id: string, hostId: string, hostAvatar: string): OutingPlan {
  return {
    id,
    hostId,
    hostName: '@host',
    hostAvatar,
    hostHandle: '@host',
    spotTitle: 'Karura Forest',
    spotAddress: 'Limuru Rd',
    spotImage: 'https://example.com/spot.jpg',
    spotCategory: 'hospitality',
    date: '2026-12-20',
    time: '15:00',
    maxAttendees: 6,
    currentAttendeesCount: 2,
    description: 'Walk and coffee',
    accessType: 'open',
    tags: [],
    status: 'active',
    createdAt: '2026-12-01T10:00:00.000Z',
    attendees: [
      {
        id: 'att-1',
        outingId: id,
        userId: '33333333-3333-4333-8333-333333333333',
        userName: '@guest',
        userAvatar: 'https://example.com/guest.jpg',
        userHandle: '@guest',
        status: 'approved',
        requestedAt: '2026-12-02T10:00:00.000Z',
      },
    ],
  };
}

test('hydrateOutingHostAvatars replaces stale snapshots with live profiles.avatar_url and ignores non-UUID host IDs', async () => {
  const queriedIds: string[][] = [];
  const outings = [
    makeOuting('out-1', HOST_1, 'https://example.com/old-1.jpg'),
    makeOuting('out-2', HOST_1, 'https://example.com/older-1.jpg'),
    makeOuting('out-3', HOST_2, 'https://example.com/old-2.jpg'),
    makeOuting('out-4', 'anonymous', 'https://example.com/anon.jpg'),
    makeOuting('out-5', 'host-12345', 'https://example.com/local.jpg'),
  ];

  const hydrated = await hydrateOutingHostAvatars(outings, async (ids) => {
    queriedIds.push(ids);
    return {
      data: [
        { id: HOST_1, avatar_url: 'https://example.com/new-1.jpg' },
        { id: HOST_2, avatar_url: '' },
      ],
      error: null,
    };
  });

  // Deduplicates and excludes non-UUID host IDs to avoid 22P02 query errors
  assert.deepEqual(queriedIds, [[HOST_1, HOST_2]]);
  assert.equal(hydrated[0].hostAvatar, 'https://example.com/new-1.jpg');
  assert.equal(hydrated[1].hostAvatar, 'https://example.com/new-1.jpg');
  // Empty live avatar preserves existing fallback
  assert.equal(hydrated[2].hostAvatar, 'https://example.com/old-2.jpg');
  // Non-UUID hosts stay intact
  assert.equal(hydrated[3].hostAvatar, 'https://example.com/anon.jpg');
  assert.equal(hydrated[4].hostAvatar, 'https://example.com/local.jpg');
  // Existing outing details and attendees remain preserved
  assert.deepEqual(hydrated[0].attendees, outings[0].attendees);
  assert.equal(hydrated[0].currentAttendeesCount, 2);
});

test('hydrateOutingHostAvatars falls back safely when profiles lookup fails or errors', async () => {
  const outings = [makeOuting('out-1', HOST_1, 'https://example.com/old-1.jpg')];

  const onError = await hydrateOutingHostAvatars(outings, async () => ({
    data: null,
    error: { message: 'permission denied for table profiles' },
  }));
  assert.equal(onError[0].hostAvatar, 'https://example.com/old-1.jpg');

  const onThrow = await hydrateOutingHostAvatars(outings, async () => {
    throw new Error('network down');
  });
  assert.equal(onThrow[0].hostAvatar, 'https://example.com/old-1.jpg');
});

test('patchHostAvatarInOutings updates only the matching host without mutating other outings', () => {
  const o1 = makeOuting('out-1', HOST_1, 'https://example.com/old-1.jpg');
  const o2 = makeOuting('out-2', HOST_2, 'https://example.com/old-2.jpg');
  const res = patchHostAvatarInOutings([o1, o2], HOST_1, 'https://example.com/new-1.jpg');

  assert.equal(res.changed, true);
  assert.equal(res.updated[0].hostAvatar, 'https://example.com/new-1.jpg');
  assert.equal(res.updated[1], o2);
  assert.deepEqual(res.updated[0].attendees, o1.attendees);

  const unchanged = patchHostAvatarInOutings(res.updated, HOST_1, 'https://example.com/new-1.jpg');
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.updated, res.updated);
});

test('source invariants connect live avatar hydration across Outings, App, and UserProfileModal', () => {
  const root = process.cwd();
  const cloudSyncSrc = fs.readFileSync(path.join(root, 'src/lib/cloudSync.ts'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const profileModalSrc = fs.readFileSync(path.join(root, 'src/components/UserProfileModal.tsx'), 'utf8');

  const fetchStart = cloudSyncSrc.indexOf('export async function fetchOutings()');
  const fetchEnd = cloudSyncSrc.indexOf('export class OutingLimitError');
  const fetchBlock = cloudSyncSrc.slice(fetchStart, fetchEnd);
  assert.ok(fetchBlock.includes('hydrateOutingHostAvatars(formattedRaw)'));
  assert.ok(
    fetchBlock.indexOf('hydrateOutingHostAvatars(formattedRaw)') <
      fetchBlock.indexOf('localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify(formatted))')
  );

  assert.ok(appSrc.includes('cloud.patchHostAvatarInOutings(prev, uid, avatarUrl)'));
  assert.ok(appSrc.includes('syncOwnOutingHostAvatar(session.user.id, patch.avatar)'));
  assert.ok(appSrc.includes('syncOwnOutingHostAvatar(session.user.id, updates.avatar)'));
  assert.ok(profileModalSrc.includes('avatar: match.avatar_url || user.avatar || \'\''));
});
