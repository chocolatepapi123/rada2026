import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createAsk,
  formatAskStorageError,
  formatCreateAskRpcError,
  uploadAskMedia,
  validateAskInput,
} from '../src/lib/asks.ts';

test('validateAskInput enforces mandatory media, place, valid expiry, and >= 5 char body', () => {
  const future = new Date(Date.now() + 30 * 60_000);

  assert.equal(
    validateAskInput({ body: 'Coffee at Westgate', area: 'Westlands', expiresAt: future, hasMedia: false }),
    'Add a photo or video to post your rada.'
  );

  assert.equal(
    validateAskInput({
      body: 'Coffee at Westgate',
      area: 'Westlands',
      expiresAt: future,
      hasMedia: true,
      requireSelectedPlace: true,
      hasSelectedPlace: false,
    }),
    'Pick a location from the list to post.'
  );

  assert.equal(
    validateAskInput({ body: 'Coffee at Westgate', area: 'Westlands', expiresAt: new Date('bad'), hasMedia: true }),
    'Pick a date and time for this rada to expire.'
  );

  assert.equal(
    validateAskInput({
      body: 'Coffee at Westgate',
      area: 'Westlands',
      expiresAt: new Date(Date.now() + 60_000),
      hasMedia: true,
    }),
    'Pick an expiry at least 5 minutes from now.'
  );

  assert.equal(
    validateAskInput({ body: 'Hey ', area: 'Westlands', expiresAt: future, hasMedia: true }),
    'Say a little more, at least a few words.'
  );

  assert.equal(
    validateAskInput({ body: 'Coffee at Westgate', area: ' ', expiresAt: future, hasMedia: true }),
    'Pick a location from the list.'
  );

  assert.equal(
    validateAskInput({
      body: 'Coffee at Westgate',
      area: 'Westlands',
      expiresAt: future,
      hasMedia: true,
      requireSelectedPlace: true,
      hasSelectedPlace: true,
    }),
    null
  );
});

test('uploadAskMedia surfaces real Supabase Storage errors instead of swallowing them', async () => {
  const photo = new File(['fake-jpeg-bytes'], 'outing.jpg', { type: 'image/jpeg' });
  const shrinkOk = async (f: File) => new Blob([f], { type: 'image/jpeg' });

  await assert.rejects(
    () =>
      uploadAskMedia(photo, {
        demo: false,
        cloudReady: true,
        getUserId: async () => 'user-123',
        shrink: shrinkOk,
        storageUpload: async () => ({ error: { message: 'Bucket not found', statusCode: '404' } }),
      }),
    /ask-media/
  );

  await assert.rejects(
    () =>
      uploadAskMedia(photo, {
        demo: false,
        cloudReady: true,
        getUserId: async () => 'user-123',
        shrink: shrinkOk,
        storageUpload: async () => ({ error: { message: 'new row violates row-level security policy', statusCode: '403' } }),
      }),
    /storage permissions/i
  );

  await assert.rejects(
    () =>
      uploadAskMedia(photo, {
        demo: false,
        cloudReady: true,
        getUserId: async () => 'user-123',
        shrink: shrinkOk,
        storageUpload: async () => ({ error: { message: 'mime type image/heic is not supported', statusCode: '415' } }),
      }),
    /format is not supported/i
  );

  await assert.rejects(
    () =>
      uploadAskMedia(photo, {
        demo: false,
        cloudReady: true,
        getUserId: async () => 'user-123',
        shrink: shrinkOk,
        storageUpload: async () => ({ error: { message: 'The object exceeded the maximum allowed size', statusCode: '413' } }),
      }),
    /too big/i
  );

  assert.match(formatAskStorageError({ message: 'Something specific happened' }), /Media upload failed: Something specific happened/);
});

test('uploadAskMedia rejects unauthenticated and empty files and returns public URL on success', async () => {
  const photo = new File(['photo-bytes'], 'snap.jpg', { type: 'image/jpeg' });
  const empty = new File([], 'empty.jpg', { type: 'image/jpeg' });

  await assert.rejects(
    () => uploadAskMedia(photo, { demo: false, cloudReady: true, getUserId: async () => null }),
    /Sign in first\./
  );

  await assert.rejects(
    () => uploadAskMedia(empty, { demo: false, cloudReady: true, getUserId: async () => 'user-123' }),
    /empty/i
  );

  let uploadedPath = '';
  let uploadedContentType = '';
  const res = await uploadAskMedia(photo, {
    demo: false,
    cloudReady: true,
    getUserId: async () => 'user-123',
    shrink: async () => new Blob(['compressed'], { type: 'image/jpeg' }),
    storageUpload: async (p, _body, opts) => {
      uploadedPath = p;
      uploadedContentType = opts.contentType;
      return { error: null };
    },
    getPublicUrl: (p) => `https://cdn.example.com/storage/v1/object/public/ask-media/${p}`,
  });

  assert.ok(uploadedPath.startsWith('user-123/'));
  assert.ok(uploadedPath.endsWith('.jpg'));
  assert.equal(uploadedContentType, 'image/jpeg');
  assert.equal(res.type, 'image');
  assert.equal(res.url, `https://cdn.example.com/storage/v1/object/public/ask-media/${uploadedPath}`);
});

