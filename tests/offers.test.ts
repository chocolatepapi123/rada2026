import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapOfferRow,
  parseOfferExpiryMs,
  isOfferExpired,
  isOfferActive,
  formatOfferTimeRange,
  findSpotForOffer,
  safePosterUrl,
  safeExternalUrl,
  getOfferVisualAccent,
} from '../src/lib/offers.ts';
import type { SpotItem } from '../src/types.ts';

test('mapOfferRow maps Supabase rada_listings offer row and sanitizes URLs', () => {
  const row = {
    id: 'row-uuid-1',
    business_id: 'biz-uuid-1',
    title: 'Sunset Cocktail Hour',
    description: 'Two-for-one signature cocktails on the terrace',
    area: 'Westlands',
    status: 'published',
    created_at: '2026-12-01T10:00:00Z',
    data: {
      businessName: 'Skyline Lounge',
      category: 'Drinks',
      discount: '2-for-1',
      posterUrl: 'https://cdn.example.com/poster.jpg',
      bookingUrl: 'javascript:alert(1)',
      startsAt: '2026-12-05T17:00:00+03:00',
      endsAt: '2026-12-20T21:00:00+03:00',
      startTime: '17:00',
      endTime: '21:00',
      spotId: 'spot-99',
    },
  };

  const mapped = mapOfferRow(row);
  assert.equal(mapped.id, 'row-uuid-1');
  assert.equal(mapped.businessId, 'biz-uuid-1');
  assert.equal(mapped.businessName, 'Skyline Lounge');
  assert.equal(mapped.title, 'Sunset Cocktail Hour');
  assert.equal(mapped.area, 'Westlands');
  assert.equal(mapped.discount, '2-for-1');
  assert.equal(mapped.posterUrl, 'https://cdn.example.com/poster.jpg');
  assert.equal(mapped.bookingUrl, undefined);
  assert.equal(mapped.spotId, 'spot-99');
  assert.equal(mapped.status, 'published');
});

test('isOfferExpired and isOfferActive filter expired or non-published offers', () => {
  const now = new Date('2026-12-05T14:00:00Z');

  // Expired via endsAt
  assert.equal(
    isOfferExpired({ endsAt: '2026-12-04T23:59:00Z' }, now),
    true
  );
  // Expired via validUntil date-only in the past
  assert.equal(
    isOfferExpired({ validUntil: '2026-12-01' }, now),
    true
  );
  // Active via future endsAt
  assert.equal(
    isOfferExpired({ endsAt: '2026-12-10T20:00:00Z' }, now),
    false
  );
  // Human recurring label without explicit year does not falsely expire
  assert.equal(
    parseOfferExpiryMs('Fridays 5pm - 9pm'),
    null
  );
  assert.equal(
    isOfferExpired({ validUntil: 'Daily 4pm - 7pm' }, now),
    false
  );

  // Published + active vs draft
  assert.equal(
    isOfferActive(
      {
        id: '1',
        businessId: 'b1',
        businessName: 'Cafe',
        businessCategory: 'hospitality',
        title: 'Deal',
        description: 'Desc',
        category: 'Food',
        discount: '20% OFF',
        endsAt: '2026-12-10',
        status: 'published',
      },
      now
    ),
    true
  );
  assert.equal(
    isOfferActive(
      {
        id: '2',
        businessId: 'b1',
        businessName: 'Cafe',
        businessCategory: 'hospitality',
        title: 'Draft Deal',
        description: 'Desc',
        category: 'Food',
        discount: '20% OFF',
        endsAt: '2026-12-10',
        status: 'draft',
      },
      now
    ),
    false
  );
});

test('formatOfferTimeRange formats start and end dates/times cleanly', () => {
  assert.equal(
    formatOfferTimeRange({ startTime: '17:00', endTime: '20:00' }),
    '5:00 PM – 8:00 PM'
  );
  assert.equal(
    formatOfferTimeRange({ startsAt: '2026-12-05', endsAt: '2026-12-12', startTime: '09:00', endTime: '12:00' }),
    '5 Dec – 12 Dec · 9:00 AM – 12:00 PM'
  );
  assert.equal(
    formatOfferTimeRange({ validUntil: 'Valid weekends' }),
    'Valid weekends'
  );
});

test('findSpotForOffer matches by spotId, businessId, or venue/businessName', () => {
  const spots: SpotItem[] = [
    {
      id: 'spot-1',
      title: 'Koda Rooftop',
      category: 'Clubs & Lounges',
      neighborhood: 'Westlands',
      address: 'Mpaka Rd',
      price: 'Mid',
      rating: '4.5',
      reviewCount: 10,
      img: '',
      description: '',
      tags: [],
      businessId: 'biz-10',
    },
    {
      id: 'spot-2',
      title: 'Garden Bistro',
      category: 'Restaurants & Dining',
      neighborhood: 'Kilimani',
      address: 'Dennis Pritt',
      price: 'Mid',
      rating: '4.2',
      reviewCount: 4,
      img: '',
      description: '',
      tags: [],
    },
  ];

  assert.equal(
    findSpotForOffer(
      { id: 'o1', businessId: '', businessName: 'Other', businessCategory: 'hospitality', title: 'T', description: '', category: 'Food', discount: '', spotId: 'spot-2' },
      spots
    )?.id,
    'spot-2'
  );
  assert.equal(
    findSpotForOffer(
      { id: 'o2', businessId: 'biz-10', businessName: 'Any', businessCategory: 'hospitality', title: 'T', description: '', category: 'Drinks', discount: '' },
      spots
    )?.id,
    'spot-1'
  );
  assert.equal(
    findSpotForOffer(
      { id: 'o3', businessId: 'biz-999', businessName: 'Garden Bistro', businessCategory: 'hospitality', title: 'T', description: '', category: 'Food', discount: '' },
      spots
    )?.id,
    'spot-2'
  );
});

test('URL sanitizers and category visual accents behave safely', () => {
  assert.equal(safePosterUrl('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(safePosterUrl('/posters/a.png'), '/posters/a.png');
  assert.equal(safePosterUrl('javascript:alert(1)'), '');
  assert.equal(safeExternalUrl('example.com/deals'), 'https://example.com/deals');
  assert.equal(safeExternalUrl('data:text/html,<script>'), '');
  assert.equal(getOfferVisualAccent('Drinks').kind, 'drinks');
  assert.equal(getOfferVisualAccent('Food').kind, 'food');
  assert.equal(getOfferVisualAccent('Tickets').kind, 'tickets');
});
