import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getSpotCategoryIds, parseExtraCategories } from '../src/lib/spotCategories.ts';
import { spotInCategory } from '../src/lib/spotsFeed.ts';
import { getSpotSearchTags, spotMatchesSearchWithTags } from '../src/utils/spotTags.ts';
import {
  normalizeSpotCategoriesPayload,
  normalizeSpotUuid,
  sortSpotFlagsHighFirst,
  type SpotFlagItem,
} from '../src/lib/adminSpots.ts';
import {
  eventMatchesCategory,
  eventMatchesSearch,
  getEventCategoryLabels,
  mapExternalRow,
  type ExternalEventRow,
} from '../src/utils/eventUtils.ts';
import { cleanMovieTitle, titleKey } from '../src/lib/cinemaProviders.ts';
import { dedupeCinemaMovies } from '../src/lib/cinemaDb.ts';
import type { CinemaMovie, EventItem, SpotItem } from '../src/types.ts';

test('Spots multi-category helpers merge [category, ...extra_categories] and filter by ANY category', () => {
  const spot: SpotItem = {
    id: 'spot-1',
    title: 'Alchemist',
    category: 'Clubs & Lounges',
    extra_categories: ['Restaurants', 'Bars & Chill Spots', 'Clubs & Lounges'],
    rating: 4.8,
    reviews: [],
    img: '',
    gallery: [],
    description: 'Open air bar and kitchen',
    menuHighlights: [],
    priceRange: 'KES 1,000 - 2,500',
    location: 'Westlands',
    address: 'Parklands Rd',
    neighborhood: 'Westlands',
    lat: -1.264,
    lng: 36.802,
    hours: 'Open Daily',
  };

  const ids = getSpotCategoryIds(spot);
  assert.deepEqual(ids, ['clubs_lounges', 'restaurants', 'bars_chill']);
  assert.deepEqual(parseExtraCategories('["Restaurants","Bars & Chill Spots"]'), ['Restaurants', 'Bars & Chill Spots']);

  assert.equal(spotInCategory(spot, 'clubs_lounges'), true);
  assert.equal(spotInCategory(spot, 'restaurants'), true);
  assert.equal(spotInCategory(spot, 'bars_chill'), true);
  assert.equal(spotInCategory(spot, 'sports_adventure'), false);

  const tags = getSpotSearchTags(spot);
  assert.ok(tags.includes('restaurants'));
  assert.ok(tags.includes('bars_chill'));
  assert.equal(spotMatchesSearchWithTags(spot, 'bars', tags), true);
  assert.equal(spotMatchesSearchWithTags(spot, 'restaurants', tags), true);
});

test('Admin spot category payload normalizes UUID, enforces 1 primary + max 4 unique extras, and sorts high flags first', () => {
  assert.equal(
    normalizeSpotUuid('unclaimed-123e4567-e89b-12d3-a456-426614174000'),
    '123e4567-e89b-12d3-a456-426614174000',
  );
  const res = normalizeSpotCategoriesPayload('restaurants', ['Restaurants', 'cafes', 'bars', 'nightlife', 'dates', 'hotels']);
  assert.equal(res.p_primary, 'Restaurants');
  assert.deepEqual(res.p_extra, ['Cafes & Bakeries', 'Bars & Chill Spots', 'Clubs & Lounges', 'Date Spots']);
});

test('sortSpotFlagsHighFirst orders high -> medium -> low', () => {
  const items: SpotFlagItem[] = [
    { id: '1', spot_id: 's1', name: 'Low', category: 'Restaurants', extra_categories: [], flag: 'x', severity: 'low', reason: '', suggested_extra: null, status: 'open' },
    { id: '2', spot_id: 's2', name: 'High', category: 'Restaurants', extra_categories: [], flag: 'x', severity: 'high', reason: '', suggested_extra: null, status: 'open' },
    { id: '3', spot_id: 's3', name: 'Med', category: 'Restaurants', extra_categories: [], flag: 'x', severity: 'medium', reason: '', suggested_extra: null, status: 'open' },
  ];
  const sorted = sortSpotFlagsHighFirst(items);
  assert.deepEqual(sorted.map((x) => x.severity), ['high', 'medium', 'low']);
});

