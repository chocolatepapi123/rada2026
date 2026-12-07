import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  findActiveTakedownAction,
  getTakedownTypeCandidates,
  isRpcSignatureMismatch,
  isUnsupportedContentTypeError,
  mapModerationActionRow,
  normalizeModerationKind,
  parseReportStatusTarget,
  reconcileModerationActions,
} from '../src/lib/moderation.ts';
import {
  cleanStatuses,
  mergeRemoteStatuses,
  removeModeratedStatusContent,
} from '../src/utils/statusLifecycle.ts';
import type { StatusPost } from '../src/types.ts';

test('normalizeModerationKind and getTakedownTypeCandidates scope strictly to statuses and replies', () => {
  assert.equal(normalizeModerationKind('status'), 'status');
  assert.equal(normalizeModerationKind('rada_status'), 'status');
  assert.equal(normalizeModerationKind('rada_statuses'), 'status');
  assert.equal(normalizeModerationKind('status_reply'), 'status_reply');
  assert.equal(normalizeModerationKind('rada_status_reply'), 'status_reply');
  assert.equal(normalizeModerationKind('rada_status_replies'), 'status_reply');
  assert.equal(normalizeModerationKind('reply'), 'status_reply');
  assert.equal(normalizeModerationKind('spot'), null);
  assert.equal(normalizeModerationKind('profile'), null);
  assert.equal(normalizeModerationKind(''), null);

  assert.deepEqual(getTakedownTypeCandidates('status'), ['rada_status', 'status', 'rada_statuses']);
  assert.deepEqual(getTakedownTypeCandidates('status_reply'), [
    'rada_status_reply',
    'status_reply',
    'rada_status_replies',
  ]);
});

test('parseReportStatusTarget handles status/reply contexts, prefixed IDs, and ignores unrelated contexts', () => {
  assert.deepEqual(parseReportStatusTarget('status', 'st-101'), { kind: 'status', id: 'st-101' });
  assert.deepEqual(parseReportStatusTarget('rada_status', 'st-102'), { kind: 'status', id: 'st-102' });
  assert.deepEqual(parseReportStatusTarget('status_reply', 'rep-1'), { kind: 'status_reply', id: 'rep-1' });
  assert.deepEqual(parseReportStatusTarget('status', 'reply:rep-2'), { kind: 'status_reply', id: 'rep-2' });
  assert.deepEqual(parseReportStatusTarget('rada_status_reply', 'status:st-9'), { kind: 'status', id: 'st-9' });

  assert.equal(parseReportStatusTarget('status', ''), null);
  assert.equal(parseReportStatusTarget('status', null), null);
  assert.equal(parseReportStatusTarget('profile', 'user-1'), null);
  assert.equal(parseReportStatusTarget('chat', 'conv-1'), null);
  assert.equal(parseReportStatusTarget('outing', 'out-1'), null);
});

test('RPC error helpers distinguish signature mismatch and invalid type from authorization errors', () => {
  assert.equal(isRpcSignatureMismatch({ code: 'PGRST202', message: 'not found' }), true);
  assert.equal(
    isRpcSignatureMismatch({ message: 'Could not find the function public.admin_takedown_content' }),
    true
  );
  assert.equal(isRpcSignatureMismatch({ code: '42501', message: 'Admin only' }), false);

  assert.equal(isUnsupportedContentTypeError({ code: '23514', message: 'violates type check constraint' }), true);
  assert.equal(isUnsupportedContentTypeError({ message: 'Unsupported content type: foo' }), true);
  assert.equal(isUnsupportedContentTypeError({ code: '42501', message: 'Admin only' }), false);
  assert.equal(isUnsupportedContentTypeError({ message: 'Not authorized' }), false);
  assert.equal(isUnsupportedContentTypeError({ message: 'Permission denied for type status' }), false);
});

