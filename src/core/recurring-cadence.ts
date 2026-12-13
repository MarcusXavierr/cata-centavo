/**
 * The arithmetic of a recurrence: which charges form a stable series, which
 * cadence its gaps fit, and when the next charge is due. Pure, over plain
 * `YYYY-MM-DD` strings, with `recurring-payments.ts` as its only caller.
 */

export type Cadence = "weekly" | "monthly" | "yearly";

/** A dated charge, the only two fields cadence detection reads. */
export type Charge = {
  readonly localDate: string;
  readonly amountCents: number;
};

/**
 * One cadence: the inclusive band of days between charges, how many charges it
 * takes to call it recurring, and how many days without a charge, measured
 * against the connection's newest data, before it counts as stopped
 * (floor of 1.5 × the nominal period).
 */
export type CadenceRule = {
  readonly cadence: Cadence;
  readonly minGap: number;
  readonly maxGap: number;
  readonly minOccurrences: number;
  readonly staleAfter: number;
  readonly advance: (date: string) => string;
};

export const CADENCES: readonly CadenceRule[] = [
  { cadence: "weekly", minGap: 6, maxGap: 8, minOccurrences: 4, staleAfter: 10, advance: (date) => addDays(date, 7) },
  { cadence: "monthly", minGap: 25, maxGap: 35, minOccurrences: 3, staleAfter: 45, advance: nextMonth },
  { cadence: "yearly", minGap: 350, maxGap: 380, minOccurrences: 2, staleAfter: 547, advance: nextYear },
];

/** The newest stretch of a series whose every gap fits one cadence. */
export type Chain<T extends Charge> = {
  readonly rule: CadenceRule;
  readonly rows: readonly T[];
};

/** Splits charges, oldest first, into consecutive runs of the same amount. */
export function amountRuns<T extends Charge>(rows: readonly T[]): readonly (readonly T[])[] {
  const runs: T[][] = [];
  for (const row of rows) {
    const current = runs.at(-1);
    // Stryker disable next-line OptionalChaining: a run is never empty, the inner `?.` only narrows the type.
    if (current?.[0]?.amountCents === row.amountCents) {
      current.push(row);
      continue;
    }
    runs.push([row]);
  }
  return runs;
}

/**
 * Drops every amount seen only once in a row (a one-off, a prorated first
 * charge, a new price not yet repeated). The runs on either side of a dropped
 * charge merge when they share an amount, because they become adjacent.
 */
export function stableRows<T extends Charge>(rows: readonly T[]): readonly T[] {
  return amountRuns(rows).filter((run) => run.length >= 2).flat();
}

/**
 * The last gap picks the cadence; the chain then reaches back while every gap
 * stays in that band. `null` when no band fits or the chain is too short.
 */
export function trailingChain<T extends Charge>(rows: readonly T[]): Chain<T> | null {
  const rule = CADENCES.find((candidate) => fitsBand(rows.at(-2), rows.at(-1), candidate));
  if (rule === undefined) {
    return null;
  }
  const start = chainStart(rows, rule);
  if (rows.length - start < rule.minOccurrences) {
    return null;
  }
  return { rule, rows: rows.slice(start) };
}

function chainStart(rows: readonly Charge[], rule: CadenceRule): number {
  let start = rows.length - 1;
  while (fitsBand(rows[start - 1], rows[start], rule)) {
    start -= 1;
  }
  return start;
}

/** `earlier` is absent before the first row; `later` never is, the check only narrows the type. */
function fitsBand(earlier: Charge | undefined, later: Charge | undefined, rule: CadenceRule): boolean {
  if (earlier === undefined) {
    return false;
  }
  // Stryker disable all: callers pass the last row of a non-empty group or rows[start] with start >= 0, so `later` is always present.
  if (later === undefined) {
    return false;
  }
  // Stryker restore all
  const gap = daysBetween(earlier.localDate, later.localDate);
  return gap >= rule.minGap && gap <= rule.maxGap;
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  return toEpochDay(to) - toEpochDay(from);
}

function toEpochDay(date: string): number {
  const { year, month, day } = parts(date);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

function addDays(date: string, days: number): string {
  const { year, month, day } = parts(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The same day next month, clamped to that month's last day. */
function nextMonth(date: string): string {
  const { year, month, day } = parts(date);
  return clampedDate(year + Math.floor(month / 12), (month % 12) + 1, day);
}

/** The same day next year; February 29 becomes February 28. */
function nextYear(date: string): string {
  const { year, month, day } = parts(date);
  return clampedDate(year + 1, month, day);
}

function clampedDate(year: number, month: number, day: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function parts(date: string): { readonly year: number; readonly month: number; readonly day: number } {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}
