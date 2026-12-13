import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  _getYnmPublicCacheForTest,
  _setYnmPublicCacheForTest,
  addDaysIso,
  adminYnmPublishDay,
  adminYnmUnpublishDay,
  computeYnmDayStatus,
  emitYourNextMoveUpdated,
  filterPublicYnmResponse,
  invalidateYourNextMoveCache,
  nairobiTodayIso,
  normalizeYnmWeekData,
  resolveYnmWeekStatus,
  type YnmAdminCollection,
  type YnmAdminDay,
  type YnmResponse,
} from '../src/lib/yourNextMove.ts';

function makeCollection(pos: number, spotCount = 2, isActive = true): YnmAdminCollection {
  return {
    id: `col-${pos}`,
    dow: 1,
    position: pos,
    title: `Collection ${pos}`,
    description: `Desc ${pos}`,
    categories: ['Restaurants'],
    cover_image: null,
    is_active: isActive,
    auto_fill: true,
    max_spots: 12,
    image: '',
    manual_spots: [],
    spots: Array.from({ length: spotCount }, (_, i) => ({
      id: `spot-${pos}-${i}`,
      name: `Spot ${pos}-${i}`,
      rating: 4.5,
      source: 'manual' as const,
      address: 'Westlands',
      category: 'Restaurants',
      thumbnail: '',
      neighborhood: 'Westlands',
      reviews_count: 10,
    })),
  };
}

function makeCompleteDay(dow: number, overrides: Partial<YnmAdminDay> = {}): YnmAdminDay {
  return {
    dow,
    collections: [1, 2, 3, 4, 5].map((pos) => ({ ...makeCollection(pos), dow, id: `d${dow}-c${pos}` })),
    ...overrides,
  };
}

test('computeYnmDayStatus distinguishes Published, Draft, and Incomplete using Africa/Nairobi dates', () => {
  const weekStart = '2026-12-07'; // Monday

  const incomplete = computeYnmDayStatus(
    { dow: 2, collections: [makeCollection(1), makeCollection(2)] },
    2,
    weekStart,
  );
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.published, false);
  assert.equal(incomplete.is_complete, false);
  assert.equal(incomplete.date, '2026-12-08');
  assert.match(incomplete.problems[0], /Tuesday needs 5 collections \(2\/5\)/);

  const emptySpotCol = makeCompleteDay(3);
  emptySpotCol.collections[2] = makeCollection(3, 0, true);
  const missingSpots = computeYnmDayStatus(emptySpotCol, 3, weekStart);
  assert.equal(missingSpots.status, 'incomplete');
  assert.equal(missingSpots.is_complete, false);
  assert.match(missingSpots.problems[0], /has no active spots/);

  const draft = computeYnmDayStatus(makeCompleteDay(4), 4, weekStart);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.published, false);
  assert.equal(draft.is_complete, true);
  assert.equal(draft.date, '2026-12-10');

  const published = computeYnmDayStatus(
    makeCompleteDay(1, { is_published: true, published_at: '2026-12-07T06:00:00Z' }),
    1,
    weekStart,
  );
  assert.equal(published.status, 'published');
  assert.equal(published.published, true);
  assert.equal(published.date, '2026-12-07');
  assert.equal(published.published_at, '2026-12-07T06:00:00Z');
});

test('publishing Monday leaves Tuesday–Sunday as drafts/incomplete; unpublishing one day keeps others live', () => {
  const weekStart = '2026-12-07';
  const normalized = normalizeYnmWeekData({
    status: 'draft',
    day_publishing_supported: true,
    days: [
      makeCompleteDay(1, { status: 'published', is_published: true, published_at: '2026-12-07T08:00:00Z' }),
      makeCompleteDay(2, { status: 'draft', is_published: false }),
      makeCompleteDay(3, { status: 'draft', is_published: false }),
      makeCompleteDay(4, { status: 'draft', is_published: false }),
      makeCompleteDay(5, { status: 'draft', is_published: false }),
      { dow: 6, collections: [makeCollection(1)] },
      { dow: 7, collections: [] },
    ],
  });

  const statuses = [1, 2, 3, 4, 5, 6, 7].map((dow) =>
    computeYnmDayStatus(normalized.days.find((d) => d.dow === dow), dow, weekStart),
  );

  assert.equal(statuses[0].status, 'published');
  assert.deepEqual(
    statuses.slice(1, 5).map((s) => s.status),
    ['draft', 'draft', 'draft', 'draft'],
  );
  assert.deepEqual(
    statuses.slice(5).map((s) => s.status),
    ['incomplete', 'incomplete'],
  );

  // Publish Wednesday, then unpublish Monday — Wednesday remains published
  const monUnpub = computeYnmDayStatus({ ...normalized.days[0], status: 'draft', is_published: false }, 1, weekStart);
  const wedPub = computeYnmDayStatus({ ...normalized.days[2], status: 'published', is_published: true }, 3, weekStart);
  assert.equal(monUnpub.status, 'draft');
  assert.equal(wedPub.status, 'published');
});

