import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyRevokedAttendeeToOuting,
  buildUpdateOutingPayload,
  executeDeleteOuting,
  executeRevokeOutingAttendee,
  executeUpdateOuting,
  isOutingHost,
  mapUpdatedOutingResponse,
  normalizeOutingTags,
} from '../src/lib/outingManagement.ts';
import type { OutingPlan, SpotItem } from '../src/types.ts';

function walkSrc(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkSrc(full));
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

const sampleOuting: OutingPlan = {
  id: 'outing-uuid-1',
  hostId: '11111111-1111-4111-8111-111111111111',
  hostName: '@amara',
  hostAvatar: 'https://cdn.example.com/amara.jpg',
  hostHandle: '@amara',
  isHostVerified: true,
  spotId: 'spot-uuid-10',
  spotTitle: 'Alchemist Bar',
  spotAddress: 'Parklands Road, Westlands',
  spotImage: 'https://cdn.example.com/alchemist.jpg',
  spotCategory: 'clubs_lounges',
  date: '2026-12-20',
  time: '19:00',
  maxAttendees: 8,
  currentAttendeesCount: 3,
  description: 'Sundowner DJ set and woodfired pizza.',
  accessType: 'open',
  tags: ['Music', 'Afterwork'],
  status: 'active',
  createdAt: '2026-12-01T10:00:00Z',
  attendees: [
    {
      id: 'att-row-1',
      outingId: 'outing-uuid-1',
      userId: '22222222-2222-4222-8222-222222222222',
      userName: '@kamau',
      userAvatar: 'https://cdn.example.com/kamau.jpg',
      userHandle: '@kamau',
      status: 'approved',
      requestedAt: '2026-12-02T10:00:00Z',
    },
    {
      id: 'att-row-2',
      outingId: 'outing-uuid-1',
      userId: '33333333-3333-4333-8333-333333333333',
      userName: '@zuri',
      userAvatar: 'https://cdn.example.com/zuri.jpg',
      userHandle: '@zuri',
      status: 'joined',
      requestedAt: '2026-12-03T10:00:00Z',
    },
    {
      id: 'att-row-3',
      outingId: 'outing-uuid-1',
      userId: '44444444-4444-4444-8444-444444444444',
      userName: '@nia',
      userAvatar: 'https://cdn.example.com/nia.jpg',
      userHandle: '@nia',
      status: 'pending',
      requestedAt: '2026-12-04T10:00:00Z',
    },
  ],
};

test('isOutingHost strictly compares outing.hostId === currentUserId and never falls back to handles', () => {
  assert.equal(isOutingHost(sampleOuting, '11111111-1111-4111-8111-111111111111'), true);
  assert.equal(
    isOutingHost({ hostId: 'other-user', hostHandle: '@amara' } as OutingPlan, '11111111-1111-4111-8111-111111111111'),
    false
  );
  assert.equal(isOutingHost(sampleOuting, null), false);
  assert.equal(isOutingHost(sampleOuting, ''), false);
  assert.equal(isOutingHost({ hostId: '' }, '11111111-1111-4111-8111-111111111111'), false);
});

test('buildUpdateOutingPayload sends only changed fields and omits unchanged fields', () => {
  const unchanged = buildUpdateOutingPayload(sampleOuting, {
    date: '2026-12-20',
    time: '19:00',
    description: '  Sundowner DJ set and woodfired pizza. ',
    maxAttendees: 8,
    spotId: 'spot-uuid-10',
    tags: ['Music', 'Afterwork'],
  });
  assert.equal(unchanged, null);

  const partial = buildUpdateOutingPayload(sampleOuting, {
    date: '2026-12-21',
    time: '19:00',
    description: 'Updated vibe note',
    maxAttendees: 8,
    spotId: 'spot-uuid-10',
    tags: ['Music', 'Afterwork'],
  });
  assert.deepEqual(partial, {
    p_outing: 'outing-uuid-1',
    p_date: '2026-12-21',
    p_description: 'Updated vibe note',
  });
  assert.equal('p_time' in partial!, false);
  assert.equal('p_max_attendees' in partial!, false);
  assert.equal('p_spot_id' in partial!, false);
  assert.equal('p_tags' in partial!, false);

  const clearedTags = buildUpdateOutingPayload(sampleOuting, {
    tags: [],
  });
  assert.deepEqual(clearedTags, {
    p_outing: 'outing-uuid-1',
    p_tags: [],
  });

  assert.deepEqual(normalizeOutingTags([' Chill ', 'All Plans', 'chill', 'Music']), ['Chill', 'Music']);
});

