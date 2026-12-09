import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { OutingAttendee, OutingPlan } from '../src/types.ts';
import {
  applyOptimisticAttendeeStatus,
  applyOptimisticJoinRequest,
  formatOutingActionError,
  restoreOutingsCache,
  rollbackAttendeeStatusUpdate,
  rollbackOutingSnapshot,
  writeOptimisticOutingsCache,
  type StorageLike,
} from '../src/lib/outingBlocking.ts';

function makeStorage(initial: Record<string, string> = {}): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

function makeOuting(attendees: OutingAttendee[] = []): OutingPlan {
  const confirmed = attendees.filter((a) => a.status === 'joined' || a.status === 'approved').length + 1;
  return {
    id: 'outing-1',
    hostId: 'host-1',
    hostName: '@host',
    hostAvatar: '',
    hostHandle: '@host',
    spotId: 'spot-1',
    spotTitle: 'Alchemist',
    spotAddress: 'Westlands',
    spotImage: '',
    spotCategory: 'clubs_lounges',
    date: '2026-12-20',
    time: '19:00',
    maxAttendees: 5,
    currentAttendeesCount: confirmed,
    description: 'Drinks',
    accessType: 'open',
    status: 'active',
    createdAt: '2026-12-01T10:00:00Z',
    attendees,
  };
}

test('formatOutingActionError preserves exact server error messages and falls back only when empty', () => {
  assert.equal(
    formatOutingActionError('You cannot join this outing', "Your request couldn't be sent. Please try again."),
    'You cannot join this outing'
  );
  assert.equal(
    formatOutingActionError({ message: '  You cannot approve this member  ' }, 'Fallback'),
    'You cannot approve this member'
  );
  assert.equal(
    formatOutingActionError('   ', "Couldn't join the waitlist. Please try again."),
    "Couldn't join the waitlist. Please try again."
  );
  assert.equal(
    formatOutingActionError(null, 'Fallback message'),
    'Fallback message'
  );
});

test('join request rollback removes failed pending entry and restores exact prior attendee state and count', () => {
  // Case A: guest had no prior attendee row
  const existingApproved: OutingAttendee = {
    id: 'att-approved',
    outingId: 'outing-1',
    userId: 'user-2',
    userName: '@zuri',
    userAvatar: '',
    userHandle: '@zuri',
    status: 'approved',
    requestedAt: '2026-12-02T10:00:00Z',
  };
  const baseOuting = makeOuting([existingApproved]);
  const newReq: OutingAttendee = {
    id: 'att-new',
    outingId: 'outing-1',
    userId: 'user-blocked',
    userName: '@blocked',
    userAvatar: '',
    userHandle: '@blocked',
    status: 'pending',
    requestedAt: '2026-12-09T10:00:00Z',
  };

  const optA = applyOptimisticJoinRequest([baseOuting], 'outing-1', newReq);
  assert.equal(optA.updated[0].attendees.length, 2);
  assert.ok(optA.updated[0].attendees.some((a) => a.id === 'att-new' && a.status === 'pending'));

  const rolledA = rollbackOutingSnapshot(optA.updated, 'outing-1', optA.previousOuting, newReq.id);
  assert.equal(rolledA[0].attendees.length, 1);
  assert.ok(!rolledA[0].attendees.some((a) => a.userId === 'user-blocked'));
  assert.equal(rolledA[0].currentAttendeesCount, 2);

  // Case B: guest previously had a declined row — must restore declined row, not delete it or leave pending
  const priorDeclined: OutingAttendee = {
    id: 'att-old-declined',
    outingId: 'outing-1',
    userId: 'user-3',
    userName: '@kamau',
    userAvatar: '',
    userHandle: '@kamau',
    status: 'declined',
    requestedAt: '2026-12-03T10:00:00Z',
  };
  const outingWithDeclined = makeOuting([existingApproved, priorDeclined]);
  const retryReq: OutingAttendee = {
    ...priorDeclined,
    id: 'att-retry',
    status: 'pending',
    requestedAt: '2026-12-09T11:00:00Z',
  };

  const optB = applyOptimisticJoinRequest([outingWithDeclined], 'outing-1', retryReq);
  assert.equal(optB.updated[0].attendees.find((a) => a.userId === 'user-3')?.status, 'pending');

  const rolledB = rollbackOutingSnapshot(optB.updated, 'outing-1', optB.previousOuting, retryReq.id);
  assert.equal(rolledB[0].attendees.length, 2);
  const restoredUser3 = rolledB[0].attendees.find((a) => a.userId === 'user-3');
  assert.equal(restoredUser3?.id, 'att-old-declined');
  assert.equal(restoredUser3?.status, 'declined');
  assert.equal(rolledB[0].currentAttendeesCount, 2);
});

