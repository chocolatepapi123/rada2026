import type { OutingPlan, VaultTicket } from '../types';
import { isOutingHost } from './outingManagement';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const DEMO_VAULT_OUTING_ID_ALIASES: Record<string, string> = {
  'demo-vault-plan-paint': 'demo-out-1',
  'demo-vault-plan-sundowners': 'demo-out-2',
  'demo-vault-plan-karura': 'demo-out-3',
};

export function outingVaultTicketId(outingId: string): string {
  return `outing-${String(outingId)}`;
}

export function isOutingVaultTicket(
  ticket: Pick<VaultTicket, 'id' | 'outingId'> | null | undefined
): boolean {
  if (!ticket) return false;
  return Boolean(ticket.outingId) || String(ticket.id || '').startsWith('outing-');
}

/**
 * Returns true iff `currentUserId` is the host or a confirmed (`approved` / `joined`) participant
 * on a non-cancelled outing. Pending, awaiting_payment, and declined applicants return false.
 * Strictly compares `userId` (never names/handles).
 */
export function isUserApprovedOutingParticipant(
  outing: OutingPlan | null | undefined,
  currentUserId?: string | null
): boolean {
  if (!outing || !currentUserId) return false;
  if (outing.status === 'cancelled') return false;

  if (isOutingHost(outing, currentUserId)) return true;

  const uid = String(currentUserId);
  return (outing.attendees || []).some(
    (a) =>
      Boolean(a?.userId) &&
      String(a.userId) === uid &&
      (a.status === 'approved' || a.status === 'joined')
  );
}

/**
 * Formats an outing's `date` (`YYYY-MM-DD`) and `time` (`HH:mm`) into a human-friendly,
 * timezone-safe Vault date string compatible with `doesEventMatchDay`.
 * Example: ("2026-12-20", "19:00") -> "Sun 20 Dec 2026 (7:00 PM)"
 */
export function formatOutingVaultDateStr(date?: string, time?: string): string {
  let day = '';
  const rawDate = String(date || '').trim();
  if (rawDate) {
    const iso = rawDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) {
      const y = parseInt(iso[1], 10);
      const m = parseInt(iso[2], 10);
      const d = parseInt(iso[3], 10);
      const dt = new Date(y, m - 1, d, 12, 0, 0);
      if (
        !Number.isNaN(dt.getTime()) &&
        dt.getFullYear() === y &&
        dt.getMonth() === m - 1 &&
        dt.getDate() === d
      ) {
        day = `${DAYS[dt.getDay()]} ${dt.getDate()} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
      } else {
        day = rawDate;
      }
    } else {
      day = rawDate;
    }
  }

  let clock = '';
  const rawTime = String(time || '').trim();
  const tm = rawTime.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (tm) {
    const h = parseInt(tm[1], 10);
    clock = `${h % 12 || 12}:${tm[2]} ${h >= 12 ? 'PM' : 'AM'}`;
  } else if (rawTime) {
    clock = rawTime;
  }

  if (day && clock) return `${day} (${clock})`;
  return day || clock;
}

export function buildOutingVaultTicket(outing: OutingPlan): VaultTicket {
  return {
    id: outingVaultTicketId(outing.id),
    outingId: String(outing.id),
    title: outing.spotTitle || 'Hangout Outing',
    dateStr: formatOutingVaultDateStr(outing.date, outing.time),
    locationStr: outing.spotAddress || outing.spotTitle || 'Nairobi',
    type: 'Vault Synced Outing',
  };
}

/**
 * Removes any legacy `outing-*` / `outingId` entries from persisted personal tickets
 * so `rada_user_data.tickets` never stores stale copies of outing dates or revoked access.
 */
export function stripLegacyOutingTickets(tickets: VaultTicket[]): VaultTicket[] {
  if (!Array.isArray(tickets)) return [];
  return tickets.filter((t) => t && !isOutingVaultTicket(t));
}

/**
 * Derives Vault tickets dynamically from live `outings` as the single source of truth
 * for `currentUserId`, combined with non-outing personal Vault entries without duplicates.
 */
export function mergeOutingsIntoVaultTickets(
  personalTickets: VaultTicket[],
  outings: OutingPlan[],
  currentUserId?: string | null
): VaultTicket[] {
  const seenOutingIds = new Set<string>();
  const derivedOutingTickets: VaultTicket[] = [];
  const derivedRawOutingIds = new Set<string>();

  for (const outing of outings || []) {
    if (!outing?.id) continue;
    const oid = String(outing.id);
    if (seenOutingIds.has(oid)) continue;
    seenOutingIds.add(oid);

    if (!isUserApprovedOutingParticipant(outing, currentUserId)) continue;
    derivedRawOutingIds.add(oid);
    derivedOutingTickets.push(buildOutingVaultTicket(outing));
  }

  const seenTicketIds = new Set<string>(derivedOutingTickets.map((t) => String(t.id)));
  const cleanPersonal: VaultTicket[] = [];

  for (const ticket of personalTickets || []) {
    if (!ticket?.id) continue;
    if (isOutingVaultTicket(ticket)) continue;
    const tid = String(ticket.id);
    const demoAliasOutingId = DEMO_VAULT_OUTING_ID_ALIASES[tid];
    if (demoAliasOutingId && derivedRawOutingIds.has(demoAliasOutingId)) continue;
    if (seenTicketIds.has(tid)) continue;
    seenTicketIds.add(tid);
    cleanPersonal.push(ticket);
  }

  return [...derivedOutingTickets, ...cleanPersonal];
}
