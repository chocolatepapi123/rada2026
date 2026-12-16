import { supabase, isSupabaseConfigured } from './supabase';
import type { BusinessAccount, BusinessOffer, SavedItem, CollectionFolder, OutingPlan, OutingAttendee, ChatConversation, HostAnalytics, HostControls, UserProfile, AdminUserRecord, PlatformStats, SpotItem, SubscriptionStatus, UnclaimedSpotInput, SpotClaimRequest, AdminPermissions } from '../types';
import { isPlatformAdmin, isOfficialAdmin, DEFAULT_DELEGATED_PERMISSIONS, SUPER_ADMIN_PERMISSIONS } from '../types';
import { STATUS_TTL_MS } from '../utils/statusLifecycle';
import { loadUnclaimedSpots } from './spotsFeed';
import { generateNewUserName, isLegacyWayneName, sanitizeUsername } from '../utils/userUtils';
import { logPlatformEvent } from './platformAnalytics';
import { updateAccountLook } from './accounts';
import { unlockMessageText } from './systemMessage';
import { mapOfferRow, isOfferActive } from './offers';
import { executeDeleteMyReview, type DeleteMyReviewResult } from './reviewUtils';
import {
  executeRevokeOutingAttendee,
  executeUpdateOuting,
  executeDeleteOuting,
  type UpdateOutingRpcParams,
} from './outingManagement';
import {
  applyOptimisticJoinRequest,
  restoreOutingsCache,
  writeOptimisticOutingsCache,
} from './outingBlocking';
import {
  fetchLiveProfilesByIds,
  rememberLiveProfile,
  type LiveProfileFetcher,
} from './profileDirectory';
import {
  assertNotStagingProductionWrite,
  isStagingEnv,
  makeStagingId,
  StagingSafetyError,
} from './appEnv';
import {
  getStagingDocumentSync,
  overlayEvents,
  overlayOutings,
  overlaySpots,
  stageDeleteRecord,
  stageMediaFile,
  stageUpsertRecord,
} from './stagingStore';


export type ListingKind = 'spot' | 'event' | 'offer';

export interface CloudListings {
  spot: any[];
  event: any[];
  offer: any[];
}

const MEDIA_BUCKET = 'rada-media';

// =====================================================================
// IMAGE UPLOADS
// =====================================================================
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not read image'));
    img.src = src;
  });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  try {
    const img = await loadImage(dataUrl);
    const maxSide = 1080;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');

    const isPng = dataUrl.startsWith('data:image/png');
    if (!isPng) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);

    const blob: Blob | null = await new Promise(res =>
      canvas.toBlob(res, isPng ? 'image/png' : 'image/jpeg', 0.78)
    );
    if (blob) return blob;
  } catch {
    // fall through to the raw conversion below
  }
  const res = await fetch(dataUrl);
  return await res.blob();
}

async function uploadDataUrl(dataUrl: string, uid: string): Promise<string> {
  if (isStagingEnv()) {
    // Never upload to production Supabase Storage from staging; keep compressed safe data URL in staged payload.
    return dataUrl;
  }
  if (!isSupabaseConfigured) return dataUrl;
  try {
    const blob = await dataUrlToBlob(dataUrl);
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;

    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, blob, {
      contentType: blob.type || 'image/jpeg',
      cacheControl: '31536000',
    });
    if (error) {
      console.warn('Storage upload fallback to dataUrl:', error.message);
      return dataUrl;
    }

    return supabase.storage.from(MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
  } catch (err) {
    console.warn('Image processing fallback to dataUrl:', err);
    return dataUrl;
  }
}

export async function uploadImagesDeep<T>(
  value: T,
  uid: string,
  cache: Map<string, string> = new Map()
): Promise<T> {
  if (typeof value === 'string') {
    if (value.startsWith('data:image/')) {
      if (!cache.has(value)) cache.set(value, await uploadDataUrl(value, uid));
      return cache.get(value) as unknown as T;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const out: any[] = [];
    for (const v of value) out.push(await uploadImagesDeep(v, uid, cache));
    return out as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(value as any)) {
      out[k] = await uploadImagesDeep(v as any, uid, cache);
    }
    return out as T;
  }
  return value;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isValidUuid(id: any): boolean {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/** Returns the value if it is already a valid UUID, otherwise generates a new one. */
export function toValidUuid(value?: unknown): string {
  if (isValidUuid(value)) return value as string;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// =====================================================================
// BUSINESSES
// =====================================================================
function rowToBusiness(row: any): BusinessAccount {
  const d = row.data && typeof row.data === 'object' ? row.data : {};
  const status = (
    row.verification_status ||
    row.verificationStatus ||
    d.verificationStatus ||
    (d.verified === true ? 'approved' : (d.verified === false && d.verificationStatus === 'rejected' ? 'rejected' : 'pending'))
  ) as 'pending' | 'approved' | 'rejected';

  const name = row.name || d.name || 'Unnamed Business';
  const category = (row.category || d.category || 'hospitality') as any;
  const neighborhood = row.neighborhood || d.neighborhood || 'Westlands';
  const address = row.address || d.address || `${neighborhood}, Nairobi`;
  const bio = row.bio || d.bio || `Official ${category} verified on RADAA.`;
  const logo = row.logo || d.logo || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=200&auto=format&fit=crop';
  const coverImage = row.cover_image || row.coverImage || d.coverImage || d.cover_image || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop';
  const ownerId = row.owner_id || row.ownerId || d.ownerId;

  return {
    ...d,
    id: String(row.id),
    name,
    category,
    email: row.email || d.email || '',
    phone: row.phone || d.phone || '',
    whatsapp: row.whatsapp || d.whatsapp || '',
    neighborhood,
    address,
    bio,
    logo,
    coverImage,
    ownerId,
    verified: status === 'approved',
    verificationStatus: status,
    verificationNote: row.verification_note || d.verificationNote || '',
    verifiedAt: row.verified_at || d.verifiedAt,
    verifiedBy: row.verified_by || d.verifiedBy,
    instagram: row.instagram || d.instagram || '',
    subscriptionStatus: (row.subscription_status || d.subscriptionStatus || 'none') as SubscriptionStatus,
    subscriptionPlan: row.subscription_plan || d.subscriptionPlan,
    subscriptionAmount: Number(row.subscription_amount ?? d.subscriptionAmount ?? 0) || undefined,
    subscriptionRenewsAt: row.subscription_renews_at || d.subscriptionRenewsAt,
    isSuspended: row.is_suspended === true || d.isSuspended === true,
    createdDate: row.created_at ? new Date(row.created_at).toISOString().split('T')[0] : (d.createdDate || new Date().toISOString().split('T')[0]),
    discography: d.discography || [`${name} Showcase 2026`],
    pinnedImages: d.pinnedImages || [coverImage],
  };
}

/**
 * Share one request between callers that ask at the same time (startup sync, feed refresh,
 * fetchSpots + fetchEvents + fetchOffers all need the same listings). Not a cache: once the
 * request finishes, the next call fetches fresh data again.
 */
function shareInFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) pending = fn().finally(() => { pending = null; });
    return pending;
  };
}

/** Starts a query immediately (Supabase queries are lazy) so two tables can load at the same time. */
function startQuery(q: PromiseLike<any>): Promise<any> {
  return Promise.resolve(q).catch((error: any) => ({ data: null, error }));
}

async function fetchBusinessesImpl(): Promise<BusinessAccount[] | null> {
  if (!isSupabaseConfigured) return null;
  const list: BusinessAccount[] = [];
  const seenIds = new Set<string>();
  // 'rada_businesses' is the single source of truth for businesses.
  // Everyone gets the public-safe view (no owner email, admin notes or billing amounts).
  // Rows the signed-in user may see in full (their own business, or every business for an admin)
  // come from the table itself and replace the public copy.
  try {
    const [pubRes, fullRes] = await Promise.all([
      startQuery(supabase.from('rada_businesses_public').select('*').order('created_at', { ascending: false })),
      startQuery(supabase.from('rada_businesses').select('*').order('created_at', { ascending: false })),
    ]);

    const merged = new Map<string, any>();
    if (!pubRes.error && Array.isArray(pubRes.data)) {
      for (const row of pubRes.data) merged.set(String(row.id), row);
    }
    if (!fullRes.error && Array.isArray(fullRes.data)) {
      for (const row of fullRes.data) merged.set(String(row.id), row);
    }
    if (pubRes.error && fullRes.error) {
      console.warn('fetch businesses failed:', pubRes.error?.message || fullRes.error?.message);
    }

    for (const row of merged.values()) {
      const b = rowToBusiness(row);
      if (!seenIds.has(b.id)) {
        seenIds.add(b.id);
        list.push(b);
      }
    }
  } catch (err) {
    console.warn('fetch from rada_businesses table failed:', err);
  }

  return list;
}
export const fetchBusinesses = shareInFlight(fetchBusinessesImpl);

/** Inserts/upserts business into 'rada_businesses' and 'businesses' */
export async function insertBusiness(biz: BusinessAccount, ownerId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('insertBusiness').message;
  if (!isSupabaseConfigured) return null;
  let clean: BusinessAccount;
  try {
    clean = await uploadImagesDeep(biz, ownerId);
  } catch (e) {
    return `photo upload failed: ${errMsg(e)}`;
  }

  const status = biz.verificationStatus || 'pending';
  const isApproved = status === 'approved';
  const safeOwnerId = isValidUuid(ownerId) ? ownerId : (isValidUuid(biz.ownerId) ? biz.ownerId : null);

  const businessDataPayload = {
    ...clean,
    id: biz.id,
    ownerId,
    verificationStatus: status,
    verified: isApproved,
  };

  // rada_businesses columns (confirmed from Supabase):
  //   id uuid, owner_id uuid NOT NULL, name text NOT NULL, slug, category,
  //   verification_status, verification_note, phone, email, city, area, data jsonb,
  //   created_at, updated_at.
  // Everything else (address, whatsapp, bio, logo, coverImage, ...) lives inside `data`.
  if (!isValidUuid(biz.id)) {
    return `business id is not a valid UUID: ${biz.id}`;
  }
  if (!safeOwnerId) {
    return 'you must be signed in (valid owner id) to create a business';
  }
  if (!biz.name || !biz.name.trim()) {
    return 'business name is required';
  }

  const radaPayload = {
    id: biz.id,
    owner_id: safeOwnerId,
    name: biz.name.trim(),
    category: biz.category || null,
    phone: biz.phone || null,
    email: biz.email || null,
    area: biz.neighborhood || null,
    verification_status: status,
    data: businessDataPayload,
  };

  try {
    const { error } = await supabase
      .from('rada_businesses')
      .upsert(radaPayload, { onConflict: 'id' });
    if (error) {
      console.warn('rada_businesses upsert error:', error.message);
      return error.message;
    }
    return null;
  } catch (err: any) {
    console.warn('rada_businesses upsert threw:', err);
    return err?.message || String(err);
  }
}

export async function updateBusiness(biz: BusinessAccount, uid: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('updateBusiness').message;
  if (!isSupabaseConfigured) return null;
  let clean: BusinessAccount;
  try {
    clean = await uploadImagesDeep(biz, uid);
  } catch (e) {
    return `photo upload failed: ${errMsg(e)}`;
  }

  const status = biz.verificationStatus || 'pending';
  const isApproved = status === 'approved';
  const businessDataPayload = {
    ...clean,
    id: biz.id,
    verificationStatus: status,
    verified: isApproved,
  };

  // 1. Update rada_businesses (NEVER pass 'verified' column!)
  try {
    let { error: rErr } = await supabase
      .from('rada_businesses')
      .update({
        name: biz.name,
        category: biz.category || null,
        phone: biz.phone || null,
        email: biz.email || null,
        area: biz.neighborhood || null,
        data: businessDataPayload,
        verification_status: status,
      })
      .eq('id', biz.id);

    if (rErr && (rErr.message?.includes('schema cache') || rErr.message?.includes('column'))) {
      await supabase
        .from('rada_businesses')
        .update({
          data: businessDataPayload,
        })
        .eq('id', biz.id);
    }
  } catch (e) {
    console.warn('rada_businesses update warning:', e);
  }


  return null;
}

export async function reviewBusiness(
  id: string,
  updates: Partial<BusinessAccount>
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('reviewBusiness').message;
  if (!isSupabaseConfigured) return null;
  const newStatus = updates.verificationStatus || (updates.verified ? 'approved' : 'pending');
  const isApproved = newStatus === 'approved';

  let hadSuccess = false;

  // 1. Update 'rada_businesses' table (NEVER pass top-level 'verified')
  try {
    const { data: row } = await supabase
      .from('rada_businesses')
      .select('data')
      .eq('id', id)
      .maybeSingle();

    const merged = {
      ...(row?.data || {}),
      ...updates,
      verificationStatus: newStatus,
      verified: isApproved,
    };

    let { error: rErr } = await supabase
      .from('rada_businesses')
      .update({
        data: merged,
        verification_status: newStatus,
      })
      .eq('id', id);

    if (rErr && (rErr.message?.includes('schema cache') || rErr.message?.includes('column'))) {
      const retry = await supabase
        .from('rada_businesses')
        .update({
          data: merged,
        })
        .eq('id', id);
      rErr = retry.error;
    }

    if (!rErr) hadSuccess = true;
  } catch (e) {
    console.warn('reviewBusiness rada_businesses warning:', e);
  }

  return hadSuccess ? null : 'Could not update verification status in database.';
}

// =====================================================================
// LISTINGS
// =====================================================================
// =====================================================================
// LISTINGS
// =====================================================================
async function fetchListingsImpl(): Promise<CloudListings | null> {
  if (!isSupabaseConfigured) return null;
  const out: CloudListings = { spot: [], event: [], offer: [] };
  const seenSpotIds = new Set<string>();
  const listingsReq = startQuery(supabase.from('rada_listings').select('*').order('created_at', { ascending: false }));

  // Listings come from 'rada_listings' (single source of truth). RLS hides other people's drafts.
  try {
    const { data, error } = await listingsReq;

    if (!error && data) {
      for (const row of data) {
        if (row.kind in out && row.data) {
          if (row.kind === 'spot') {
            if (row.data?.status === 'pending_approval' || row.data?.status === 'rejected' || row.status === 'pending_approval' || row.status === 'rejected') {
              continue;
            }
            const sid = String(row.id);
            const appSpotId = String(row.data?.id || '');
            const existing = out.spot.find(s => String(s.id) === sid || (appSpotId && String(s.id) === appSpotId));
            if (existing) {
              Object.assign(existing, row.data, {
                id: existing.id,
                merchantId: row.data?.merchantId || existing.merchantId || row.owner_id
              });
            } else if (!seenSpotIds.has(sid) && (!appSpotId || !seenSpotIds.has(appSpotId))) {
              seenSpotIds.add(sid);
              if (appSpotId) seenSpotIds.add(appSpotId);
              out.spot.push({
                ...row.data,
                merchantId: row.data?.merchantId || row.owner_id || row.data?.ownerId,
              });
            }
          } else if (row.kind === 'offer') {
            if (row.status !== 'published') continue;
            const mapped = mapOfferRow(row);
            if (isOfferActive(mapped)) out.offer.push(mapped);
          } else {
            (out as any)[row.kind].push(row.data);
          }
        }
      }
    }
  } catch (err) {
    console.warn('fetchListings rada_listings failed:', err);
  }

  if (isStagingEnv()) {
    const doc = getStagingDocumentSync();
    return {
      spot: overlaySpots(out.spot, doc),
      event: overlayEvents(out.event, doc),
      offer: out.offer,
    };
  }
  return out;
}
export const fetchListings = shareInFlight(fetchListingsImpl);

export function canEditSpot(
  spot: any,
  userId?: string | null,
  merchantBizIds: string[] = []
): boolean {
  if (!userId) return false;
  if (spot.merchantId && spot.merchantId === userId) return true;
  if (spot.ownerId && spot.ownerId === userId) return true;
  if (spot.businessId && merchantBizIds.includes(spot.businessId)) return true;
  // A spot someone suggested without owning it: only the person who suggested it can edit the text.
  if (spot.isUserUploaded && !spot.businessId && spot.submitted_by_user_id === userId) return true;
  return false;
}

export async function fetchSpots(): Promise<any[] | null> {
  const listings = await fetchListings();
  return listings ? listings.spot : null;
}

export async function fetchEvents(): Promise<any[] | null> {
  const listings = await fetchListings();
  return listings ? listings.event : null;
}

export async function fetchPublishedOffers(): Promise<BusinessOffer[] | null> {
  if (!isSupabaseConfigured || !supabase) return [];
  try {
    const { data, error } = await startQuery(
      supabase
        .from('rada_listings')
        .select('id, owner_id, business_id, title, description, area, status, data, created_at, updated_at')
        .eq('kind', 'offer')
        .eq('status', 'published')
        .order('created_at', { ascending: false })
    );
    if (error) {
      console.warn('fetchPublishedOffers rada_listings failed:', error.message);
      return null;
    }
    return (data || [])
      .map((row: any) => mapOfferRow(row))
      .filter((offer: BusinessOffer) => isOfferActive(offer));
  } catch (err) {
    console.warn('fetchPublishedOffers error:', err);
    return null;
  }
}

export async function fetchOffers(): Promise<BusinessOffer[] | null> {
  return fetchPublishedOffers();
}

/**
 * rada_listings.id is a UUID column, but the app's listings use numeric / text ids
 * (e.g. 1792256702908 or 'off-123'). We derive a stable UUID from kind + app id so the
 * same listing always maps to the same row (upsert works, delete works).
 * The original app id is preserved inside the `data` JSON, which is what the app reads back.
 */