test('mapUpdatedOutingResponse merges returned RPC data while preserving attendees and host metadata', () => {
  const newSpot: SpotItem = {
    id: 'spot-uuid-99',
    title: 'K1 Klubhouse',
    category: 'clubs_lounges',
    neighborhood: 'Parklands',
    address: 'Ojijo Rd, Parklands',
    price: '$$',
    rating: '4.6',
    reviewCount: 40,
    img: 'https://cdn.example.com/k1.jpg',
    hasCoords: true,
    lat: -1.26,
    lng: 36.81,
    reviews: [],
  };

  const updated = mapUpdatedOutingResponse(
    [
      {
        id: 'outing-uuid-1',
        date: '2026-12-24',
        time: '20:30',
        description: 'Christmas Eve hangout at K1',
        max_attendees: 12,
        spot_id: 'spot-uuid-99',
        tags: ['Music', 'Date Spot'],
      },
    ],
    sampleOuting,
    newSpot,
    {
      date: '2026-12-24',
      time: '20:30',
      description: 'Christmas Eve hangout at K1',
      maxAttendees: 12,
      spotId: 'spot-uuid-99',
      tags: ['Music', 'Date Spot'],
    }
  );

  assert.equal(updated.date, '2026-12-24');
  assert.equal(updated.time, '20:30');
  assert.equal(updated.description, 'Christmas Eve hangout at K1');
  assert.equal(updated.maxAttendees, 12);
  assert.equal(updated.spotId, 'spot-uuid-99');
  assert.equal(updated.spotTitle, 'K1 Klubhouse');
  assert.equal(updated.spotAddress, 'Ojijo Rd, Parklands');
  assert.equal(updated.spotImage, 'https://cdn.example.com/k1.jpg');
  assert.deepEqual(updated.tags, ['Music', 'Date Spot']);
  assert.equal(updated.hostId, sampleOuting.hostId);
  assert.equal(updated.attendees.length, 3);
  assert.equal(updated.currentAttendeesCount, 3);
});

test('applyRevokedAttendeeToOuting sets attendee back to pending and recalculates participant count', () => {
  const afterRevoke = applyRevokedAttendeeToOuting(
    sampleOuting,
    '22222222-2222-4222-8222-222222222222'
  );
  const revokedAtt = afterRevoke.attendees.find(
    (a) => a.userId === '22222222-2222-4222-8222-222222222222'
  );
  assert.equal(revokedAtt?.status, 'pending');
  assert.equal(revokedAtt?.payBy, null);
  assert.equal(afterRevoke.currentAttendeesCount, 2); // host + @zuri
});

test('RPC executors call exact Supabase RPC names and arguments and propagate errors', async () => {
  const calls: Array<{ fn: string; params: Record<string, any> }> = [];
  const client = {
    rpc: async (fn: string, params: Record<string, any>) => {
      calls.push({ fn, params });
      return { data: { ok: true }, error: null };
    },
  };

  await executeRevokeOutingAttendee(
    client,
    'outing-uuid-1',
    '22222222-2222-4222-8222-222222222222'
  );
  await executeUpdateOuting(client, {
    p_outing: 'outing-uuid-1',
    p_date: '2026-12-25',
    p_description: 'Updated description',
  });
  await executeDeleteOuting(client, 'outing-uuid-1');

  assert.deepEqual(calls, [
    {
      fn: 'revoke_outing_attendee',
      params: {
        p_outing: 'outing-uuid-1',
        p_user: '22222222-2222-4222-8222-222222222222',
      },
    },
    {
      fn: 'update_outing',
      params: {
        p_outing: 'outing-uuid-1',
        p_date: '2026-12-25',
        p_description: 'Updated description',
      },
    },
    {
      fn: 'delete_outing',
      params: {
        p_outing: 'outing-uuid-1',
      },
    },
  ]);

  await assert.rejects(
    executeDeleteOuting(
      {
        rpc: async () => ({
          data: null,
          error: { message: 'Cannot delete outing with active tickets or promotions.' },
        }),
      },
      'outing-uuid-1'
    ),
    /Cannot delete outing with active tickets or promotions\./
  );

  await assert.rejects(
    executeRevokeOutingAttendee(
      {
        rpc: async () => ({
          data: null,
          error: { message: 'Only the host can revoke approvals.' },
        }),
      },
      'outing-uuid-1',
      '22222222-2222-4222-8222-222222222222'
    ),
    /Only the host can revoke approvals\./
  );
});

test('Outings UI wiring checks hostId ownership, revoke/edit/delete confirmations, double-submit guard, and forbids direct outing mutations', () => {
  const outingsTabSrc = readFileSync('src/components/OutingsTab.tsx', 'utf8');
  const cloudSyncSrc = readFileSync('src/lib/cloudSync.ts', 'utf8');
  const appSrc = readFileSync('src/App.tsx', 'utf8');

  assert.equal(outingsTabSrc.includes('isOutingHost(plan, currentUserId)'), true);
  assert.equal(outingsTabSrc.includes('plan.hostHandle === currentUserProfile.handle'), false);
  assert.equal(outingsTabSrc.includes('Revoke approval'), true);
  assert.equal(outingsTabSrc.includes('Revoke approval?'), true);
  assert.equal(
    outingsTabSrc.includes('onRevokeAttendee(revokeTarget.outing.id, revokeTarget.attendee.userId)'),
    true
  );
  assert.equal(outingsTabSrc.includes('Delete outing?'), true);
  assert.equal(outingsTabSrc.includes('submittingRef.current || isSubmitting'), true);

  assert.equal(cloudSyncSrc.includes('executeRevokeOutingAttendee'), true);
  assert.equal(cloudSyncSrc.includes('executeUpdateOuting'), true);
  assert.equal(cloudSyncSrc.includes('executeDeleteOuting'), true);

  assert.equal(appSrc.includes('cloud.revokeOutingAttendee'), true);
  assert.equal(appSrc.includes('cloud.updateOuting'), true);
  assert.equal(appSrc.includes('cloud.deleteOuting'), true);

  for (const file of walkSrc('src')) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      /\.from\(\s*['"]outings['"]\s*\)\s*\.(delete|update)\(/.test(content),
      false,
      `Found forbidden direct outings table delete/update in ${file}`
    );
  }
});
