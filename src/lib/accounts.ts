/**
 * Multiple signed-in accounts on one device. Each account's Supabase session is kept in this browser
 * only (same place Supabase already keeps the active session), so the person can switch without
 * typing a password again. "Remove" forgets that account on this device.
 */
import { isSupabaseConfigured, supabase } from './supabase';
import { isLegacyWayneName } from '../utils/userUtils';

const KEY = 'rada_accounts_v1';
export const DEFAULT_SWITCH_TIMEOUT_MS = 8000;

export interface SavedAccount {
  id: string;
  email: string;
  name?: string;
  username?: string;
  avatar?: string;
  access_token: string;
  refresh_token: string;
  savedAt: number;
}

export type SwitchErrorKind = 'not_found' | 'invalid_session' | 'network_error';

export interface SwitchDeps {
  supabaseClient?: {
    auth?: {
      setSession: (p: { access_token: string; refresh_token: string }) => Promise<any>;
    };
    from?: (table: string) => any;
  };
  isConfigured?: boolean;
  isOnline?: () => boolean;
  timeoutMs?: number;
  syncProfile?: (uid: string) => Promise<any>;
}

export interface ActivateNextResult {
  status: 'switched' | 'guest';
  accountId?: string;
  reason?: 'no_accounts' | 'all_invalid' | 'network_error';
  expiredCount: number;
}

function read(): SavedAccount[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((a) => a && a.id && a.refresh_token) : [];
  } catch {
    return [];
  }
}

function write(list: SavedAccount[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage blocked */
  }
}

/**
 * Normalizes a public Radaa username without falling back to private display names or emails.
 */
export function normalizePublicUsername(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^@+/, '').trim();
  if (!cleaned || isLegacyWayneName(cleaned)) return undefined;
  return cleaned;
}

export const listAccounts = (): SavedAccount[] => read();

/** Call whenever Supabase reports a signed-in session (sign in, token refresh). Keeps tokens current. */
export function rememberSession(
  session: any,
  extra?: { name?: string; username?: string; avatar?: string }
) {
  const u = session?.user;
  if (!u?.id || !session?.refresh_token) return;
  const list = read();
  const prev = list.find((a) => a.id === u.id);
  const nextUsername = normalizePublicUsername(extra?.username) ?? normalizePublicUsername(prev?.username);
  const next: SavedAccount = {
    id: u.id,
    email: u.email || prev?.email || '',
    name: extra?.name || prev?.name,
    ...(nextUsername ? { username: nextUsername } : {}),
    avatar: extra?.avatar || prev?.avatar,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    savedAt: Date.now(),
  };
  write([next, ...list.filter((a) => a.id !== u.id)]);
}

/** Update the public username, display name, or photo shown in the switcher for an account already saved. */
export function updateAccountLook(
  id: string,
  look: { name?: string; username?: string; avatar?: string }
) {
  if (!id) return;
  const list = read();
  const a = list.find((x) => x.id === id);
  if (!a) return;
  let changed = false;
  if (look.name !== undefined && look.name && look.name !== a.name) {
    a.name = look.name;
    changed = true;
  }
  if (look.username !== undefined) {
    const clean = normalizePublicUsername(look.username);
    if (clean && clean !== a.username) {
      a.username = clean;
      changed = true;
    }
  }
  if (look.avatar !== undefined && look.avatar !== a.avatar) {
    a.avatar = look.avatar;
    changed = true;
  }
  if (changed) write(list);
}

export function forgetAccount(id: string) {
  write(read().filter((a) => a.id !== id));
}

// ---- Shared transition lock across logout and manual account switching ----
let transitionInFlight = false;
let safetyUnlockTimer: ReturnType<typeof setTimeout> | null = null;
const transitionListeners = new Set<(active: boolean) => void>();

export function isAccountTransitionInFlight(): boolean {
  return transitionInFlight;
}

export function subscribeAccountTransition(listener: (active: boolean) => void): () => void {
  transitionListeners.add(listener);
  return () => {
    transitionListeners.delete(listener);
  };
}

function setTransitionActive(active: boolean) {
  if (safetyUnlockTimer) {
    clearTimeout(safetyUnlockTimer);
    safetyUnlockTimer = null;
  }
  if (transitionInFlight === active) return;
  transitionInFlight = active;
  transitionListeners.forEach((fn) => {
    try {
      fn(active);
    } catch {
      /* ignore listener error */
    }
  });
}

export function resetAccountTransitionForTests() {
  setTransitionActive(false);
}

