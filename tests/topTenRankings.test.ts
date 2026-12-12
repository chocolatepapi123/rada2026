import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  RANKING_SCOPES,
  applyPublishedRankingToItems,
  autoItemToEntry,
  computeAutoEventRankings,
  computeAutoMovieRankings,
  computeAutoSpotRankings,
  formatNairobiWeekLabel,
  moveRankingEntry,
  nairobiWeekEnd,
  nairobiWeekStart,
  normalizeDraftEntries,
  resolveHybridTopTen,
  shiftNairobiWeek,
  type RankingWeekRecord,
} from '../src/lib/topTenRankings.ts';
import type { CinemaMovie, EventItem, SpotItem } from '../src/types.ts';

function makeSpot(overrides: Partial<SpotItem> & { id: string; title: string }): SpotItem {
  return {
    category: 'Restaurants' as any,
    neighborhood: 'Westlands',
    address: 'Westlands Rd',
    description: 'Great venue',
    price: 'KES $$',
    lat: -1.264,
    lng: 36.803,
    rating: '4.4',
    img: 'https://example.com/spot.jpg',
    images: ['https://example.com/spot.jpg'],
    reviews: [],
    ...overrides,
  } as SpotItem;
}

function makeMovie(overrides: Partial<CinemaMovie> & { id: string; title: string }): CinemaMovie {
  return {
    date: '2026-12-10',
    format: '2D',
    img: 'https://example.com/poster.jpg',
    url: 'https://example.com/movie',
    location: 'Anga Diamond',
    locationName: 'Anga Diamond',
    status: 'now_showing',
    venues: [{ venue: 'Anga Diamond', bookingUrl: 'https://example.com/book' }],
    showtimes: [],
    ...overrides,
  } as CinemaMovie;
}

function makeEvent(overrides: Partial<EventItem> & { id: string; title: string }): EventItem {
  return {
    date: 'Sat, 19 Dec',
    location: 'Westlands, Nairobi',
    img: 'https://example.com/event.jpg',
    url: 'https://example.com/event',
    startAt: '2026-12-19T17:00:00+03:00',
    category: 'music',
    tags: [],
    goingCount: 0,
    ...overrides,
  } as EventItem;
}

test('Africa/Nairobi weekly boundaries roll over exactly at Monday 00:00 EAT (Sunday 21:00 UTC)', () => {
  // Sunday 2026-12-13 20:59 UTC == Sunday 2026-12-13 23:59 EAT (still week starting Mon 2026-12-07)
  const beforeMidnightEat = new Date('2026-12-13T20:59:00Z');
  assert.equal(nairobiWeekStart(beforeMidnightEat), '2026-12-07');
  assert.equal(nairobiWeekEnd('2026-12-07'), '2026-12-13');
  assert.equal(formatNairobiWeekLabel('2026-12-07'), '7 Dec – 13 Dec 2026');

  // Sunday 2026-12-13 21:01 UTC == Monday 2026-12-14 00:01 EAT (rolled to next week starting Mon 2026-12-14)
  const afterMidnightEat = new Date('2026-12-13T21:01:00Z');
  assert.equal(nairobiWeekStart(afterMidnightEat), '2026-12-14');
  assert.equal(shiftNairobiWeek('2026-12-07', 1), '2026-12-14');
  assert.equal(shiftNairobiWeek('2026-12-14', -1), '2026-12-07');
});

test('RANKING_SCOPES includes Movies, Events, All Spots, and all 17 individual spot categories', () => {
  assert.ok(RANKING_SCOPES.some((s) => s.scopeType === 'movies' && s.scopeKey === 'all'));
  assert.ok(RANKING_SCOPES.some((s) => s.scopeType === 'events' && s.scopeKey === 'all'));
  assert.ok(RANKING_SCOPES.some((s) => s.scopeType === 'spots' && s.scopeKey === 'all'));
  const spotCats = RANKING_SCOPES.filter((s) => s.scopeType === 'spots' && s.scopeKey !== 'all');
  assert.equal(spotCats.length, 17);
  assert.ok(spotCats.some((s) => s.scopeKey === 'restaurants'));
  assert.ok(spotCats.some((s) => s.scopeKey === 'rooftops'));
});

