import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EventItem } from '../src/types.ts';
import { FEATURED_EVENTS, mergeFeaturedEvents } from '../src/lib/featuredEvents.ts';

function makeLiveEvent(overrides: Partial<EventItem> & Pick<EventItem, 'id' | 'title'>): EventItem {
  return {
    category: 'concerts',
    date: 'Fri, 18 Dec 2026',
    location: 'Live Venue',
    lat: -1.3,
    lng: 36.8,
    img: '',
    goingCount: 99,
    url: 'https://example.com/live',
    artists: ['Live Artist'],
    tiers: [{ name: 'Live Tier', price: 'KES 999', priceValue: 999, currency: 'KES' }],
    description: 'Live description should not overwrite curated metadata.',
    startAt: '2026-12-18T12:00:00+03:00',
    endAt: '2026-12-18T22:00:00+03:00',
    source: 'supabase',
    host: 'Live Host',
    currency: 'KES',
    country: 'KE',
    categories: ['concerts'],
    priceMin: 999,
    tags: ['live'],
    ...overrides,
  };
}

test('mergeFeaturedEvents uses live Supabase poster for Safari Oontz while keeping curated metadata', () => {
  const liveSafariImg = 'https://xyz.supabase.co/storage/v1/object/public/events/safari-oontz.webp';
  const liveSafariGallery = [liveSafariImg, 'https://xyz.supabase.co/storage/v1/object/public/events/safari-oontz-2.webp'];
  const curatedSafari = FEATURED_EVENTS.find(e => e.id === 'rada-featured-solfest-safari-2026')!;
  const originalImg = curatedSafari.img;

  const merged = mergeFeaturedEvents([
    makeLiveEvent({
      id: 'live-safari-1',
      title: 'SolFest 2026 - Safari Oontz',
      img: liveSafariImg,
      images: liveSafariGallery,
    }),
  ]);

  const result = merged.find(e => e.id === 'rada-featured-solfest-safari-2026')!;
  assert.equal(result.img, liveSafariImg);
  assert.deepEqual(result.images, liveSafariGallery);

  // Curated metadata preserved
  assert.equal(result.title, curatedSafari.title);
  assert.equal(result.description, curatedSafari.description);
  assert.equal(result.date, curatedSafari.date);
  assert.equal(result.location, curatedSafari.location);
  assert.equal(result.priceMin, curatedSafari.priceMin);
  assert.deepEqual(result.tiers, curatedSafari.tiers);
  assert.equal(result.url, curatedSafari.url);
  assert.deepEqual(result.tags, curatedSafari.tags);

  // Hardcoded FEATURED_EVENTS entry must not be mutated
  assert.equal(curatedSafari.img, originalImg);
  // Matched live event must not be duplicated in the tail
  assert.equal(merged.some(e => e.id === 'live-safari-1'), false);
});

test('mergeFeaturedEvents uses live Supabase poster for Fan Show while keeping curated metadata', () => {
  const liveFanImg = 'https://xyz.supabase.co/storage/v1/object/public/events/fan-show.webp';
  const curatedFan = FEATURED_EVENTS.find(e => e.id === 'rada-featured-solfest-fan-2026')!;

  const merged = mergeFeaturedEvents([
    makeLiveEvent({
      id: 'live-fan-1',
      title: 'SolFest 2026 | Fan Show Experience',
      img: liveFanImg,
      images: undefined,
    }),
  ]);

  const result = merged.find(e => e.id === 'rada-featured-solfest-fan-2026')!;
  assert.equal(result.img, liveFanImg);
  assert.deepEqual(result.images, [liveFanImg]);

  // Curated metadata preserved
  assert.equal(result.title, curatedFan.title);
  assert.equal(result.description, curatedFan.description);
  assert.equal(result.date, curatedFan.date);
  assert.equal(result.priceMin, curatedFan.priceMin);
  assert.deepEqual(result.tiers, curatedFan.tiers);

  // Matched live event must not be duplicated in the tail
  assert.equal(merged.some(e => e.id === 'live-fan-1'), false);
});