function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0, k: number; i < str.length; i++) {
    k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 19), 2869860233);
  h3 = Math.imul(h1 ^ (h2 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h3 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export function listingUuid(kind: string, appId: string | number): string {
  const raw = String(appId);
  if (isValidUuid(raw)) return raw;
  const hex = cyrb128(`${kind}:${raw}`).map(n => n.toString(16).padStart(8, '0')).join('');
  const variant = ['8', '9', 'a', 'b'][parseInt(hex[16], 16) % 4];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function upsertListing(
  kind: ListingKind,
  item: any,
  businessId: string | undefined | null,
  ownerId: string
): Promise<string | null> {
  if (isStagingEnv()) {
    if (kind === 'offer') {
      return new StagingSafetyError('upsertListing(offer)').message;
    }
    const stagingType = kind === 'spot' ? 'spots' : 'events';
    const hasId = item?.id !== undefined && item?.id !== null && String(item.id).trim() !== '';
    const existingDoc = getStagingDocumentSync();
    const idStr = hasId ? String(item.id) : makeStagingId(stagingType);
    const alreadyStaged = Boolean(existingDoc?.[stagingType]?.[idStr]);
    try {
      await stageUpsertRecord(
        stagingType,
        {
          ...item,
          id: idStr,
          merchantId: ownerId || item?.merchantId,
          businessId: businessId ?? item?.businessId ?? null,
        },
        {
          isNew: !hasId || (!alreadyStaged && idStr.startsWith('stg-')),
          actor: ownerId || null,
        }
      );
      return null;
    } catch (e) {
      return errMsg(e);
    }
  }
  if (!isSupabaseConfigured) return null;
  if (!isValidUuid(ownerId)) {
    return 'you must be signed in (valid owner id) to save listings online';
  }

  let payload: any = item;
  if (kind === 'spot') {
    const { reviews, reviewCount, rating, ...rest } = item;
    payload = rest;
  } else if (kind === 'event') {
    const { goingCount, ...rest } = item;
    payload = rest;
  }

  try {
    payload = await uploadImagesDeep(payload, ownerId);
  } catch (e) {
    return `photo upload failed: ${errMsg(e)}`;
  }

  const bizRef = businessId ?? item.businessId ?? null;
  const safeBizUuid = isValidUuid(bizRef) ? bizRef : null;

  payload = {
    ...payload,
    merchantId: ownerId,
    businessId: bizRef,
  };

  // Persist to rada_listings (status is decided server-side: only approved businesses can publish)
  const row: any = {
    id: listingUuid(kind, item.id),
    kind,
    owner_id: ownerId,
    business_id: safeBizUuid,
    title: String(item.title || item.name || item.businessName || 'Untitled').slice(0, 300),
    description: item.description ? String(item.description) : null,
    area: item.neighborhood || item.location || item.storeLocation || null,
    data: payload,
    updated_at: new Date().toISOString(),
  };

  let { error } = await supabase.from('rada_listings').upsert(row, { onConflict: 'id' });

  if (error && (error.message?.includes('ON CONFLICT') || error.message?.includes('constraint'))) {
    const retry = await supabase.from('rada_listings').upsert(row, { onConflict: 'kind,id' });
    error = retry.error;
  }

  if (error) console.warn('rada_listings upsert error:', error.message);
  return error ? error.message : null;
}

export async function deleteListing(kind: ListingKind, id: string | number): Promise<string | null> {
  if (isStagingEnv()) {
    if (kind === 'offer') {
      return new StagingSafetyError('deleteListing(offer)').message;
    }
    try {
      await stageDeleteRecord(kind === 'spot' ? 'spots' : 'events', id, {
        note: `Deleted ${kind} in staging only`,
      });
      return null;
    } catch (e) {
      return errMsg(e);
    }
  }
  if (!isSupabaseConfigured) return null;
  const { error } = await supabase
    .from('rada_listings')
    .delete()
    .eq('kind', kind)
    .eq('id', listingUuid(kind, id));
  return error ? error.message : null;
}

// =====================================================================
// REVIEWS
// =====================================================================
/** Replaces snapshotted review author handles/avatars with live `public.profiles` data. */
export async function hydrateReviewIdentities(
  reviewsBySpot: Record<string, any[]>,
  fetchProfiles?: LiveProfileFetcher
): Promise<Record<string, any[]>> {
  const userIds: string[] = [];
  for (const list of Object.values(reviewsBySpot || {})) {
    for (const r of list || []) {
      const uid = r?.userId || r?.user_id;
      if (uid) userIds.push(String(uid));
    }
  }
  const profiles = await fetchLiveProfilesByIds(userIds, fetchProfiles);
  if (profiles.size === 0) return reviewsBySpot;

  const out: Record<string, any[]> = {};
  for (const [spotId, list] of Object.entries(reviewsBySpot || {})) {
    out[spotId] = (list || []).map((r) => {
      const uid = String(r?.userId || r?.user_id || '').trim();
      const live = profiles.get(uid);
      if (!live) return r;
      const nextHandle = live.handle || r.userHandle;
      const nextAvatar = live.avatarUrl || r.userAvatar;
      if (nextHandle === r.userHandle && nextHandle === r.userName && nextAvatar === r.userAvatar) {
        return r;
      }
      return {
        ...r,
        userHandle: nextHandle,
        userName: nextHandle,
        ...(nextAvatar !== undefined ? { userAvatar: nextAvatar } : {}),
      };
    });
  }
  return out;
}

async function fetchReviewsImpl(): Promise<Record<string, any[]> | null> {
  if (!isSupabaseConfigured) return null;
  const out: Record<string, any[]> = {};
  const seenIds = new Set<string>();
  const radaReviewsReq = startQuery(supabase.from('rada_reviews').select('*').order('created_at', { ascending: false }));

  try {
    const { data, error } = await radaReviewsReq;

    if (!error && data) {
      for (const row of data) {
        const spotId = String(row.spot_id);
        const revId = String(row.id);
        if (spotId && !seenIds.has(revId)) {
          seenIds.add(revId);
          const h = toHandle(row.data?.userHandle);
          const rowUserId = row.user_id ? String(row.user_id) : undefined;
          (out[spotId] = out[spotId] || []).push({
            rating: row.rating ?? undefined,
            comment: row.comment ?? undefined,
            ...row.data,
            id: revId,
            spotId,
            user_id: rowUserId,
            userId: rowUserId,
            userHandle: h,
            userName: h,
          });
        }
      }
    }
  } catch (err) {
    console.warn('fetchReviews from rada_reviews failed:', err);
  }

  return hydrateReviewIdentities(out);
}
export const fetchReviews = shareInFlight(fetchReviewsImpl);

export async function insertReview(spotId: number | string, review: any, userId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('insertReview').message;
  if (!isSupabaseConfigured) return null;
  let clean: any;
  try {
    clean = await uploadImagesDeep(review, userId);
  } catch (e) {
    return `photo upload failed: ${errMsg(e)}`;
  }

  clean.userHandle = toHandle(clean.userHandle);
  clean.userName = clean.userHandle;
  clean.user_id = userId;
  clean.userId = userId;
  const sId = String(spotId);
  const ratingNum = Math.min(5, Math.max(1, Math.round(Number(clean.rating || 5))));

  // 'rada_reviews' is the single source of truth. Rules (one review per user per spot,
  // 1-5 rating, hourly limit, no reviewing your own listing) are enforced in the database.
  try {
    // One review per person per spot: posting again edits the earlier review instead of adding a second one.
    let reviewId = String(clean.id);
    try {
      const { data: prev } = await supabase.from('rada_reviews').select('id').eq('user_id', userId).eq('spot_id', sId).limit(1);
      if (prev && prev[0]?.id) { reviewId = String(prev[0].id); clean.id = reviewId; }
    } catch { /* fall back to the new id */ }
    const radaRow = {
      id: reviewId,
      spot_id: sId,
      user_id: userId,
      rating: ratingNum,
      comment: clean.comment ? String(clean.comment).slice(0, 2000) : null,
      data: clean,
    };
    const { error: radaErr } = await supabase.from('rada_reviews').upsert(radaRow, { onConflict: 'id' });
    if (radaErr) {
      console.warn('insert into rada_reviews failed:', radaErr.message);
      return radaErr.message || 'Could not save review to database';
    }
    logPlatformEvent('review');
    return null;
  } catch (err) {
    console.warn('insert into rada_reviews failed:', err);
    return errMsg(err) || 'Could not save review to database';
  }
}

export type { DeleteMyReviewResult };

export async function deleteMyReview(reviewId: string): Promise<DeleteMyReviewResult> {
  assertNotStagingProductionWrite('deleteMyReview');
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Could not connect to server. Please try again.');
  }
  return executeDeleteMyReview(supabase as any, reviewId);
}

// =====================================================================
// STATUSES
// =====================================================================
function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (isNaN(diff) || diff < 60_000) return 'Just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Returns a clean ISO string, or undefined if the value is missing or not a valid date. */
function toIsoOrUndefined(value: unknown): string | undefined {
  if (!value) return undefined;
  const t = new Date(value as any).getTime();
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

/** Replaces snapshotted author handles/avatars on status posts and replies with live `public.profiles` data. */
export async function hydrateStatusIdentities(
  statuses: any[],
  fetchProfiles?: LiveProfileFetcher
): Promise<any[]> {
  if (!Array.isArray(statuses) || statuses.length === 0) return statuses;
  const userIds: string[] = [];
  for (const s of statuses) {
    if (s?.userId) userIds.push(String(s.userId));
    for (const r of s?.replies || []) {
      if (r?.userId) userIds.push(String(r.userId));
    }
  }
  const profiles = await fetchLiveProfilesByIds(userIds, fetchProfiles);
  if (profiles.size === 0) return statuses;

  return statuses.map((s) => {
    const live = profiles.get(String(s?.userId || '').trim());
    const nextHandle = live?.handle || s.handle;
    const nextAvatar = live?.avatarUrl || s.avatar;
    const nextReplies = Array.isArray(s.replies)
      ? s.replies.map((r: any) => {
          const rLive = profiles.get(String(r?.userId || '').trim());
          if (!rLive) return r;
          const rHandle = rLive.handle || r.handle;
          const rAvatar = rLive.avatarUrl || r.avatar;
          if (rHandle === r.handle && rHandle === r.author && rAvatar === r.avatar) return r;
          return {
            ...r,
            handle: rHandle,
            author: rHandle,
            ...(rAvatar !== undefined ? { avatar: rAvatar } : {}),
          };
        })
      : s.replies;

    if (
      nextHandle === s.handle &&
      nextHandle === s.author &&
      nextAvatar === s.avatar &&
      nextReplies === s.replies
    ) {
      return s;
    }
    return {
      ...s,
      handle: nextHandle,
      author: nextHandle,
      ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
      replies: nextReplies,
    };
  });
}

/** Updates handle/author/avatar locally on statuses and replies authored by `userId`. */
export function patchIdentityInStatuses(
  statuses: any[],
  userId: string,
  patch: { handle?: string; avatar?: string }
): { updated: any[]; changed: boolean } {
  if (!userId || !Array.isArray(statuses) || statuses.length === 0) {
    return { updated: statuses, changed: false };
  }
  const normalizedHandle = patch.handle !== undefined ? toHandle(patch.handle) : undefined;
  let changed = false;
  const updated = statuses.map((s) => {
    let itemChanged = false;
    let nextHandle = s.handle;
    let nextAuthor = s.author;
    let nextAvatar = s.avatar;
    if (s.userId === userId) {
      if (normalizedHandle && (s.handle !== normalizedHandle || s.author !== normalizedHandle)) {
        nextHandle = normalizedHandle;
        nextAuthor = normalizedHandle;
        itemChanged = true;
      }
      if (patch.avatar !== undefined && s.avatar !== patch.avatar) {
        nextAvatar = patch.avatar;
        itemChanged = true;
      }
    }
    let nextReplies = s.replies;
    if (Array.isArray(s.replies) && s.replies.length > 0) {
      let repliesChanged = false;
      const mapped = s.replies.map((r: any) => {
        if (r.userId !== userId) return r;
        let rc = false;
        let rh = r.handle;
        let ra = r.author;
        let rav = r.avatar;
        if (normalizedHandle && (r.handle !== normalizedHandle || r.author !== normalizedHandle)) {
          rh = normalizedHandle;
          ra = normalizedHandle;
          rc = true;
        }
        if (patch.avatar !== undefined && r.avatar !== patch.avatar) {
          rav = patch.avatar;
          rc = true;
        }
        if (!rc) return r;
        repliesChanged = true;
        return { ...r, handle: rh, author: ra, ...(rav !== undefined ? { avatar: rav } : {}) };
      });
      if (repliesChanged) {
        nextReplies = mapped;
        itemChanged = true;
      }
    }
    if (!itemChanged) return s;
    changed = true;
    return {
      ...s,
      handle: nextHandle,
      author: nextAuthor,
      ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
      replies: nextReplies,
    };
  });
  return { updated: changed ? updated : statuses, changed };
}

export async function fetchStatuses(): Promise<any[] | null> {
  if (!isSupabaseConfigured) return null;
  // Statuses live for 12 hours, so only ask for rows newer than that
  const cutoff = new Date(Date.now() - STATUS_TTL_MS).toISOString();
  const [st, rp] = await Promise.all([
    supabase
      .from('rada_statuses')
      .select('*')
      .is('hidden_at', null)
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false }),
    supabase
      .from('rada_status_replies')
      .select('*')
      .is('hidden_at', null)
      .gte('created_at', cutoff)
      .order('created_at', { ascending: true }),
  ]);
  if (st.error || rp.error) {
    console.warn('fetchStatuses failed:', st.error?.message || rp.error?.message);
    return null;
  }

  const repliesByStatus: Record<string, any[]> = {};
  for (const row of rp.data || []) {
    if (row?.hidden_at || row?.data?.hiddenAt) continue;
    const rh = toHandle(row.data?.handle);
    (repliesByStatus[row.status_id] = repliesByStatus[row.status_id] || []).push({
      ...row.data,
      author: rh,
      handle: rh,
      id: row.id,
      userId: row.user_id ? String(row.user_id) : row.data?.userId,
      timeAgo: timeAgo(row.created_at),
    });
  }

  // created_at and user_id come from the table columns (server time, not the phone clock)
  // so the 12-hour expiry and "is this my status" checks in utils/statusLifecycle.ts work.
  const rawStatuses = (st.data || [])
    .filter((row: any) => !row?.hidden_at && !row?.data?.hiddenAt)
    .map((row: any) => {
    const createdAt = toIsoOrUndefined(row.created_at) || toIsoOrUndefined(row.data?.createdAt);
    const sh = toHandle(row.data?.handle);
    return {
      ...row.data,
      author: sh,
      handle: sh,
      id: row.id,
      userId: row.user_id ? String(row.user_id) : row.data?.userId,
      createdAt,
      timeAgo: timeAgo(row.created_at),
      replies: repliesByStatus[row.id] || [],
    };
  });
  return hydrateStatusIdentities(rawStatuses);
}

export async function insertStatus(post: any, userId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('insertStatus').message;
  if (!isSupabaseConfigured) return null;
  const { replies, timeAgo: _ta, ...rest } = post;
  let clean: any;
  try {
    clean = await uploadImagesDeep(rest, userId);
  } catch (e) {
    return `photo upload failed: ${errMsg(e)}`;
  }
  clean.handle = toHandle(clean.handle);
  clean.author = clean.handle;
  const { error } = await supabase.from('rada_statuses').insert({
    id: String(post.id),
    user_id: userId,
    data: clean,
  });
  return error ? error.message : null;
}

/**
 * Deletes one of the signed-in user's statuses (used by "Delete Status" and when a new
 * status replaces the old one). Needs a delete policy on rada_statuses, for example:
 *   create policy "owner deletes own status" on rada_statuses
 *     for delete using (auth.uid() = user_id);
 */
export async function deleteStatusFromCloud(statusId: string, userId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('deleteStatusFromCloud').message;
  if (!isSupabaseConfigured) return null;
  const { data, error } = await supabase
    .from('rada_statuses')
    .delete()
    .eq('id', String(statusId))
    .eq('user_id', userId)
    .select('id');
  if (error) return error.message;
  if (!data || data.length === 0) {
    // Not found online (never synced) or blocked by row-level security
    console.warn('deleteStatusFromCloud: no row deleted for', statusId);
  }
  return null;
}

export async function insertStatusReply(statusId: string, reply: any, userId: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('insertStatusReply').message;
  if (!isSupabaseConfigured) return null;
  const { timeAgo: _ta, ...restReply } = reply;
  const rest = { ...restReply, handle: toHandle(restReply.handle), author: toHandle(restReply.handle) };
  const { error } = await supabase.from('rada_status_replies').insert({
    id: String(reply.id),
    status_id: String(statusId),
    user_id: userId,
    data: rest,
  });
  return error ? error.message : null;
}

// =====================================================================
// GOING
// =====================================================================
export async function fetchGoing(uid?: string): Promise<{ counts: Record<string, number>; mine: number[] } | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await supabase.from('rada_going').select('event_id,user_id');
  if (error) {
    console.warn('fetchGoing failed:', error.message);
    return null;
  }
  const counts: Record<string, number> = {};
  const mine: number[] = [];
  for (const row of data || []) {
    counts[row.event_id] = (counts[row.event_id] || 0) + 1;
    if (uid && row.user_id === uid) mine.push(Number(row.event_id));
  }
  return { counts, mine };
}

export async function setGoing(eventId: number | string, uid: string, going: boolean): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('setGoing').message;
  if (!isSupabaseConfigured) return null;
  if (going) {
    const { error } = await supabase
      .from('rada_going')
      .upsert({ event_id: String(eventId), user_id: uid }, { onConflict: 'event_id,user_id', ignoreDuplicates: true });
    return error ? error.message : null;
  }
  const { error } = await supabase
    .from('rada_going')
    .delete()
    .eq('event_id', String(eventId))
    .eq('user_id', uid);
  return error ? error.message : null;
}

