import type React from 'react';
import { BRAND_LOGO_TRANSPARENT, BRAND_NAME, BRAND_ORANGE } from './brand.ts';

export type StartupStage =
  | 'entry_execution'
  | 'app_import'
  | 'react_mount'
  | 'app_render';

export const STARTUP_STAGE_LABELS: Record<StartupStage, string> = {
  entry_execution: 'Entry Execution',
  app_import: 'App Module Import',
  react_mount: 'React Mount',
  app_render: 'App Render',
};

export interface StartupWarning {
  name: string;
  message: string;
}

export interface StartupDiagnostics {
  startedAt: string;
  currentStage: StartupStage;
  completedStages: StartupStage[];
  failedStage: StartupStage | null;
  errorMessage: string | null;
  attempts: number;
  nonFatalWarnings: StartupWarning[];
}

export interface AppModuleShape {
  default: React.ComponentType<any>;
}

const MAX_ERROR_LEN = 180;
const DEFAULT_IMPORT_TIMEOUT_MS = 15000;

export function sanitizeStartupError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : String(err ?? '');

  // Strip stack traces, tokens, URL query strings/hashes, and local filesystem paths.
  let clean = raw
    .split('\n')[0]
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/(apikey|token|access_token|refresh_token|key|secret)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s?#]+\?[^\s#]+/g, (m) => m.split('?')[0])
    .replace(/#[^\s]+/g, '')
    .replace(/(?:file:\/\/)?(?:\/[A-Za-z0-9._-]+){3,}/g, '[path]')
    .trim();

  if (!clean) {
    return 'RADAA could not finish starting up. Please try again.';
  }

  const lower = clean.toLowerCase();
  if (lower.includes('timed out')) {
    return 'Loading the application timed out. Check your connection and try again.';
  }
  if (
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('loading chunk')
  ) {
    return 'A required application file failed to load. Tap Retry to reload.';
  }

  if (clean.length > MAX_ERROR_LEN) {
    clean = `${clean.slice(0, MAX_ERROR_LEN - 1)}…`;
  }
  return clean;
}

export function createStartupDiagnostics(): StartupDiagnostics {
  return {
    startedAt: new Date().toISOString(),
    currentStage: 'entry_execution',
    completedStages: [],
    failedStage: null,
    errorMessage: null,
    attempts: 0,
    nonFatalWarnings: [],
  };
}

let sharedDiagnostics: StartupDiagnostics = createStartupDiagnostics();

function publishDiagnostics(diag: StartupDiagnostics): void {
  try {
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__RADAA_BOOT__ = {
        ...diag,
        completedStages: [...diag.completedStages],
        nonFatalWarnings: [...diag.nonFatalWarnings],
      };
    }
  } catch {
    // Ignore restricted window globals
  }
}

export function getStartupDiagnostics(): StartupDiagnostics {
  return sharedDiagnostics;
}

export function resetStartupDiagnostics(): StartupDiagnostics {
  sharedDiagnostics = createStartupDiagnostics();
  publishDiagnostics(sharedDiagnostics);
  return sharedDiagnostics;
}

export function markStageStarted(
  stage: StartupStage,
  diag: StartupDiagnostics = sharedDiagnostics
): void {
  diag.currentStage = stage;
  if (diag.failedStage === stage) {
    diag.failedStage = null;
    diag.errorMessage = null;
  }
  publishDiagnostics(diag);
}

export function markStageCompleted(
  stage: StartupStage,
  diag: StartupDiagnostics = sharedDiagnostics
): void {
  if (!diag.completedStages.includes(stage)) {
    diag.completedStages.push(stage);
  }
  publishDiagnostics(diag);
}

export function recordStartupFailure(
  stage: StartupStage,
  err: unknown,
  diag: StartupDiagnostics = sharedDiagnostics
): string {
  const sanitized = sanitizeStartupError(err);
  diag.currentStage = stage;
  diag.failedStage = stage;
  diag.errorMessage = sanitized;
  publishDiagnostics(diag);
  try {
    console.error(`[RADAA Boot Failed @ ${stage}]`, sanitized);
  } catch {
    // Ignore console restrictions
  }
  return sanitized;
}

