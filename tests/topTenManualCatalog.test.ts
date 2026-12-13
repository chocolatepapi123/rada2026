import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOP10_MAX,
  buildManualSelectionCatalog,
  computeAutoSpotRankings,
  filterManualCatalog,
  manualCatalogItemToEntry,
  normalizeDraftEntries,
} from '../src/lib/topTenRankings.ts';
import type { CinemaMovie, EventItem, SpotItem } from '../src/types.ts';

function makeSpot(idx: number, overrides: Partial<SpotItem> = {}): SpotItem {
  return {
    id: `spot-${idx}`,
    title: `Spot ${String(idx).padStart(3, '0')}`,
    category: idx % 2 === 0 ? 'Restaurants' : 'Cafes',
    neighborhood: idx % 3 === 0 ? 'Westlands' : 'Kilimani',
    address: `${idx} Waiyaki Way, Nairobi`,
    img: `https://example.com/spot-${idx}.jpg`,
    rating: 4.0,
    reviewsCount: 5,
    ...overrides,
  } as SpotItem;
}

function makeEvent(idx: number, overrides: Partial<EventItem> = {}): EventItem {
  return {
    id: `evt-${idx}`,
    title: `Event ${String(idx).padStart(3, '0')}`,
    date: '2026-12-20',
    startAt: '2026-12-20T18:00:00+03:00',
    location: idx % 2 === 0 ? 'Carnivore Grounds' : 'KICC',
    category: 'Music',
    img: `https://example.com/evt-${idx}.jpg`,
    ...overrides,
  } as EventItem;
}

function makeMovie(idx: number, overrides: Partial<CinemaMovie> = {}): CinemaMovie {
  return {
    id: `mov-${idx}`,
    title: `Movie ${String(idx).padStart(2, '0')}`,
    genre: idx % 2 === 0 ? 'Action' : 'Drama',
    locationName: idx % 2 === 0 ? 'Westgate Cinema' : 'Prestige Cinema',
    img: `https://example.com/mov-${idx}.jpg`,
    status: 'now_showing',
    venues: [],
    showtimes: [],
    ...overrides,
  } as CinemaMovie;
}

test('manual spots catalogue exposes complete list beyond automatic ranking limits and includes spots without photos', () => {
  const spots: SpotItem[] = Array.from({ length: 145 }, (_, i) =>
    makeSpot(i + 1, {
      img: i === 144 ? '' : `https://example.com/spot-${i + 1}.jpg`,
      images: i === 144 ? [] : undefined,
      title: i === 144 ? 'Hidden Gem Without Photo' : `Spot ${String(i + 1).padStart(3, '0')}`,
    }),
  );

  // Automatic pool capped at 40 (and drops spots without photos)
  const autoPool = computeAutoSpotRankings(spots, 'all', undefined, 40);
  assert.equal(autoPool.length, 40);
  assert.equal(autoPool.some((a) => a.item_id === 'spot-145'), false);

  // Complete manual catalogue includes ALL 145 spots
  const catalog = buildManualSelectionCatalog({
    scopeType: 'spots',
    scopeKey: 'all',
    spots,
    autoItems: autoPool,
  });

  assert.equal(catalog.length, 145);
  const hiddenGem = catalog.find((c) => c.item_id === 'spot-145');
  assert.ok(hiddenGem);
  assert.equal(hiddenGem.badge, 'No photo');
  assert.equal(hiddenGem.auto_rank, null);

  // Category scoping respects extra_categories
  const withExtra = [
    makeSpot(1, { category: 'Restaurants', extra_categories: ['Rooftops'] } as Partial<SpotItem>),
    makeSpot(2, { category: 'Cafes' }),
  ];
  const rooftopCatalog = buildManualSelectionCatalog({
    scopeType: 'spots',
    scopeKey: 'Rooftops',
    spots: withExtra,
  });
  assert.deepEqual(
    rooftopCatalog.map((c) => c.item_id),
    ['spot-1'],
  );
});

test('manual events catalogue includes all eligible upcoming events and excludes past events', () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const events: EventItem[] = [
    ...Array.from({ length: 55 }, (_, i) => makeEvent(i + 1, { date: '2026-12-22', startAt: '2026-12-22T18:00:00+03:00' })),
    makeEvent(999, { title: 'Past Concert', date: '2020-01-01', startAt: '2020-01-01T18:00:00+03:00', endAt: '2020-01-01T23:00:00+03:00' }),
  ];

  const catalog = buildManualSelectionCatalog({
    scopeType: 'events',
    scopeKey: 'all',
    events,
    now,
  });

  assert.equal(catalog.length, 55);
  assert.equal(catalog.some((c) => c.item_id === 'evt-999'), false);
});

