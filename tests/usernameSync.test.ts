import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  clearKnownLiveProfilesForTests,
  collectProfileUuids,
  fetchLiveProfilesByIds,
  getKnownLiveProfile,
  normalizeLiveProfileRow,
  rememberLiveProfile,
  type LiveProfileIdentity,
} from '../src/lib/profileDirectory.ts';
import {
  hydrateOutingIdentities,
  hydrateReviewIdentities,
  hydrateStatusIdentities,
  patchIdentityInOutings,
  patchIdentityInStatuses,
} from '../src/lib/cloudSync.ts';
import {
  applyLiveHandlesToMessages,
  applyLiveIdentitiesToSnapshot,
} from '../src/lib/socialsCloud.ts';
import { hydrateAskIdentities } from '../src/lib/asks.ts';
import type { ChatMessage, OutingPlan } from '../src/types.ts';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeOuting(id: string, hostId: string, attendeeId: string): OutingPlan {
  return {
    id,
    hostId,
    hostName: '@oldhost',
    hostAvatar: 'https://example.com/old-host.jpg',
    hostHandle: '@oldhost',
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
        userId: attendeeId,
        userName: '@oldguest',
        userAvatar: 'https://example.com/old-guest.jpg',
        userHandle: '@oldguest',
        status: 'approved',
        requestedAt: '2026-12-02T10:00:00.000Z',
      },
    ],
  };
}

test('profileDirectory normalizes rows, deduplicates UUIDs, always re-queries DB, and fails soft on errors', async () => {
  clearKnownLiveProfilesForTests();

  assert.deepEqual(
    collectProfileUuids([USER_A, ` ${USER_A} `, 'anonymous', 'host-123', null, undefined, USER_B]),
    [USER_A, USER_B]
  );

  const normalized = normalizeLiveProfileRow({
    id: USER_A,
    username: '@@new_alice ',
    avatar_url: 'https://example.com/new-a.jpg',
    bio: 'Explorer',
  });
  assert.deepEqual(normalized, {
    id: USER_A,
    username: 'new_alice',
    handle: '@new_alice',
    avatarUrl: 'https://example.com/new-a.jpg',
    bio: 'Explorer',
  });

  rememberLiveProfile(USER_A, { username: 'temp_alice', avatarUrl: 'https://example.com/temp.jpg' });
  assert.equal(getKnownLiveProfile(USER_A)?.handle, '@temp_alice');

  // Even when USER_A is in the in-memory mirror, fetchLiveProfilesByIds must still query the fetcher
  let calls = 0;
  const freshMap = await fetchLiveProfilesByIds([USER_A, 'not-a-uuid'], async (ids) => {
    calls += 1;
    assert.deepEqual(ids, [USER_A]);
    return {
      data: [{ id: USER_A, username: 'live_alice', avatar_url: 'https://example.com/live-a.jpg', bio: 'Live' }],
      error: null,
    };
  });
  assert.equal(calls, 1);
  assert.equal(freshMap.get(USER_A)?.handle, '@live_alice');
  assert.equal(getKnownLiveProfile(USER_A)?.handle, '@live_alice');

  // Fails soft on RLS error and thrown network error
  const onErr = await fetchLiveProfilesByIds([USER_A], async () => ({
    data: null,
    error: { message: 'permission denied for table profiles' },
  }));
  assert.equal(onErr.size, 0);

  const onThrow = await fetchLiveProfilesByIds([USER_A], async () => {
    throw new Error('network error');
  });
  assert.equal(onThrow.size, 0);
});

