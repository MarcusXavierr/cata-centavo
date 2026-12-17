import { ACCOUNT_TYPES } from "./account.ts";
import type { CountedTransaction } from "./aggregate.ts";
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

/** `rows` in the same order, the paired ones carrying `billPayment: true`; `billMonth` and every other field kept. */
export function markBillPayments<Row extends CountedTransaction>(rows: readonly Row[], candidates: readonly DerivedTransaction[], today: string): readonly Row[] {
  const paired = pairBillPayments(candidates, today);
  return rows.map((row) => {
    if (!paired.has(row.id)) {
      return row;
    }
    return { ...row, billPayment: true as const };
  });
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
