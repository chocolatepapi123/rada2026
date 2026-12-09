import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { ChatMessage } from '../src/types.ts';
import {
  CHAT_MEDIA_AUDIO_VIDEO_TTL_SECONDS,
  CHAT_MEDIA_IMAGE_TTL_SECONDS,
  CHAT_MEDIA_REFRESH_BUFFER_MS,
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

test('createChatMediaResolver enforces participant access, groups 300s/900s TTLs, caches, refreshes 60s before expiry, and evicts on removal', async () => {
  assert.equal(CHAT_MEDIA_IMAGE_TTL_SECONDS, 300);
  assert.equal(CHAT_MEDIA_AUDIO_VIDEO_TTL_SECONDS, 900);
  assert.equal(CHAT_MEDIA_REFRESH_BUFFER_MS, 60_000);

  let fakeNow = 1_700_000_000_000;
  let signCalls: Array<{ paths: string[]; expiresIn: number }> = [];
  let tokenVersion = 0;

  const resolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    now: () => fakeNow,
    signBatch: async (paths, expiresIn) => {
      signCalls.push({ paths: [...paths], expiresIn });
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

  // 2. Participant resolves storage paths grouped by 300s (images) & 900s (voice/audio/video), deduplicated concurrently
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
  assert.equal(signCalls.length, 2);
  const imgCall = signCalls.find((c) => c.expiresIn === 300);
  const avCall = signCalls.find((c) => c.expiresIn === 900);
  assert.ok(imgCall, 'Expected image batch with 300s TTL');
  assert.ok(avCall, 'Expected audio/video batch with 900s TTL');
  assert.deepEqual(imgCall.paths.sort(), ['u2/chat/cur-legacy.jpg', 'u2/chat/p1.jpg']);
  assert.deepEqual(avCall.paths, ['u1/chat/v1.webm']);
  assert.ok(resA.urlsByRef['u2/chat/p1.jpg'].includes('/object/sign/chat-media/u2/chat/p1.jpg?token='));
  assert.ok(resA.urlsByRef[legacyCurUrl].includes('/object/sign/chat-media/u2/chat/cur-legacy.jpg?token='));
  assert.equal(resA.urlsByRef[oldUrl], oldUrl);
  assert.deepEqual(resA.legacyMigrationRefs, [oldUrl]);
  assert.equal(resB.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);

  // 3. At +239s (61s before image expiry): both image and voice note stay valid from cache
  fakeNow += 239 * 1000;
  const cachedRes = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, 2);
  assert.equal(cachedRes.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);
  assert.equal(cachedRes.urlsByRef['u1/chat/v1.webm'], resA.urlsByRef['u1/chat/v1.webm']);

  // 4. At +241s (59s before 300s image expiry): ONLY images refresh (at 300s); voice note (900s) remains cached!
  fakeNow += 2 * 1000;
  const imgRefreshedRes = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, 3);
  assert.equal(signCalls[2].expiresIn, 300);
  assert.deepEqual(signCalls[2].paths.sort(), ['u2/chat/cur-legacy.jpg', 'u2/chat/p1.jpg']);
  assert.notEqual(imgRefreshedRes.urlsByRef['u2/chat/p1.jpg'], resA.urlsByRef['u2/chat/p1.jpg']);
  assert.equal(imgRefreshedRes.urlsByRef['u1/chat/v1.webm'], resA.urlsByRef['u1/chat/v1.webm']);

  // 5. At +841s total (59s before 900s voice note expiry): voice note refreshes with 900s
  fakeNow += 600 * 1000; // +600s -> images also expired at +541s, so both groups refresh here
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  const avRefreshCall = signCalls.slice(3).find((c) => c.expiresIn === 900);
  assert.ok(avRefreshCall);
  assert.deepEqual(avRefreshCall.paths, ['u1/chat/v1.webm']);

  // 6. Manual invalidation refreshes only the invalidated ref with its proper TTL
  const countBeforeInv = signCalls.length;
  resolver.invalidateRef('u1', 'conv-1', 'u1/chat/v1.webm');
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-1',
    isParticipant: true,
    messages,
  });
  assert.equal(signCalls.length, countBeforeInv + 1);
  assert.equal(signCalls[countBeforeInv].expiresIn, 900);
  assert.deepEqual(signCalls[countBeforeInv].paths, ['u1/chat/v1.webm']);

  // 7. Leaving or losing conversation access evicts cached signed URLs immediately
  assert.equal(resolver.hasCachedEntry('u1', 'conv-1', 'u2/chat/p1.jpg'), true);
  resolver.pruneConversations('u1', []);
  assert.equal(resolver.hasCachedEntry('u1', 'conv-1', 'u2/chat/p1.jpg'), false);
  assert.equal(resolver.getCacheSize(), 0);

  // 8. Re-populating and then switching user evicts previous user's cache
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

