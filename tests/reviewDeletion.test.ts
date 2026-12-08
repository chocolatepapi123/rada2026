import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  executeDeleteMyReview,
  isOwnReview,
  recomputeReviewStats,
  removeReviewFromMap,
  removeReviewFromSpot,
} from '../src/lib/reviewUtils.ts';
import type { SpotItem } from '../src/types.ts';

function walkSrc(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkSrc(full));
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

test('isOwnReview compares review.user_id strictly against authenticated user ID (never handle/username)', () => {
  const myId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';

  assert.equal(
    isOwnReview({ user_id: myId, userHandle: '@someone', userName: 'Someone' } as any, myId),
    true
  );
  assert.equal(
    isOwnReview({ user_id: otherId, userHandle: '@me', userName: 'Me' } as any, myId),
    false
  );
  assert.equal(
    isOwnReview({ user_id: undefined, userHandle: '@me', userName: 'Me' } as any, myId),
    false
  );
  assert.equal(isOwnReview({ user_id: myId } as any, null), false);
  assert.equal(isOwnReview({ user_id: myId } as any, ''), false);
});

test('removeReviewFromSpot recalculates rating and reviewCount cleanly without altering shared spot photos', () => {
  const spot: SpotItem = {
    id: 'spot-1',
    title: 'Ankole Grill',
    category: 'Restaurants & Dining',
    neighborhood: 'Kilimani',
    address: 'Kilimani Rd',
    price: '$$',
    rating: '4.0',
    reviewCount: 2,
    img: 'https://cdn.example.com/shared-spot.jpg',
    images: ['https://cdn.example.com/shared-spot.jpg', 'https://cdn.example.com/second.jpg'],
    hasCoords: true,
    lat: -1.29,
    lng: 36.79,
    reviews: [
      {
        id: 'rev-a',
        user_id: 'u-1',
        userName: '@one',
        userHandle: '@one',
        userAvatar: '',
        rating: 5,
        date: '2026-12-01',
        comment: 'Great',
      },
      {
        id: 'rev-b',
        user_id: 'u-2',
        userName: '@two',
        userHandle: '@two',
        userAvatar: '',
        rating: 3,
        date: '2026-12-02',
        comment: 'Okay',
      },
    ],
  };

  const afterFirst = removeReviewFromSpot(spot, 'rev-b');
  assert.equal(afterFirst.reviews.length, 1);
  assert.equal(afterFirst.reviewCount, 1);
  assert.equal(afterFirst.rating, '5.0');
  assert.equal(afterFirst.img, 'https://cdn.example.com/shared-spot.jpg');
  assert.deepEqual(afterFirst.images, ['https://cdn.example.com/shared-spot.jpg', 'https://cdn.example.com/second.jpg']);

  const afterLast = removeReviewFromSpot(afterFirst, 'rev-a');
  assert.equal(afterLast.reviews.length, 0);
  assert.equal(afterLast.reviewCount, 0);
  assert.equal(afterLast.rating, '');
  assert.equal(afterLast.img, 'https://cdn.example.com/shared-spot.jpg');

  assert.deepEqual(recomputeReviewStats([{ rating: 4 }, { rating: 5 }]), {
    rating: '4.5',
    reviewCount: 2,
  });
});

test('removeReviewFromMap removes deleted review across exact and unclaimed-prefixed keys', () => {
  const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const map = {
    [`unclaimed-${uuid}`]: [
      { id: 'rev-1', rating: 4 },
      { id: 'rev-2', rating: 5 },
    ],
    otherSpot: [{ id: 'rev-3', rating: 3 }],
  };

  const next = removeReviewFromMap(map, 'rev-1', uuid);
  assert.deepEqual(next[`unclaimed-${uuid}`], [{ id: 'rev-2', rating: 5 }]);
  assert.deepEqual(next.otherSpot, [{ id: 'rev-3', rating: 3 }]);
});