test('createAsk validates before calling RPC, forwards 13 args, and formats RPC errors accurately', async () => {
  const future = new Date(Date.now() + 60 * 60_000);
  let rpcCalled = false;

  const missingMediaErr = await createAsk(
    'Coffee at Westgate',
    'Westlands',
    future,
    null,
    null,
    'key-1',
    { name: 'Westgate Mall', district: 'Westlands', lat: -1.257, lng: 36.803, osm_id: 12345 },
    {
      demo: false,
      cloudReady: true,
      rpc: async () => {
        rpcCalled = true;
        return { error: null };
      },
    }
  );
  assert.equal(missingMediaErr, 'Add a photo or video to post your rada.');
  assert.equal(rpcCalled, false);

  const calls: Array<{ fn: string; args: Record<string, any> }> = [];
  const okErr = await createAsk(
    'Sunset coffee at Westgate?',
    'Westlands',
    future,
    { url: 'https://cdn.example.com/ask-media/user-1/pic.jpg', type: 'image' },
    { kind: 'spot', ref: 'spot-9', title: 'Artcaffe Westgate' },
    'attempt-uuid-1',
    { name: 'Westgate Mall', district: 'Westlands', lat: -1.257, lng: 36.803, osm_id: 'node/12345' },
    {
      demo: false,
      cloudReady: true,
      rpc: async (fn, args) => {
        calls.push({ fn, args });
        return { error: null };
      },
    }
  );
  assert.equal(okErr, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'create_ask');
  assert.deepEqual(Object.keys(calls[0].args), [
    'p_body',
    'p_area',
    'p_expires_at',
    'p_media_url',
    'p_media_type',
    'p_plan_kind',
    'p_plan_ref',
    'p_plan_title',
    'p_client_key',
    'p_place_name',
    'p_place_lat',
    'p_place_lng',
    'p_place_osm_id',
  ]);
  assert.equal(calls[0].args.p_place_osm_id, 'node/12345');

  const missingRpcMsg = await createAsk(
    'Sunset coffee at Westgate?',
    'Westlands',
    future,
    { url: 'https://cdn.example.com/pic.jpg', type: 'image' },
    null,
    'attempt-uuid-2',
    { name: 'Westgate Mall', district: 'Westlands', lat: -1.257, lng: 36.803, osm_id: null },
    {
      demo: false,
      cloudReady: true,
      rpc: async () => ({
        error: {
          code: 'PGRST202',
          message: 'Could not find the function public.create_ask(p_area, p_body) in the schema cache',
        },
      }),
    }
  );
  assert.match(missingRpcMsg || '', /create_ask database function is missing or out of sync/);

  // Preserves Postgres error details containing colons after stripping SQLSTATE prefix
  assert.equal(
    formatCreateAskRpcError({ message: '22P02: invalid input syntax for type bigint: "node/12345"' }),
    'invalid input syntax for type bigint: "node/12345"'
  );
});

test('AskComposer and AsksSection invariants prevent silent failures and premature resets', () => {
  const root = process.cwd();
  const composerSrc = fs.readFileSync(path.join(root, 'src/components/AskComposer.tsx'), 'utf8');
  const asksSectionSrc = fs.readFileSync(path.join(root, 'src/components/AsksSection.tsx'), 'utf8');

  // 1. Toast errors always specify { type: 'error' } so ToastProvider never drops them
  assert.ok(composerSrc.includes("showToast(msg, { type: 'error' })"));
  assert.ok(!composerSrc.includes("showToast('Posted to Rada.')"));

  // 2. Inline error alert exists in composer UI
  assert.ok(composerSrc.includes('role="alert"'));
  assert.ok(composerSrc.includes('{errorMsg}'));

  // 3. Duplicate submit lock + pre-upload validation before setBusy(true)
  assert.ok(composerSrc.includes('if (submittingRef.current || busy) return;'));
  const validateIdx = composerSrc.indexOf('validateAskInput(');
  const setBusyTrueIdx = composerSrc.indexOf('setBusy(true);');
  assert.ok(validateIdx > -1 && setBusyTrueIdx > -1 && validateIdx < setBusyTrueIdx);

  // 4. Composer resets only after createAsk confirms success (err === null)
  const rpcErrReturnIdx = composerSrc.indexOf('if (err) {');
  const resetIdx = composerSrc.indexOf('resetComposer();');
  const onPostedIdx = composerSrc.indexOf('onPosted();');
  assert.ok(rpcErrReturnIdx > -1 && resetIdx > rpcErrReturnIdx && onPostedIdx > resetIdx);

  // 5. Removing or changing media clears uploaded cache
  assert.ok(composerSrc.includes('uploaded.current = null;'));

  // 6. AsksSection switches to My posts, shows inline confirmation, and refreshes feed onPosted
  assert.ok(asksSectionSrc.includes("setView('mine')"));
  assert.ok(asksSectionSrc.includes('setPostedNotice(true)'));
  assert.ok(asksSectionSrc.includes('void load()'));
});