test('hydrateOutingIdentities and patchIdentityInOutings sync both host and attendee usernames/avatars', async () => {
  const outing = makeOuting('out-1', USER_A, USER_B);
  const anonOuting = makeOuting('out-2', 'anonymous', 'guest-local');

  const queried: string[][] = [];
  const hydrated = await hydrateOutingIdentities([outing, anonOuting], async (ids) => {
    queried.push(ids);
    return {
      data: [
        { id: USER_A, username: 'alice_v2', avatar_url: 'https://example.com/a2.jpg' },
        { id: USER_B, username: '@bob_v2', avatar_url: '' },
      ],
      error: null,
    };
  });

  assert.deepEqual(queried, [[USER_A, USER_B]]);
  assert.equal(hydrated[0].hostHandle, '@alice_v2');
  assert.equal(hydrated[0].hostName, '@alice_v2');
  assert.equal(hydrated[0].hostAvatar, 'https://example.com/a2.jpg');
  assert.equal(hydrated[0].attendees[0].userHandle, '@bob_v2');
  assert.equal(hydrated[0].attendees[0].userName, '@bob_v2');
  // Empty live avatar preserves existing fallback snapshot
  assert.equal(hydrated[0].attendees[0].userAvatar, 'https://example.com/old-guest.jpg');
  // Non-UUID rows stay untouched
  assert.equal(hydrated[1].hostHandle, '@oldhost');

  // Fallback on lookup error
  const failed = await hydrateOutingIdentities([outing], async () => ({
    data: null,
    error: { message: 'rls blocked' },
  }));
  assert.equal(failed[0].hostHandle, '@oldhost');
  assert.equal(failed[0].hostAvatar, 'https://example.com/old-host.jpg');

  // Local immutable patch for own rename across host and attendee slots
  const patchedHost = patchIdentityInOutings([outing], USER_A, { handle: 'alice_v3', avatar: 'https://example.com/a3.jpg' });
  assert.equal(patchedHost.changed, true);
  assert.equal(patchedHost.updated[0].hostHandle, '@alice_v3');
  assert.equal(patchedHost.updated[0].hostName, '@alice_v3');
  assert.equal(patchedHost.updated[0].hostAvatar, 'https://example.com/a3.jpg');

  const patchedAtt = patchIdentityInOutings(patchedHost.updated, USER_B, { handle: '@bob_v3' });
  assert.equal(patchedAtt.changed, true);
  assert.equal(patchedAtt.updated[0].attendees[0].userHandle, '@bob_v3');
  assert.equal(patchedAtt.updated[0].attendees[0].userName, '@bob_v3');
});

test('hydrateReviewIdentities replaces stale review handles/avatars and preserves fallbacks', async () => {
  const reviewsBySpot = {
    'spot-1': [
      { id: 'rev-1', userId: USER_A, userHandle: '@old_a', userName: '@old_a', userAvatar: 'https://example.com/old.jpg', comment: 'Great' },
      { id: 'rev-2', user_id: USER_B, userHandle: '@old_b', userName: '@old_b', userAvatar: 'https://example.com/b.jpg', comment: 'Nice' },
    ],
  };

  const hydrated = await hydrateReviewIdentities(reviewsBySpot, async () => ({
    data: [{ id: USER_A, username: 'fresh_a', avatar_url: 'https://example.com/new.jpg' }],
    error: null,
  }));

  assert.equal(hydrated['spot-1'][0].userHandle, '@fresh_a');
  assert.equal(hydrated['spot-1'][0].userName, '@fresh_a');
  assert.equal(hydrated['spot-1'][0].userAvatar, 'https://example.com/new.jpg');
  // Unreturned profile keeps fallback
  assert.equal(hydrated['spot-1'][1].userHandle, '@old_b');
  assert.equal(hydrated['spot-1'][1].userAvatar, 'https://example.com/b.jpg');
});

