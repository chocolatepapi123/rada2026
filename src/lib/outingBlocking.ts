import type { OutingAttendee, OutingPlan } from '../types.ts';

export function countConfirmedAttendees(attendees?: OutingAttendee[]): number {
  return (attendees || []).filter((a) => a.status === 'joined' || a.status === 'approved').length + 1;
}

export function formatOutingActionError(rawError: unknown, fallback: string): string {
  const raw =
    typeof rawError === 'string'
      ? rawError
      : rawError && typeof rawError === 'object' && 'message' in rawError
        ? String((rawError as { message?: unknown }).message ?? '')
        : '';
  const trimmed = raw.trim();
  return trimmed || fallback;
}

export function cloneOutingSnapshot(outing: OutingPlan): OutingPlan {
  return {
    ...outing,
    attendees: (outing.attendees || []).map((a) => ({ ...a })),
  };
}

export function applyOptimisticJoinRequest(
  outings: OutingPlan[],
  outingId: string,
  attendee: OutingAttendee
): { updated: OutingPlan[]; previousOuting: OutingPlan | null } {
  let previousOuting: OutingPlan | null = null;
  const updated = outings.map((o) => {
    if (o.id !== outingId) return o;
    previousOuting = cloneOutingSnapshot(o);
    const existing = o.attendees || [];
    const filtered = existing.filter((a) => a.userId !== attendee.userId && a.id !== attendee.id);
    const updatedAtts = [...filtered, attendee];
    return {
      ...o,
      attendees: updatedAtts,
      currentAttendeesCount: countConfirmedAttendees(updatedAtts),
    };
  });
  return { updated, previousOuting };
}

export function rollbackOutingSnapshot(
  outings: OutingPlan[],
  outingId: string,
  previousOuting: OutingPlan | null,
  fallbackAttendeeId?: string
): OutingPlan[] {
  return outings.map((o) => {
    if (o.id !== outingId) return o;
    if (previousOuting) {
      return {
        ...o,
        attendees: (previousOuting.attendees || []).map((a) => ({ ...a })),
        currentAttendeesCount:
          typeof previousOuting.currentAttendeesCount === 'number'
            ? previousOuting.currentAttendeesCount
            : countConfirmedAttendees(previousOuting.attendees),
      };
    }
    if (fallbackAttendeeId) {
      const remaining = (o.attendees || []).filter((a) => a.id !== fallbackAttendeeId);
      return {
        ...o,
        attendees: remaining,
        currentAttendeesCount: countConfirmedAttendees(remaining),
      };
    }
    return o;
  });
}

export function applyOptimisticAttendeeStatus(
  outings: OutingPlan[],
  outingId: string,
  attendeeId: string,
  status: 'approved' | 'declined'
): {
  updated: OutingPlan[];
  previousOuting: OutingPlan | null;
  previousAttendee: OutingAttendee | null;
} {
  let previousOuting: OutingPlan | null = null;
  let previousAttendee: OutingAttendee | null = null;
  const updated = outings.map((o) => {
    if (o.id !== outingId) return o;
    previousOuting = cloneOutingSnapshot(o);
    const updatedAttendees = (o.attendees || []).map((a) => {
      if (a.id === attendeeId) {
        previousAttendee = { ...a };
        return { ...a, status };
      }
      return a;
    });
    return {
      ...o,
      attendees: updatedAttendees,
      currentAttendeesCount: countConfirmedAttendees(updatedAttendees),
    };
  });
  return { updated, previousOuting, previousAttendee };
}

export function rollbackAttendeeStatusUpdate(
  outings: OutingPlan[],
  outingId: string,
  attendeeId: string,
  previousAttendee: OutingAttendee | null,
  previousOuting?: OutingPlan | null
): OutingPlan[] {
  return outings.map((o) => {
    if (o.id !== outingId) return o;
    if (previousOuting) {
      return {
        ...o,
        attendees: (previousOuting.attendees || []).map((a) => ({ ...a })),
        currentAttendeesCount:
          typeof previousOuting.currentAttendeesCount === 'number'
            ? previousOuting.currentAttendeesCount
            : countConfirmedAttendees(previousOuting.attendees),
      };
    }
    if (previousAttendee) {
      const restoredAttendees = (o.attendees || []).map((a) =>
        a.id === attendeeId ? { ...previousAttendee } : a
      );
      return {
        ...o,
        attendees: restoredAttendees,
        currentAttendeesCount: countConfirmedAttendees(restoredAttendees),
      };
    }
    return o;
  });
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function writeOptimisticOutingsCache(
  storage: StorageLike | null | undefined,
  key: string,
  transform: (list: OutingPlan[]) => OutingPlan[]
): string | null {
  if (!storage) return null;
  try {
    const previousRaw = storage.getItem(key);
    if (previousRaw) {
      const parsed = JSON.parse(previousRaw);
      if (Array.isArray(parsed)) {
        const nextList = transform(parsed as OutingPlan[]);
        storage.setItem(key, JSON.stringify(nextList));
      }
    }
    return previousRaw;
  } catch {
    return null;
  }
}

export function restoreOutingsCache(
  storage: StorageLike | null | undefined,
  key: string,
  previousRaw: string | null
): void {
  if (!storage) return;
  try {
    if (previousRaw === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, previousRaw);
    }
  } catch {
    /* ignore storage errors */
  }
}
