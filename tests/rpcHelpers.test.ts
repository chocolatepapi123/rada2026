import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrackableSpotId } from '../src/lib/trendingRpc.ts';
import {
  extractSpotUuid,
  formatHangoutRpcError,
  isRadaaSpotId,
} from '../src/lib/spotHangouts.ts';
import { addDaysIso, fmtIsoDate, isoDow } from '../src/lib/yourNextMove.ts';

test('isTrackableSpotId and isRadaaSpotId accept UUIDs and unclaimed-UUIDs only', () => {
  const rawUuid = '123e4567-e89b-12d3-a456-426614174000';
  const legacyId = `unclaimed-${rawUuid}`;

  assert.equal(isTrackableSpotId(rawUuid), true);
  assert.equal(isTrackableSpotId(legacyId), true);
  assert.equal(isRadaaSpotId(rawUuid), true);
  assert.equal(isRadaaSpotId(legacyId), true);

  assert.equal(isTrackableSpotId('google-ChIJ123'), false);
  assert.equal(isTrackableSpotId('spot-12'), false);
  assert.equal(isRadaaSpotId(''), false);
  assert.equal(isRadaaSpotId(null), false);
});

test('extractSpotUuid strips unclaimed- prefix', () => {
  const rawUuid = '123e4567-e89b-12d3-a456-426614174000';
  assert.equal(extractSpotUuid(`unclaimed-${rawUuid}`), rawUuid);
  assert.equal(extractSpotUuid(rawUuid), rawUuid);
});

test('formatHangoutRpcError maps Postgres error codes cleanly', () => {
  assert.equal(formatHangoutRpcError({ code: '28000', message: 'auth required' }), 'Please sign in to continue.');
  assert.equal(formatHangoutRpcError({ code: '42501', message: 'Only the host can delete this hangout' }), 'Only the host can delete this hangout');
  assert.equal(formatHangoutRpcError({ code: 'P0002', message: '' }), 'This hangout is no longer available.');
  assert.equal(formatHangoutRpcError({ code: '54000', message: 'Limit exceeded' }), 'Limit exceeded');
  assert.equal(formatHangoutRpcError({ code: '22023', message: 'Bad date' }), 'Bad date');
});

test('Your Next Move date helpers follow ISO Mon=1..Sun=7 and UTC arithmetic', () => {
  // 2026-11-30 is Monday, 2026-12-05 is Saturday, 2026-12-06 is Sunday
  assert.equal(isoDow('2026-11-30'), 1);
  assert.equal(isoDow('2026-12-05'), 6);
  assert.equal(isoDow('2026-12-06'), 7);
  assert.equal(addDaysIso('2026-11-30', 6), '2026-12-06');
  assert.equal(addDaysIso('2026-11-30', -7), '2026-11-23');
  assert.match(fmtIsoDate('2026-12-05'), /5 Dec 2026/);
});
