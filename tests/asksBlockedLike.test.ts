import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { likeAsk, passAsk, restoreAskToFeed, type Ask } from '../src/lib/asks.ts';

function makeAsk(id: string, body = `Ask ${id}`): Ask {
  return {
    id,
    body,
    area: 'Westlands',
    media_url: null,
    media_type: null,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user_id: `user-${id}`,
    handle: `handle_${id}`,
    avatar: null,
    verified: false,
    trusted: false,
    mine: false,
    replies: 0,
    replied: false,
    plan_kind: null,
    plan_ref: null,
    plan_title: null,
  };
}

test('1. Normal like calls like_ask, returns null, and never calls pass_ask', async () => {
  const calls: Array<{ fn: string; args: Record<string, any> }> = [];
  const err = await likeAsk('ask-1', {
    demo: false,
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      return { error: null };
    },
  });

  assert.equal(err, null);
  assert.deepEqual(calls, [{ fn: 'like_ask', args: { p_ask: 'ask-1' } }]);
});

test('2. Blocked like returns a readable error string and never falls back to pass_ask', async () => {
  const calls: string[] = [];

  const blockedErr = await likeAsk('ask-blocked', {
    demo: false,
    rpc: async (fn) => {
      calls.push(fn);
      return { error: { message: 'P0001: You cannot like posts from blocked users.' } };
    },
  });

  assert.equal(blockedErr, 'You cannot like posts from blocked users.');
  assert.deepEqual(calls, ['like_ask']);
  assert.ok(!calls.includes('pass_ask'));

  const rlsErr = await likeAsk('ask-rls', {
    demo: false,
    rpc: async () => ({
      error: { message: 'new row violates row-level security policy for table "ask_likes"' },
    }),
  });
  assert.equal(rlsErr, "You can't like this rada.");
});

test('3. Ask remains available at original position after rejected like without creating duplicates', () => {
  const a1 = makeAsk('ask-1');
  const a2 = makeAsk('ask-2');
  const a3 = makeAsk('ask-3');
  const original = [a1, a2, a3];

  // Optimistic removal of top card (ask-1 at index 0)
  const afterDrop = original.filter((a) => a.id !== 'ask-1');
  assert.deepEqual(afterDrop.map((a) => a.id), ['ask-2', 'ask-3']);

  // Restore ask-1 after rejected like -> back at index 0
  const restored = restoreAskToFeed(afterDrop, a1, 0);
  assert.ok(restored);
  assert.deepEqual(restored.map((a) => a.id), ['ask-1', 'ask-2', 'ask-3']);

  // Idempotent if ask-1 is already back in feed (e.g. from concurrent refresh)
  const noDuplicate = restoreAskToFeed(restored, a1, 0);
  assert.deepEqual(noDuplicate?.map((a) => a.id), ['ask-1', 'ask-2', 'ask-3']);

  // Preserves middle index when non-top card was liked/dropped
  const middleDrop = original.filter((a) => a.id !== 'ask-2');
  const restoredMiddle = restoreAskToFeed(middleDrop, a2, 1);
  assert.deepEqual(restoredMiddle?.map((a) => a.id), ['ask-1', 'ask-2', 'ask-3']);
});

test('4 & 5. Demo mode like and normal passAsk continue to work cleanly', async () => {
  let demoPassedId: string | null = null;
  const err = await likeAsk('demo-ask-1', {
    demo: true,
    onDemoPass: async (id) => {
      demoPassedId = id;
    },
    rpc: async () => {
      assert.fail('Live RPC should not run in demo mode');
    },
  });
  assert.equal(err, null);
  assert.equal(demoPassedId, 'demo-ask-1');

  // Calling passAsk in demo mode works without throwing
  await passAsk('demo-ask-2');
});

test('AsksSection and asks.ts source invariants for blocked Ask likes', () => {
  const root = process.cwd();
  const asksLibSrc = fs.readFileSync(path.join(root, 'src/lib/asks.ts'), 'utf8');
  const asksSectionSrc = fs.readFileSync(path.join(root, 'src/components/AsksSection.tsx'), 'utf8');

  // Verify likeAsk never calls pass_ask
  const likeFnBlock = asksLibSrc.slice(
    asksLibSrc.indexOf('export async function likeAsk'),
    asksLibSrc.indexOf('export function restoreAskToFeed')
  );
  assert.ok(!likeFnBlock.includes('pass_ask'));
  assert.ok(likeFnBlock.includes('Promise<string | null>'));

  // Verify AsksSection awaits likeAsk, restores card, resets burst/card key, and shows toast
  assert.ok(asksSectionSrc.includes('const err = await likeAsk(a.id)'));
  assert.ok(asksSectionSrc.includes('restoreAskToFeed'));
  assert.ok(asksSectionSrc.includes('showToast(err)'));
  assert.ok(asksSectionSrc.includes('passAsk(a.id)'));
});