test('computeAutoSpotRankings scores overall and per-category using genuine views, visits, Bayes rating, and excludes stock-only spots', () => {
  const spots = [
    makeSpot({ id: 'sp-popular', title: 'Popular Spot', category: 'Restaurants' as any, rating: '4.7', reviewCount: 80, verified: true } as any),
    makeSpot({ id: 'sp-one-rev', title: 'One Review Wonder', category: 'Restaurants' as any, rating: '5.0', reviewCount: 1 } as any),
    makeSpot({ id: 'sp-rooftop', title: 'Sky Rooftop', category: 'Rooftops' as any, rating: '4.8', reviewCount: 50 }),
    makeSpot({ id: 'sp-stock', title: 'Stock Only', category: 'Restaurants' as any, img: 'https://images.unsplash.com/photo-1517248135467-foo', images: [] }),
  ];

  const signals = {
    spot_views: { 'sp-popular': 25 },
    spot_visits: { 'sp-popular': 4 },
    spot_reviews: {
      'sp-popular': { count: 80, avg: 4.7 },
      'sp-one-rev': { count: 1, avg: 5.0 },
    },
  };

  const restaurants = computeAutoSpotRankings(spots, 'restaurants', signals);
  assert.deepEqual(
    restaurants.map((r) => r.item_id),
    ['sp-popular', 'sp-one-rev'],
  );
  assert.equal(restaurants[0].auto_rank, 1);
  assert.ok(restaurants[0].reason.includes('25 views'));
  assert.ok(restaurants[0].reason.includes('4 visits this wk'));

  // Rooftops category returns only rooftop spots
  const rooftops = computeAutoSpotRankings(spots, 'rooftops', signals);
  assert.deepEqual(rooftops.map((r) => r.item_id), ['sp-rooftop']);
});

test('computeAutoMovieRankings scores by weekly showtimes, cinema reach, and IMAX/3D while excluding coming-soon duplicates', () => {
  const movies = [
    makeMovie({
      id: 'm1',
      title: 'Dune: Part Three',
      format: 'IMAX',
      venues: [
        { venue: 'Anga Diamond', bookingUrl: 'https://a' },
        { venue: 'Century Garden City', bookingUrl: 'https://b' },
        { venue: 'Century Two Rivers', bookingUrl: 'https://c' },
      ],
      showtimes: [
        { id: 's1', venue: 'Anga Diamond', venueKey: 'anga', date: '2026-12-15', time: '18:00', format: 'IMAX' },
        { id: 's2', venue: 'Century Garden City', venueKey: 'century', date: '2026-12-16', time: '20:00', format: '3D' },
        { id: 's3', venue: 'Century Two Rivers', venueKey: 'century', date: '2026-12-17', time: '21:00', format: 'IMAX' },
      ],
      synopsis: 'An epic sci-fi sequel returning to cinemas across Nairobi.',
      trailerUrl: 'https://youtube.com/watch?v=123',
      rating: 'PG-13',
      runtimeMin: 165,
    }),
    makeMovie({
      id: 'm2',
      title: 'Small Indie Film',
      format: '2D',
      showtimes: [
        { id: 's4', venue: 'Unseen', venueKey: 'unseen', date: '2026-12-18', time: '19:00', format: '2D' },
      ],
    }),
    makeMovie({
      id: 'm3',
      title: 'Future Teaser',
      status: 'coming_soon',
      date: '2027-02-01',
    }),
  ];

  const ranked = computeAutoMovieRankings(movies, '2026-12-14', {
    movie_showtimes: { m1: 12, m2: 2 },
  });
  assert.deepEqual(
    ranked.map((r) => r.item_id),
    ['dune part three', 'small indie film'],
  );
  assert.ok(ranked[0].auto_score > ranked[1].auto_score);
  assert.ok(ranked[0].reason.includes('12 showtimes this wk'));
  assert.ok(ranked[0].reason.includes('IMAX'));
});

test('computeAutoEventRankings scores by real goingCount, target week timing, trending flag, and drops past events', () => {
  const now = new Date('2026-12-14T09:00:00+03:00');
  const events = [
    makeEvent({
      id: 'e-hot',
      title: 'Nairobi Afro Night',
      startAt: '2026-12-18T19:00:00+03:00',
      location: 'Carnivore Grounds',
      tags: ['trending'],
      goingCount: 20,
    }),
    makeEvent({
      id: 'e-later',
      title: 'February Gala',
      startAt: '2027-02-15T18:00:00+03:00',
      goingCount: 2,
    }),
    makeEvent({
      id: 'e-past',
      title: 'Yesterday Show',
      startAt: '2026-12-10T18:00:00+03:00',
      goingCount: 99,
    }),
  ];

  const ranked = computeAutoEventRankings(events, '2026-12-14', { event_going: { 'e-hot': 25 } }, now);
  assert.deepEqual(
    ranked.map((r) => r.item_id),
    ['e-hot', 'e-later'],
  );
  assert.ok(ranked[0].reason.includes('25 going'));
  assert.ok(ranked[0].reason.includes('This week'));
});

