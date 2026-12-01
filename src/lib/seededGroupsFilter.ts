export const SEEDED_INTEREST_GROUP_IDS = new Set([
  'hiking',
  'board-games',
  'football',
  'run-club',
  'photo-walk',
]);

export function filterSeededInterestGroups<T extends { id?: string | null }>(groups: T[]): T[] {
  return groups.filter((g) => !SEEDED_INTEREST_GROUP_IDS.has(String(g.id || '').toLowerCase()));
}
