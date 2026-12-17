import { aggregate, type CountedTransaction } from "./aggregate.ts";
import { addMonths, calendarParts, dayInMonth } from "./calendar.ts";
import type { ConnectionFreshness } from "./group-coverage.ts";
import { debitRows, type PlanGroup, type PlanRow } from "./instalment-grouping.ts";
import type { RecurringPayment } from "./recurring-payments.ts";
import type { DerivedTransaction } from "./transaction.ts";

/**
 * Where a spending group ends the month (ADR-0019): what was spent, plus what
 * is scheduled and has not posted yet (instalments and recurring charges),
 * plus what the group usually spends on everything else in the rest of a
 * month. Never a linear pace: one purchase on the 5th is not a rate.
 */

/** The minimum of fully covered earlier months a projection needs. */
export const MIN_COVERED_MONTHS = 3;

/**
 * Rows the projection treats as scheduled: those carrying an instalment
 * counter, and every occurrence of an active recurring debit. Everything else
 * a group matches is variable.
 */
export function scheduledIds(rows: readonly DerivedTransaction[], recurrences: readonly RecurringPayment[]): ReadonlySet<string> {
  const ids = new Set(debitRows(rows).map(({ row }) => row.id));
  for (const recurrence of recurrences.filter(isActiveDebit)) {
    for (const id of recurrence.transactionIds) {
      ids.add(id);
    }
  }
  return ids;
}

function isActiveDebit(recurrence: RecurringPayment): boolean {
  return recurrence.status === "active" && recurrence.latestAmountCents < 0;
}

/**
 * What a month spent on variable rows after `cutoffDay`, through its end.
 * Day 0 means the whole month; a day the month lacks clamps to its last day,
 * which leaves nothing. Refunds are not netted, exactly like `spent`.
 */
export function variableRest(
  month: { readonly month: string; readonly rows: readonly CountedTransaction[] },
  cutoffDay: number,
  scheduled: ReadonlySet<string>,
  today: string,
): number {
  const after = dayInMonth(month.month, cutoffDay);
  return aggregate(month.rows.filter((row) => row.localDate > after && !scheduled.has(row.id)), today).spentCents;
}

/** The middle value; with an even count, the mean of the two middle ones, rounded half up to the cent. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const upper = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (sorted.length % 2 === 1) {
    return upper;
  }
  const lower = sorted[sorted.length / 2 - 1] ?? 0;
  return Math.floor((lower + upper + 1) / 2);
}

/** An instalment expected next, from the cache alone. */
export type NextInstalment = {
  readonly expectedOn: string;
  readonly amountCents: number;
  readonly description: string;
};

/**
 * The plan's next instalment: same day of the month as the latest posted one,
 * a month later, for the same amount. `null` once the last one posted, or when
 * none has posted yet.
 */
export function nextInstalment(plan: PlanGroup, today: string): NextInstalment | null {
  const latest = plan.filter(({ row }) => row.localDate <= today).at(-1);
  if (latest === undefined || latest.number >= latest.total) {
    return null;
  }
  const { day } = calendarParts(latest.row.localDate);
  return {
    expectedOn: dayInMonth(addMonths(latest.row.localDate.slice(0, 7), 1), day),
    amountCents: latest.row.amountCents,
    description: instalmentLabel(latest.row, latest.number + 1, latest.total),
  };
}

function instalmentLabel(row: DerivedTransaction, number: number, total: number): string {
  return `${row.descriptionNorm} ${String(number).padStart(2, "0")}/${String(total).padStart(2, "0")}`;
}

export const SCHEDULED_SOURCE = { instalment: "instalment", recurring: "recurring" } as const;

export type ScheduledSource = (typeof SCHEDULED_SOURCE)[keyof typeof SCHEDULED_SOURCE];

/** Something expected this month that has not posted. `amountCents` keeps its sign (negative). */
export type ScheduledItem = {
  readonly source: ScheduledSource;
  readonly description: string;
  readonly amountCents: number;
  readonly expectedOn: string;
  /** The expected day is on or before the cut-off and nothing has posted. */
  readonly late: boolean;
};

export type ScheduledOptions = {
  readonly plans: readonly PlanGroup[];
  readonly recurrences: readonly RecurringPayment[];
  /** Every row id the group matches. */
  readonly groupIds: ReadonlySet<string>;
  readonly month: string;
  readonly cutoff: string;
  readonly today: string;
};

/** Instalments and recurring charges of the group still to come in `month`, by date. */
export function scheduledUpcoming(options: ScheduledOptions): readonly ScheduledItem[] {
  const instalments = options.plans.flatMap((plan) => instalmentItem(plan, options));
  const recurring = options.recurrences.flatMap((recurrence) => recurringItem(recurrence, options));
  return [...instalments, ...recurring]
    .map((item) => ({ ...item, late: item.expectedOn <= options.cutoff }))
    .sort((left, right) => left.expectedOn.localeCompare(right.expectedOn) || left.description.localeCompare(right.description));
}