test('host approval/decline rollback restores exact previous attendee status and count (never hardcodes pending)', () => {
  const pendingGuest: OutingAttendee = {
    id: 'att-pending',
    outingId: 'outing-1',
    userId: 'user-p',
    userName: '@pending',
    userAvatar: '',
    userHandle: '@pending',
    status: 'pending',
    requestedAt: '2026-12-04T10:00:00Z',
  };
  const previouslyDeclinedGuest: OutingAttendee = {
    id: 'att-declined',
    outingId: 'outing-1',
    userId: 'user-d',
    userName: '@declined',
    userAvatar: '',
    userHandle: '@declined',
    status: 'declined',
    requestedAt: '2026-12-04T11:00:00Z',
  };
  const outing = makeOuting([pendingGuest, previouslyDeclinedGuest]);
  assert.equal(outing.currentAttendeesCount, 1);

  // Failed approval of pending guest -> reverts status to 'pending' and count back to 1
  const opt1 = applyOptimisticAttendeeStatus([outing], 'outing-1', 'att-pending', 'approved');
  assert.equal(opt1.updated[0].attendees[0].status, 'approved');
  assert.equal(opt1.updated[0].currentAttendeesCount, 2);

  const rolled1 = rollbackAttendeeStatusUpdate(
    opt1.updated,
    'outing-1',
    'att-pending',
    opt1.previousAttendee,
    opt1.previousOuting
  );
  assert.equal(rolled1[0].attendees[0].status, 'pending');
  assert.equal(rolled1[0].currentAttendeesCount, 1);

  // Failed approval of previously declined guest -> restores 'declined', NOT 'pending'
  const opt2 = applyOptimisticAttendeeStatus([outing], 'outing-1', 'att-declined', 'approved');
  assert.equal(opt2.updated[0].attendees[1].status, 'approved');
  assert.equal(opt2.updated[0].currentAttendeesCount, 2);

  const rolled2 = rollbackAttendeeStatusUpdate(
    opt2.updated,
    'outing-1',
    'att-declined',
    opt2.previousAttendee,
    opt2.previousOuting
  );
  assert.equal(rolled2[0].attendees[1].status, 'declined');
  assert.equal(rolled2[0].currentAttendeesCount, 1);

  // Fallback path (without previousOuting snapshot) also restores exact previousAttendee status & count
  const rolledNoOutingSnap = rollbackAttendeeStatusUpdate(
    opt2.updated,
    'outing-1',
    'att-declined',
    opt2.previousAttendee
  );
  assert.equal(rolledNoOutingSnap[0].attendees[1].status, 'declined');
  assert.equal(rolledNoOutingSnap[0].currentAttendeesCount, 1);
});

test('localStorage outings cache snapshot and restore reverts optimistic join and approval writes on error', () => {
  const initialOuting = makeOuting([
    {
      id: 'att-1',
      outingId: 'outing-1',
      userId: 'user-1',
      userName: '@one',
      userAvatar: '',
      userHandle: '@one',
      status: 'pending',
      requestedAt: '2026-12-05T10:00:00Z',
    },
  ]);
  const initialJson = JSON.stringify([initialOuting]);
  const storage = makeStorage({ rada_outings_cache: initialJson });

  const prevRaw = writeOptimisticOutingsCache(storage, 'rada_outings_cache', (list) =>
    applyOptimisticJoinRequest(list, 'outing-1', {
      id: 'att-2',
      outingId: 'outing-1',
      userId: 'user-2',
      userName: '@two',
      userAvatar: '',
      userHandle: '@two',
      status: 'pending',
      requestedAt: '2026-12-06T10:00:00Z',
    }).updated
  );
  assert.notEqual(storage.getItem('rada_outings_cache'), initialJson);

  restoreOutingsCache(storage, 'rada_outings_cache', prevRaw);
  assert.equal(storage.getItem('rada_outings_cache'), initialJson);

  // When cache was initially empty, restore removes key
  const emptyStorage = makeStorage();
  const prevEmpty = writeOptimisticOutingsCache(emptyStorage, 'rada_outings_cache', (l) => l);
  assert.equal(prevEmpty, null);
  emptyStorage.setItem('rada_outings_cache', 'stale');
  restoreOutingsCache(emptyStorage, 'rada_outings_cache', prevEmpty);
  assert.equal(emptyStorage.getItem('rada_outings_cache'), null);
});

test('cloudSync, App, OutingsTab, and OutingExtras wire exact server error display and rollback', () => {
  const root = process.cwd();
  const cloudSrc = fs.readFileSync(path.join(root, 'src/lib/cloudSync.ts'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const tabSrc = fs.readFileSync(path.join(root, 'src/components/OutingsTab.tsx'), 'utf8');
  const extrasSrc = fs.readFileSync(path.join(root, 'src/components/OutingExtras.tsx'), 'utf8');

  // cloudSync restores OUTINGS_LOCAL_KEY on requestJoinOuting & updateOutingAttendeeStatus failure
  assert.ok(cloudSrc.includes('restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw)'));
  assert.ok(cloudSrc.includes('return { error: error.message, attendee }'));
  assert.ok(cloudSrc.includes('return { error: error.message }'));

  // App.tsx no longer masks server errors with generic strings in handleRequestJoin / handleUpdateAttendeeStatus
  assert.ok(!appSrc.includes('showToast("Your request couldn\'t be sent. Please try again.", { type: \'error\' })'));
  assert.ok(!appSrc.includes('showToast("That request couldn\'t be updated. Please try again.", { type: \'error\' })'));
  assert.ok(appSrc.includes('rollbackOutingSnapshot(prev, outingId, previousOuting, attendee.id)'));
  assert.ok(appSrc.includes('rollbackAttendeeStatusUpdate('));
  assert.ok(appSrc.includes('formatOutingActionError(res.error,'));
  assert.ok(appSrc.includes('formatOutingActionError(upd.error,'));

  // OutingsTab does not unconditionally show success toast if onRequestJoin fails
  assert.ok(tabSrc.includes('const result = await onRequestJoin(plan.id, newAttendee);'));
  assert.ok(tabSrc.includes('if (result === false) requested = false;'));
  assert.ok(tabSrc.includes('if (requested) {'));
  assert.ok(tabSrc.includes('<WaitlistButton outingId={String(plan.id)} onError={(msg) => showToast(msg, { type: \'error\' })} />'));

  // OutingExtras surfaces waitlist join & leave errors clearly
  assert.ok(extrasSrc.includes("supabase.rpc('join_outing_waitlist'"));
  assert.ok(extrasSrc.includes("supabase.rpc('leave_outing_waitlist'"));
  assert.ok(extrasSrc.includes('role="alert"'));
  assert.ok(extrasSrc.includes('onError?.(msg)'));
});
