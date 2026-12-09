import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { ChatMessage } from '../src/types.ts';
import {
  classifyChatMediaRef,
  createChatMediaResolver,
  extractMediaPayloadRefs,
  getMessageCanonicalPhotoRefs,
  getMessageCanonicalSingleRef,
  parseSignedUrlExpiryMs,
  toCanonicalChatMediaRef,
} from '../src/lib/chatMedia.ts';
import { rowToMessage } from '../src/lib/socialsCloud.ts';

const CURRENT_SUPABASE = 'https://currentproj.supabase.co';
const OLD_SUPABASE = 'https://yobauhydhkptiuwvrntm.supabase.co';

function makeJwtWithExp(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ url: 'chat-media/a.jpg', exp: expSeconds })).toString('base64url');
  return `${header}.${payload}.sig`;
}

test('classifyChatMediaRef handles storage paths, current-project URLs, old-project URLs, local URIs, and unsafe paths', () => {
  // Raw storage paths (with or without bucket prefix)
  assert.deepEqual(
    classifyChatMediaRef('user-1/chat/1700000-abc.jpg', CURRENT_SUPABASE),
    {
      kind: 'storage-path',
      path: 'user-1/chat/1700000-abc.jpg',
      wasLegacyCurrentUrl: false,
      wasSignedUrl: false,
    }
  );
  assert.deepEqual(
    classifyChatMediaRef('chat-media/user-1/chat/1700000-abc.jpg', CURRENT_SUPABASE),
    {
      kind: 'storage-path',
      path: 'user-1/chat/1700000-abc.jpg',
      wasLegacyCurrentUrl: false,
      wasSignedUrl: false,
    }
  );

  // Current-project Supabase public, authenticated, render/image, and signed URLs -> canonical storage paths
  assert.deepEqual(
    classifyChatMediaRef(
      `${CURRENT_SUPABASE}/storage/v1/object/public/chat-media/user-1/chat/photo.jpg`,
      CURRENT_SUPABASE
    ),
    {
      kind: 'storage-path',
      path: 'user-1/chat/photo.jpg',
      wasLegacyCurrentUrl: true,
      wasSignedUrl: false,
    }
  );
  assert.deepEqual(
    classifyChatMediaRef(
      `${CURRENT_SUPABASE}/storage/v1/object/authenticated/chat-media/user-1/chat/voice.webm`,
      CURRENT_SUPABASE
    ),
    {
      kind: 'storage-path',
      path: 'user-1/chat/voice.webm',
      wasLegacyCurrentUrl: true,
      wasSignedUrl: false,
    }
  );
  assert.deepEqual(
    classifyChatMediaRef(
      `${CURRENT_SUPABASE}/storage/v1/render/image/public/chat-media/user-1/chat/photo.jpg?width=600`,
      CURRENT_SUPABASE
    ),
    {
      kind: 'storage-path',
      path: 'user-1/chat/photo.jpg',
      wasLegacyCurrentUrl: true,
      wasSignedUrl: false,
    }
  );
  assert.deepEqual(
    classifyChatMediaRef(
      `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/user-1/chat/video.mp4?token=abc`,
      CURRENT_SUPABASE
    ),
    {
      kind: 'storage-path',
      path: 'user-1/chat/video.mp4',
      wasLegacyCurrentUrl: false,
      wasSignedUrl: true,
    }
  );

  // Legacy old-project URL -> preserved intact & flagged for manual migration (even if current URL matches or is placeholder)
  const oldUrl = `${OLD_SUPABASE}/storage/v1/object/public/chat-media/user-9/chat/legacy.jpg`;
  assert.deepEqual(classifyChatMediaRef(oldUrl, CURRENT_SUPABASE), {
    kind: 'legacy-external',
    url: oldUrl,
    needsManualMigration: true,
    isOtherSupabaseProject: true,
  });
  assert.deepEqual(classifyChatMediaRef(oldUrl, 'https://placeholder.supabase.co'), {
    kind: 'legacy-external',
    url: oldUrl,
    needsManualMigration: true,
    isOtherSupabaseProject: true,
  });

  // Non-chat bucket URL on the current project -> preserved untouched without signing
  const nonChatBucketUrl = `${CURRENT_SUPABASE}/storage/v1/object/public/hangout-media/spot-1/cover.jpg`;
  assert.deepEqual(classifyChatMediaRef(nonChatBucketUrl, CURRENT_SUPABASE), {
    kind: 'legacy-external',
    url: nonChatBucketUrl,
    needsManualMigration: false,
    isOtherSupabaseProject: false,
  });

  // External non-Supabase URL (e.g. demo Unsplash) -> preserved intact without migration flag
  const demoUrl = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=600';
  assert.deepEqual(classifyChatMediaRef(demoUrl, CURRENT_SUPABASE), {
    kind: 'legacy-external',
    url: demoUrl,
    needsManualMigration: false,
    isOtherSupabaseProject: false,
  });

  // Local previews
  assert.deepEqual(classifyChatMediaRef('blob:https://radaa.app/1234', CURRENT_SUPABASE), {
    kind: 'local',
    url: 'blob:https://radaa.app/1234',
  });
  assert.deepEqual(classifyChatMediaRef('data:image/png;base64,iVBOR', CURRENT_SUPABASE), {
    kind: 'local',
    url: 'data:image/png;base64,iVBOR',
  });

  // Unsafe URIs and path traversal rejected
  assert.equal(classifyChatMediaRef('javascript:alert(1)', CURRENT_SUPABASE).kind, 'invalid');
  assert.equal(classifyChatMediaRef('data:text/html,<script>', CURRENT_SUPABASE).kind, 'invalid');
  assert.equal(classifyChatMediaRef('../secret/key.txt', CURRENT_SUPABASE).kind, 'invalid');
  assert.equal(classifyChatMediaRef('user-1/chat/%2e%2e/other.jpg', CURRENT_SUPABASE).kind, 'invalid');
});

