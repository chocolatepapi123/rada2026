import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractAuthUserProfileDefaults, slugifyUsernameSeed } from '../src/lib/cloudSync.ts';
import { friendlyAuthError } from '../src/lib/supabase.ts';

test('extractAuthUserProfileDefaults reads Google full_name/name and avatar_url/picture', () => {
  const fromGoogle = extractAuthUserProfileDefaults({
    id: 'user-1',
    email: 'ada@example.com',
    user_metadata: {
      full_name: 'Ada Lovelace',
      picture: 'https://lh3.googleusercontent.com/a/ada-photo',
    },
  });
  assert.equal(fromGoogle.displayName, 'Ada Lovelace');
  assert.equal(fromGoogle.avatarUrl, 'https://lh3.googleusercontent.com/a/ada-photo');
  assert.equal(fromGoogle.usernameSeed, 'ada_lovelace');

  const fromNameOnly = extractAuthUserProfileDefaults({
    id: 'user-2',
    user_metadata: {
      name: 'Grace Hopper',
      avatar_url: 'https://lh3.googleusercontent.com/a/grace',
    },
  });
  assert.equal(fromNameOnly.displayName, 'Grace Hopper');
  assert.equal(fromNameOnly.avatarUrl, 'https://lh3.googleusercontent.com/a/grace');
  assert.equal(fromNameOnly.usernameSeed, 'grace_hopper');
});

test('slugifyUsernameSeed produces valid lowercase handle seeds within length limit', () => {
  assert.equal(slugifyUsernameSeed('  Amara O’Connor!! '), 'amara_o_connor');
  assert.ok(slugifyUsernameSeed('Very Long Google Display Name Exceeding Limit').length <= 20);
});

test('friendlyAuthError maps Google OAuth cancellation and provider errors cleanly', () => {
  assert.match(friendlyAuthError(new Error('access_denied')), /canceled/i);
  assert.match(friendlyAuthError(new Error('Unsupported provider: provider is not enabled')), /unavailable/i);
  assert.match(friendlyAuthError(new Error('bad_oauth_state')), /Google sign-in/i);
});

test('AuthModal renders Continue with Google for both login and signup and uses Supabase OAuth', () => {
  const authModal = readFileSync(join(process.cwd(), 'src/components/AuthModal.tsx'), 'utf8');
  const supabaseLib = readFileSync(join(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
  assert.match(authModal, /Continue with Google/);
  assert.match(authModal, /handleGoogleSignIn/);
  assert.match(supabaseLib, /signInWithOAuth\(\s*\{\s*provider:\s*'google'/);
  assert.match(supabaseLib, /detectSessionInUrl:\s*true/);
});