test('manual movies catalogue includes coming_soon alongside now_showing and groups duplicates cleanly', () => {
  const movies: CinemaMovie[] = [
    makeMovie(1, { title: 'Dune Part Three', status: 'now_showing', locationName: 'Westgate' }),
    makeMovie(2, { title: 'Dune Part Three', status: 'now_showing', locationName: 'Two Rivers' }),
    makeMovie(3, { title: 'Future Release', status: 'coming_soon', locationName: 'Sarit' }),
  ];

  const catalog = buildManualSelectionCatalog({
    scopeType: 'movies',
    scopeKey: 'all',
    movies,
  });

  assert.equal(catalog.length, 2);
  const comingSoon = catalog.find((c) => c.title === 'Future Release');
  assert.ok(comingSoon);
  assert.equal(comingSoon.badge, 'Coming soon');

  const dune = catalog.find((c) => c.title === 'Dune Part Three');
  assert.ok(dune);
  assert.match(dune.location, /Westgate/);
  assert.match(dune.location, /Two Rivers/);
});

test('search matches title, category, location metadata, and multi-token queries', () => {
  const spots: SpotItem[] = [
    makeSpot(1, { title: 'Mama Oliech', category: 'Restaurants', neighborhood: 'Kilimani', address: 'Marcus Garvey Rd' }),
    makeSpot(2, { title: 'Artcaffe Oval', category: 'Cafes', neighborhood: 'Westlands', address: 'Ring Rd Parklands' }),
    makeSpot(3, { title: 'Nyama Choma Hub', category: 'Restaurants', neighborhood: 'Westlands', address: 'Mpaka Rd' }),
  ];

  const catalog = buildManualSelectionCatalog({
    scopeType: 'spots',
    scopeKey: 'all',
    spots,
  });

  assert.deepEqual(
    filterManualCatalog({ catalog, query: 'westlands restaurants' }).availableItems.map((c) => c.item_id),
    ['spot-3'],
  );
  assert.deepEqual(
    filterManualCatalog({ catalog, query: 'marcus garvey' }).availableItems.map((c) => c.item_id),
    ['spot-1'],
  );
  assert.deepEqual(
    filterManualCatalog({ catalog, query: 'artcaffe' }).availableItems.map((c) => c.item_id),
    ['spot-2'],
  );
});

test('pagination reaches every catalogue entry and separates already-selected items without hiding unrelated entries', () => {
  const spots = Array.from({ length: 65 }, (_, i) => makeSpot(i + 1));
  const catalog = buildManualSelectionCatalog({
    scopeType: 'spots',
    scopeKey: 'all',
    spots,
  });

  const selectedIds = ['spot-1', 'spot-2', 'spot-10'];
  const p1 = filterManualCatalog({ catalog, selectedIds, page: 1, pageSize: 30 });
  const p2 = filterManualCatalog({ catalog, selectedIds, page: 2, pageSize: 30 });
  const p3 = filterManualCatalog({ catalog, selectedIds, page: 3, pageSize: 30 });

  assert.equal(p1.totalCatalog, 65);
  assert.equal(p1.totalSelected, 3);
  assert.equal(p1.totalAvailable, 62);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.pageItems.length, 30);
  assert.equal(p2.pageItems.length, 30);
  assert.equal(p3.pageItems.length, 2);
  assert.equal(p3.hasMore, false);

  // Selected items are visible in selectedItems and excluded from availableItems
  assert.deepEqual(
    p1.selectedItems.map((s) => s.item_id).sort(),
    ['spot-1', 'spot-10', 'spot-2'],
  );
  const allReturnedIds = [...p1.pageItems, ...p2.pageItems, ...p3.pageItems].map((i) => i.item_id);
  assert.equal(allReturnedIds.length, 62);
  assert.equal(allReturnedIds.includes('spot-1'), false);
  assert.equal(allReturnedIds.includes('spot-2'), false);
  assert.equal(allReturnedIds.includes('spot-10'), false);
  assert.equal(new Set(allReturnedIds).size, 62);
});

test('manual entries preserve TOP10_MAX = 10 limit and duplicate prevention', () => {
  const spots = Array.from({ length: 15 }, (_, i) => makeSpot(i + 1));
  const catalog = buildManualSelectionCatalog({
    scopeType: 'spots',
    scopeKey: 'all',
    spots,
  });

  const withDuplicates = [
    manualCatalogItemToEntry(catalog[0], 1),
    manualCatalogItemToEntry(catalog[0], 2),
    ...catalog.slice(1, 13).map((item, i) => manualCatalogItemToEntry(item, i + 3)),
  ];

  const normalized = normalizeDraftEntries(withDuplicates);
  assert.equal(normalized.length, TOP10_MAX);
  assert.equal(new Set(normalized.map((e) => e.item_id)).size, TOP10_MAX);
  assert.equal(normalized[0].source, 'manual');
  assert.equal(normalized[0].position, 1);
  assert.equal(normalized[TOP10_MAX - 1].position, TOP10_MAX);
});
