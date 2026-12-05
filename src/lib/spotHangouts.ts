import { supabase, isSupabaseConfigured } from './supabase.ts';

export interface SpotHangoutSpotRef {
  id: string;
  name: string;
  address: string;
  category: string;
  image: string;
}

export interface SpotHangoutHost {
  id: string;
  handle: string;
  name: string;
  avatar: string;
  verified: boolean;
}

export interface SpotHangoutViewer {
  is_host: boolean;
  status: string | null;
}

export interface SpotHangoutCard {
  id: string;
  spot_id: string;
  spot: SpotHangoutSpotRef;
  host: SpotHangoutHost;
  description: string;
  date: string;
  time: string;
  starts_at: string;
  max_attendees: number;
  participant_count: number;
  spots_left: number;
  is_full: boolean;
  access_type: string;
  tags: string[];
  created_at: string;
  viewer: SpotHangoutViewer;
}

export interface SpotHangoutsCursor {
  created_at: string;
  id: string;
}

export interface SpotHangoutsPage {
  spot_id: string;
  total: number;
  items: SpotHangoutCard[];
  has_more: boolean;
  next_cursor: SpotHangoutsCursor | null;
}

export interface SpotHangoutParticipant {
  user_id: string;
  handle: string;
  avatar: string;
  is_host: boolean;
  joined_at: string;
}

export interface SpotHangoutPendingRequest {
  attendee_id: string;
  user_id: string;
  handle: string;
  avatar: string;
  status: string;
  requested_at: string;
}

export interface SpotHangoutDetail {
  hangout: SpotHangoutCard;
  spot_images: string[];
  participants: SpotHangoutParticipant[];
  pending_requests: SpotHangoutPendingRequest[] | null;
}

export type JoinSpotHangoutResponse =
  | { result: 'requested'; my_status: string }
  | { result: 'already'; my_status: string }
  | { result: 'full'; can_waitlist: boolean };

const SPOT_UUID_RE = /^(?:unclaimed-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRadaaSpotId(spotId: string | number | null | undefined): boolean {
  return SPOT_UUID_RE.test(String(spotId || '').trim());
}

export function extractSpotUuid(spotId: string | number): string {
  return String(spotId || '').trim().replace(/^unclaimed-/i, '');
}

export function formatHangoutRpcError(err: any): string {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').trim();
  if (code === '28000') return 'Please sign in to continue.';
  if (code === '42501') return msg || 'You do not have permission for that action.';
  if (code === 'P0002') return msg || 'This hangout is no longer available.';
  if (code === '54000') return msg || 'Limit reached. Please try again later.';
  if (code === '22023') return msg || 'Please check your inputs and try again.';
  return msg || 'Something went wrong. Please try again.';
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Online features are unavailable right now.');
  }
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    throw new Error(formatHangoutRpcError(error));
  }
  return data as T;
}

export async function fetchSpotHangouts(params: {
  p_spot: string;
  p_limit?: number;
  p_cursor_ts?: string | null;
  p_cursor_id?: string | null;
  p_include_past?: boolean;
}): Promise<SpotHangoutsPage> {
  const data = await rpc<any>('get_spot_hangouts', {
    p_spot: params.p_spot,
    p_limit: Math.min(30, Math.max(1, params.p_limit ?? 10)),
    p_cursor_ts: params.p_cursor_ts ?? null,
    p_cursor_id: params.p_cursor_id ?? null,
    p_include_past: Boolean(params.p_include_past),
  });
  return {
    spot_id: String(data?.spot_id || ''),
    total: Number(data?.total ?? 0),
    items: Array.isArray(data?.items) ? data.items : [],
    has_more: Boolean(data?.has_more),
    next_cursor: data?.next_cursor ?? null,
  };
}

export function fetchSpotHangoutDetail(pOuting: string): Promise<SpotHangoutDetail> {
  return rpc<SpotHangoutDetail>('get_spot_hangout', { p_outing: pOuting });
}

export function createSpotHangout(params: {
  p_spot: string;
  p_date: string;
  p_time: string;
  p_description: string;
  p_max_attendees?: number;
  p_access_type?: 'open';
  p_tags?: string[] | null;
}): Promise<SpotHangoutCard> {
  return rpc<SpotHangoutCard>('create_spot_hangout', {
    p_spot: params.p_spot,
    p_date: params.p_date,
    p_time: params.p_time,
    p_description: params.p_description,
    p_max_attendees: params.p_max_attendees ?? 6,
    p_access_type: params.p_access_type ?? 'open',
    p_tags: params.p_tags && params.p_tags.length > 0 ? params.p_tags : null,
  });
}

export function updateSpotHangout(params: {
  p_outing: string;
  p_date: string;
  p_time: string;
  p_description: string;
  p_max_attendees: number;
  p_tags?: string[] | null;
}): Promise<SpotHangoutCard> {
  return rpc<SpotHangoutCard>('update_spot_hangout', {
    p_outing: params.p_outing,
    p_date: params.p_date,
    p_time: params.p_time,
    p_description: params.p_description,
    p_max_attendees: params.p_max_attendees,
    p_tags: params.p_tags && params.p_tags.length > 0 ? params.p_tags : null,
  });
}

export function deleteSpotHangout(pOuting: string): Promise<void> {
  return rpc<void>('delete_spot_hangout', { p_outing: pOuting });
}

export function joinSpotHangout(pOuting: string): Promise<JoinSpotHangoutResponse> {
  return rpc<JoinSpotHangoutResponse>('join_spot_hangout', { p_outing: pOuting });
}

export function leaveSpotHangout(pOuting: string): Promise<boolean> {
  return rpc<boolean>('leave_spot_hangout', { p_outing: pOuting });
}
