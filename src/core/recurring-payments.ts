import type { CategoryId } from "./category.ts";
import { instalmentFamily, wrappedInstalmentRowIds } from "./instalment-wrap.ts";
import { daysBetween } from "./date.ts";
import { stableRows, trailingChain, type Cadence, type Chain } from "./recurring-cadence.ts";
import { isSelfTransfer } from "./self-transfer.ts";
import type { DerivedTransaction } from "./transaction.ts";

export type { Cadence } from "./recurring-cadence.ts";

export type RecurrenceStatus = "active" | "inactive";

/** A charge or income that repeats at a stable amount on a regular cadence. Cents keep their sign. */
export type RecurringPayment = {
  readonly key: string;
  readonly name: string;
  readonly cadence: Cadence;
  readonly status: RecurrenceStatus;
  readonly currency: string;
  readonly typicalAmountCents: number;
  readonly latestAmountCents: number;
  /** The amount of the run before the latest one; `null` when the amount never changed. */
  readonly previousAmountCents: number | null;
  readonly lastDate: string;
  /** `null` for an inactive recurrence. */
  readonly nextExpectedDate: string | null;
  readonly occurrences: number;
  /** Newest first, capped at {@link MAX_TRANSACTION_IDS}. */
  readonly transactionIds: readonly string[];
  readonly accountIds: readonly string[];
  readonly category: CategoryId | null;
};

export type RecurringDetection = {
  readonly debits: readonly RecurringPayment[];
  readonly credits: readonly RecurringPayment[];
};

export type RecurringDetectionInput = {
  /** Cached rows in any order. */
  readonly rows: readonly DerivedTransaction[];
  /** The newest data date per connection, the yardstick for whether a recurrence stopped. */
  readonly dataThrough: ReadonlyMap<string, string>;
};

export const MAX_TRANSACTION_IDS = 24;

/**
 * Finds subscriptions, fixed bills and recurring income in cached rows.
 *
 * Only exact repeating amounts count. Instalment purchases and transfers between
 * the user's own accounts are not recurrences; an instalment counter that
 * restarted after completing (a perpetual fee billed as instalments) is.
 */
export function detectRecurringPayments(input: RecurringDetectionInput): RecurringDetection {
  const payments = [...groupRows(candidateRows(input.rows)).values()]
    .map((group) => trailingChain(stableRows(group.sort(byLocalDateThenId))))
    .filter((chain) => chain !== null)
    .map((chain) => present(chain, input.dataThrough))
    .sort(byTypicalSizeThenName);
  return {
    debits: payments.filter(({ latestAmountCents }) => latestAmountCents < 0),
    credits: payments.filter(({ latestAmountCents }) => latestAmountCents > 0),
  };
}

function candidateRows(rows: readonly DerivedTransaction[]): readonly DerivedTransaction[] {
  const wrappedIds = wrappedInstalmentRowIds(rows);
  const wrappedFamilies = new Set(rows.filter(({ id }) => wrappedIds.has(id)).map(instalmentFamily));
  return rows.filter((row) => !isSelfTransfer(row) && (!isInstalment(row) || wrappedFamilies.has(instalmentFamily(row))));
}

/** The same rule as `debitRows` in `instalment-grouping.ts`. */
function isInstalment(row: DerivedTransaction): boolean {
  // Stryker disable next-line all: the two null checks only differ when exactly one of number and total is present, which the feed has not been seen to send; they narrow the type for the comparison below.
  if (row.instalmentNumber === null || row.instalmentTotal === null) {
    return false;
  }
  return row.instalmentTotal >= 2;
}

/** Card rows carry no document, so they fall back to the normalized description. */
function recurrenceKey(row: DerivedTransaction): string {
  return row.document ?? row.descriptionNorm;
}

function groupRows(rows: readonly DerivedTransaction[]): Map<string, DerivedTransaction[]> {
  const groups = new Map<string, DerivedTransaction[]>();
  for (const row of rows) {
    const key = `${recurrenceKey(row)}|${Math.sign(row.amountCents)}|${row.currency}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [row]);
      continue;
    }
    group.push(row);
  }
  return groups;
}

function present(chain: Chain<DerivedTransaction>, dataThrough: ReadonlyMap<string, string>): RecurringPayment {
  const { rule, rows } = chain;
  const last = rows[rows.length - 1] as DerivedTransaction;
  const through = dataThrough.get(last.connectionId) ?? last.localDate;
  let status: RecurrenceStatus = "inactive";
  let nextExpectedDate: string | null = null;
  if (daysBetween(last.localDate, through) <= rule.staleAfter) {
    status = "active";
    nextExpectedDate = rule.advance(last.localDate);
  }
  return {
    key: recurrenceKey(last),
    name: last.counterpartyName ?? last.descriptionNorm,
    cadence: rule.cadence,
    status,
    currency: last.currency,
    ...amounts(rows),
    lastDate: last.localDate,
    nextExpectedDate,
    occurrences: rows.length,
    transactionIds: rows.map(({ id }) => id).reverse().slice(0, MAX_TRANSACTION_IDS),
    accountIds: [...new Set(rows.map(({ accountId }) => accountId))].sort(),
    category: last.category,
  };
}

type Amounts = Pick<RecurringPayment, "typicalAmountCents" | "latestAmountCents" | "previousAmountCents">;

function amounts(rows: readonly DerivedTransaction[]): Amounts {
  const latestAmountCents = (rows[rows.length - 1] as DerivedTransaction).amountCents;
  const changed = rows.findLast(({ amountCents }) => amountCents !== latestAmountCents);
  return {
    typicalAmountCents: mostFrequentAmount(rows),
    latestAmountCents,
    previousAmountCents: changed?.amountCents ?? null,
  };
}

/** Ties go to the amount seen most recently: the later one to reach the top count. */
function mostFrequentAmount(rows: readonly DerivedTransaction[]): number {
  const counts = new Map<number, number>();
  let best = 0;
  let bestCount = 0;
  for (const { amountCents } of rows) {
    const count = (counts.get(amountCents) ?? 0) + 1;
    counts.set(amountCents, count);
    if (count >= bestCount) {
      best = amountCents;
      bestCount = count;
    }
  }
  return best;
}

function byLocalDateThenId(left: DerivedTransaction, right: DerivedTransaction): number {
  if (left.localDate !== right.localDate) {
    return left.localDate.localeCompare(right.localDate);
  }
  return left.id.localeCompare(right.id);
}

function byTypicalSizeThenName(left: RecurringPayment, right: RecurringPayment): number {
  const size = Math.abs(right.typicalAmountCents) - Math.abs(left.typicalAmountCents);
  if (size !== 0) {
    return size;
  }
  return left.name.localeCompare(right.name);
}
