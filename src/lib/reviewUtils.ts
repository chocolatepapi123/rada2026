import type { Review, SpotItem } from '../types';

export const REVIEW_DELETED_EVENT = 'rada:review-deleted';

export interface ReviewDeletedDetail {
  reviewId: string;
  spotId: string;
}

/**
 * True only when an authenticated user is present and the review's authoritative
 * `user_id` matches `authenticatedUserId`. Never falls back to handles or names.
 */
export function isOwnReview(
  review: Pick<Review, 'user_id'> | { user_id?: unknown } | null | undefined,
  authenticatedUserId?: string | null
): boolean {
  if (!authenticatedUserId || !review || !review.user_id) return false;
  return String(review.user_id) === String(authenticatedUserId);
}

/**
 * Computes average rating (1 decimal) and review count from the remaining reviews.
 */
export function recomputeReviewStats(
  reviews: Array<Pick<Review, 'rating'>> | undefined
): { rating: string; reviewCount: number } {
  const list = Array.isArray(reviews) ? reviews : [];
  const count = list.length;
  if (count === 0) {
    return { rating: '', reviewCount: 0 };
  }
  const sum = list.reduce((acc, r) => acc + Number(r.rating || 0), 0);
  return {
    rating: (sum / count).toFixed(1),
    reviewCount: count,
  };
}

/**
 * Removes a deleted review from a SpotItem and recalculates rating & reviewCount
 * from the remaining reviews without altering shared spot images.
 */
export function removeReviewFromSpot(spot: SpotItem, reviewId: string): SpotItem {
  const targetId = String(reviewId);
  const remaining = (spot.reviews || []).filter((r) => String(r.id) !== targetId);
  const { rating, reviewCount } = recomputeReviewStats(remaining);
  return {
    ...spot,
    reviews: remaining,
    reviewCount,
    rating,
  };
}

/**
 * Removes a deleted review from a `{ [spotId]: Review[] }` cache map.
 */
export function removeReviewFromMap<T extends { id?: string | number }>(
  reviewMap: Record<string, T[]>,
  reviewId: string,
  spotId?: string | number | null
): Record<string, T[]> {
  const targetRevId = String(reviewId);
  const next: Record<string, T[]> = { ...reviewMap };
  const keys = Object.keys(next);
  const spotStr = spotId !== undefined && spotId !== null ? String(spotId) : null;
  const normalizedSpot = spotStr ? spotStr.replace(/^unclaimed-/i, '') : null;

  for (const key of keys) {
    if (
      spotStr === null ||
      key === spotStr ||
      key.replace(/^unclaimed-/i, '') === normalizedSpot ||
      (next[key] || []).some((r) => String(r.id) === targetRevId)
    ) {
      const filtered = (next[key] || []).filter((r) => String(r.id) !== targetRevId);
      if (filtered.length !== (next[key] || []).length) {
        next[key] = filtered;
      }
    }
  }
  return next;
}

export interface DeleteMyReviewResult {
  deleted: boolean;
  review_id: string;
  spot_id: string | number | null;
  deleted_by_admin: boolean;
  storage_bucket: string | null;
  orphaned_photo_paths: string[];
  caller_can_remove_files: boolean;
}

export interface DeleteMyReviewClient {
  rpc: (
    fn: string,
    params: { p_review_id: string }
  ) => Promise<{ data: any; error: { message?: string } | null }>;
  storage: {
    from: (bucket: string) => {
      remove: (paths: string[]) => Promise<{ error: { message?: string } | null }>;
    };
  };
}

export async function executeDeleteMyReview(
  client: DeleteMyReviewClient | null | undefined,
  reviewId: string
): Promise<DeleteMyReviewResult> {
  if (!client) {
    throw new Error('Could not connect to server. Please try again.');
  }

  const { data, error } = await client.rpc('delete_my_review', {
    p_review_id: reviewId,
  });

  if (error) throw new Error(error.message || 'Could not delete this review.');
  if (!data || !data.deleted) {
    throw new Error('Could not delete this review.');
  }

  if (
    data.caller_can_remove_files &&
    data.storage_bucket &&
    data.orphaned_photo_paths?.length
  ) {
    try {
      const { error: storageError } = await client.storage
        .from(data.storage_bucket)
        .remove(data.orphaned_photo_paths);
      if (storageError) {
        console.warn('Review photo storage cleanup warning:', storageError.message);
      }
    } catch (storageErr) {
      console.warn('Review photo storage cleanup exception:', storageErr);
    }
    // Do not treat storage cleanup failure as review deletion failure.
  }

  return data as DeleteMyReviewResult;
}