test('reconcileModerationActions tracks in-place restores, append-only restore rows, and live content state', () => {
  const row1 = mapModerationActionRow({
    id: 'act-1',
    target_type: 'rada_status',
    target_id: 'st-1',
    action: 'takedown',
    reason: 'Spam',
    created_at: '2026-12-06T10:00:00Z',
  });
  const row2 = mapModerationActionRow({
    id: 'act-2',
    target_type: 'rada_status_reply',
    target_id: 'rep-1',
    action: 'takedown',
    reason: 'Harassment',
    created_at: '2026-12-06T11:00:00Z',
  });
  const restoreRow = mapModerationActionRow({
    id: 'act-3',
    target_type: 'rada_status_reply',
    target_id: 'rep-1',
    action: 'restore',
    parent_action_id: 'act-2',
    created_at: '2026-12-06T12:00:00Z',
  });
  const inPlaceRestored = mapModerationActionRow({
    id: 'act-4',
    target_type: 'status',
    target_id: 'st-2',
    action: 'takedown',
    reason: 'Off-topic',
    restored_at: '2026-12-06T12:30:00Z',
    created_at: '2026-12-06T09:00:00Z',
  });

  assert.equal(row1.isActive, true);
  assert.equal(row2.isActive, true);
  assert.equal(restoreRow.isActive, false);
  assert.equal(inPlaceRestored.isActive, false);

  const reconciled = reconcileModerationActions([row1, row2, restoreRow, inPlaceRestored], {
    status: new Set(['st-1']),
    status_reply: new Set(),
  });

  assert.ok(findActiveTakedownAction(reconciled, 'status', 'st-1'));
  assert.equal(findActiveTakedownAction(reconciled, 'status_reply', 'rep-1'), undefined);
  assert.equal(findActiveTakedownAction(reconciled, 'status', 'st-2'), undefined);

  // If DB row is already unhidden (missing from hiddenIds), active flag clears cleanly
  const reconciledUnhidden = reconcileModerationActions([row1], {
    status: new Set(),
    status_reply: new Set(),
  });
  assert.equal(findActiveTakedownAction(reconciledUnhidden, 'status', 'st-1'), undefined);
});

test('status lifecycle helpers strip hidden statuses and replies from feed and merged local state', () => {
  const now = Date.now();
  const freshIso = new Date(now - 5 * 60 * 1000).toISOString();

  const visibleStatus: StatusPost = {
    id: 'st-live',
    userId: 'u1',
    createdAt: freshIso,
    author: 'Amani',
    handle: '@amani',
    avatar: '',
    timeAgo: '5m ago',
    text: 'At Alchemist',
    replies: [
      { id: 'rep-live', author: 'Zuri', handle: '@zuri', avatar: '', timeAgo: '2m ago', text: 'Coming through' },
      {
        id: 'rep-hidden',
        author: 'Troll',
        handle: '@troll',
        avatar: '',
        timeAgo: '1m ago',
        text: 'Hidden reply',
        hiddenAt: freshIso,
      },
    ],
  };

  const hiddenStatus: StatusPost = {
    id: 'st-hidden',
    userId: 'u2',
    createdAt: freshIso,
    author: 'Spammer',
    handle: '@spam',
    avatar: '',
    timeAgo: '3m ago',
    text: 'Hidden post',
    hiddenAt: freshIso,
    replies: [],
  };

  const cleaned = cleanStatuses([visibleStatus, hiddenStatus], now);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].id, 'st-live');
  assert.deepEqual(
    cleaned[0].replies?.map((r) => r.id),
    ['rep-live']
  );

  // Instant takedown removal for a status or reply
  const afterReplyRemoval = removeModeratedStatusContent(cleaned, { kind: 'status_reply', id: 'rep-live' });
  assert.equal(afterReplyRemoval[0].replies?.length, 0);

  const afterStatusRemoval = removeModeratedStatusContent(cleaned, { kind: 'status', id: 'st-live' });
  assert.equal(afterStatusRemoval.length, 0);

  // Stale local status does not reappear after remote fetch omits hidden item
  const merged = mergeRemoteStatuses([cleaned[0]], [visibleStatus, hiddenStatus], []);
  assert.deepEqual(
    merged.map((s) => s.id),
    ['st-live']
  );
});

test('source wiring uses moderation RPCs, filters hidden_at in feed, never deletes storage files, and wires App/Admin', () => {
  const moderationSrc = readFileSync(new URL('../src/lib/moderation.ts', import.meta.url), 'utf8');
  const cloudSyncSrc = readFileSync(new URL('../src/lib/cloudSync.ts', import.meta.url), 'utf8');
  const reportsPanelSrc = readFileSync(new URL('../src/components/AdminReportsPanel.tsx', import.meta.url), 'utf8');
  const adminModalSrc = readFileSync(new URL('../src/components/AdminDashboardModal.tsx', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

  assert.match(moderationSrc, /rpc\('admin_takedown_content'/);
  assert.match(moderationSrc, /rpc\('admin_restore_content'/);
  assert.equal(moderationSrc.includes('.storage'), false);
  assert.equal(moderationSrc.includes('.remove('), false);

  assert.match(cloudSyncSrc, /from\('rada_statuses'\)[\s\S]*?\.is\('hidden_at', null\)/);
  assert.match(cloudSyncSrc, /from\('rada_status_replies'\)[\s\S]*?\.is\('hidden_at', null\)/);

  assert.match(reportsPanelSrc, /adminTakedownStatusContent/);
  assert.match(reportsPanelSrc, /adminRestoreStatusContent/);
  assert.match(reportsPanelSrc, /onContentModerated/);

  assert.match(adminModalSrc, /<AdminReportsPanel[\s\S]*?onContentModerated=\{onContentModerated\}/);
  assert.match(appSrc, /removeModeratedStatusContent/);
  assert.match(appSrc, /onContentModerated=\{handleContentModerated\}/);
});
