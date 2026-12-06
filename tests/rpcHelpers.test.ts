import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrackableSpotId } from '../src/lib/trendingRpc.ts';
import {
  extractSpotUuid,
  formatHangoutRpcError,
  isRadaaSpotId,
} from '../src/lib/spotHangouts.ts';
import {
  addDaysIso,
  fmtIsoDate,
  isoDow,
  normalizeYnmWeekData,
  parseYnmPublishError,
  resolveYnmWeekStatus,
} from '../src/lib/yourNextMove.ts';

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

test('normalizeYnmWeekData does not fabricate validation failure when backend omits status/validation', () => {
  const normalized = normalizeYnmWeekData({
    days: [{ dow: 1, collections: [{ id: 'c1', title: 'Date Spots' }] }],
  });
  assert.equal(normalized.status, undefined);
  assert.equal(normalized.validation, undefined);
  assert.equal(normalized.days.length, 7);
  assert.equal(normalized.days[0].collections.length, 1);
  assert.equal(normalized.days[6].collections.length, 0);
});

test('resolveYnmWeekStatus falls back safely to overview weeks and collection presence', () => {
  const overview = {
    today: '2026-12-06',
    current_week_start: '2026-11-30',
    weeks: [
      { week_start: '2026-11-30', status: 'published' as const, collections: 35, published_at: '2026-11-29T12:00:00Z' },
      { week_start: '2026-12-07', status: 'draft' as const, collections: 10, published_at: null },
    ],
  };

  assert.equal(
    resolveYnmWeekStatus({ days: [] }, overview, '2026-11-30'),
    'published'
  );
  assert.equal(
    resolveYnmWeekStatus({ days: [] }, overview, '2026-12-07'),
    'draft'
  );
  assert.equal(
    resolveYnmWeekStatus({ status: 'published', days: [] }, overview, '2026-12-14'),
    'published'
  );
  assert.equal(
    resolveYnmWeekStatus(
      { days: [{ dow: 1, collections: [{ id: 'x' } as any] }] },
      overview,
      '2026-12-14'
    ),
    'draft'
  );
  assert.equal(
    resolveYnmWeekStatus({ days: [] }, overview, '2026-12-21'),
    'none'
  );
});

test('parseYnmPublishError extracts multi-line validation messages', () => {
  assert.deepEqual(
    parseYnmPublishError(new Error('Monday needs 5 collections\nTuesday has inactive spot')),
    ['Monday needs 5 collections', 'Tuesday has inactive spot']
  );
});

test('AdminYourNextMovePanel removes cover image field and never blocks Publish Week on frontend validation', () => {
  const src = readFileSync('src/components/AdminYourNextMovePanel.tsx', 'utf8');
  assert.equal(/Cover image URL/i.test(src), false);
  assert.equal(/!validation\.ok/.test(src), false);
  assert.match(src, /p_cover_image:\s*null/);
  assert.match(src, /Publish Week/);
  assert.match(src, /Unpublish Week/);
  assert.match(src, /#FD550A/);
});