test('extractMediaPayloadRefs & forwarding helpers preserve compatibility across all messages.media JSON shapes', () => {
  const oldUrl = `${OLD_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/old.jpg`;
  const curPublicUrl = `${CURRENT_SUPABASE}/storage/v1/object/public/chat-media/u1/chat/new.jpg`;

  // { photos: [...] } mixing path, current-project URL, and old-project URL
  const photoRes = extractMediaPayloadRefs(
    'photo',
    { photos: ['u1/chat/p1.jpg', curPublicUrl, oldUrl] },
    CURRENT_SUPABASE
  );
  assert.deepEqual(photoRes.photoRefs, ['u1/chat/p1.jpg', 'u1/chat/new.jpg', oldUrl]);
  assert.deepEqual(photoRes.legacyMigrationRefs, [oldUrl]);

  // { paths: [...] }
  const pathsRes = extractMediaPayloadRefs(
    'photo',
    { paths: ['u1/chat/a.jpg', 'u1/chat/b.jpg'] },
    CURRENT_SUPABASE
  );
  assert.deepEqual(pathsRes.photoRefs, ['u1/chat/a.jpg', 'u1/chat/b.jpg']);

  // { photos: [{ path }, { url }] }
  const objPhotosRes = extractMediaPayloadRefs(
    'photo',
    { photos: [{ path: 'u1/chat/x.jpg' }, { url: curPublicUrl }] },
    CURRENT_SUPABASE
  );
  assert.deepEqual(objPhotosRes.photoRefs, ['u1/chat/x.jpg', 'u1/chat/new.jpg']);

  // { path, url } for voice/video/video_note
  const voiceRes = extractMediaPayloadRefs(
    'voice',
    { path: 'u1/chat/v.webm', url: 'u1/chat/v.webm', duration: 9 },
    CURRENT_SUPABASE
  );
  assert.equal(voiceRes.singleRef, 'u1/chat/v.webm');

  // Legacy { url } pointing to current-project signed or public URL
  const signedVideoRes = extractMediaPayloadRefs(
    'video',
    { url: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/u1/chat/clip.mp4?token=exp` },
    CURRENT_SUPABASE
  );
  assert.equal(signedVideoRes.singleRef, 'u1/chat/clip.mp4');

  // Forwarding helpers canonicalize without storing expiring signed URLs
  const forwardedVideoMsg: Partial<ChatMessage> = {
    videoUrl: 'u1/chat/clip.mp4',
    media: {
      url: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/u1/chat/clip.mp4?token=abc`,
    },
  };
  assert.equal(getMessageCanonicalSingleRef(forwardedVideoMsg, CURRENT_SUPABASE), 'u1/chat/clip.mp4');

  const forwardedPhotoMsg: Partial<ChatMessage> = {
    photos: ['u1/chat/p1.jpg', oldUrl],
    media: { paths: ['u1/chat/p1.jpg', oldUrl] },
  };
  assert.deepEqual(getMessageCanonicalPhotoRefs(forwardedPhotoMsg, CURRENT_SUPABASE), [
    'u1/chat/p1.jpg',
    oldUrl,
  ]);
  assert.equal(toCanonicalChatMediaRef(curPublicUrl, CURRENT_SUPABASE), 'u1/chat/new.jpg');
});

