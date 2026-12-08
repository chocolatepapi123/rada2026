import type { OutingAttendee, OutingPlan, SpotItem } from '../types';

export const GENERIC_OUTING_TAGS = ['All Plans', 'Group Hangouts', 'Singles Only', 'Open Plan'] as const;

export interface UpdateOutingDraft {
  date?: string;
  time?: string;
  description?: string;
  maxAttendees?: number;
  spotId?: string | number | null;
  tags?: string[];
}

export interface UpdateOutingRpcParams {
  p_outing: string;
  p_date?: string;
  p_time?: string;
  p_description?: string;
  p_max_attendees?: number;
  p_spot_id?: string | number | null;
  p_tags?: string[];
}

export interface OutingManagementRpcClient {
  rpc: (
    fn: string,
    params: Record<string, any>
  ) => Promise<{ data: any; error: { message?: string } | null }>;
}

/**
 * Ownership check: strictly compares `outing.hostId === currentUserId`.
 * Never relies on usernames or handles.
 */
export function isOutingHost(
  outing: Pick<OutingPlan, 'hostId'> | null | undefined,
  currentUserId?: string | null
): boolean {
  if (!currentUserId || !outing || !outing.hostId) return false;
  return String(outing.hostId) === String(currentUserId);
}

export function normalizeOutingTags(tags?: string[] | null): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    if ((GENERIC_OUTING_TAGS as readonly string[]).includes(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Builds `update_outing` RPC parameters containing ONLY fields that changed.
 * Unchanged fields are omitted so backend NULL/default-omitted behavior preserves them.
 * Returns `null` if no editable fields actually changed.
 */
export function buildUpdateOutingPayload(
  original: OutingPlan,
  draft: UpdateOutingDraft
): UpdateOutingRpcParams | null {
  const params: UpdateOutingRpcParams = {
    p_outing: String(original.id),
  };

  let changed = false;

  if (draft.date !== undefined && draft.date !== original.date) {
    params.p_date = draft.date;
    changed = true;
  }

  if (draft.time !== undefined && draft.time !== original.time) {
    params.p_time = draft.time;
    changed = true;
  }

  if (draft.description !== undefined) {
    const nextDesc = draft.description.trim();
    const prevDesc = (original.description || '').trim();
    if (nextDesc !== prevDesc) {
      params.p_description = nextDesc;
      changed = true;
    }
  }

  if (
    draft.maxAttendees !== undefined &&
    Number(draft.maxAttendees) !== Number(original.maxAttendees)
  ) {
    params.p_max_attendees = Number(draft.maxAttendees);
    changed = true;
  }

  if (draft.spotId !== undefined) {
    const prevSpot = original.spotId != null ? String(original.spotId) : '';
    const nextSpot = draft.spotId != null ? String(draft.spotId) : '';
    if (nextSpot !== prevSpot) {
      params.p_spot_id = draft.spotId;
      changed = true;
    }
  }

  if (draft.tags !== undefined) {
    const prevTags = normalizeOutingTags(original.tags);
    const nextTags = normalizeOutingTags(draft.tags);
    const same =
      prevTags.length === nextTags.length &&
      prevTags.every((t, i) => t === nextTags[i]);
    if (!same) {
      params.p_tags = nextTags;
      changed = true;
    }
  }

  return changed ? params : null;
}

export function countConfirmedAttendees(attendees?: OutingAttendee[]): number {
  const confirmed = (attendees || []).filter(
    (a) => a.status === 'joined' || a.status === 'approved'
  ).length;
  return confirmed + 1; // +1 for host
}

/**
 * Transitions an approved/joined attendee back to `pending` after `revoke_outing_attendee` succeeds,
 * and recalculates `currentAttendeesCount`.
 */
export function applyRevokedAttendeeToOuting(
  outing: OutingPlan,
  attendeeUserId: string
): OutingPlan {
  const targetUid = String(attendeeUserId);
  const updatedAttendees: OutingAttendee[] = (outing.attendees || []).map((att) =>
    String(att.userId) === targetUid
      ? { ...att, status: 'pending' as const, payBy: null }
      : att
  );
  return {
    ...outing,
    attendees: updatedAttendees,
    currentAttendeesCount: countConfirmedAttendees(updatedAttendees),
  };
}

/**
 * Merges the row/object returned by `update_outing` back into the client OutingPlan,
 * preserving attendees/host metadata while applying all returned fields.
 */
export function mapUpdatedOutingResponse(
  rpcData: any,
  existing: OutingPlan,
  fallbackSpot?: SpotItem | null,
  draft?: UpdateOutingDraft
): OutingPlan {
  const raw = Array.isArray(rpcData)
    ? rpcData[0]
    : rpcData && typeof rpcData === 'object' && rpcData.outing
      ? rpcData.outing
      : rpcData;

  const row = raw && typeof raw === 'object' ? raw : {};
  const d = row.data && typeof row.data === 'object' ? row.data : {};

  const nextSpotId =
    row.spot_id !== undefined
      ? row.spot_id
      : d.spotId !== undefined
        ? d.spotId
        : draft?.spotId !== undefined
          ? draft.spotId
          : existing.spotId;

  const spotMatchesFallback =
    fallbackSpot &&
    nextSpotId != null &&
    String(fallbackSpot.id) === String(nextSpotId);

  const spotChanged = String(nextSpotId ?? '') !== String(existing.spotId ?? '');

  const spotTitle =
    row.spot_title ||
    d.spotTitle ||
    (spotChanged && spotMatchesFallback ? fallbackSpot!.title : undefined) ||
    existing.spotTitle;

  const spotAddress =
    row.spot_address ??
    d.spotAddress ??
    (spotChanged && spotMatchesFallback
      ? fallbackSpot!.address || fallbackSpot!.neighborhood || ''
      : undefined) ??
    existing.spotAddress;

  const spotImage =
    row.spot_image ||
    d.spotImage ||
    (spotChanged && spotMatchesFallback
      ? fallbackSpot!.img || fallbackSpot!.images?.[0] || ''
      : undefined) ||
    existing.spotImage;

  const spotCategory =
    row.spot_category ||
    d.spotCategory ||
    (spotChanged && spotMatchesFallback ? fallbackSpot!.category : undefined) ||
    existing.spotCategory;

  const rawTags =
    row.tags !== undefined
      ? row.tags
      : d.tags !== undefined
        ? d.tags
        : draft?.tags !== undefined
          ? draft.tags
          : existing.tags;

  const attendees = existing.attendees || [];

  return {
    ...existing,
    date: row.date ?? d.date ?? draft?.date ?? existing.date,
    time: row.time ?? d.time ?? draft?.time ?? existing.time,
    description:
      row.description ?? d.description ?? draft?.description ?? existing.description,
    maxAttendees: Number(
      row.max_attendees ?? d.maxAttendees ?? draft?.maxAttendees ?? existing.maxAttendees
    ),
    spotId: nextSpotId ?? undefined,
    spotTitle,
    spotAddress,
    spotImage,
    spotCategory,
    tags: normalizeOutingTags(rawTags),
    status: row.status ?? d.status ?? existing.status,
    attendees,
    currentAttendeesCount: countConfirmedAttendees(attendees),
  };
}

export async function executeRevokeOutingAttendee(
  client: OutingManagementRpcClient | null | undefined,
  outingId: string,
  attendeeUserId: string
): Promise<any> {
  if (!client) {
    throw new Error('Could not connect to server. Please try again.');
  }
  if (!outingId || !attendeeUserId) {
    throw new Error('Missing outing or attendee user ID.');
  }
  const { data, error } = await client.rpc('revoke_outing_attendee', {
    p_outing: outingId,
    p_user: attendeeUserId,
  });
  if (error) {
    throw new Error(error.message || 'Could not revoke attendee approval.');
  }
  return data;
}

export async function executeUpdateOuting(
  client: OutingManagementRpcClient | null | undefined,
  params: UpdateOutingRpcParams
): Promise<any> {
  if (!client) {
    throw new Error('Could not connect to server. Please try again.');
  }
  const { data, error } = await client.rpc('update_outing', params);
  if (error) {
    throw new Error(error.message || 'Could not update this outing.');
  }
  return data;
}

export async function executeDeleteOuting(
  client: OutingManagementRpcClient | null | undefined,
  outingId: string
): Promise<any> {
  if (!client) {
    throw new Error('Could not connect to server. Please try again.');
  }
  if (!outingId) {
    throw new Error('Missing outing ID.');
  }
  const { data, error } = await client.rpc('delete_outing', {
    p_outing: outingId,
  });
  if (error) {
    throw new Error(error.message || 'Could not delete this outing.');
  }
  return data;
}