export interface TransitionTaskResult {
  keepCovered?: boolean;
}

/**
 * Serializes logout and account-switch operations so two transitions can never run simultaneously.
 */
export async function runAccountTransition<T extends TransitionTaskResult | void>(
  task: () => Promise<T>
): Promise<{ started: boolean; result?: T }> {
  if (transitionInFlight) {
    return { started: false };
  }
  setTransitionActive(true);
  let keepCovered = false;
  try {
    const res = await task();
    if (res && typeof res === 'object' && (res as TransitionTaskResult).keepCovered) {
      keepCovered = true;
    }
    return { started: true, result: res };
  } finally {
    if (keepCovered) {
      // Safety fallback in case a caller triggers reload() in an environment that blocks navigation.
      safetyUnlockTimer = setTimeout(() => setTransitionActive(false), 6000);
      (safetyUnlockTimer as any)?.unref?.();
    } else {
      setTransitionActive(false);
    }
  }
}

const TRANSIENT_ERROR_RE =
  /failed to fetch|networkerror|network request failed|load failed|fetch failed|timed?\s*out|econn|enotfound|eai_again|offline|temporar|rate limit|too many requests|service unavailable|gateway|bad gateway|abort/i;

const INVALID_SESSION_CODE_SET = new Set([
  'invalid_refresh_token',
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'invalid_grant',
  'bad_jwt',
  'user_not_found',
  'user_banned',
  'invalid_credentials',
]);

const INVALID_SESSION_MSG_RE =
  /invalid refresh token|refresh token not found|already used|invalid grant|session.*not found|session.*expired|jwt expired|invalid jwt|malformed.*jwt|unable to parse|user not found|user from sub claim.*does not exist|token has expired|invalid claim/i;

/**
 * Distinguishes confirmed invalid/expired sessions from offline, timeout, or transient network errors.
 * Never classifies timeouts or network failures as invalid_session.
 */
export function classifySwitchSessionError(error: any, hasSession: boolean): SwitchErrorKind {
  if (!error) {
    return hasSession ? 'network_error' : 'invalid_session';
  }
  const name = String(error?.name || '');
  const code = String(error?.code || '').toLowerCase().trim();
  const msg = String(error?.message || error?.error_description || '').trim();
  const status = typeof error?.status === 'number' ? error.status : Number(error?.status || 0);

  if (
    name === 'AuthRetryableFetchError' ||
    name === 'AbortError' ||
    name === 'TypeError' ||
    error?.isRetryable === true ||
    status === 0 ||
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    TRANSIENT_ERROR_RE.test(msg)
  ) {
    if (!INVALID_SESSION_CODE_SET.has(code) && !INVALID_SESSION_MSG_RE.test(msg)) {
      return 'network_error';
    }
  }

  if (INVALID_SESSION_CODE_SET.has(code) || INVALID_SESSION_MSG_RE.test(msg)) {
    return 'invalid_session';
  }

  if (status >= 400 && status < 500) {
    return 'invalid_session';
  }

  return 'network_error';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error('Account switch request timed out');
      err.name = 'TimeoutError';
      reject(err);
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * Fetches `profiles.username` and `avatar_url` for a saved account and persists it into `rada_accounts_v1`.
 */
export async function syncSavedAccountFromProfile(
  uid: string,
  deps?: { supabaseClient?: any; isConfigured?: boolean }
): Promise<SavedAccount | null> {
  if (!uid) return null;
  const configured = deps?.isConfigured ?? isSupabaseConfigured;
  const client = deps?.supabaseClient ?? supabase;
  if (!configured || !client?.from) return null;

  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, username, avatar_url')
      .eq('id', uid)
      .maybeSingle();
    if (error || !data) return null;
    const username = normalizePublicUsername(data.username);
    const avatar = typeof data.avatar_url === 'string' && data.avatar_url.trim() ? data.avatar_url.trim() : undefined;
    if (username || avatar) {
      updateAccountLook(uid, {
        ...(username ? { username } : {}),
        ...(avatar ? { avatar } : {}),
      });
    }
    return read().find((a) => a.id === uid) || null;
  } catch {
    return null;
  }
}

/**
 * Hydrates missing public usernames for older saved accounts from `profiles.username`.
 */
