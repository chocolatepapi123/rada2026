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
  formatJoinCoverageLabel,
  formatNairobiWeekLabel,
  moveRankingEntry,
  nairobiWeekEnd,
  nairobiWeekStart,
  normalizeDraftEntries,
  parseEventGoingJoinCoverage,
  parseEventGoingMap,
  parseSpotReviewsWeek,
  resolveHybridTopTen,
  resolveWeeklyEventRsvps,
  shiftNairobiWeek,
  type RankingWeekRecord,
} from '../src/lib/topTenRankings.ts';
import type { CinemaMovie, EventItem, SpotItem } from '../src/types.ts';
import { isUpcoming, mapExternalRow, parseEventTimestamp, type ExternalEventRow } from '../src/utils/eventUtils.ts';
import { FEATURED_EVENTS, mergeFeaturedEvents } from '../src/lib/featuredEvents.ts';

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
    spot_reviews_week: {
      'sp-popular': { count: 6, avg: 4.8 },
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
  assert.ok(restaurants[0].reason.includes('6 reviews this wk'));

  // Rooftops category returns only rooftop spots and keeps lifetime rating label when no weekly reviews exist
  const rooftops = computeAutoSpotRankings(spots, 'rooftops', signals);
  assert.deepEqual(rooftops.map((r) => r.item_id), ['sp-rooftop']);
  assert.equal(rooftops[0].metrics.weeklyReviews, 0);
  assert.ok(rooftops[0].reason.includes('4.8★ rating'));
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

test('computeAutoEventRankings scores strictly from weekly RSVP signals, target week timing, and drops past events', () => {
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
      goingCount: 99,
    }),
    makeEvent({
      id: 'e-past',
      title: 'Yesterday Show',
      startAt: '2026-12-10T18:00:00+03:00',
      goingCount: 99,
    }),
  ];

  // Provide old lifetime keys to ensure they are ignored
  const signals = {
    event_going_week: { 'e-hot': 12 },
    event_going_for_week_events: { 'e-hot': 18 },
    event_going_join_coverage: parseEventGoingJoinCoverage({ matched: 18, total: 24 }),
    event_going: { 'e-later': 500 },
  } as any;

  const ranked = computeAutoEventRankings(events, '2026-12-14', signals, now);
  assert.deepEqual(
    ranked.map((r) => r.item_id),
    ['e-hot', 'e-later'],
  );
  assert.equal(ranked[0].metrics.weeklyGoing, 18);
  assert.equal(ranked[0].metrics.weekRsvps, 12);
  assert.equal(ranked[0].metrics.forWeekEventRsvps, 18);
  assert.equal(ranked[0].metrics.coveragePartial, true);
  assert.ok(ranked[0].reason.includes('18 RSVPs (wk event)'));
  assert.ok(ranked[0].reason.includes('This week'));

  // Lifetime goingCount and legacy `event_going` must NOT leak into weekly score
  assert.equal(ranked[1].metrics.weeklyGoing, 0);
  assert.equal(ranked[1].metrics.rsvpMapped, false);
});