test('filterPublicYnmResponse never exposes draft, incomplete, or unpublished day payloads', () => {
  const sampleCollections = [
    {
      id: 'c1',
      position: 1,
      title: 'Draft Only Collection',
      description: 'Should never leak',
      categories: ['Cafes'],
      image: '',
      spots: [],
    },
  ];
  const base: YnmResponse = {
    date: '2026-12-08',
    weekday: 2,
    week_start: '2026-12-07',
    source: 'schedule',
    is_fallback: false,
    content_week: '2026-12-07',
    collections: sampleCollections,
  };

  assert.equal(filterPublicYnmResponse({ ...base, day_status: 'draft' })?.collections.length, 0);
  assert.equal(filterPublicYnmResponse({ ...base, day_status: 'incomplete' })?.collections.length, 0);
  assert.equal(filterPublicYnmResponse({ ...base, day_status: 'unpublished' })?.collections.length, 0);
  assert.equal(filterPublicYnmResponse({ ...base, day_status: 'published' })?.collections.length, 1);
  assert.equal(filterPublicYnmResponse(base)?.collections.length, 1);
});

test('cache invalidation clears cached public responses and nairobiTodayIso uses Africa/Nairobi date', () => {
  const cached: YnmResponse = {
    date: '2026-12-07',
    weekday: 1,
    week_start: '2026-12-07',
    source: 'schedule',
    is_fallback: false,
    content_week: '2026-12-07',
    day_status: 'published',
    collections: [],
  };

  _setYnmPublicCacheForTest({ at: Date.now(), dateKey: '2026-12-07', data: cached });
  assert.ok(_getYnmPublicCacheForTest());

  invalidateYourNextMoveCache();
  assert.equal(_getYnmPublicCacheForTest(), null);

  _setYnmPublicCacheForTest({ at: Date.now(), dateKey: '2026-12-07', data: cached });
  emitYourNextMoveUpdated({ weekStart: '2026-12-07', dow: 1 });
  assert.equal(_getYnmPublicCacheForTest(), null);

  // 22:30 UTC on Dec 12 is 01:30 EAT on Dec 13 in Africa/Nairobi (UTC+3)
  assert.equal(nairobiTodayIso(new Date('2026-12-12T22:30:00Z')), '2026-12-13');
  assert.equal(addDaysIso('2026-12-07', 6), '2026-12-13');
});

test('adminYnmPublishDay and adminYnmUnpublishDay validate Monday week_start and dow 1..7', async () => {
  await assert.rejects(() => adminYnmPublishDay('2026-12-08', 1), /Monday/);
  await assert.rejects(() => adminYnmPublishDay('2026-12-07', 0), /between 1/);
  await assert.rejects(() => adminYnmPublishDay('2026-12-07', 8), /between 1/);
  await assert.rejects(() => adminYnmUnpublishDay('2026-12-09', 2), /Monday/);
  await assert.rejects(() => adminYnmUnpublishDay('2026-12-07', 9), /between 1/);
});

test('weekly status compatibility works for historical published weeks', () => {
  const legacyPublished = resolveYnmWeekStatus(
    { days: [makeCompleteDay(1)] },
    {
      today: '2026-12-07',
      current_week_start: '2026-12-07',
      weeks: [{ week_start: '2026-12-07', status: 'published', collections: 35, published_at: '2026-12-06T12:00:00Z' }],
    },
    '2026-12-07',
  );
  assert.equal(legacyPublished, 'published');
});

test('SQL migration enforces RLS, admin-only mutations, edit lock guard, and historical backfill', () => {
  const sqlPath = path.resolve('supabase/migrations/20261213_ynm_daily_publishing.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /create table if not exists public\.ynm_day_publications/i);
  assert.match(sql, /alter table public\.ynm_day_publications enable row level security/i);
  assert.match(sql, /using \(status = 'published'\)/i);
  assert.match(sql, /revoke insert, update, delete on public\.ynm_day_publications from public, anon, authenticated/i);
  assert.match(sql, /create or replace function public\.admin_ynm_publish_day/i);
  assert.match(sql, /create or replace function public\.admin_ynm_unpublish_day/i);
  assert.match(sql, /create or replace function public\.admin_ynm_publish_week_atomic/i);
  assert.match(sql, /create or replace function public\.admin_ynm_unpublish_week_atomic/i);
  assert.match(sql, /create or replace function public\._ynm_assert_day_editable/i);
  assert.match(sql, /perform public\._require_admin\(\)/i);
  assert.match(sql, /to_regclass\('public\.ynm_weeks'\) is not null/i);
});

test('AdminYourNextMovePanel exposes individual day publish controls and locks published days', () => {
  const panelPath = path.resolve('src/components/AdminYourNextMovePanel.tsx');
  const src = fs.readFileSync(panelPath, 'utf8');

  assert.match(src, /Publish Day/);
  assert.match(src, /Unpublish Day/);
  assert.match(src, /adminYnmPublishDay/);
  assert.match(src, /adminYnmUnpublishDay/);
  assert.match(src, /Published &amp; locked|Published & locked/);
  assert.match(src, /20261213_ynm_daily_publishing\.sql/);
});
