import { aggregate, type CountedTransaction } from "./aggregate.ts";
import { dayInMonth } from "./calendar.ts";

/**
 * The rules a spending group follows that need no storage and no bank: how
 * its name is compared, when a new group mostly repeats one already saved, and
 * the facts its status reports about a month.
 */

/**
 * The name two groups may not share: accents and case set aside, whitespace
 * collapsed, so "Délivery " and "delivery" are one name.
 */
export function spendingGroupNameKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

/** A saved group's rows over the overlap window. */
export type GroupRows = {
  readonly id: string;
  readonly name: string;
  readonly ids: readonly string[];
};

/** The saved group a new match mostly repeats, and by how much. */
export type Overlap = {
  readonly id: string;
  readonly name: string;
  readonly sharedRows: number;
  readonly newRows: number;
  readonly sharedSpentCents: number;
};

/**
 * The saved group sharing the most of `newIds`, when it shares more than half
 * of them; `null` otherwise, and when the new match catches nothing. Exactly
 * half is not a repeat. `spentById` holds what each row spent, 0 when absent.
 */
export function overlapWith(
  newIds: readonly string[],
  existing: readonly GroupRows[],
  spentById: ReadonlyMap<string, number>,
): Overlap | null {
  let best: { readonly group: GroupRows; readonly shared: readonly string[] } | null = null;
  for (const group of existing) {
    const theirs = new Set(group.ids);
    const shared = newIds.filter((id) => theirs.has(id));
    if (best === null || shared.length > best.shared.length) {
      best = { group, shared };
    }
  }
  if (best === null || best.shared.length * 2 <= newIds.length) {
    return null;
  }
  return {
    id: best.group.id,
    name: best.group.name,
    sharedRows: best.shared.length,
    newRows: newIds.length,
    sharedSpentCents: best.shared.reduce((total, id) => total + (spentById.get(id) ?? 0), 0),
  };
}

/**
 * `part / whole × 100` in tenths of a percent, rounded half away from zero in
 * integer arithmetic, the rounding `compareSpending` uses. `null` when
 * `whole` is 0. `whole` is never negative here: it is spending or a limit.
 */
export function percentTenths(part: number, whole: number): number | null {
  if (whole === 0) {
    return null;
  }
  const tenths = Math.floor((2 * Math.abs(part) * 1000 + whole) / (2 * whole));
  if (part < 0) {
    return 0 - tenths;
  }
  return tenths;
}

export const LIMIT_STATUS = { ok: "ok", approaching: "approaching", over: "over" } as const;

export type LimitStatus = (typeof LIMIT_STATUS)[keyof typeof LIMIT_STATUS];

/** Where spending stands against a monthly limit. `remainingCents` is negative once over. */
export type LimitCheck = {
  readonly usedTenths: number;
  readonly remainingCents: number;
  readonly status: LimitStatus;
};

/**
 * From what was spent, never from a pace: `over` only above the limit,
 * `approaching` from 80% up to and including the limit itself.
 */
export function limitStatus(spentCents: number, limitCents: number): LimitCheck {
  let status: LimitStatus = LIMIT_STATUS.ok;
  if (spentCents > limitCents) {
    status = LIMIT_STATUS.over;
  } else if (spentCents * 10 >= limitCents * 8) {
    status = LIMIT_STATUS.approaching;
  }
  return { usedTenths: percentTenths(spentCents, limitCents) ?? 0, remainingCents: limitCents - spentCents, status };
}

/** What the status order reads of a group. */
export type SeverityKey = {
  readonly nameKey: string;
  readonly spentCents: number;
  /** `null` without a limit. */
  readonly limit: LimitCheck | null;
  /** The group could not be evaluated. */
  readonly problem: boolean;
};

const SEVERITY_RANK: ReadonlyMap<LimitStatus, number> = new Map([
  [LIMIT_STATUS.over, 0],
  [LIMIT_STATUS.approaching, 1],
  [LIMIT_STATUS.ok, 2],
]);