type Pending = Omit<ScheduledItem, "late">;

/**
 * A plan belongs to the group when its latest row up to the month's end does.
 * A row already dated in the month settles it: posted, it is in `spent`;
 * dated after today, it is the item itself. Otherwise the next instalment, if
 * it falls in the month.
 */
function instalmentItem(plan: PlanGroup, options: ScheduledOptions): readonly Pending[] {
  const monthEnd = dayInMonth(options.month, 31);
  const latest = plan.filter(({ row }) => row.localDate <= monthEnd).at(-1);
  if (latest === undefined || !options.groupIds.has(latest.row.id)) {
    return [];
  }
  const inMonth = plan.find(({ row }) => row.localDate.startsWith(options.month));
  if (inMonth !== undefined) {
    return cachedItem(inMonth, options.today);
  }
  const next = nextInstalment(plan, options.today);
  if (next === null || !next.expectedOn.startsWith(options.month)) {
    return [];
  }
  return [{ source: SCHEDULED_SOURCE.instalment, ...next }];
}

function cachedItem(planRow: PlanRow, today: string): readonly Pending[] {
  if (planRow.row.localDate <= today) {
    return [];
  }
  return [{
    source: SCHEDULED_SOURCE.instalment,
    description: instalmentLabel(planRow.row, planRow.number, planRow.total),
    amountCents: planRow.row.amountCents,
    expectedOn: planRow.row.localDate,
  }];
}

/** An active recurring debit of the group, due this month, that has not charged this month yet. */
function recurringItem(recurrence: RecurringPayment, options: ScheduledOptions): readonly Pending[] {
  const expectedOn = recurrence.nextExpectedDate;
  if (!belongsTo(recurrence, options.groupIds) || expectedOn === null || !dueOnlyLaterIn(recurrence, expectedOn, options.month)) {
    return [];
  }
  return [{ source: SCHEDULED_SOURCE.recurring, description: recurrence.name, amountCents: recurrence.latestAmountCents, expectedOn }];
}

/** An active debit whose latest occurrence the group matches. */
function belongsTo(recurrence: RecurringPayment, groupIds: ReadonlySet<string>): boolean {
  const latestId = recurrence.transactionIds[0];
  return isActiveDebit(recurrence) && latestId !== undefined && groupIds.has(latestId);
}

/** Expected in `month` and not charged in it yet. */
function dueOnlyLaterIn(recurrence: RecurringPayment, expectedOn: string, month: string): boolean {
  return expectedOn.startsWith(month) && recurrence.lastDate < `${month}-01`;
}

export type ProjectionInput = {
  readonly month: string;
  readonly spentCents: number;
  readonly scheduled: readonly ScheduledItem[];
  /** The variable rest of each fully covered earlier month. */
  readonly history: readonly number[];
  readonly cutoff: string;
  /** Stale connections holding rows of the group in the months used (Q5). */
  readonly stale: readonly ConnectionFreshness[];
};

export type Projection =
  | {
      readonly available: true;
      readonly cutoff: string;
      readonly monthsUsed: number;
      readonly scheduled: readonly ScheduledItem[];
      readonly committedCents: number;
      readonly rest: { readonly medianCents: number; readonly minCents: number; readonly maxCents: number };
      readonly expectedCents: number;
      readonly minCents: number;
      readonly maxCents: number;
      readonly stale: readonly ConnectionFreshness[];
    }
  | {
      readonly available: false;
      readonly reason: string;
      readonly scheduled: readonly ScheduledItem[];
      readonly committedCents: number;
    };

/**
 * `committed` (spent plus what is scheduled) always; the range only with
 * enough history. A stale connection never makes it unavailable: it is
 * reported alongside (ADR-0019).
 */
export function projectMonth(input: ProjectionInput): Projection {
  const committedCents = input.spentCents + input.scheduled.reduce((total, item) => total - item.amountCents, 0);
  if (input.history.length < MIN_COVERED_MONTHS) {
    return { available: false, reason: tooFewMonths(input.history.length, input.month), scheduled: input.scheduled, committedCents };
  }
  const rest = { medianCents: median(input.history), minCents: Math.min(...input.history), maxCents: Math.max(...input.history) };
  return {
    available: true,
    cutoff: input.cutoff,
    monthsUsed: input.history.length,
    scheduled: input.scheduled,
    committedCents,
    rest,
    expectedCents: committedCents + rest.medianCents,
    minCents: committedCents + rest.minCents,
    maxCents: committedCents + rest.maxCents,
    stale: input.stale,
  };
}

function tooFewMonths(count: number, month: string): string {
  let noun = "months";
  if (count === 1) {
    noun = "month";
  }
  return `only ${String(count)} fully covered ${noun} before ${month} (needs ${String(MIN_COVERED_MONTHS)})`;
}
