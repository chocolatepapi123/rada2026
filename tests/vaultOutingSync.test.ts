import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildOutingVaultTicket,
  formatOutingVaultDateStr,
  isUserApprovedOutingParticipant,
  mergeOutingsIntoVaultTickets,
  outingVaultTicketId,
  stripLegacyOutingTickets,
} from '../src/lib/vaultOutingSync.ts';
import { applyRevokedAttendeeToOuting } from '../src/lib/outingManagement.ts';
import { doesEventMatchDay } from '../src/utils/calendarUtils.ts';
import { friendlyWhen, parseUnlockMessage, unlockMessageText } from '../src/lib/systemMessage.ts';
import type { OutingPlan, VaultTicket } from '../src/types.ts';

const HOST_ID = 'user-host-a';
const GUEST_B_ID = 'user-guest-b';
const GUEST_C_ID = 'user-guest-c';
const OTHER_ID = 'user-other-d';

function makeOuting(overrides: Partial<OutingPlan> = {}): OutingPlan {
  return {
    id: 'out-101',
    hostId: HOST_ID,
    hostName: '@host_a',
    hostHandle: '@host_a',
    hostAvatar: '',
    spotId: 'spot-1',
    spotTitle: 'Pallet Cafe Lavington',
    spotAddress: 'James Gichuru Rd, Lavington',
    date: '2026-12-20',
    time: '19:05',
    maxAttendees: 6,
    currentAttendeesCount: 1,
    description: 'Evening drinks & bites',
    accessType: 'open',
    status: 'active',
    attendees: [],
    ...overrides,
  };
}

test('Bug 1: host and approved/joined guests see the outing in Vault; pending, awaiting_payment, declined, and unrelated users do not', () => {
  const outing = makeOuting({
    attendees: [
      {
        id: 'att-b',
        outingId: 'out-101',
        userId: GUEST_B_ID,
        userName: '@guest_b',
        userHandle: '@guest_b',
        userAvatar: '',
        status: 'pending',
        requestedAt: '2026-12-01T10:00:00Z',
      },
      {
        id: 'att-c',
        outingId: 'out-101',
        userId: GUEST_C_ID,
        userName: '@guest_c',
        userHandle: '@guest_c',
        userAvatar: '',
        status: 'declined',
        requestedAt: '2026-12-01T10:05:00Z',
      },
      {
        id: 'att-d',
        outingId: 'out-101',
        userId: OTHER_ID,
        userName: '@other_d',
        userHandle: '@other_d',
        userAvatar: '',
        status: 'awaiting_payment',
        requestedAt: '2026-12-01T10:10:00Z',
      },
    ],
  });

  // Before approval: Host A sees it; Guest B (pending), C (declined), D (awaiting_payment), and unauthenticated guest do NOT
  assert.equal(isUserApprovedOutingParticipant(outing, HOST_ID), true);
  assert.equal(isUserApprovedOutingParticipant(outing, GUEST_B_ID), false);
  assert.equal(isUserApprovedOutingParticipant(outing, GUEST_C_ID), false);
  assert.equal(isUserApprovedOutingParticipant(outing, OTHER_ID), false);
  assert.equal(isUserApprovedOutingParticipant(outing, undefined), false);

  assert.equal(mergeOutingsIntoVaultTickets([], [outing], GUEST_B_ID).length, 0);
  assert.equal(mergeOutingsIntoVaultTickets([], [outing], HOST_ID).length, 1);

  // Host approves Guest B
  const approvedOuting: OutingPlan = {
    ...outing,
    attendees: outing.attendees!.map((a) =>
      a.userId === GUEST_B_ID ? { ...a, status: 'approved' } : a
    ),
  };

  const hostVault = mergeOutingsIntoVaultTickets([], [approvedOuting], HOST_ID);
  const guestBVault = mergeOutingsIntoVaultTickets([], [approvedOuting], GUEST_B_ID);

  assert.equal(hostVault.length, 1);
  assert.equal(guestBVault.length, 1);
  assert.equal(guestBVault[0].type, 'Vault Synced Outing');
  assert.equal(guestBVault[0].id, outingVaultTicketId('out-101'));
  assert.equal(guestBVault[0].title, 'Pallet Cafe Lavington');
  assert.equal(guestBVault[0].dateStr, 'Sun 20 Dec 2026 (7:05 PM)');

  // Pending / declined / unrelated / signed-out still cannot see it
  assert.equal(mergeOutingsIntoVaultTickets([], [approvedOuting], GUEST_C_ID).length, 0);
  assert.equal(mergeOutingsIntoVaultTickets([], [approvedOuting], OTHER_ID).length, 0);
  assert.equal(mergeOutingsIntoVaultTickets([], [approvedOuting], null).length, 0);
});

