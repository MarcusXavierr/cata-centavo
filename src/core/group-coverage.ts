import type { Account } from "./account.ts";
import { addDays } from "./calendar.ts";
import { localDayOf } from "./date.ts";
import { staleness } from "./staleness.ts";

/**
 * How far each connection's data reaches and which months a group's history
 * can trust (ADR-0019). Plain inputs only: the accounts the reader loaded, the
 * rows it already read, and the clock.
 */

/** One connection's freshness. `through` is `null` when it never synced. */
export type ConnectionFreshness = {
  readonly connectionId: string;
  readonly lastUpdatedAt: Date | null;
  readonly stale: boolean;
  readonly reason: string | null;
  readonly through: string | null;
};

/**
 * Per connection: stale or not, and its data-through day, the day before its
 * last sync as a São Paulo day, never after today. Not the newest row: an
 * account that is merely quiet would otherwise look days behind.
 */
export function connectionFreshness(accounts: readonly Account[], now: Date, today: string): ReadonlyMap<string, ConnectionFreshness> {
  const freshness = new Map<string, ConnectionFreshness>();
  for (const { connectionId, lastUpdatedAt } of accounts) {
    freshness.set(connectionId, { connectionId, lastUpdatedAt, ...staleness(lastUpdatedAt, now), through: throughOf(lastUpdatedAt, today) });
  }
  return freshness;
}

function throughOf(lastUpdatedAt: Date | null, today: string): string | null {
  if (lastUpdatedAt === null) {
    return null;
  }
  const dayBefore = addDays(localDayOf(lastUpdatedAt.toISOString()), -1);
  if (dayBefore > today) {
    return today;
  }
  return dayBefore;
}

/** Each connection's first cached day, from rows read over the whole cache. */
export function dataFrom(rows: readonly { readonly connectionId: string; readonly localDate: string }[]): ReadonlyMap<string, string> {
  const first = new Map<string, string>();
  for (const { connectionId, localDate } of rows) {
    const current = first.get(connectionId);
    if (current === undefined || localDate < current) {
      first.set(connectionId, localDate);
    }
  }
  return first;
}

/** The fresh connections among `connectionIds`. */
export function freshConnections(connectionIds: readonly string[], freshness: ReadonlyMap<string, ConnectionFreshness>): readonly ConnectionFreshness[] {
  return connectionIds.flatMap((connectionId) => {
    const entry = freshness.get(connectionId);
    if (entry === undefined || entry.stale) {
      return [];
    }
    return [entry];
  });
}

/**
 * The months every fresh connection of the group covers whole: data from on
 * or before the month's first day, and through on or after its last. Stale
 * connections are left out of the judgement. With no fresh connection, nothing
 * could be missing, so every month counts.
 */
export function coveredMonths<Month extends { readonly startDate: string; readonly endDate: string }>(
  months: readonly Month[],
  connectionIds: readonly string[],
  freshness: ReadonlyMap<string, ConnectionFreshness>,
  from: ReadonlyMap<string, string>,
): readonly Month[] {
  const fresh = freshConnections(connectionIds, freshness);
  return months.filter((month) => fresh.every((connection) => covers(connection, from.get(connection.connectionId), month)));
}

function covers(connection: ConnectionFreshness, first: string | undefined, month: { readonly startDate: string; readonly endDate: string }): boolean {
  return first !== undefined && first <= month.startDate && connection.through !== null && month.endDate <= connection.through;
}

/** The day the month is known through: the oldest data-through day among `throughs`, never after `asOf`. */
export function cutoffOf(asOf: string, throughs: readonly string[]): string {
  return [asOf, ...throughs].sort()[0] ?? asOf;
}
