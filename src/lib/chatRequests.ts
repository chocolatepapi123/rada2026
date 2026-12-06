import type { ChatConversation } from '../types.ts';

export type DirectChatRequestStatus = 'pending' | 'accepted' | 'declined';

export interface StartDirectChatResult {
  conversationId: string | null;
  status: DirectChatRequestStatus | null;
  requestFrom: string | null;
  error: string | null;
}

export const DECLINED_DM_MESSAGE = "This person isn't accepting messages from you";
export const REQUEST_SENT_LABEL = 'Request sent';
export const REQUEST_SENT_BANNER = "Request sent. They'll see your message when they accept.";

/**
 * Normalizes PostgREST RPC output for `start_direct_chat` (which may arrive as
 * either `{ conversation_id, status, request_from }` or a 1-row array).
 */
export function normalizeStartDirectChatResult(
  data: any,
  rpcError?: { message?: string } | null
): StartDirectChatResult {
  if (rpcError) {
    return {
      conversationId: null,
      status: null,
      requestFrom: null,
      error: rpcError.message || 'Could not open conversation.',
    };
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.conversation_id) {
    return {
      conversationId: null,
      status: null,
      requestFrom: null,
      error: 'Could not open conversation.',
    };
  }
  const status = (row.status as DirectChatRequestStatus) || null;
  const requestFrom = (row.request_from as string | null | undefined) ?? null;
  if (status === 'declined') {
    return {
      conversationId: row.conversation_id,
      status: 'declined',
      requestFrom,
      error: DECLINED_DM_MESSAGE,
    };
  }
  return {
    conversationId: row.conversation_id,
    status,
    requestFrom,
    error: null,
  };
}

/** Incoming pending message request waiting for the current user to accept or decline. */
export function isIncomingMessageRequest(conv: ChatConversation, myUserId?: string): boolean {
  if (conv.requestStatus !== 'pending') return false;
  if (!myUserId) return false;
  return Boolean(conv.requestFrom) && conv.requestFrom !== myUserId;
}

/** Outgoing pending message request started by the current user. */
export function isSentMessageRequest(conv: ChatConversation, myUserId?: string): boolean {
  if (conv.requestStatus !== 'pending') return false;
  if (!myUserId) return false;
  return conv.requestFrom === myUserId;
}

/** True when a conversation should be excluded from the normal Chats list. */
export function isExcludedFromNormalChats(conv: ChatConversation, myUserId?: string): boolean {
  if (conv.requestStatus === 'declined') return true;
  if (conv.requestStatus === 'pending') {
    return !isSentMessageRequest(conv, myUserId);
  }
  return false;
}

/** Surface server error messages directly while keeping network failures friendly. */
export function formatChatSendError(err: string): string {
  const msg = String(err || '').trim();
  if (!msg) return "Couldn't send that. Please check your connection and try again.";
  if (/^(failed to fetch|networkerror|network request failed|load failed)$/i.test(msg)) {
    return "Couldn't send that. Please check your connection and try again.";
  }
  return msg;
}