test('hydrateStatusIdentities and patchIdentityInStatuses sync statuses and replies', async () => {
  const statuses = [
    {
      id: 'st-1',
      userId: USER_A,
      handle: '@old_a',
      author: '@old_a',
      avatar: 'https://example.com/old-a.jpg',
      replies: [
        { id: 'rp-1', userId: USER_B, handle: '@old_b', author: '@old_b', avatar: 'https://example.com/old-b.jpg', text: 'Coming!' },
      ],
    },
  ];

  const hydrated = await hydrateStatusIdentities(statuses, async () => ({
    data: [
      { id: USER_A, username: 'new_a', avatar_url: 'https://example.com/new-a.jpg' },
      { id: USER_B, username: 'new_b', avatar_url: 'https://example.com/new-b.jpg' },
    ],
    error: null,
  }));

  assert.equal(hydrated[0].handle, '@new_a');
  assert.equal(hydrated[0].author, '@new_a');
  assert.equal(hydrated[0].avatar, 'https://example.com/new-a.jpg');
  assert.equal(hydrated[0].replies[0].handle, '@new_b');
  assert.equal(hydrated[0].replies[0].author, '@new_b');
  assert.equal(hydrated[0].replies[0].avatar, 'https://example.com/new-b.jpg');

  const patched = patchIdentityInStatuses(hydrated, USER_B, { handle: 'newer_b', avatar: 'https://example.com/newer-b.jpg' });
  assert.equal(patched.changed, true);
  assert.equal(patched.updated[0].replies[0].handle, '@newer_b');
  assert.equal(patched.updated[0].replies[0].author, '@newer_b');
  assert.equal(patched.updated[0].replies[0].avatar, 'https://example.com/newer-b.jpg');
});

test('applyLiveIdentitiesToSnapshot and applyLiveHandlesToMessages overwrite stale chat snapshots', () => {
  const profiles = new Map<string, LiveProfileIdentity>([
    [
      USER_A,
      { id: USER_A, username: 'alice_live', handle: '@alice_live', avatarUrl: 'https://example.com/alice-live.jpg', bio: null },
    ],
    [
      USER_C,
      { id: USER_C, username: 'cara_live', handle: '@cara_live', avatarUrl: 'https://example.com/cara-live.jpg', bio: null },
    ],
  ]);

  const convRows = [
    { id: 'c-dm', type: 'direct', last_message: 'hi' },
    { id: 'c-grp', type: 'group', name: 'Friday Plan', last_message: 'yo' },
  ];
  const memRows = [
    { conversation_id: 'c-dm', user_id: USER_B, user_handle: '@me', user_avatar: 'https://example.com/me.jpg' },
    { conversation_id: 'c-dm', user_id: USER_A, user_handle: '@alice_old', user_avatar: 'https://example.com/alice-old.jpg' },
    { conversation_id: 'c-grp', user_id: USER_B, user_handle: '@me', user_avatar: 'https://example.com/me.jpg' },
    { conversation_id: 'c-grp', user_id: USER_A, user_handle: '@alice_old', user_avatar: 'https://example.com/alice-old.jpg' },
    { conversation_id: 'c-grp', user_id: USER_C, user_handle: '@cara_old', user_avatar: 'https://example.com/cara-old.jpg' },
  ];
  const msgRows = [
    { id: 'm-1', conversation_id: 'c-dm', sender_id: USER_A, sender_handle: '@alice_old', kind: 'text', content: 'hey', created_at: '2026-12-01T10:00:00Z' },
    { id: 'm-2', conversation_id: 'c-dm', sender_id: USER_B, sender_handle: '@me', kind: 'text', content: 'hi', created_at: '2026-12-01T10:01:00Z' },
  ];
  const reqRows = [
    {
      id: 'req-1',
      from_user: USER_A,
      to_user: USER_B,
      from_handle: '@alice_old',
      from_avatar: 'https://example.com/alice-old.jpg',
      to_handle: '@me',
      to_avatar: 'https://example.com/me.jpg',
      status: 'pending',
      conversation_id: 'c-dm',
      created_at: '2026-12-01T09:00:00Z',
    },
  ];

  const snap = applyLiveIdentitiesToSnapshot(memRows, convRows, msgRows, reqRows, profiles, USER_B);

  const dm = snap.conversations.find((c) => c.id === 'c-dm')!;
  assert.equal(dm.name, '@alice_live');
  assert.equal(dm.avatar, 'https://example.com/alice-live.jpg');
  assert.equal((dm.messages[0] as any).senderHandle, '@alice_live');
  assert.equal((dm.messages[1] as any).senderHandle, undefined);
  assert.equal((dm as any).memberProfiles.find((m: any) => m.userId === USER_A).handle, '@alice_live');

  const grp = snap.conversations.find((c) => c.id === 'c-grp')!;
  assert.deepEqual(grp.members, ['@me', '@alice_live', '@cara_live']);

  assert.equal(snap.requests[0].fromHandle, '@alice_live');
  assert.equal(snap.requests[0].fromAvatar, 'https://example.com/alice-live.jpg');
  assert.equal(snap.requests[0].toHandle, '@me');

  // Direct message helper preserves own message untouched
  const standalone = [
    { id: 'x1', sender: 'them', senderId: USER_A, senderHandle: '@alice_old', text: 'yo', time: '10:00' } as unknown as ChatMessage,
    { id: 'x2', sender: 'me', senderId: USER_B, senderHandle: '@me_old', text: 'yo', time: '10:01' } as unknown as ChatMessage,
  ];
  const updatedMsgs = applyLiveHandlesToMessages(standalone, profiles, USER_B);
  assert.equal((updatedMsgs[0] as any).senderHandle, '@alice_live');
  assert.equal((updatedMsgs[1] as any).senderHandle, '@me_old');
});