// =====================================================================
// USER DATA
// =====================================================================
export async function fetchUserData(uid: string): Promise<Record<string, any> | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await supabase.from('rada_user_data').select('key,data').eq('user_id', uid);
  if (error) {
    console.warn('fetchUserData failed:', error.message);
    return null;
  }
  const out: Record<string, any> = {};
  for (const row of data || []) out[row.key] = row.data;
  return out;
}

export async function saveUserData(
  uid: string,
  bundle: Record<string, any>
): Promise<{ error: string | null; cleaned: Record<string, any> }> {
  if (isStagingEnv()) return { error: new StagingSafetyError('saveUserData').message, cleaned: bundle };
  if (!isSupabaseConfigured) return { error: null, cleaned: bundle };
  let cleaned: Record<string, any>;
  try {
    cleaned = await uploadImagesDeep(bundle, uid);
  } catch (e) {
    return { error: `photo upload failed: ${errMsg(e)}`, cleaned: bundle };
  }
  const rows = Object.entries(cleaned).map(([key, data]) => ({
    user_id: uid,
    key,
    data,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from('rada_user_data').upsert(rows, { onConflict: 'user_id,key' });
  return { error: error ? error.message : null, cleaned };
}

// =====================================================================
// PUBLIC IDENTITY (username-only visibility)
// =====================================================================
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const USERNAME_REGEX = /^[a-z0-9_-]{3,20}$/;
const AVATAR_BUCKET = 'avatars';
const FALLBACK_HANDLE = '@explorer';

/** Lowercases and strips a leading "@" and whitespace. */
export function normalizeUsername(raw: string): string {
  return (raw || '').trim().replace(/^@+/, '').toLowerCase();
}

/** Returns an error message, or null when the format is valid. */
export function validateUsernameFormat(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (!u) return 'Enter a username.';
  if (u.length < USERNAME_MIN) return `At least ${USERNAME_MIN} characters.`;
  if (u.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters.`;
  if (!USERNAME_REGEX.test(u)) return 'Use only lowercase letters, numbers, _ and -.';
  return null;
}

/**
 * Turns anything into a safe public "@handle". Emails and phone numbers are never used:
 * if the value looks like one (or is not a valid username) we fall back to a neutral handle.
 */
export function toHandle(value?: unknown): string {
  const u = normalizeUsername(typeof value === 'string' ? value : '');
  return USERNAME_REGEX.test(u) ? `@${u}` : FALLBACK_HANDLE;
}

export interface UsernameCheck {
  available: boolean;
  error: string | null; // set when the check itself failed (network etc.)
}

/**
 * Live availability check. Tries the `check_username_available` RPC first, then falls back
 * to querying `profiles`. `currentUid` lets a user keep their own existing username.
 *
 * Suggested SQL (run once in Supabase):
 *   alter table profiles add column if not exists username text;
 *   create unique index if not exists profiles_username_key on profiles (lower(username));
 *   create or replace function check_username_available(username_to_check text)
 *   returns boolean language sql security definer as $$
 *     select not exists (select 1 from profiles where lower(username) = lower(username_to_check)
 *                        and id is distinct from auth.uid());
 *   $$;
 *   grant execute on function check_username_available(text) to anon, authenticated;
 */
export async function checkUsernameAvailable(raw: string, currentUid?: string): Promise<UsernameCheck> {
  const username = normalizeUsername(raw);
  const formatError = validateUsernameFormat(username);
  if (formatError) return { available: false, error: formatError };
  if (!isSupabaseConfigured) return { available: true, error: null };

  try {
    const rpc = await supabase.rpc('check_username_available', { username_to_check: username });
    if (!rpc.error && typeof rpc.data === 'boolean') {
      return { available: rpc.data, error: null };
    }
  } catch {
    // fall through to the table query
  }

  // The direct table lookup can no longer see other people's profiles (privacy lockdown),
  // so it would wrongly report every name as free. Fail safely instead.
  return { available: false, error: 'Could not check availability. Try again.' };
}

/** Saves the username (re-validates format and availability first). */
export async function updateUsername(uid: string, raw: string): Promise<{ error: string | null; username?: string }> {
  const username = normalizeUsername(raw);
  const formatError = validateUsernameFormat(username);
  if (formatError) return { error: formatError };
  if (!isSupabaseConfigured || !uid) return { error: null, username };

  const check = await checkUsernameAvailable(username, uid);
  if (check.error) return { error: check.error };
  if (!check.available) return { error: 'Username taken' };

  try {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('profiles')
      .update({ username, updated_at: now })
      .eq('id', uid)
      .select('id');
    let err = error;
    if (!err && (!data || data.length === 0)) {
      // No profile row yet
      err = (await supabase.from('profiles').upsert({ id: uid, username, updated_at: now }, { onConflict: 'id' })).error;
    }
    if (err) {
      // 23505 = unique violation: someone grabbed it between the check and the save
      if ((err as any).code === '23505' || /duplicate|unique/i.test(err.message || '')) {
        return { error: 'Username taken' };
      }
      return { error: err.message };
    }
    try { await supabase.auth.updateUser({ data: { username } }); } catch {}
    return { error: null, username };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

export const NAME_MAX = 40;

/**
 * Older signups and DB defaults used "Explorer", "lowkey wayne", or "Wayne waweru".
 * Sanitizes any legacy or blank values to "new_user_(random 2 numbers)".
 */
export function cleanDisplayName(value?: unknown): string {
  const n = typeof value === 'string' ? value.trim() : '';
  if (!n || isLegacyWayneName(n)) {
    return generateNewUserName();
  }
  return n;
}

export function cleanAvatarUrl(value?: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  if (url.includes('photo-1535713875002-d1d0cf377fde') || url.includes('photo-1534528741775')) {
    return '';
  }
  return url;
}
const IDENTITY_CACHE_PREFIX = 'rada_profile_identity_';

export interface ProfileIdentity {
  name?: string;
  username?: string;
  avatarUrl?: string;
  bio?: string;
  isCreator?: boolean;
}

/** Last known identity for this user, so modals show the right values instantly on reopen. */
export function readCachedIdentity(uid?: string): ProfileIdentity | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(IDENTITY_CACHE_PREFIX + uid);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProfileIdentity;
    if (parsed.name) parsed.name = cleanDisplayName(parsed.name);
    if (parsed.username && isLegacyWayneName(parsed.username)) parsed.username = parsed.name || generateNewUserName();
    if (parsed.avatarUrl) parsed.avatarUrl = cleanAvatarUrl(parsed.avatarUrl);
    return parsed;
  } catch {
    return null;
  }
}

export function cacheIdentity(uid: string, patch: ProfileIdentity): void {
  try {
    localStorage.setItem(IDENTITY_CACHE_PREFIX + uid, JSON.stringify({ ...(readCachedIdentity(uid) || {}), ...patch }));
  } catch {}
}

/**
 * Reads display name, username and avatar from `profiles` (column-agnostic: display_name,
 * full_name or name), falling back to auth metadata, then to the local cache.
 */
export async function fetchProfileIdentity(uid: string): Promise<ProfileIdentity | null> {
  if (!uid) return null;
  if (!isSupabaseConfigured) {
    const c = readCachedIdentity(uid);
    return c ? {
      ...c,
      ...(c.name !== undefined ? { name: cleanDisplayName(c.name) } : {}),
      ...(c.username !== undefined ? { username: sanitizeUsername(c.username, c.name) } : {}),
      ...(c.avatarUrl !== undefined ? { avatarUrl: cleanAvatarUrl(c.avatarUrl) } : {})
    } : null;
  }

  // Precedence: profiles row (server truth) > local cache (last save) > auth metadata (gap filler only).
  const row: ProfileIdentity = {};
  let rowHasName = false;
  try {
    const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle();
    if (data) {
      if (typeof data.display_name === 'string' && data.display_name.trim()) {
        row.name = cleanDisplayName(data.display_name);
        rowHasName = true;
      } else {
        const legacy = data.full_name || data.name;
        if (legacy && legacy.trim()) {
          row.name = cleanDisplayName(legacy);
          rowHasName = true;
        }
      }
      if (data.username) {
        const u = normalizeUsername(String(data.username));
        row.username = isLegacyWayneName(u) ? (row.name || generateNewUserName()) : u;
      } else if (row.name) {
        row.username = row.name;
      }
      if (data.avatar_url) row.avatarUrl = cleanAvatarUrl(data.avatar_url);
      if (typeof data.bio === 'string') row.bio = data.bio;
      if (data.is_creator === true || data.account_type === 'professional') row.isCreator = true;
      else if (data.is_creator === false) row.isCreator = false;
    }
  } catch {}

  const meta: ProfileIdentity = {};
  if (!rowHasName || !row.username || !row.avatarUrl) {
    try {
      const { data: auth } = await supabase.auth.getUser();
      const m: any = auth?.user?.user_metadata || {};
      const metaName = m.display_name || m.full_name || m.name;
      const metaAvatar = m.avatar_url || m.picture;
      if (!rowHasName && metaName) meta.name = cleanDisplayName(metaName);
      if (!row.username && m.username) {
        const u = normalizeUsername(String(m.username));
        meta.username = isLegacyWayneName(u) ? (meta.name || generateNewUserName()) : u;
      }
      if (!row.avatarUrl && metaAvatar) meta.avatarUrl = cleanAvatarUrl(metaAvatar);
    } catch {}
  }

  const merged: ProfileIdentity = { ...meta, ...(readCachedIdentity(uid) || {}), ...row };
  if (merged.name !== undefined) merged.name = cleanDisplayName(merged.name);
  if (!merged.username || isLegacyWayneName(merged.username)) {
    merged.username = merged.name || generateNewUserName();
  }
  if (merged.avatarUrl !== undefined) merged.avatarUrl = cleanAvatarUrl(merged.avatarUrl);
  if (Object.keys(merged).length === 0) return null;
  cacheIdentity(uid, merged);
  return merged;
}

const isAutoPlaceholderName = (value?: unknown): boolean => {
  const s = typeof value === 'string' ? value.trim() : '';
  return !s || isLegacyWayneName(s) || /^new_user_\d+$/i.test(s);
};

export function slugifyUsernameSeed(rawName?: string | null): string {
  const cleaned = String(rawName || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .replace(/_+/g, '_');
  return cleaned.slice(0, USERNAME_MAX);
}

export function extractAuthUserProfileDefaults(user: {
  id?: string;
  email?: string | null;
  user_metadata?: Record<string, any> | null;
} | null | undefined): { displayName: string; avatarUrl: string; usernameSeed: string } {
  const m = user?.user_metadata || {};
  const rawName = [m.display_name, m.full_name, m.name]
    .find((v) => typeof v === 'string' && v.trim() && !isLegacyWayneName(v));
  const displayName = rawName ? String(rawName).trim().slice(0, NAME_MAX) : '';
  const rawAvatar = [m.avatar_url, m.picture].find((v) => typeof v === 'string' && v.trim());
  const avatarUrl = rawAvatar ? cleanAvatarUrl(rawAvatar) : '';
  const explicitUsername = typeof m.username === 'string' ? normalizeUsername(m.username) : '';
  const usernameSeed = USERNAME_REGEX.test(explicitUsername)
    ? explicitUsername
    : slugifyUsernameSeed(displayName);
  return { displayName, avatarUrl, usernameSeed };
}

async function pickUniqueUsername(seed: string, uid: string): Promise<string> {
  const candidates: string[] = [];
  if (USERNAME_REGEX.test(seed)) {
    candidates.push(seed);
    const suffix = String(Math.floor(10 + Math.random() * 90));
    const trimmed = seed.slice(0, Math.max(1, USERNAME_MAX - suffix.length - 1)).replace(/[_-]+$/, '');
    if (trimmed) candidates.push(`${trimmed}_${suffix}`);
  }
  candidates.push(generateNewUserName(), generateNewUserName());

  for (const cand of candidates) {
    if (!USERNAME_REGEX.test(cand)) continue;
    const chk = await checkUsernameAvailable(cand, uid);
    if (chk.available) return cand;
  }
  return generateNewUserName();
}

/**
 * Ensures a signed-in user (including Google OAuth signups) has a `profiles` row populated
 * with safe default name, handle, and avatar from their auth metadata when missing.
 */
export async function ensureProfileForAuthUser(
  user: { id: string; email?: string | null; user_metadata?: Record<string, any> | null; app_metadata?: Record<string, any> | null } | null | undefined,
  opts?: { isFirstSession?: boolean }
): Promise<{ created: boolean }> {
  const uid = user?.id;
  if (!uid || !isSupabaseConfigured) return { created: false };

  const { displayName, avatarUrl, usernameSeed } = extractAuthUserProfileDefaults(user);
  const now = new Date().toISOString();

  try {
    const { data: existing, error: fetchErr } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', uid)
      .maybeSingle();

    if (fetchErr) return { created: false };

    if (!existing) {
      const username = await pickUniqueUsername(usernameSeed, uid);
      const finalName = displayName || username;
      const baseRow: Record<string, any> = {
        id: uid,
        username,
        updated_at: now,
      };
      if (avatarUrl) baseRow.avatar_url = avatarUrl;

      const attempts: Record<string, any>[] = [
        { ...baseRow, display_name: finalName, ...(user.email ? { email: user.email } : {}) },
        { ...baseRow, full_name: finalName, ...(user.email ? { email: user.email } : {}) },
        { ...baseRow, display_name: finalName },
        baseRow,
        { id: uid, username },
      ];

      let inserted = false;
      for (const payload of attempts) {
        const res = await supabase.from('profiles').upsert(payload, { onConflict: 'id' });
        if (!res.error) {
          inserted = true;
          break;
        }
        if ((res.error as any).code === '23505' || /duplicate|unique/i.test(res.error.message || '')) {
          const fallbackUser = generateNewUserName();
          payload.username = fallbackUser;
          const retry = await supabase.from('profiles').upsert(payload, { onConflict: 'id' });
          if (!retry.error) {
            inserted = true;
            break;
          }
        }
        if (!isColumnError(res.error.message)) break;
      }

      if (inserted) {
        cacheIdentity(uid, {
          name: finalName,
          username,
          ...(avatarUrl ? { avatarUrl } : {}),
        });
      }
      return { created: inserted };
    }

    // Row already exists (for example created by the DB auth trigger). Fill only blank/placeholder
    // fields with Google defaults so customized user profiles are never overwritten.
    const patch: Record<string, any> = {};
    const existingName =
      typeof existing.display_name === 'string'
        ? existing.display_name
        : typeof existing.full_name === 'string'
        ? existing.full_name
        : typeof existing.name === 'string'
        ? existing.name
        : '';

    const canFillName =
      Boolean(displayName) &&
      (!existingName.trim() ||
        isLegacyWayneName(existingName) ||
        (opts?.isFirstSession && isAutoPlaceholderName(existingName)));

    if (canFillName) {
      if ('display_name' in existing || !('full_name' in existing)) patch.display_name = displayName;
      else patch.full_name = displayName;
    }

    if (avatarUrl && !cleanAvatarUrl(existing.avatar_url)) {
      patch.avatar_url = avatarUrl;
    }

    if (!existing.username || isLegacyWayneName(existing.username)) {
      patch.username = await pickUniqueUsername(usernameSeed, uid);
    }

    if (Object.keys(patch).length > 0) {
      const { error: updErr } = await supabase
        .from('profiles')
        .update({ ...patch, updated_at: now })
        .eq('id', uid);
      if (updErr && isColumnError(updErr.message) && patch.display_name) {
        const { display_name, ...rest } = patch;
        await supabase
          .from('profiles')
          .update({ ...rest, full_name: display_name, updated_at: now })
          .eq('id', uid);
      }
    }

    return { created: false };
  } catch (err) {
    console.warn('[RADA Auth] ensureProfileForAuthUser failed:', err);
    return { created: false };
  }
}

let nameColumn: string | null = null;

/**
 * Persists display name and/or username to `profiles` in one go (plus auth metadata and a
 * local cache). Username goes through updateUsername(), which re-validates uniqueness.
 */
export async function saveProfileDetails(
  uid: string,
  fields: { name?: string; username?: string }
): Promise<{ error: string | null }> {
  const name = fields.name === undefined ? undefined : fields.name.trim();
  if (name !== undefined) {
    if (name.length > NAME_MAX) return { error: `Display name must be ${NAME_MAX} characters or fewer.` };
  }
  if (fields.username !== undefined) {
    const formatError = validateUsernameFormat(fields.username);
    if (formatError) return { error: formatError };
  }

  if (!isSupabaseConfigured || !uid) {
    cacheIdentity(uid || 'guest', {
      ...(name !== undefined ? { name } : {}),
      ...(fields.username !== undefined ? { username: normalizeUsername(fields.username) } : {}),
    });
    return { error: null };
  }

  if (fields.username !== undefined) {
    const r = await updateUsername(uid, fields.username);
    if (r.error) return { error: r.error };
    cacheIdentity(uid, { username: r.username });
  }

  if (name !== undefined) {
    let saved = false;
    const candidates = nameColumn ? [nameColumn] : ['display_name', 'full_name', 'name'];
    for (const col of candidates) {
      const now = new Date().toISOString();
      try {
        const { data, error } = await supabase.from('profiles').update({ [col]: name, updated_at: now }).eq('id', uid).select('id');
        if (!error && data && data.length > 0) { saved = true; nameColumn = col; break; }
        if (!error) {
          const up = await supabase.from('profiles').upsert({ id: uid, [col]: name, updated_at: now }, { onConflict: 'id' });
          if (!up.error) { saved = true; nameColumn = col; break; }
        }
      } catch {}
    }
    // Always mirror into auth metadata so the name survives even if the profiles column is missing
    try {
      const { error } = await supabase.auth.updateUser({ data: { display_name: name, full_name: name } });
      if (!error) saved = true;
    } catch {}
    if (!saved) return { error: 'Could not save display name. Please try again.' };
    cacheIdentity(uid, { name });
  }

  return { error: null };
}

const BIO_MAX = 160;
const isColumnError = (msg?: string) => /column|schema cache/i.test(msg || '');

/**
 * Single write path for the profile identity used by BOTH UserProfileModal and
 * AccountSettingsModal. Writes `username` AND `display_name` to `profiles` in one upsert,
 * mirrors them into auth metadata and the local cache, and returns the normalized values so
 * the caller can pass them straight to onProfileChange.
 *
 * Suggested SQL (run once in Supabase):
 *   alter table profiles add column if not exists display_name text;
 *   alter table profiles add column if not exists bio text;
 */
export async function saveUnifiedProfile(
  uid: string,
  fields: { name: string; username: string; bio?: string }
): Promise<{ error: string | null; name?: string; username?: string; bio?: string; bioSaved?: boolean }> {
  // Display name is optional: blank is a valid, saved value (never auto-filled with "Explorer").
  const name = cleanDisplayName(fields.name);
  if (name.length > NAME_MAX) return { error: `Display name must be ${NAME_MAX} characters or fewer.` };
  const formatError = validateUsernameFormat(fields.username);
  if (formatError) return { error: formatError };
  const username = normalizeUsername(fields.username);
  const bio = fields.bio === undefined ? undefined : fields.bio.trim().slice(0, BIO_MAX);

  if (!isSupabaseConfigured || !uid) {
    cacheIdentity(uid || 'guest', { name, username, ...(bio !== undefined ? { bio } : {}) });
    return { error: null, name, username, bio, bioSaved: true };
  }

  const check = await checkUsernameAvailable(username, uid);
  if (check.error) return { error: check.error };
  if (!check.available) return { error: 'Username taken' };

  const now = new Date().toISOString();
  const payload = { username, display_name: name, updated_at: now };

  // Update-first: a plain UPDATE is what the profiles RLS policy normally allows. Only fall back to
  // an upsert when no row exists yet.
  const cols = 'id, username, display_name';
  const upd = await supabase.from('profiles').update(payload).eq('id', uid).select(cols);
  let error: { message?: string; code?: string } | null = upd.error;
  let savedRow: any = upd.data && upd.data.length > 0 ? upd.data[0] : null;
  if (!error && !savedRow) {
    const up = await supabase.from('profiles').upsert({ id: uid, ...payload }, { onConflict: 'id' }).select(cols);
    error = up.error;
    savedRow = up.data && up.data.length > 0 ? up.data[0] : null;
  }

  if (error) {
    if ((error as any).code === '23505' || /duplicate|unique/i.test(error.message || '')) {
      return { error: 'Username taken' };
    }
    if (isColumnError(error.message)) {
      // display_name column missing: fall back to whichever name column exists
      const legacy = await saveProfileDetails(uid, { name, username });
      if (legacy.error) return { error: legacy.error };
    } else {
      return { error: error.message || 'Could not save profile.' };
    }
  }

  // Read it back. An RLS-blocked UPDATE reports success with 0 rows, which looks saved but reverts on
  // the next launch. Fail loudly instead.
  try {
    const { data: stored } = await supabase.from('profiles').select('username').eq('id', uid).maybeSingle();
    if (stored && normalizeUsername(String(stored.username || '')) !== username) {
      return {
        error:
          'Your username did not save to the server. Check that the profiles table allows users to update their own row.',
      };
    }
  } catch {}

  try {
    const { error: metaErr } = await supabase.auth.updateUser({ data: { username, display_name: name, full_name: name } });
    if (metaErr) console.warn('saveUnifiedProfile auth metadata warning:', metaErr.message);
  } catch {}

  let bioSaved: boolean | undefined;
  if (bio !== undefined) {
    const { error: bioErr } = await supabase.from('profiles').update({ bio, updated_at: now }).eq('id', uid);
    bioSaved = !bioErr;
    if (bioErr) console.warn('saveUnifiedProfile bio warning:', bioErr.message);
  }

  // Hand back what Supabase actually stored so the caller can dispatch it straight to the app store
  const storedName = savedRow && typeof savedRow.display_name === 'string' ? cleanDisplayName(savedRow.display_name) : name;
  const storedUsername = savedRow?.username ? normalizeUsername(String(savedRow.username)) : username;

  cacheIdentity(uid, { name: storedName, username: storedUsername, ...(bio !== undefined && bioSaved ? { bio } : {}) });
  rememberLiveProfile(uid, { username: storedUsername, ...(bio !== undefined && bioSaved ? { bio } : {}) });
  updateAccountLook(uid, { username: storedUsername });
  return { error: null, name: storedName, username: storedUsername, bio, bioSaved };
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('could not read file'));
    r.readAsDataURL(file);
  });
}

/**
 * Decodes a picked photo. Tries createImageBitmap first (reads the file directly, applies the camera
 * rotation), then an object-URL <img>, then FileReader as a last resort. FileReader alone fails on some
 * Android gallery / camera files.
 */
async function drawableFromFile(file: File): Promise<{ src: CanvasImageSource; width: number; height: number }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as any);
    return { src: bmp, width: bmp.width, height: bmp.height };
  } catch {
    // try the next way
  }
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      return { src: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    // try the next way
  }
  try {
    const img = await loadImage(await fileToDataUrl(file));
    return { src: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
  } catch {
    throw new Error("This photo couldn't be opened. Try a JPG or PNG, or take a new photo.");
  }
}

const CLOUD_IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|svg|jfif|tiff?)$/i;

function isCloudImageFile(file: File): boolean {
  const t = (file.type || '').toLowerCase();
  if (t.startsWith('image/')) return true;
  if ((!t || t === 'application/octet-stream') && CLOUD_IMAGE_EXT_RE.test(file.name || '')) return true;
  return false;
}

function inferImageUploadMeta(file: File, fallbackExt: string = 'jpg'): { contentType: string; ext: string } {
  const t = (file.type || '').toLowerCase();
  if (t === 'image/png' || /\.png$/i.test(file.name)) return { contentType: 'image/png', ext: 'png' };
  if (t === 'image/webp' || /\.webp$/i.test(file.name)) return { contentType: 'image/webp', ext: 'webp' };
  if (t === 'image/gif' || /\.gif$/i.test(file.name)) return { contentType: 'image/gif', ext: 'gif' };
  if (t === 'image/avif' || /\.avif$/i.test(file.name)) return { contentType: 'image/avif', ext: 'avif' };
  if (t === 'image/heic' || /\.heic$/i.test(file.name)) return { contentType: 'image/heic', ext: 'heic' };
  if (t === 'image/heif' || /\.heif$/i.test(file.name)) return { contentType: 'image/heif', ext: 'heif' };
  if (t === 'image/svg+xml' || /\.svg$/i.test(file.name)) return { contentType: 'image/svg+xml', ext: 'svg' };
  if (t === 'image/bmp' || /\.bmp$/i.test(file.name)) return { contentType: 'image/bmp', ext: 'bmp' };
  if (t && t.startsWith('image/')) return { contentType: t, ext: fallbackExt };
  return { contentType: 'image/jpeg', ext: fallbackExt };
}

/** Center-crops to a square and downsizes to 512px when possible. Never falls back to raw raster files on decode/encode failure. */
async function avatarBlobFromFile(file: File): Promise<{ blob: Blob; contentType: string; ext: string }> {
  const rawType = (file.type || '').toLowerCase();
  // Keep GIF / SVG untouched so animation or vectors are preserved (post-check still enforces 5 MB max)
  if (rawType === 'image/gif' || rawType === 'image/svg+xml' || /\.(gif|svg)$/i.test(file.name || '')) {
    const meta = inferImageUploadMeta(file);
    return { blob: file, ...meta };
  }
  const img = await drawableFromFile(file);
  try {
    const side = Math.min(img.width, img.height);
    const size = Math.min(512, side);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not process image. Please try another photo.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img.src, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
    const blob: Blob | null = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
    if (!blob) {
      throw new Error('Could not process image. Please try another photo.');
    }
    return { blob, contentType: 'image/jpeg', ext: 'jpg' };
  } finally {
    if (typeof ImageBitmap !== 'undefined' && img.src instanceof ImageBitmap) {
      try { img.src.close(); } catch {}
    }
  }
}

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const AVATAR_SOURCE_MAX_BYTES = 16 * 1024 * 1024;

function isExplicitDbRejection(
  error: { code?: string | null; message?: string | null } | null | undefined,
  status?: number | null
): boolean {
  if (!error) return false;
  if (typeof status === 'number') {
    if (status === 0 || status === 408 || status === 429 || status >= 500) return false;
    if (status >= 400 && status < 500) return true;
  }
  const code = typeof error.code === 'string' ? error.code.trim() : '';
  return code.length > 0;
}

/**
 * Uploads a picked image to the `avatars` bucket and saves the public URL as
 * profiles.avatar_url. Returns the new URL so the UI can update immediately.
 */
export async function uploadAvatar(uid: string, file: File): Promise<{ url?: string; error: string | null }> {
  if (isStagingEnv()) {
    return { error: new StagingSafetyError('uploadAvatar (production avatars bucket)').message };
  }
  if (!isCloudImageFile(file)) return { error: 'Please choose a photo or image file.' };
  if (file.size > AVATAR_SOURCE_MAX_BYTES) return { error: 'Image is too large (max 16 MB).' };

  let processed: { blob: Blob; contentType: string; ext: string };
  try {
    processed = await avatarBlobFromFile(file);
  } catch (e) {
    return { error: errMsg(e) };
  }

  if (!processed?.blob || processed.blob.size <= 0) {
    return { error: 'Could not process image. Please try another photo.' };
  }
  if (processed.blob.size > AVATAR_MAX_BYTES) {
    return { error: 'Processed image is too large (max 5 MB). Please choose a smaller photo.' };
  }

  if (!isSupabaseConfigured || !uid || uid.startsWith('demo-')) {
    return { error: 'Avatar uploads require a signed-in account with cloud storage enabled.' };
  }

  const path = `${uid}/avatar-${Date.now()}.${processed.ext}`;
  const { error: upErr } = await supabase.storage.from(AVATAR_BUCKET).upload(path, processed.blob, {
    contentType: processed.contentType,
    cacheControl: '31536000',
    upsert: true,
  });
  if (upErr) return { error: `Upload failed: ${upErr.message}` };

  const url = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl;
  const now = new Date().toISOString();
  let err: { code?: string | null; message?: string | null } | null = null;
  let dbStatus: number | undefined;
  try {
    const updateRes = await supabase
      .from('profiles')
      .update({ avatar_url: url, updated_at: now })
      .eq('id', uid)
      .select('id');
    err = updateRes.error;
    dbStatus = updateRes.status;
    if (!err && (!updateRes.data || updateRes.data.length === 0)) {
      const upsertRes = await supabase
        .from('profiles')
        .upsert({ id: uid, avatar_url: url, updated_at: now }, { onConflict: 'id' });
      err = upsertRes.error;
      dbStatus = upsertRes.status;
    }
  } catch (e) {
    return { error: `Could not save photo: ${errMsg(e)}` };
  }
  if (err) {
    if (isExplicitDbRejection(err, dbStatus)) {
      try {
        await supabase.storage.from(AVATAR_BUCKET).remove([path]);
      } catch {}
    }
    return { error: `Could not save photo: ${err.message || 'Database rejected update.'}` };
  }

  // Best-effort cleanup of older avatar files for this user
  try {
    const { data: files } = await supabase.storage.from(AVATAR_BUCKET).list(uid);
    const stale = (files || []).filter(f => `${uid}/${f.name}` !== path).map(f => `${uid}/${f.name}`);
    if (stale.length) await supabase.storage.from(AVATAR_BUCKET).remove(stale);
  } catch {}

  rememberLiveProfile(uid, { avatarUrl: url });
  return { url, error: null };
}

const COVER_MAX_BYTES = 16 * 1024 * 1024;
const COVER_MAX_EDGE = 1600;

/** Resize (keep aspect ratio, no crop) to a web-friendly JPEG when decodable; falls back to raw file otherwise. */
async function coverBlobFromFile(file: File): Promise<{ blob: Blob; contentType: string; ext: string }> {
  const rawType = (file.type || '').toLowerCase();
  if (rawType === 'image/gif' || rawType === 'image/svg+xml' || /\.(gif|svg)$/i.test(file.name || '')) {
    const meta = inferImageUploadMeta(file);
    return { blob: file, ...meta };
  }
  try {
    const img = await drawableFromFile(file);
    const scale = Math.min(1, COVER_MAX_EDGE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img.src, 0, 0, w, h);
      const blob: Blob | null = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
      if (blob) return { blob, contentType: 'image/jpeg', ext: 'jpg' };
    }
  } catch {
    // Fallback to raw image upload when browser canvas cannot decode format
  }
  const meta = inferImageUploadMeta(file);
  return { blob: file, ...meta };
}

/**
 * Uploads an outing/spot cover photo straight to Supabase Storage and returns its public URL.
 * Stored in the existing public `avatars` bucket under `<uid>/covers/` so no new bucket or policy
 * is needed (the avatar policy already allows writes to your own `<uid>/` folder).
 */
export async function uploadCoverImage(uid: string, file: File): Promise<{ url?: string; error: string | null }> {
  if (isStagingEnv()) {
    try {
      const staged = await stageMediaFile(file, { actor: uid || null });
      return { url: staged.url, error: null };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }
  if (!isCloudImageFile(file)) return { error: 'Please choose a photo or image file.' };
  if (file.size > COVER_MAX_BYTES) return { error: 'Image is too large (max 16 MB).' };

  let processed: { blob: Blob; contentType: string; ext: string };
  try {
    processed = await coverBlobFromFile(file);
  } catch (e) {
    return { error: errMsg(e) };
  }

  // Offline / not configured: keep it local so the preview still works
  if (!isSupabaseConfigured || !uid || uid.startsWith('demo-')) {
    return { url: await fileToDataUrl(new File([processed.blob], `cover.${processed.ext}`, { type: processed.contentType })), error: null };
  }

  const path = `${uid}/covers/outing-${Date.now()}.${processed.ext}`;
  const { error: upErr } = await supabase.storage.from(AVATAR_BUCKET).upload(path, processed.blob, {
    contentType: processed.contentType,
    cacheControl: '31536000',
    upsert: false,
  });
  if (upErr) return { error: `Upload failed: ${upErr.message}` };
  return { url: supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl, error: null };
}

/**
 * Call this once when a user signs in / the app launches, and pass the result to your App's
 * profile setter. It returns the saved name, username, avatar, bio and professional flag from
 * Supabase, so a username you changed last session is restored instead of an app default.
 */
export async function fetchOwnProfilePatch(uid: string): Promise<Partial<UserProfile>> {
  const patch: Partial<UserProfile> = {};
  if (!uid) return patch;
  const [idn, pro] = await Promise.all([fetchProfileIdentity(uid), fetchProfessionalState(uid)]);
  if (idn?.name) patch.name = cleanDisplayName(idn.name);
  const u = idn?.username && !isLegacyWayneName(idn.username) ? idn.username : (patch.name || generateNewUserName());
  patch.username = u;
  patch.handle = toHandle(u);
  if (idn?.avatarUrl) patch.avatar = idn.avatarUrl;
  if (typeof idn?.bio === 'string' && idn.bio) patch.bio = idn.bio;
  if (pro) {
    patch.is_creator = pro.isCreator;
    patch.account_type = pro.isCreator ? 'professional' : 'personal';
    if (pro.since) patch.professional_since = pro.since;
  }
  return patch;
}

// =====================================================================
// PROFESSIONAL ACCOUNT (instant switch, no approval)
// =====================================================================
/**
 * Suggested SQL (run once in Supabase):
 *   alter table profiles add column if not exists is_creator boolean not null default false;
 *   alter table profiles add column if not exists account_type text not null default 'personal';
 *   alter table profiles add column if not exists professional_since timestamptz;
 *   alter table profiles add column if not exists profile_views integer not null default 0;
 *   alter table profiles add column if not exists priority_listing boolean not null default false;
 *   alter table profiles add column if not exists featured_spots boolean not null default false;
 *
 * Optional analytics RPC (any missing number renders as "—", never mock data):
 *   create or replace function get_host_analytics(host_uid uuid)
 *   returns table (impressions bigint, event_saves bigint, profile_views bigint, rsvps bigint)
 *   language sql security definer as $$ ... $$;
 */
export interface ProfessionalState {
  isCreator: boolean;
  since?: string;
}

/** Reads the professional flag from profiles, then auth metadata, then the local cache. */
export async function fetchProfessionalState(uid: string): Promise<ProfessionalState | null> {
  if (!uid) return null;
  if (!isSupabaseConfigured) {
    const c = readCachedIdentity(uid);
    return c && typeof c.isCreator === 'boolean' ? { isCreator: c.isCreator } : null;
  }
  try {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle();
    if (!error && data && (data.is_creator !== undefined || data.account_type !== undefined)) {
      return {
        isCreator: data.is_creator === true || data.account_type === 'professional',
        since: data.professional_since || undefined,
      };
    }
  } catch {}
  try {
    const { data: auth } = await supabase.auth.getUser();
    const meta: any = auth?.user?.user_metadata || {};
    if (meta.is_creator !== undefined || meta.account_type !== undefined) {
      return { isCreator: meta.is_creator === true || meta.account_type === 'professional' };
    }
  } catch {}
  const c = readCachedIdentity(uid);
  return c && typeof c.isCreator === 'boolean' ? { isCreator: c.isCreator } : null;
}

/**
 * Instantly switches the account to/from professional. Writes profiles.is_creator and
 * profiles.account_type. There is no pending state and no admin review.
 */
export async function setProfessionalMode(
  uid: string,
  enabled: boolean
): Promise<{ error: string | null; since?: string }> {
  const now = new Date().toISOString();
  const since = enabled ? now : undefined;
  const account_type = enabled ? 'professional' : 'personal';

  if (!isSupabaseConfigured || !uid) {
    cacheIdentity(uid || 'guest', { isCreator: enabled });
    return { error: null, since };
  }

  // Try the full payload first, then degrade if some columns do not exist yet
  const attempts: Record<string, any>[] = [
    { is_creator: enabled, account_type, professional_since: enabled ? now : null },
    { is_creator: enabled, account_type },
    { is_creator: enabled },
    { account_type },
  ];
  let saved = false;
  let lastError: string | null = null;
  for (const fields of attempts) {
    try {
      const { error } = await supabase
        .from('profiles')
        .upsert({ id: uid, ...fields, updated_at: now }, { onConflict: 'id' });
      if (!error) { saved = true; break; }
      lastError = error.message;
      if (!isColumnError(error.message)) break;
    } catch (e) {
      lastError = errMsg(e);
      break;
    }
  }

  // Mirror to auth metadata so the flag survives even if the profiles columns are missing
  let metaSaved = false;
  try {
    const { error } = await supabase.auth.updateUser({ data: { is_creator: enabled, account_type } });
    metaSaved = !error;
  } catch {}

  if (!saved && !metaSaved) return { error: lastError || 'Could not switch account type. Please try again.' };
  cacheIdentity(uid, { isCreator: enabled });
  return { error: null, since };
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Outing analytics for a professional account. Anything we cannot measure comes back as null. */
export async function fetchHostAnalytics(uid: string): Promise<HostAnalytics> {
  const out: HostAnalytics = { impressions: null, eventSaves: null, profileViews: null, rsvps: null };
  if (!isSupabaseConfigured || !uid) return out;

  // 1. Preferred: a single RPC that aggregates everything server-side
  try {
    const { data, error } = await supabase.rpc('get_host_analytics', { host_uid: uid });
    if (!error && data) {
      const row: any = Array.isArray(data) ? data[0] : data;
      if (row) {
        out.impressions = numOrNull(row.impressions);
        out.eventSaves = numOrNull(row.event_saves ?? row.eventSaves);
        out.profileViews = numOrNull(row.profile_views ?? row.profileViews);
        out.rsvps = numOrNull(row.rsvps);
      }
    }
  } catch {}

  // 2. Fallbacks for whatever the RPC did not provide
  if (out.rsvps === null) {
    try {
      const { data: mine } = await supabase.from('outings').select('id').eq('host_id', uid);
      const ids = (mine || []).map((o: any) => o.id);
      if (ids.length === 0) {
        out.rsvps = 0;
      } else {
        const { count, error } = await supabase
          .from('outing_attendees')
          .select('id', { count: 'exact', head: true })
          .in('outing_id', ids)
          .neq('status', 'declined');
        if (!error && typeof count === 'number') out.rsvps = count;
      }
    } catch {}
  }
  if (out.profileViews === null) {
    try {
      const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle();
      if (data) out.profileViews = numOrNull((data as any).profile_views);
    } catch {}
  }
  return out;
}

const HOST_CONTROLS_KEY = 'host_controls';
const DEFAULT_HOST_CONTROLS: HostControls = { featuredSpots: false, priorityListing: false };

export async function fetchHostControls(uid: string): Promise<HostControls> {
  if (!isSupabaseConfigured || !uid) return { ...DEFAULT_HOST_CONTROLS };
  try {
    const { data, error } = await supabase
      .from('rada_user_data')
      .select('data')
      .eq('user_id', uid)
      .eq('key', HOST_CONTROLS_KEY)
      .maybeSingle();
    if (!error && data?.data) {
      return {
        featuredSpots: data.data.featuredSpots === true,
        priorityListing: data.data.priorityListing === true,
      };
    }
  } catch {}
  return { ...DEFAULT_HOST_CONTROLS };
}

export async function saveHostControls(uid: string, controls: HostControls): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured || !uid) return { error: null };
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('rada_user_data')
    .upsert({ user_id: uid, key: HOST_CONTROLS_KEY, data: controls, updated_at: now }, { onConflict: 'user_id,key' });
  if (error) return { error: error.message };
  // Best-effort mirror onto profiles so feed queries can read the flags (rada_user_data is owner-only)
  try {
    await supabase
      .from('profiles')
      .update({ featured_spots: controls.featuredSpots, priority_listing: controls.priorityListing, updated_at: now })
      .eq('id', uid);
  } catch {}
  return { error: null };
}

// =====================================================================
// PERSONAL SAVED PLANS & VAULT STATE SYNC (SUPABASE)
// =====================================================================
export async function syncSavedPlans(
  uid: string,
  savedItems: SavedItem[],
  savedFolders?: CollectionFolder[]
): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured || !uid) return { error: null };
  try {
    const bundle: Record<string, any> = {
      saved_items: savedItems,
      saved_plans: savedItems
    };
    if (Array.isArray(savedFolders)) {
      bundle.saved_folders = savedFolders;
    }
    const res = await saveUserData(uid, bundle);
    return { error: res.error };
  } catch (err: any) {
    console.warn('syncSavedPlans error:', err);
    return { error: err?.message || String(err) };
  }
}

export async function fetchSavedPlans(uid: string): Promise<{
  savedItems: SavedItem[] | null;
  savedFolders: CollectionFolder[] | null;
}> {
  if (!isSupabaseConfigured || !uid) {
    return { savedItems: null, savedFolders: null };
  }
  try {
    const data = await fetchUserData(uid);
    if (data) {
      const savedItems = (data.saved_plans || data.saved_items || null) as SavedItem[] | null;
      const savedFolders = (data.saved_folders || null) as CollectionFolder[] | null;
      return { savedItems, savedFolders };
    }
  } catch (err) {
    console.warn('fetchSavedPlans error:', err);
  }
  return { savedItems: null, savedFolders: null };
}

// =====================================================================
// OUTINGS & PUBLIC PLANS SYNC (SUPABASE)
// =====================================================================
const OUTINGS_LOCAL_KEY = 'rada_outings_cache';
const OUTING_HOST_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Updates host and attendee handle/avatar immutably for `userId`. */
export function patchIdentityInOutings(
  list: OutingPlan[],
  userId: string,
  patch: { handle?: string; avatar?: string }
): { updated: OutingPlan[]; changed: boolean } {
  if (!userId || !Array.isArray(list) || list.length === 0) {
    return { updated: list, changed: false };
  }
  const normalizedHandle = patch.handle !== undefined ? toHandle(patch.handle) : undefined;
  let changed = false;
  const updated = list.map((o) => {
    let outingChanged = false;
    let nextHostAvatar = o.hostAvatar;
    let nextHostHandle = o.hostHandle;
    let nextHostName = o.hostName;
    if (o.hostId === userId) {
      if (patch.avatar !== undefined && o.hostAvatar !== patch.avatar) {
        nextHostAvatar = patch.avatar;
        outingChanged = true;
      }
      if (normalizedHandle && (o.hostHandle !== normalizedHandle || o.hostName !== normalizedHandle)) {
        nextHostHandle = normalizedHandle;
        nextHostName = normalizedHandle;
        outingChanged = true;
      }
    }
    let nextAttendees = o.attendees;
    if (Array.isArray(o.attendees) && o.attendees.length > 0) {
      let attendeesChanged = false;
      const mapped = o.attendees.map((a) => {
        if (a.userId !== userId) return a;
        let ac = false;
        let nextAvatar = a.userAvatar;
        let nextHandle = a.userHandle;
        let nextName = a.userName;
        if (patch.avatar !== undefined && a.userAvatar !== patch.avatar) {
          nextAvatar = patch.avatar;
          ac = true;
        }
        if (normalizedHandle && (a.userHandle !== normalizedHandle || a.userName !== normalizedHandle)) {
          nextHandle = normalizedHandle;
          nextName = normalizedHandle;
          ac = true;
        }
        if (!ac) return a;
        attendeesChanged = true;
        return { ...a, userAvatar: nextAvatar, userHandle: nextHandle, userName: nextName };
      });
      if (attendeesChanged) {
        nextAttendees = mapped;
        outingChanged = true;
      }
    }
    if (!outingChanged) return o;
    changed = true;
    return {
      ...o,
      hostAvatar: nextHostAvatar,
      hostHandle: nextHostHandle,
      hostName: nextHostName,
      attendees: nextAttendees,
    };
  });
  return { updated: changed ? updated : list, changed };
}

/** Updates hostAvatar in-place (immutably) only for outings hosted by `hostId`. */
export function patchHostAvatarInOutings(
  list: OutingPlan[],
  hostId: string,
  avatarUrl: string
): { updated: OutingPlan[]; changed: boolean } {
  if (!hostId || !Array.isArray(list) || list.length === 0) {
    return { updated: list, changed: false };
  }
  let changed = false;
  const updated = list.map((o) => {
    if (o.hostId !== hostId || o.hostAvatar === avatarUrl) return o;
    changed = true;
    return { ...o, hostAvatar: avatarUrl };
  });
  return { updated: changed ? updated : list, changed };
}

/**
 * Replaces snapshotted host and attendee usernames/avatars with each user's live
 * `profiles.username` and `profiles.avatar_url`.
 * Falls back gracefully to the existing snapshot when the lookup is empty or unavailable.
 */
export async function hydrateOutingIdentities(
  outings: OutingPlan[],
  fetchProfiles?: LiveProfileFetcher
): Promise<OutingPlan[]> {
  if (!Array.isArray(outings) || outings.length === 0) return outings;
  const userIds: string[] = [];
  for (const o of outings) {
    if (o.hostId) userIds.push(o.hostId);
    for (const a of o.attendees || []) {
      if (a.userId) userIds.push(a.userId);
    }
  }
  const profiles = await fetchLiveProfilesByIds(userIds, fetchProfiles);
  if (profiles.size === 0) return outings;

  return outings.map((o) => {
    let outingChanged = false;
    let nextHostAvatar = o.hostAvatar;
    let nextHostHandle = o.hostHandle;
    let nextHostName = o.hostName;
    const hostLive = profiles.get(String(o.hostId || '').trim());
    if (hostLive) {
      if (hostLive.avatarUrl && hostLive.avatarUrl !== o.hostAvatar) {
        nextHostAvatar = hostLive.avatarUrl;
        outingChanged = true;
      }
      if (hostLive.handle && (hostLive.handle !== o.hostHandle || hostLive.handle !== o.hostName)) {
        nextHostHandle = hostLive.handle;
        nextHostName = hostLive.handle;
        outingChanged = true;
      }
    }

    let nextAttendees = o.attendees;
    if (Array.isArray(o.attendees) && o.attendees.length > 0) {
      let attChanged = false;
      const mapped = o.attendees.map((a) => {
        const attLive = profiles.get(String(a.userId || '').trim());
        if (!attLive) return a;
        const na = attLive.avatarUrl || a.userAvatar;
        const nh = attLive.handle || a.userHandle;
        const nn = attLive.handle || a.userName;
        if (na === a.userAvatar && nh === a.userHandle && nn === a.userName) return a;
        attChanged = true;
        return { ...a, userAvatar: na, userHandle: nh, userName: nn };
      });
      if (attChanged) {
        nextAttendees = mapped;
        outingChanged = true;
      }
    }

    if (!outingChanged) return o;
    return {
      ...o,
      hostAvatar: nextHostAvatar,
      hostHandle: nextHostHandle,
      hostName: nextHostName,
      attendees: nextAttendees,
    };
  });
}

/**
 * Replaces snapshotted `hostAvatar` values with each creator's current `profiles.avatar_url`.
 * Falls back gracefully to the existing snapshot when the lookup is empty or unavailable.
 */
export async function hydrateOutingHostAvatars(
  outings: OutingPlan[],
  fetchProfiles?: (ids: string[]) => Promise<{ data: Array<{ id?: string | null; avatar_url?: string | null }> | null; error?: any }>
): Promise<OutingPlan[]> {
  if (!Array.isArray(outings) || outings.length === 0) return outings;
  const hostIds = Array.from(
    new Set(
      outings
        .map((o) => String(o.hostId || '').trim())
        .filter((id) => OUTING_HOST_UUID_RE.test(id))
    )
  );
  if (hostIds.length === 0) return outings;

  try {
    const res = fetchProfiles
      ? await fetchProfiles(hostIds)
      : await supabase.from('public_profiles').select('id, avatar_url').in('id', hostIds);
    if (res?.error || !Array.isArray(res?.data) || res.data.length === 0) {
      return outings;
    }
    const avatarByHost = new Map<string, string>();
    for (const p of res.data) {
      const id = p?.id ? String(p.id) : '';
      const avatar = cleanAvatarUrl(p?.avatar_url);
      if (id && avatar) {
        avatarByHost.set(id, avatar);
      }
    }
    if (avatarByHost.size === 0) return outings;
    return outings.map((o) => {
      const liveAvatar = avatarByHost.get(String(o.hostId || '').trim());
      return liveAvatar && liveAvatar !== o.hostAvatar ? { ...o, hostAvatar: liveAvatar } : o;
    });
  } catch {
    return outings;
  }
}

export async function fetchOutings(): Promise<OutingPlan[] | null> {
  if (!isSupabaseConfigured) {
    const cached = localStorage.getItem(OUTINGS_LOCAL_KEY);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {}
    }
    return null;
  }

  try {
    const { data: outingsData, error: outingsError } = await supabase
      .from('outings')
      .select('*')
      .order('created_at', { ascending: false });

    if (!outingsError && outingsData) {
      if (outingsData.length === 0) {
        if (isStagingEnv()) {
          return overlayOutings([], getStagingDocumentSync());
        }
        try { localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify([])); } catch {}
        return [];
      }
      const outingIds = outingsData.map(o => o.id);
      const { data: attendeesData } = await supabase
        .from('outing_attendees')
        .select('*')
        .in('outing_id', outingIds);

      const attendeesMap: Record<string, OutingAttendee[]> = {};
      if (attendeesData) {
        attendeesData.forEach((att: any) => {
          const outId = att.outing_id;
          if (!attendeesMap[outId]) attendeesMap[outId] = [];
          attendeesMap[outId].push({
            id: String(att.id),
            outingId: att.outing_id,
            userId: att.user_id,
            userName: toHandle(att.user_handle || att.userHandle),
            userAvatar: att.user_avatar || att.userAvatar || '',
            userHandle: toHandle(att.user_handle || att.userHandle),
            status: att.status || 'pending',
            payBy: att.pay_by || null,
            requestedAt: att.created_at || att.requestedAt || new Date().toISOString()
          });
        });
      }

      const formattedRaw: OutingPlan[] = outingsData.map((row: any) => {
        const d = row.data && typeof row.data === 'object' ? row.data : {};
        const attList: OutingAttendee[] = (attendeesMap[row.id] || d.attendees || []).map((a: any) => {
          const ah = toHandle(a.userHandle || a.user_handle);
          return { ...a, userHandle: ah, userName: ah };
        });
        const hostH = toHandle(row.host_handle || d.hostHandle);
        return {
          id: String(row.id),
          hostId: row.host_id || d.hostId || 'anonymous',
          hostName: hostH,
          hostAvatar: row.host_avatar || d.hostAvatar || '',
          hostHandle: hostH,
          isHostVerified: row.is_host_verified === true,
          spotId: row.spot_id || d.spotId,
          spotTitle: row.spot_title || d.spotTitle || 'Hangout Venue',
          spotAddress: row.spot_address || d.spotAddress || 'Nairobi',
          spotImage: row.spot_image || d.spotImage || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop',
          spotCategory: row.spot_category || d.spotCategory || 'hospitality',
          date: row.date || d.date || '2026-10-24',
          time: row.time || d.time || '18:00',
          maxAttendees: Number(row.max_attendees || d.maxAttendees || 6),
          currentAttendeesCount: attList.filter((a: any) => a.status === 'joined' || a.status === 'approved').length + 1,
          description: row.description || d.description || '',
          accessType: 'open',
          tags: (row.tags || d.tags || []).filter((t: string) => !['All Plans', 'Group Hangouts', 'Singles Only', 'Open Plan'].includes(t)),
          status: row.status || d.status || 'active',
          createdAt: row.created_at || d.createdAt || new Date().toISOString(),
          isEarlyHost: Boolean(row.host_is_early),
          attendees: attList
        } as OutingPlan;
      });

      const formatted = await hydrateOutingIdentities(formattedRaw);
      if (isStagingEnv()) {
        return overlayOutings(formatted, getStagingDocumentSync());
      }
      localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify(formatted));
      return formatted;
    }
  } catch (err) {
    console.warn('fetchOutings failed or table not found:', err);
  }

  const cached = localStorage.getItem(OUTINGS_LOCAL_KEY);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (e) {}
  }
  return null;
}

/** Thrown when the server refuses a new outing because of the host's plan (monthly count or attendee cap). */
export class OutingLimitError extends Error {
  kind: 'outing_limit' | 'attendee_cap';
  constructor(kind: 'outing_limit' | 'attendee_cap', message: string) {
    super(message);
    this.name = 'OutingLimitError';
    this.kind = kind;
  }
}

export async function createOuting(rawOuting: OutingPlan): Promise<{ error: string | null; data?: OutingPlan; limit?: 'outing_limit' | 'attendee_cap' }> {
  const hostH = toHandle(rawOuting.hostHandle);
  const outing: OutingPlan = { ...rawOuting, hostHandle: hostH, hostName: hostH };

  if (isStagingEnv()) {
    const stagedId = rawOuting.id && String(rawOuting.id).startsWith('stg-')
      ? String(rawOuting.id)
      : makeStagingId('outings');
    const stagedOuting: OutingPlan = { ...outing, id: stagedId };
    try {
      await stageUpsertRecord('outings', stagedOuting, { isNew: true, actor: rawOuting.hostId || null });
      return { error: null, data: stagedOuting };
    } catch (err: any) {
      return { error: err?.message || 'Staging outing save failed.', data: stagedOuting };
    }
  }

  try {
    const cached = localStorage.getItem(OUTINGS_LOCAL_KEY);
    const list: OutingPlan[] = cached ? JSON.parse(cached) : [];
    const updated = [outing, ...list.filter(o => o.id !== outing.id)];
    localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify(updated));
  } catch (e) {}

  if (!isSupabaseConfigured) {
    return { error: null, data: outing };
  }

  try {
    const row = {
      id: outing.id,
      host_id: outing.hostId,
      host_name: outing.hostName,
      host_avatar: outing.hostAvatar,
      host_handle: outing.hostHandle,
      is_host_verified: outing.isHostVerified ?? false,
      spot_id: outing.spotId,
      spot_title: outing.spotTitle,
      spot_address: outing.spotAddress,
      spot_image: outing.spotImage,
      spot_category: outing.spotCategory,
      date: outing.date,
      time: outing.time,
      max_attendees: outing.maxAttendees,
      description: outing.description,
      access_type: 'open',
      tags: outing.tags,
      status: outing.status || 'active',
      data: outing
    };

    const { error } = await supabase.from('outings').upsert(row, { onConflict: 'id' });
    if (error) {
      console.warn('createOuting save failed:', error.message);
      // The hosting did not reach the server, so nobody else can see it: take it out of the local cache too
      try {
        const cachedNow = localStorage.getItem(OUTINGS_LOCAL_KEY);
        if (cachedNow) {
          const listNow: OutingPlan[] = JSON.parse(cachedNow);
          localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify(listNow.filter(o => o.id !== outing.id)));
        }
      } catch (e) {}
      const hint = String((error as any).hint || '');
      const limit: 'outing_limit' | 'attendee_cap' | undefined =
        hint === 'outing_limit' || /reached your \d+ outings/i.test(error.message) ? 'outing_limit'
        : hint === 'attendee_cap' || /allows up to \d+ attendees/i.test(error.message) ? 'attendee_cap'
        : undefined;
      return { error: error.message, data: outing, limit };
    }
    return { error: null, data: outing };
  } catch (err: any) {
    console.warn('createOuting failed:', err);
    return { error: err?.message || 'Save failed', data: outing };
  }
}

export async function requestJoinOuting(
  outingId: string,
  rawAttendee: OutingAttendee
): Promise<{ error: string | null; attendee?: OutingAttendee }> {
  if (isStagingEnv()) {
    return { error: new StagingSafetyError('requestJoinOuting').message };
  }
  const attH = toHandle(rawAttendee.userHandle);
  const attendee: OutingAttendee = { ...rawAttendee, userHandle: attH, userName: attH };
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  const previousCachedRaw = writeOptimisticOutingsCache(storage, OUTINGS_LOCAL_KEY, (list) =>
    applyOptimisticJoinRequest(list, outingId, attendee).updated
  );

  if (!isSupabaseConfigured) {
    return { error: null, attendee };
  }

  try {
    const row = {
      id: attendee.id,
      outing_id: outingId,
      user_id: attendee.userId,
      user_name: attendee.userName,
      user_avatar: attendee.userAvatar,
      user_handle: attendee.userHandle,
      status: attendee.status,
      created_at: attendee.requestedAt
    };

    const { error } = await supabase.from('outing_attendees').upsert(row, { onConflict: 'id' });
    if (error) {
      restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw);
      console.warn('requestJoinOuting save failed:', error.message);
      return { error: error.message, attendee };
    }
    return { error: null, attendee };
  } catch (err: any) {
    restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw);
    console.warn('requestJoinOuting error:', err);
    return { error: err?.message || 'Save failed', attendee };
  }
}

export async function updateOutingAttendeeStatus(
  attendeeId: string,
  status: 'pending' | 'joined' | 'approved' | 'declined'
): Promise<{ error: string | null; status?: string; payBy?: string | null }> {
  if (isStagingEnv()) {
    return { error: new StagingSafetyError('updateOutingAttendeeStatus').message };
  }
  // Update local storage cache
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  const previousCachedRaw = writeOptimisticOutingsCache(storage, OUTINGS_LOCAL_KEY, (list) =>
    list.map((o) => {
      if (o.attendees && o.attendees.some((a) => a.id === attendeeId)) {
        const updatedAtts = o.attendees.map((a) => (a.id === attendeeId ? { ...a, status } : a));
        return {
          ...o,
          attendees: updatedAtts,
          currentAttendeesCount: updatedAtts.filter((a) => a.status === 'joined' || a.status === 'approved').length + 1
        };
      }
      return o;
    })
  );

  if (!isSupabaseConfigured) return { error: null };
  try {
    // The database may turn "approved" into "awaiting_payment" when the host asked guests to buy a ticket
    const { data, error } = await supabase.from('outing_attendees').update({ status }).eq('id', attendeeId).select('status,pay_by').maybeSingle();
    if (error) {
      restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw);
      console.warn('updateOutingAttendeeStatus Supabase error:', error.message);
      return { error: error.message };
    }
    if (!data) {
      restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw);
      return { error: 'Could not update this request. Please try again.' };
    }
    return { error: null, status: (data as any)?.status, payBy: (data as any)?.pay_by ?? null };
  } catch (err: any) {
    restoreOutingsCache(storage, OUTINGS_LOCAL_KEY, previousCachedRaw);
    return { error: err?.message || String(err) };
  }
}

export async function leaveOuting(
  outingId: string,
  attendeeId: string,
  userId?: string
): Promise<{ error: string | null }> {
  if (isStagingEnv()) {
    return { error: new StagingSafetyError('leaveOuting').message };
  }
  try {
    const cached = localStorage.getItem(OUTINGS_LOCAL_KEY);
    if (cached) {
      const list: OutingPlan[] = JSON.parse(cached);
      const updated = list.map(o => {
        if (o.id !== outingId) return o;
        const filtered = (o.attendees || []).filter(
          a => a.id !== attendeeId && (!userId || a.userId !== userId)
        );
        return {
          ...o,
          attendees: filtered,
          currentAttendeesCount: filtered.filter(a => a.status === 'joined' || a.status === 'approved').length + 1
        };
      });
      localStorage.setItem(OUTINGS_LOCAL_KEY, JSON.stringify(updated));
    }
  } catch (e) {}

  if (!isSupabaseConfigured) return { error: null };

  try {
    // Prefer deleting the attendee row; if RLS only permits status updates, mark as declined.
    const delById = await supabase
      .from('outing_attendees')
      .delete()
      .eq('id', attendeeId)
      .select('id');

    let removed = !delById.error && Array.isArray(delById.data) && delById.data.length > 0;

    if (!removed && userId) {
      const delByUser = await supabase
        .from('outing_attendees')
        .delete()
        .eq('outing_id', outingId)
        .eq('user_id', userId)
        .select('id');
      removed = !delByUser.error && Array.isArray(delByUser.data) && delByUser.data.length > 0;
    }

    if (!removed) {
      const updById = await supabase
        .from('outing_attendees')
        .update({ status: 'declined' })
        .eq('id', attendeeId)
        .select('id');
      removed = !updById.error && Array.isArray(updById.data) && updById.data.length > 0;

      if (!removed && userId) {
        const updByUser = await supabase
          .from('outing_attendees')
          .update({ status: 'declined' })
          .eq('outing_id', outingId)
          .eq('user_id', userId)
          .select('id');
        if (updByUser.error) return { error: updByUser.error.message };
        removed = Array.isArray(updByUser.data) && updByUser.data.length > 0;
      } else if (updById.error && !userId) {
        return { error: updById.error.message };
      }
    }

    if (userId) {
      try {
        await supabase
          .from('conversation_members')
          .delete()
          .eq('conversation_id', `grp-outing-${outingId}`)
          .eq('user_id', userId);
      } catch (_) {}
    }

    return { error: null };
  } catch (err: any) {
    return { error: err?.message || String(err) };
  }
}

export async function revokeOutingAttendee(
  outingId: string,
  attendeeUserId: string
): Promise<any> {
  assertNotStagingProductionWrite('revokeOutingAttendee');
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Could not connect to server. Please try again.');
  }
  return executeRevokeOutingAttendee(supabase as any, outingId, attendeeUserId);
}

export async function updateOuting(params: UpdateOutingRpcParams): Promise<any> {
  if (isStagingEnv()) {
    const id = String((params as any).p_outing_id || (params as any).outingId || '');
    const existing = getStagingDocumentSync()?.outings?.[id]?.data || {};
    const merged = {
      ...existing,
      id,
      spotId: (params as any).p_spot_id ?? existing.spotId,
      spotTitle: (params as any).p_spot_title ?? existing.spotTitle,
      spotAddress: (params as any).p_spot_address ?? existing.spotAddress,
      spotImage: (params as any).p_spot_image ?? existing.spotImage,
      spotCategory: (params as any).p_spot_category ?? existing.spotCategory,
      date: (params as any).p_date ?? existing.date,
      time: (params as any).p_time ?? existing.time,
      maxAttendees: (params as any).p_max_attendees ?? existing.maxAttendees,
      description: (params as any).p_description ?? existing.description,
      tags: (params as any).p_tags ?? existing.tags,
    };
    const saved = await stageUpsertRecord('outings', merged, { isNew: false });
    return saved.data;
  }
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Could not connect to server. Please try again.');
  }
  return executeUpdateOuting(supabase as any, params);
}

export async function deleteOuting(outingId: string): Promise<any> {
  if (isStagingEnv()) {
    await stageDeleteRecord('outings', outingId, { note: 'Deleted outing in staging only' });
    return { deleted: true, staging: true };
  }
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Could not connect to server. Please try again.');
  }
  return executeDeleteOuting(supabase as any, outingId);
}

/**
 * Subscribe to live changes on `outings` and `outing_attendees` so approvals, revocations,
 * departures, and date/time edits synchronize automatically for hosts and guests.
 */
export function subscribeOutings(onChange: () => void): () => void {
  if (!isSupabaseConfigured || !supabase) return () => {};
  let channel: any = null;
  let stopped = false;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleNotify = () => {
    if (stopped) return;
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      if (!stopped) onChange();
    }, 250);
  };

  const open = () => {
    if (channel || stopped) return;
    channel = supabase
      .channel('rada-outings-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'outings' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'outing_attendees' }, scheduleNotify)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'public_profiles' }, scheduleNotify)
      .subscribe();
  };

  const close = () => {
    if (!channel) return;
    try {
      supabase.removeChannel(channel);
    } catch {
      /* ignore */
    }
    channel = null;
  };

  const onVisibility = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (!hiddenTimer) hiddenTimer = setTimeout(close, 60_000);
    } else {
      if (hiddenTimer) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      if (!channel) open();
      scheduleNotify();
    }
  };

  open();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    if (hiddenTimer) clearTimeout(hiddenTimer);
    if (notifyTimer) clearTimeout(notifyTimer);
    close();
  };
}

/**
 * Automatically creates or updates a temporary Group Chat thread for an Outing when host approves an applicant
 */
export function createOrUnlockOutingGroupChat(
  rawOuting: OutingPlan,
  rawApplicant?: OutingAttendee
): ChatConversation[] {
  // Public surfaces (chat members, system messages) only ever carry @usernames
  const hostLabel = toHandle(rawOuting.hostHandle);
  const outing: OutingPlan = {
    ...rawOuting,
    hostName: hostLabel,
    attendees: (rawOuting.attendees || []).map(a => {
      const h = toHandle(a.userHandle);
      return { ...a, userHandle: h, userName: h };
    }),
  };
  const approvedApplicant: OutingAttendee | undefined = rawApplicant
    ? { ...rawApplicant, userHandle: toHandle(rawApplicant.userHandle), userName: toHandle(rawApplicant.userHandle) }
    : undefined;
  const CHATS_LOCAL_KEY = 'rada_conversations';
  let conversations: ChatConversation[] = [];
  try {
    const raw = localStorage.getItem(CHATS_LOCAL_KEY);
    if (raw) conversations = JSON.parse(raw);
  } catch (e) {}

  const chatId = `grp-outing-${outing.id}`;
  const existingIndex = conversations.findIndex(c => c.id === chatId);

  const confirmedNames = Array.from(new Set([
    outing.hostName,
    ...(approvedApplicant ? [approvedApplicant.userName] : []),
    ...(outing.attendees || [])
      .filter(a => a.status === 'approved' || a.status === 'joined')
      .map(a => a.userName)
  ]));

  const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (existingIndex >= 0) {
    const existing = conversations[existingIndex];
    const newMembers = Array.from(new Set([...(existing.members || []), ...confirmedNames]));
    const updatedMessages = [...existing.messages];
    if (approvedApplicant) {
      updatedMessages.push({
        id: `msg-appr-${Date.now()}`,
        sender: 'system',
        text: `${approvedApplicant.userName} was approved by ${outing.hostName}! Welcome to the group chat.`,
        time: timeStr
      });
    }

    const updatedConv: ChatConversation = {
      ...existing,
      members: newMembers,
      lastMessage: approvedApplicant 
        ? `${approvedApplicant.userName} joined the group` 
        : existing.lastMessage,
      messages: updatedMessages
    };

    conversations[existingIndex] = updatedConv;
  } else {
    const initialMessages = [
      {
        id: `msg-welcome-${Date.now()}`,
        sender: 'system' as const,
        text: unlockMessageText(outing.spotTitle, outing.date, outing.time, outing.hostName),
        time: timeStr
      }
    ];

    if (approvedApplicant) {
      initialMessages.push({
        id: `msg-appr-${Date.now() + 1}`,
        sender: 'system' as const,
        text: `${approvedApplicant.userName} joined the hangout group! Connect with everyone before heading out.`,
        time: timeStr
      });
    }

    const newGroupConv: ChatConversation = {
      id: chatId,
      name: `Outing: ${outing.spotTitle}`,
      avatar: outing.spotImage || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800&auto=format&fit=crop',
      type: 'group',
      lastMessage: approvedApplicant 
        ? `${approvedApplicant.userName} joined the hangout` 
        : `Temporary group chat unlocked for ${outing.spotTitle}`,
      outingId: outing.id,
      outingTitle: outing.spotTitle,
      isTemporary: true,
      members: confirmedNames,
      messages: initialMessages
    };

    conversations = [newGroupConv, ...conversations];
  }

  try {
    localStorage.setItem(CHATS_LOCAL_KEY, JSON.stringify(conversations));
  } catch (e) {}

  return conversations;
}




// =====================================================================
// ADMIN CONTROL HUB
// =====================================================================
// NOTE: requireAdmin() is a client-side guard so the UI fails fast. It is NOT a security
// boundary. Enforce admin-only writes with Supabase RLS / RPCs (see admin_migration.sql).
async function requireAdmin(): Promise<{ uid: string | null; error: string | null }> {
  if (!isSupabaseConfigured) return { uid: null, error: 'Cloud sync is not configured.' };
  try {
    const { data } = await supabase.auth.getUser();
    const u: any = data?.user;
    if (!u) return { uid: null, error: 'You must be signed in.' };
    const role = u.app_metadata?.role || u.user_metadata?.role;
    if (!isPlatformAdmin({ email: u.email, role })) {
      return { uid: null, error: 'Admin access required.' };
    }
    return { uid: u.id as string, error: null };
  } catch (e) {
    return { uid: null, error: errMsg(e) };
  }
}

/** Upserts profile fields, degrading through the attempts when columns do not exist yet. */
async function upsertProfileFields(uid: string, attempts: Record<string, any>[]): Promise<string | null> {
  const now = new Date().toISOString();
  let lastError: string | null = null;
  for (const fields of attempts) {
    try {
      const { error } = await supabase
        .from('profiles')
        .upsert({ id: uid, ...fields, updated_at: now }, { onConflict: 'id' });
      if (!error) return null;
      lastError = error.message;
      if (!isColumnError(error.message)) break;
    } catch (e) {
      lastError = errMsg(e);
      break;
    }
  }
  return lastError
    ? (isColumnError(lastError) ? `${lastError} (run admin_migration.sql to add the missing columns)` : lastError)
    : 'Update failed.';
}

// ---------- Platform metrics ----------
export async function fetchPlatformStats(): Promise<PlatformStats> {
  const out: PlatformStats = {
    totalUsers: null,
    totalSpots: null,
    totalEvents: null,
    totalBusinesses: null,
    professionalHosts: null,
    unclaimedSpots: null,
  };
  if (!isSupabaseConfigured) return out;

  const count = async (build: () => any): Promise<number | null> => {
    try {
      const { count: c, error } = await build();
      return error ? null : (c ?? 0);
    } catch {
      return null;
    }
  };

  const [users, hosts, businesses, unclaimedSpotsCount, listings] = await Promise.all([
    count(() => supabase.from('profiles').select('*', { count: 'exact', head: true })),
    count(() =>
      supabase
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .or('is_creator.eq.true,account_type.eq.professional')
    ),
    count(() => supabase.from('rada_businesses').select('*', { count: 'exact', head: true })),
    count(() => supabase.from('unclaimedspots').select('*', { count: 'exact', head: true })),
    fetchListings(),
  ]);

  out.totalUsers = users;
  out.professionalHosts = hosts;
  out.totalBusinesses = businesses;
  out.totalSpots = unclaimedSpotsCount;
  out.unclaimedSpots = unclaimedSpotsCount;
  if (listings) {
    out.totalEvents = listings.event.length;
  }
  return out;
}

// ---------- Users ----------
/** Lists platform accounts for moderation. Pass businesses so merchants can be flagged. */
export async function fetchAdminUsers(businesses: BusinessAccount[] = []): Promise<AdminUserRecord[] | null> {
  const guard = await requireAdmin();
  if (guard.error) return null;

  let res: any = await supabase.from('profiles').select('*').order('created_at', { ascending: false });
  if (res.error) res = await supabase.from('profiles').select('*');
  if (res.error || !res.data) return null;

  const bizByOwner = new Map<string, string[]>();
  for (const b of businesses) {
    if (!b.ownerId) continue;
    bizByOwner.set(b.ownerId, [...(bizByOwner.get(b.ownerId) || []), b.id]);
  }

  return (res.data as any[]).map((row): AdminUserRecord => {
    const id = String(row.id);
    const businessIds = bizByOwner.get(id) || [];
    const email = row.email ? String(row.email) : undefined;
    const isOfficial = isOfficialAdmin(email);
    const isAdmin = isPlatformAdmin({ email, role: row.role });
    let permissions = row.admin_permissions || row.adminPermissions;
    if (typeof permissions === 'string') {
      try { permissions = JSON.parse(permissions); } catch (_) {}
    }
    if (isAdmin && !permissions) {
      permissions = isOfficial ? SUPER_ADMIN_PERMISSIONS : DEFAULT_DELEGATED_PERMISSIONS;
    }
    return {
      id,
      name: cleanDisplayName(row.display_name || row.full_name || row.name || ''),
      username: row.username ? normalizeUsername(String(row.username)) : undefined,
      email,
      avatar: row.avatar_url || undefined,
      role: isAdmin ? 'admin' : businessIds.length > 0 || row.role === 'merchant' ? 'merchant' : 'user',
      isCreator: row.is_creator === true || row.account_type === 'professional',
      isMerchant: businessIds.length > 0,
      businessIds,
      isSuspended: row.is_suspended === true,
      suspendedReason: row.suspended_reason || undefined,
      suspendedAt: row.suspended_at || undefined,
      createdAt: row.created_at || undefined,
      isOfficialAdmin: isOfficial,
      adminPermissions: permissions,
    };
  });
}

/** Set or update a user's admin role and granular permission limits. */
export async function setUserAdminRole(
  uid: string,
  role: 'admin' | 'user',
  permissions?: AdminPermissions
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('setUserAdminRole').message;
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  if (guard.uid === uid && role !== 'admin') {
    return 'You cannot revoke your own admin account.';
  }

  const now = new Date().toISOString();
  return upsertProfileFields(uid, [
    {
      role,
      admin_permissions: role === 'admin' ? (permissions || DEFAULT_DELEGATED_PERMISSIONS) : null,
      updated_at: now,
    },
    {
      role,
      updated_at: now,
    },
  ]);
}

/** Block / unblock an account. Enforce it in the app by calling fetchSuspensionState() after sign-in. */
export async function setUserSuspension(
  uid: string,
  suspended: boolean,
  reason?: string
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('setUserSuspension').message;
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  if (guard.uid === uid) return 'You cannot suspend your own admin account.';
  const now = new Date().toISOString();
  return upsertProfileFields(uid, [
    {
      is_suspended: suspended,
      suspended_reason: suspended ? (reason || null) : null,
      suspended_at: suspended ? now : null,
    },
    { is_suspended: suspended },
  ]);
}

/** Call after login / on app load so blocked accounts are signed out. */
export async function fetchSuspensionState(uid: string): Promise<{ suspended: boolean; reason?: string }> {
  if (!isSupabaseConfigured || !uid) return { suspended: false };
  try {
    const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle();
    return data?.is_suspended === true
      ? { suspended: true, reason: data.suspended_reason || undefined }
      : { suspended: false };
  } catch {
    return { suspended: false };
  }
}

/** Removes professional (creator/host) status from another user. Does not touch the admin's own auth metadata. */
export async function revokeCreatorStatus(uid: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('revokeCreatorStatus').message;
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  return upsertProfileFields(uid, [
    { is_creator: false, account_type: 'personal', professional_since: null },
    { is_creator: false, account_type: 'personal' },
    { is_creator: false },
  ]);
}

/** Removes a merchant's verified status (sets the business back to rejected with a note). */
export async function revokeBusinessStatus(businessId: string, note?: string): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('revokeBusinessStatus').message;
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  return reviewBusiness(businessId, {
    verified: false,
    verificationStatus: 'rejected',
    verificationNote: note || 'Business status revoked by admin.',
    verifiedBy: 'admin',
  });
}

export type AdminAccountDeleteStatus = 'deleted' | 'partial' | 'failed';

export interface AdminAccountDeleteResult {
  status: AdminAccountDeleteStatus;
  error: string | null;
  authDeleted: boolean;
  partial: boolean;
  deletedTables: string[];
  warnings: string[];
}

export function formatAdminDeleteAuthError(rawMessage: unknown): string {
  const msg = String(rawMessage || '').trim() || 'Unknown error calling admin_delete_user RPC.';
  if (/could not find the function|pgrst202|42883|does not exist/i.test(msg)) {
    return `admin_delete_user RPC is missing or unavailable in Supabase (${msg})`;
  }
  return msg;
}

export function summarizeAdminAccountDeletion(input: {
  deletedTables: string[];
  authDeleted: boolean;
  authError?: string | null;
  warnings: string[];
}): AdminAccountDeleteResult {
  const { deletedTables, authDeleted, authError, warnings } = input;
  const tableWarnings = warnings.filter((w) => !w.startsWith('auth user:'));

  if (!authDeleted) {
    const authDetail =
      authError ||
      warnings.find((w) => w.startsWith('auth user:')) ||
      'admin_delete_user did not confirm Auth deletion.';
    if (deletedTables.length > 0) {
      const extra = tableWarnings.length > 0 ? ` Other cleanup warnings: ${tableWarnings.join('; ')}.` : '';
      return {
        status: 'partial',
        partial: true,
        authDeleted: false,
        deletedTables,
        warnings,
        error:
          `Partial deletion only: removed ${deletedTables.join(', ')}, but Auth account deletion failed (${authDetail}). ` +
          `The user's auth.users login still exists; permanent deletion did NOT complete.${extra}`,
      };
    }
    const details = warnings.length > 0 ? ` Details: ${warnings.join('; ')}.` : '';
    return {
      status: 'failed',
      partial: false,
      authDeleted: false,
      deletedTables,
      warnings,
      error: `Account deletion failed: Auth deletion failed (${authDetail}) and no app data was deleted.${details}`,
    };
  }

  if (warnings.length > 0) {
    return {
      status: 'partial',
      partial: true,
      authDeleted: true,
      deletedTables,
      warnings,
      error:
        `Auth account deleted, but some app data failed to delete (${warnings.join('; ')}). ` +
        `Review remaining records before treating deletion as complete.`,
    };
  }

  return {
    status: 'deleted',
    partial: false,
    authDeleted: true,
    deletedTables,
    warnings: [],
    error: null,
  };
}

/**
 * Deletes an account's platform data (listings, businesses, saved data, profile) and attempts to
 * remove the auth.users record via the admin_delete_user RPC. Never treats failed Auth deletion
 * or partial cleanup as a clean permanent deletion.
 */
export async function executeAdminAccountDeletion(
  uid: string,
  deps: {
    guardFn: () => Promise<{ uid: string | null; error: string | null }>;
    client: any;
  }
): Promise<AdminAccountDeleteResult> {
  const guard = await deps.guardFn();
  if (guard.error) {
    return { status: 'failed', error: guard.error, authDeleted: false, partial: false, deletedTables: [], warnings: [] };
  }
  if (guard.uid === uid) {
    return {
      status: 'failed',
      error: 'You cannot delete your own admin account.',
      authDeleted: false,
      partial: false,
      deletedTables: [],
      warnings: [],
    };
  }

  const warnings: string[] = [];
  const deletedTables: string[] = [];
  const step = async (label: string, run: () => PromiseLike<{ error: { message: string } | null }>) => {
    try {
      const { error } = await run();
      if (error) warnings.push(`${label}: ${error.message}`);
      else deletedTables.push(label);
    } catch (e) {
      warnings.push(`${label}: ${errMsg(e)}`);
    }
  };

  await step('rada_listings', () => deps.client.from('rada_listings').delete().eq('owner_id', uid));
  await step('rada_businesses', () => deps.client.from('rada_businesses').delete().eq('owner_id', uid));
  await step('rada_user_data', () => deps.client.from('rada_user_data').delete().eq('user_id', uid));
  await step('profiles', () => deps.client.from('profiles').delete().eq('id', uid));

  let authDeleted = false;
  let authError: string | null = null;
  try {
    const { data, error } = await deps.client.rpc('admin_delete_user', { target_id: uid });
    if (error) {
      authError = formatAdminDeleteAuthError(error.message);
      warnings.push(`auth user: ${authError}`);
    } else if (data === false || (data && typeof data === 'object' && (data as any).ok === false)) {
      authError = formatAdminDeleteAuthError((data as any).error || 'admin_delete_user returned false.');
      warnings.push(`auth user: ${authError}`);
    } else {
      authDeleted = true;
    }
  } catch (e) {
    authError = formatAdminDeleteAuthError(errMsg(e));
    warnings.push(`auth user: ${authError}`);
  }

  return summarizeAdminAccountDeletion({ deletedTables, authDeleted, authError, warnings });
}

export async function deleteAccountAdmin(uid: string): Promise<AdminAccountDeleteResult> {
  return executeAdminAccountDeletion(uid, { guardFn: requireAdmin, client: supabase });
}

// ---------- Subscriptions ----------
export async function setBusinessSubscription(
  businessId: string,
  sub: { status: SubscriptionStatus; plan?: string; amount?: number; renewsAt?: string }
): Promise<string | null> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;

  const patch = {
    subscriptionStatus: sub.status,
    subscriptionPlan: sub.plan,
    subscriptionAmount: sub.amount,
    subscriptionRenewsAt: sub.renewsAt,
  };
  try {
    const { data: row } = await supabase.from('rada_businesses').select('data').eq('id', businessId).maybeSingle();
    const merged = { ...(row?.data || {}), ...patch };
    let { error } = await supabase
      .from('rada_businesses')
      .update({
        data: merged,
        subscription_status: sub.status,
        subscription_plan: sub.plan ?? null,
        subscription_amount: sub.amount ?? null,
        subscription_renews_at: sub.renewsAt ?? null,
      })
      .eq('id', businessId);
    if (error && isColumnError(error.message)) {
      // Columns not migrated yet: keep the state inside the data blob so nothing is lost
      error = (await supabase.from('rada_businesses').update({ data: merged }).eq('id', businessId)).error;
    }
    return error ? error.message : null;
  } catch (e) {
    return errMsg(e);
  }
}