test('mergeFeaturedEvents retains hardcoded poster when no live match or live poster exists', () => {
  const curatedSafari = FEATURED_EVENTS.find(e => e.id === 'rada-featured-solfest-safari-2026')!;
  const curatedFan = FEATURED_EVENTS.find(e => e.id === 'rada-featured-solfest-fan-2026')!;
  const curatedVip = FEATURED_EVENTS.find(e => e.id === 'rada-featured-solfest-2026')!;

  const merged = mergeFeaturedEvents([
    // Live match with empty/whitespace poster should fall back to hardcoded poster
    makeLiveEvent({
      id: 'live-fan-blank',
      title: 'SolFest 2026 | Fan Show',
      img: '   ',
      images: [],
    }),
    // Loosely related SolFest title must not match VIP, Safari Oontz, or Fan Show
    makeLiveEvent({
      id: 'live-solfest-other',
      title: 'SolFest 2026 Afterparty',
      img: 'https://xyz.supabase.co/storage/v1/object/public/events/afterparty.webp',
    }),
  ]);

  const safari = merged.find(e => e.id === 'rada-featured-solfest-safari-2026')!;
  const fan = merged.find(e => e.id === 'rada-featured-solfest-fan-2026')!;
  const vip = merged.find(e => e.id === 'rada-featured-solfest-2026')!;

  assert.equal(safari.img, curatedSafari.img);
  assert.deepEqual(safari.images, curatedSafari.images);
  assert.equal(fan.img, curatedFan.img);
  assert.deepEqual(fan.images, curatedFan.images);
  assert.equal(vip.img, curatedVip.img);
  assert.deepEqual(vip.images, curatedVip.images);
});

test('mergeFeaturedEvents includes unmatched live events and preserves featured ordering', () => {
  const unmatchedA = makeLiveEvent({
    id: 'live-unmatched-a',
    title: 'Kilimani Rooftop Jazz Session',
    img: 'https://xyz.supabase.co/storage/v1/object/public/events/jazz.jpg',
    images: ['https://xyz.supabase.co/storage/v1/object/public/events/jazz.jpg'],
  });
  const unmatchedB = makeLiveEvent({
    id: 'live-unmatched-b',
    title: 'Westlands Pottery Workshop',
    img: '',
    categories: ['arts'],
  });
  const matchedSafari = makeLiveEvent({
    id: 'live-safari-2',
    title: 'SolFest 2026 | Safari Oontz',
    img: 'https://xyz.supabase.co/storage/v1/object/public/events/safari-live.jpg',
  });

  const merged = mergeFeaturedEvents([unmatchedA, matchedSafari, unmatchedB]);

  assert.equal(merged.length, FEATURED_EVENTS.length + 2);
  assert.deepEqual(
    merged.slice(0, FEATURED_EVENTS.length).map(e => e.id),
    FEATURED_EVENTS.map(e => e.id),
  );
  assert.equal(merged[FEATURED_EVENTS.length].id, 'live-unmatched-a');
  assert.equal(merged[FEATURED_EVENTS.length].img, unmatchedA.img);
  assert.equal(merged[FEATURED_EVENTS.length + 1].id, 'live-unmatched-b');
  assert.ok(merged[FEATURED_EVENTS.length + 1].img.length > 0, 'unmatched event without image gets fallback poster');
});

test('mergeFeaturedEvents prefers live images when live img is blank and preserves metadata', () => {
  const liveGallery = [
    'https://xyz.supabase.co/storage/v1/object/public/events/safari-gallery-1.webp',
    'https://xyz.supabase.co/storage/v1/object/public/events/safari-gallery-2.webp',
  ];
  const merged = mergeFeaturedEvents([
    makeLiveEvent({
      id: 'live-safari-gallery',
      title: 'Safari Oontz Night',
      img: '',
      images: liveGallery,
    }),
  ]);

  const safari = merged.find(e => e.id === 'rada-featured-solfest-safari-2026')!;
  assert.equal(safari.img, liveGallery[0]);
  assert.deepEqual(safari.images, liveGallery);
});
