import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DECLINED_DM_MESSAGE,
  REQUEST_SENT_BANNER,
  formatChatSendError,
  isExcludedFromNormalChats,
  isIncomingMessageRequest,
  isSentMessageRequest,
  normalizeStartDirectChatResult,
} from '../src/lib/chatRequests.ts';
import type { ChatConversation } from '../src/types.ts';

const baseConv = (overrides: Partial<ChatConversation> = {}): ChatConversation => ({
  id: 'conv-1',
  name: '@amani',
  avatar: 'https://example.com/a.jpg',
  type: 'direct',
  lastMessage: 'Hey there',
  messages: [],
  requestStatus: null,
  requestFrom: null,
  ...overrides,
});

test('normalizeStartDirectChatResult handles object, 1-row array, declined, and errors', () => {
  assert.deepEqual(
    normalizeStartDirectChatResult({ conversation_id: 'c1', status: 'pending', request_from: 'u1' }),
    { conversationId: 'c1', status: 'pending', requestFrom: 'u1', error: null }
  );

  assert.deepEqual(
    normalizeStartDirectChatResult([{ conversation_id: 'c2', status: 'accepted', request_from: 'u2' }]),
    { conversationId: 'c2', status: 'accepted', requestFrom: 'u2', error: null }
  );

  assert.deepEqual(
    normalizeStartDirectChatResult({ conversation_id: 'c3', status: 'declined', request_from: 'u1' }),
    { conversationId: 'c3', status: 'declined', requestFrom: 'u1', error: DECLINED_DM_MESSAGE }
  );

  assert.deepEqual(
    normalizeStartDirectChatResult(null, { message: 'RPC failed' }),
    { conversationId: null, status: null, requestFrom: null, error: 'RPC failed' }
  );
});

test('incoming, sent, and excluded conversation filters classify chats accurately', () => {
  const me = 'user-me';
  const other = 'user-other';

  const normal = baseConv({ id: 'normal', requestStatus: null, requestFrom: null });
  const accepted = baseConv({ id: 'accepted', requestStatus: 'accepted', requestFrom: other });
  const incoming = baseConv({ id: 'incoming', requestStatus: 'pending', requestFrom: other });
  const sent = baseConv({ id: 'sent', requestStatus: 'pending', requestFrom: me });
  const declined = baseConv({ id: 'declined', requestStatus: 'declined', requestFrom: me });

  assert.equal(isIncomingMessageRequest(incoming, me), true);
  assert.equal(isIncomingMessageRequest(sent, me), false);
  assert.equal(isIncomingMessageRequest(normal, me), false);

  assert.equal(isSentMessageRequest(sent, me), true);
  assert.equal(isSentMessageRequest(incoming, me), false);
  assert.equal(isSentMessageRequest(declined, me), false);

  assert.equal(isExcludedFromNormalChats(normal, me), false);
  assert.equal(isExcludedFromNormalChats(accepted, me), false);
  assert.equal(isExcludedFromNormalChats(sent, me), false);
  assert.equal(isExcludedFromNormalChats(incoming, me), true);
  assert.equal(isExcludedFromNormalChats(declined, me), true);
});

test('formatChatSendError preserves server error messages verbatim', () => {
  assert.equal(
    formatChatSendError('You can send up to 3 messages until they accept your request.'),
    'You can send up to 3 messages until they accept your request.'
  );
  assert.equal(
    formatChatSendError('Failed to fetch'),
    "Couldn't send that. Please check your connection and try again."
  );
});

test('source wiring uses start_direct_chat and respond_message_request and removes old error', () => {
  const socialsCloud = readFileSync(new URL('../src/lib/socialsCloud.ts', import.meta.url), 'utf8');
  const useSocials = readFileSync(new URL('../src/lib/useSocialsCloud.ts', import.meta.url), 'utf8');
  const socialsTab = readFileSync(new URL('../src/components/SocialsTab.tsx', import.meta.url), 'utf8');

  assert.match(socialsCloud, /rpc\('start_direct_chat'/);
  assert.match(socialsCloud, /rpc\('respond_message_request'/);
  assert.equal(useSocials.includes('Could not start a direct chat right now'), false);
  assert.ok(DECLINED_DM_MESSAGE === "This person isn't accepting messages from you");
  assert.ok(REQUEST_SENT_BANNER === "Request sent. They'll see your message when they accept.");
  assert.match(socialsTab, /REQUEST_SENT_BANNER/);
  assert.match(socialsTab, /View profile/);
});
