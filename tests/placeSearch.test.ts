import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KENYA_BBOX,
  NAIROBI_CENTER,
  buildGoogleMapsUrl,
  buildPhotonSearchUrl,
  clearPhotonCacheForTests,
  formatPhotonFeature,
  parsePhotonFeatures,
  searchPhotonPlaces,
} from '../src/lib/photon.ts';
import {
  initialFolders,
  stripUntouchedDefaultFolders,
} from '../src/data/initialData.ts';
import type { CollectionFolder } from '../src/types.ts';

test('buildPhotonSearchUrl biases to Nairobi by default and locks bbox to Kenya', () => {
  const url = new URL(buildPhotonSearchUrl('Alchemist'));
  assert.equal(url.origin + url.pathname, 'https://photon.komoot.io/api/');
  assert.equal(url.searchParams.get('q'), 'Alchemist');
  assert.equal(url.searchParams.get('limit'), '8');
  assert.equal(url.searchParams.get('lang'), 'en');
  assert.equal(url.searchParams.get('lat'), String(NAIROBI_CENTER.lat));
  assert.equal(url.searchParams.get('lon'), String(NAIROBI_CENTER.lng));
  assert.equal(url.searchParams.get('bbox'), KENYA_BBOX);

  const customUrl = new URL(buildPhotonSearchUrl('Mombasa Beach', { lat: -4.0435, lng: 39.6682 }));
  assert.equal(customUrl.searchParams.get('lat'), '-4.0435');
  assert.equal(customUrl.searchParams.get('lon'), '39.6682');
});

test('formatPhotonFeature and parsePhotonFeatures extract coords, build subtitle, dedupe, and cap at 8', () => {
  const sample = formatPhotonFeature({
    geometry: { coordinates: [36.8019, -1.2675] },
    properties: {
      osm_id: 987654321,
      name: 'The Alchemist',
      street: 'Parklands Road',
      district: 'Westlands',
      city: 'Nairobi',
      state: 'Nairobi County',
    },
  });
  assert.deepEqual(sample, {
    name: 'The Alchemist',
    subtitle: 'Westlands, Nairobi',
    district: 'Westlands',
    lat: -1.2675,
    lng: 36.8019,
    osm_id: 987654321,
  });

  const features = Array.from({ length: 12 }, (_, i) => ({
    geometry: { coordinates: [36.8 + i * 0.001, -1.28 - i * 0.001] },
    properties: {
      osm_id: 100 + i,
      // Duplicate first entry deliberately (same name and subtitle)
      name: i === 1 ? 'Place 0' : `Place ${i}`,
      district: i === 1 ? 'Suburb 0' : `Suburb ${i}`,
      city: 'Nairobi',
    },
  }));
  const parsed = parsePhotonFeatures({ features }, 8);
  assert.equal(parsed.length, 8);
  assert.equal(parsed[0].name, 'Place 0');
  assert.equal(parsed[1].name, 'Place 2');
});

test('searchPhotonPlaces enforces min query length, session cache, and ~1 req/s rate limit', async () => {
  clearPhotonCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  const timestamps: number[] = [];

  globalThis.fetch = (async () => {
    fetchCount += 1;
    timestamps.push(Date.now());
    return new Response(
      JSON.stringify({
        features: [
          {
            geometry: { coordinates: [36.8219, -1.2921] },
            properties: {
              osm_id: 123,
              name: 'Java House',
              district: 'Kilimani',
              city: 'Nairobi',
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const short = await searchPhotonPlaces('a');
    assert.deepEqual(short, []);
    assert.equal(fetchCount, 0);

    const first = await searchPhotonPlaces('Java');
    assert.equal(first.length, 1);
    assert.equal(first[0].name, 'Java House');
    assert.equal(fetchCount, 1);

    // Same query (case-insensitive) hits session cache without hitting fetch
    const cached = await searchPhotonPlaces('java');
    assert.equal(cached.length, 1);
    assert.equal(fetchCount, 1);

    // Different query waits for the ~1s rate slot
    const second = await searchPhotonPlaces('Karen');
    assert.equal(second.length, 1);
    assert.equal(fetchCount, 2);
    assert.ok(timestamps[1] - timestamps[0] >= 950, `Expected >=950ms throttle, got ${timestamps[1] - timestamps[0]}ms`);
  } finally {
    globalThis.fetch = originalFetch;
    clearPhotonCacheForTests();
  }
});

test('buildGoogleMapsUrl formats standard Google Maps coordinates search link', () => {
  assert.equal(
    buildGoogleMapsUrl(-1.2675, 36.8019),
    'https://www.google.com/maps/search/?api=1&query=-1.2675,36.8019'
  );
});

test('initialFolders is empty and stripUntouchedDefaultFolders clears unused defaults only', () => {
  assert.deepEqual(initialFolders, []);

  const mixed: CollectionFolder[] = [
    { id: 'f-1', name: 'Weekend Vibes', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'f-2', name: 'Date Ideas', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'folder-1', name: 'Birthday Move', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'custom-1', name: 'Rooftop Bars', createdAt: '2026-01-02T00:00:00Z' },
  ];

  // Unused defaults are stripped; custom folder stays
  assert.deepEqual(
    stripUntouchedDefaultFolders(mixed, []).map((f) => f.id),
    ['custom-1']
  );

  // If a user actually saved an item into f-2, keep f-2 so nothing is lost
  assert.deepEqual(
    stripUntouchedDefaultFolders(mixed, [{ folderId: 'f-2' }]).map((f) => f.id),
    ['f-2', 'custom-1']
  );
});