const NO_LIMIT_RANK = 3;
const PROBLEM_RANK = 4;

function rankOf(key: SeverityKey): number {
  if (key.problem) {
    return PROBLEM_RANK;
  }
  if (key.limit === null) {
    return NO_LIMIT_RANK;
  }
  return SEVERITY_RANK.get(key.limit.status) ?? NO_LIMIT_RANK;
}

/**
 * The order the status lists groups in: over, approaching, ok, then the ones
 * without a limit, then the ones with a problem. Within a status the most used
 * limit first; without a limit the most spent first; then by name.
 */
export function bySeverity(left: SeverityKey, right: SeverityKey): number {
  const rank = rankOf(left) - rankOf(right);
  if (rank !== 0) {
    return rank;
  }
  const weight = weightOf(right) - weightOf(left);
  if (weight !== 0) {
    return weight;
  }
  return left.nameKey.localeCompare(right.nameKey);
}

/** Used tenths with a limit, spent cents without one, nothing for a problem: the second key of the order. */
function weightOf(key: SeverityKey): number {
  if (key.problem) {
    return 0;
  }
  if (key.limit === null) {
    return key.spentCents;
  }
  return key.limit.usedTenths;
}

/** What one row spent, as the totals count it. */
function spentBy(row: CountedTransaction, today: string): number {
  return aggregate([row], today).spentCents;
}

/** The month's largest spending row and its share of the month's spending. */
export type LargestRow = {
  readonly row: CountedTransaction;
  readonly spentCents: number;
  readonly shareTenths: number;
};

/**
 * The row that spent the most. A row counts as spent exactly when the totals
 * count it so (`aggregate`), so a refund, a bill payment or money set aside is
 * never the largest purchase. `null` when nothing was spent.
 */
export function largestRow(rows: readonly CountedTransaction[], today: string): LargestRow | null {
  const spending = rows.map((row) => ({ row, spentCents: spentBy(row, today) })).filter(({ spentCents }) => spentCents > 0);
  const largest = spending.reduce<(typeof spending)[number] | null>((best, entry) => {
    if (best === null || entry.spentCents > best.spentCents) {
      return entry;
    }
    return best;
  }, null);
  if (largest === null) {
    return null;
  }
  return { ...largest, shareTenths: percentTenths(largest.spentCents, aggregate(rows, today).spentCents) ?? 0 };
}

/** One earlier month: what it had spent by the same day, and in all. */
export type ByThisDay = {
  readonly month: string;
  readonly spentCents: number;
  readonly monthTotalCents: number;
};

/**
 * Each month's spending up to `day` (clamped to the month's last day) next to
 * its whole total. Every matched row counts, scheduled ones included.
 */
export function byThisDay(months: readonly { readonly month: string; readonly rows: readonly CountedTransaction[] }[], day: number, today: string): readonly ByThisDay[] {
  return months.map(({ month, rows }) => {
    const through = dayInMonth(month, day);
    return {
      month,
      spentCents: aggregate(rows.filter((row) => row.localDate <= through), today).spentCents,
      monthTotalCents: aggregate(rows, today).spentCents,
    };
  });
}

/** This month against the average of the usable previous months. */
export type VsAverage = {
  readonly previousMonths: number;
  readonly averageCents: number;
  /** `null` when the average is zero. */
  readonly changeTenths: number | null;
};

/** For a group without a limit. The average is rounded half up to the cent; `null` with no usable month. */
export function vsAverage(spentCents: number, previousTotals: readonly number[]): VsAverage | null {
  if (previousTotals.length === 0) {
    return null;
  }
  const sum = previousTotals.reduce((total, value) => total + value, 0);
  const averageCents = Math.floor((2 * sum + previousTotals.length) / (2 * previousTotals.length));
  return { previousMonths: previousTotals.length, averageCents, changeTenths: percentTenths(spentCents - averageCents, averageCents) };
}
