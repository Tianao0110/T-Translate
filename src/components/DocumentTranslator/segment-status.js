// The states a paragraph goes through, and the counts shown over them.

export const STATUS = {
  PENDING: 'pending',
  TRANSLATING: 'translating',
  COMPLETED: 'completed',
  ERROR: 'error',
  SKIPPED: 'skipped',
};

export function segmentStats(segments) {
  const having = (status) => segments.filter((s) => s.status === status);
  const tokens = (list) => list.reduce((sum, s) => sum + (s.tokens || 0), 0);
  const done = having(STATUS.COMPLETED);
  const total = segments.length;
  const completed = done.length;
  const skipped = having(STATUS.SKIPPED).length;
  const translatable = total - skipped;
  return {
    total,
    completed,
    skipped,
    failed: having(STATUS.ERROR).length,
    pending: having(STATUS.PENDING).length,
    translating: having(STATUS.TRANSLATING).length,
    totalTokens: tokens(segments),
    usedTokens: tokens(done),
    cacheHits: segments.filter((s) => s.fromCache).length,
    edited: segments.filter((s) => s.edited).length,
    progress: translatable > 0 ? Math.round((completed / translatable) * 100) : 0,
  };
}