test('hybrid editorial controls handle pinning, reordering, duplicates, exclusions, drafts, publishing, and unpublishing fallback', () => {
  const spots = [
    makeSpot({ id: 'a', title: 'Alpha', rating: '4.9', reviewCount: 100 } as any),
    makeSpot({ id: 'b', title: 'Beta', rating: '4.7', reviewCount: 60 } as any),
    makeSpot({ id: 'c', title: 'Gamma', rating: '4.5', reviewCount: 30 } as any),
  ];
  const autoItems = computeAutoSpotRankings(spots, 'all', {
    spot_views: { a: 50, b: 30, c: 10 },
  });
  assert.deepEqual(autoItems.map((i) => i.item_id), ['a', 'b', 'c']);

  // Pin 'c' to #1, duplicate 'c' is deduped, exclude 'b'
  const draftEntries = normalizeDraftEntries(
    [
      { ...autoItemToEntry(autoItems[2], 1), is_pinned: true, source: 'pinned' },
      { ...autoItemToEntry(autoItems[2], 2), is_pinned: false, source: 'manual' },
      autoItemToEntry(autoItems[0], 2),
      autoItemToEntry(autoItems[1], 3),
    ],
    ['b'],
    10,
  );
  assert.deepEqual(draftEntries.map((e) => e.item_id), ['c', 'a']);
  assert.equal(draftEntries[0].position, 1);
  assert.equal(draftEntries[0].source, 'pinned');
  assert.equal(draftEntries[0].is_pinned, true);
  assert.equal(draftEntries[1].position, 2);

  // Move 'a' to top
  const reordered = moveRankingEntry(draftEntries, 1, 0);
  assert.deepEqual(reordered.map((e) => e.item_id), ['a', 'c']);
  assert.equal(reordered[0].source, 'manual');

  // Underlying autoItems array was never mutated
  assert.deepEqual(autoItems.map((i) => i.item_id), ['a', 'b', 'c']);

  // Draft must NOT override public views
  const draftRecord: RankingWeekRecord = {
    scope_type: 'spots',
    scope_key: 'all',
    week_start: '2026-12-14',
    week_end: '2026-12-20',
    status: 'draft',
    excluded_ids: ['b'],
    entries: draftEntries,
  };
  const pubOnDraft = resolveHybridTopTen({ autoItems, record: draftRecord, requirePublished: true });
  assert.equal(pubOnDraft.sourceMode, 'auto');
  assert.deepEqual(pubOnDraft.entries.map((e) => e.item_id), ['a', 'b', 'c']);

  const appliedDraft = applyPublishedRankingToItems(spots, draftRecord, (s) => s.id);
  assert.equal(appliedDraft.usingPublished, false);

  // Once published, public view strictly follows editorial order and excludes 'b'
  const publishedRecord: RankingWeekRecord = { ...draftRecord, status: 'published' };
  const pubOnPublished = resolveHybridTopTen({ autoItems, record: publishedRecord, requirePublished: true });
  assert.equal(pubOnPublished.sourceMode, 'published');
  assert.deepEqual(pubOnPublished.entries.map((e) => e.item_id), ['c', 'a']);

  const appliedPub = applyPublishedRankingToItems(spots, publishedRecord, (s) => s.id);
  assert.equal(appliedPub.usingPublished, true);
  assert.deepEqual(appliedPub.ranked.map((s) => s.id), ['c', 'a']);

  // Weekly rollover: next week has no published record, so fallback returns automatic order
  const nextWeekApplied = applyPublishedRankingToItems(spots, null, (s) => s.id);
  assert.equal(nextWeekApplied.usingPublished, false);
  assert.deepEqual(nextWeekApplied.ranked.map((s) => s.id), ['a', 'b', 'c']);
});

test('migration SQL and UI integrations enforce admin-only writes, uniqueness, RLS, and fallback wiring', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const sql = read('supabase/migrations/20261212_weekly_top10_rankings.sql');
  assert.ok(sql.includes('Africa/Nairobi'));
  assert.ok(sql.includes('unique (ranking_id, item_id)'));
  assert.ok(sql.includes('unique (ranking_id, position)'));
  assert.ok(sql.includes('check (position between 1 and 10)'));
  assert.ok(sql.includes("using (status = 'published')"));
  assert.ok(sql.includes('revoke insert, update, delete on public.top10_ranking_weeks from public, anon, authenticated'));
  assert.ok(sql.includes('revoke insert, update, delete on public.top10_ranking_entries from public, anon, authenticated'));
  // Every admin RPC requires public._require_admin()
  const adminRpcMatches = sql.match(/perform public\._require_admin\(\);/g) || [];
  assert.ok(adminRpcMatches.length >= 6, `Expected >=6 _require_admin() guards, got ${adminRpcMatches.length}`);
  assert.ok(sql.includes('grant execute on function public.get_published_top10'));
  assert.ok(sql.includes('revoke all on function public.admin_top10_save_draft'));
  assert.ok(sql.includes('revoke all on function public.admin_top10_publish_week'));

  // Admin and public UI wiring
  const adminModal = read('src/components/AdminDashboardModal.tsx');
  assert.ok(adminModal.includes("id: 'top10'"));
  assert.ok(adminModal.includes('<AdminTopTenPanel'));
  assert.ok(read('src/App.tsx').includes('cinemaMovies={cinemaMovies}'));
  assert.ok(read('src/components/SpotsExplorer.tsx').includes("usePublishedTop10('spots', top10ScopeKey, weekStart)"));
  assert.ok(read('src/components/CinemaExplorer.tsx').includes("usePublishedTop10('movies', 'all', weekStart)"));
  assert.ok(read('src/components/EventsExplorer.tsx').includes("usePublishedTop10('events', 'all', weekStart)"));
  assert.ok(read('src/components/HomeTab.tsx').includes('usePublishedTop10Map()'));
});