test('executeDeleteMyReview calls delete_my_review with p_review_id and treats storage cleanup failures as non-fatal', async () => {
  const rpcCalls: Array<{ fn: string; params: { p_review_id: string } }> = [];
  const removeCalls: Array<{ bucket: string; paths: string[] }> = [];

  const result = await executeDeleteMyReview(
    {
      rpc: async (fn, params) => {
        rpcCalls.push({ fn, params });
        return {
          data: {
            deleted: true,
            review_id: params.p_review_id,
            spot_id: 'spot-9',
            deleted_by_admin: false,
            storage_bucket: 'rada-media',
            orphaned_photo_paths: ['u1/orphan-1.jpg'],
            caller_can_remove_files: true,
          },
          error: null,
        };
      },
      storage: {
        from: (bucket) => ({
          remove: async (paths) => {
            removeCalls.push({ bucket, paths });
            return { error: { message: 'storage temporary failure' } };
          },
        }),
      },
    },
    'rev-123'
  );

  assert.equal(result.deleted, true);
  assert.deepEqual(rpcCalls, [{ fn: 'delete_my_review', params: { p_review_id: 'rev-123' } }]);
  assert.deepEqual(removeCalls, [{ bucket: 'rada-media', paths: ['u1/orphan-1.jpg'] }]);

  // Also test thrown exception during storage cleanup still succeeds
  const resultOnThrow = await executeDeleteMyReview(
    {
      rpc: async () => ({
        data: {
          deleted: true,
          review_id: 'rev-456',
          spot_id: 'spot-9',
          deleted_by_admin: false,
          storage_bucket: 'rada-media',
          orphaned_photo_paths: ['u1/orphan-2.jpg'],
          caller_can_remove_files: true,
        },
        error: null,
      }),
      storage: {
        from: () => ({
          remove: async () => {
            throw new Error('network timeout');
          },
        }),
      },
    },
    'rev-456'
  );
  assert.equal(resultOnThrow.deleted, true);

  // When caller_can_remove_files is false, storage.remove must not be called
  let storageCalled = false;
  await executeDeleteMyReview(
    {
      rpc: async () => ({
        data: {
          deleted: true,
          review_id: 'rev-789',
          spot_id: 'spot-9',
          deleted_by_admin: false,
          storage_bucket: 'rada-media',
          orphaned_photo_paths: ['u1/shared.jpg'],
          caller_can_remove_files: false,
        },
        error: null,
      }),
      storage: {
        from: () => ({
          remove: async () => {
            storageCalled = true;
            return { error: null };
          },
        }),
      },
    },
    'rev-789'
  );
  assert.equal(storageCalled, false);

  // RPC errors must propagate with useful messages
  await assert.rejects(
    executeDeleteMyReview(
      {
        rpc: async () => ({
          data: null,
          error: { message: 'You can only delete your own review.' },
        }),
        storage: { from: () => ({ remove: async () => ({ error: null }) }) },
      },
      'rev-other'
    ),
    /You can only delete your own review\./
  );
});

test('UI wiring gates review 3-dot delete menu on owner user_id, uses RADAA confirm dialog, and forbids direct rada_reviews delete', () => {
  const overlaysSrc = readFileSync('src/components/Overlays.tsx', 'utf8');
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  const spotsTabSrc = readFileSync('src/components/SpotsTab.tsx', 'utf8');
  const homeTabSrc = readFileSync('src/components/HomeTab.tsx', 'utf8');
  const cloudSyncSrc = readFileSync('src/lib/cloudSync.ts', 'utf8');

  assert.equal(overlaysSrc.includes('isOwnReview(rev, authenticatedUserId)'), true);
  assert.equal(overlaysSrc.includes('aria-label="Review options"'), true);
  assert.equal(overlaysSrc.includes('Delete review?'), true);
  assert.equal(overlaysSrc.includes('deleteReviewError'), true);

  assert.equal(cloudSyncSrc.includes('executeDeleteMyReview'), true);
  assert.equal(appSrc.includes('cloud.deleteMyReview(String(review.id))'), true);
  assert.equal(appSrc.includes('REVIEW_DELETED_EVENT'), true);
  assert.equal(spotsTabSrc.includes('REVIEW_DELETED_EVENT'), true);
  assert.equal(homeTabSrc.includes('REVIEW_DELETED_EVENT'), true);
  assert.equal(spotsTabSrc.includes('user_id: rowUserId'), true);
  assert.equal(homeTabSrc.includes('user_id: rowUserId'), true);

  for (const file of walkSrc('src')) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      /\.from\(\s*['"]rada_reviews['"]\s*\)\s*\.delete\(/.test(content),
      false,
      `Found forbidden direct rada_reviews delete in ${file}`
    );
  }
});
