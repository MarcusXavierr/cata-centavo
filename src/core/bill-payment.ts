import { ACCOUNT_TYPES } from "./account.ts";
import type { CountedTransaction } from "./aggregate.ts";
import type { ListedBillPayment } from "./bill.ts";
import { addDays } from "./calendar.ts";
import { daysBetween } from "./date.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** How far apart, in days, the two sides of a bill payment may be (ADR-0018). */
export const BILL_PAYMENT_DAYS = 3;

type Pair = {
  readonly debit: DerivedTransaction;
  readonly credit: DerivedTransaction;
  /** 0 when both rows come from the same connection, 1 otherwise, so same-bank pairs sort first. */
  readonly crossBank: number;
  readonly days: number;
};

/**
 * The ids of every row that is one side of a bill payment, paired one to one
 * (ADR-0018).
 *
 * A bill payment is a checking-account debit and a connected card's credit of
 * exactly the same amount, at most `BILL_PAYMENT_DAYS` apart, both dated no
 * later than today. Only the structure is read: the category, the description
 * and the operation type vary by bank, so none of them decides. The pairing
 * ignores categories on purpose: a row the user corrected still consumes its
 * partner, and the rule in `classify` decides what the correction means for
 * the corrected row alone.
 *
 * A row is in at most one pair. When several pairs compete, the one within a
 * single connection wins, then the one fewer days apart, then the lower debit
 * id and the lower credit id, so the result does not depend on row order.
 */
export function pairBillPayments(candidates: readonly DerivedTransaction[], today: string): ReadonlySet<string> {
  const unique = [...new Map(candidates.map((row) => [row.id, row])).values()];
  const debits = unique.filter((row) => isDebitSide(row, today));
  const creditsByAmount = byAmount(unique.filter((row) => isCreditSide(row, today)));
  const pairs = debits.flatMap((debit) => pairsOf(debit, creditsByAmount.get(-debit.amountCents) ?? []));
  const taken = new Set<string>();
  for (const pair of pairs.sort(byPreference)) {
    if (!taken.has(pair.debit.id) && !taken.has(pair.credit.id)) {
      taken.add(pair.debit.id);
      taken.add(pair.credit.id);
    }
  }
  return taken;
}

/**
 * `rows` in the same order, carrying `billPayment: true` when #43's pairing
 * pairs them or the card's own bill lists them as a payment; `billMonth` and
 * every other field kept.
 */
export function markBillPayments<Row extends CountedTransaction>(
  rows: readonly Row[],
  candidates: readonly DerivedTransaction[],
  listed: readonly ListedBillPayment[],
  today: string,
): readonly Row[] {
  const paired = pairBillPayments(candidates, today);
  const claimed = matchListedPayments(candidates, paired, listed, today);
  return rows.map((row) => {
    if (!paired.has(row.id) && !claimed.has(row.id)) {
      return row;
    }
    return { ...row, billPayment: true as const };
  });
}

/**
 * The ids of the card credits #43's pairing left unpaired that the card's
 * cached bill lists as payments (ADR-0022): same card, exact amount, same day,
 * one entry to one credit. That is how a bill paid from an account that isn't
 * connected is recognised. The match reads the amount and the date, never the
 * row's `billId`, which names the next bill rather than the one paid; no
 * category or description is read either. The list adds to the pairing and
 * never replaces it, because some cards list no payments at all.
 *
 * A payment listed on two bills is one payment, so entries are counted once
 * per payment id, or per place on their bill when the bank sends no id.
 * Within one card, amount and day the paired credits take the entries first,
 * because most listed payments describe a credit the pairing already found,
 * and an entry spent on it must not stamp a refund of the same amount. The
 * rest go by id, so the result does not depend on row order.
 */