test('rowToMessage preserves existing messages.media while normalizing refs and flagging old-project URLs', () => {
  const oldUrl = `${OLD_SUPABASE}/storage/v1/object/public/chat-media/u9/chat/old.mp3`;
  const row = {
    id: 'msg-1',
    conversation_id: 'conv-1',
    sender_id: 'u9',
    kind: 'voice',
    content: 'Voice note',
    created_at: '2026-12-09T01:00:00.000Z',
    media: { url: oldUrl, duration: 12 },
  };
  const msg = rowToMessage(row, 'u1');
  assert.equal(msg.audioUrl, oldUrl);
  assert.equal(msg.audioDuration, 12);
  assert.deepEqual((msg as any).legacyMigrationRefs, [oldUrl]);
  assert.deepEqual(msg.media, { url: oldUrl, duration: 12 });
});

test('createChatMediaResolver enforces participant access, caches, deduplicates, refreshes expired URLs, and evicts on removal', async () => {
  let fakeNow = 1_700_000_000_000;
  let signCalls: string[][] = [];
  let tokenVersion = 0;

  const resolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    now: () => fakeNow,
    ttlSeconds: 3600,
    refreshBufferMs: 300_000, // 5 min
    signBatch: async (paths, expiresIn) => {
      signCalls.push([...paths]);
      tokenVersion += 1;
      const v = tokenVersion;
      const expSec = Math.floor(fakeNow / 1000) + expiresIn;
      const token = makeJwtWithExp(expSec);
      return {
        items: paths.map((p) => ({
          path: p,
          signedUrl: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/${p}?token=${token}&v=${v}`,
          error: null,
        })),
        error: null,
      };
    },
  });

  const oldUrl = `${OLD_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/old-photo.jpg`;
  const legacyCurUrl = `${CURRENT_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/cur-legacy.jpg`;
  const messages: ChatMessage[] = [
    {
      id: 'm1',
      sender: 'them',
      text: '',
      time: '10:00',
      photos: ['u2/chat/p1.jpg', legacyCurUrl, oldUrl],
      media: { photos: ['u2/chat/p1.jpg', legacyCurUrl, oldUrl] },
    },
    {
      id: 'm2',
      sender: 'me',
      text: 'Voice',
      time: '10:01',
      audioUrl: 'u1/chat/v1.webm',
      media: { path: 'u1/chat/v1.webm', url: 'u1/chat/v1.webm', duration: 5 },
    },
  ];

  // 1. Signed-out or non-participant cannot sign/resolve storage paths
  const nonParticipant = await resolver.resolveForConversation({
    userId: 'intruder',
    conversationId: 'conv-1',
    isParticipant: false,
    messages,
  });
  assert.deepEqual(nonParticipant.urlsByRef, {});
  assert.equal(signCalls.length, 0);

  const signedOut = await resolver.resolveForConversation({
    userId: null,
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.deepEqual(signedOut.urlsByRef, {});
  assert.equal(signCalls.length, 0);

  // 2. Participant resolves storage paths (deduplicated batch, old-project URL untouched)
  const [resA, resB] = await Promise.all([
    resolver.resolveForConversation({
      userId: 'u1',
      conversationId: 'conv-1',
      isParticipant: true,
      messages,
    }),
    resolver.resolveForConversation({
      userId: 'u1',
      conversationId: 'conv-1',
      isParticipant: true,
      messages,
    }),
  ]);
  assert.equal(signCalls.length, 1);
  assert.deepEqual(signCalls[0].sort(), ['u1/chat/v1.webm', 'u2/chat/cur-legacy.jpg', 'u2/chat/p1.jpg']);
  assert.ok(resA.urlsByRef['u2/chat/p1.jpg'].includes('/object/sign/chat-media/u2/chat/p1.jpg?token='));
  assert.ok(resA.urlsByRef[legacyCurUrl].includes('/object/sign/chat-media/u2/chat/cur-legacy.jpg?token='));
  assert.equal(resA.urlsByRef[oldUrl], oldUrl);
  assert.deepEqual(resA.legacyMigrationRefs, [oldUrl]);
  assert.equal(resB.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);

  // 3. Repeated call within validity window uses cache without extra signBatch calls
  fakeNow += 10 * 60 * 1000; // +10 min
  const cachedRes = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, 1);
  assert.equal(cachedRes.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);

  // 4. Within refresh buffer (< 5 min remaining) -> automatically re-signs with fresh token
  fakeNow += 46 * 60 * 1000; // total +56 min -> inside 5-min refresh buffer
  const refreshedRes = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, 2);
  assert.notEqual(refreshedRes.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);

  // 5. Manual invalidation refreshes only the invalidated ref
  resolver.invalidateRef('u1', 'conv-1', 'u1/chat/v1.webm');
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, 3);
  assert.deepEqual(signCalls[2], ['u1/chat/v1.webm']);

  // 6. Leaving or losing conversation access evicts cached signed URLs immediately
  assert.equal(resolver.hasCachedEntry('u1', 'conv-1', 'u2/chat/p1.jpg'), true);
  resolver.pruneConversations('u1', []);
  assert.equal(resolver.hasCachedEntry('u1', 'conv-1', 'u2/chat/p1.jpg'), false);
  assert.equal(resolver.getCacheSize(), 0);

  // 7. Re-populating and then switching user evicts previous user's cache
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.ok(resolver.getCacheSize() > 0);
  resolver.pruneUser('u2');
  assert.equal(resolver.hasCachedEntry('u1', 'conv-1', 'u2/chat/p1.jpg'), false);
  assert.equal(resolver.getCacheSize(), 0);
});

test('parseSignedUrlExpiryMs reads JWT exp claim safely', () => {
  const expSec = 1_800_000_000;
  const jwt = makeJwtWithExp(expSec);
  const url = `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/u1/chat/a.jpg?token=${jwt}`;
  assert.equal(parseSignedUrlExpiryMs(url, expSec * 1000 + 60_000), expSec * 1000);
  assert.equal(parseSignedUrlExpiryMs('https://example.com/a.jpg', 999_999), 999_999);
});

test('frontend chat-media wiring preserves privacy invariants and leaves non-chat buckets untouched', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const socialsCloud = read('src/lib/socialsCloud.ts');
  const useSocialsCloud = read('src/lib/useSocialsCloud.ts');
  const socialsTab = read('src/components/SocialsTab.tsx');
  const videoPlayer = read('src/components/VideoMessagePlayer.tsx');
  const audioPlayer = read('src/components/AudioMessagePlayer.tsx');

  // Chat uploads store storage paths, never public URLs, and enforce upsert: false under <authUserId>/chat/
  assert.ok(!socialsCloud.includes('getPublicUrl'), 'socialsCloud.ts must not use getPublicUrl');
  assert.ok(socialsCloud.includes('upsert: false'));
  assert.ok(socialsCloud.includes("'x-upsert', 'false'"));
  assert.ok(socialsCloud.includes('`${authUserId}/chat/'));
  assert.ok(socialsCloud.includes("event: '*', schema: 'public', table: 'conversation_members'"));
  assert.ok(socialsCloud.includes('uploadChatMedia'));
  assert.ok(socialsCloud.includes('uploadChatMediaWithProgress'));

  // Cache eviction on user/conversation change
  assert.ok(useSocialsCloud.includes('chatMediaResolver.pruneUser'));
  assert.ok(useSocialsCloud.includes('chatMediaResolver.pruneConversations'));

  // UI renders signed URLs through resolver & forwards canonical storage paths
  assert.ok(socialsTab.includes('chatMediaResolver.resolveForConversation'));
  assert.ok(socialsTab.includes('getDisplayMediaState'));
  assert.ok(socialsTab.includes('getMessageCanonicalPhotoRefs'));
  assert.ok(socialsTab.includes('getMessageCanonicalSingleRef'));
  assert.ok(!socialsTab.includes('getPublicUrl'));

  // Players support loading skeletons and expired-URL refresh
  assert.ok(videoPlayer.includes('onRefreshUrl'));
  assert.ok(videoPlayer.includes('isLoading'));
  assert.ok(audioPlayer.includes('onRefreshUrl'));
  assert.ok(audioPlayer.includes('isLoading'));

  // No service role credentials anywhere in src/
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((ent) => {
      const p = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(p) : [p];
    });
  for (const file of walk('src')) {
    const content = read(file);
    assert.ok(!/service_role/i.test(content), `service_role found in ${file}`);
  }

  // Non-chat buckets untouched (spot media, host videos, hangouts, asks)
  assert.ok(read('src/lib/cloudSync.ts').includes('getPublicUrl'));
  assert.ok(read('src/lib/hostVideos.ts').includes('getPublicUrl'));
  assert.ok(read('src/lib/hangouts.ts').includes('getPublicUrl'));
  assert.ok(read('src/lib/asks.ts').includes('getPublicUrl'));
});

test('access-denied signing failures produce failedRefs with zero public URL fallback', async () => {
  const deniedResolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    signBatch: async (paths) => ({
      items: paths.map((p) => ({
        path: p,
        signedUrl: null,
        error: 'new row violates row-level security policy',
      })),
      error: null,
    }),
  });

  const legacyPublicSameProject = `${CURRENT_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/denied.jpg`;
  const oldProjectUrl = `${OLD_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/legacy.jpg`;

  const res = await deniedResolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-denied',
    isParticipant: true,
    messages: [
      {
        id: 'm-denied',
        sender: 'them',
        text: '',
        time: '12:00',
        photos: ['u2/chat/private.jpg', legacyPublicSameProject, oldProjectUrl],
      },
    ],
  });

  // Denied current-project attachments must NEVER fall back to public URLs
  assert.equal(res.urlsByRef['u2/chat/private.jpg'], undefined);
  assert.equal(res.urlsByRef['u2/chat/denied.jpg'], undefined);
  assert.equal(res.urlsByRef[legacyPublicSameProject], undefined);
  assert.deepEqual(res.failedRefs.sort(), ['u2/chat/denied.jpg', 'u2/chat/private.jpg']);

  // Old-project URL remains preserved untouched
  assert.equal(res.urlsByRef[oldProjectUrl], oldProjectUrl);
  assert.deepEqual(res.legacyMigrationRefs, [oldProjectUrl]);
});

