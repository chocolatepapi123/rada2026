import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { ChatConversation, ChatMessage } from '../src/types.ts';
import { formatChatSendError } from '../src/lib/chatRequests.ts';
import {
  applyOptimisticMessage,
  rollbackOptimisticMessage,
  type OptimisticRollbackSnapshot,
} from '../src/lib/useSocialsCloud.ts';

function makeConv(overrides: Partial<ChatConversation> & { lastMessageAt?: string } = {}): ChatConversation {
  return {
    id: 'dm-1',
    name: '@member',
    avatar: '',
    type: 'direct',
    lastMessage: 'Previous message',
    messages: [
      {
        id: 'm-1',
        sender: 'them',
        text: 'Previous message',
        time: '10:00',
        createdAt: '2026-12-08T10:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

test('formatChatSendError surfaces exact server block message while keeping network failures friendly', () => {
  assert.equal(formatChatSendError('You cannot message this member'), 'You cannot message this member');
  assert.equal(
    formatChatSendError('Failed to fetch'),
    "Couldn't send that. Please check your connection and try again."
  );
  assert.equal(
    formatChatSendError(''),
    "Couldn't send that. Please check your connection and try again."
  );
});

test('rollbackOptimisticMessage removes failed text, photo, and media optimistic messages and restores lastMessage/lastMessageAt', () => {
  const snapshots = new Map<string, OptimisticRollbackSnapshot>();
  const prevAt = '2026-12-08T10:00:00.000Z';
  const dm = makeConv({ lastMessageAt: prevAt });
  const grp = makeConv({
    id: 'grp-1',
    type: 'group',
    name: 'Weekend Crew',
    lastMessage: 'Meet at 7',
    messages: [{ id: 'g-1', sender: 'me', text: 'Meet at 7', time: '09:00', createdAt: '2026-12-08T09:00:00.000Z' }],
  });

  // 1. Text message optimistic append + rollback
  const optText: ChatMessage & { pending?: boolean } = {
    id: 'tmp-text',
    sender: 'me',
    text: 'Blocked text attempt',
    time: '10:05',
    createdAt: '2026-12-08T10:05:00.000Z',
    pending: true,
  };
  let list = applyOptimisticMessage([dm, grp], 'dm-1', optText, 'Blocked text attempt', snapshots);
  assert.equal(list[0].id, 'dm-1');
  assert.equal(list[0].messages.length, 2);
  assert.equal(list[0].lastMessage, 'Blocked text attempt');

  list = rollbackOptimisticMessage(list, 'dm-1', 'tmp-text', snapshots.get('tmp-text'));
  const dmAfterText = list.find(c => c.id === 'dm-1')!;
  assert.equal(dmAfterText.messages.length, 1);
  assert.ok(!dmAfterText.messages.some(m => m.id === 'tmp-text'));
  assert.equal(dmAfterText.lastMessage, 'Previous message');
  assert.equal((dmAfterText as any).lastMessageAt, prevAt);

  // 2. Photo message optimistic append + rollback
  const optPhoto: ChatMessage & { pending?: boolean } = {
    id: 'tmp-photo',
    sender: 'me',
    text: '',
    time: '10:06',
    createdAt: '2026-12-08T10:06:00.000Z',
    photos: ['https://cdn.example/p.jpg'],
    pending: true,
  };
  list = applyOptimisticMessage(list, 'dm-1', optPhoto, 'Photo', snapshots);
  assert.equal(list.find(c => c.id === 'dm-1')!.lastMessage, 'Photo');
  list = rollbackOptimisticMessage(list, 'dm-1', 'tmp-photo', snapshots.get('tmp-photo'));
  assert.equal(list.find(c => c.id === 'dm-1')!.messages.length, 1);
  assert.equal(list.find(c => c.id === 'dm-1')!.lastMessage, 'Previous message');

  // 3. Voice / video media message optimistic append + rollback on empty history
  const emptyDm = makeConv({ id: 'dm-empty', lastMessage: '', messages: [], lastMessageAt: '2026-12-08T08:00:00.000Z' });
  const optVoice: ChatMessage & { pending?: boolean } = {
    id: 'tmp-voice',
    sender: 'me',
    text: 'Voice note (0:04)',
    audioUrl: 'https://cdn.example/v.webm',
    audioDuration: 4,
    time: '10:07',
    createdAt: '2026-12-08T10:07:00.000Z',
    pending: true,
  };
  let emptyList = applyOptimisticMessage([emptyDm], 'dm-empty', optVoice, 'Voice note', snapshots);
  assert.equal(emptyList[0].lastMessage, 'Voice note');
  emptyList = rollbackOptimisticMessage(emptyList, 'dm-empty', 'tmp-voice', snapshots.get('tmp-voice'));
  assert.equal(emptyList[0].messages.length, 0);
  assert.equal(emptyList[0].lastMessage, '');
  assert.equal((emptyList[0] as any).lastMessageAt, '2026-12-08T08:00:00.000Z');

  // Group chat remains untouched
  const grpAfter = list.find(c => c.id === 'grp-1')!;
  assert.equal(grpAfter.lastMessage, 'Meet at 7');
  assert.equal(grpAfter.messages.length, 1);
});

test('SocialsTab, useSocialsCloud, and socialsCloud enforce consistent blocked send/edit error surfacing and rollback', () => {
  const root = process.cwd();
  const socialsTab = fs.readFileSync(path.join(root, 'src/components/SocialsTab.tsx'), 'utf8');
  const hookSrc = fs.readFileSync(path.join(root, 'src/lib/useSocialsCloud.ts'), 'utf8');
  const cloudSrc = fs.readFileSync(path.join(root, 'src/lib/socialsCloud.ts'), 'utf8');

  // Server error passed verbatim by socialsCloud
  assert.ok(cloudSrc.includes('if (error) return { row: null, error: error.message }'));

  // useSocialsCloud rolls back optimistic message + lastMessage on failure
  assert.ok(hookSrc.includes('rollbackOptimisticMessage'));
  assert.ok(hookSrc.includes('applyOptimisticMessage'));

  // SocialsTab consistently shows toast & banner on text, photo, media, edit, forward, and date invite failures
  assert.ok(socialsTab.includes('firstErr'));
  assert.ok(socialsTab.includes("const err = await onEditMessage(activeChat.id, targetId, trimmed)"));
  const toastMatches = socialsTab.match(/showToast\(msg,\s*\{\s*type:\s*'error'\s*\}\)/g) || [];
  assert.ok(toastMatches.length >= 6);
});