// ---------- Unclaimed spots ----------
/**
 * Publishes a fully built SpotItem (from the merchant-style spot form) as an admin listing:
 * no business, is_claimed = false, so a verified business can claim it later.
 */
export async function publishAdminSpot(spot: SpotItem): Promise<string | null> {
  const guard = await requireAdmin();
  if (guard.error || !guard.uid) return guard.error || 'Admin access required.';
  const stamped: SpotItem = {
    ...spot,
    businessId: undefined,
    merchantId: guard.uid,
    is_claimed: false,
    isAdminPublished: true,
    isUserUploaded: false,
  };
  return upsertListing('spot', stamped, null, guard.uid);
}

/**
 * Publishes an unclaimed spot using the Admin Dashboard form inputs.
 */
export async function publishUnclaimedSpot(
  input: UnclaimedSpotInput
): Promise<{ error: string | null; spot: SpotItem | null }> {
  const guard = await requireAdmin();
  if (guard.error || !guard.uid) return { error: guard.error || 'Admin access required.', spot: null };

  const id = isStagingEnv() ? makeStagingId('spots', input.title) : Date.now();
  const spot: SpotItem = {
    id,
    title: input.title,
    category: input.category,
    neighborhood: input.neighborhood,
    address: input.address,
    description: input.description || '',
    phone: input.phone || '',
    openingHours: input.openingHours || '',
    price: input.price || 'KES 1,000 - 2,500',
    img: input.img || '',
    lat: input.lat ?? -1.2921,
    lng: input.lng ?? 36.8219,
    rating: '4.8',
    reviewCount: 0,
    reviews: [],
    is_claimed: false,
    isAdminPublished: true,
    isUserUploaded: false,
    merchantId: guard.uid,
    website: input.website,
    instagram: input.instagram,
    socialLinks: {
      website: input.website,
      instagram: input.instagram,
    },
  };

  const err = await upsertListing('spot', spot, null, guard.uid);
  if (err) return { error: err, spot: null };
  return { error: null, spot };
}

