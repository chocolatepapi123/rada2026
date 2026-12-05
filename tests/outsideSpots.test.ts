import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapOutsideCategory,
  safeExternalWebsite,
  outsidePlaceToSpot,
  isMatchingSpotTitle,
  spotMatchesQueryBasic,
} from '../src/lib/outsideSpots.ts';

test('mapOutsideCategory maps external place types to RADAA categories and defaults to Hangouts & Leisure', () => {
  assert.equal(mapOutsideCategory('coffee_shop', 'Artcaffe'), 'Cafes & Bakeries');
  assert.equal(mapOutsideCategory('restaurant', 'Mama Oliech'), 'Restaurants');
  assert.equal(mapOutsideCategory('night_club', 'K1 Klubhouse'), 'Clubs & Lounges');
  assert.equal(mapOutsideCategory('rooftop bar', 'Sky Lounge'), 'Rooftops');
  assert.equal(mapOutsideCategory('ice_cream_shop', 'Delizia'), 'Desserts & Ice Cream');
  assert.equal(mapOutsideCategory('nyama_choma', 'Carnivore'), 'Nyama Choma & Grills');
  assert.equal(mapOutsideCategory('unknown_venue_type', 'Mysterious Venue'), 'Hangouts & Leisure');
  assert.equal(mapOutsideCategory('', 'Random Place'), 'Hangouts & Leisure');
});

test('safeExternalWebsite allows http/https URLs, normalizes bare domains, and rejects unsafe schemes', () => {
  assert.equal(safeExternalWebsite('https://radaa.app/spots'), 'https://radaa.app/spots');
  assert.equal(safeExternalWebsite('http://example.co.ke'), 'http://example.co.ke/');
  assert.equal(safeExternalWebsite('java.co.ke/menu'), 'https://java.co.ke/menu');
  assert.equal(safeExternalWebsite('javascript:alert(1)'), undefined);
  assert.equal(safeExternalWebsite('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(safeExternalWebsite('vbscript:msgbox'), undefined);
  assert.equal(safeExternalWebsite(''), undefined);
});

test('outsidePlaceToSpot converts external results without pre-filling missing contact fields or photos', () => {
  const spot = outsidePlaceToSpot({
    source: 'google_places',
    source_id: 'gp-123',
    name: 'Hidden Courtyard Cafe',
    address: 'Kilimani, Nairobi',
    lat: -1.291,
    lng: 36.785,
    category: 'cafe',
    phone: '',
    website: 'javascript:void(0)',
  });

  assert.equal(spot.isOutsidePlace, true);
  assert.equal(spot.outsideSource, 'google_places');
  assert.equal(spot.outsideSourceId, 'gp-123');
  assert.equal(spot.title, 'Hidden Courtyard Cafe');
  assert.equal(spot.category, 'Cafes & Bakeries');
  assert.equal(spot.address, 'Kilimani, Nairobi');
  assert.equal(spot.hasCoords, true);
  assert.equal(spot.phone, undefined);
  assert.equal(spot.website, undefined);
  assert.equal(spot.img, '');
  assert.deepEqual(spot.images, []);
  assert.deepEqual(spot.reviews, []);
  assert.equal(spot.reviewCount, 0);
});

test('isMatchingSpotTitle and spotMatchesQueryBasic handle normalization and multi-word queries', () => {
  assert.equal(isMatchingSpotTitle('Alchemist Bar!', '  alchemist bar '), true);
  assert.equal(isMatchingSpotTitle('Java House', 'Artcaffe'), false);

  const spot = outsidePlaceToSpot({
    source: 'osm',
    source_id: 'osm-9',
    name: 'Kofe Specialty Coffee',
    address: 'Lavington, Nairobi',
    category: 'cafe',
  });
  assert.equal(spotMatchesQueryBasic(spot, 'kofe lavington'), true);
  assert.equal(spotMatchesQueryBasic(spot, 'karen'), false);
});