test('weekly signal parsers handle partial RSVP join coverage, unmapped counts, and missing data safely', () => {
  // Ratio, percentage, matched/total, empty, and null cases
  assert.equal(parseEventGoingJoinCoverage(null), null);

  const partial = parseEventGoingJoinCoverage({ matched: 3, total: 10 });
  assert.ok(partial);
  assert.equal(partial.matched, 3);
  assert.equal(partial.total, 10);
  assert.equal(partial.unmapped, 7);
  assert.equal(partial.pct, 30);
  assert.equal(partial.isPartial, true);
  assert.equal(partial.isEmpty, false);
  assert.equal(
    formatJoinCoverageLabel(partial),
    '3/10 RSVPs mapped to external events (30%) · 7 unmapped',
  );

  const pctOnly = parseEventGoingJoinCoverage({ pct: 65 });
  assert.ok(pctOnly);
  assert.equal(pctOnly.isPartial, true);
  assert.equal(formatJoinCoverageLabel(pctOnly), '65% of RSVPs mapped to external events');

  const emptyCov = parseEventGoingJoinCoverage({ matched: 0, total: 0 });
  assert.ok(emptyCov);
  assert.equal(emptyCov.isEmpty, true);
  assert.equal(emptyCov.isPartial, false);
  assert.equal(formatJoinCoverageLabel(emptyCov), 'No weekly event RSVPs recorded yet');

  // Event RSVP map shapes (array, scalar total, object summary, record map)
  const arr = parseEventGoingMap([{ event_id: 'ev-1', count: 5 }, { id: 'ev-2', going_count: 2 }]);
  assert.deepEqual(arr.map, { 'ev-1': 5, 'ev-2': 2 });
  assert.equal(arr.totalCount, 7);

  const scalar = parseEventGoingMap(14);
  assert.deepEqual(scalar.map, {});
  assert.equal(scalar.totalCount, 14);

  const summary = parseEventGoingMap({ total: 10, matched: 4, unmapped: 6 });
  assert.deepEqual(summary.map, {});
  assert.equal(summary.totalCount, 10);

  // Spot weekly reviews parser ignores invalid/zero rows
  const spotRev = parseSpotReviewsWeek({
    'sp-1': { count: 3, avg: 4.66 },
    'sp-zero': { count: 0, avg: 5 },
    'sp-bad': null,
  });
  assert.deepEqual(spotRev, { 'sp-1': { count: 3, avg: 4.7 } });

  // resolveWeeklyEventRsvps never invents counts for unmapped events
  const unmapped = resolveWeeklyEventRsvps('ev-missing', {
    event_going_week: { 'ev-other': 8 },
    event_going_for_week_events: {},
  });
  assert.deepEqual(unmapped, {
    weekRsvps: 0,
    forWeekEventRsvps: 0,
    effectiveRsvps: 0,
    hasWeeklySignal: false,
  });
});

