import { isSupabaseConfigured } from './supabase';

/**
 * Demo Mode: fills the app with mock events, people, chats, Discover asks, group chats and
 * hosting chats. Everything is local to the browser: nothing is written to Supabase while it is on.
 *
 *   Turn on : open the app with  ?demo=1
 *   Turn off: open the app with  ?demo=0
 *
 * Production builds (`import.meta.env.PROD === true`) NEVER allow demo mode under any
 * circumstance — regardless of missing Supabase config, URL query params, localStorage,
 * guest status, or `VITE_ENABLE_DEMO`.
 */
const KEY = 'rada_demo_mode';

export const DEMO_GUEST_ID = 'demo-guest-me';

const DEMO_ACCOUNT_EMAILS: Record<string, 'merchant' | 'host' | 'user'> = {};

export interface DemoStorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface DemoControllerOptions {
  isProd: boolean;
  supabaseConfigured: boolean;
  search?: string;
  storage?: DemoStorageAdapter | null;
  hasWindow?: boolean;
}

export interface DemoController {
  demoAllowed: boolean;
  isDemoMode: () => boolean;
  setDemoAccountEmail: (email?: string | null) => void;
  getDemoPersona: () => 'merchant' | 'host' | 'user' | null;
  setDemoGuest: (isGuest: boolean) => void;
  demoAwareUserId: (realId?: string | null) => string | undefined;
}

export function createDemoController(options: DemoControllerOptions): DemoController {
  const demoAllowed = !options.isProd;
  const hasWindow = options.hasWindow ?? true;
  const storage = options.storage ?? null;

  function readDemoFlag(): boolean {
    if (!demoAllowed) {
      try {
        storage?.removeItem(KEY);
      } catch {
        // ignore storage unavailability
      }
      return false;
    }
    try {
      if (!hasWindow) return !options.supabaseConfigured;
      const p = new URLSearchParams(options.search || '').get('demo');
      if (p === '1') storage?.setItem(KEY, '1');
      if (p === '0') storage?.removeItem(KEY);
      if (!options.supabaseConfigured) {
        return p !== '0';
      }
      return storage?.getItem(KEY) === '1';
    } catch {
      return demoAllowed && !options.supabaseConfigured;
    }
  }

  const demoOn = readDemoFlag();
  let personaForEmail: 'merchant' | 'host' | 'user' | null = null;
  const guestDemoAllowed = demoAllowed && !options.supabaseConfigured;
  let guestDemoActive = false;

  const setDemoAccountEmail = (email?: string | null) => {
    if (!demoAllowed) {
      personaForEmail = null;
      return;
    }
    personaForEmail = DEMO_ACCOUNT_EMAILS[String(email || '').trim().toLowerCase()] ?? null;
  };

  const getDemoPersona = (): 'merchant' | 'host' | 'user' | null =>
    demoAllowed ? personaForEmail : null;

  const setDemoGuest = (isGuest: boolean) => {
    if (!demoAllowed) {
      guestDemoActive = false;
      return;
    }
    guestDemoActive = guestDemoAllowed && isGuest;
  };

  const isDemoMode = (): boolean =>
    demoAllowed && (demoOn || personaForEmail !== null || guestDemoActive);

  const demoAwareUserId = (realId?: string | null): string | undefined =>
    realId ? realId : (isDemoMode() ? DEMO_GUEST_ID : undefined);

  return {
    demoAllowed,
    isDemoMode,
    setDemoAccountEmail,
    getDemoPersona,
    setDemoGuest,
    demoAwareUserId,
  };
}

// Production builds unconditionally forbid demo mode; VITE_ENABLE_DEMO cannot override this.
let IS_PROD = false;
try {
  IS_PROD = Boolean(import.meta.env.PROD);
} catch {
  IS_PROD = false;
}
const DEMO_ALLOWED = !IS_PROD;

function safeLocalStorage(): DemoStorageAdapter | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage ?? null : null;
  } catch {
    return null;
  }
}

const runtimeController = createDemoController({
  isProd: IS_PROD,
  supabaseConfigured: isSupabaseConfigured,
  hasWindow: typeof window !== 'undefined',
  search: typeof window !== 'undefined' ? window.location?.search || '' : '',
  storage: safeLocalStorage(),
});

export function setDemoAccountEmail(email?: string | null) {
  if (!DEMO_ALLOWED) {
    runtimeController.setDemoAccountEmail(null);
    return;
  }
  runtimeController.setDemoAccountEmail(email);
}

export const getDemoPersona = (): 'merchant' | 'host' | 'user' | null =>
  DEMO_ALLOWED ? runtimeController.getDemoPersona() : null;

/** App calls this on every render with "is nobody signed in". */
export const setDemoGuest = (isGuest: boolean) => {
  if (!DEMO_ALLOWED) {
    runtimeController.setDemoGuest(false);
    return;
  }
  runtimeController.setDemoGuest(isGuest);
};

export const isDemoMode = (): boolean => DEMO_ALLOWED && runtimeController.isDemoMode();

/** The real user id when signed in; in Demo Mode (non-production only) a guest gets DEMO_GUEST_ID; otherwise undefined. */
export const demoAwareUserId = (realId?: string | null): string | undefined =>
  realId ? realId : (isDemoMode() ? DEMO_GUEST_ID : undefined);

/** Every mock id starts with "demo-" so real code paths can skip the network for them. */
export const isDemoId = (id: unknown): boolean => {
  const s = String(id ?? '');
  return s.startsWith('demo-') || s.startsWith('showcase-out-');
};