test('mixed media types classify accurately, group by expiry, and shared paths use shortest applicable expiry', async () => {
  let fakeNow = 1_700_100_000_000;
  const signCalls: Array<{ paths: string[]; expiresIn: number }> = [];

  const resolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    now: () => fakeNow,
    signBatch: async (paths, expiresIn) => {
      signCalls.push({ paths: [...paths], expiresIn });
      const expSec = Math.floor(fakeNow / 1000) + expiresIn;
      const token = makeJwtWithExp(expSec);
      return {
        items: paths.map((p) => ({
          path: p,
          signedUrl: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/${p}?token=${token}`,
          error: null,
        })),
        error: null,
      };
    },
  });

  // Include all media message structures, including legacy { url } photo rows via rowToMessage and un-extensioned media
  const legacySingleUrlPhoto = rowToMessage(
    {
      id: 'm-legacy-photo',
      conversation_id: 'conv-mix',
      sender_id: 'u2',
      kind: 'photo',
      content: '',
      created_at: '2026-12-09T02:00:00.000Z',
      media: { url: `${CURRENT_SUPABASE}/storage/v1/object/public/chat-media/u2/chat/legacy-single.bin` },
    },
    'u1'
  );
  const voiceMsg: ChatMessage = {
    id: 'm-voice',
    sender: 'me',
    text: 'Voice note',
    time: '10:00',
    audioUrl: 'u1/chat/voice-note.bin',
    media: { path: 'u1/chat/voice-note.bin', duration: 8 },
  };
  const audioMsg = rowToMessage(
    {
      id: 'm-audio',
      conversation_id: 'conv-mix',
      sender_id: 'u2',
      kind: 'audio',
      content: 'Audio',
      created_at: '2026-12-09T02:01:00.000Z',
      media: { url: 'u2/chat/audio-track.bin', duration: 22 },
    },
    'u1'
  );
  const videoMsg: ChatMessage = {
    id: 'm-video',
    sender: 'them',
    text: 'Video',
    time: '10:02',
    videoUrl: 'u2/chat/clip.mp4',
    media: { url: 'u2/chat/clip.mp4', duration: 15 },
  };
  const videoNoteMsg: ChatMessage = {
    id: 'm-vnote',
    sender: 'me',
    text: 'Video note',
    time: '10:03',
    videoNoteUrl: 'u1/chat/circle-note.webm',
    media: { path: 'u1/chat/circle-note.webm', duration: 6 },
  };
  // Shared path referenced by both a video message (900s) and a photo message (300s) -> must use 300s!
  const sharedAsVideo: ChatMessage = {
    id: 'm-shared-vid',
    sender: 'me',
    text: '',
    time: '10:04',
    videoUrl: 'u1/chat/shared-asset.bin',
    media: { path: 'u1/chat/shared-asset.bin', duration: 4 },
  };
  const sharedAsPhoto: ChatMessage = {
    id: 'm-shared-img',
    sender: 'me',
    text: '',
    time: '10:05',
    photos: ['u1/chat/shared-asset.bin'],
    media: { photos: ['u1/chat/shared-asset.bin'] },
  };

  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-mix',
    isParticipant: true,
    messages: [
      legacySingleUrlPhoto,
      voiceMsg,
      audioMsg,
      videoMsg,
      videoNoteMsg,
      sharedAsVideo,
      sharedAsPhoto,
    ],
  });

  assert.equal(signCalls.length, 2);
  const imgBatch = signCalls.find((c) => c.expiresIn === 300)!;
  const avBatch = signCalls.find((c) => c.expiresIn === 900)!;
  assert.ok(imgBatch);
  assert.ok(avBatch);

  assert.deepEqual(imgBatch.paths.sort(), ['u1/chat/shared-asset.bin', 'u2/chat/legacy-single.bin']);
  assert.deepEqual(avBatch.paths.sort(), [
    'u1/chat/circle-note.webm',
    'u1/chat/voice-note.bin',
    'u2/chat/audio-track.bin',
    'u2/chat/clip.mp4',
  ]);
  // Ensure no path was signed twice across both groups
  assert.ok(!avBatch.paths.includes('u1/chat/shared-asset.bin'));
});

test('actual JWT exp claim drives refresh timing even when shorter than requested TTL, and expired URLs refresh cleanly', async () => {
  let fakeNow = 1_700_200_000_000;
  let calls = 0;

  const resolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    now: () => fakeNow,
    signBatch: async (paths) => {
      calls += 1;
      // Server issues a shorter 180s token despite client asking for 300s/900s
      const expSec = Math.floor(fakeNow / 1000) + 180;
      const token = makeJwtWithExp(expSec);
      return {
        items: paths.map((p) => ({
          path: p,
          signedUrl: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/${p}?token=${token}&c=${calls}`,
          error: null,
        })),
        error: null,
      };
    },
  });

  const msgs: ChatMessage[] = [
    { id: 'm1', sender: 'me', text: '', time: '10:00', photos: ['u1/chat/short.jpg'] },
  ];

  const first = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-jwt',
    isParticipant: true,
    messages: msgs,
  });
  assert.equal(calls, 1);
  // 180s expiry with 60s buffer -> nextRefreshAtMs should be at +120s
  assert.equal(first.nextRefreshAtMs, fakeNow + 120_000);

  // At +119s: still valid, reused from cache
  fakeNow += 119_000;
  const cached = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-jwt',
    isParticipant: true,
    messages: msgs,
  });
  assert.equal(calls, 1);
  assert.equal(cached.urlsByRef['u1/chat/short.jpg'], first.urlsByRef['u1/chat/short.jpg']);

  // At +121s (within 60s of 180s JWT exp) or after expiry: refreshed
  fakeNow += 2_000;
  const refreshed = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-jwt',
    isParticipant: true,
    messages: msgs,
  });
  assert.equal(calls, 2);
  assert.notEqual(refreshed.urlsByRef['u1/chat/short.jpg'], first.urlsByRef['u1/chat/short.jpg']);

  // Forced refresh after simulated expired URL playback error
  fakeNow += 5_000;
  resolver.invalidateRef('u1', 'conv-jwt', 'u1/chat/short.jpg');
  const forced = await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-jwt',
    isParticipant: true,
    messages: msgs,
    forceRefreshRefs: ['u1/chat/short.jpg'],
  });
  assert.equal(calls, 3);
  assert.notEqual(forced.urlsByRef['u1/chat/short.jpg'], refreshed.urlsByRef['u1/chat/short.jpg']);
});