export async function hydrateSavedAccountUsernames(
  deps?: { supabaseClient?: any; isConfigured?: boolean }
): Promise<SavedAccount[]> {
  const list = read();
  const missingIds = list.filter((a) => !normalizePublicUsername(a.username)).map((a) => a.id);
  const configured = deps?.isConfigured ?? isSupabaseConfigured;
  const client = deps?.supabaseClient ?? supabase;
  if (!missingIds.length || !configured || !client?.from) return list;

  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, username, avatar_url')
      .in('id', missingIds);
    if (error || !Array.isArray(data)) return list;
    for (const row of data) {
      if (!row?.id) continue;
      const username = normalizePublicUsername(row.username);
      const avatar = typeof row.avatar_url === 'string' && row.avatar_url.trim() ? row.avatar_url.trim() : undefined;
      if (username || avatar) {
        updateAccountLook(String(row.id), {
          ...(username ? { username } : {}),
          ...(avatar ? { avatar } : {}),
        });
      }
    }
  } catch {
    // Offline or temporary read issue: leave existing saved accounts untouched.
  }
  return read();
}

/**
 * Switch the active session to a saved account. Returns an error message, or null on success.
 * Deletes the saved account ONLY when Supabase confirms the session is invalid/expired.
 * Preserves the saved account on offline states, timeouts, and transient network errors.
 */
export async function switchToAccount(id: string, deps?: SwitchDeps): Promise<string | null> {
  const a = read().find((x) => x.id === id);
  if (!a) return 'That account is no longer saved on this device.';

  const checkOnline = deps?.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  if (!checkOnline()) {
    return 'You appear to be offline. Try switching accounts once connected.';
  }

  const configured = deps?.isConfigured ?? isSupabaseConfigured;
  const client = deps?.supabaseClient ?? supabase;
  if (!configured || !client?.auth?.setSession) {
    return 'Unable to connect to authentication service right now.';
  }

  const timeoutMs = deps?.timeoutMs ?? DEFAULT_SWITCH_TIMEOUT_MS;
  try {
    const res = await withTimeout(
      client.auth.setSession({
        access_token: a.access_token,
        refresh_token: a.refresh_token,
      }),
      timeoutMs
    );
    const data = res?.data;
    const error = res?.error;
    if (error || !data?.session) {
      const kind = classifySwitchSessionError(error, Boolean(data?.session));
      if (kind === 'invalid_session') {
        forgetAccount(id);
        return 'That login expired. Please add the account again.';
      }
      return 'Could not reach the server to switch accounts. Try again shortly.';
    }

    rememberSession(data.session);
    try {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('rada:clear-sw-cache'));
    } catch {}
    const syncFn = deps?.syncProfile ?? ((uid: string) => syncSavedAccountFromProfile(uid, { supabaseClient: client, isConfigured: configured }));
    await Promise.race([
      syncFn(id).catch(() => null),
      new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        (t as any)?.unref?.();
      }),
    ]);
    return null;
  } catch (err) {
    const kind = classifySwitchSessionError(err, false);
    if (kind === 'invalid_session') {
      forgetAccount(id);
      return 'That login expired. Please add the account again.';
    }
    return 'Connection timed out while switching accounts. Your saved accounts were kept.';
  }
}

/**
 * Automatically attempts to activate the next saved account using switchToAccount().
 * - Confirmed invalid accounts are removed and the next saved account is tried.
 * - Offline / timeout / temporary network errors preserve remaining saved accounts and fall back to Guest mode.
 */
export async function activateNextSavedAccount(options?: {
  excludeId?: string | null;
  switchFn?: (id: string) => Promise<string | null>;
}): Promise<ActivateNextResult> {
  const switchFn = options?.switchFn ?? ((id: string) => switchToAccount(id));
  const excludeId = options?.excludeId || null;
  const candidates = read().filter((a) => a.id !== excludeId);
  if (candidates.length === 0) {
    return { status: 'guest', reason: 'no_accounts', expiredCount: 0 };
  }

  let expiredCount = 0;
  for (const candidate of candidates) {
    const err = await switchFn(candidate.id);
    if (!err) {
      return { status: 'switched', accountId: candidate.id, expiredCount };
    }
    const stillSaved = read().some((a) => a.id === candidate.id);
    if (!stillSaved) {
      expiredCount += 1;
      continue;
    }
    // Preserved by switchToAccount => network/offline/timeout error; safely fall back to Guest mode.
    return { status: 'guest', reason: 'network_error', expiredCount };
  }

  return {
    status: 'guest',
    reason: expiredCount > 0 ? 'all_invalid' : 'no_accounts',
    expiredCount,
  };
}