test('computeAutoEventRankings ranks upcoming events from all supported sources even with zero weekly RSVPs', () => {
  const now = new Date('2026-12-12T18:00:00+03:00');
  const weekStart = '2026-12-07'; // Mon 7 Dec – Sun 13 Dec 2026 (EAT)

  const mookhRow: ExternalEventRow = {
    id: 'mookh-ext-1',
    source: 'mookh',
    source_url: 'https://mookh.example/1',
    title: 'Nairobi Jazz Night',
    categories: ['music'],
    start_at: '2026-12-13 19:00:00+03', // raw Postgres offset format, inside selected week
    end_at: null,
    has_time: true,
    venue: 'Carnivore Grounds',
    host: 'Jazz Collective',
    image_url: 'https://cdn.example.com/jazz.jpg',
    price_min: 1500,
    currency: 'KES',
    country: 'KE',
    tiers: [{ name: 'Regular', price: 1500, status: 'available' }],
    description: 'Live contemporary jazz evening featuring Nairobi bands and guest brass players.',
    address: 'Langata Rd, Nairobi',
    lat: -1.329,
    lng: 36.8,
    gallery: [],
    tags: ['trending'],
    place_id: null,
  };

  const ticketsasaRow: ExternalEventRow = {
    id: 'ts-ext-2',
    source: 'ticketsasa',
    source_url: 'https://ticketsasa.example/2',
    title: 'January Tech Summit',
    categories: ['tech'],
    start_at: '2027-01-16T09:00:00+0300', // compact offset, later week (outside selected week)
    end_at: '2027-01-16T17:00:00+0300',
    has_time: true,
    venue: 'KICC',
    host: 'Nairobi Tech',
    image_url: 'https://cdn.example.com/tech.jpg',
    price_min: 2000,
    currency: 'KES',
    country: 'KE',
    tiers: [{ name: 'Early Bird', price: 2000, status: 'available' }],
    description: 'Annual developer and founder summit hosted in central Nairobi.',
    address: 'Harambee Ave, Nairobi',
    lat: -1.288,
    lng: 36.823,
    gallery: [],
    tags: [],
    place_id: null,
  };

  const tikitiMultiDayRow: ExternalEventRow = {
    id: 'tikiti-ext-3',
    source: 'tikiti',
    source_url: 'https://tikiti.example/3',
    title: 'Weekend Design Fair',
    categories: ['arts'],
    start_at: '2026-12-06T10:00:00+03:00', // started before weekStart, ends inside selected week
    end_at: '2026-12-13T18:00:00+03:00',
    has_time: true,
    venue: 'Village Market',
    host: 'Art Guild',
    image_url: 'https://cdn.example.com/art.jpg',
    price_min: 500,
    currency: 'KES',
    country: 'KE',
    tiers: [],
    description: 'Three-weekend showcase of Kenyan design, crafts, and studio installations.',
    address: 'Gigiri, Nairobi',
    lat: -1.229,
    lng: 36.804,
    gallery: [],
    tags: [],
    place_id: null,
  };

  const merchantEvent: EventItem = makeEvent({
    id: 'user-ev-merchant-1',
    title: 'Westlands Rooftop Social',
    startAt: '2026-12-20T17:00:00+03:00', // next week
    location: 'Westlands, Nairobi',
    isUserCreated: true,
    goingCount: 55, // lifetime count must NOT leak into weeklyGoing
  });

  const liveMapped = [mookhRow, ticketsasaRow, tikitiMultiDayRow].map(mapExternalRow);
  const merged = [...[merchantEvent], ...mergeFeaturedEvents(liveMapped)];

  const zeroSignals = {
    week_start: weekStart,
    week_end: '2026-12-13',
    spot_views: {},
    spot_visits: {},
    spot_reviews_week: {},
    event_going_week: {},
    event_going_for_week_events: {},
    event_going_for_week_total: 0,
    event_going_join_coverage: null,
    movie_showtimes: {},
  };

  const ranked = computeAutoEventRankings(merged, weekStart, zeroSignals, now, 120);
  const byId = new Map(ranked.map((r) => [r.item_id, r]));

  // All sources remain eligible with zero weekly RSVPs
  assert.ok(byId.has('mookh-ext-1'), 'Mookh event inside selected week should rank');
  assert.ok(byId.has('ts-ext-2'), 'Ticketsasa event in a later week should remain eligible');
  assert.ok(byId.has('tikiti-ext-3'), 'Multi-day Tikiti event overlapping selected week should rank');
  assert.ok(byId.has('user-ev-merchant-1'), 'User/merchant event should remain eligible');
  assert.ok(FEATURED_EVENTS.filter((e) => isUpcoming(e, now)).every((e) => byId.has(e.id)), 'All upcoming featured events should rank');

  // Target week bonus applies to both in-week and overlapping multi-day events
  assert.equal(byId.get('mookh-ext-1')!.metrics.inTargetWeek, true);
  assert.equal(byId.get('tikiti-ext-3')!.metrics.inTargetWeek, true);
  assert.equal(byId.get('ts-ext-2')!.metrics.inTargetWeek, false);
  assert.equal(byId.get('user-ev-merchant-1')!.metrics.inTargetWeek, false);

  // Zero weekly RSVPs stay strictly zero (no fabrication or all-time leakage)
  assert.equal(byId.get('user-ev-merchant-1')!.metrics.weeklyGoing, 0);
  assert.equal(byId.get('mookh-ext-1')!.metrics.weeklyGoing, 0);
  assert.ok(byId.get('mookh-ext-1')!.auto_score > byId.get('ts-ext-2')!.auto_score);
});

