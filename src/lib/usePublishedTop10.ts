/**
 * Shared React hooks for reading published weekly Top 10 rankings and
 * aggregated auto-ranking engagement signals across public-facing views.
 */
import { useEffect, useState } from 'react';
import {
  fetchAllPublishedTop10ForWeek,
  fetchTop10AutoSignals,
  invalidatePublishedTop10Cache,
  nairobiWeekStart,
  scopeIdOf,
  type RankingScopeType,
  type RankingWeekRecord,
  type Top10AutoSignals,
} from './topTenRankings.ts';

export const TOP10_UPDATED_EVENT = 'rada-top10-updated';

export function emitTop10Updated(): void {
  invalidatePublishedTop10Cache();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TOP10_UPDATED_EVENT));
  }
}

export function usePublishedTop10Map(weekStart?: string): {
  map: Map<string, RankingWeekRecord>;
  weekStart: string;
  loading: boolean;
} {
  const wk = weekStart || nairobiWeekStart();
  const [map, setMap] = useState<Map<string, RankingWeekRecord>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const onUpdate = () => setTick((t) => t + 1);
    if (typeof window !== 'undefined') {
      window.addEventListener(TOP10_UPDATED_EVENT, onUpdate);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(TOP10_UPDATED_EVENT, onUpdate);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchAllPublishedTop10ForWeek(wk, tick > 0)
      .then((res) => {
        if (!cancelled) setMap(res);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [wk, tick]);

  return { map, weekStart: wk, loading };
}

export function usePublishedTop10(
  scopeType: RankingScopeType,
  scopeKey = 'all',
  weekStart?: string,
): RankingWeekRecord | null {
  const { map } = usePublishedTop10Map(weekStart);
  return map.get(scopeIdOf(scopeType, scopeKey)) ?? null;
}

export function useTop10AutoSignals(weekStart?: string): Top10AutoSignals | null {
  const wk = weekStart || nairobiWeekStart();
  const [signals, setSignals] = useState<Top10AutoSignals | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTop10AutoSignals(wk).then((res) => {
      if (!cancelled) setSignals(res);
    });
    return () => {
      cancelled = true;
    };
  }, [wk]);

  return signals;
}