/** Spots still waiting for a merchant. Used by the admin list and by the merchant "Claim" search. */
export async function fetchUnclaimedSpots(query = ''): Promise<any[] | null> {
  let listings: CloudListings | null = null;
  try {
    listings = await fetchListings();
  } catch (e) {
    console.warn('fetchUnclaimedSpots: listings load failed', e);
  }
  const q = query.trim().toLowerCase();
  const matches = (s: any) =>
    !q || [s.title, s.neighborhood, s.address, s.category, s.subcategory, s.description]
      .some(v => String(v || '').toLowerCase().includes(q));

  const listingSpots: any[] = listings?.spot || [];
  const fromListings = listingSpots.filter((s: any) => {
    // Unclaimed = explicitly marked false or user-uploaded with no business
    const isUnclaimed = s.is_claimed === false || (s.isUserUploaded && !s.businessId);
    return isUnclaimed && matches(s);
  });

  // Real imported places from the Supabase `unclaimedspots` table (skip ones already claimed via a listing row)
  const knownIds = new Set(listingSpots.map((s: any) => String(s.id)));
  let imported: any[] = [];
  try {
    imported = (await loadUnclaimedSpots()).filter(s => !knownIds.has(String(s.id)) && matches(s));
  } catch (e) {
    console.warn('fetchUnclaimedSpots: unclaimedspots load failed', e);
  }
  return [...fromListings, ...imported];
}