test('isUpcoming and parseEventTimestamp handle Postgres, compact offset, date-only, naive EAT, and malformed dates safely', () => {
  const now = new Date('2026-12-12T18:00:00+03:00');

  // Date-only event today stays upcoming until 23:59:59 EAT
  assert.equal(isUpcoming(makeEvent({ id: 'd1', title: 'All Day', startAt: '2026-12-12' }), now), true);
  assert.equal(isUpcoming(makeEvent({ id: 'd2', title: 'Yesterday All Day', startAt: '2026-12-11' }), now), false);

  // Naive datetime treated as Nairobi (+03:00), so 17:00 is +1h from 18:00 -> +6h window still upcoming
  assert.equal(parseEventTimestamp('2026-12-12T20:00:00'), new Date('2026-12-12T20:00:00+03:00').getTime());
  assert.equal(isUpcoming(makeEvent({ id: 'n1', title: 'Evening Naive', startAt: '2026-12-12T20:00:00' }), now), true);

  // Raw Postgres +03 offset and malformed endAt with valid future startAt
  assert.equal(isUpcoming(makeEvent({ id: 'pg1', title: 'PG Event', startAt: '2026-12-19 18:00:00+03', endAt: 'TBD' }), now), true);

  // Malformed startAt neither disappears silently nor crashes computeAutoEventRankings
  const weird = makeEvent({ id: 'w1', title: 'Date TBD Event', startAt: 'TBA' });
  assert.equal(isUpcoming(weird, now), true);
  const ranked = computeAutoEventRankings([weird], '2026-12-07', null, now, 10);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].item_id, 'w1');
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
  const appSrc = read('src/App.tsx');
  assert.ok(appSrc.includes('cinemaMovies={cinemaMovies}'));
  assert.ok(appSrc.includes('events={allEvents}'), 'App.tsx must pass allEvents to AdminDashboard');
  assert.ok(appSrc.includes('onRefreshEvents={loadExternalEvents}'), 'App.tsx must wire loadExternalEvents to AdminDashboard');
  assert.ok(!/<AdminDashboard[\s\S]*?events=\{events\}[\s\S]*?\/>/.test(appSrc), 'AdminDashboard must not receive only local events');

  const adminModal = read('src/components/AdminDashboardModal.tsx');
  assert.ok(adminModal.includes("id: 'top10'"));
  assert.ok(adminModal.includes('<AdminTopTenPanel'));
  assert.ok(adminModal.includes('onRefreshEvents={onRefreshEvents}'));
  assert.ok(read('src/components/SpotsExplorer.tsx').includes("usePublishedTop10('spots', top10ScopeKey, weekStart)"));
  assert.ok(read('src/components/CinemaExplorer.tsx').includes("usePublishedTop10('movies', 'all', weekStart)"));
  assert.ok(read('src/components/EventsExplorer.tsx').includes("usePublishedTop10('events', 'all', weekStart)"));
  assert.ok(read('src/components/HomeTab.tsx').includes('usePublishedTop10Map()'));

  // Weekly-only signal contract and published-lock UI invariants
  const engineSrc = read('src/lib/topTenRankings.ts');
  assert.ok(engineSrc.includes('d.spot_reviews_week'));
  assert.ok(engineSrc.includes('d.event_going_week'));
  assert.ok(engineSrc.includes('d.event_going_for_week_events'));
  assert.ok(engineSrc.includes('d.event_going_join_coverage'));
  assert.ok(!/d\.spot_reviews\b(?!_week)/.test(engineSrc), 'Must not read lifetime d.spot_reviews');
  assert.ok(!/d\.event_going\b(?!_week|_for_week_events|_join_coverage)/.test(engineSrc), 'Must not read lifetime d.event_going');

  const panelSrc = read('src/components/AdminTopTenPanel.tsx');
  assert.ok(panelSrc.includes('Unpublish to edit'));
  assert.ok(panelSrc.includes('Published &amp; Locked'));
  assert.ok(panelSrc.includes('formatJoinCoverageLabel'));
  assert.ok(panelSrc.includes('onRefreshEvents'));
  assert.ok(!panelSrc.includes('Update Live'), 'Published rankings must not show direct Update Live editing');
});