test('Bug 1: leaving or revoking approval removes outing from guest Vault while keeping host Vault intact; no duplicates on refresh', () => {
  const approvedOuting = makeOuting({
    attendees: [
      {
        id: 'att-b',
        outingId: 'out-101',
        userId: GUEST_B_ID,
        userName: '@guest_b',
        userHandle: '@guest_b',
        userAvatar: '',
        status: 'approved',
        requestedAt: '2026-12-01T10:00:00Z',
      },
    ],
  });

  // Personal date ticket + legacy stale outing copy that might exist in older saved user_data
  const personalTickets: VaultTicket[] = [
    {
      id: 'outing-out-101',
      title: 'Old Stale Title',
      dateStr: 'Mon 1 Jan 2026 (1:00 PM)',
      locationStr: 'Old Place',
      type: 'Vault Synced Outing',
    },
    {
      id: 'date-123',
      title: 'Date with @njeri @ Ankole',
      dateStr: '2026-12-22 (7:00 PM)',
      locationStr: 'Kilimani',
      type: 'Vault Synced Outing',
    },
  ];

  // Refresh / repeated merges do not duplicate outing or keep stale outing data
  const mergedGuestB = mergeOutingsIntoVaultTickets(
    personalTickets,
    [approvedOuting, approvedOuting],
    GUEST_B_ID
  );
  assert.equal(mergedGuestB.length, 2);
  assert.equal(mergedGuestB[0].id, 'outing-out-101');
  assert.equal(mergedGuestB[0].title, 'Pallet Cafe Lavington');
  assert.equal(mergedGuestB[1].id, 'date-123');

  // Revoking approval removes outing from Guest B's Vault, keeps Host A's Vault & Guest B's personal date ticket
  const revokedOuting = applyRevokedAttendeeToOuting(approvedOuting, GUEST_B_ID);
  const afterRevokeGuestB = mergeOutingsIntoVaultTickets(personalTickets, [revokedOuting], GUEST_B_ID);
  const afterRevokeHostA = mergeOutingsIntoVaultTickets([], [revokedOuting], HOST_ID);

  assert.equal(afterRevokeGuestB.some((t) => t.id === 'outing-out-101'), false);
  assert.equal(afterRevokeGuestB.some((t) => t.id === 'date-123'), true);
  assert.equal(afterRevokeHostA.length, 1);

  // Leaving (removing attendee row) removes outing from Guest B's Vault while host keeps theirs
  const leftOuting: OutingPlan = { ...approvedOuting, attendees: [] };
  assert.equal(mergeOutingsIntoVaultTickets(personalTickets, [leftOuting], GUEST_B_ID).length, 1);
  assert.equal(mergeOutingsIntoVaultTickets([], [leftOuting], HOST_ID).length, 1);

  // Persisted tickets strip legacy outing copies so revoked/old dates never come back from rada_user_data
  assert.deepEqual(
    stripLegacyOutingTickets(personalTickets).map((t) => t.id),
    ['date-123']
  );
});

test('Bug 1: strict userId isolation (matching handles never leak Vault entries across accounts)', () => {
  const outing = makeOuting({
    hostId: HOST_ID,
    hostHandle: '@amara',
    attendees: [
      {
        id: 'att-b',
        outingId: 'out-101',
        userId: GUEST_B_ID,
        userName: '@samehandle',
        userHandle: '@samehandle',
        userAvatar: '',
        status: 'approved',
        requestedAt: '2026-12-01T10:00:00Z',
      },
    ],
  });

  assert.equal(isUserApprovedOutingParticipant(outing, OTHER_ID), false);
  assert.equal(mergeOutingsIntoVaultTickets([], [outing], OTHER_ID).length, 0);
});