/** A merchant claims an unclaimed spot for one of their businesses. */
export async function claimUnclaimedSpot(
  spotId: number | string,
  businessId: string,
  ownerId: string
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('claimUnclaimedSpot').message;
  if (!isSupabaseConfigured) return null;
  const safeOwner = isValidUuid(ownerId) ? ownerId : toValidUuid(ownerId);
  const safeBiz = isValidUuid(businessId) ? businessId : toValidUuid(businessId);
  if (!safeOwner) return 'you must be signed in to claim a spot';

  const rowId = listingUuid('spot', spotId);
  const now = new Date().toISOString();

  const { data: row, error: readErr } = await supabase
    .from('rada_listings')
    .select('data')
    .eq('id', rowId)
    .maybeSingle();
  if (readErr) return readErr.message;

  // Imported places live in `unclaimedspots`; on first claim, copy into rada_listings as a claimed spot.
  if (!row?.data && typeof spotId === 'string' && spotId.startsWith('unclaimed-')) {
    const rawId = spotId.slice('unclaimed-'.length);
    const { data: src, error: srcErr } = await supabase.from('unclaimedspots').select('*').eq('id', rawId).maybeSingle();
    if (srcErr) return srcErr.message;
    if (!src) return 'spot not found';
    const base = (await loadUnclaimedSpots()).find(s => String(s.id) === spotId);
    if (!base) return 'spot not found';
    const { reviews, reviewCount, rating, hasRealPhoto, ...spotData } = base as any;
    const claimedNew = {
      ...spotData,
      isUnclaimedImport: false,
      importedFrom: 'unclaimedspots',
      is_claimed: true,
      businessId,
      merchantId: safeOwner,
      claimedByBusinessId: businessId,
      claimedAt: now,
    };
    const { error: insErr } = await supabase.from('rada_listings').upsert({
      id: rowId,
      kind: 'spot',
      owner_id: safeOwner,
      business_id: safeBiz,
      data: claimedNew,
      created_at: now,
      updated_at: now,
    }, { onConflict: 'id' });
    return insErr ? insErr.message : null;
  }

  if (!row?.data) return 'spot not found';
  if (row.data.is_claimed !== false) return 'this spot has already been claimed';

  const claimed = {
    ...row.data,
    is_claimed: true,
    businessId,
    merchantId: safeOwner,
    claimedByBusinessId: businessId,
    claimedAt: now,
  };

  const { error } = await supabase
    .from('rada_listings')
    .update({ data: claimed, owner_id: safeOwner, business_id: safeBiz, updated_at: now })
    .eq('id', rowId);
  if (error) return error.message;

  return null;
}

