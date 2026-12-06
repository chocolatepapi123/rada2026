import { createClient } from '@supabase/supabase-js';

export const isSupabaseConfigured = Boolean(
  import.meta.env?.VITE_SUPABASE_URL &&
  !import.meta.env.VITE_SUPABASE_URL.includes('placeholder') &&
  import.meta.env?.VITE_SUPABASE_ANON_KEY &&
  !import.meta.env.VITE_SUPABASE_ANON_KEY.includes('placeholder')
);

export const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
export const supabaseAnonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY || 'placeholder-anon-key';

if (!isSupabaseConfigured) {
  console.info('[RADA] Supabase environment variables not configured. Operating in offline/local mock mode.');
}

// Sessions persist in the browser and refresh automatically, so a user can sign in
// to their one account from any device and stay signed in.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

// =====================================================================
// AUTH HELPERS (email codes, password reset, one account per email)
// Requires the SQL in auth_uniqueness.sql (function auth_identifier_taken).
// =====================================================================

/** Must match "Email OTP Length" in Supabase → Authentication → Providers → Email (default 6). */
export const OTP_LENGTH = 6;
export const MIN_PASSWORD_LENGTH = 8;

export type VerifyKind = 'signup' | 'email';

const MSG_EXISTS =
  'An account with this email already exists. Log in instead.';
const MSG_NO_ACCOUNT = 'No account found with those details. Sign up instead.';

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Turns Supabase errors into short messages for the UI. */
export function friendlyAuthError(err: unknown): string {
  const raw = (err as any)?.message ? String((err as any).message) : '';
  const m = raw.toLowerCase();

  if (!raw) return 'Something went wrong. Please try again.';
  if (m.includes('access_denied') || m.includes('user denied') || m.includes('canceled') || m.includes('cancelled')) {
    return 'Google sign-in was canceled. Please try again.';
  }
  if (m.includes('provider is not enabled') || m.includes('unsupported provider')) {
    return 'Google sign-in is unavailable right now. Please sign in with email instead.';
  }
  if (m.includes('already registered') || m.includes('already been registered') || m.includes('user already exists') || m.includes('database error saving new user') || m.includes('duplicate key')) return MSG_EXISTS;
  if (m.includes('signups not allowed') || m.includes('user not found')) return MSG_NO_ACCOUNT;
  if (m.includes('invalid login credentials')) return 'Incorrect email or password.';
  if (m.includes('email not confirmed')) return 'Verify your email first. Sign up again to get a new code.';
  if (m.includes('otp') || m.includes('token has expired') || m.includes('token is invalid')) return 'That code is incorrect or has expired. Request a new one.';
  if (m.includes('rate limit') || m.includes('too many') || m.includes('security purposes')) return 'Too many attempts. Wait a minute and try again.';
  if (m.includes('same password') || m.includes('different from the old')) return 'Choose a password you have not used before.';
  if (m.includes('password') && m.includes('characters')) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (m.includes('failed to fetch') || m.includes('network')) return 'No connection. Check your internet and try again.';
  if (m.includes('oauth') || m.includes('exchange') || m.includes('bad_oauth_state')) {
    return 'Could not complete Google sign-in. Please try again.';
  }
  return raw;
}

/** Starts Google OAuth sign-in/sign-up and returns to the app origin. */
export async function signInWithGoogle(): Promise<void> {
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
    },
  });
  if (error) throw error;
}

/** True when the current URL carries an OAuth PKCE code or implicit access token. */
export function hasOAuthCallbackInUrl(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const search = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash);
    return Boolean(search.get('code') || hash.get('access_token') || hash.get('refresh_token'));
  } catch {
    return false;
  }
}