test('Bug 2: outing date/time edit updates Vault ticket and moves calendar activity dot cleanly without clock-minute false positives', () => {
  const initial = makeOuting({
    date: '2026-12-07',
    time: '19:05',
    attendees: [
      {
        id: 'att-b',
        outingId: 'out-101',
        userId: GUEST_B_ID,
        userName: '@guest_b',
        userHandle: '@guest_b',
        userAvatar: '',
        status: 'approved',
        requestedAt: '2026-12-01T10:00:00Z',
      },
    ],
  });

  const ticketBefore = buildOutingVaultTicket(initial);
  assert.equal(ticketBefore.dateStr, 'Mon 7 Dec 2026 (7:05 PM)');

  // Dot appears on Dec 7, and MUST NOT falsely appear on Dec 5 (from ":05") or Dec 20 (from "2026")
  assert.equal(doesEventMatchDay(ticketBefore.dateStr, 2026, 11, 7), true);
  assert.equal(doesEventMatchDay(ticketBefore.dateStr, 2026, 11, 5), false);
  assert.equal(doesEventMatchDay(ticketBefore.dateStr, 2026, 11, 20), false);

  // Host edits date & time to Dec 23 at 20:30
  const updated: OutingPlan = {
    ...initial,
    date: '2026-12-23',
    time: '20:30',
  };

  const hostVaultAfter = mergeOutingsIntoVaultTickets([], [updated], HOST_ID);
  const guestVaultAfter = mergeOutingsIntoVaultTickets([], [updated], GUEST_B_ID);

  assert.equal(hostVaultAfter[0].dateStr, 'Wed 23 Dec 2026 (8:30 PM)');
  assert.equal(guestVaultAfter[0].dateStr, 'Wed 23 Dec 2026 (8:30 PM)');

  // Calendar activity indicator moves from Dec 7 to Dec 23 for both accounts
  assert.equal(doesEventMatchDay(guestVaultAfter[0].dateStr, 2026, 11, 7), false);
  assert.equal(doesEventMatchDay(guestVaultAfter[0].dateStr, 2026, 11, 23), true);
  assert.equal(doesEventMatchDay(guestVaultAfter[0].dateStr, 2026, 11, 30), false);

  // ISO strings are also matched strictly without year/day confusion
  assert.equal(doesEventMatchDay('2026-12-23 (8:30 PM)', 2026, 11, 23), true);
  assert.equal(doesEventMatchDay('2026-12-23 (8:30 PM)', 2026, 11, 20), false);
});

test('Bug 2: group chat unlock message parser + friendlyWhen keep outing chat metadata fresh without duplicate messages', () => {
  const oldSystemText = unlockMessageText('Pallet Cafe Lavington', '2026-12-07', '19:05', '@host_a');
  const parsed = parseUnlockMessage(oldSystemText);
  assert.ok(parsed);
  assert.equal(parsed.title, 'Pallet Cafe Lavington');
  assert.equal(friendlyWhen('2026-12-23', '20:30'), 'Wed 23 Dec, 8:30 PM');
  assert.equal(formatOutingVaultDateStr('2026-12-23', '20:30'), 'Wed 23 Dec 2026 (8:30 PM)');
});

test('Chat media picker & App/SocialsTab integration invariants', () => {
  const socialsSrc = readFileSync(new URL('../src/components/SocialsTab.tsx', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

  // Single Camera media picker accepting images and videos only (no Paperclip button)
  assert.equal(socialsSrc.includes('accept="image/*,video/*"'), true);
  assert.equal(socialsSrc.includes('<Paperclip'), false);
  assert.equal(socialsSrc.includes('audioFileInputRef'), false);
  assert.equal(socialsSrc.includes('videoFileInputRef'), false);

  // App wires Vault & Socials to live outings source of truth
  assert.equal(appSrc.includes('tickets={vaultTickets}'), true);
  assert.equal(appSrc.includes('outings={allOutings}'), true);
});
