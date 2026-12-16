/**
 * How long a connection may go without a sync before we say so. Pluggy keeps
 * reporting `UPDATED` for a connection whose last sync is months old, so the
 * status alone cannot tell the user that a bank's recent days are missing.
 */
export const STALE_AFTER_DAYS = 7;

const DAY_MS = 86_400_000;

export type Staleness = {
  readonly stale: boolean;
  /** One line for the user, `null` when fresh. */
  readonly reason: string | null;
};

/**
 * Judged from `lastUpdatedAt` alone, whatever the status says. A connection
 * that never synced is stale. The threshold is inclusive: exactly seven days
 * is stale.
 */
export function staleness(lastUpdatedAt: Date | null, now: Date): Staleness {
  if (lastUpdatedAt === null) {
    return { stale: true, reason: "never synced" };
  }

  const elapsed = now.getTime() - lastUpdatedAt.getTime();
  if (elapsed < STALE_AFTER_DAYS * DAY_MS) {
    return { stale: false, reason: null };
  }

  const days = Math.floor(elapsed / DAY_MS);
  return { stale: true, reason: `no sync for ${days} days (stale after ${STALE_AFTER_DAYS})` };
}
