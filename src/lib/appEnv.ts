/**
 * Central explicit environment separation helper for RADAA.
 *
 * Rules:
 * - Staging activates ONLY when VITE_APP_ENV is explicitly set to "staging".
 * - Production activates when VITE_APP_ENV is explicitly set to "production".
 * - Missing or unrecognized values return "unknown" and fail safely:
 *   staging functionality is DISABLED unless explicitly set to "staging".
 * - NEVER infer staging from window.location, hostname, query params, or localStorage.
 */

export type AppEnv = 'staging' | 'production' | 'unknown';

export type StagingContentType = 'spots' | 'events' | 'ynmCollections' | 'asks' | 'outings';

export const STAGING_CONTENT_TYPES: readonly StagingContentType[] = [
  'spots',
  'events',
  'ynmCollections',
  'asks',
  'outings',
] as const;

let testEnvOverride: AppEnv | null = null;

function readRawViteAppEnv(): string | undefined {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    const fromMeta = meta?.env?.VITE_APP_ENV;
    if (typeof fromMeta === 'string' && fromMeta.trim().length > 0) {
      return fromMeta;
    }
  } catch {
    // Node/non-Vite environments may not expose import.meta.env
  }
  try {
    const proc = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
    const fromProc = proc?.env?.VITE_APP_ENV;
    if (typeof fromProc === 'string' && fromProc.trim().length > 0) {
      return fromProc;
    }
  } catch {
    // Browser environments without process
  }
  return undefined;
}

/**
 * Pure parser for explicit environment strings.
 * Only exact "staging" or "production" (case-insensitive, trimmed) are recognized.
 */
export function parseAppEnv(raw: unknown): AppEnv {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'staging') return 'staging';
  if (normalized === 'production') return 'production';
  return 'unknown';
}

/** Returns the active explicit environment. Missing/unrecognized values return "unknown". */
export function getAppEnv(rawOverride?: unknown): AppEnv {
  if (rawOverride !== undefined) return parseAppEnv(rawOverride);
  if (testEnvOverride !== null) return testEnvOverride;
  return parseAppEnv(readRawViteAppEnv());
}

/** True ONLY when VITE_APP_ENV is explicitly "staging". */
export function isStagingEnv(): boolean {
  return getAppEnv() === 'staging';
}

/** True ONLY when VITE_APP_ENV is explicitly "production". */
export function isProductionEnv(): boolean {
  return getAppEnv() === 'production';
}

/**
 * Test-only hook for unit tests running inside Node/tsx where import.meta.env
 * cannot be mutated per test case. Never reads URLs or localStorage.
 */
export function _setAppEnvForTest(env: AppEnv | null): void {
  testEnvOverride = env;
}

/** Explicit error thrown whenever a staging session attempts to touch production writes or storage. */
export class StagingSafetyError extends Error {
  readonly code = 'STAGING_PROD_WRITE_BLOCKED';
  constructor(operation: string) {
    super(
      `Blocked "${operation}" in staging mode: staging cannot write to production Supabase tables, RPCs, or storage.`
    );
    this.name = 'StagingSafetyError';
  }
}

/** Guards any production write path that has no staging counterpart. */
export function assertNotStagingProductionWrite(operation: string): void {
  if (isStagingEnv()) {
    throw new StagingSafetyError(operation);
  }
}

const STAGING_PREFIX = 'stg-';

function shortRandomToken(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID().slice(0, 12);
    }
  } catch {
    // Fallback below
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const TYPE_PREFIX: Record<StagingContentType, string> = {
  spots: 'spot',
  events: 'event',
  ynmCollections: 'ynm',
  asks: 'ask',
  outings: 'outing',
};

/** Generates a stable, collision-free staging ID (e.g. stg-spot-<uuid12>). */
export function makeStagingId(type: StagingContentType, seed?: string): string {
  const prefix = TYPE_PREFIX[type] || 'item';
  if (seed && seed.trim().length > 0) {
    const cleanSeed = seed
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (cleanSeed) return `${STAGING_PREFIX}${prefix}-${cleanSeed}-${shortRandomToken()}`;
  }
  return `${STAGING_PREFIX}${prefix}-${shortRandomToken()}`;
}

export function isStagingId(id: string | number | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(STAGING_PREFIX);
}