test('hydrateAskIdentities stores bare username (no leading @) and live avatar', async () => {
  const asks = [
    { id: 'ask-1', user_id: USER_A, handle: 'old_alice', avatar: 'https://example.com/old.jpg', body: 'Coffee?' },
    { id: 'ask-2', user_id: USER_B, handle: 'old_bob', avatar: 'https://example.com/old-b.jpg', body: 'Run?' },
  ];

  const hydrated = await hydrateAskIdentities(asks, async () => ({
    data: [{ id: USER_A, username: '@live_alice', avatar_url: 'https://example.com/live.jpg' }],
    error: null,
  }));

  assert.equal(hydrated[0].handle, 'live_alice');
  assert.equal(hydrated[0].avatar, 'https://example.com/live.jpg');
  assert.equal(hydrated[1].handle, 'old_bob');
  assert.equal(hydrated[1].avatar, 'https://example.com/old-b.jpg');
});

test('source invariants wire live profile username synchronization across Radaa', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const cloudSync = read('src/lib/cloudSync.ts');
  const socials = read('src/lib/socialsCloud.ts');
  const useSocials = read('src/lib/useSocialsCloud.ts');
  const asks = read('src/lib/asks.ts');
  const spots = read('src/components/SpotsTab.tsx');
  const home = read('src/components/HomeTab.tsx');
  const modal = read('src/components/UserProfileModal.tsx');
  const app = read('src/App.tsx');

  const profileDir = read('src/lib/profileDirectory.ts');
  assert.ok(profileDir.includes("from('public_profiles').select('id, username, avatar_url, bio')"));
  assert.ok(profileDir.includes("from('public_profiles').select('id, username, avatar_url')"));
  assert.ok(!profileDir.includes("from('profiles')"));
  assert.ok(cloudSync.includes('hydrateOutingIdentities(formattedRaw)'));
  assert.ok(cloudSync.includes('hydrateReviewIdentities(out)'));
  assert.ok(cloudSync.includes('hydrateStatusIdentities(rawStatuses)'));
  assert.ok(cloudSync.includes("from('public_profiles').select('id, avatar_url').in('id', hostIds)"));
  assert.ok(cloudSync.includes("table: 'public_profiles'"));
  assert.ok(socials.includes('fetchLiveProfilesByIds(profileIds)'));
  assert.ok(socials.includes('fetchLiveProfilesByIds(senderIds)'));
  assert.ok(socials.includes("table: 'public_profiles'"));
  assert.ok(useSocials.includes('getKnownLiveProfile(row.sender_id)'));
  assert.ok(asks.includes('hydrateAskIdentities((data as Ask[]) || [])'));
  assert.ok(asks.includes('hydrateAskIdentities((data as AskReply[]) || [])'));
  assert.ok(spots.includes('hydrateReviewIdentities(revMap)'));
  assert.ok(home.includes('hydrateReviewIdentities(revMap)'));
  assert.ok(modal.includes('fetchLiveProfilesByIds([targetId])'));
  assert.ok(app.includes('cloud.patchIdentityInOutings(prev, uid, patch)'));
  assert.ok(app.includes('cloud.patchIdentityInStatuses(prev, uid, patch)'));
});