// ---------- Spot Claim Requests with Proof of Ownership ----------
const CLAIM_PROOF_BUCKET = 'claim-proofs';
const CLAIM_PROOF_PREFIX = 'claimproof:';

function readLocalClaims(): SpotClaimRequest[] {
  try {
    const raw = localStorage.getItem('rada_spot_claims');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeLocalClaims(list: SpotClaimRequest[]) {
  try {
    localStorage.setItem('rada_spot_claims', JSON.stringify(list));
  } catch {}
}

/** Proof documents go to a PRIVATE bucket (only the applicant and admins can read them). */
async function uploadClaimProofs(docs: string[], uid: string, claimId: string): Promise<string[]> {
  assertNotStagingProductionWrite('uploadClaimProofs');
  const out: string[] = [];
  let n = 0;
  for (const d of docs || []) {
    n++;
    if (typeof d !== 'string' || !d.startsWith('data:')) {
      if (d) out.push(d); // already a stored path
      continue;
    }
    const blob = d.startsWith('data:image/') ? await dataUrlToBlob(d) : await (await fetch(d)).blob();
    const ext = blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${uid}/${String(claimId).replace(/[^a-zA-Z0-9_-]/g, '')}-${n}.${ext}`;
    const { error } = await supabase.storage.from(CLAIM_PROOF_BUCKET).upload(path, blob, {
      contentType: blob.type || 'image/jpeg',
      upsert: false,
    });
    if (error && !/exist|duplicate/i.test(error.message)) throw new Error(`proof upload failed: ${error.message}`);
    out.push(CLAIM_PROOF_PREFIX + path);
  }
  return out;
}

/** Turns stored proof paths into short-lived links the viewer is allowed to open. */
async function signClaimProofs(docs: string[]): Promise<string[]> {
  const paths = docs.filter(d => typeof d === 'string' && d.startsWith(CLAIM_PROOF_PREFIX)).map(d => d.slice(CLAIM_PROOF_PREFIX.length));
  if (paths.length === 0) return docs;
  const { data } = await supabase.storage.from(CLAIM_PROOF_BUCKET).createSignedUrls(paths, 3600);
  const map = new Map<string, string>();
  for (const x of data || []) if (x.path && x.signedUrl) map.set(x.path, x.signedUrl);
  return docs
    .map(d => (typeof d === 'string' && d.startsWith(CLAIM_PROOF_PREFIX) ? map.get(d.slice(CLAIM_PROOF_PREFIX.length)) || '' : d))
    .filter(Boolean);
}

export async function fetchSpotClaims(): Promise<SpotClaimRequest[]> {
  const localClaims = readLocalClaims();
  if (!isSupabaseConfigured) return localClaims;

  try {
    // RLS: admins see every claim, everyone else only their own
    const { data, error } = await supabase.from('spot_claims').select('*').order('created_at', { ascending: false });
    if (error) {
      console.warn('fetchSpotClaims failed:', error.message);
      return localClaims;
    }
    const remote: SpotClaimRequest[] = [];
    for (const r of data || []) {
      const d = (r.data || {}) as any;
      remote.push({
        ...d,
        id: r.id,
        spotId: d.spotId ?? r.spot_id,
        businessId: d.businessId ?? r.business_id,
        applicantUserId: r.applicant_user_id,
        status: r.status,
        rejectionReason: r.rejection_reason ?? undefined,
        reviewedAt: r.reviewed_at ?? undefined,
        reviewedBy: r.reviewed_by ?? undefined,
        createdAt: d.createdAt || r.created_at,
        proofDocuments: await signClaimProofs(Array.isArray(d.proofDocuments) ? d.proofDocuments : []),
      });
    }
    const map = new Map<string, SpotClaimRequest>();
    for (const c of remote) map.set(c.id, c);
    for (const c of localClaims) if (!map.has(c.id)) map.set(c.id, c);
    return Array.from(map.values());
  } catch (err) {
    console.warn('fetchSpotClaims failed:', err);
    return localClaims;
  }
}

export async function submitSpotClaim(claim: SpotClaimRequest): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('submitSpotClaim').message;
  writeLocalClaims([claim, ...readLocalClaims().filter(c => c.id !== claim.id)]);
  const err = await submitSpotClaimRemote(claim);
  // if the server refused it, don't leave a phantom "pending" claim on this device
  if (err) writeLocalClaims(readLocalClaims().filter(c => c.id !== claim.id));
  return err;
}

async function submitSpotClaimRemote(claim: SpotClaimRequest): Promise<string | null> {
  if (!isSupabaseConfigured) return null;

  try {
    const { data: u } = await supabase.auth.getUser();
    const uid = u?.user?.id;
    if (!uid) return 'Sign in to submit a claim.';
    if (!isValidUuid(String(claim.businessId))) return 'Save your business to your account before claiming a spot.';

    const proofs = await uploadClaimProofs(claim.proofDocuments || [], uid, claim.id);
    const stored = { ...claim, applicantUserId: uid, proofDocuments: proofs };

    const { error } = await supabase.from('spot_claims').insert({
      id: String(claim.id),
      spot_id: String(claim.spotId),
      applicant_user_id: uid,
      business_id: claim.businessId,
      data: stored,
    });
    if (error) {
      if (error.code === '23505') return 'You already have a pending claim for this spot.';
      return error.message;
    }
    return null;
  } catch (err) {
    console.warn('submitSpotClaim failed:', err);
    return errMsg(err) || 'Could not submit the claim.';
  }
}

export async function reviewSpotClaim(
  claimId: string,
  status: 'approved' | 'rejected',
  rejectionReason?: string,
  reviewedBy = 'admin'
): Promise<string | null> {
  if (isStagingEnv()) return new StagingSafetyError('reviewSpotClaim').message;
  const now = new Date().toISOString();
  const local = readLocalClaims();
  if (local.some(c => c.id === claimId)) {
    writeLocalClaims(local.map(c => c.id === claimId
      ? { ...c, status, rejectionReason: status === 'rejected' ? rejectionReason : undefined, reviewedAt: now, reviewedBy }
      : c));
  }

  if (!isSupabaseConfigured) return null;

  const guard = await requireAdmin();
  if (guard.error) return guard.error;

  const { data: row, error: readErr } = await supabase.from('spot_claims').select('*').eq('id', claimId).maybeSingle();
  if (readErr) return readErr.message;
  if (!row) return 'This claim was never sent to the server, so it cannot be reviewed.';

  const { error: upErr } = await supabase.from('spot_claims').update({
    status,
    rejection_reason: status === 'rejected' ? (rejectionReason || null) : null,
    reviewed_at: now,
    reviewed_by: reviewedBy,
  }).eq('id', claimId);
  if (upErr) return upErr.message;

  if (status === 'approved') {
    const d = (row.data || {}) as any;
    const err = await claimUnclaimedSpot(d.spotId ?? row.spot_id, row.business_id, row.applicant_user_id);
    if (err) {
      // put it back so the admin can retry
      await supabase.from('spot_claims').update({ status: 'pending', reviewed_at: null, reviewed_by: null }).eq('id', claimId);
      return `Claim approved but not applied: ${err}`;
    }
  }
  return null;
}

// =====================================================================
// COMMUNITY SPOT SUBMISSION & APPROVAL WORKFLOW
// =====================================================================

/**
 * Uploads a spot photo to the 'rada-media' bucket (resized + compressed, in the user's own folder).
 * Falls back to a local base64 Data URL if the upload fails or the user is offline.
 */
async function uploadSpotPhotoFile(file: File, uid: string): Promise<string> {
  if (isStagingEnv()) {
    const staged = await stageMediaFile(file, { actor: uid || null });
    return staged.url;
  }
  const dataUrl: string = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
  if (!dataUrl) return '';
  // Storage only accepts writes into your own <uid>/ folder, so signed-out users keep the local copy
  if (!isSupabaseConfigured || !uid || uid === 'community') return dataUrl;
  // Resizes to 1280px, compresses, uploads to the media bucket; falls back to the local copy on failure
  return uploadDataUrl(dataUrl, uid);
}

/**
 * Suggest a spot (anyone signed in can add a place they do not own):
 * - Uploads the photo files to storage and keeps the public URLs
 * - Publishes the listing straight away so everyone can see it, as a COMMUNITY spot:
 *     status 'suggested', is_claimed false, no business. It gets no verified badge.
 * - Any approved business can claim it later (with proof, reviewed by RADA).
 * - RADA can still review it afterwards: keep (approved, still no badge) or remove (rejected).
 * The database enforces the rules (5 suggestions a day, owner fixed to the signed-in user).
 */
export async function submitCommunitySpot(
  spotData: Partial<SpotItem>,
  imageFiles: File[] = []
): Promise<{ spot: SpotItem | null; error: string | null }> {
  try {
    let userId = spotData.submitted_by_user_id || '';
    let userEmail = spotData.submitted_by_email || '';
    let userName = spotData.submitted_by_name || '';
    let signedIn = false;

    if (isSupabaseConfigured && supabase?.auth) {
      try {
        const { data: userData } = await supabase.auth.getUser();
        if (userData?.user) {
          signedIn = true;
          userId = userData.user.id;
          userEmail = userData.user.email || userEmail;
          userName = userData.user.user_metadata?.name || userData.user.user_metadata?.full_name || userName;
        }
      } catch {}
    }

    // A spot everyone can see needs a real account behind it (and the daily limit needs one too).
    if (isSupabaseConfigured && !signedIn) {
      return { spot: null, error: 'Please sign in to suggest a spot.' };
    }
    if (!userId) {
      userId = toValidUuid('user-' + Date.now());
    }

    // 1. Upload the photo files
    const uploadedUrls: string[] = [];
    for (const file of imageFiles || []) {
      const url = await uploadSpotPhotoFile(file, userId);
      if (url) uploadedUrls.push(url);
    }

    const combinedPhotos = Array.from(new Set([
      ...uploadedUrls,
      ...(spotData.photos || []),
      ...(spotData.images || []),
      ...(spotData.img ? [spotData.img] : [])
    ])).filter(Boolean);

    const primaryImg = combinedPhotos[0] || '';
    const spotId = typeof spotData.id === 'number' ? spotData.id : Date.now();
    const now = new Date().toISOString();

    const newSpot: SpotItem = {
      id: spotId,
      title: spotData.title || 'Untitled Community Spot',
      category: spotData.category || 'restaurants_dining',
      neighborhood: spotData.neighborhood || 'Nairobi',
      address: spotData.address || `${spotData.neighborhood || 'Nairobi'}, Nairobi`,
      description: spotData.description || '',
      price: spotData.price || 'Mid',
      tags: spotData.tags || [],
      photos: combinedPhotos,
      images: combinedPhotos.length > 0 ? combinedPhotos : [],
      img: primaryImg,
      lat: spotData.lat ?? -1.2921,
      lng: spotData.lng ?? 36.8219,
      // No exact pin yet, so "near me" must not trust these coordinates
      ...(spotData.lat == null ? { hasCoords: false } : {}),
      rating: '',
      reviewCount: 0,
      reviews: [],
      status: 'suggested',
      is_claimed: false,
      isUserUploaded: true,
      isAdminPublished: false,
      submitted_by_user_id: userId,
      submitted_by_name: userName || 'Community Explorer',
      submitted_by_email: userEmail || undefined,
      submittedAt: now,
    } as SpotItem;

    // 2. Offline / demo mode: keep it on this device only
    if (!isSupabaseConfigured || !supabase) {
      try {
        const raw = localStorage.getItem('rada_community_spots');
        const existing: SpotItem[] = raw ? JSON.parse(raw) : [];
        localStorage.setItem('rada_community_spots', JSON.stringify([newSpot, ...existing.filter(x => String(x.id) !== String(newSpot.id))]));
      } catch (e) {
        console.warn('Local community spot storage error:', e);
      }
      return { spot: newSpot, error: null };
    }

    // Staging mode: persist ONLY to staging store, never production rada_listings
    if (isStagingEnv()) {
      const stagedSpot: SpotItem = {
        ...newSpot,
        id: makeStagingId('spots', newSpot.title),
      };
      await stageUpsertRecord('spots', stagedSpot, { isNew: true, actor: userId });
      return { spot: stagedSpot, error: null };
    }

    // 3. Publish for everyone. The listing guard accepts this shape (no business, unclaimed, user uploaded).
    const { error: insErr } = await supabase.from('rada_listings').insert({
      id: listingUuid('spot', newSpot.id),
      kind: 'spot',
      owner_id: userId,
      business_id: null,
      status: 'published',
      title: String(newSpot.title).slice(0, 300),
      description: newSpot.description || null,
      area: newSpot.neighborhood || null,
      data: newSpot,
      created_at: now,
      updated_at: now,
    });
    if (insErr) {
      console.warn('community spot insert error:', insErr.message);
      return { spot: null, error: insErr.message };
    }
    return { spot: newSpot, error: null };
  } catch (err: any) {
    console.error('submitCommunitySpot error:', err);
    return { spot: null, error: err?.message || 'Failed to add this spot' };
  }
}

/**
 * Fetch all pending user-submitted spots for Admin review.
 */
export async function fetchPendingUserSpots(): Promise<SpotItem[]> {
  const pendingMap = new Map<string, SpotItem>();

  // 1. Check local storage
  try {
    const raw = localStorage.getItem('rada_community_spots');
    if (raw) {
      const list: SpotItem[] = JSON.parse(raw);
      list.filter(s => s.status === 'pending_approval' || s.status === 'suggested').forEach(s => pendingMap.set(String(s.id), s));
    }
  } catch {}

  // 2. Query Supabase
  if (isSupabaseConfigured && supabase) {
    try {
      const { data: listingsData } = await supabase
        .from('rada_listings')
        .select('*')
        .eq('kind', 'spot')
        .order('created_at', { ascending: false });

      if (listingsData) {
        for (const row of listingsData) {
          const d = row.data as SpotItem;
          // Old drafts waiting for approval, plus community-suggested spots that are live but not yet reviewed
          const awaiting = d && (d.status === 'pending_approval' || (row as any).status === 'pending_approval' || d.status === 'suggested');
          if (awaiting && (row as any).status !== 'archived') {
            pendingMap.set(String(d.id || row.id), {
              ...d,
              id: d.id || row.id,
              status: d.status === 'suggested' ? 'suggested' : 'pending_approval',
              photos: d.photos || d.images || (d.img ? [d.img] : []),
            });
          }
        }
      }
    } catch (err) {
      console.warn('fetchPendingUserSpots rada_listings error:', err);
    }

  }

  return Array.from(pendingMap.values());
}

/**
 * Approve a user-submitted community spot:
 * - Sets status: 'approved'
 * - Makes it live on RADA
 */
export async function approveCommunitySpot(
  spotId: number | string
): Promise<{ spot: SpotItem | null; error: string | null }> {
  if (isStagingEnv()) {
    const existing = getStagingDocumentSync()?.spots?.[String(spotId)]?.data || { id: spotId };
    const approved: SpotItem = { ...existing, id: spotId, status: 'approved', is_claimed: false };
    try {
      await stageUpsertRecord('spots', approved, { isNew: false, note: 'Approved community spot in staging only' });
      return { spot: approved, error: null };
    } catch (e) {
      return { spot: null, error: errMsg(e) };
    }
  }
  const now = new Date().toISOString();
  let approvedSpot: SpotItem | null = null;

  // 1. Update in local storage
  try {
    const raw = localStorage.getItem('rada_community_spots');
    if (raw) {
      const list: SpotItem[] = JSON.parse(raw);
      const updated = list.map(s => {
        if (String(s.id) === String(spotId)) {
          approvedSpot = {
            ...s,
            status: 'approved',
            is_claimed: false,
          };
          return approvedSpot;
        }
        return s;
      });
      localStorage.setItem('rada_community_spots', JSON.stringify(updated));
    }

    // Also add to rada_spots so it's live
    if (approvedSpot) {
      const rawSpots = localStorage.getItem('rada_spots');
      const curSpots: SpotItem[] = rawSpots ? JSON.parse(rawSpots) : [];
      const updatedLive = [approvedSpot, ...curSpots.filter(s => String(s.id) !== String(spotId))];
      localStorage.setItem('rada_spots', JSON.stringify(updatedLive));
    }
  } catch (err) {
    console.warn('approveCommunitySpot local error:', err);
  }

  // 2. Publish in Supabase (admin only: the listing moves from draft to published)
  if (isSupabaseConfigured && supabase) {
    const rowId = listingUuid('spot', spotId);
    const { data: row, error: readErr } = await supabase.from('rada_listings').select('data').eq('id', rowId).maybeSingle();
    if (readErr) return { spot: approvedSpot, error: readErr.message };
    if (row?.data) {
      approvedSpot = { ...row.data, status: 'approved', is_claimed: false };
      const { error: upErr } = await supabase.from('rada_listings').update({
        status: 'published',
        data: approvedSpot,
        updated_at: now,
      }).eq('id', rowId);
      if (upErr) return { spot: approvedSpot, error: upErr.message };
    }
  }

  return { spot: approvedSpot, error: null };
}

/**
 * Reject a user-submitted community spot:
 * - Deletes or sets status: 'rejected'
 */
export async function rejectCommunitySpot(
  spotId: number | string,
  reason?: string
): Promise<{ success: boolean; error: string | null }> {
  if (isStagingEnv()) {
    try {
      await stageDeleteRecord('spots', spotId, { note: reason || 'Rejected community spot in staging only' });
      return { success: true, error: null };
    } catch (e) {
      return { success: false, error: errMsg(e) };
    }
  }
  const now = new Date().toISOString();

  // 1. Update local storage
  try {
    const raw = localStorage.getItem('rada_community_spots');
    if (raw) {
      const list: SpotItem[] = JSON.parse(raw);
      const updated = list.map(s => {
        if (String(s.id) === String(spotId)) {
          return {
            ...s,
            status: 'rejected',
            rejectionReason: reason || 'Not approved for publication',
          };
        }
        return s;
      });
      localStorage.setItem('rada_community_spots', JSON.stringify(updated));
    }
  } catch (err) {
    console.warn('rejectCommunitySpot local error:', err);
  }

  // 2. Archive in Supabase (stays hidden from everyone but the admin)
  if (isSupabaseConfigured && supabase) {
    const rowId = listingUuid('spot', spotId);
    const { data: row, error: readErr } = await supabase.from('rada_listings').select('data').eq('id', rowId).maybeSingle();
    if (readErr) return { success: false, error: readErr.message };
    if (row?.data) {
      const rejected = {
        ...row.data,
        status: 'rejected',
        rejectionReason: reason || 'Not approved for publication',
      };
      const { error: upErr } = await supabase.from('rada_listings').update({
        status: 'archived',
        data: rejected,
        updated_at: now,
      }).eq('id', rowId);
      if (upErr) return { success: false, error: upErr.message };
    }
  }

  return { success: true, error: null };
}