export function matchListedPayments(
  candidates: readonly DerivedTransaction[],
  paired: ReadonlySet<string>,
  listed: readonly ListedBillPayment[],
  today: string,
): ReadonlySet<string> {
  const unique = [...new Map(candidates.map((row) => [row.id, row])).values()];
  const entries = countBy(uniquePayments(listed), (entry) => listedKey(entry.accountId, entry.amountCents, entry.date));
  const credits = groupBy(unique.filter((row) => isCreditSide(row, today)), (row) => listedKey(row.accountId, row.amountCents, row.localDate));
  const claimed = new Set<string>();
  for (const [key, group] of credits) {
    const takers = [...group].sort((left, right) => byPairedFirst(left, right, paired)).slice(0, entries.get(key) ?? 0);
    for (const credit of takers.filter((row) => !paired.has(row.id))) {
      claimed.add(credit.id);
    }
  }
  return claimed;
}

/**
 * The date range a candidate read must cover so every row in `rows` can find
 * its partner and the partner's rivals: twice the pairing window on each side,
 * because a partner three days away can itself have a rival three days
 * further, and the one-to-one choice must see it to be the same whichever
 * period asks.
 */
export function billPaymentWindow(rows: readonly { readonly localDate: string }[]): { readonly from: string; readonly to: string } | null {
  const dates = rows.map(({ localDate }) => localDate).sort();
  const first = dates[0];
  const last = dates.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  return { from: addDays(first, -2 * BILL_PAYMENT_DAYS), to: addDays(last, 2 * BILL_PAYMENT_DAYS) };
}

/** Same card, exact amount, same day. */
function listedKey(accountId: string, amountCents: number, date: string): string {
  return `${accountId}|${amountCents}|${date}`;
}

/** One entry per payment: by its id, or by its bill and place when the bank sends none. */
function uniquePayments(listed: readonly ListedBillPayment[]): readonly ListedBillPayment[] {
  const byPayment = new Map<string, ListedBillPayment>();
  for (const entry of listed) {
    byPayment.set(entry.id ?? `${entry.billId}#${entry.position}`, entry);
  }
  return [...byPayment.values()];
}

function countBy<Item>(items: readonly Item[], key: (item: Item) => string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  }
  return counts;
}

function groupBy<Item>(items: readonly Item[], key: (item: Item) => string): ReadonlyMap<string, readonly Item[]> {
  const grouped = new Map<string, Item[]>();
  for (const item of items) {
    grouped.set(key(item), [...(grouped.get(key(item)) ?? []), item]);
  }
  return grouped;
}

/** A total order: credits #43 paired first, then by id. */
function byPairedFirst(left: DerivedTransaction, right: DerivedTransaction, paired: ReadonlySet<string>): number {
  return Number(paired.has(right.id)) - Number(paired.has(left.id)) || left.id.localeCompare(right.id);
}

function isDebitSide(row: DerivedTransaction, today: string): boolean {
  return row.accountType === ACCOUNT_TYPES.bank && row.amountCents < 0 && row.localDate <= today;
}

function isCreditSide(row: DerivedTransaction, today: string): boolean {
  return row.accountType === ACCOUNT_TYPES.credit && row.amountCents > 0 && row.localDate <= today;
}

function byAmount(credits: readonly DerivedTransaction[]): ReadonlyMap<number, readonly DerivedTransaction[]> {
  const grouped = new Map<number, DerivedTransaction[]>();
  for (const credit of credits) {
    grouped.set(credit.amountCents, [...(grouped.get(credit.amountCents) ?? []), credit]);
  }
  return grouped;
}

function pairsOf(debit: DerivedTransaction, credits: readonly DerivedTransaction[]): readonly Pair[] {
  return credits
    .map((credit) => ({ debit, credit, crossBank: Number(debit.connectionId !== credit.connectionId), days: Math.abs(daysBetween(debit.localDate, credit.localDate)) }))
    .filter((pair) => pair.days <= BILL_PAYMENT_DAYS);
}

/** A total order: same connection first, then fewer days apart, then debit id, then credit id. */
function byPreference(left: Pair, right: Pair): number {
  return left.crossBank - right.crossBank
    || left.days - right.days
    || left.debit.id.localeCompare(right.debit.id)
    || left.credit.id.localeCompare(right.credit.id);
}