export function recordNonFatalStartupWarning(
  name: string,
  err: unknown,
  diag: StartupDiagnostics = sharedDiagnostics
): void {
  const message = sanitizeStartupError(err);
  diag.nonFatalWarnings.push({ name, message });
  publishDiagnostics(diag);
  try {
    console.warn(`[RADAA Non-Fatal Startup Warning @ ${name}]`, message);
  } catch {
    // Ignore console restrictions
  }
}

function isReactComponentExport(val: unknown): val is React.ComponentType<any> {
  if (typeof val === 'function') return true;
  if (val && typeof val === 'object' && '$$typeof' in val) return true;
  return false;
}

export async function loadAppModule<T extends AppModuleShape = AppModuleShape>(
  loader: () => Promise<T>,
  options: { timeoutMs?: number; diagnostics?: StartupDiagnostics } = {}
): Promise<T> {
  const diag = options.diagnostics ?? sharedDiagnostics;
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMPORT_TIMEOUT_MS;
  diag.attempts += 1;
  markStageStarted('app_import', diag);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const mod = await Promise.race([
      Promise.resolve().then(() => loader()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`App module import timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);

    if (!mod || !isReactComponentExport(mod.default)) {
      throw new Error('Application entry module did not export a valid root component.');
    }

    markStageCompleted('app_import', diag);
    return mod;
  } catch (err) {
    recordStartupFailure('app_import', err, diag);
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface SafeStartupEffect {
  name: string;
  run: () => unknown | Promise<unknown>;
}

export async function runSafeStartupEffects(
  effects: SafeStartupEffect[],
  diag: StartupDiagnostics = sharedDiagnostics
): Promise<void> {
  await Promise.all(
    effects.map(async (effect) => {
      try {
        await Promise.resolve(effect.run());
      } catch (err) {
        recordNonFatalStartupWarning(effect.name, err, diag);
      }
    })
  );
}

/**
 * Last-resort DOM error screen used only when entry execution or React mount itself fails
 * before React can render `StartupErrorScreen`. Uses textContent only (no innerHTML).
 */
export function renderFatalDomFallback(
  container: HTMLElement | null,
  stage: StartupStage,
  err: unknown,
  onRetry?: () => void
): void {
  const message = recordStartupFailure(stage, err);
  if (!container || typeof document === 'undefined') return;

  try {
    container.textContent = '';

    const wrap = document.createElement('div');
    wrap.setAttribute('role', 'alert');
    wrap.style.cssText =
      'min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#FDFBF7;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,sans-serif;text-align:center;';

    const card = document.createElement('div');
    card.style.cssText =
      'width:100%;max-width:380px;background:#ffffff;border:1px solid #e2e8f0;border-radius:24px;padding:24px;box-shadow:0 20px 40px rgba(15,23,42,0.08);';

    const logo = document.createElement('img');
    logo.src = BRAND_LOGO_TRANSPARENT;
    logo.alt = BRAND_NAME;
    logo.style.cssText = 'height:40px;width:auto;margin:0 auto 14px;display:block;';

    const title = document.createElement('h1');
    title.textContent = `${BRAND_NAME} could not start`;
    title.style.cssText = 'font-size:18px;font-weight:800;margin:0 0 8px;';

    const body = document.createElement('p');
    body.textContent = message;
    body.style.cssText = 'font-size:13px;line-height:1.5;color:#475569;margin:0 0 10px;';

    const diagEl = document.createElement('p');
    diagEl.textContent = `Stage: ${STARTUP_STAGE_LABELS[stage]} (${stage})`;
    diagEl.style.cssText =
      'font-size:11px;font-weight:700;color:#64748b;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:6px 10px;margin:0 0 16px;';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Retry';
    btn.style.cssText = `width:100%;padding:12px 16px;border:none;border-radius:14px;background:${BRAND_ORANGE};color:#ffffff;font-size:13px;font-weight:800;cursor:pointer;`;
    btn.onclick = () => {
      if (onRetry) onRetry();
      else window.location.reload();
    };

    card.appendChild(logo);
    card.appendChild(title);
    card.appendChild(body);
    card.appendChild(diagEl);
    card.appendChild(btn);
    wrap.appendChild(card);
    container.appendChild(wrap);
  } catch {
    // Never throw from fatal fallback
  }
}