test('Admin RPC wrappers, exact overview spot count, and removed client-side two-list merge', () => {
  const adminSpotsSrc = fs.readFileSync(path.resolve('src/lib/adminSpots.ts'), 'utf8');
  assert.match(adminSpotsSrc, /admin_set_spot_categories/);
  assert.match(adminSpotsSrc, /admin_list_spot_flags/);
  assert.match(adminSpotsSrc, /admin_apply_spot_flag/);

  const cloudSyncSrc = fs.readFileSync(path.resolve('src/lib/cloudSync.ts'), 'utf8');
  assert.match(cloudSyncSrc, /from\('unclaimedspots'\)\s*\.select\('\*',\s*\{\s*count:\s*'exact',\s*head:\s*true\s*\}\)/);

  const adminModalSrc = fs.readFileSync(path.resolve('src/components/AdminDashboardModal.tsx'), 'utf8');
  assert.doesNotMatch(adminModalSrc, /fetchUnclaimedSpots/);
  assert.match(adminModalSrc, /Spot Review/);
});

test('Events map external_events.categories without rada_category and resolve labels', () => {
  const row: ExternalEventRow = {
    id: 'ev-101',
    source: 'mookh',
    source_url: 'https://example.com/ev',
    title: 'Nairobi Afro Jazz Night',
    categories: ['live-music', 'nightlife'],
    start_at: '2026-12-20T19:00:00+03:00',
    end_at: null,
    has_time: true,
    venue: 'Alchemist',
    host: 'Radaa',
    image_url: null,
    price_min: 1500,
    currency: 'KES',
    country: 'KE',
    tiers: [],
    description: 'Live bands',
    address: 'Westlands',
    lat: -1.264,
    lng: 36.802,
    gallery: null,
    tags: ['jazz'],
    place_id: null,
  };

  const mapped: EventItem = mapExternalRow(row);
  assert.deepEqual(mapped.categories, ['live-music', 'nightlife']);
  assert.equal(eventMatchesCategory(mapped, 'live-music'), true);
  assert.equal(eventMatchesCategory(mapped, 'nightlife'), true);
  assert.equal(eventMatchesCategory(mapped, 'sports'), false);
  assert.equal(eventMatchesSearch(mapped, 'nightlife'), true);

  const labels = new Map<string, string>([
    ['live-music', 'Live Music'],
    ['nightlife', 'Parties & Nightlife'],
  ]);
  assert.deepEqual(getEventCategoryLabels(mapped, labels), ['Live Music', 'Parties & Nightlife']);

  const extEventsSrc = fs.readFileSync(path.resolve('src/lib/externalEvents.ts'), 'utf8');
  assert.match(extEventsSrc, /from\('event_categories'\)/);
  assert.match(extEventsSrc, /\.contains\('categories',\s*\[categorySlug\]\)/);
  assert.doesNotMatch(extEventsSrc, /rada_category/);
});

test('Cinema normalization strips dates & format suffixes and deduplicates movie lists', () => {
  assert.equal(cleanMovieTitle('18 Dec 2026 Dune: Part Three'), 'Dune: Part Three');
  assert.equal(titleKey('18 Dec 2026 Dune: Part Three - 2D IMAX Atmos'), 'dune part three');
  assert.equal(titleKey('Dune: Part Three (3D Dolby Atmos)'), 'dune part three');

  const movies: CinemaMovie[] = [
    {
      id: 'm1',
      title: '18 Dec 2026 Dune: Part Three 3D Atmos',
      genres: ['Sci-Fi', 'Adventure'],
      date: '2026-12-18',
      format: '3D',
      img: 'https://img/dune.jpg',
      url: 'https://a.example',
      bookingUrl: 'https://a.example/book',
      locationName: 'Anga Diamond',
      venues: [{ venue: 'Anga Diamond', venueKey: 'anga_diamond', bookingUrl: 'https://a.example/book' }],
    },
    {
      id: 'm2',
      title: 'Dune: Part Three IMAX',
      genres: ['Sci-Fi', 'Action'],
      date: '2026-12-18',
      format: 'IMAX',
      img: '',
      url: 'https://b.example',
      bookingUrl: 'https://b.example/book',
      locationName: 'Century Garden City',
      venues: [{ venue: 'Century Garden City', venueKey: 'century_garden_city', bookingUrl: 'https://b.example/book' }],
    },
  ];

  const deduped = dedupeCinemaMovies(movies);
  assert.equal(deduped.length, 1);
  assert.deepEqual(deduped[0].genres, ['Sci-Fi', 'Adventure', 'Action']);
  assert.equal(deduped[0].venues?.length, 2);

  const cinemaDbSrc = fs.readFileSync(path.resolve('src/lib/cinemaDb.ts'), 'utf8');
  assert.match(cinemaDbSrc, /from\('movie_genres'\)/);
  assert.match(cinemaDbSrc, /\.contains\('genres',\s*\[activeGenre\]\)/);
});