/** Extracts and clears any OAuth redirect error parameters from the current URL. */
export function consumeOAuthUrlError(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const search = new URLSearchParams(window.location.search);
    const hashRaw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const hash = new URLSearchParams(hashRaw);
    const desc = search.get('error_description') || hash.get('error_description');
    const code = search.get('error') || hash.get('error');
    if (!desc && !code) return null;

    for (const k of ['error', 'error_code', 'error_description']) {
      search.delete(k);
      hash.delete(k);
    }
    const qs = search.toString();
    const hs = hash.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${hs ? `#${hs}` : ''}`;
    window.history.replaceState({}, document.title, nextUrl);

    return friendlyAuthError(new Error(desc || code || 'Google sign-in failed.'));
  } catch {
    return null;
  }
}

/**
 * true  = a confirmed account already uses this email
 * false = free to register
 * null  = the check could not run (function missing / network)
 */
export async function isIdentifierTaken(args: { email: string }): Promise<boolean | null> {
  try {
    const { data, error } = await supabase.rpc('auth_identifier_taken', {
      p_email: args.email,
      p_phone: null, // phone sign-up is removed; the SQL function still accepts the parameter
    });
    if (error || typeof data !== 'boolean') return null;
    return data;
  } catch {
    return null;
  }
}

/** Email sign-up. Returns signedIn=true only when "Confirm email" is off in Supabase. */
export interface SignUpConsent {
  /** The person ticked "I am 18 or older". */
  ageConfirmed: boolean;
  /** The person ticked "I agree to the Terms and Privacy Policy". */
  termsAccepted: boolean;
  /** LEGAL_VERSION of the documents they saw. */
  legalVersion: string;
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName: string | undefined,
  consent: SignUpConsent
): Promise<{ signedIn: boolean }> {
  if (!consent?.ageConfirmed) throw new Error('You must be 18 or older to use RADAA.');
  if (!consent?.termsAccepted) throw new Error('Please agree to the Terms, Privacy Policy and Community Guidelines to continue.');

  const taken = await isIdentifierTaken({ email });
  if (taken === true) throw new Error(MSG_EXISTS);

  // The typed name is the private display name. The database always assigns the public
  // username as new_user_NN (see handle_new_user), and uses new_user_NN as the display name too if blank.
  const name = (displayName || '').trim().slice(0, 40);
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        ...(name ? { display_name: name, full_name: name } : {}),
        age_confirmed_18: true,
        terms_accepted_at: new Date().toISOString(),
        legal_version: consent.legalVersion,
      },
    },
  });
  if (error) throw error;

  // With email confirmation on, Supabase hides duplicates by returning a user with no identities.
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error(MSG_EXISTS);
  }
  return { signedIn: Boolean(data.session) };
}

/** Re-sends the sign-up confirmation code. */
export async function resendSignupCode(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({ type: 'signup', email });
  if (error) throw error;
}

/** Passwordless login code for an EXISTING email account (never creates accounts). */
export async function sendEmailLoginCode(email: string): Promise<void> {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false },
  });
  if (error) throw error;
}

/** Verifies a code from sign-up or email login. Resolves with the new session. */
export async function verifyCode(target: string, token: string, kind: VerifyKind) {
  const code = token.replace(/\D/g, '');
  const { data, error } = await supabase.auth.verifyOtp({ email: target, token: code, type: kind });
  if (error) throw error;
  if (!data.session) throw new Error('Verification failed. Please try again.');
  return data;
}

/**
 * Forgot password, step 1. Always succeeds from the user's point of view, so it never reveals
 * whether the email has an account. In Supabase → Email Templates → "Reset Password",
 * show {{ .Token }} so the user receives a code.
 */
export async function sendPasswordResetCode(email: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
  });
  if (error) throw error;
}

/** Forgot password, step 2: check the code, then set the new password (signs the user in). */
export async function resetPasswordWithCode(email: string, token: string, newPassword: string): Promise<void> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const code = token.replace(/\D/g, '');
  const { error: verifyErr } = await supabase.auth.verifyOtp({ email, token: code, type: 'recovery' });
  if (verifyErr) throw verifyErr;
  const { error: updateErr } = await supabase.auth.updateUser({ password: newPassword });
  if (updateErr) throw updateErr;
}