test('previously cached 900s path tightens refresh window when also referenced by a 300s photo message', async () => {
  let fakeNow = 1_700_300_000_000;
  const signCalls: Array<{ paths: string[]; expiresIn: number }> = [];

  const resolver = createChatMediaResolver({
    getCurrentSupabaseUrl: () => CURRENT_SUPABASE,
    now: () => fakeNow,
    signBatch: async (paths, expiresIn) => {
      signCalls.push({ paths: [...paths], expiresIn });
      const expSec = Math.floor(fakeNow / 1000) + expiresIn;
      const token = makeJwtWithExp(expSec);
      return {
        items: paths.map((p) => ({
          path: p,
          signedUrl: `${CURRENT_SUPABASE}/storage/v1/object/sign/chat-media/${p}?token=${token}&ttl=${expiresIn}`,
          error: null,
        })),
        error: null,
      };
    },
  });

  const videoOnly: ChatMessage[] = [
    { id: 'v1', sender: 'me', text: '', time: '10:00', videoUrl: 'u1/chat/shared.bin' },
  ];
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-tighten',
    isParticipant: true,
    messages: videoOnly,
  });
  assert.equal(signCalls.length, 1);
  assert.equal(signCalls[0].expiresIn, 900);

  // At +245s (past 300s - 60s window), add a photo message using the same path -> must re-sign at 300s
  fakeNow += 245_000;
  const videoAndPhoto: ChatMessage[] = [
    ...videoOnly,
    { id: 'p1', sender: 'me', text: '', time: '10:04', photos: ['u1/chat/shared.bin'] },
  ];
  await resolver.resolveForConversation({
    userId: 'u1',
    conversationId: 'conv-tighten',
    isParticipant: true,
    messages: videoAndPhoto,
  });
  assert.equal(signCalls.length, 2);
  assert.equal(signCalls[1].expiresIn, 300);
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

  // Players & photo view support loading skeletons, single expired-URL retry (no endless loops), and retry placeholders
  assert.ok(videoPlayer.includes('onRefreshUrl'));
  assert.ok(videoPlayer.includes('isLoading'));
  assert.ok(videoPlayer.includes('autoRetryCountRef.current < 1'));
  assert.ok(audioPlayer.includes('onRefreshUrl'));
  assert.ok(audioPlayer.includes('isLoading'));
  assert.ok(audioPlayer.includes('autoRetryCountRef.current < 1'));
  assert.ok(socialsTab.includes('autoRetryExhaustedRef'));
  assert.ok(socialsTab.includes('clearAutoRetry'));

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

