import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, ShieldOff } from 'lucide-react';
import {
  fetchBlockedUsers,
  onBlockedChanged,
  unblockUser,
  type BlockedUserProfile,
} from '../lib/safety';
import type { ToastOptions } from './Toast.tsx';

interface BlockedUsersSectionProps {
  showToast?: (msg: string, options?: ToastOptions) => void;
  compact?: boolean;
}

export const BlockedUsersSection: React.FC<BlockedUsersSectionProps> = ({
  showToast,
  compact = false,
}) => {
  const [users, setUsers] = useState<BlockedUserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchBlockedUsers();
    setUsers(res.users);
    setError(res.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    return onBlockedChanged(() => {
      void load();
    });
  }, [load]);

  const handleUnblock = async (user: BlockedUserProfile) => {
    setUnblockingId(user.id);
    const res = await unblockUser(user.id);
    setUnblockingId(null);
    if (!res.ok) {
      const msg = res.error || 'Could not unblock this account. Try again.';
      setError(msg);
      showToast?.(msg, { type: 'error' } as any);
      return;
    }
    setUsers((prev) => prev.filter((u) => u.id !== user.id));
    showToast?.(`${user.handle} unblocked.`);
  };

  const pad = compact ? 'px-3 pb-3 pt-1' : 'p-4';

  if (loading && users.length === 0) {
    return (
      <div className={`${pad} flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400`}>
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        <span>Loading blocked accounts…</span>
      </div>
    );
  }

  if (error && users.length === 0) {
    return (
      <div className={`${pad} flex items-center justify-between gap-3 text-xs`}>
        <p className="text-red-600 dark:text-red-400 font-medium">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-white/10 text-slate-700 dark:text-slate-200 font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  if (users.length === 0) {
    return (
      <div className={`${pad} flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400`}>
        <ShieldOff className="w-3.5 h-3.5 shrink-0 opacity-70" />
        <span>You haven&apos;t blocked any accounts.</span>
      </div>
    );
  }

  return (
    <div className={`${pad} space-y-2`}>
      {error && (
        <p className="text-[11px] font-semibold text-red-600 dark:text-red-400">{error}</p>
      )}
      <div className="divide-y divide-slate-200/70 dark:divide-white/10">
        {users.map((u) => {
          const initial = u.handle.replace(/^@/, '').charAt(0).toUpperCase() || '?';
          const busy = unblockingId === u.id;
          return (
            <div key={u.id} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {u.avatar ? (
                  <img
                    src={u.avatar}
                    alt={u.handle}
                    className="w-8 h-8 rounded-full object-cover shrink-0 bg-slate-200 dark:bg-slate-800"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-white/10 text-slate-600 dark:text-slate-300 flex items-center justify-center text-xs font-black shrink-0">
                    {initial}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {u.handle}
                  </p>
                  {u.displayName && u.username && u.displayName.toLowerCase() !== u.username.toLowerCase() && (
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                      {u.displayName}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleUnblock(u)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 shrink-0"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>{busy ? 'Unblocking…' : 'Unblock'}</span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
